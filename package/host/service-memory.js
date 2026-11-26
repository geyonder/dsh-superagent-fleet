// Bot、记忆、建 Bot 提案、Bot 直接对话、双层记忆同步、Dream 与旧领域胶囊迁移（从 service.js 拆出）。
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { canonicalize } from './registry.js';
import { botRunbookSeed, botStateSeed } from './templates.js';
import { detectSecret, isProposalExpired, memorySimilarity } from './home.js';
import { atomicWriteAbs, FleetServiceError, MAX_BOT_FILE_CHARS, readdirOrEmptyLocal } from './service-shared.js';
import {
  readWorkspaceMemory,
  writeWorkspaceMemoryEntry,
  dreamDirectoryMemory,
  ensureDirectoryMemoryScaffold,
  readDirectoryMemory,
  renderDirectoryBotContext,
  ingestDocToBotDirectory,
} from './workspace-memory.js';

const MAX_PLAN_BYTES = 256 * 1024;

// 建 Bot 提案 id 白名单（§2.1）：合法格式为 `bp-<ISO 时间戳(含:/.-)>-<6 位小写随机>`。
const SAFE_PROPOSAL_ID = /^bp-\d{4}-\d{2}-\d{2}T[\d:.-]+Z-[a-z0-9]{6}$/;
function assertSafeProposalId(proposalId) {
  if (typeof proposalId !== 'string' || !SAFE_PROPOSAL_ID.test(proposalId)) {
    throw new FleetServiceError('INVALID_INPUT', `malformed proposalId: ${String(proposalId)}`);
  }
}

function botProposalsDir(svc) {
  return path.join(svc.controlRoot, '.fleet', 'bot-proposals');
}

