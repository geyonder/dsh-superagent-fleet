// Post-Turn Auto-Relay（v0.5.1）：
// - 监听 agent/status 真实 running -> idle 跃迁（排除内部会话、活跃 Scout、cancel/error/waiting-user）
// - 20s 防抖（用户继续追问自动取消）+ (sessionId, lastAssistantSeq) 去重 + 实质变动门槛
// - settings.autoUpdateNowEnabled 开关（默认开启，可切手动确认）
// - 8 类密钥拦截 + <=60 行预算 + 内容骤减防幻觉 + workspacePath 串行写锁 + mtime/sha256 乐观并发保护 + 一键撤回

import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { detectSecret } from './home.js';
import { callSimpleLlm } from './llm-router.js';
import { atomicWriteAbs, FleetServiceError, isBlockingPendingInput } from './service-shared.js';

export const RELAY_DEBOUNCE_MS = 20_000;
export const RELAY_MAX_STORED = 40;
export const NOW_MAX_LINES = 60;

const READ_ONLY_TOOL_NAMES = new Set([
  'read',
  'read_image',
  'glob',
  'grep',
  'working_directory',
  'session_search',
  'session_trace',
  'session_event_read',
  'session_event_search',
  'session_event_trace',
  'web_search',
  'web_fetch',
  'fleet_git_inspect',
  'fleet_panorama',
  'fleet_workspaces',
  'fleet_memory',
  'fleet_bot_read',
  'fleet_bots',
  'fleet_pulse',
  'fleet_me_read',
]);

