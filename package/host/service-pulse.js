// 面板首页全景聚合（activeSessions + .memory/NOW.md + 0 Token 建议）、AI 智能参谋与项目脉搏采集。
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { AGENTS_DOC_VERSION } from './home.js';
import { resolveWorkspaceEnvironment } from './dsh-adapter.js';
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

function isSystemWorkspacePath(wsPath, { controlCanon, sandboxCanon, assistantCanon, globalMemoryCanon, expertsBase }) {
  if (!wsPath) return true;
  const p = path.resolve(wsPath);
  if (p === controlCanon) return true;
  if (sandboxCanon && p === sandboxCanon) return true;
  if (globalMemoryCanon && p === globalMemoryCanon) return true;
  if (assistantCanon && (p === assistantCanon || p.startsWith(assistantCanon + path.sep))) return true;
  if (expertsBase && (p === expertsBase || p.startsWith(expertsBase + path.sep))) return true;
  return false;
}

async function countPendingConfirmations(svc) {
  let count = 0;
  try {
    count += (await svc.listBotCreationProposals()).proposals.filter((p) => !p.expired).length;
  } catch { /* 忽略 */ }
  try {
    for (const bot of await svc.home.listBots()) {
      count += (await svc.home.listMemoryPatches(bot.id, { status: 'pending' })).filter((p) => !p.expired).length;
    }
  } catch { /* 忽略 */ }
  return count;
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
  const pendingConfirmations = await countPendingConfirmations(svc);
  const controlCanon = path.resolve(svc.controlRoot);
  const sandboxCanon = path.resolve(svc.home.effectiveSandboxPath(settings));
  const globalMemoryRoot = svc.home.effectiveGlobalMemoryRoot(settings);
  const globalMemoryCanon = path.resolve(globalMemoryRoot);
  const assistantPath = svc.home.effectiveAssistantPath(settings);
  const assistantCanon = path.resolve(assistantPath);
  const expertsBase = path.resolve(globalMemoryRoot, 'experts');
  const ignoredSet = new Set((settings.ignoredWorkspacePaths ?? []).map((p) => path.resolve(String(p))));

  const discovered = await svc.listDiscoveredWorkspaces();
  const dshList = svc.workspaceRegistry && typeof svc.workspaceRegistry.list === 'function'
    ? svc.workspaceRegistry.list()
    : [];
  const dshById = new Map(dshList.map((w) => [w.id, w]));
  const assistantWs = dshList.find((w) => {
    const mainDir = resolveWorkspaceEnvironment(svc.workspaceRegistry, w).mainDir;
    return Boolean(mainDir && path.resolve(mainDir) === assistantCanon);
  }) ?? null;
  const sessionToWs = new Map();
  const pathToWs = new Map();
  for (const ws of discovered) {
    if (ws.path) pathToWs.set(path.resolve(ws.path), ws);
    for (const extra of ws.extraDirs ?? []) {
      const resolvedExtra = path.resolve(extra);
      if (!pathToWs.has(resolvedExtra)) pathToWs.set(resolvedExtra, ws);
    }
    const dshWs = dshById.get(ws.id);
    for (const sid of dshWs?.sessionIds ?? []) {
      sessionToWs.set(sid, ws);
    }
  }

  const userWorkspaces = discovered.filter((w) => {
    if (!w.path) return false;
    const p = path.resolve(w.path);
    if (ignoredSet.has(p)) return false;
    return !isSystemWorkspacePath(p, { controlCanon, sandboxCanon, assistantCanon, globalMemoryCanon, expertsBase });
  });

  const pulseSnap = (await pulseSnapshot(svc.controlRoot))?.snapshot ?? null;
  const pulseMap = new Map((pulseSnap?.workspaces ?? []).map((p) => [p.workspaceId, p]));
  const wsTitles = await workspaceTitleMap(svc);

  // 1. 活跃与近期会话（直接基于 DSH 原生会话与 runtime，不再依赖独立工单表）
  const activeSessions = [];
  const latestSessionByWs = new Map();
  const latestActivityByWs = new Map();
  const runningCountByWs = new Map();
  let assistantLatestSessionId = null;
  if (svc.sessions && typeof svc.sessions.list === 'function') {
    let rawList = [];
    try {
      rawList = await svc.sessions.list();
    } catch { rawList = []; }

    const candidates = (Array.isArray(rawList) ? rawList : [])
      .filter((s) => {
        if (!s?.sessionId) return false;
        if (s.blank === true) return false;
        if (s.origin === 'subagent') return false;
        if (svc.isInternalSession?.(s.sessionId)) return false;
        if (typeof s.title === 'string' && s.title.startsWith('[fleet-internal]')) return false;
        if (typeof s.cwd === 'string' && path.resolve(s.cwd) === controlCanon) return false;
        return true;
      })
      .sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0));

    for (const s of candidates) {
      const cwdCanon = typeof s.cwd === 'string' ? path.resolve(s.cwd) : null;
      if (!assistantLatestSessionId && cwdCanon === assistantCanon) {
        assistantLatestSessionId = s.sessionId;
      }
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
      const isAssistant = cwdCanon === assistantCanon;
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
      const workspaceName = isAssistant
        ? '个人助理'
        : (isSandbox
          ? 'fleet-sandbox'
          : (ws ? (wsTitles.get(ws.id) ?? ws.title ?? path.basename(ws.path)) : (cwdCanon ? path.basename(cwdCanon) : 'Session')));

      activeSessions.push({
        sessionId: s.sessionId,
        workspaceId: ws?.id ?? null,
        workspaceName,
        cwd: s.cwd ?? null,
        title: s.title || workspaceName,
        isSandbox,
        isAssistant,
        isExpert,
        running,
        waitingUser,
        completionUnread: s.completionUnread === true,
        completionFailed: s.completionFailed === true,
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
      extraDirs: Array.isArray(ws.extraDirs) ? ws.extraDirs : [],
      adopted: ws.adopted,
      memoryEnabled: ws.memoryEnabled,
      memoryDocCount: ws.memoryDocCount,
      routingProfile: ws.routingProfile ?? '',
      routingAliases: ws.routingAliases ?? [],
      routingTopics: ws.routingTopics ?? [],
      routingTier: ws.routingTier ?? null,
      routingModel: ws.routingModel ?? null,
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

  const assistantColdStart = typeof svc.inspectAssistantColdStart === 'function'
    ? await svc.inspectAssistantColdStart(assistantPath).catch(() => false)
    : false;
  const advisor = await readAdvisorSnapshot(svc.controlRoot);
  const modelCatalog = (svc.sessions && typeof svc.sessions.modelCatalog === 'function')
    ? await svc.sessions.modelCatalog().catch(() => null)
    : null;

  const activeSessionsClean = activeSessions.slice(0, 12).map(({ updatedAtMs: _ignore, ...rest }) => rest);
  if (svc.assistantNotifier && typeof svc.assistantNotifier.observeSessionTransitions === 'function') {
    await svc.assistantNotifier.observeSessionTransitions(activeSessionsClean).catch(() => {});
  }
  const notifState = (svc.assistantNotifier && typeof svc.assistantNotifier.listNotifications === 'function')
    ? await svc.assistantNotifier.listNotifications({ limit: 15 }).catch(() => null)
    : null;

  return {
    ok: true,
    initialized: existsSync(path.join(svc.controlRoot, 'settings.json')),
    initializedConfirmed: settings.initializedConfirmed === true,
    initializedAt: settings.initializedAt ?? null,
    defaultHomeScreen: settings.defaultHomeScreen !== false,
    controlRoot: svc.controlRoot,
    globalMemoryRoot: svc.home.effectiveGlobalMemoryRoot(settings),
    sandboxWorkspacePath: svc.home.effectiveSandboxPath(settings),
    assistantWorkspacePath: assistantPath,
    assistantWorkspaceId: assistantWs?.id ?? null,
    assistantLatestSessionId,
    assistantColdStart,
    assistant: settings.assistant,
    router,
    botCount: bots.length,
    pendingConfirmations,
    activeSessions: activeSessionsClean,
    notifications: notifState?.notifications ?? [],
    bannerNotifications: notifState?.bannerItems ?? [],
    unreadNotificationCount: notifState?.unreadCount ?? 0,
    projects,
    personalMemoryRepo: pulseSnap?.personalMemoryRepo ?? null,
    suggestions: suggestions.slice(0, 12),
    advisor,
    pulseCapturedAt: pulseSnap?.capturedAt ?? null,
    modelRouting: settings.modelRouting,
    modelCatalog,
  };
}

function buildDeterministicBriefing(home, nowIso) {
  const waitingCount = home.activeSessions.filter((s) => s.waitingUser).length;
  const dirtyCount = home.projects.filter((p) => p.adopted && (p.pulse?.dirtyCount ?? 0) > 0).length;
  const todoCount = home.suggestions.filter((s) => s.kind === 'memory-todo').length;

  let headline = '当前工作区整体干净，可直接从顶部发射框开启新对话。';
  if (waitingCount > 0) {
    headline = `有 ${waitingCount} 个会话正在等你拍板，建议优先拉起处理。`;
  } else if (dirtyCount > 0 || todoCount > 0) {
    headline = `共有 ${dirtyCount} 个项目存在未提交改动、${todoCount} 项近期记忆待办，建议按优先级逐个推进。`;
  }

  return {
    generatedAt: nowIso,
    source: 'deterministic',
    headline,
    items: home.suggestions.slice(0, 5).map((s) => ({
      priority: s.priority,
      workspaceId: s.workspaceId,
      workspaceName: s.workspaceName,
      sessionId: s.sessionId ?? null,
      title: s.title,
      reason: s.detail,
      prompt: s.prompt,
    })),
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

export async function generateSmartBriefing(svc, { timeoutMs = 20000 } = {}) {
  const home = await panelHome(svc);
  const nowIso = svc.now().toISOString();
  const adoptedProjects = home.projects.filter((p) => p.adopted);

  const projectDigestLines = adoptedProjects.slice(0, 12).map((p) => {
    const dirty = p.pulse?.dirtyCount != null ? `未提交=${p.pulse.dirtyCount}` : '脉搏未知';
    const summary = p.nowDigest?.summaryItems?.join('；') || p.routingProfile || '无摘要';
    const todos = p.nowDigest?.todoItems?.join('；') || '无';
    return `- [${p.id}] ${p.title}（${dirty}）｜现状：${summary}｜待办：${todos}`;
  });
  const sessionLines = home.activeSessions.slice(0, 6).map((s) =>
    `- ${s.workspaceName}（${s.runtime}）：${s.pendingQuestion || s.lastSummary || s.title}`);

  const rawInput = [
    '你是用户的个人多项目参谋（Chief of Staff）。请从全局跨项目视角梳理优先级、瓶颈与联动建议，避免逐条复读单项目待办，输出严格 JSON：',
    '{"headline":"一句话全局判断(<=50字)","items":[{"priority":"high|medium|normal","workspaceId":"项目id","title":"建议标题(<=30字)","reason":"跨项目依据(<=60字)","prompt":"点击后预填进目标工作区输入框的建议草稿"}]}',
    '最多输出 4 条按优先级排列的建议，只输出 JSON，不要多余解释。',
    '',
    '## 已接管项目（.memory/NOW.md 与脉搏）',
    projectDigestLines.length > 0 ? projectDigestLines.join('\n') : '（暂无已接管项目）',
    '',
    '## 近期会话',
    sessionLines.length > 0 ? sessionLines.join('\n') : '（暂无活跃会话）',
  ].join('\n');

  const redactedPrompt = await svc.redactText(rawInput.slice(0, 6000));
  let briefing = null;

  if (svc.sessions && typeof svc.sessions.create === 'function' && typeof svc.sessions.prompt === 'function') {
    let internalSessionId = null;
    try {
      const wsId = home.router?.workspaceId ?? null;
      if (wsId) {
        const created = await svc.sessions.create({ workspaceId: wsId });
        internalSessionId = created?.sessionId ?? null;
        if (internalSessionId) {
          svc.markInternalSession?.(internalSessionId);
          svc.registerReadonlyBackgroundSession?.(internalSessionId, {
            kind: 'internal-advisor',
            allowlist: new Set(),
            maxToolCalls: 0,
          });
          svc.sessions.setSandboxMode?.(internalSessionId, 'read-only');
          await svc.sessions.rename({ sessionId: internalSessionId, title: '[fleet-internal] advisor' }).catch(() => {});
          await svc.sessions.prompt({
            sessionId: internalSessionId,
            requestId: newRequestId(),
            mode: 'queue',
            text: redactedPrompt,
          });
          const maxPolls = Math.max(1, Math.ceil(timeoutMs / 250));
          for (let i = 0; i < maxPolls; i += 1) {
            const rt = await svc.sessions.runtimeOf(internalSessionId).catch(() => null);
            if (!rt?.running) break;
            await new Promise((r) => setTimeout(r, 250));
          }
          const evRes = await svc.sessions.events({ sessionId: internalSessionId, maxMessages: 20 }).catch(() => null);
          const records = (evRes?.records ?? []).slice().reverse();
          for (const r of records) {
            if (r?.event?.type === 'assistant/message') {
              const text = extractAssistantText(r.event.data);
              const parsed = tryParseAdvisorJson(text);
              if (parsed) {
                const projMap = new Map(home.projects.map((p) => [p.id, p]));
                briefing = {
                  generatedAt: nowIso,
                  source: 'llm',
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
              break;
            }
          }
        }
      }
    } catch { /* 参谋模型调用失败：诚实降级到确定性建议 */ }
    finally {
      if (internalSessionId) {
        svc.unregisterReadonlyBackgroundSession?.(internalSessionId);
      }
    }
  }

  if (!briefing) {
    briefing = buildDeterministicBriefing(home, nowIso);
  }

  const advisorFile = path.join(svc.controlRoot, '.fleet', 'advisor-latest.json');
  await atomicWriteAbs(advisorFile, `${canonicalize(briefing)}\n`);
  return { ok: true, ...briefing };
}

function parseGitLogLines(stdout) {
  return String(stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [hash = '', committedAt = '', ...subjParts] = line.split('\t');
      return { hash, committedAt, subject: subjParts.join('\t').trim().slice(0, 120) };
    });
}

export async function readWorkspaceGitRecent(wsPath, { limit = 3, timeoutMs = 2000, gitRunner = realPulseGit } = {}) {
  if (!wsPath || !existsSync(wsPath)) return { ok: false, commits: [] };
  const cap = Math.min(Math.max(Number(limit) || 3, 1), 10);
  try {
    const res = await gitRunner(
      ['log', '-n', String(cap), '--format=%h%x09%cI%x09%s', '--', '.'],
      { cwd: wsPath, timeoutMs, env: { GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' } },
    );
    if (!res || res.spawnError || res.killed || res.code !== 0) {
      return { ok: false, commits: [] };
    }
    return { ok: true, commits: parseGitLogLines(res.stdout) };
  } catch {
    return { ok: false, commits: [] };
  }
}

export async function readWorkspaceGitSummary(wsPath, { logLimit = 8, statusLimit = 30, timeoutMs = 2000, gitRunner = realPulseGit } = {}) {
  if (!wsPath || !existsSync(wsPath)) {
    return { ok: false, reason: 'missing', branch: null, dirtyFiles: [], dirtyTotal: 0, commits: [] };
  }
  const env = { GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
  try {
    const [branchRes, statusRes, logRes] = await Promise.all([
      gitRunner(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: wsPath, timeoutMs, env }),
      gitRunner(['status', '--porcelain', '--', '.'], { cwd: wsPath, timeoutMs, env }),
      gitRunner(['log', '-n', String(Math.min(Math.max(Number(logLimit) || 8, 1), 20)), '--format=%h%x09%cI%x09%s', '--', '.'], { cwd: wsPath, timeoutMs, env }),
    ]);
    if (!statusRes || statusRes.spawnError || statusRes.killed || statusRes.code !== 0) {
      return { ok: false, reason: 'not_git', branch: null, dirtyFiles: [], dirtyTotal: 0, commits: [] };
    }
    const branch = branchRes?.code === 0 ? String(branchRes.stdout ?? '').trim() || null : null;
    const allDirty = String(statusRes.stdout ?? '').split('\n').map((l) => l.trimEnd()).filter(Boolean);
    const maxStatus = Math.min(Math.max(Number(statusLimit) || 30, 1), 100);
    const commits = logRes?.code === 0 ? parseGitLogLines(logRes.stdout) : [];
    return {
      ok: true,
      branch,
      dirtyFiles: allDirty.slice(0, maxStatus),
      dirtyTotal: allDirty.length,
      commits,
    };
  } catch {
    return { ok: false, reason: 'error', branch: null, dirtyFiles: [], dirtyTotal: 0, commits: [] };
  }
}

export async function inspectNowStaleAfterCommit(wsPath, lastCommitAt) {
  if (!wsPath || !lastCommitAt) return false;
  const commitMs = Date.parse(String(lastCommitAt));
  if (!Number.isFinite(commitMs)) return false;
  try {
    const st = await stat(path.join(wsPath, '.memory', 'NOW.md'));
    return commitMs - st.mtimeMs > 60 * 60 * 1000;
  } catch {
    return false;
  }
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

export async function collectPersonalMemoryRepoPulse(svc, gitRunner = realPulseGit) {
  const settings = await svc.home.readSettings();
  const rootPath = path.resolve(svc.home.effectiveGlobalMemoryRoot(settings));
  const collectedAt = svc.now().toISOString();
  try {
    await stat(rootPath);
  } catch (error) {
    return {
      path: rootPath,
      collectedAt,
      status: error.code === 'ENOENT' ? 'missing' : error.code === 'EACCES' ? 'permission_denied' : 'degraded',
      dirtyCount: null,
      lastCommitAt: null,
    };
  }
  const collected = await runPulseCollection({
    targets: [{
      workspaceId: 'personal-memory-repo',
      path: rootPath,
      controlRoot: svc.controlRoot,
      sessionIds: [],
    }],
    git: gitRunner,
    buildSessionsInfo: async () => ({ activeSessions: 0, lastSessionActivityAt: null }),
    now: svc.now,
  });
  const fact = collected.workspaces?.[0] ?? null;
  return {
    path: rootPath,
    collectedAt: fact?.collectedAt ?? collectedAt,
    status: fact?.status ?? 'degraded',
    dirtyCount: fact?.dirtyCount ?? null,
    lastCommitAt: fact?.lastCommitAt ?? null,
  };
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
    const personalMemoryRepo = await collectPersonalMemoryRepoPulse(svc, state.git).catch(() => null);
    const snapshot = {
      capturedAt: svc.now().toISOString(),
      startedAt: collected.startedAt,
      finishedAt: collected.finishedAt,
      workspaces: facts,
      personalMemoryRepo,
    };
    await writePulseSnapshot(svc.controlRoot, snapshot);
    await svc.refreshAssistantBriefingCache?.().catch(() => {});
    return { ok: true, snapshot };
  } finally {
    state.refreshing = false;
  }
}
