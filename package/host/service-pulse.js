// 面板首页全景聚合（activeSessions + .memory/NOW.md + 0 Token 建议）、AI 智能参谋与项目脉搏采集。
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { AGENTS_DOC_VERSION } from './home.js';
import { runPulseCollection } from './pulse.js';
import {
  atomicWriteAbs,
  canonicalize,
  extractQuestionFromSessionEvents,
  FleetServiceError,
  isBlockingPendingInput,
  newRequestId,
  structuredQuestionText,
  workspaceTitleMap,
} from './service-shared.js';
import { readWorkspaceNowDigest } from './workspace-memory.js';
import { callSimpleLlm } from './llm-router.js';
import { detectChiefSignals } from './chief-signals.js';

function isSystemWorkspacePath(wsPath, { controlCanon, sandboxCanon, expertsBase }) {
  if (!wsPath) return true;
  const p = path.resolve(wsPath);
  if (p === controlCanon) return true;
  if (sandboxCanon && p === sandboxCanon) return true;
  if (expertsBase && (p === expertsBase || p.startsWith(expertsBase + path.sep))) return true;
  return false;
}

async function collectPendingInbox(svc) {
  const botCreationProposals = [];
  const memoryPatches = [];
  try {
    const res = await svc.listBotCreationProposals();
    for (const p of res?.proposals ?? []) {
      if (!p?.expired) botCreationProposals.push(p);
    }
  } catch { /* 忽略 */ }
  try {
    for (const bot of await svc.home.listBots()) {
      const patches = await svc.home.listMemoryPatches(bot.id, { status: 'pending' });
      for (const patch of patches ?? []) {
        if (!patch?.expired) {
          memoryPatches.push({
            botId: bot.id,
            botName: bot.name,
            botKind: bot.kind,
            patch,
          });
        }
      }
    }
  } catch { /* 忽略 */ }
  return {
    botCreationProposals,
    memoryPatches,
    count: botCreationProposals.length + memoryPatches.length,
  };
}

