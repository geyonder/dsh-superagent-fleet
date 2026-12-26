// 个人助理统一 Web 提醒与可选 Webhook 推送引擎（v0.15.0，零运行时依赖）：
// - 独立 0-Token 到期巡检：彻底解耦 assistant-dreamer 的 no_delta 与整理冷却，避免未聊天时漏报到期事项；
// - 统一收纳 4 类高价值克制事件：active.md 到期/临期（due）、异步只读委托完成/失败（delegation）、
//   跨项目会话等待确认/刚跑完状态跳变（waiting / done）、周期复盘（cadence）；
// - 支持按事项/会话指纹去重、免打扰时段拦截、推迟（同步改写 active.md 期限）、一键标为完成、已读与忽略；
// - 可选 1 行外部 Webhook URL（默认留空关闭，原生 fetch 零依赖），自动适配 Bark / ntfy / 飞书 / 企微 / 钉钉 / 通用 JSON。

import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { isOwnedAssistantLayerFile, parseDueActiveItems } from './assistant-memory.js';
import { isWithinQuietHours } from './assistant-dreamer.js';
import { FleetServiceError } from './service-shared.js';

const MAX_STORED_NOTIFICATIONS = 24;
const MAX_NOTIFIED_FINGERPRINTS = 80;
const WEBHOOK_TIMEOUT_MS = 6000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const NOTIFICATION_KINDS = Object.freeze(['due', 'delegation', 'waiting', 'done', 'cadence', 'test']);
export const DEFAULT_WEBHOOK_EVENTS = Object.freeze(['due', 'delegation', 'waiting']);

function newNotificationId() {
  return `ntf-${randomBytes(4).toString('hex')}`;
}

function addDaysYmd(baseYmd, days, fallbackDate) {
  const n = Math.max(1, Math.min(30, Math.round(Number(days) || 1)));
  let baseMs = Number.NaN;
  if (typeof baseYmd === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(baseYmd.trim())) {
    const [y, m, d] = baseYmd.trim().split('-').map(Number);
    baseMs = new Date(y, m - 1, d, 12, 0, 0, 0).getTime();
  }
  const nowDate = fallbackDate instanceof Date ? fallbackDate : new Date(fallbackDate || Date.now());
  const todayNoon = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), 12, 0, 0, 0).getTime();
  const startMs = Number.isFinite(baseMs) && baseMs >= todayNoon ? baseMs : todayNoon;
  const next = new Date(startMs + n * DAY_MS);
  const y = next.getFullYear();
  const m = String(next.getMonth() + 1).padStart(2, '0');
  const d = String(next.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * 根据 Webhook URL 自动识别常见推送目标（Bark / ntfy / 飞书 / 企微 / 钉钉 / 通用 JSON）。
 */
export function detectWebhookProvider(rawUrl) {
  const s = String(rawUrl ?? '').trim();
  if (!s) return 'none';
  let u;
  try {
    u = new URL(s);
  } catch {
    return 'generic';
  }
  const host = u.hostname.toLowerCase();
  const pathname = u.pathname.toLowerCase();
  if (host === 'api.day.app' || host.endsWith('.day.app') || pathname.includes('/bark')) {
    return 'bark';
  }
  if (host === 'ntfy.sh' || host.startsWith('ntfy.') || pathname.startsWith('/ntfy/')) {
    return 'ntfy';
  }
  if (host.includes('feishu.cn') || host.includes('larksuite.com')) {
    return 'feishu';
  }
  if (host.includes('qyapi.weixin.qq.com')) {
    return 'wecom';
  }
  if (host.includes('oapi.dingtalk.com')) {
    return 'dingtalk';
  }
  return 'generic';
}

export function buildWebhookRequest(rawUrl, { title, body, kind = 'due', timestamp } = {}) {
  const url = String(rawUrl ?? '').trim();
  const provider = detectWebhookProvider(url);
  const cleanTitle = String(title ?? 'DSH轻舰队提醒').trim().slice(0, 120);
  const cleanBody = String(body ?? '').trim().slice(0, 500);
  const ts = timestamp || new Date().toISOString();

  if (provider === 'bark') {
    return {
      provider,
      url,
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        title: cleanTitle,
        body: cleanBody || cleanTitle,
        group: 'DSH轻舰队',
      }),
    };
  }
  if (provider === 'ntfy') {
    const safeAsciiTitle = cleanTitle.replace(/[^\x20-\x7E]/g, '').trim() || 'Superagent Fleet';
    return {
      provider,
      url,
      method: 'POST',
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        Title: safeAsciiTitle,
      },
      body: cleanBody ? `${cleanTitle}\n${cleanBody}` : cleanTitle,
    };
  }
  if (provider === 'feishu') {
    return {
      provider,
      url,
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        msg_type: 'text',
        content: {
          text: cleanBody ? `${cleanTitle}\n${cleanBody}` : cleanTitle,
        },
      }),
    };
  }
  if (provider === 'wecom' || provider === 'dingtalk') {
    return {
      provider,
      url,
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        msgtype: 'text',
        text: {
          content: cleanBody ? `${cleanTitle}\n${cleanBody}` : cleanTitle,
        },
      }),
    };
  }
  return {
    provider: 'generic',
    url,
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      source: 'dsh-superagent-fleet',
      event: kind,
      title: cleanTitle,
      body: cleanBody,
      timestamp: ts,
    }),
  };
}