function sha256(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

function countLines(text) {
  if (!text) return 0;
  return String(text).trimEnd().split(/\r?\n/).length;
}

function trimLines(text, maxLines = NOW_MAX_LINES) {
  const lines = String(text ?? '').trimEnd().split(/\r?\n/);
  if (lines.length <= maxLines) return `${lines.join('\n')}\n`;
  return `${lines.slice(0, maxLines).join('\n')}\n`;
}

function extractTextFromContent(content) {
  if (!Array.isArray(content)) return '';
  return content
    .filter((c) => c?.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n')
    .trim();
}

function buildCompactDiffPreview(beforeText, afterText, maxLines = 18) {
  const beforeLines = String(beforeText ?? '').split(/\r?\n/);
  const afterLines = String(afterText ?? '').split(/\r?\n/);
  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);
  const diff = [];
  for (const line of beforeLines) {
    if (line.trim() && !afterSet.has(line)) {
      diff.push(`- ${line}`);
      if (diff.length >= maxLines) break;
    }
  }
  for (const line of afterLines) {
    if (line.trim() && !beforeSet.has(line)) {
      diff.push(`+ ${line}`);
      if (diff.length >= maxLines) break;
    }
  }
  if (diff.length === 0) return '(no line-level diff)';
  return diff.join('\n').slice(0, 2000);
}

export function deterministicUpdateNowContent({ existingText, sessionTitle, summaryText, nowDate }) {
  const dateStr = nowDate.toISOString().slice(0, 10);
  const oneLine = String(summaryText ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  const bullet = `- **${dateStr}**｜${sessionTitle ? `${sessionTitle}：` : ''}${oneLine}`;

  const raw = String(existingText ?? '').trim();
  if (!raw) {
    return trimLines([
      '# NOW（当前工作面）',
      '',
      `> 更新日期：${dateStr}`,
      '',
      '## 当前进展',
      '',
      bullet,
      '',
    ].join('\n'));
  }

  let lines = raw.split(/\r?\n/);
  let updatedDate = false;
  lines = lines.map((line) => {
    if (!updatedDate && /^>\s*更新日期：/.test(line)) {
      updatedDate = true;
      return line.replace(/(\d{4}-\d{2}-\d{2})/, dateStr);
    }
    return line;
  });

  if (lines.some((l) => l.trim() === bullet)) {
    return trimLines(lines.join('\n'));
  }

  const sectionIdx = lines.findIndex((l) => /^##\s*(当前|最新|现状|进展|基线|NOW)/i.test(l.trim()));
  if (sectionIdx >= 0) {
    let insertAt = sectionIdx + 1;
    while (insertAt < lines.length && lines[insertAt].trim() === '') insertAt += 1;
    lines.splice(insertAt, 0, bullet);
  } else {
    lines.push('', '## 最新进展', '', bullet);
  }

  // 若超 60 行，优先从末尾非标题历史项或过长列表裁切，尽量保住核心头部与新增条目
  while (lines.length > NOW_MAX_LINES) {
    let dropIdx = -1;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const t = lines[i].trim();
      if (t !== bullet && !t.startsWith('#') && !t.startsWith('>')) {
        dropIdx = i;
        break;
      }
    }
    if (dropIdx === -1) {
      lines.pop();
    } else {
      lines.splice(dropIdx, 1);
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

export function suggestNextStep({ workspace, sessionTitle = '', summaryText = '' } = {}) {
  const text = `${sessionTitle} ${summaryText}`.toLowerCase();
  const hasDirty = (workspace?.pulse?.dirtyCount ?? 0) > 0;
  if (hasDirty && !/test|验证|测试|通过|pass/.test(text)) {
    return {
      kind: 'verify',
      label: '去跑验证并收尾提交 →',
      prompt: '请运行本项目的测试与静态检查，核对 git diff 后决定是否清理或提交改动。',
    };
  }
  if (/修复|实现|完成|新增|重构|passed|通过/.test(text)) {
    return {
      kind: 'review',
      label: '复核改动并接力下一项 →',
      prompt: '请结合 .memory/NOW.md 的最新进展，检查本次改动边界、遗留待办并安排下一步。',
    };
  }
  return {
    kind: 'continue',
    label: '继续推进本项目 →',
    prompt: '结合当前现场与 .memory/NOW.md，我们继续推进下一步工作。',
  };
}

export function evaluateSubstantiveTurn(records = []) {
  if (!Array.isArray(records) || records.length === 0) {
    return { eligible: false, reason: 'empty-events' };
  }
  const normalized = records
    .map((r) => r?.event ?? r)
    .filter((ev) => ev && typeof ev === 'object')
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));

  if (normalized.length === 0) return { eligible: false, reason: 'empty-events' };

  const last = normalized[normalized.length - 1];
  const lastType = String(last?.type ?? '');
  if (
    lastType === 'turn/canceled'
    || lastType === 'turn/cancelled'
    || lastType === 'turn/error'
    || lastType === 'agent/error'
    || lastType === 'approval/asked'
  ) {
    return { eligible: false, reason: `interrupted:${lastType}` };
  }

  let lastAssistant = null;
  let lastUserIdx = -1;
  for (let i = normalized.length - 1; i >= 0; i -= 1) {
    const ev = normalized[i];
    if (!lastAssistant && ev.type === 'assistant/message') {
      lastAssistant = ev;
    }
    if (ev.type === 'user/message') {
      lastUserIdx = i;
      break;
    }
  }
  if (!lastAssistant) {
    return { eligible: false, reason: 'no-assistant-message' };
  }

  const assistantText = extractTextFromContent(lastAssistant.data?.message?.content);
  if (!assistantText) {
    return { eligible: false, reason: 'empty-assistant-text' };
  }

  const turnSlice = lastUserIdx >= 0 ? normalized.slice(lastUserIdx) : normalized;
  let hasWriteOrExecTool = false;
  let hasAnyTool = false;
  for (const ev of turnSlice) {
    if (ev.type === 'tool/call') {
      hasAnyTool = true;
      const toolName = String(ev.data?.name ?? '');
      if (toolName === 'ask_user_question' || toolName === 'ask_user') {
        return { eligible: false, reason: 'waiting-user-question' };
      }
      if (!READ_ONLY_TOOL_NAMES.has(toolName)) {
        if (toolName === 'str_replace_editor') {
          let args = ev.data?.arguments;
          if (typeof args === 'string') {
            try { args = JSON.parse(args); } catch { args = null; }
          }
          if (args?.command !== 'view') hasWriteOrExecTool = true;
        } else {
          hasWriteOrExecTool = true;
        }
      }
    }
  }

  const substantialText = assistantText.length >= 80
    && /完成|已修改|已实现|修复|新增|更新|通过|结果|结论|建议|验证|created|updated|fixed|implemented|passed/i.test(assistantText);

  const shouldUpdateNow = hasWriteOrExecTool || substantialText;
  return {
    eligible: true,
    shouldUpdateNow,
    hasWriteOrExecTool,
    hasAnyTool,
    lastAssistantSeq: typeof lastAssistant.seq === 'number' ? lastAssistant.seq : null,
    assistantText,
  };
}

export class RelayManager {
  #controlRoot;
  #filePath;
  #now;
  #debounceMs;
  #loadPromise = null;
  #relays = [];
  #byId = new Map();
  #timers = new Map();
  #wasRunning = new Set();
  #lastProcessedSeq = new Map();
  #workspaceLocks = new Map();

  constructor({ controlRoot, now = () => new Date(), debounceMs = RELAY_DEBOUNCE_MS } = {}) {
    this.#controlRoot = controlRoot;
    this.#filePath = path.join(controlRoot, '.fleet', 'relays.json');
    this.#now = now;
    this.#debounceMs = debounceMs;
  }

  async ensureLoaded() {
    if (!this.#loadPromise) {
      this.#loadPromise = (async () => {
        try {
          const raw = await readFile(this.#filePath, 'utf8');
          const parsed = JSON.parse(raw);
          const list = Array.isArray(parsed?.relays) ? parsed.relays : [];
          for (const item of list) {
            if (!item || typeof item !== 'object' || !item.id || !item.sessionId) continue;
            const copy = { ...item };
            this.#relays.push(copy);
            this.#byId.set(copy.id, copy);
            if (typeof copy.lastAssistantSeq === 'number') {
              const prev = this.#lastProcessedSeq.get(copy.sessionId) ?? -1;
              if (copy.lastAssistantSeq > prev) {
                this.#lastProcessedSeq.set(copy.sessionId, copy.lastAssistantSeq);
              }
            }
          }
        } catch {
          // 文件不存在或不可读时从空开始
        }
      })();
    }
    return this.#loadPromise;
  }

  async #persist() {
    if (this.#relays.length > RELAY_MAX_STORED) {
      const removed = this.#relays.splice(RELAY_MAX_STORED);
      for (const item of removed) this.#byId.delete(item.id);
    }
    await atomicWriteAbs(
      this.#filePath,
      JSON.stringify({ version: 1, updatedAt: this.#now().toISOString(), relays: this.#relays }, null, 2) + '\n',
    );
  }

  #withWorkspaceLock(workspacePath, fn) {
    const key = path.resolve(String(workspacePath));
    const prev = this.#workspaceLocks.get(key) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.catch(() => {});
    this.#workspaceLocks.set(key, tail);
    tail.then(() => {
      if (this.#workspaceLocks.get(key) === tail) {
        this.#workspaceLocks.delete(key);
      }
    });
    return run;
  }

  dispose() {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }

  async listRelays({ includeClosed = false } = {}) {
    await this.ensureLoaded();
    const list = includeClosed
      ? this.#relays
      : this.#relays.filter((r) => r.status !== 'dismissed');
    return list.map((r) => structuredClone(r));
  }

  getById(relayId) {
    const found = this.#byId.get(relayId);
    return found ? structuredClone(found) : null;
  }

  cancelPending(sessionId) {
    const timer = this.#timers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.#timers.delete(sessionId);
    }
  }

  observeAgentStatus({ sessionId, status, isExcluded = () => false, onReady }) {
    if (typeof sessionId !== 'string' || !sessionId) return;
    if (status === 'running') {
      this.#wasRunning.add(sessionId);
      this.cancelPending(sessionId);
      return;
    }
    if (status === 'idle' && this.#wasRunning.has(sessionId)) {
      this.#wasRunning.delete(sessionId);
      if (isExcluded(sessionId)) return;
      this.cancelPending(sessionId);
      if (!Number.isFinite(this.#debounceMs) || this.#debounceMs <= 0) {
        Promise.resolve().then(() => onReady?.(sessionId)).catch(() => {});
        return;
      }
      const timer = setTimeout(() => {
        this.#timers.delete(sessionId);
        Promise.resolve().then(() => onReady?.(sessionId)).catch(() => {});
      }, this.#debounceMs);
      if (typeof timer.unref === 'function') timer.unref();
      this.#timers.set(sessionId, timer);
    }
  }

  async processIdleSession(svc, sessionId) {
    await this.ensureLoaded();
    if (!sessionId || svc.isInternalSession(sessionId) || svc.isScoutSession(sessionId)) {
      return null;
    }

    const sessions = svc.sessions;
    if (!sessions || typeof sessions.events !== 'function') return null;

    const meta = typeof sessions.get === 'function'
      ? await sessions.get(sessionId).catch(() => null)
      : null;

    // 排除阻塞提问状态
    if (meta?.runtime && isBlockingPendingInput(meta.runtime)) {
      return null;
    }

    const evRes = await sessions.events({ sessionId, maxMessages: 30 }).catch(() => null);
    const check = evaluateSubstantiveTurn(evRes?.records ?? []);
    if (!check.eligible) return null;

    const seqKey = check.lastAssistantSeq ?? 0;
    const prevSeq = this.#lastProcessedSeq.get(sessionId) ?? -1;
    if (check.lastAssistantSeq !== null && seqKey <= prevSeq) {
      return null;
    }

    // 解析目标工作区（仅已接管且非系统工作区才会刷新 NOW.md）
    const settings = await svc.home.readSettings();
    const discovered = await svc.listDiscoveredWorkspaces().catch(() => []);
    const cwdCanon = typeof meta?.cwd === 'string' && meta.cwd ? path.resolve(meta.cwd) : '';
    const ws = discovered.find((w) => {
      if (Array.isArray(w.sessionIds) && w.sessionIds.includes(sessionId)) return true;
      return Boolean(cwdCanon && w.path && path.resolve(w.path) === cwdCanon);
    }) ?? null;

    if (!ws || !ws.adopted || !ws.path) {
      return null;
    }

    const redactedSummary = await svc.redactText(check.assistantText.slice(0, 800));
    const nowFile = path.join(ws.path, '.memory', 'NOW.md');
    const canTouchNow = Boolean(check.shouldUpdateNow && ws.memoryEnabled && existsSync(nowFile));

    let nowResult = {
      nowUpdateStatus: check.shouldUpdateNow ? 'skipped_no_memory' : 'skipped_chitchat',
      proposedNowContent: null,
      diffPreview: null,
      backupPath: null,
      beforeHash: null,
      afterHash: null,
      reason: check.shouldUpdateNow ? 'workspace memory not enabled' : 'non-substantive turn',
    };

    if (canTouchNow) {
      nowResult = await this.#withWorkspaceLock(ws.path, async () => {
        if (this.#wasRunning.has(sessionId)) {
          return {
            nowUpdateStatus: 'skipped_resumed',
            proposedNowContent: null,
            diffPreview: null,
            backupPath: null,
            beforeHash: null,
            afterHash: null,
            reason: 'session resumed while preparing relay',
          };
        }
        return this.#prepareAndMaybeWriteNow({
          svc,
          settings,
          ws,
          nowFile,
          sessionTitle: meta?.title || ws.title || '',
          summaryText: redactedSummary,
        });
      });
    }
    if (this.#wasRunning.has(sessionId)) {
      return null;
    }

    const nextStep = suggestNextStep({
      workspace: ws,
      sessionTitle: meta?.title || '',
      summaryText: redactedSummary,
    });

    const nowIso = this.#now().toISOString();
    const relay = {
      id: `relay_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      sessionId,
      sessionTitle: String(meta?.title || ws.title || sessionId).slice(0, 80),
      workspaceId: ws.id,
      workspaceName: ws.title || path.basename(ws.path),
      workspacePath: ws.path,
      lastAssistantSeq: check.lastAssistantSeq,
      summary: redactedSummary.slice(0, 320),
      nowUpdateStatus: nowResult.nowUpdateStatus,
      nowReason: nowResult.reason ?? null,
      proposedNowContent: nowResult.proposedNowContent,
      diffPreview: nowResult.diffPreview,
      backupPath: nowResult.backupPath,
      beforeHash: nowResult.beforeHash,
      afterHash: nowResult.afterHash,
      nextStep,
      status: 'active',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    if (check.lastAssistantSeq !== null) {
      this.#lastProcessedSeq.set(sessionId, check.lastAssistantSeq);
    }
    this.#relays.unshift(relay);
    this.#byId.set(relay.id, relay);
    await this.#persist();
    return structuredClone(relay);
  }

  async #prepareAndMaybeWriteNow({ svc, settings, ws, nowFile, sessionTitle, summaryText }) {
    const oldText = await readFile(nowFile, 'utf8');
    const oldStat = await stat(nowFile);
    const beforeHash = sha256(oldText);
    const oldLineCount = countLines(oldText);

    let candidateText = null;
    // 可选走低开销 LLM 精准刷新，失败或无 LLM 时无损回退确定性更新
    const llm = typeof svc.getLlm === 'function' ? svc.getLlm() : null;
    const modelSel = settings.modelRouting?.routerModel
      ?? (typeof svc.sessions?.modelCatalog === 'function'
        ? (await svc.sessions.modelCatalog().catch(() => null))?.default
        : null);
    if (llm && modelSel?.provider && modelSel?.model) {
      try {
        const res = await callSimpleLlm({
          llm,
          selection: modelSel,
          timeoutMs: 12000,
          maxTokens: 1200,
          systemPrompt: [
            '你是工作区记忆维护助手。请根据刚刚完成的会话摘要，更新 `.memory/NOW.md`。',
            '硬约束：1) 总行数严格 <= 60 行；2) 更新顶部更新日期；3) 保留未完成待办与核心基线，只把本轮新增结论合并进「当前进展/基线」；4) 绝不编造未发生事实或写入任何密钥；5) 只输出完整 Markdown 正文，不要代码块包裹。',
          ].join('\n'),
          userPrompt: [
            `今天日期：${this.#now().toISOString().slice(0, 10)}`,
            `会话标题：${sessionTitle}`,
            `本轮摘要：${summaryText}`,
            '',
            '旧 NOW.md：',
            oldText,
          ].join('\n'),
        });
        const cleaned = String(res?.text ?? '').replace(/^```(?:markdown|md)?\s*/i, '').replace(/```\s*$/i, '').trim();
        if (cleaned) {
          candidateText = `${cleaned}\n`;
        }
      } catch {
        candidateText = null;
      }
    }

    if (!candidateText) {
      candidateText = deterministicUpdateNowContent({
        existingText: oldText,
        sessionTitle,
        summaryText,
        nowDate: this.#now(),
      });
    }

    // 保护 1：<= 60 行预算
    if (countLines(candidateText) > NOW_MAX_LINES) {
      candidateText = trimLines(candidateText, NOW_MAX_LINES);
    }

    // 保护 2：8 类密钥硬拦截
    const secretHit = detectSecret(candidateText);
    if (secretHit) {
      return {
        nowUpdateStatus: 'blocked_secret',
        proposedNowContent: null,
        diffPreview: null,
        backupPath: null,
        beforeHash,
        afterHash: null,
        reason: `Secret detected (${secretHit})`,
      };
    }

    const diffPreview = buildCompactDiffPreview(oldText, candidateText);

    // 保护 3：防幻觉骤减保护（旧文档 >= 10 行且新内容长度跌破 50%，强制降级为待确认）
    const suspiciousShrink = oldLineCount >= 10 && candidateText.trim().length < Math.floor(oldText.trim().length * 0.5);
    if (suspiciousShrink) {
      return {
        nowUpdateStatus: 'pending_confirm',
        proposedNowContent: candidateText,
        diffPreview,
        backupPath: null,
        beforeHash,
        afterHash: null,
        reason: 'Suspicious content shrink (>50%), downgraded to manual confirmation',
      };
    }

    // 开关关闭：生成待确认预览卡
    if (settings.autoUpdateNowEnabled === false) {
      return {
        nowUpdateStatus: 'pending_confirm',
        proposedNowContent: candidateText,
        diffPreview,
        backupPath: null,
        beforeHash,
        afterHash: null,
        reason: 'autoUpdateNowEnabled is disabled',
      };
    }

    // 保护 4：写入前 mtime + sha256 乐观并发检查，撞车绝不静默覆盖
    const curStat = await stat(nowFile);
    const curText = await readFile(nowFile, 'utf8');
    if (curStat.mtimeMs !== oldStat.mtimeMs || sha256(curText) !== beforeHash) {
      return {
        nowUpdateStatus: 'pending_confirm',
        proposedNowContent: candidateText,
        diffPreview,
        backupPath: null,
        beforeHash: sha256(curText),
        afterHash: null,
        reason: 'NOW.md changed externally during update, downgraded to confirmation',
      };
    }

    // 备份并原子落盘
    const backupDir = path.join(this.#controlRoot, 'backups', 'now');
    await mkdir(backupDir, { recursive: true });
    const safeWs = String(ws.id).replace(/[^A-Za-z0-9_.-]/g, '_');
    const backupPath = path.join(backupDir, `${safeWs}-${this.#now().getTime()}.md`);
    await atomicWriteAbs(backupPath, oldText);
    await atomicWriteAbs(nowFile, candidateText);

    return {
      nowUpdateStatus: 'auto_applied',
      proposedNowContent: candidateText,
      diffPreview,
      backupPath,
      beforeHash,
      afterHash: sha256(candidateText),
      reason: null,
    };
  }

  async undoNowUpdate({ relayId, force = false } = {}) {
    await this.ensureLoaded();
    const relay = this.#byId.get(relayId);
    if (!relay) {
      throw new FleetServiceError('RELAY_NOT_FOUND', `Relay not found: ${relayId}`);
    }
    if (relay.nowUpdateStatus !== 'auto_applied' && relay.nowUpdateStatus !== 'manual_applied') {
      throw new FleetServiceError('RELAY_NOT_UNDOABLE', `Relay ${relayId} has no applied NOW.md update to undo`);
    }
    if (!relay.backupPath || !existsSync(relay.backupPath)) {
      throw new FleetServiceError('BACKUP_NOT_FOUND', 'NOW.md backup file is missing');
    }
    const nowFile = path.join(relay.workspacePath, '.memory', 'NOW.md');
    return this.#withWorkspaceLock(relay.workspacePath, async () => {
      const current = await readFile(nowFile, 'utf8').catch(() => null);
      if (current !== null && relay.afterHash && sha256(current) !== relay.afterHash && force !== true) {
        throw new FleetServiceError('CONFLICT', 'NOW.md was modified after this relay applied; pass force:true to overwrite');
      }
      const backupText = await readFile(relay.backupPath, 'utf8');
      await atomicWriteAbs(nowFile, backupText);
      relay.nowUpdateStatus = 'reverted';
      relay.updatedAt = this.#now().toISOString();
      await this.#persist();
      return structuredClone(relay);
    });
  }

  async applyPendingNow({ relayId } = {}) {
    await this.ensureLoaded();
    const relay = this.#byId.get(relayId);
    if (!relay) {
      throw new FleetServiceError('RELAY_NOT_FOUND', `Relay not found: ${relayId}`);
    }
    if (relay.nowUpdateStatus !== 'pending_confirm' || !relay.proposedNowContent) {
      throw new FleetServiceError('RELAY_NOT_APPLICABLE', `Relay ${relayId} is not awaiting NOW.md confirmation`);
    }
    const secretHit = detectSecret(relay.proposedNowContent);
    if (secretHit) {
      throw new FleetServiceError('SECRET_DETECTED', `Cannot apply NOW.md update containing secret (${secretHit})`);
    }
    const nowFile = path.join(relay.workspacePath, '.memory', 'NOW.md');
    return this.#withWorkspaceLock(relay.workspacePath, async () => {
      const curText = await readFile(nowFile, 'utf8').catch(() => '');
      const backupDir = path.join(this.#controlRoot, 'backups', 'now');
      await mkdir(backupDir, { recursive: true });
      const safeWs = String(relay.workspaceId).replace(/[^A-Za-z0-9_.-]/g, '_');
      const backupPath = path.join(backupDir, `${safeWs}-${this.#now().getTime()}.md`);
      await atomicWriteAbs(backupPath, curText);
      const bounded = trimLines(relay.proposedNowContent, NOW_MAX_LINES);
      await atomicWriteAbs(nowFile, bounded);
      relay.backupPath = backupPath;
      relay.beforeHash = sha256(curText);
      relay.afterHash = sha256(bounded);
      relay.nowUpdateStatus = 'manual_applied';
      relay.updatedAt = this.#now().toISOString();
      await this.#persist();
      return structuredClone(relay);
    });
  }

  async dismissRelay({ relayId } = {}) {
    await this.ensureLoaded();
    const relay = this.#byId.get(relayId);
    if (!relay) {
      throw new FleetServiceError('RELAY_NOT_FOUND', `Relay not found: ${relayId}`);
    }
    relay.status = 'dismissed';
    relay.updatedAt = this.#now().toISOString();
    await this.#persist();
    return structuredClone(relay);
  }
}

export function createUnifiedAgentStatusHandler(service) {
  const scoutWasRunning = new Set();
  return function onAgentStatus({ agent, status } = {}) {
    const sessionId = agent?.id;
    if (typeof sessionId !== 'string' || !sessionId) return;

    // 1. Scout Mode 空闲兜底收敛
    if (status === 'running') {
      scoutWasRunning.add(sessionId);
    } else if (status === 'idle' && scoutWasRunning.has(sessionId)) {
      scoutWasRunning.delete(sessionId);
      if (service.isScoutSession(sessionId)) {
        service.finalizeScoutOnIdle(sessionId).catch(() => {});
        return;
      }
    }

    // 2. Post-Turn Auto-Relay 20s 防抖接力
    service.relay.observeAgentStatus({
      sessionId,
      status,
      isExcluded: (sid) => service.isInternalSession(sid) || service.isScoutSession(sid),
      onReady: (sid) => service.processRelayIdleSession(sid),
    });
  };
}
