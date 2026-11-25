// 面板首页聚合、待决策收件箱（A1）、主对话动态提醒（A2）与项目脉搏采集（B1）（从 service.js 拆出）。
import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { classifyTask } from './classification.js';
import { AGENTS_DOC_VERSION } from './home.js';
import { runPulseCollection } from './pulse.js';
import { FleetServiceError, extractQuestionFromSessionEvents, workspaceTitleMap } from './service-shared.js';

function renderInboxPromptLine(counts) {
  const parts = [];
  if (counts.waitingAnswer > 0) parts.push(`${counts.waitingAnswer} 个待回答`);
  if (counts.awaitingReview > 0) parts.push(`${counts.awaitingReview} 个待验收`);
  if (counts.reminderConfirm > 0) parts.push(`${counts.reminderConfirm} 个提醒待确认`);
  if (parts.length === 0) return '';
  return `【Fleet】${counts.total} 件事等你：${parts.join('，')}。让我逐条处理，或问我收件箱详情。不要自行结单。`;
}

function inboxCountsOf(inbox) {
  return {
    total: inbox.length,
    waitingAnswer: inbox.filter((i) => i.category === 'waiting-answer').length,
    awaitingReview: inbox.filter((i) => i.category === 'awaiting-review').length,
    reminderConfirm: inbox.filter((i) => i.category === 'reminder-confirm').length,
  };
}

function buildInboxItem(entry, { category, question, focus, workspaceNames, observedAt }) {
  const payload = entry.payload;
  const item = {
    taskId: entry.taskId,
    title: payload.title,
    category,
    workspaceId: payload.workspaceId,
    workspaceName: workspaceNames.get(payload.workspaceId) ?? payload.workspaceId,
    kind: payload.kind ?? 'execute',
    updatedAt: payload.updatedAt,
    activeSessionId: payload.activeSessionId,
    evidence: null,
    observedAt,
    text: null,
  };
  if (category === 'waiting-answer') {
    item.questionRaw = question !== null;
    item.text = question ?? '执行会话等待回答';
    item.evidence = 'session-runtime';
  } else if (category === 'awaiting-review') {
    item.text = focus?.nextActionSummary ?? '执行会话已空闲，等结果回报或验收';
    item.evidence = 'session-runtime';
  } else if (category === 'reminder-confirm') {
    item.scheduleState = payload.scheduleState;
    item.scheduleId = payload.scheduleId ?? null;
    item.text = payload.scheduleError ?? `远端定时器清理结果未确认（${payload.scheduleState}）`;
    item.evidence = 'schedule-sync';
    item.observedAt = payload.scheduleSyncedAt ?? payload.updatedAt ?? observedAt;
  }
  return item;
}