export async function dispatchWebhook({ url, title, body, kind = 'due', timestamp, fetchImpl = globalThis.fetch, timeoutMs = WEBHOOK_TIMEOUT_MS } = {}) {
  const cleanUrl = String(url ?? '').trim();
  if (!cleanUrl) return { sent: false, skipped: true, reason: 'not_configured' };
  if (!/^https?:\/\//i.test(cleanUrl)) {
    return { sent: false, skipped: false, error: 'Webhook URL 必须以 http:// 或 https:// 开头' };
  }
  if (typeof fetchImpl !== 'function') {
    return { sent: false, skipped: false, error: '当前运行环境不支持 fetch' };
  }

  const req = buildWebhookRequest(cleanUrl, { title, body, kind, timestamp });
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error('webhook timeout')), Math.max(1000, timeoutMs));
  try {
    const res = await fetchImpl(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      signal: ac.signal,
    });
    const ok = Boolean(res?.ok);
    return {
      sent: ok,
      provider: req.provider,
      status: Number(res?.status ?? 0),
      ...(ok ? {} : { error: `HTTP ${res?.status ?? 'ERR'}` }),
    };
  } catch (err) {
    return {
      sent: false,
      provider: req.provider,
      error: String(err?.message ?? err).slice(0, 180),
    };
  } finally {
    clearTimeout(timer);
  }
}

export class AssistantNotifier {
  #service;
  #fetchImpl;
  #seenSessions = new Map();
  #seededSessions = false;

  constructor(service, { fetchImpl = null } = {}) {
    this.#service = service;
    this.#fetchImpl = fetchImpl;
  }