function splitCapsuleState(text) {
  return String(text)
    .split(/\n(?=#{1,3}\s|\n)/)
    .map((p) => p.replace(/^#{1,3}\s.*$/m, '').trim())
    .filter((p) => p.length > 0 && !/^（?本文件是/.test(p))
    .map((p) => p.replace(/\s+/g, ' ').slice(0, 300));
}

function memoryIdentifiers(text) {
  const matches = String(text).match(/[A-Za-z0-9_./:-]+|「[^」]+」|"[^"]+"/g) ?? [];
  return new Set(matches.map((m) => m.toLowerCase()));
}

function memoryIdentifiersCompatible(a, b) {
  const ia = memoryIdentifiers(a);
  const ib = memoryIdentifiers(b);
  if (ia.size === 0 || ib.size === 0) return true;
  for (const id of ia) if (ib.has(id)) return true;
  return false;
}

async function syncProjectSharedMemorySafe(svc, botId) {
  try {
    await syncProjectSharedMemory(svc, botId);
  } catch { /* 尽力而为 */ }
}

// ---------- Fleet Bot（新对象模型） ----------

export async function resolveBotWorkspacePath(svc, bot) {
  if (!bot) return null;
  if (bot.kind === 'project' && bot.workspaceId) {
    const ws = (await svc.listDiscoveredWorkspaces()).find((w) => w.id === bot.workspaceId);
    if (ws?.path) return path.resolve(ws.path);
  }
  if (typeof bot.workspacePath === 'string' && bot.workspacePath.trim()) {
    return path.resolve(bot.workspacePath.trim());
  }
  if (bot.kind === 'expert') {
    const settings = await svc.home.readSettings();
    const globalRoot = svc.home.effectiveGlobalMemoryRoot(settings);
    return path.resolve(globalRoot, 'experts', bot.dir || bot.id);
  }
  return null;
}

export async function listFleetBots(svc) {
  const bots = [];
  for (const bot of await svc.home.listBots()) {
    let contextPreview = null;
    try {
      contextPreview = (await getFleetBotContext(svc, { botId: bot.id, maxChars: 4096 })).context;
    } catch { /* 单 Bot 渲染失败不阻断列表 */ }
    const workspacePath = await resolveBotWorkspacePath(svc, bot).catch(() => null);
    bots.push({ ...bot, workspacePath, contextPreview });
  }
  return { ok: true, bots };
}

export async function getFleetBotContext(svc, { botId, maxChars = 4096, skipAgentsIndex = false } = {}) {
  if (typeof botId !== 'string' || botId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId is required');
  }
  const cap = Number.isFinite(Number(maxChars)) ? Math.min(Math.max(Number(maxChars), 512), 8192) : 4096;
  const bot = await svc.home.getBot(botId);
  const botDir = await resolveBotWorkspacePath(svc, bot);
  if (botDir && existsSync(botDir)) {
    const hasDirMem = existsSync(path.join(botDir, 'AGENTS.md')) || existsSync(path.join(botDir, '.memory'));
    if (hasDirMem || bot?.kind === 'expert') {
      const mem = await svc.home.readMemory(botId).catch(() => ({ entries: [] }));
      const extraEntries = (mem.entries ?? []).filter((e) =>
        e.revokedAt === null && e.supersededBy === null && e.dormantAt === null
        && (e.kind === 'rule' || e.kind === 'profile'));
      const context = await renderDirectoryBotContext(botDir, bot, { maxChars: cap, extraEntries, skipAgentsIndex });
      return { ok: true, botId, context };
    }
  }
  const context = await svc.home.renderBotContext(botId, { maxChars: cap });
  return { ok: true, botId, context };
}

export async function createFleetBot(svc, body) {
  const settings = await svc.home.readSettings();
  const payload = { ...(body ?? {}) };
  let bot = await svc.home.createBot(payload);
  if (bot?.kind === 'expert') {
    const expDir = await resolveBotWorkspacePath(svc, bot);
    if (expDir && bot.workspacePath !== expDir) {
      bot = await svc.home.updateBot(bot.id, { workspacePath: expDir, template: 'knowledge' });
    }
    await syncExpertToGlobalMemorySafe(svc, bot, { instructions: payload.instructions, settings });
    await svc.refreshRouterDirectoryCache?.();
  } else if (bot?.kind === 'project') {
    const wsDir = await resolveBotWorkspacePath(svc, bot);
    if (wsDir && bot.workspacePath !== wsDir) {
      bot = await svc.home.updateBot(bot.id, { workspacePath: wsDir, template: 'project' });
    }
  }
  return { ok: true, bot };
}

export async function updateFleetBot(svc, { botId, ...patch } = {}) {
  if (typeof botId !== 'string' || botId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId is required');
  }
  const bot = await svc.home.updateBot(botId, patch);
  if (bot?.kind === 'expert') {
    await syncExpertToGlobalMemorySafe(svc, bot, { instructions: patch.instructions });
  }
  await svc.refreshRouterDirectoryCache?.();
  return { ok: true, bot };
}

export async function getFleetBotMemory(svc, { botId } = {}) {
  if (typeof botId !== 'string' || botId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId is required');
  }
  const bot = await svc.home.getBot(botId);
  const legacyMemory = await svc.home.readMemory(botId);
  if (!bot) throw new FleetServiceError('BOT_NOT_FOUND', `fleet bot not found: ${botId}`);

  if (bot.kind === 'expert') {
    await syncExpertToGlobalMemorySafe(svc, bot);
  }
  const dirPath = await resolveBotWorkspacePath(svc, bot);
  if (dirPath && existsSync(dirPath)) {
    const dirMem = await readDirectoryMemory(dirPath, {
      template: bot.template ?? (bot.kind === 'project' ? 'project' : 'knowledge'),
      includeArchive: true,
    });
    return {
      ok: true,
      bot: { ...bot, workspacePath: dirPath, template: dirMem.template },
      source: 'directory-memory',
      template: dirMem.template,
      workspacePath: dirPath,
      expertMemoryPath: bot.kind === 'expert' ? dirPath : null,
      indexFile: dirMem.indexFile,
      docs: dirMem.docs,
      archives: dirMem.archives,
      episodesCount: dirMem.archivesCount,
      files: dirMem.files,
      legacyEntries: legacyMemory.entries,
      memory: legacyMemory,
    };
  }
  return { ok: true, bot, source: 'bot-json', memory: legacyMemory };
}

export async function addFleetMemory(svc, { botId, kind, content, source, ref, mode, importance } = {}) {
  if (typeof botId !== 'string' || botId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId is required');
  }
  const { entry, duplicateOf } = await svc.home.addMemoryEntry(botId, { kind, content, source, ref, mode, importance });
  await syncProjectSharedMemorySafe(svc, botId);
  return { ok: true, entry, duplicateOf };
}

// ---------- P4-5 迁移工具：旧胶囊 01-bots/ → Fleet Bot 记忆 ----------

export async function migrateLegacyCapsules(svc, { dryRun = true } = {}) {
  const store = svc.requireStore();
  const capsulesDir = path.join(svc.controlRoot, '01-bots');
  const plan = { capsules: [], tasks: 0, notes: [] };
  if (!existsSync(capsulesDir)) {
    return { ok: true, dryRun, plan, message: '没有 01-bots/ 目录，无需迁移。' };
  }
  const ids = (await readdirOrEmptyLocal(capsulesDir))
    .filter((name) => /^[a-z0-9][a-z0-9._-]{0,63}$/.test(name));
  const existingBots = await svc.home.listBots();
  for (const id of ids) {
    const statePath = path.join(capsulesDir, id, 'state.md');
    const runbookPath = path.join(capsulesDir, id, 'runbook.md');
    const state = existsSync(statePath) ? await readFile(statePath, 'utf8').catch(() => '') : '';
    const runbook = existsSync(runbookPath) ? await readFile(runbookPath, 'utf8').catch(() => '') : '';
    const paragraphs = splitCapsuleState(state);
    const existing = existingBots.find((b) => b.id === id);
    plan.capsules.push({
      botId: id,
      existed: Boolean(existing),
      profileEntries: paragraphs,
      runbookAppended: runbook.trim().length > 0,
    });
  }
  const registry = await store.readRegistry();
  plan.tasks = registry.tasks.filter((t) => t.payload.origin == null).length;
  plan.notes.push('执行时：01-bots/ 整体改名为 01-bots.migrated/（不删除）');
  if (dryRun === true) {
    return { ok: true, dryRun: true, plan, message: `干跑完成：${plan.capsules.length} 个胶囊、${plan.tasks} 个旧任务可迁移。确认后执行。` };
  }
  const applied = [];
  for (const capsule of plan.capsules) {
    let botId = capsule.botId;
    const existing = await svc.home.getBot(botId);
    if (existing) {
      applied.push({ botId, skipped: 'fleet bot already exists' });
      continue;
    }
    const bot = await svc.home.createBot({
      name: botId,
      kind: 'expert',
      description: `由旧领域胶囊 01-bots/${botId} 迁移。`,
      instructions: `# ${botId}\n\n（职责说明迁移自 01-bots/${botId}；领域规约见下方追加段。）\n`,
    });
    botId = bot.id;
    let added = 0;
    for (const paragraph of capsule.profileEntries) {
      try {
        await svc.home.addMemoryEntry(bot.id, {
          kind: 'profile', mode: 'evidence', content: paragraph,
          source: { type: 'legacy', ref: `01-bots/${capsule.botId}/state.md` },
        });
        added += 1;
      } catch { /* 单条失败跳过（去重提示等） */ }
    }
    if (capsule.runbookAppended) {
      const runbookText = await readFile(path.join(capsulesDir, capsule.botId, 'runbook.md'), 'utf8').catch(() => '');
      const current = await readFile(path.join(svc.home.botDir(bot.id), 'instructions.md'), 'utf8').catch(() => '');
      await atomicWriteAbs(
        path.join(svc.home.botDir(bot.id), 'instructions.md'),
        `${current.replace(/\s*$/, '')}\n\n---\n\n## 领域规约（迁移自 01-bots/${capsule.botId}/runbook.md）\n\n${runbookText}`,
      );
      await svc.home.updateBot(bot.id, {});
    }
    applied.push({ botId: bot.id, addedProfiles: added, runbookAppended: capsule.runbookAppended });
  }
  let tasksPatched = 0;
  for (const entry of registry.tasks) {
    if (entry.payload.origin == null) {
      entry.payload.origin = 'legacy';
      entry.revision += 1;
      tasksPatched += 1;
    }
  }
  await atomicWriteAbs(path.join(svc.controlRoot, 'registry.json'), `${canonicalize(registry)}\n`);
  const migratedDir = path.join(svc.controlRoot, '01-bots.migrated');
  let renamed = false;
  try {
    await rename(capsulesDir, migratedDir);
    renamed = true;
  } catch { /* 已被并发迁移：跳过 */ }
  const report = { at: svc.now().toISOString(), applied, tasksPatched, renamed };
  await atomicWriteAbs(
    path.join(svc.controlRoot, '.fleet', 'operations', `migrate-legacy-${Date.now()}.json`),
    `${canonicalize(report)}\n`,
  );
  return {
    ok: true, dryRun: false, applied, tasksPatched, renamed,
    message: `迁移完成：${applied.length} 个胶囊、${tasksPatched} 个旧任务补 origin；旧目录已改名 01-bots.migrated/。报告在 .fleet/operations/。`,
  };
}

// ---------- 一句话建 Bot（P3-6，D-031 §7）：提案 → 用户确认 → 落盘 ----------

export async function proposeBotCreation(svc, { name, description = '', instructions = '', initialRules = [], capabilities = [] } = {}) {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new FleetServiceError('INVALID_INPUT', 'name is required');
  }
  if (!Array.isArray(initialRules)) {
    throw new FleetServiceError('INVALID_INPUT', 'initialRules must be an array of strings');
  }
  const normalizedName = name.trim();
  const nameKey = normalizedName.toLowerCase();
  const existingBots = await svc.home.listBots();
  const duplicateBot = existingBots.find((b) => String(b.name ?? '').trim().toLowerCase() === nameKey);
  if (duplicateBot) {
    throw new FleetServiceError('BOT_EXISTS', `已存在同名 Bot「${duplicateBot.name}」（id: ${duplicateBot.id}），无需重复创建。`);
  }
  const existingProposals = (await listBotCreationProposals(svc)).proposals ?? [];
  const duplicateProposal = existingProposals.find((p) => !p.expired && String(p.name ?? '').trim().toLowerCase() === nameKey);
  if (duplicateProposal) {
    return {
      ok: true,
      proposalId: duplicateProposal.proposalId,
      needsConfirmation: true,
      deduplicated: true,
      message: `已存在同名待确认建 Bot 提案 ${duplicateProposal.proposalId}（名称：${duplicateProposal.name}），请直接确认或拒绝原提案。`,
    };
  }
  const rules = initialRules.map((c) => String(c)).filter((c) => c.trim() !== '').slice(0, 8);
  for (const rule of rules) {
    const secret = detectSecret(rule);
    if (secret) {
      throw new FleetServiceError('SECRET_DETECTED', `initialRules contain ${secret}; secrets never go into memory`);
    }
  }
  const dir = botProposalsDir(svc);
  await mkdir(dir, { recursive: true });
  const proposal = {
    proposalId: 'bp-' + svc.now().toISOString().replace(/[:.]/g, '-') + '-' + Math.random().toString(36).slice(2, 8),
    name: normalizedName,
    description: String(description ?? ''),
    instructions: String(instructions ?? ''),
    initialRules: rules,
    capabilities: Array.isArray(capabilities) ? capabilities.map(String).slice(0, 12) : [],
    createdAt: svc.now().toISOString(),
    status: 'pending',
  };
  await atomicWriteAbs(path.join(dir, proposal.proposalId + '.json'), `${canonicalize(proposal)}\n`);
  return {
    ok: true,
    proposalId: proposal.proposalId,
    needsConfirmation: true,
    message: `建 Bot 提案 ${proposal.proposalId} 已生成（名称：${proposal.name}${rules.length > 0 ? `，含 ${rules.length} 条初始规则` : ''}）。请向用户确认后调 fleet_bot_confirm 生效，或在面板确认。`,
  };
}

export async function listBotCreationProposals(svc) {
  const dir = botProposalsDir(svc);
  const names = await readdirOrEmptyLocal(dir);
  const proposals = [];
  for (const name of names.filter((n) => n.endsWith('.json')).sort().reverse()) {
    try {
      const value = JSON.parse(await readFile(path.join(dir, name), 'utf8'));
      if (value?.proposalId && value.status === 'pending') {
        if (isProposalExpired(value, svc.now)) value.expired = true;
        proposals.push(value);
      }
    } catch { /* 损坏提案跳过 */ }
  }
  return { ok: true, proposals };
}

export async function confirmBotCreation(svc, { proposalId, userConfirmed } = {}) {
  if (userConfirmed !== true) {
    throw new FleetServiceError('CONFIRMATION_REQUIRED', 'bot creation requires explicit user confirmation');
  }
  assertSafeProposalId(proposalId);
  const file = path.join(botProposalsDir(svc), `${String(proposalId)}.json`);
  let proposal;
  try {
    proposal = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    throw new FleetServiceError('PROPOSAL_NOT_FOUND', `bot proposal not found: ${String(proposalId)}`);
  }
  if (proposal.status !== 'pending') {
    throw new FleetServiceError('PROPOSAL_NOT_PENDING', `proposal ${proposalId} is ${proposal.status}`);
  }
  if (isProposalExpired(proposal, svc.now)) {
    throw new FleetServiceError('PROPOSAL_EXPIRED', `proposal ${proposalId} 已过期（生成超过 7 天），请让主对话重新生成`);
  }
  let bot = await svc.home.createBot({
    name: proposal.name,
    kind: 'expert',
    template: 'knowledge',
    description: proposal.description,
    instructions: proposal.instructions
      || `# ${proposal.name}\n\n负责 ${proposal.name} 相关领域的任务执行与知识沉淀，详细职责由用户在 AGENTS.md 与专题文档中维护。\n`,
    capabilities: proposal.capabilities,
  });
  const expDir = await resolveBotWorkspacePath(svc, bot);
  if (expDir && bot.workspacePath !== expDir) {
    bot = await svc.home.updateBot(bot.id, { workspacePath: expDir, template: 'knowledge' });
  }
  for (const rule of proposal.initialRules ?? []) {
    await svc.home.addMemoryEntry(bot.id, {
      kind: 'rule', mode: 'evidence', content: rule, source: { type: 'user', ref: proposal.proposalId },
    });
  }
  proposal.status = 'applied';
  proposal.botId = bot.id;
  proposal.appliedAt = svc.now().toISOString();
  await atomicWriteAbs(file, `${canonicalize(proposal)}\n`);
  await syncExpertToGlobalMemorySafe(svc, bot, { instructions: proposal.instructions });
  await svc.refreshRouterDirectoryCache?.();
  await svc.writeDispatchReceipt(`bot-confirm-${proposal.proposalId}`, {
    kind: 'bot-creation-confirm', proposalId: proposal.proposalId, botId: bot.id,
    at: svc.now().toISOString(),
  });
  return { ok: true, bot, proposalId: proposal.proposalId };
}

export async function rejectBotCreation(svc, { proposalId } = {}) {
  assertSafeProposalId(proposalId);
  const file = path.join(botProposalsDir(svc), `${String(proposalId)}.json`);
  let proposal;
  try {
    proposal = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    throw new FleetServiceError('PROPOSAL_NOT_FOUND', `bot proposal not found: ${String(proposalId)}`);
  }
  if (proposal.status !== 'pending') {
    throw new FleetServiceError('PROPOSAL_NOT_PENDING', `proposal ${proposalId} is ${proposal.status}`);
  }
  proposal.status = 'rejected';
  proposal.rejectedAt = svc.now().toISOString();
  await atomicWriteAbs(file, `${canonicalize(proposal)}\n`);
  await svc.writeDispatchReceipt(`bot-reject-${proposal.proposalId}`, {
    kind: 'bot-creation-reject', proposalId: proposal.proposalId,
    at: svc.now().toISOString(),
  });
  return { ok: true, proposalId, rejected: true };
}

// ---------- Bot 直接对话（P3-7 / D-037） ----------

async function latestWorkspaceChatSession(svc, ws) {
  if (!svc.sessions || typeof svc.sessions.list !== 'function') return null;
  let list = [];
  try { list = await svc.sessions.list(); } catch { return null; }
  const busy = new Set();
  try {
    const registry = await svc.requireStore().readRegistry();
    for (const t of registry.tasks) {
      if (t.payload.activeSessionId && ['planned', 'active', 'blocked'].includes(t.payload.status)) {
        busy.add(t.payload.activeSessionId);
      }
    }
  } catch { /* registry 不可用：尽力而为，不做占用排除 */ }
  const ids = new Set(Array.isArray(ws.sessionIds) ? ws.sessionIds : []);
  const wsPath = path.resolve(ws.path);
  const candidates = (Array.isArray(list) ? list : []).filter((s) =>
    typeof s?.cwd === 'string'
    && (ids.has(s.sessionId) || path.resolve(s.cwd) === wsPath)
    && !busy.has(s.sessionId));
  candidates.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
  return candidates[0] ?? null;
}

export async function getBotChatStatus(svc, { botId } = {}) {
  if (typeof botId !== 'string' || botId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId is required');
  }
  const bot = await svc.home.getBot(botId);
  if (!bot) throw new FleetServiceError('BOT_NOT_FOUND', `fleet bot not found: ${botId}`);
  if (bot.kind === 'project' && bot.workspaceId) {
    const ws = (await svc.listDiscoveredWorkspaces()).find((w) => w.id === bot.workspaceId);
    if (ws) {
      const latest = await latestWorkspaceChatSession(svc, ws);
      return {
        ok: true,
        botId,
        botName: bot.name,
        supported: true,
        kind: 'project',
        workspaceId: ws.id,
        chatSessionId: latest?.sessionId ?? null,
        exists: Boolean(latest),
        title: `Bot · ${bot.name}`,
        cwd: ws.path,
      };
    }
  }
  const botDir = await resolveBotWorkspacePath(svc, bot);
  const raw = await svc.home.readBotRaw(botId);
  const chatSessionId = raw?.chatSessionId ?? null;
  let exists = false;
  let workspaceId = null;
  if (botDir && svc.workspaceRegistry && typeof svc.workspaceRegistry.resolveByPath === 'function') {
    try {
      const ws = await svc.workspaceRegistry.resolveByPath(botDir);
      workspaceId = ws?.id ?? null;
    } catch { workspaceId = null; }
  }
  if (chatSessionId && svc.sessions && botDir) {
    try {
      const s = await svc.sessions.get(chatSessionId);
      const cwdMatches = Boolean(s && typeof s.cwd === 'string' && path.resolve(s.cwd) === path.resolve(botDir));
      const workspaceReady = !svc.workspaceRegistry || Boolean(workspaceId);
      exists = cwdMatches && workspaceReady;
    } catch { exists = false; }
  }
  return {
    ok: true,
    botId,
    botName: bot.name,
    supported: bot.kind === 'expert',
    chatSessionId,
    exists,
    workspaceId,
    title: `Bot · ${bot.name}`,
    cwd: bot.kind === 'expert' ? botDir : null,
  };
}

export async function ensureBotChatSession(svc, { botId } = {}) {
  const status = await getBotChatStatus(svc, { botId });
  if (!status.supported) {
    throw new FleetServiceError('CHAT_UNSUPPORTED', '项目 Bot 绑定工作区，请直接到该项目对话里 @ 它');
  }
  if (status.chatSessionId && status.exists) {
    return { ok: true, botId, sessionId: status.chatSessionId, chatSessionId: status.chatSessionId, created: false, title: status.title, workspaceId: status.workspaceId ?? null };
  }
  const sessions = svc.requireSessions();
  if (status.kind === 'project') {
    const created = await sessions.create({ workspaceId: status.workspaceId });
    try {
      await sessions.rename({ sessionId: created.sessionId, title: status.title });
    } catch { /* 改名失败不阻断 */ }
    return { ok: true, botId, sessionId: created.sessionId, chatSessionId: created.sessionId, created: true, title: status.title, cwd: status.cwd, workspaceId: status.workspaceId };
  }
  const bot = await svc.home.getBot(botId);
  if (bot) await syncExpertToGlobalMemorySafe(svc, bot);
  // DSH 0.2.2+ 仅 cwd 建会话而不登记 workspaceRegistry 时，打开会话会落入「选择一个工作区开始」空界面；
  // 需先确保目录在 workspaceRegistry 登记，再按 workspaceId 建会话。
  let wsId = status.workspaceId ?? null;
  if (!wsId && svc.workspaceRegistry && typeof svc.workspaceRegistry.create === 'function' && status.cwd) {
    const ws = await svc.workspaceRegistry.create(status.cwd, status.title);
    wsId = ws?.id ?? null;
  }
  const created = wsId
    ? await sessions.create({ workspaceId: wsId })
    : await sessions.create({ cwd: status.cwd });
  try {
    await sessions.rename({ sessionId: created.sessionId, title: status.title });
  } catch { /* 改名失败不阻断 */ }
  await svc.home.setBotChatSession(botId, created.sessionId);
  return { ok: true, botId, sessionId: created.sessionId, chatSessionId: created.sessionId, created: true, title: status.title, cwd: status.cwd, workspaceId: wsId };
}

// ---------- 记忆教条 / 遗忘 / 检索 / 补丁 / 做梦 / 统一目录收编 ----------

async function expertMemoryDir(svc, bot) {
  return resolveBotWorkspacePath(svc, bot);
}

async function syncExpertToGlobalMemorySafe(svc, bot, { instructions = null } = {}) {
  if (!bot || bot.kind !== 'expert') return;
  try {
    const expDir = await resolveBotWorkspacePath(svc, bot);
    if (!expDir) return;
    let instrText = typeof instructions === 'string' ? instructions : '';
    if (!instrText) {
      instrText = await readFile(path.join(svc.home.botDir(bot.id), 'instructions.md'), 'utf8').catch(() => '');
      if (instrText === `# ${bot.name}\n\n（职责待补充。）\n`) instrText = '';
    }
    const mem = await svc.home.readMemory(bot.id).catch(() => ({ entries: [] }));
    const active = (mem.entries ?? []).filter((e) => e.revokedAt === null && e.supersededBy === null && e.dormantAt === null);
    const initialRules = active.filter((e) => e.kind === 'rule' || e.kind === 'belief').map((e) => e.content);
    const initialProfiles = active.filter((e) => e.kind === 'profile').map((e) => e.content);
    await ensureDirectoryMemoryScaffold(expDir, {
      template: existsSync(path.join(expDir, '.memory')) ? 'project' : 'knowledge',
      name: bot.name,
      description: bot.description ?? '',
      instructions: instrText,
      initialRules,
      initialProfiles,
      now: svc.now(),
    });
  } catch { /* 目录同步尽力而为 */ }
}

export async function teachFleetMemory(svc, { botId, kind, content, ref = null, userConfirmed = false } = {}) {
  if (typeof botId !== 'string' || botId === '' || typeof content !== 'string' || content.trim() === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId and content are required');
  }
  if (!['rule', 'profile', 'experience', 'belief'].includes(kind)) {
    throw new FleetServiceError('INVALID_INPUT', 'kind must be one of rule/profile/experience/belief');
  }
  const bot = await svc.home.getBot(botId);
  if (!bot) throw new FleetServiceError('BOT_NOT_FOUND', `fleet bot not found: ${botId}`);

  if (bot.kind === 'project' && bot.workspaceId) {
    const ws = (await svc.listDiscoveredWorkspaces()).find((w) => w.id === bot.workspaceId);
    if (ws?.path && existsSync(ws.path)) {
      if ((kind === 'rule' || kind === 'belief') && userConfirmed !== true) {
        const patch = await svc.home.createMemoryPatch(botId, {
          sourceType: 'user',
          ref,
          proposals: [{ action: 'add', kind, mode: 'evidence', content: content.trim() }],
        });
        return {
          ok: true,
          needsConfirmation: true,
          patchId: patch.patchId,
          message: `${kind === 'rule' ? '规则' : '信念'}记忆需要用户确认：提案 ${patch.patchId} 已生成，请在 Fleet 面板确认后写入工作区 .memory/。`,
        };
      }
      try {
        const written = await writeWorkspaceMemoryEntry(ws.path, {
          kind,
          content,
          scope: 'shared',
          source: userConfirmed === true ? 'user' : 'agent',
          template: 'project',
          now: svc.now(),
        });
        if (userConfirmed === true) {
          await svc.writeDispatchReceipt(`teach-direct-ws-${Date.now()}`, {
            kind: 'workspace-memory-teach', botId, workspaceId: ws.id, file: written.file, memoryKind: kind, ref,
            at: svc.now().toISOString(),
          });
        }
        return {
          ok: true,
          written: true,
          workspaceMemory: written,
          entry: { id: written.file, kind, mode: 'evidence', scope: 'shared', content: content.trim(), source: { type: userConfirmed === true ? 'user' : 'agent', ref } },
          message: `已写入工作区 ${written.file}。`,
        };
      } catch (err) {
        if (err?.code === 'SECRET_DETECTED') {
          throw new FleetServiceError('SECRET_DETECTED', err.message);
        }
        throw err;
      }
    }
  }

  if (kind === 'rule' || kind === 'belief') {
    if (userConfirmed === true) {
      const { entry, duplicateOf } = await svc.home.addMemoryEntry(botId, {
        kind, mode: 'evidence', content, source: { type: 'user', ref },
      });
      await svc.home.closeMatchingMemoryPatches(botId, { kind, content, refId: entry.id });
      await syncExpertToGlobalMemorySafe(svc, bot);
      if (bot.kind === 'expert') {
        const expDir = await resolveBotWorkspacePath(svc, bot);
        if (expDir) {
          await writeWorkspaceMemoryEntry(expDir, {
            kind,
            content,
            scope: 'shared',
            source: 'user',
            template: existsSync(path.join(expDir, '.memory')) ? 'project' : 'knowledge',
            now: svc.now(),
          }).catch(() => { });
        }
      }
      await svc.writeDispatchReceipt(`teach-direct-${entry.id}`, {
        kind: 'memory-teach-direct', botId, entryId: entry.id, memoryKind: kind, ref,
        at: svc.now().toISOString(),
      });
      return {
        ok: true,
        written: true,
        entry,
        duplicateOf,
        message: '已按用户明确指令记住（可在对话中说「忘掉」或在面板撤回）。',
      };
    }
    const existingMem = await svc.home.readMemory(botId);
    const activeDup = existingMem.entries.find((e) =>
      e.kind === kind && e.revokedAt === null && e.supersededBy === null && e.dormantAt === null
      && memorySimilarity(e.content, content) >= 0.85);
    if (activeDup) {
      return {
        ok: true,
        alreadyExists: true,
        entry: activeDup,
        message: `该 Bot 已有相近记忆（#${activeDup.id}），无需重复生成待确认提案。`,
      };
    }
    const pendingPatches = await svc.home.listMemoryPatches(botId, { status: 'pending' });
    const dupPatch = pendingPatches.find((p) => !p.expired && Array.isArray(p.proposals)
      && p.proposals.some((item) => item?.action === 'add' && item.kind === kind && memorySimilarity(item.content, content) >= 0.85));
    if (dupPatch) {
      return {
        ok: true,
        needsConfirmation: true,
        deduplicated: true,
        patchId: dupPatch.patchId,
        message: `已存在相近待确认记忆提案 ${dupPatch.patchId}，请直接确认或拒绝原提案。`,
      };
    }
    const patch = await svc.home.createMemoryPatch(botId, {
      sourceType: 'user',
      ref,
      proposals: [{ action: 'add', kind, mode: 'evidence', content: content.trim() }],
    });
    return {
      ok: true,
      needsConfirmation: true,
      patchId: patch.patchId,
      message: `${kind === 'rule' ? '规则' : '信念'}记忆需要用户确认：提案 ${patch.patchId} 已生成，请向用户确认后调 fleet_memory_patch_confirm 生效（或在面板确认）。`,
    };
  }
  const { entry, duplicateOf } = await svc.home.addMemoryEntry(botId, {
    kind, mode: 'evidence', content, source: { type: 'user', ref },
  });
  await svc.home.closeMatchingMemoryPatches(botId, { kind, content, refId: entry.id });
  await syncExpertToGlobalMemorySafe(svc, bot);
  if (bot.kind === 'expert') {
    const expDir = await resolveBotWorkspacePath(svc, bot);
    if (expDir) {
      await writeWorkspaceMemoryEntry(expDir, {
        kind,
        content,
        scope: 'shared',
        source: 'user',
        template: existsSync(path.join(expDir, '.memory')) ? 'project' : 'knowledge',
        now: svc.now(),
      }).catch(() => { });
    }
  }
  return {
    ok: true,
    written: true,
    entry,
    duplicateOf,
    message: duplicateOf
      ? `已记住（与已有条目 #${duplicateOf.id} 相近，可在面板合并或撤回）。`
      : '已记住，可撤回。',
  };
}

export async function forgetFleetMemory(svc, { botId, entryId } = {}) {
  if (typeof botId !== 'string' || botId === '' || typeof entryId !== 'string' || entryId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId and entryId are required');
  }
  const entry = await svc.home.revokeMemoryEntry(botId, entryId);
  return { ok: true, entry, message: '已忘掉（撤回标记，可在面板查看与恢复删除）。' };
}

export async function searchFleetMemory(svc, { botId, workspaceId, kind, query } = {}) {
  const targets = [];
  let targetWorkspace = null;
  const discovered = await svc.listDiscoveredWorkspaces();
  if (typeof botId === 'string' && botId !== '') {
    const bot = await svc.home.getBot(botId);
    if (!bot) throw new FleetServiceError('BOT_NOT_FOUND', `fleet bot not found: ${botId}`);
    targets.push(bot);
    if (bot.kind === 'project' && bot.workspaceId) {
      targetWorkspace = discovered.find((w) => w.id === bot.workspaceId) ?? null;
    }
  } else if (typeof workspaceId === 'string' && workspaceId !== '') {
    const ws = discovered.find((w) => w.id === workspaceId);
    targetWorkspace = ws ?? null;
    const adoptedId = ws?.projectBotId ?? (await svc.home.readSettings()).adoptedWorkspaces[workspaceId]?.projectBotId ?? null;
    if (adoptedId) {
      const bot = await svc.home.getBot(adoptedId);
      if (bot) targets.push(bot);
    } else if (!targetWorkspace) {
      throw new FleetServiceError('NO_PROJECT_BOT', `workspace ${workspaceId} 没有项目 Bot（未接管）`);
    }
  } else {
    throw new FleetServiceError('INVALID_INPUT', 'botId or workspaceId is required');
  }
  const results = [];
  if (targetWorkspace?.path && existsSync(targetWorkspace.path)) {
    const wsMem = await readWorkspaceMemory(targetWorkspace.path, { kind: kind ?? null, query: query ?? null });
    for (const e of wsMem.entries) {
      results.push({
        botId: targets[0]?.id ?? null,
        botName: targetWorkspace.title || targetWorkspace.id,
        entryId: e.id,
        kind: e.kind,
        mode: 'evidence',
        content: `[${e.file}] ${e.content}`,
        source: { type: 'workspace', ref: e.file },
        createdAt: null,
        importance: 0.8,
      });
    }
  }
  for (const bot of targets) {
    const entries = await svc.home.searchMemory(bot.id, { kind: kind ?? null, query: query ?? null });
    const seenTexts = new Set();
    for (const e of entries) {
      seenTexts.add(e.content.trim());
      results.push({
        botId: bot.id, botName: bot.name, entryId: e.id, kind: e.kind, mode: e.mode,
        content: e.content, source: e.source, createdAt: e.createdAt, importance: e.importance,
      });
    }
    if (bot.kind === 'expert') {
      const expDir = await resolveBotWorkspacePath(svc, bot);
      if (expDir && existsSync(expDir)) {
        const expMem = await readDirectoryMemory(expDir, { query: query ?? null });
        for (const e of expMem.entries) {
          if (kind && e.kind !== kind) continue;
          if (e.file === 'AGENTS.md' || seenTexts.has(e.content.trim())) continue;
          if ([...seenTexts].some((t) => e.content.includes(t))) continue;
          results.push({
            botId: bot.id,
            botName: bot.name,
            entryId: e.id,
            kind: e.kind,
            mode: 'evidence',
            content: `[${e.file}] ${e.content}`,
            source: { type: 'workspace', ref: e.file },
            createdAt: null,
            importance: 0.8,
          });
        }
      }
    }
  }
  return {
    ok: true,
    results,
    emptyNote: results.length === 0 ? '没有找到相关记忆。不要编造记忆；可以把当前事实通过 fleet_memory_teach 记下来。' : null,
  };
}

export async function listFleetMemoryPatches(svc, { botId, status } = {}) {
  if (typeof botId !== 'string' || botId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId is required');
  }
  const bot = await svc.home.getBot(botId);
  if (!bot) throw new FleetServiceError('BOT_NOT_FOUND', `fleet bot not found: ${botId}`);
  const patches = await svc.home.listMemoryPatches(botId, { status: status ?? 'pending' });
  return { ok: true, bot, patches };
}

export async function applyFleetMemoryPatch(svc, { botId, patchId, userConfirmed } = {}) {
  if (userConfirmed !== true) {
    throw new FleetServiceError('CONFIRMATION_REQUIRED', 'memory patch apply requires explicit user confirmation');
  }
  if (typeof botId !== 'string' || botId === '' || typeof patchId !== 'string' || patchId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId and patchId are required');
  }
  const patch = await svc.home.applyMemoryPatch(botId, patchId);
  const bot = await svc.home.getBot(botId);
  if (bot?.kind === 'project' && bot.workspaceId) {
    const ws = (await svc.listDiscoveredWorkspaces()).find((w) => w.id === bot.workspaceId);
    if (ws?.path && existsSync(ws.path)) {
      for (const p of (patch.proposals ?? [])) {
        if (p?.action === 'add' && typeof p.content === 'string') {
          try {
            await writeWorkspaceMemoryEntry(ws.path, {
              kind: p.kind || 'rule',
              content: p.content,
              scope: 'shared',
              source: patch.sourceType || 'user',
              template: 'project',
              now: svc.now(),
            });
          } catch { /* 不阻断 */ }
        }
      }
    }
  } else if (bot?.kind === 'expert') {
    await syncExpertToGlobalMemorySafe(svc, bot);
    const expDir = await resolveBotWorkspacePath(svc, bot);
    if (expDir) {
      const tpl = existsSync(path.join(expDir, '.memory')) ? 'project' : 'knowledge';
      for (const p of (patch.proposals ?? [])) {
        if (p?.action === 'add' && typeof p.content === 'string') {
          await writeWorkspaceMemoryEntry(expDir, {
            kind: p.kind || 'rule',
            content: p.content,
            scope: 'shared',
            source: patch.sourceType || 'user',
            template: tpl,
            now: svc.now(),
          }).catch(() => { });
        }
      }
    }
  }
  await svc.refreshRouterDirectoryCache?.();
  await svc.writeDispatchReceipt(`mp-apply-${patchId}`, {
    kind: 'memory-patch-apply', botId, patchId, applied: patch.applied,
    at: svc.now().toISOString(),
  });
  return { ok: true, patchId, applied: patch.applied };
}

export async function rejectFleetMemoryPatch(svc, { botId, patchId } = {}) {
  if (typeof botId !== 'string' || botId === '' || typeof patchId !== 'string' || patchId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId and patchId are required');
  }
  await svc.home.rejectMemoryPatch(botId, patchId);
  await svc.writeDispatchReceipt(`mp-reject-${patchId}`, {
    kind: 'memory-patch-reject', botId, patchId,
    at: svc.now().toISOString(),
  });
  return { ok: true, patchId, rejected: true };
}

export async function dreamFleetBot(svc, { botId } = {}) {
  if (typeof botId !== 'string' || botId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId is required');
  }
  const bot = await svc.home.getBot(botId);
  if (!bot) throw new FleetServiceError('BOT_NOT_FOUND', `fleet bot not found: ${botId}`);
  const dormantIds = await svc.home.sweepMemory(botId);
  const memory = await svc.home.readMemory(botId);
  const pool = memory.entries.filter((e) => e.revokedAt === null && e.supersededBy === null && e.dormantAt === null);
  const proposals = [];
  const handled = new Set();
  for (let i = 0; i < pool.length; i += 1) {
    if (handled.has(pool[i].id)) continue;
    const cluster = [pool[i]];
    for (let j = i + 1; j < pool.length; j += 1) {
      if (handled.has(pool[j].id) || pool[j].kind !== pool[i].kind) continue;
      if (memorySimilarity(pool[i].content, pool[j].content) >= 0.75
        && memoryIdentifiersCompatible(pool[i].content, pool[j].content)) {
        cluster.push(pool[j]);
        handled.add(pool[j].id);
      }
    }
    if (cluster.length >= 2) {
      handled.add(pool[i].id);
      const keeper = cluster.reduce((a, b) => (b.content.length > a.content.length ? b : a));
      proposals.push({
        action: 'add',
        kind: keeper.kind,
        mode: keeper.mode,
        content: keeper.content,
        importance: Math.max(...cluster.map((e) => e.importance)),
        supersedeIds: cluster.map((e) => e.id),
        note: `合并 ${cluster.length} 条相近记忆`,
      });
    }
  }
  const NEGATION = /不|别|禁止|无法|取消/;
  for (let i = 0; i < pool.length; i += 1) {
    for (let j = i + 1; j < pool.length; j += 1) {
      if (pool[i].kind !== pool[j].kind) continue;
      const sim = memorySimilarity(pool[i].content, pool[j].content);
      if (sim >= 0.5 && sim < 0.75 && NEGATION.test(pool[i].content) !== NEGATION.test(pool[j].content)) {
        proposals.push({
          action: 'conflict',
          entryIdA: pool[i].id, entryIdB: pool[j].id,
          note: '两条相近但措辞相反，标记冲突供用户取舍',
        });
      }
    }
  }
  const nowMs = Date.now();
  for (const e of pool) {
    if (e.importance < 0.3 || e.importance > 0.55) continue;
    const last = Date.parse(e.lastUsedAt ?? e.createdAt ?? '');
    if (Number.isFinite(last) && nowMs - last > 60 * 24 * 3600_000) {
      proposals.push({ action: 'demote', entryId: e.id, importance: 0.25, note: '长期未用且价值偏低' });
    }
  }
  let patch = null;
  if (proposals.length > 0) {
    patch = await svc.home.createMemoryPatch(botId, {
      sourceType: 'dream',
      ref: null,
      proposals,
    });
  }
  return {
    ok: true,
    botId,
    dormantMarked: dormantIds,
    patchId: patch?.patchId ?? null,
    proposalCount: proposals.length,
    message: proposals.length > 0
      ? `整理完成：${proposals.length} 条建议已生成提案 ${patch.patchId}，请在面板确认。`
      : `整理完成：休眠 ${dormantIds.length} 条，无需合并或调整。`,
  };
}

export async function proposeSemanticDream(svc, { botId, proposals } = {}) {
  if (typeof botId !== 'string' || botId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId is required');
  }
  const bot = await svc.home.getBot(botId);
  if (!bot) throw new FleetServiceError('BOT_NOT_FOUND', `fleet bot not found: ${botId}`);
  if (proposals === undefined || proposals === null) {
    const dream = await dreamFleetBot(svc, { botId });
    const memory = await svc.home.readMemory(botId);
    const active = memory.entries
      .filter((e) => e.revokedAt === null && e.supersededBy === null && e.dormantAt === null)
      .map((e) => ({ entryId: e.id, kind: e.kind, mode: e.mode, content: e.content, importance: e.importance, lastUsedAt: e.lastUsedAt, useCount: e.useCount }));
    return {
      ok: true,
      botId,
      stage: 'review',
      dormantMarked: dream.dormantMarked,
      deterministicPatchId: dream.patchId,
      deterministicProposalCount: dream.proposalCount,
      entries: active,
      message: `确定性整理完成（${dream.message}）。以上是当前全部活跃记忆，请按语义审阅；需要合并/降级/休眠/标记冲突时，用 proposals 参数提交整理提案（用户确认后生效）。`,
    };
  }
  if (!Array.isArray(proposals) || proposals.length === 0) {
    throw new FleetServiceError('INVALID_INPUT', 'proposals must be a non-empty array when provided');
  }
  const SE_ACTIONS = ['add', 'conflict', 'demote', 'dormant'];
  for (const p of proposals) {
    if (!p || !SE_ACTIONS.includes(p.action)) {
      throw new FleetServiceError('INVALID_INPUT', `proposal action must be one of ${SE_ACTIONS.join('/')}: ${String(p?.action)}`);
    }
    if (p.action === 'add' && (typeof p.content !== 'string' || p.content.trim() === '')) {
      throw new FleetServiceError('INVALID_INPUT', 'proposal action=add requires content');
    }
    if (p.action === 'conflict' && (typeof p.entryIdA !== 'string' || typeof p.entryIdB !== 'string')) {
      throw new FleetServiceError('INVALID_INPUT', 'proposal action=conflict requires entryIdA and entryIdB');
    }
    if ((p.action === 'demote' || p.action === 'dormant') && typeof p.entryId !== 'string') {
      throw new FleetServiceError('INVALID_INPUT', `proposal action=${p.action} requires entryId`);
    }
    if (p.action === 'add') {
      const secret = detectSecret(String(p.content ?? ''));
      if (secret) throw new FleetServiceError('SECRET_DETECTED', `proposal content looks like ${secret}`);
    }
  }
  const patch = await svc.home.createMemoryPatch(botId, { sourceType: 'dream', ref: null, proposals });
  return {
    ok: true,
    botId,
    stage: 'proposed',
    patchId: patch.patchId,
    proposalCount: proposals.length,
    message: `语义整理提案 ${patch.patchId} 已生成（${proposals.length} 条），请在 Fleet 面板确认后生效。`,
  };
}

export async function revokeFleetMemory(svc, { botId, entryId } = {}) {
  if (typeof botId !== 'string' || botId === '' || typeof entryId !== 'string' || entryId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId and entryId are required');
  }
  const entry = await svc.home.revokeMemoryEntry(botId, entryId);
  await syncProjectSharedMemorySafe(svc, botId);
  return { ok: true, entry };
}

export async function unrevokeFleetMemory(svc, { botId, entryId } = {}) {
  if (typeof botId !== 'string' || botId === '' || typeof entryId !== 'string' || entryId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId and entryId are required');
  }
  const entry = await svc.home.unrevokeMemoryEntry(botId, entryId);
  await syncProjectSharedMemorySafe(svc, botId);
  return { ok: true, entry, message: '记忆已恢复（重新生效并参与注入）。' };
}

export async function updateFleetMemory(svc, { botId, entryId, content, kind, mode, scope } = {}) {
  if (typeof botId !== 'string' || botId === '' || typeof entryId !== 'string' || entryId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId and entryId are required');
  }
  const entry = await svc.home.updateMemoryEntry(botId, entryId, { content, kind, mode, scope });
  await syncProjectSharedMemorySafe(svc, botId);
  return { ok: true, entry, message: '记忆已更新。' };
}

export async function deleteFleetMemory(svc, { botId, entryId } = {}) {
  if (typeof botId !== 'string' || botId === '' || typeof entryId !== 'string' || entryId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId and entryId are required');
  }
  const result = await svc.home.deleteMemoryEntry(botId, entryId);
  await syncProjectSharedMemorySafe(svc, botId);
  return { ok: true, ...result };
}

export async function syncProjectSharedMemory(_svc, _botId) {
  return { ok: true, synced: false, reason: 'deprecated-workspace-memory-first' };
}

export async function ingestBotDoc(svc, {
  botId,
  sourcePath,
  targetName = null,
  allowSecrets = false,
  sourceAction = 'keep',
  userConfirmed = false,
} = {}) {
  if (typeof botId !== 'string' || botId === '' || typeof sourcePath !== 'string' || sourcePath.trim() === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId and sourcePath are required');
  }
  const bot = await svc.home.getBot(botId);
  if (!bot) throw new FleetServiceError('BOT_NOT_FOUND', `fleet bot not found: ${botId}`);
  if (bot.kind === 'expert') {
    await syncExpertToGlobalMemorySafe(svc, bot);
  }
  const dir = await resolveBotWorkspacePath(svc, bot);
  if (!dir) {
    throw new FleetServiceError('INVALID_INPUT', `bot ${botId} has no workspace directory`);
  }
  try {
    const res = await ingestDocToBotDirectory(dir, {
      sourcePath,
      targetName,
      allowSecrets: allowSecrets === true,
      sourceAction,
      userConfirmed: userConfirmed === true,
      now: svc.now(),
    });
    if (res?.ingested) {
      await svc.refreshRouterDirectoryCache?.();
      await svc.writeDispatchReceipt(`ingest-${botId}-${Date.now()}`, {
        kind: 'bot-doc-ingest',
        botId,
        targetName: res.targetName,
        sourceAction: res.sourceAction ?? sourceAction,
        sourceDeleted: res.sourceDeleted === true,
        at: svc.now().toISOString(),
      });
    }
    return { ...res, botId };
  } catch (err) {
    if (err?.code === 'SOURCE_NOT_FOUND' || err?.code === 'FILE_TOO_LARGE') {
      throw new FleetServiceError('INVALID_INPUT', err.message);
    }
    throw err;
  }
}

export async function dreamExpertBot(svc, {
  botId,
  summary,
  upserts,
  archiveDocs,
  timelineNote,
  episode,
  allowSecrets = false,
  dryRun = false,
} = {}) {
  if (typeof botId !== 'string' || botId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'botId is required');
  }
  const bot = await svc.home.getBot(botId);
  if (!bot) throw new FleetServiceError('BOT_NOT_FOUND', `fleet bot not found: ${botId}`);
  await syncExpertToGlobalMemorySafe(svc, bot);
  const expDir = await resolveBotWorkspacePath(svc, bot);
  const template = existsSync(path.join(expDir, '.memory')) ? 'project' : 'knowledge';
  try {
    const res = await dreamDirectoryMemory(expDir, {
      template,
      summary,
      upserts,
      archiveDocs,
      timelineNote,
      episode,
      allowSecrets: allowSecrets === true,
      commitMemory: false,
      dryRun,
      now: svc.now(),
    });
    return { ...res, botId };
  } catch (err) {
    if (err?.code === 'SECRET_DETECTED') {
      throw new FleetServiceError('SECRET_DETECTED', err.message);
    }
    throw err;
  }
}

export async function dreamWorkspace(svc, {
  workspaceId,
  summary,
  upserts,
  archiveDocs,
  timelineNote,
  episode,
  commitMemory = false,
  dryRun = false,
} = {}) {
  if (typeof workspaceId !== 'string' || workspaceId === '') {
    throw new FleetServiceError('INVALID_INPUT', 'workspaceId is required');
  }
  const discovered = await svc.listDiscoveredWorkspaces();
  const ws = discovered.find((w) => w.id === workspaceId);
  if (!ws) throw new FleetServiceError('WORKSPACE_NOT_FOUND', `workspace not found: ${workspaceId}`);
  if (!ws.path || !existsSync(ws.path)) {
    throw new FleetServiceError('WORKSPACE_NOT_FOUND', `workspace path missing: ${ws.path}`);
  }
  try {
    return await dreamDirectoryMemory(ws.path, {
      template: 'project',
      summary,
      upserts,
      archiveDocs,
      timelineNote,
      episode,
      allowSecrets: false,
      commitMemory,
      dryRun,
      now: svc.now(),
    });
  } catch (err) {
    if (err?.code === 'SECRET_DETECTED') {
      throw new FleetServiceError('SECRET_DETECTED', err.message);
    }
    throw err;
  }
}

// ---------- 领域 Bot 胶囊（阶段 D / D-017） ----------

function legacyBotDir(svc, botId) {
  if (typeof botId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(botId)) {
    throw new FleetServiceError('INVALID_INPUT', `invalid bot id: ${String(botId)}`);
  }
  return path.join(svc.controlRoot, '01-bots', botId);
}

export async function listBots(svc) {
  const dir = path.join(svc.controlRoot, '01-bots');
  const entries = await readdirOrEmptyLocal(dir);
  const bots = [];
  for (const botId of entries.filter((name) => /^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)).sort()) {
    const statePath = path.join(dir, botId, 'state.md');
    let updatedAt = null;
    try {
      updatedAt = (await stat(statePath)).mtime.toISOString();
    } catch { /* state.md 缺失时保持 null */ }
    bots.push({ botId, updatedAt, hasRunbook: existsSync(path.join(dir, botId, 'runbook.md')) });
  }
  return bots;
}

export async function createBot(svc, { botId } = {}) {
  const dir = legacyBotDir(svc, botId);
  if (existsSync(dir)) {
    throw new FleetServiceError('BOT_EXISTS', `bot capsule already exists: ${botId}`);
  }
  await mkdir(path.join(dir), { recursive: true });
  await atomicWriteAbs(path.join(dir, 'state.md'), botStateSeed(botId));
  await atomicWriteAbs(path.join(dir, 'runbook.md'), botRunbookSeed(botId));
  return { ok: true, botId, statePath: `01-bots/${botId}/state.md`, runbookPath: `01-bots/${botId}/runbook.md` };
}

export async function getBot(svc, { botId } = {}) {
  const dir = legacyBotDir(svc, botId);
  const state = await readFile(path.join(dir, 'state.md'), 'utf8').catch(() => {
    throw new FleetServiceError('BOT_NOT_FOUND', `bot capsule does not exist: ${botId}`);
  });
  const runbook = await readFile(path.join(dir, 'runbook.md'), 'utf8').catch(() => null);
  return { ok: true, botId, state, runbook };
}

export async function renderBotContext(svc, botIds) {
  const ids = Array.isArray(botIds) ? botIds : [];
  if (ids.length === 0) return '';
  const blocks = [];
  for (const botId of ids) {
    const dir = legacyBotDir(svc, botId);
    const state = await readFile(path.join(dir, 'state.md'), 'utf8').catch(() => null);
    if (state === null) continue;
    const runbook = await readFile(path.join(dir, 'runbook.md'), 'utf8').catch(() => '');
    blocks.push([
      `## 领域胶囊 @${botId}（只读上下文）`,
      '',
      '### state.md（领域活状态账本）',
      '',
      state.slice(0, MAX_BOT_FILE_CHARS),
      '',
      runbook ? `### runbook.md（领域操作规约）\n\n${runbook.slice(0, MAX_BOT_FILE_CHARS)}` : '',
      '',
      `### 写回规则（@${botId}）`,
      '',
      `如需更新该领域账本：把完整的新 state.md 内容写入任务目录的 bot-patch-${botId}.md 文件（业务仓库内，可直接写）。`,
      '不要试图直接修改控制目录的 01-bots/； Fleet 会在用户确认后原子写回，你的提案文件会被归档留痕。',
    ].filter(Boolean).join('\n'));
  }
  return blocks.join('\n\n---\n\n');
}

export async function listBotPatches(svc, { taskId } = {}) {
  const store = svc.requireStore();
  const entry = await store.getTask(taskId);
  if (!entry) throw new FleetServiceError('TASK_NOT_FOUND', `no such taskId: ${String(taskId)}`);
  if (!entry.payload.planPath) throw new FleetServiceError('INVALID_INPUT', 'task has no plan directory yet');
  const dir = path.dirname(await svc.taskDocPath(entry.payload, entry.payload.planPath));
  const names = await readdirOrEmptyLocal(dir);
  const patches = [];
  for (const name of names) {
    const match = /^bot-patch-([a-z0-9][a-z0-9._-]{0,63})\.md$/.exec(name);
    if (!match) continue;
    try {
      const info = await stat(path.join(dir, name));
      const text = await readFile(path.join(dir, name), 'utf8');
      patches.push({ botId: match[1], file: name, bytes: info.size, content: text.slice(0, MAX_PLAN_BYTES) });
    } catch { /* 读取失败跳过 */ }
  }
  return { ok: true, taskId, mounted: entry.payload.bots ?? [], patches };
}

export async function applyBotPatch(svc, { taskId, botId, userConfirmed } = {}) {
  if (userConfirmed !== true) {
    throw new FleetServiceError('CONFIRMATION_REQUIRED', 'bot patch apply requires explicit user confirmation');
  }
  const store = svc.requireStore();
  const entry = await store.getTask(taskId);
  if (!entry) throw new FleetServiceError('TASK_NOT_FOUND', `no such taskId: ${String(taskId)}`);
  if (!(entry.payload.bots ?? []).includes(botId)) {
    throw new FleetServiceError('BOT_NOT_MOUNTED', `bot ${botId} is not mounted on task ${taskId}`);
  }
  const dir = path.dirname(await svc.taskDocPath(entry.payload, entry.payload.planPath));
  const proposalPath = path.join(dir, `bot-patch-${botId}.md`);
  let content;
  try {
    content = await readFile(proposalPath, 'utf8');
  } catch {
    throw new FleetServiceError('BOT_PATCH_MISSING', `no proposal file for ${botId}: bot-patch-${botId}.md`);
  }
  if (content.trim().length === 0) {
    throw new FleetServiceError('INVALID_INPUT', `proposal for ${botId} is empty`);
  }
  const statePath = path.join(svc.controlRoot, '01-bots', botId, 'state.md');
  if (!existsSync(statePath)) {
    throw new FleetServiceError('BOT_NOT_FOUND', `bot capsule does not exist: ${botId}`);
  }
  await atomicWriteAbs(statePath, content);
  const receiptName = `bot-patch-applied-${taskId}-${botId}-${Date.now()}.md`;
  await atomicWriteAbs(path.join(svc.controlRoot, '.fleet', 'operations', receiptName), content);
  await rm(proposalPath, { force: true });
  return { ok: true, taskId, botId, bytes: Buffer.byteLength(content, 'utf8'), receipt: `.fleet/operations/${receiptName}` };
}

export async function rejectBotPatch(svc, { taskId, botId } = {}) {
  const store = svc.requireStore();
  const entry = await store.getTask(taskId);
  if (!entry) throw new FleetServiceError('TASK_NOT_FOUND', `no such taskId: ${String(taskId)}`);
  const dir = path.dirname(await svc.taskDocPath(entry.payload, entry.payload.planPath));
  await rm(path.join(dir, `bot-patch-${botId}.md`), { force: true });
  return { ok: true, taskId, botId, rejected: true };
}