function buildInboxItems(classified, workspaceNames, observedAt) {
  const items = [];
  for (const { entry, focus, inboxCategory, inboxQuestion } of classified) {
    if (!inboxCategory) continue;
    items.push(buildInboxItem(entry, { category: inboxCategory, question: inboxQuestion, focus, workspaceNames, observedAt }));
  }
  const order = { 'waiting-answer': 0, 'awaiting-review': 1, 'reminder-confirm': 2 };
  items.sort((a, b) => (order[a.category] - order[b.category])
    || String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
  return items;
}

// 补全阻塞式提问卡的真实问题文本（宿主 pendingInput 为占位标记 'question' 时从会话事件提取）。
async function enrichWaitingInboxQuestions(svc, inbox) {
  if (!svc.sessions || !Array.isArray(inbox) || inbox.length === 0) return;
  for (const item of inbox) {
    if (item.category !== 'waiting-answer' || item.questionRaw !== false || !item.activeSessionId) continue;
    const extracted = await extractQuestionFromSessionEvents(svc.sessions, item.activeSessionId);
    if (!extracted) continue;
    const redacted = typeof svc.redactText === 'function' ? await svc.redactText(extracted) : extracted;
    if (redacted) {
      item.text = redacted;
      item.questionRaw = true;
    }
  }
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

function interactionSummaryText(inter) {
  if (!inter) return null;
  if (inter.kind === 'approval') {
    return inter.reason
      ? `【权限审批】${inter.toolName}：${inter.reason}`
      : `【权限审批】${inter.toolName} 请求授权`;
  }
  const firstQ = Array.isArray(inter.questions) && inter.questions[0]?.question
    ? inter.questions[0].question
    : null;
  return firstQ || '执行会话等待回答';
}

function mergePendingInteractionsIntoInbox(svc, registry, inbox, workspaceNames, observedAt) {
  const live = typeof svc.listPendingInteractions === 'function' ? svc.listPendingInteractions() : [];
  if (live.length === 0) return { inbox, pendingInteractions: [] };
  const byTask = new Map();
  for (const inter of live) {
    if (inter?.taskId && !byTask.has(inter.taskId)) byTask.set(inter.taskId, inter);
  }
  const seen = new Set();
  for (const item of inbox) {
    const inter = byTask.get(item.taskId);
    if (!inter) continue;
    seen.add(item.taskId);
    item.category = 'waiting-answer';
    item.interaction = inter;
    item.originSessionId = inter.originSessionId ?? item.originSessionId ?? null;
    item.text = interactionSummaryText(inter) ?? item.text;
    item.questionRaw = true;
    item.evidence = 'live-waterfall';
  }
  for (const [taskId, inter] of byTask) {
    if (seen.has(taskId)) continue;
    const entry = (registry.tasks ?? []).find((t) => t.taskId === taskId);
    if (!entry) continue;
    const payload = entry.payload;
    inbox.unshift({
      taskId,
      title: payload.title,
      category: 'waiting-answer',
      workspaceId: payload.workspaceId,
      workspaceName: workspaceNames.get(payload.workspaceId) ?? payload.workspaceId,
      kind: payload.kind ?? 'execute',
      updatedAt: payload.updatedAt,
      activeSessionId: payload.activeSessionId,
      originSessionId: inter.originSessionId ?? payload.originSessionId ?? null,
      evidence: 'live-waterfall',
      observedAt,
      text: interactionSummaryText(inter),
      questionRaw: true,
      interaction: inter,
    });
  }
  return { inbox, pendingInteractions: live };
}

async function resolveLatestMainSessionId(svc) {
  if (!svc.sessions || typeof svc.sessions.list !== 'function') return null;
  try {
    const controlRoot = path.resolve(svc.controlRoot);
    const list = await svc.sessions.list();
    const main = (Array.isArray(list) ? list : [])
      .filter((s) => typeof s?.cwd === 'string' && path.resolve(s.cwd) === controlRoot)
      .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
    return main[0]?.sessionId ?? null;
  } catch {
    return null;
  }
}

export async function inboxFromRegistry(svc, registry) {
  const observedAt = svc.now().toISOString();
  const runtimeMap = new Map();
  if (svc.sessions) {
    for (const entry of registry.tasks) {
      if (entry.payload.status !== 'active' || !entry.payload.activeSessionId) continue;
      try {
        runtimeMap.set(entry.taskId, await svc.sessions.runtimeOf(entry.payload.activeSessionId));
      } catch { /* runtime 缺失按 unknown */ }
    }
  }
  const workspaceNames = await workspaceTitleMap(svc);
  const classified = registry.tasks.map((entry) => ({
    entry,
    ...classifyTask(entry.payload, runtimeMap.get(entry.taskId) ?? null),
  }));
  const rawInbox = buildInboxItems(classified, workspaceNames, observedAt);
  await enrichWaitingInboxQuestions(svc, rawInbox);
  const { inbox, pendingInteractions } = mergePendingInteractionsIntoInbox(svc, registry, rawInbox, workspaceNames, observedAt);
  for (const item of inbox) {
    if (item.originSessionId === undefined) {
      const entry = (registry.tasks ?? []).find((t) => t.taskId === item.taskId);
      item.originSessionId = entry?.payload?.originSessionId ?? null;
    }
  }
  const routerSessionId = await resolveLatestMainSessionId(svc);
  const activeWorkerSessionIds = (registry.tasks ?? [])
    .filter((t) => ['planned', 'active', 'blocked'].includes(t.payload?.status) && t.payload?.activeSessionId)
    .map((t) => t.payload.activeSessionId);
  return { ok: true, observedAt, inbox, pendingInteractions, routerSessionId, activeWorkerSessionIds, counts: inboxCountsOf(inbox) };
}

export async function listDecisionInbox(svc) {
  const registry = await svc.requireStore().readRegistry();
  return inboxFromRegistry(svc, registry);
}

export async function panelHome(svc, { taskProgress }) {
  const settings = await svc.home.readSettings();
  const router = await svc.routerStatus();
  let groups = null;
  let counts = { waitingDecision: 0, working: 0, awaitingReview: 0 };
  let inbox = [];
  let inboxCounts = { total: 0, waitingAnswer: 0, awaitingReview: 0, reminderConfirm: 0 };
  let progress = [];
  try {
    const store = svc.requireStore();
    const registry = await store.readRegistry();
    const runtimeMap = new Map();
    if (svc.sessions) {
      for (const entry of registry.tasks) {
        if (!entry.payload.activeSessionId) continue;
        if (['draft', 'completed', 'archived', 'cancelled'].includes(entry.payload.status)) continue;
        try {
          runtimeMap.set(entry.taskId, await svc.sessions.runtimeOf(entry.payload.activeSessionId));
        } catch { /* runtime 缺失按 unknown */ }
      }
    }
    const workspaceNames = await workspaceTitleMap(svc);
    const classified = registry.tasks.map((entry) => ({
      entry,
      ...classifyTask(entry.payload, runtimeMap.get(entry.taskId) ?? null),
    }));
    const views = classified.map(({ entry, focus }) => ({
      taskId: entry.taskId,
      title: entry.payload.title,
      status: entry.payload.status,
      kind: entry.payload.kind ?? 'execute',
      workspaceId: entry.payload.workspaceId,
      workspaceName: workspaceNames.get(entry.payload.workspaceId) ?? entry.payload.workspaceId,
      updatedAt: entry.payload.updatedAt,
      activeSessionId: entry.payload.activeSessionId,
      focus,
    }));
    groups = { waitingDecision: [], working: [], awaitingReview: [], other: [] };
    for (const task of views) {
      if (task.focus.kind === 'waiting-decision' || ['draft', 'planned'].includes(task.status)) {
        groups.waitingDecision.push(task);
      } else if (task.focus.kind === 'awaiting-review' || task.status === 'completed') {
        groups.awaitingReview.push(task);
      } else if (task.status === 'active' || task.status === 'blocked') {
        groups.working.push(task);
      } else {
        groups.other.push(task);
      }
    }
    groups.other.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
    if (groups.other.length > 50) groups.other = groups.other.slice(0, 50);
    counts = {
      waitingDecision: groups.waitingDecision.length,
      working: groups.working.length,
      awaitingReview: groups.awaitingReview.length,
    };
    const observedAt = svc.now().toISOString();
    const rawInbox = buildInboxItems(classified, workspaceNames, observedAt);
    await enrichWaitingInboxQuestions(svc, rawInbox);
    inbox = mergePendingInteractionsIntoInbox(svc, registry, rawInbox, workspaceNames, observedAt).inbox;
    inboxCounts = inboxCountsOf(inbox);
    const open = registry.tasks.filter((t) => ['active', 'blocked', 'planned'].includes(t.payload.status));
    progress = [];
    for (const entry of open) {
      progress.push(await taskProgress(entry));
    }
  } catch { /* registry 未初始化：面板仍可显示主对话与 Bot */ }
  const bots = await svc.home.listBots();
  const pendingConfirmations = await countPendingConfirmations(svc);
  return {
    ok: true,
    router,
    counts,
    groups,
    inbox,
    inboxCounts,
    progress,
    botCount: bots.length,
    pendingConfirmations,
    agentsVersion: settings.agentsVersion ?? null,
    agentsDocCurrent: AGENTS_DOC_VERSION,
    controlRoot: svc.controlRoot,
    initializedConfirmed: settings.initializedConfirmed === true,
    initializedAt: settings.initializedAt ?? null,
    globalMemoryRoot: svc.home.effectiveGlobalMemoryRoot(settings),
    sandboxWorkspacePath: svc.home.effectiveSandboxPath(settings),
  };
}

export async function refreshInboxPromptCache(svc, cache) {
  if (cache.refreshing) return;
  cache.refreshing = true;
  try {
    let counts = { total: 0, waitingAnswer: 0, awaitingReview: 0, reminderConfirm: 0 };
    const workerIds = new Set();
    try {
      const registry = await svc.requireStore().readRegistry();
      for (const task of registry.tasks) {
        if (task.payload.activeSessionId) workerIds.add(task.payload.activeSessionId);
      }
      counts = (await inboxFromRegistry(svc, registry)).counts;
    } catch { /* registry 未初始化等：按空收件箱处理 */ }
    cache.line = renderInboxPromptLine(counts);
    cache.workerSessionIds = workerIds;
    cache.at = svc.now().toISOString();
  } finally {
    cache.refreshing = false;
  }
}

export function readMainSessionInboxLine(context, { canonicalControlRoot, cache }) {
  const cwd = context?.agent?.session?.header?.cwd;
  if (typeof cwd !== 'string' || cwd.length === 0) return '';
  if (path.resolve(cwd) !== canonicalControlRoot) return '';
  const sessionId = context?.agent?.session?.id;
  if (typeof sessionId === 'string' && cache.workerSessionIds.has(sessionId)) return '';
  return cache.line;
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
  await writeFile(file, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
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
    try {
      const list = await svc.sessions.list();
      sessionUpdatedAtById = new Map((list ?? []).map((s) => [s.sessionId, s.updatedAt]));
    } catch { /* 会话列表不可读：时间置空 */ }
    const sessions = svc.sessions;
    const buildSessionsInfo = async (target) => {
      const ids = target.sessionIds ?? [];
      let active = 0;
      for (const sessionId of ids) {
        try {
          const rt = await sessions.runtimeOf(sessionId);
          if (rt?.runtime === 'running' || (rt?.queueLength ?? 0) > 0) active += 1;
        } catch { /* 运行态不可读：不计入活跃 */ }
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