  #getFetch() {
    return typeof this.#fetchImpl === 'function' ? this.#fetchImpl : globalThis.fetch;
  }

  async #getConfig() {
    const settings = await this.#service.home.readSettings();
    const pro = settings.assistant?.proactivity ?? { quietHours: '23:00-08:00', nudgeEnabled: true };
    const notif = settings.assistant?.notifications ?? {
      browserEnabled: true,
      soundEnabled: true,
      dueReminders: true,
      delegationAlerts: true,
      sessionWaitingAlerts: true,
      sessionDoneAlerts: true,
      webhookUrl: '',
      webhookEvents: [...DEFAULT_WEBHOOK_EVENTS],
    };
    return { settings, pro, notif };
  }

  async #maybeSendWebhook(record, { notif, pro, nowDate, force = false } = {}) {
    const url = String(notif?.webhookUrl ?? '').trim();
    if (!url) return { sent: false, skipped: true, reason: 'not_configured' };
    if (!force) {
      if (isWithinQuietHours(nowDate, pro?.quietHours)) {
        return { sent: false, skipped: true, reason: 'quiet_hours' };
      }
      const allowed = Array.isArray(notif?.webhookEvents) ? notif.webhookEvents : DEFAULT_WEBHOOK_EVENTS;
      if (!allowed.includes(record.kind)) {
        return { sent: false, skipped: true, reason: 'event_filtered' };
      }
    }
    const safeTitle = await this.#service.redactText(record.title, { maxChars: 120 }).catch(() => record.title);
    const safeBody = await this.#service.redactText(record.body, { maxChars: 420 }).catch(() => record.body);
    return dispatchWebhook({
      url,
      title: safeTitle,
      body: safeBody,
      kind: record.kind,
      timestamp: record.createdAt,
      fetchImpl: this.#getFetch(),
    });
  }

  async #enqueueNotification(draft, { skipWebhook = false, forceWebhook = false } = {}) {
    const { pro, notif } = await this.#getConfig();
    const nowDate = this.#service.now();
    const nowIso = nowDate.toISOString();
    const state = await this.#service.home.readAssistantState();
    const existing = Array.isArray(state.notifications) ? state.notifications : [];
    const fpMap = state.notifiedFingerprints && typeof state.notifiedFingerprints === 'object'
      ? { ...state.notifiedFingerprints }
      : {};

    const fp = String(draft.fingerprint ?? '').trim();
    if (fp) {
      const dupActive = existing.find((n) => n.fingerprint === fp && !n.dismissedAt);
      if (dupActive) {
        return { created: false, duplicate: true, notification: dupActive };
      }
      if (draft.dedupeOnce && fpMap[fp]) {
        return { created: false, duplicate: true, notification: null };
      }
    }

    const record = {
      id: newNotificationId(),
      fingerprint: fp || `ephemeral:${Date.now()}`,
      kind: NOTIFICATION_KINDS.includes(draft.kind) ? draft.kind : 'due',
      severity: draft.severity === 'high' ? 'high' : 'normal',
      title: String(draft.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
      body: String(draft.body ?? '').replace(/\s+/g, ' ').trim().slice(0, 400),
      createdAt: nowIso,
      readAt: null,
      dismissedAt: null,
      snoozedUntil: null,
      action: draft.action && typeof draft.action === 'object' ? draft.action : { type: 'none' },
      webhookSentAt: null,
    };

    let webhookRes = { sent: false, skipped: true };
    if (!skipWebhook) {
      webhookRes = await this.#maybeSendWebhook(record, { notif, pro, nowDate, force: forceWebhook });
      if (webhookRes.sent) {
        record.webhookSentAt = nowIso;
      }
    }

    if (fp) {
      fpMap[fp] = nowIso;
    }
    const prunedFp = Object.fromEntries(
      Object.entries(fpMap)
        .sort((a, b) => String(b[1]).localeCompare(String(a[1])))
        .slice(0, MAX_NOTIFIED_FINGERPRINTS),
    );
    const nextList = [record, ...existing.filter((n) => n.id !== record.id)].slice(0, MAX_STORED_NOTIFICATIONS);

    await this.#service.home.writeAssistantState({
      notifications: nextList,
      notifiedFingerprints: prunedFp,
    });

    return { created: true, duplicate: false, notification: record, webhook: webhookRes };
  }

  /**
   * 独立 0-Token active.md 到期/临期巡检（彻底不受 assistant-dreamer 的 no_delta 与冷却阻塞）。
   */
  async scanDueItems({ trigger = 'auto', force = false } = {}) {
    const { settings, pro, notif } = await this.#getConfig();
    const nowDate = this.#service.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    if (!force) {
      if (notif.dueReminders === false || pro.nudgeEnabled === false) {
        return { ok: true, skipped: true, reason: 'disabled', createdCount: 0, dueCount: 0 };
      }
      if (trigger === 'auto' && isWithinQuietHours(nowDate, pro.quietHours)) {
        return { ok: true, skipped: true, reason: 'quiet_hours', createdCount: 0, dueCount: 0 };
      }
    }

    const assistantDir = this.#service.home.effectiveAssistantPath(settings);
    const memDir = path.join(assistantDir, '.memory');
    const activePath = path.join(memDir, 'active.md');
    const focusPath = path.join(memDir, 'focus.md');
    const activeRaw = existsSync(activePath) ? await readFile(activePath, 'utf8').catch(() => '') : '';
    const sourceText = isOwnedAssistantLayerFile(activeRaw)
      ? activeRaw
      : (existsSync(focusPath) ? await readFile(focusPath, 'utf8').catch(() => '') : activeRaw);

    const dueItems = parseDueActiveItems(sourceText, nowMs);
    const state = await this.#service.home.readAssistantState();
    const existing = Array.isArray(state.notifications) ? state.notifications : [];
    const fpMap = state.notifiedFingerprints && typeof state.notifiedFingerprints === 'object'
      ? state.notifiedFingerprints
      : {};

    // 自动清理已经完成/取消或期限已被改远的旧到期提醒，避免提醒条残留幽灵项
    const activeDueFingerprints = new Set(dueItems.map((it) => `due:${it.id}:${it.due}`));
    let cleanedStale = false;
    const syncedList = existing.map((n) => {
      if (n.kind === 'due' && !n.dismissedAt && !activeDueFingerprints.has(n.fingerprint)) {
        cleanedStale = true;
        return { ...n, dismissedAt: nowIso, readAt: n.readAt || nowIso };
      }
      return n;
    });
    if (cleanedStale) {
      await this.#service.home.writeAssistantState({ notifications: syncedList });
    }

    const created = [];
    for (const item of dueItems) {
      const fp = `due:${item.id}:${item.due}`;
      const prev = syncedList.find((n) => n.fingerprint === fp);
      if (prev && !prev.dismissedAt) continue;
      if (prev?.snoozedUntil && Date.parse(prev.snoozedUntil) > nowMs) continue;
      if (!force && fpMap[fp]) continue;

      const label = item.overdue ? '已过期限' : '即将到期';
      const title = `⏰ 事项${label}：${item.title.slice(0, 64)}`;
      const body = `${item.overdue ? '已过截止日' : '截止日'} ${item.due}${item.project ? ` · 关联 ${item.project}` : ''} — 点击进个人助理处理，或一键推迟 / 标为完成。`;
      const prompt = `关于到期事项「${item.title}」（期限 ${item.due}），帮我快速梳理一下当前状态和下一步该怎么推进。`;
      const res = await this.#enqueueNotification({
        fingerprint: fp,
        kind: 'due',
        severity: 'high',
        title,
        body,
        dedupeOnce: !force,
        action: {
          type: 'assistant_draft',
          entryId: item.id,
          due: item.due,
          title: item.title,
          project: item.project || null,
          prompt,
        },
      });
      if (res.created && res.notification) {
        created.push(res.notification);
      }
    }

    return {
      ok: true,
      skipped: false,
      dueCount: dueItems.length,
      createdCount: created.length,
      created,
    };
  }

  /**
   * 异步只读跨项目委托完成/失败时写入交付提醒。
   */
  async recordDelegationResult(record) {
    if (!record || !record.id) return { created: false, skipped: true };
    const { notif } = await this.#getConfig();
    if (notif.delegationAlerts === false) {
      return { created: false, skipped: true, reason: 'disabled' };
    }
    const ok = record.status === 'completed';
    const title = ok
      ? `✅ ${record.workspaceName} 调研已完成`
      : `⚠️ ${record.workspaceName} 调研未完成`;
    const parts = [record.summary || record.error || record.task];
    if (record.artifactPath) parts.push(`成品已落盘：${record.artifactPath}`);
    const body = parts.filter(Boolean).join(' · ');
    const prompt = ok
      ? `我刚看到「${record.workspaceName}」的只读调研已完成${record.artifactPath ? `（成品 ${record.artifactPath}）` : ''}，帮我重点讲下核心结论和建议的下一步。`
      : `「${record.workspaceName}」的只读调研未顺利完成（${record.error || record.status}），帮我看下怎么补查或换种方式推进。`;
    return this.#enqueueNotification({
      fingerprint: `delegation:${record.id}`,
      kind: 'delegation',
      severity: ok ? 'normal' : 'high',
      title,
      body,
      dedupeOnce: true,
      action: {
        type: 'assistant_draft',
        delegationId: record.id,
        workspaceId: record.workspaceId,
        workspaceName: record.workspaceName,
        artifactPath: record.artifactPath || null,
        entryId: record.activeEntryId || null,
        prompt,
      },
    });
  }

  /**
   * 周期复盘会话创建后同步写一条提醒，避免静默沉在侧边栏被忽略。
   */
  async recordCadenceSession({ sessionId, label = '定期' } = {}) {
    if (!sessionId) return { created: false, skipped: true };
    return this.#enqueueNotification({
      fingerprint: `cadence:${sessionId}`,
      kind: 'cadence',
      severity: 'normal',
      title: `🧭 个人助理${label}复盘已生成`,
      body: '已结合近期进展与记忆整理好一份简洁复盘，点击直接查看。',
      dedupeOnce: true,
      action: {
        type: 'open_session',
        sessionId,
      },
    });
  }

  /**
   * 观测跨项目会话状态跳变（仅在首次建基线之后，由运行中跳变为「等你拍板」或「刚跑完」时触发一次）。
   */
  async observeSessionTransitions(activeSessions) {
    const list = Array.isArray(activeSessions) ? activeSessions : [];
    const { notif } = await this.#getConfig();

    const currentMap = new Map();
    for (const s of list) {
      if (!s?.sessionId) continue;
      currentMap.set(s.sessionId, {
        running: s.running === true,
        waitingUser: s.waitingUser === true,
        completionUnread: s.completionUnread === true,
        completionFailed: s.completionFailed === true,
        pendingQuestion: String(s.pendingQuestion ?? '').trim(),
        lastSummary: String(s.lastSummary ?? '').trim(),
        workspaceId: s.workspaceId || null,
        workspaceName: s.workspaceName || '工作区',
        title: s.title || s.workspaceName || '会话',
        updatedAt: s.updatedAt || null,
      });
    }

    if (!this.#seededSessions) {
      this.#seenSessions = currentMap;
      this.#seededSessions = true;
      await this.#reconcileSessionNotifications(currentMap).catch(() => {});
      return { seeded: true, createdCount: 0 };
    }

    await this.#reconcileSessionNotifications(currentMap).catch(() => {});

    let createdCount = 0;
    for (const [sid, cur] of currentMap) {
      const prev = this.#seenSessions.get(sid) ?? null;

      // 1. 进入「等你拍板」（新会话直接卡确认，或从非等待态切入等待态）
      if (notif.sessionWaitingAlerts !== false && cur.waitingUser && (!prev || !prev.waitingUser)) {
        const qSig = (cur.pendingQuestion || cur.updatedAt || 'wait').slice(0, 48);
        const res = await this.#enqueueNotification({
          fingerprint: `waiting:${sid}:${qSig}`,
          kind: 'waiting',
          severity: 'high',
          title: `✋ ${cur.workspaceName} 正在等你拍板`,
          body: cur.pendingQuestion || cur.lastSummary || cur.title,
          dedupeOnce: true,
          action: {
            type: 'open_session',
            sessionId: sid,
            workspaceId: cur.workspaceId,
            workspaceName: cur.workspaceName,
            title: cur.title,
          },
        });
        if (res.created) createdCount += 1;
      }

      // 2. 由「运行中」变为「已完成 / 失败」（不再依赖前端独占字段 completionUnread）
      if (
        notif.sessionDoneAlerts !== false
        && prev?.running
        && !cur.running
        && !cur.waitingUser
      ) {
        const tsSig = String(cur.updatedAt || 'done').slice(0, 32);
        const res = await this.#enqueueNotification({
          fingerprint: `done:${sid}:${tsSig}`,
          kind: 'done',
          severity: cur.completionFailed ? 'high' : 'normal',
          title: cur.completionFailed
            ? `⚠️ ${cur.workspaceName} 会话执行异常`
            : `✅ ${cur.workspaceName} 会话已跑完`,
          body: cur.lastSummary || cur.title,
          dedupeOnce: true,
          action: {
            type: 'open_session',
            sessionId: sid,
            workspaceId: cur.workspaceId,
            workspaceName: cur.workspaceName,
            title: cur.title,
          },
        });
        if (res.created) createdCount += 1;
      }
    }

    this.#seenSessions = currentMap;
    return { seeded: false, createdCount };
  }

  /**
   * 当会话已不再等待确认或重新开始运行时，自动核销对应的过期 waiting/done 提醒，避免未读角标常驻消不掉。
   */
  async #reconcileSessionNotifications(currentMap) {
    const state = await this.#service.home.readAssistantState();
    const list = Array.isArray(state.notifications) ? state.notifications : [];
    const nowIso = this.#service.now().toISOString();
    let changed = false;
    const nextList = list.map((n) => {
      if (n.dismissedAt) return n;
      if (n.kind === 'test') {
        changed = true;
        return { ...n, readAt: n.readAt || nowIso, dismissedAt: nowIso };
      }
      const sid = n.action?.sessionId;
      if (!sid) return n;
      const cur = currentMap.get(sid) ?? null;
      if (n.kind === 'waiting' && (!cur || !cur.waitingUser)) {
        changed = true;
        return { ...n, readAt: n.readAt || nowIso, dismissedAt: nowIso };
      }
      if (n.kind === 'done' && (!cur || cur.running || cur.waitingUser)) {
        changed = true;
        return { ...n, readAt: n.readAt || nowIso, dismissedAt: nowIso };
      }
      return n;
    });
    if (changed) {
      await this.#service.home.writeAssistantState({ notifications: nextList });
    }
  }

  /**
   * 列出当前提醒（默认排除已忽略项与历史残留 test 项；用于前端轮询、首页轻提醒条与浏览器系统通知）。
   */
  async listNotifications({ includeDismissed = false, limit = 15 } = {}) {
    const { pro, notif } = await this.#getConfig();
    const nowDate = this.#service.now();
    const nowIso = nowDate.toISOString();
    const state = await this.#service.home.readAssistantState();
    const rawAll = Array.isArray(state.notifications) ? state.notifications : [];
    const hadStaleTest = rawAll.some((n) => n.kind === 'test' && !n.dismissedAt);
    const all = hadStaleTest
      ? rawAll.map((n) => (n.kind === 'test' && !n.dismissedAt ? { ...n, readAt: n.readAt || nowIso, dismissedAt: nowIso } : n))
      : rawAll;
    if (hadStaleTest) {
      await this.#service.home.writeAssistantState({ notifications: all }).catch(() => {});
    }
    const filtered = includeDismissed
      ? all
      : all.filter((n) => !n.dismissedAt && n.kind !== 'test');
    const items = filtered.slice(0, Math.max(1, Math.min(30, Number(limit) || 15)));
    const unreadCount = all.filter((n) => !n.dismissedAt && !n.readAt && n.kind !== 'test').length;
    const bannerItems = all.filter((n) => !n.dismissedAt && (n.kind === 'due' || n.kind === 'delegation' || n.kind === 'cadence')).slice(0, 5);
    return {
      ok: true,
      notifications: items,
      bannerItems,
      unreadCount,
      quietNow: isWithinQuietHours(nowDate, pro.quietHours),
      webhookConfigured: Boolean(String(notif.webhookUrl ?? '').trim()),
      webhookProvider: detectWebhookProvider(notif.webhookUrl),
      settings: notif,
    };
  }

  /**
   * 对提醒执行动作：read / dismiss / snooze（真实改写 active.md 期限）/ complete（归档 active.md 事项）/ clear_all。
   */
  async actOnNotification({ id, action = 'dismiss', snoozeDays = 1 } = {}) {
    const cleanAction = String(action ?? 'dismiss').trim().toLowerCase();
    if (!['read', 'dismiss', 'snooze', 'complete', 'clear_all'].includes(cleanAction)) {
      throw new FleetServiceError('INVALID_INPUT', `unsupported notification action: ${action}`);
    }

    const nowDate = this.#service.now();
    const nowIso = nowDate.toISOString();
    const state = await this.#service.home.readAssistantState();
    const list = Array.isArray(state.notifications) ? state.notifications : [];

    if (cleanAction === 'clear_all') {
      const nextList = list.map((n) => (n.dismissedAt ? n : { ...n, readAt: n.readAt || nowIso, dismissedAt: nowIso }));
      await this.#service.home.writeAssistantState({ notifications: nextList });
      return { ok: true, action: 'clear_all' };
    }

    const cleanId = String(id ?? '').trim();
    if (!cleanId) {
      throw new FleetServiceError('INVALID_INPUT', 'notification id is required');
    }
    const target = list.find((n) => n.id === cleanId);
    if (!target) {
      throw new FleetServiceError('NOT_FOUND', `notification not found: ${cleanId}`);
    }

    let nextDue = null;
    if (cleanAction === 'snooze') {
      const days = Math.max(1, Math.min(30, Math.round(Number(snoozeDays) || 1)));
      nextDue = addDaysYmd(target.action?.due, days, nowDate);
      if (target.action?.entryId && this.#service.assistantMemory) {
        await this.#service.assistantMemory.write({
          action: 'upsert_active',
          entryId: target.action.entryId,
          title: target.action.title || target.title.replace(/^⏰\s*事项[^：]+：/, ''),
          due: nextDue,
          confidence: 'fact',
          source: 'reminder:snooze',
          callerRole: 'assistant',
        }).catch(() => {});
      }
    } else if (cleanAction === 'complete') {
      if (target.action?.entryId && this.#service.assistantMemory) {
        await this.#service.assistantMemory.write({
          action: 'complete_active',
          entryId: target.action.entryId,
          title: target.action.title || '',
          outcome: 'completed',
          reason: '用户在提醒条一键标为完成',
          confidence: 'fact',
          source: 'reminder:complete',
          callerRole: 'assistant',
        }).catch(() => {});
      }
    }

    const nextList = list.map((n) => {
      if (n.id !== cleanId) return n;
      if (cleanAction === 'read') {
        return { ...n, readAt: n.readAt || nowIso };
      }
      if (cleanAction === 'snooze') {
        const snoozeUntilIso = new Date(nowDate.getTime() + Math.max(1, Number(snoozeDays) || 1) * DAY_MS).toISOString();
        return { ...n, readAt: n.readAt || nowIso, dismissedAt: nowIso, snoozedUntil: snoozeUntilIso };
      }
      return { ...n, readAt: n.readAt || nowIso, dismissedAt: nowIso };
    });

    await this.#service.home.writeAssistantState({ notifications: nextList });
    if (cleanAction === 'snooze' || cleanAction === 'complete') {
      await this.#service.refreshAssistantBriefingCache().catch(() => {});
    }

    return {
      ok: true,
      id: cleanId,
      action: cleanAction,
      ...(nextDue ? { nextDue } : {}),
    };
  }

  /**
   * 发送一条测试提醒（支持测试 Web 浏览器通知与/或当前填写的 Webhook URL）。
   */
  async sendTestNotification({ channel = 'all', webhookUrl = null } = {}) {
    const { notif } = await this.#getConfig();
    const nowDate = this.#service.now();
    const nowIso = nowDate.toISOString();
    const effectiveUrl = webhookUrl !== null && webhookUrl !== undefined
      ? String(webhookUrl).trim()
      : String(notif.webhookUrl ?? '').trim();

    const title = '🔔 DSH轻舰队测试通知';
    const body = '桌面浏览器通知与提醒通道工作正常——到期事项、异步调研结果与会话待确认都会按此方式提醒你。';

    let testNotification = null;
    if (channel === 'all' || channel === 'web') {
      // 测试通知不落库为持久化未读条目，避免浏览器标签页出现消不掉的未读数字
      testNotification = {
        id: newNotificationId(),
        fingerprint: `test:${Date.now()}`,
        kind: 'test',
        severity: 'normal',
        title,
        body,
        createdAt: nowIso,
        readAt: nowIso,
        dismissedAt: nowIso,
        snoozedUntil: null,
        action: { type: 'none' },
        webhookSentAt: null,
      };
    }

    let webhookResult = { sent: false, skipped: true, reason: 'not_requested' };
    if (channel === 'all' || channel === 'webhook') {
      if (effectiveUrl) {
        webhookResult = await dispatchWebhook({
          url: effectiveUrl,
          title,
          body,
          kind: 'test',
          timestamp: nowIso,
          fetchImpl: this.#getFetch(),
        });
      } else {
        webhookResult = { sent: false, skipped: true, reason: 'not_configured' };
      }
    }

    return {
      ok: true,
      channel,
      notification: testNotification,
      webhook: webhookResult,
    };
  }
}