function extractAssistantText(data) {
  const content = data?.message?.content;
  if (!Array.isArray(content)) return null;
  const text = content
    .filter((c) => c?.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text || null;
}

async function readAdvisorSnapshot(controlRoot) {
  const file = path.join(controlRoot, '.fleet', 'advisor-latest.json');
  try {
    const raw = await readFile(file, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function panelHome(svc) {
  const settings = await svc.home.readSettings();
  const router = await svc.routerStatus();
  const bots = await svc.home.listBots().catch(() => []);
  const pendingInbox = await collectPendingInbox(svc);
  const meProposals = typeof svc.listMeProposals === 'function'
    ? ((await svc.listMeProposals({ status: 'pending' }).catch(() => null))?.proposals ?? []).filter((p) => !p.expired)
    : [];
  const scoutRuns = typeof svc.listScoutRuns === 'function'
    ? await svc.listScoutRuns({ includeClosed: false }).catch(() => [])
    : [];
  const relays = typeof svc.listRelays === 'function'
    ? await svc.listRelays({ includeClosed: false }).catch(() => [])
    : [];
  const readyScoutCount = scoutRuns.filter((r) => r.status === 'ready').length;
  const pendingRelayCount = relays.filter((r) => r.nowUpdateStatus === 'pending_confirm').length;
  const pendingConfirmations = pendingInbox.count + meProposals.length + readyScoutCount + pendingRelayCount;
  const controlCanon = path.resolve(svc.controlRoot);
  const sandboxCanon = path.resolve(svc.home.effectiveSandboxPath(settings));
  const expertsBase = path.resolve(svc.home.effectiveGlobalMemoryRoot(settings), 'experts');
  const ignoredSet = new Set((settings.ignoredWorkspacePaths ?? []).map((p) => path.resolve(String(p))));

  const discovered = await svc.listDiscoveredWorkspaces();
  const dshList = svc.workspaceRegistry && typeof svc.workspaceRegistry.list === 'function'
    ? svc.workspaceRegistry.list()
    : [];
  const dshById = new Map(dshList.map((w) => [w.id, w]));
  const sessionToWs = new Map();
  const pathToWs = new Map();
  for (const ws of discovered) {
    if (ws.path) pathToWs.set(path.resolve(ws.path), ws);
    const dshWs = dshById.get(ws.id);
    for (const sid of dshWs?.sessionIds ?? []) {
      sessionToWs.set(sid, ws);
    }
  }

  const userWorkspaces = discovered.filter((w) => {
    if (!w.path) return false;
    const p = path.resolve(w.path);
    if (ignoredSet.has(p)) return false;
    return !isSystemWorkspacePath(p, { controlCanon, sandboxCanon, expertsBase });
  });

  const pulseSnap = (await pulseSnapshot(svc.controlRoot))?.snapshot ?? null;
  const pulseMap = new Map((pulseSnap?.workspaces ?? []).map((p) => [p.workspaceId, p]));
  const wsTitles = await workspaceTitleMap(svc);

  // 1. 活跃与近期会话（直接基于 DSH 原生会话与 runtime，不再依赖独立工单表）
  const activeSessions = [];
  const latestSessionByWs = new Map();
  const latestActivityByWs = new Map();
  const runningCountByWs = new Map();
  if (svc.sessions && typeof svc.sessions.list === 'function') {
    let rawList = [];
    try {
      rawList = await svc.sessions.list();
    } catch { rawList = []; }

    const candidates = (Array.isArray(rawList) ? rawList : [])
      .filter((s) => {
        if (!s?.sessionId) return false;
        if (s.blank === true) return false;
        if (svc.isInternalSession?.(s.sessionId)) return false;
        if (typeof s.title === 'string' && s.title.startsWith('[fleet-internal]')) return false;
        if (typeof s.cwd === 'string' && path.resolve(s.cwd) === controlCanon) return false;
        return true;
      })
      .sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0));

    for (const s of candidates) {
      const cwdCanon = typeof s.cwd === 'string' ? path.resolve(s.cwd) : null;
      const ws = sessionToWs.get(s.sessionId) ?? (cwdCanon ? pathToWs.get(cwdCanon) : null);
      const wsId = ws?.id ?? null;
      if (wsId && !latestSessionByWs.has(wsId)) {
        latestSessionByWs.set(wsId, s.sessionId);
      }
      if (wsId && Number.isFinite(Number(s.updatedAt))) {
        const ts = Number(s.updatedAt);
        if (ts > (latestActivityByWs.get(wsId) ?? 0)) {
          latestActivityByWs.set(wsId, ts);
        }
      }
      if (wsId && s.running === true) {
        runningCountByWs.set(wsId, (runningCountByWs.get(wsId) ?? 0) + 1);
      }
    }

    const topSessions = candidates
      .slice()
      .sort((a, b) => {
        const rDiff = (b.running === true ? 1 : 0) - (a.running === true ? 1 : 0);
        if (rDiff !== 0) return rDiff;
        return Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0);
      })
      .slice(0, 20);
    for (const s of topSessions) {
      const cwdCanon = typeof s.cwd === 'string' ? path.resolve(s.cwd) : null;
      const ws = sessionToWs.get(s.sessionId) ?? (cwdCanon ? pathToWs.get(cwdCanon) : null);
      const isSandbox = cwdCanon === sandboxCanon;
      const isExpert = Boolean(cwdCanon && cwdCanon.startsWith(expertsBase + path.sep));
      let rt = null;
      try {
        rt = await svc.sessions.runtimeOf(s.sessionId);
      } catch { rt = null; }
      const blocking = isBlockingPendingInput(rt);
      const waitingUser = rt?.runtime === 'waiting-user' || blocking;
      const running = rt?.runtime === 'running' || s.running === true;

      let pendingQuestion = null;
      if (waitingUser) {
        pendingQuestion = structuredQuestionText(rt);
        if (!pendingQuestion) {
          pendingQuestion = await extractQuestionFromSessionEvents(svc.sessions, s.sessionId);
        }
        if (pendingQuestion) {
          pendingQuestion = await svc.redactText(pendingQuestion);
        }
      }

      const lastSummary = await svc.readSessionSummaryCached(s.sessionId);
      const workspaceName = isSandbox
        ? 'fleet-sandbox'
        : (ws ? (wsTitles.get(ws.id) ?? ws.title ?? path.basename(ws.path)) : (cwdCanon ? path.basename(cwdCanon) : 'Session'));

      activeSessions.push({
        sessionId: s.sessionId,
        workspaceId: ws?.id ?? null,
        workspaceName,
        cwd: s.cwd ?? null,
        title: s.title || workspaceName,
        isSandbox,
        isExpert,
        running,
        waitingUser,
        runtime: waitingUser ? 'waiting-user' : (rt?.runtime ?? (running ? 'running' : 'idle')),
        pendingQuestion,
        lastSummary,
        updatedAt: typeof s.updatedAt === 'number' ? new Date(s.updatedAt).toISOString() : null,
        updatedAtMs: typeof s.updatedAt === 'number' ? s.updatedAt : 0,
      });
    }

    activeSessions.sort((a, b) => {
      const rank = (x) => (x.waitingUser ? 0 : x.running ? 1 : 2);
      const rDiff = rank(a) - rank(b);
      if (rDiff !== 0) return rDiff;
      return b.updatedAtMs - a.updatedAtMs;
    });
  }

  // 2. 全局项目记忆全景（.memory/NOW.md + 脉搏 + 活跃会话）
  const sortedWorkspaces = userWorkspaces.slice().sort((a, b) => {
    if (a.adopted !== b.adopted) return a.adopted ? -1 : 1;
    return String(a.title || a.id).localeCompare(String(b.title || b.id));
  });

  const projects = [];
  for (const ws of sortedWorkspaces) {
    const nowDigest = await readWorkspaceNowDigest(ws.path).catch(() => null);
    projects.push({
      id: ws.id,
      title: ws.title || path.basename(ws.path),
      path: ws.path,
      adopted: ws.adopted,
      memoryEnabled: ws.memoryEnabled,
      memoryDocCount: ws.memoryDocCount,
      routingProfile: ws.routingProfile ?? '',
      routingAliases: ws.routingAliases ?? [],
      routingTopics: ws.routingTopics ?? [],
      routingTier: ws.routingTier ?? null,
      projectBotId: ws.projectBotId ?? null,
      nowDigest,
      pulse: pulseMap.get(ws.id) ?? null,
      latestSessionId: latestSessionByWs.get(ws.id) ?? null,
      lastActivityMs: latestActivityByWs.get(ws.id) ?? 0,
      runningCount: runningCountByWs.get(ws.id) ?? 0,
    });
  }

  // 3. 0 Token 确定性智能建议（待拍板会话 → 未提交改动 → .memory/NOW.md 待办）
  const suggestions = [];
  for (const s of activeSessions) {
    if (!s.waitingUser) continue;
    suggestions.push({
      id: `wait-${s.sessionId}`,
      kind: 'waiting',
      priority: 'high',
      workspaceId: s.workspaceId,
      workspaceName: s.workspaceName,
      sessionId: s.sessionId,
      title: `${s.workspaceName} 有会话等你回答或审批`,
      detail: s.pendingQuestion || s.lastSummary || '点击立即拉起会话处理',
      prompt: null,
      actionLabel: '立即处理 →',
    });
  }
  for (const p of projects) {
    if (!p.adopted) continue;
    if ((p.pulse?.dirtyCount ?? 0) > 0) {
      suggestions.push({
        id: `dirty-${p.id}`,
        kind: 'dirty',
        priority: 'medium',
        workspaceId: p.id,
        workspaceName: p.title,
        sessionId: p.latestSessionId,
        title: `${p.title} 有 ${p.pulse.dirtyCount} 个未提交改动`,
        detail: p.nowDigest?.summaryItems?.[0] || '建议检查 git status / diff 并决定是否验证提交',
        prompt: '请检查当前工作区的未提交改动（git status / git diff），汇报现状并给出收尾建议。',
        actionLabel: '带草稿进入 ↗',
      });
    }
    for (const [idx, todo] of (p.nowDigest?.todoItems ?? []).slice(0, 2).entries()) {
      suggestions.push({
        id: `todo-${p.id}-${idx}`,
        kind: 'memory-todo',
        priority: 'normal',
        workspaceId: p.id,
        workspaceName: p.title,
        sessionId: null,
        title: todo,
        detail: `${p.title} · 来自 .memory/NOW.md`,
        prompt: `结合本项目 .memory/NOW.md 的上下文，我们来推进这项待办：${todo}`,
        actionLabel: '带草稿进入 ↗',
      });
    }
  }

  const advisor = await readAdvisorSnapshot(svc.controlRoot);
  const dismissedIds = typeof svc.getDismissedChiefSignals === 'function'
    ? await svc.getDismissedChiefSignals().catch(() => new Set())
    : new Set();
  const chief = await detectChiefSignals({
    projects,
    activeSessions,
    dismissedIds,
    now: svc.now,
  }).catch(() => ({ signals: [], fingerprint: '' }));

  return {
    ok: true,
    initialized: existsSync(path.join(svc.controlRoot, 'settings.json')),
    initializedConfirmed: settings.initializedConfirmed === true,
    initializedAt: settings.initializedAt ?? null,
    defaultHomeScreen: settings.defaultHomeScreen !== false,
    autoUpdateNowEnabled: settings.autoUpdateNowEnabled !== false,
    meProfileInjectEnabled: settings.meProfileInjectEnabled !== false,
    brainSearchBackend: settings.brainSearchBackend ?? 'fts5',
    controlRoot: svc.controlRoot,
    globalMemoryRoot: svc.home.effectiveGlobalMemoryRoot(settings),
    sandboxWorkspacePath: svc.home.effectiveSandboxPath(settings),
    router,
    botCount: bots.length,
    pendingConfirmations,
    scoutRuns,
    relays,
    chiefSignals: chief.signals,
    chiefFingerprint: chief.fingerprint,
    pendingInbox: {
      memoryPatches: pendingInbox.memoryPatches,
      botCreationProposals: pendingInbox.botCreationProposals,
      meProposals,
    },
    activeSessions: activeSessions.slice(0, 12).map(({ updatedAtMs: _ignore, ...rest }) => rest),
    projects,
    suggestions: suggestions.slice(0, 12),
    advisor,
    pulseCapturedAt: pulseSnap?.capturedAt ?? null,
    modelRouting: settings.modelRouting,
  };
}

function buildDeterministicBriefing(home, chiefSignals, nowIso) {
  const waitingCount = home.activeSessions.filter((s) => s.waitingUser).length;
  const signals = Array.isArray(chiefSignals) ? chiefSignals : [];

  if (waitingCount === 0 && signals.length === 0) {
    return {
      generatedAt: nowIso,
      source: 'deterministic',
      silent: true,
      fingerprint: home.chiefFingerprint ?? '',
      headline: '各工作区暂无需要参谋长介入的阻塞、静置或跨仓增量信号。',
      items: [],
    };
  }

  let headline = `发现 ${signals.length} 条高增量参谋信号，建议优先处理高优先级项。`;
  if (waitingCount > 0) {
    headline = `有 ${waitingCount} 个会话正在等你拍板，另有 ${signals.length} 条跨仓/静置信号待处理。`;
  }

  const items = [];
  for (const s of home.activeSessions.filter((x) => x.waitingUser).slice(0, 2)) {
    items.push({
      priority: 'high',
      workspaceId: s.workspaceId,
      workspaceName: s.workspaceName,
      sessionId: s.sessionId ?? null,
      title: `${s.workspaceName} 正在等你拍板`,
      reason: s.pendingQuestion || s.lastSummary || '会话挂起等待回答或审批',
      prompt: null,
    });
  }
  for (const sig of signals.slice(0, 5 - items.length)) {
    items.push({
      priority: sig.priority,
      workspaceId: sig.workspaceId,
      workspaceName: sig.workspaceName,
      sessionId: null,
      actionType: sig.actionType,
      title: sig.title,
      reason: sig.reason,
      prompt: sig.prompt,
    });
  }

  return {
    generatedAt: nowIso,
    source: 'deterministic',
    silent: false,
    fingerprint: home.chiefFingerprint ?? '',
    headline,
    items,
  };
}

function tryParseAdvisorJson(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const raw = fenced ? fenced[1].trim() : text.trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    if (!parsed || typeof parsed.headline !== 'string' || !Array.isArray(parsed.items)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function generateSmartBriefing(svc, { timeoutMs = 15000, force = false } = {}) {
  const home = await panelHome(svc);
  const nowIso = svc.now().toISOString();
  const signals = Array.isArray(home.chiefSignals) ? home.chiefSignals : [];
  const fingerprint = home.chiefFingerprint ?? '';

  // 0-Token 指纹命中：信号未变化且非强制刷新时直接返回缓存快照
  if (!force && home.advisor && typeof home.advisor.fingerprint === 'string' && home.advisor.fingerprint === fingerprint) {
    return { ok: true, cached: true, ...home.advisor };
  }

  // 无真实信号且无等待会话且非强制调用时，静默不浪费 Token
  const waitingCount = home.activeSessions.filter((s) => s.waitingUser).length;
  if (signals.length === 0 && waitingCount === 0) {
    const silentBriefing = buildDeterministicBriefing(home, signals, nowIso);
    const advisorFile = path.join(svc.controlRoot, '.fleet', 'advisor-latest.json');
    await atomicWriteAbs(advisorFile, `${canonicalize(silentBriefing)}\n`);
    return { ok: true, ...silentBriefing };
  }

  const adoptedProjects = home.projects.filter((p) => p.adopted);
  const signalLines = signals.map((s) => `- [${s.kind}|${s.workspaceId}] ${s.title}｜依据：${s.reason}`);
  const projectDigestLines = adoptedProjects.slice(0, 10).map((p) => {
    const dirty = p.pulse?.dirtyCount != null ? `未提交=${p.pulse.dirtyCount}` : '脉搏未知';
    const summary = p.nowDigest?.summaryItems?.slice(0, 2).join('；') || p.routingProfile || '无摘要';
    return `- [${p.id}] ${p.title}（${dirty}）｜${summary}`;
  });

  const rawInput = [
    '你是用户的个人多项目参谋长（Chief of Staff）。严禁逐条复读单项目待办！只基于下方的跨仓线索、静置现场与全局信号提炼高增量建议，输出严格 JSON：',
    '{"headline":"一句话全局判断(<=50字)","items":[{"priority":"high|medium|normal","workspaceId":"项目id","title":"建议标题(<=30字)","reason":"跨项目或现场增量依据(<=70字)","prompt":"点击后可直接发给目标工作区或Scout的指令"}]}',
    '最多输出 4 条建议，只输出 JSON。',
    '',
    '## 零 Token 探测到的高增量信号',
    signalLines.length > 0 ? signalLines.join('\n') : '（暂无跨仓/静置信号）',
    '',
    '## 已接管项目概览',
    projectDigestLines.length > 0 ? projectDigestLines.join('\n') : '（暂无已接管项目）',
  ].join('\n');

  const redactedPrompt = await svc.redactText(rawInput.slice(0, 6000));
  let briefing = null;

  // 彻底废除创建 [fleet-internal] 会话，改为复用 DSH llm.prepareCall 轻量直调
  const llm = typeof svc.getLlm === 'function' ? svc.getLlm() : null;
  if (llm) {
    try {
      const settings = await svc.home.readSettings();
      let modelSel = settings.modelRouting?.routerModel ?? null;
      if (!modelSel && typeof svc.sessions?.modelCatalog === 'function') {
        const cat = await svc.sessions.modelCatalog().catch(() => null);
        modelSel = cat?.default ?? null;
      }
      if (modelSel?.provider && modelSel?.model) {
        const res = await callSimpleLlm({
          llm,
          selection: modelSel,
          systemPrompt: '你是个人参谋长，只输出严格 JSON，不要多余解释。',
          userPrompt: redactedPrompt,
          timeoutMs,
          maxTokens: 1024,
        });
        const parsed = tryParseAdvisorJson(res?.text);
        if (parsed) {
          const projMap = new Map(home.projects.map((p) => [p.id, p]));
          briefing = {
            generatedAt: nowIso,
            source: 'llm',
            silent: false,
            fingerprint,
            headline: String(parsed.headline).slice(0, 120),
            items: parsed.items.slice(0, 5).map((item) => {
              const proj = projMap.get(item.workspaceId) ?? null;
              return {
                priority: ['high', 'medium', 'normal'].includes(item.priority) ? item.priority : 'normal',
                workspaceId: proj?.id ?? item.workspaceId ?? null,
                workspaceName: proj?.title ?? item.workspaceName ?? item.workspaceId ?? '工作区',
                sessionId: null,
                title: String(item.title ?? '').slice(0, 80),
                reason: String(item.reason ?? '').slice(0, 160),
                prompt: typeof item.prompt === 'string' && item.prompt.trim() ? item.prompt.trim() : null,
              };
            }).filter((x) => x.title),
          };
        }
      }
    } catch { /* 参谋模型调用失败：诚实降级到确定性高增量建议 */ }
  }

  if (!briefing) {
    briefing = buildDeterministicBriefing(home, signals, nowIso);
  }

  const advisorFile = path.join(svc.controlRoot, '.fleet', 'advisor-latest.json');
  await atomicWriteAbs(advisorFile, `${canonicalize(briefing)}\n`);
  return { ok: true, ...briefing };
}

export function realPulseGit(args, { timeoutMs, cwd, env } = {}) {
  return new Promise((resolve) => {
    execFile('git', args, {
      cwd,
      timeout: Math.max(1, timeoutMs ?? 2000),
      killSignal: 'SIGKILL',
      env: { ...process.env, ...env },
      maxBuffer: 4 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (error) {
        resolve({
          code: typeof error.code === 'number' ? error.code : null,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          killed: error.killed === true,
          spawnError: typeof error.code === 'string' ? { code: error.code } : null,
        });
        return;
      }
      resolve({ code: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

async function writePulseSnapshot(controlRoot, snapshot) {
  const dir = path.join(controlRoot, 'pulse');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${snapshot.capturedAt.replace(/[:.]/g, '-')}.json`);
  await atomicWriteAbs(file, `${JSON.stringify(snapshot, null, 2)}\n`);
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
  while (files.length > 30) {
    await rm(path.join(dir, files[0]), { force: true });
    files.shift();
  }
  return file;
}

export async function pulseSnapshot(controlRoot) {
  const dir = path.join(controlRoot, 'pulse');
  let files = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
  } catch { /* 目录不存在：还没有快照 */ }
  if (files.length === 0) return { ok: true, snapshot: null };
  try {
    const text = await readFile(path.join(dir, files[files.length - 1]), 'utf8');
    return { ok: true, snapshot: JSON.parse(text) };
  } catch {
    return { ok: true, snapshot: null };
  }
}

export async function pulseRefresh(svc, state) {
  if (state.refreshing) {
    throw new FleetServiceError('PULSE_REFRESH_IN_PROGRESS', 'a pulse refresh is already running; try again shortly');
  }
  state.refreshing = true;
  try {
    const discovered = await svc.listDiscoveredWorkspaces();
    const targets = [];
    for (const ws of discovered) {
      if (!ws.adopted) continue;
      const dsh = svc.workspaceRegistry && typeof svc.workspaceRegistry.get === 'function'
        ? svc.workspaceRegistry.get(ws.id)
        : null;
      targets.push({
        workspaceId: ws.id,
        path: ws.path,
        controlRoot: svc.controlRoot,
        sessionIds: Array.isArray(dsh?.sessionIds) ? dsh.sessionIds : [],
      });
    }
    const facts = new Array(targets.length);
    const runnable = [];
    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i];
      try {
        await stat(target.path);
        runnable.push({ ...target, index: i });
      } catch (error) {
        facts[i] = {
          workspaceId: target.workspaceId,
          collectedAt: svc.now().toISOString(),
          status: error.code === 'ENOENT' ? 'missing' : error.code === 'EACCES' ? 'permission_denied' : 'degraded',
          lastCommitAt: null,
          dirtyCount: null,
          activeSessions: null,
          lastSessionActivityAt: null,
        };
      }
    }
    let sessionUpdatedAtById = null;
    if (svc.sessions && typeof svc.sessions.list === 'function') {
      try {
        const list = await svc.sessions.list();
        sessionUpdatedAtById = new Map((list ?? []).map((s) => [s.sessionId, s.updatedAt]));
      } catch { /* 会话列表不可读：时间置空 */ }
    }
    const sessions = svc.sessions;
    const buildSessionsInfo = async (target) => {
      const ids = target.sessionIds ?? [];
      let active = 0;
      if (sessions && typeof sessions.runtimeOf === 'function') {
        for (const sessionId of ids) {
          try {
            const rt = await sessions.runtimeOf(sessionId);
            if (rt?.runtime === 'running' || (rt?.queueLength ?? 0) > 0) active += 1;
          } catch { /* 运行态不可读：不计入活跃 */ }
        }
      }
      let lastAt = null;
      if (sessionUpdatedAtById) {
        for (const id of ids) {
          const at = sessionUpdatedAtById.get(id);
          if (typeof at === 'number' && (lastAt === null || at > lastAt)) lastAt = at;
        }
      }
      return { activeSessions: active, lastSessionActivityAt: lastAt === null ? null : new Date(lastAt).toISOString() };
    };
    const collected = await runPulseCollection({
      targets: runnable,
      git: state.git,
      buildSessionsInfo,
      now: svc.now,
    });
    for (let j = 0; j < runnable.length; j += 1) facts[runnable[j].index] = collected.workspaces[j];
    const snapshot = {
      capturedAt: svc.now().toISOString(),
      startedAt: collected.startedAt,
      finishedAt: collected.finishedAt,
      workspaces: facts,
    };
    await writePulseSnapshot(svc.controlRoot, snapshot);
    return { ok: true, snapshot };
  } finally {
    state.refreshing = false;
  }
}
