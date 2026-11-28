// SuperagentFleetService：v0.3.0 极简主入口（统一发射台、纯净跳转、工作区记忆与目录型 Bot）。
// 彻底退役旧 Task 状态机、plan.md 门禁、5 阶段 Handoff 与二手回报轮询，让 DSH 原生会话直面用户。

import { mkdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  FleetHome,
  AGENTS_DOC_VERSION,
  detectSecret,
  normalizeRoutingRules,
  normalizeModelRouting,
} from './home.js';
import { RedactionRules } from './redaction.js';
import { routerAgentsDoc } from './templates.js';
import {
  FleetServiceError,
  atomicWriteAbs,
  canonicalize,
  isPlainRecord,
  newRequestId,
} from './service-shared.js';
import * as memOps from './service-memory.js';
import * as pulseOps from './service-pulse.js';
import { formatBotMention, SessionBotGrantStore } from './bot-mentions.js';
import {
  scanWorkspaceMemory,
  ensureWorkspaceMemoryScaffold,
  extractWorkspaceRoutingProfile,
} from './workspace-memory.js';
import {
  TIERS,
  RouteCache,
  RouteLog,
  buildRouterSystemPrompt,
  callRouterModel,
  parseRouterOutput,
} from './llm-router.js';

const MAX_LAUNCH_TEXT_CHARS = 8000;
const JUMP_TTL_MS = 60_000;
const SUMMARY_CACHE_TTL_MS = 20_000;

export { FleetServiceError };

function isDefaultProjectBotDescription(desc) {
  const s = String(desc ?? '').trim();
  if (!s) return true;
  return /^项目 Bot：自动生成，负责/.test(s);
}

function quickWorkspaceMemoryStatus(wsPath) {
  if (!wsPath || !existsSync(wsPath)) return { memoryEnabled: false, memoryDocCount: 0 };
  const memDir = path.join(wsPath, '.memory');
  if (!existsSync(memDir)) return { memoryEnabled: false, memoryDocCount: 0 };
  const hasProto = existsSync(path.join(memDir, 'PROTOCOL.md'));
  let docCount = 0;
  for (const f of ['NOW.md', 'architecture.md', 'decisions.md', 'pitfalls.md', 'timeline.md']) {
    if (existsSync(path.join(memDir, f))) docCount += 1;
  }
  return { memoryEnabled: hasProto || docCount > 0, memoryDocCount: docCount };
}

function normSlug(value) {
  return String(value ?? '').toLowerCase().replace(/[\s_-]+/g, '');
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 检测是否「仅表达去某工作区，没有具体问题」（如「我想去 dsh 改一下」「去 deepresearch」）
function detectPureNavigationIntent(text, matchedNames) {
  let rest = String(text ?? '').trim();
  if (!rest) return true;
  rest = rest.replace(/^(我想去|我要去|想去|先去|直接去|去|帮我打开|打开|进入|切换到|切到|切去|跳到|跳去|回到|open|go\s+to|switch\s+to)\s*/i, '').trim();
  for (const rawName of matchedNames) {
    if (!rawName || rawName.trim().length < 2) continue;
    const parts = rawName.trim().split(/[\s_-]+/).filter(Boolean).map(escapeRegex);
    if (parts.length > 0) {
      const flexRe = new RegExp(parts.join('[\\s_-]*'), 'ig');
      rest = rest.replace(flexRe, ' ');
    }
  }
  rest = rest.replace(/[，,。.\s]*(改一下|修改一下|看看|看一下|聊聊|聊一聊|讨论一下|做点事|干活|处理一下|看看吧|吧|啊|呀|吗|呢|[？?！!])*$/gi, '').trim();
  return rest.length === 0;
}

function baseNameOfPath(p) {
  return String(p ?? '').replace(/[/\\]+$/, '').split(/[/\\]/).pop() || '';
}

/**
 * Pure deterministic name-matching router shared by backend launchSession() and frontend live preview.
 */
export function resolveSmartRoute({ text, workspaces = [], forceSelect = false } = {}) {
  const cleanText = String(text ?? '').trim();
  if (!cleanText) {
    return { kind: 'sandbox', isPureNav: true, matchReason: 'sandbox' };
  }
  const normInput = normSlug(cleanText);
  const directHits = workspaces.filter((w) => {
    const nt = normSlug(w.title);
    const nb = normSlug(baseNameOfPath(w.path));
    return (nt.length >= 2 && normInput.includes(nt)) || (nb.length >= 2 && normInput.includes(nb));
  });
  if (directHits.length === 1) {
    const hit = directHits[0];
    return {
      kind: 'workspace',
      workspace: hit,
      isPureNav: detectPureNavigationIntent(cleanText, [hit.title, baseNameOfPath(hit.path)]),
      matchReason: 'name',
    };
  }
  if (directHits.length > 1 && !forceSelect) {
    return {
      kind: 'candidates',
      candidates: [
        ...directHits.slice(0, 4).map((w) => ({
          workspaceId: w.id,
          workspaceName: w.title || baseNameOfPath(w.path),
          routingProfile: w.routingProfile ?? '',
          isSandbox: false,
        })),
        {
          workspaceId: 'sandbox',
          workspaceName: '临时沙箱 (fleet-sandbox)',
          routingProfile: '无特定项目归属的临时对话与脚本',
          isSandbox: true,
        },
      ],
    };
  }
  if (directHits.length > 1 && forceSelect) {
    const hit = directHits[0];
    return {
      kind: 'workspace',
      workspace: hit,
      isPureNav: detectPureNavigationIntent(cleanText, [hit.title, baseNameOfPath(hit.path)]),
      matchReason: 'name',
    };
  }
  return { kind: 'none', isPureNav: false, matchReason: null };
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

export class SuperagentFleetService {
  constructor({ controlRoot, sessions, now, workspaceRegistry, getSchedule, getLlm, pulseGitRunner } = {}) {
    if (controlRoot !== undefined && (typeof controlRoot !== 'string' || !path.isAbsolute(controlRoot))) {
      throw new FleetServiceError('INVALID_INPUT', 'controlRoot must be an absolute path when provided');
    }
    this.controlRoot = controlRoot ?? path.join(os.homedir(), 'superagent-fleet');
    this.home = new FleetHome({ root: this.controlRoot, now });
    this.workspaceRegistry = workspaceRegistry ?? null;
    this.getSchedule = typeof getSchedule === 'function' ? getSchedule : null;
    this.getLlm = typeof getLlm === 'function' ? getLlm : null;
    this.sessions = sessions ?? null;
    this.now = now ?? (() => new Date());
    this.#routerDirectoryCache = { text: '', updatedAt: 0 };
    this.#routerDirectoryEntries = [];
    this.#routerDirectoryKey = '';
    this.#routeCache = new RouteCache({ now: () => this.now().getTime() });
    this.#routeLog = new RouteLog({ controlRoot: this.controlRoot, now: this.now });
    this.#pulseState = {
      refreshing: false,
      git: typeof pulseGitRunner === 'function' ? pulseGitRunner : pulseOps.realPulseGit,
    };
    this.#pendingJumps = new Map();
    this.#summaryCache = new Map();
    this.#internalSessionIds = new Set();
    this.#botGrants = new SessionBotGrantStore({ controlRoot: this.controlRoot, now: this.now });
    this.redactionCache = null;
  }

  #routerDirectoryCache;
  #routerDirectoryEntries;
  #routerDirectoryKey;
  #routeCache;
  #routeLog;
  #pulseState;
  #pendingJumps;
  #summaryCache;
  #internalSessionIds;
  #botGrants;

  markInternalSession(sessionId) {
    if (typeof sessionId === 'string' && sessionId) {
      this.#internalSessionIds.add(sessionId);
    }
  }

  isInternalSession(sessionId) {
    return typeof sessionId === 'string' && this.#internalSessionIds.has(sessionId);
  }

  async readSessionSummaryCached(sessionId) {
    if (!this.sessions || typeof this.sessions.events !== 'function' || !sessionId) return null;
    const nowMs = this.now().getTime();
    const cached = this.#summaryCache.get(sessionId);
    if (cached && nowMs - cached.at < SUMMARY_CACHE_TTL_MS) {
      return cached.text;
    }
    let summary = null;
    try {
      const res = await this.sessions.events({ sessionId, maxMessages: 30 });
      const records = (res?.records ?? []).slice().sort((a, b) => (b?.event?.seq ?? 0) - (a?.event?.seq ?? 0));
      for (const r of records) {
        if (r?.event?.type === 'assistant/message') {
          const text = extractAssistantText(r.event.data);
          if (text) {
            const redacted = await this.redactText(text);
            summary = redacted.length > 160 ? `${redacted.slice(0, 159)}…` : redacted;
            break;
          }
        }
      }
    } catch { summary = null; }
    this.#summaryCache.set(sessionId, { at: nowMs, text: summary });
    if (this.#summaryCache.size > 100) {
      const oldest = this.#summaryCache.keys().next().value;
      if (oldest) this.#summaryCache.delete(oldest);
    }
    return summary;
  }

  async migrateLegacyHome() {
    if (this.controlRoot !== path.join(os.homedir(), 'superagent-fleet')) return false;
    return this.home.migrateLegacyHome();
  }

  async bootstrap() {
    const migrated = await this.migrateLegacyHome();
    await this.home.ensureSkeleton();

    let fleetWorkspace = null;
    if (this.workspaceRegistry && typeof this.workspaceRegistry.create === 'function') {
      fleetWorkspace = await this.workspaceRegistry.create(this.controlRoot, 'superagent-fleet');
    }

    const discovered = await this.listDiscoveredWorkspaces();
    const projectBots = [];
    for (const ws of discovered) {
      if (ws.source !== 'dsh') continue;
      if (fleetWorkspace && ws.id === fleetWorkspace.id) continue;
      let extractedDesc = '';
      if (ws.path && existsSync(ws.path)) {
        const prof = await extractWorkspaceRoutingProfile(ws.path).catch(() => ({ summary: null }));
        if (prof?.summary) extractedDesc = prof.summary;
      }
      const bot = await this.home.createBot({
        name: ws.title || 'project',
        kind: 'project',
        workspaceId: ws.id,
        workspacePath: ws.path,
        description: extractedDesc,
        instructions: `# ${ws.title || ws.id}\n\n负责 ${ws.title || ws.id} 项目的开发与记忆维护。\n`,
      });
      if (isDefaultProjectBotDescription(bot.description) && bot.description !== extractedDesc) {
        try {
          await this.home.updateBot(bot.id, { description: extractedDesc });
        } catch { /* 刷新失败不阻断 bootstrap */ }
      }
      projectBots.push(bot);
      if (ws.adopted) {
        await this.home.adoptWorkspace(ws.id, bot.id);
      }
    }

    let agentsDoc = null;
    try {
      agentsDoc = await this.home.ensureAgentsDoc(routerAgentsDoc({ controlDir: this.controlRoot }));
    } catch (error) {
      agentsDoc = { ok: false, error: { code: error?.code ?? 'AGENTS_DOC_ERROR', message: String(error?.message ?? error) } };
    }
    await this.refreshRouterDirectoryCache();
    return { ok: true, migrated, fleetWorkspace, projectBots, discovered, agentsDoc };
  }

  async ensureRouterReady() {
    return this.bootstrap();
  }

  async listDiscoveredWorkspaces() {
    const settings = await this.home.readSettings();
    const bots = await this.home.listBots().catch(() => []);
    const projectBotByWsId = new Map();
    const botById = new Map();
    for (const b of bots) {
      botById.set(b.id, b);
      if (b.kind === 'project' && b.workspaceId && !projectBotByWsId.has(b.workspaceId)) {
        projectBotByWsId.set(b.workspaceId, b);
      }
    }
    const items = [];
    if (this.workspaceRegistry && typeof this.workspaceRegistry.list === 'function') {
      for (const ws of this.workspaceRegistry.list()) {
        const adopted = settings.adoptedWorkspaces[ws.id] ?? null;
        const projBot = (adopted?.projectBotId ? botById.get(adopted.projectBotId) : null)
          ?? projectBotByWsId.get(ws.id)
          ?? null;
        const memStatus = quickWorkspaceMemoryStatus(ws.path);
        const routingProfile = isDefaultProjectBotDescription(projBot?.description) ? '' : String(projBot.description).trim();
        items.push({
          id: ws.id,
          path: ws.path,
          title: ws.title,
          sessionCount: Array.isArray(ws.sessionIds) ? ws.sessionIds.length : 0,
          source: 'dsh',
          adopted: adopted !== null,
          adoptedAt: adopted?.adoptedAt ?? null,
          projectBotId: adopted?.projectBotId ?? projBot?.id ?? null,
          memoryEnabled: memStatus.memoryEnabled,
          memoryDocCount: memStatus.memoryDocCount,
          routingProfile,
        });
      }
    }
    return items;
  }

  async status() {
    const initialized = existsSync(path.join(this.controlRoot, 'settings.json'));
    const settings = initialized ? await this.home.readSettings() : {
      initializedConfirmed: false,
      defaultHomeScreen: true,
    };
    const bots = initialized ? await this.home.listBots().catch(() => []) : [];
    return {
      ok: true,
      initialized,
      initializedConfirmed: settings.initializedConfirmed === true,
      defaultHomeScreen: settings.defaultHomeScreen !== false,
      controlRoot: this.controlRoot,
      globalMemoryRoot: this.home.effectiveGlobalMemoryRoot(settings),
      sandboxWorkspacePath: this.home.effectiveSandboxPath(settings),
      botCount: bots.length,
    };
  }

  async initialize({ root } = {}) {
    if (root !== undefined) {
      if (typeof root !== 'string' || !path.isAbsolute(root) || root !== path.resolve(root) || root.includes('..')) {
        throw new FleetServiceError('INVALID_INPUT', `init root must be a canonical absolute path: ${String(root)}`);
      }
      this.controlRoot = root;
      this.home = new FleetHome({ root: this.controlRoot, now: this.now });
      this.#botGrants = new SessionBotGrantStore({ controlRoot: this.controlRoot, now: this.now });
    }
    await this.home.ensureSkeleton();
    return { ok: true, controlDir: this.controlRoot };
  }

  async bootstrapPreview() {
    const settings = await this.home.readSettings();
    const globalMemoryRoot = this.home.effectiveGlobalMemoryRoot(settings);
    const sandboxWorkspacePath = this.home.effectiveSandboxPath(settings);
    return {
      ok: true,
      initializedConfirmed: settings.initializedConfirmed === true,
      initializedAt: settings.initializedAt ?? null,
      current: {
        controlRoot: this.controlRoot,
        globalMemoryRoot,
        sandboxWorkspacePath,
      },
      willCreate: [
        { path: this.controlRoot, role: 'Fleet 主工作区（控制目录、AGENTS.md、设置与 Bot 注册卡）' },
        { path: globalMemoryRoot, role: '全局通用记忆 / 本地知识库（跨项目专家记忆与个人规则）' },
        { path: sandboxWorkspacePath, role: '统一可复用沙箱工作区（无明确工作区归属的临时对话与杂活）' },
      ],
    };
  }

  async confirmBootstrap({ globalMemoryRoot, sandboxWorkspacePath, userConfirmed = false } = {}) {
    if (userConfirmed !== true) {
      throw new FleetServiceError('CONFIRMATION_REQUIRED',
        '首次初始化需要用户明确确认 Fleet 主工作区路径与全局通用记忆/本地知识库路径（userConfirmed: true）');
    }
    await this.home.ensureSkeleton();
    const current = await this.home.readSettings();
    const next = {
      ...current,
      initializedConfirmed: true,
      initializedAt: this.now().toISOString(),
    };
    if (typeof globalMemoryRoot === 'string' && globalMemoryRoot.trim()) {
      next.globalMemoryRoot = globalMemoryRoot.trim();
    }
    if (typeof sandboxWorkspacePath === 'string' && sandboxWorkspacePath.trim()) {
      next.sandboxWorkspacePath = sandboxWorkspacePath.trim();
    }
    await this.home.writeSettings(next);

    const effGlobal = this.home.effectiveGlobalMemoryRoot(next);
    const effSandbox = this.home.effectiveSandboxPath(next);
    await ensureWorkspaceMemoryScaffold(effGlobal, {
      title: 'Global Memory & Knowledge Base',
      createAgentsIfMissing: true,
      mergeAgentsMemoryMap: true,
      createMemoryFiles: true,
      now: this.now(),
    });
    await mkdir(effSandbox, { recursive: true });
    let sandboxWorkspace = null;
    if (this.workspaceRegistry && typeof this.workspaceRegistry.create === 'function') {
      try {
        sandboxWorkspace = await this.workspaceRegistry.create(effSandbox, 'fleet-sandbox');
      } catch { /* 沙箱注册失败不阻断 */ }
    }
    const baseResult = await this.bootstrap();
    return {
      ...baseResult,
      initializedConfirmed: true,
      globalMemoryRoot: effGlobal,
      sandboxWorkspacePath: effSandbox,
      sandboxWorkspace,
    };
  }

  async previewInitWorkspaceMemory({ workspaceId } = {}) {
    if (typeof workspaceId !== 'string' || workspaceId === '') {
      throw new FleetServiceError('INVALID_INPUT', 'workspaceId is required');
    }
    const discovered = await this.listDiscoveredWorkspaces();
    const ws = discovered.find((w) => w.id === workspaceId);
    if (!ws) throw new FleetServiceError('WORKSPACE_NOT_FOUND', 'workspace not discovered: ' + workspaceId);
    const scan = await scanWorkspaceMemory(ws.path);
    const plannedActions = [
      {
        file: '.memory/PROTOCOL.md',
        action: scan.hasProtocolDoc ? 'keep' : 'create',
        reason: scan.hasProtocolDoc ? '已有记忆读写协议，保持不变' : '写入轻量 .memory/ 读写协议与开启标记（不预建空壳文件）',
      },
    ];
    if (!scan.hasAgentsMd) {
      plannedActions.push({ file: 'AGENTS.md', action: 'create', reason: '目标工作区缺少 AGENTS.md，将写入极简入口与 2 行记忆指针' });
    } else if (!scan.hasMemoryMapInAgents) {
      plannedActions.push({ file: 'AGENTS.md', action: 'merge', reason: '目标工作区已有 AGENTS.md，将备份至控制目录 backups/ 后在文末追加 2 行极薄指针（可选跳过）' });
    } else {
      plannedActions.push({ file: 'AGENTS.md', action: 'keep', reason: '已有 AGENTS.md 且已包含 .memory/ 指针，保持不变' });
    }
    const existingDocs = scan.memoryFiles
      .filter((mf) => mf.exists)
      .map((mf) => ({ file: `.memory/${mf.name}`, lines: mf.lines }));
    return {
      ok: true,
      workspace: { id: ws.id, title: ws.title, path: ws.path, adopted: ws.adopted },
      scan,
      plannedActions,
      existingDocs,
      noEmptySkeletons: true,
      backupDir: path.join(this.controlRoot, 'backups'),
      requiresUserConfirm: scan.hasAgentsMd && !scan.hasMemoryMapInAgents,
    };
  }

  async previewAdoptWorkspace({ workspaceId } = {}) {
    return this.previewInitWorkspaceMemory({ workspaceId });
  }

  async adoptWorkspace({ workspaceId, userConfirmed = false, ensureLocalDir = false, initWorkspaceMemory = false } = {}) {
    if (typeof workspaceId !== 'string' || workspaceId === '') {
      throw new FleetServiceError('INVALID_INPUT', 'workspaceId is required');
    }
    const discovered = await this.listDiscoveredWorkspaces();
    const ws = discovered.find((w) => w.id === workspaceId);
    if (!ws) throw new FleetServiceError('WORKSPACE_NOT_FOUND', 'workspace not discovered: ' + workspaceId);

    let extractedProfile = { summary: null, source: null, skippedSecret: false };
    if (ws.path && existsSync(ws.path)) {
      extractedProfile = await extractWorkspaceRoutingProfile(ws.path).catch(() => ({ summary: null, source: null, skippedSecret: false }));
    }

    let projectBotId = ws.projectBotId;
    let bot = projectBotId ? await this.home.getBot(projectBotId) : null;
    if (!bot && ws.source === 'dsh') {
      bot = await this.home.createBot({
        name: ws.title || 'project',
        kind: 'project',
        workspaceId: ws.id,
        workspacePath: ws.path,
        description: extractedProfile.summary ?? '',
        instructions: `# ${ws.title || ws.id}\n\n负责 ${ws.title || ws.id} 项目的开发与记忆维护。\n`,
      });
      projectBotId = bot.id;
    } else if (bot && isDefaultProjectBotDescription(bot.description) && extractedProfile.summary) {
      try {
        bot = await this.home.updateBot(bot.id, { description: extractedProfile.summary });
      } catch { /* 刷新名片失败不阻断接管 */ }
    }

    const settings = await this.home.adoptWorkspace(workspaceId, projectBotId);
    const routingProfile = isDefaultProjectBotDescription(bot?.description) ? '' : String(bot?.description ?? '').trim();

    let memoryScaffold = null;
    let pendingAgentsMergeConfirm = false;
    if (initWorkspaceMemory === true && ws.path && existsSync(ws.path)) {
      const scan = await scanWorkspaceMemory(ws.path);
      if (scan.hasAgentsMd && !scan.hasMemoryMapInAgents && userConfirmed !== true) {
        pendingAgentsMergeConfirm = true;
      }
      memoryScaffold = await ensureWorkspaceMemoryScaffold(ws.path, {
        title: ws.title || ws.id,
        createAgentsIfMissing: true,
        mergeAgentsMemoryMap: userConfirmed === true,
        agentsMode: 'pointer',
        backupDir: path.join(this.controlRoot, 'backups'),
        createMemoryFiles: false,
        ensureLocalDir,
        now: this.now(),
      });
    }
    await this.refreshRouterDirectoryCache();
    return {
      ok: true,
      workspaceId,
      projectBotId,
      adoptedWorkspaces: settings.adoptedWorkspaces,
      routingProfile,
      profileSource: extractedProfile.summary ? extractedProfile.source : null,
      memoryScaffold,
      pendingAgentsMergeConfirm,
    };
  }

  async initWorkspaceMemory({
    workspaceId,
    agentsMode = 'pointer',
    scanProject = false,
    ensureLocalDir = false,
    userConfirmed = false,
  } = {}) {
    if (typeof workspaceId !== 'string' || workspaceId === '') {
      throw new FleetServiceError('INVALID_INPUT', 'workspaceId is required');
    }
    if (agentsMode !== 'pointer' && agentsMode !== 'none') {
      throw new FleetServiceError('INVALID_INPUT', `agentsMode must be 'pointer' or 'none', got ${String(agentsMode)}`);
    }
    const discovered = await this.listDiscoveredWorkspaces();
    const ws = discovered.find((w) => w.id === workspaceId);
    if (!ws) throw new FleetServiceError('WORKSPACE_NOT_FOUND', 'workspace not discovered: ' + workspaceId);
    if (!ws.path || !existsSync(ws.path)) {
      throw new FleetServiceError('WORKSPACE_PATH_MISSING', `workspace path missing: ${ws.path}`);
    }

    const scan = await scanWorkspaceMemory(ws.path);
    const needsMergeConfirm = agentsMode === 'pointer' && scan.hasAgentsMd && !scan.hasMemoryMapInAgents;
    const pendingAgentsMergeConfirm = needsMergeConfirm && userConfirmed !== true;

    const memoryScaffold = await ensureWorkspaceMemoryScaffold(ws.path, {
      title: ws.title || ws.id,
      createAgentsIfMissing: agentsMode === 'pointer',
      mergeAgentsMemoryMap: agentsMode === 'pointer' && userConfirmed === true,
      agentsMode,
      backupDir: path.join(this.controlRoot, 'backups'),
      createMemoryFiles: false,
      ensureLocalDir,
      now: this.now(),
    });

    let scanDispatch = null;
    if (scanProject === true) {
      const scanPrompt = '请通读本仓库目录结构、README 与近期提交，按 .memory/PROTOCOL.md 规范只创建有真实内容的文件（建议优先写入 .memory/NOW.md 与 .memory/architecture.md，不要生成写满「待补充」的空文件）。';
      if (this.sessions) {
        try {
          const launched = await this.launchSession({ workspaceId: ws.id, text: scanPrompt, forceSelect: true });
          scanDispatch = { ok: true, dispatched: true, sessionId: launched.sessionId };
        } catch (err) {
          scanDispatch = {
            ok: false,
            dispatched: false,
            reason: err?.code ?? 'LAUNCH_FAILED',
            message: err?.message ?? String(err),
            suggestedPrompt: scanPrompt,
          };
        }
      } else {
        scanDispatch = {
          ok: false,
          dispatched: false,
          reason: 'NO_SESSIONS',
          message: '当前环境无可用会话适配器，可在项目会话中手动执行扫描。',
          suggestedPrompt: scanPrompt,
        };
      }
    }

    await this.refreshRouterDirectoryCache();
    return {
      ok: true,
      workspaceId: ws.id,
      agentsMode,
      memoryScaffold,
      pendingAgentsMergeConfirm,
      scanDispatch,
    };
  }

  async refreshWorkspaceProfile({ workspaceId, description = null } = {}) {
    if (typeof workspaceId !== 'string' || workspaceId === '') {
      throw new FleetServiceError('INVALID_INPUT', 'workspaceId is required');
    }
    const discovered = await this.listDiscoveredWorkspaces();
    const ws = discovered.find((w) => w.id === workspaceId);
    if (!ws) throw new FleetServiceError('WORKSPACE_NOT_FOUND', 'workspace not discovered: ' + workspaceId);

    let bot = ws.projectBotId ? await this.home.getBot(ws.projectBotId) : null;
    if (!bot && ws.source === 'dsh') {
      bot = await this.home.createBot({
        name: ws.title || 'project',
        kind: 'project',
        workspaceId: ws.id,
        workspacePath: ws.path,
        description: '',
        instructions: `# ${ws.title || ws.id}\n\n负责 ${ws.title || ws.id} 项目的开发与记忆维护。\n`,
      });
    }
    if (!bot) {
      throw new FleetServiceError('NO_PROJECT_BOT', `workspace ${ws.id} has no project bot`);
    }

    if (typeof description === 'string' && description.trim().length > 0) {
      const secret = detectSecret(description);
      if (secret) {
        throw new FleetServiceError('SECRET_DETECTED', `refusing to store suspected secret in routing profile (${secret})`);
      }
      const clean = description.trim().replace(/\s+/g, ' ').slice(0, 120);
      await this.home.updateBot(bot.id, { description: clean });
      if (ws.adopted) await this.home.adoptWorkspace(ws.id, bot.id);
      await this.refreshRouterDirectoryCache();
      return { ok: true, updated: true, workspaceId: ws.id, botId: bot.id, description: clean, source: 'manual' };
    }

    if (!ws.path || !existsSync(ws.path)) {
      throw new FleetServiceError('WORKSPACE_PATH_MISSING', `workspace path missing: ${ws.path}`);
    }
    const extracted = await extractWorkspaceRoutingProfile(ws.path, { maxChars: 80 });
    if (extracted.skippedSecret) {
      throw new FleetServiceError('SECRET_DETECTED', 'README/package.json 摘要包含疑似密钥，已拒绝写入路由名片');
    }
    if (!extracted.summary) {
      const existing = isDefaultProjectBotDescription(bot.description) ? '' : String(bot.description ?? '').trim();
      return {
        ok: true,
        updated: false,
        reason: 'NO_PROFILE_FOUND',
        workspaceId: ws.id,
        botId: bot.id,
        description: existing,
        source: null,
      };
    }
    await this.home.updateBot(bot.id, { description: extracted.summary });
    if (ws.adopted) await this.home.adoptWorkspace(ws.id, bot.id);
    await this.refreshRouterDirectoryCache();
    return {
      ok: true,
      updated: true,
      workspaceId: ws.id,
      botId: bot.id,
      description: extracted.summary,
      source: extracted.source,
    };
  }

  async unadoptWorkspace({ workspaceId } = {}) {
    if (typeof workspaceId !== 'string' || workspaceId === '') {
      throw new FleetServiceError('INVALID_INPUT', 'workspaceId is required');
    }
    const settings = await this.home.unadoptWorkspace(workspaceId);
    await this.refreshRouterDirectoryCache();
    return { ok: true, workspaceId, adoptedWorkspaces: settings.adoptedWorkspaces };
  }

  async getSettings() {
    return { ok: true, settings: await this.home.readSettings(), controlRoot: this.controlRoot };
  }

  async updateSettings({ defaultHomeScreen, adoptedWorkspaces, ignoredWorkspacePaths, sensitivePaths, routingRules, modelRouting } = {}) {
    const current = await this.home.readSettings();
    const next = { ...current };
    if (defaultHomeScreen !== undefined) {
      next.defaultHomeScreen = defaultHomeScreen !== false;
    }
    if (adoptedWorkspaces !== undefined) {
      if (typeof adoptedWorkspaces !== 'object' || adoptedWorkspaces === null || Array.isArray(adoptedWorkspaces)) {
        throw new FleetServiceError('INVALID_INPUT', 'adoptedWorkspaces must be an object');
      }
      next.adoptedWorkspaces = adoptedWorkspaces;
    }
    if (ignoredWorkspacePaths !== undefined) {
      if (!Array.isArray(ignoredWorkspacePaths)) {
        throw new FleetServiceError('INVALID_INPUT', 'ignoredWorkspacePaths must be an array');
      }
      next.ignoredWorkspacePaths = ignoredWorkspacePaths.map(String);
    }
    if (sensitivePaths !== undefined) {
      if (!Array.isArray(sensitivePaths)) {
        throw new FleetServiceError('INVALID_INPUT', 'sensitivePaths must be an array');
      }
      next.sensitivePaths = sensitivePaths.map(String);
    }
    let routingChanged = false;
    if (routingRules !== undefined) {
      if (!Array.isArray(routingRules)) {
        throw new FleetServiceError('INVALID_INPUT', 'routingRules must be an array');
      }
      next.routingRules = normalizeRoutingRules(routingRules);
      routingChanged = true;
    }
    if (modelRouting !== undefined) {
      if (typeof modelRouting !== 'object' || modelRouting === null || Array.isArray(modelRouting)) {
        throw new FleetServiceError('INVALID_INPUT', 'modelRouting must be an object');
      }
      next.modelRouting = normalizeModelRouting(modelRouting);
      routingChanged = true;
    }
    const saved = await this.home.writeSettings(next);
    if (routingChanged) {
      this.#routeCache.clear();
    }
    return { ok: true, settings: saved };
  }

  // ---------- 核心能力：纯净跳转引擎（Omni-Launcher + fleet_jump 共用） ----------

  async #listUserWorkspaces(settings) {
    const controlCanon = this.#canonicalControlRoot();
    const sandboxCanon = path.resolve(this.home.effectiveSandboxPath(settings));
    const expertsBase = path.resolve(this.home.effectiveGlobalMemoryRoot(settings), 'experts');
    const ignoredSet = new Set((settings.ignoredWorkspacePaths ?? []).map((p) => path.resolve(String(p))));
    const bots = await this.home.listBots().catch(() => []);
    const expertPaths = new Set();
    for (const b of bots.filter((x) => x.kind === 'expert')) {
      const bDir = await memOps.resolveBotWorkspacePath(this, b).catch(() => null);
      if (bDir) expertPaths.add(path.resolve(bDir));
    }
    const discovered = await this.listDiscoveredWorkspaces();
    return discovered.filter((w) => {
      if (w.source !== 'dsh' || !w.path) return false;
      const p = path.resolve(w.path);
      if (p === controlCanon || p === sandboxCanon) return false;
      if (p === expertsBase || p.startsWith(expertsBase + path.sep)) return false;
      if (expertPaths.has(p)) return false;
      if (ignoredSet.has(p)) return false;
      return true;
    });
  }

  async #ensureSandboxWorkspace(settings) {
    const sandboxPath = this.home.effectiveSandboxPath(settings);
    await mkdir(sandboxPath, { recursive: true });
    if (this.workspaceRegistry && typeof this.workspaceRegistry.create === 'function') {
      const ws = await this.workspaceRegistry.create(sandboxPath, 'fleet-sandbox');
      return {
        id: ws.id,
        path: ws.path ?? sandboxPath,
        title: ws.title || 'fleet-sandbox',
        isSandbox: true,
      };
    }
    throw new FleetServiceError('SANDBOX_UNAVAILABLE', '当前环境不支持注册统一沙箱工作区');
  }

  #toRouterDirectoryEntries(userWorkspaces) {
    return (userWorkspaces ?? []).map((w) => ({
      id: w.id,
      title: w.title || path.basename(w.path || ''),
      dirName: baseNameOfPath(w.path),
      routingProfile: String(w.routingProfile ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
    }));
  }

  #buildCandidateList(workspaces, ids) {
    const byId = new Map((workspaces ?? []).map((w) => [w.id, w]));
    const list = [];
    const seen = new Set();
    for (const id of ids) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (id === 'sandbox') {
        list.push({
          workspaceId: 'sandbox',
          workspaceName: '临时沙箱 (fleet-sandbox)',
          routingProfile: '无特定项目归属的临时对话与脚本',
          isSandbox: true,
        });
      } else {
        const w = byId.get(id);
        if (!w) continue;
        list.push({
          workspaceId: w.id,
          workspaceName: w.title || baseNameOfPath(w.path),
          routingProfile: w.routingProfile ?? '',
          isSandbox: false,
        });
      }
    }
    if (!seen.has('sandbox')) {
      list.push({
        workspaceId: 'sandbox',
        workspaceName: '临时沙箱 (fleet-sandbox)',
        routingProfile: '无特定项目归属的临时对话与脚本',
        isSandbox: true,
      });
    }
    return list;
  }

  async routeIntent({ text = '', timeoutMs = 5000, signal, skipCache = false } = {}) {
    const cleanText = String(text ?? '').trim();
    if (!cleanText) {
      return {
        kind: 'sandbox',
        workspaceId: 'sandbox',
        workspaceName: 'fleet-sandbox',
        isPureNav: true,
        tier: null,
        confidence: 1,
        reason: '',
        source: 'name',
        matchReason: 'sandbox',
      };
    }

    const settings = await this.home.readSettings();
    const userWorkspaces = await this.#listUserWorkspaces(settings);
    const entries = this.#toRouterDirectoryEntries(userWorkspaces);
    const entriesKey = JSON.stringify(entries);
    if (entriesKey !== this.#routerDirectoryKey) {
      this.#routerDirectoryEntries = entries;
      this.#routerDirectoryKey = entriesKey;
      this.#routeCache.clear();
    }

    const direct = resolveSmartRoute({
      text: cleanText,
      workspaces: userWorkspaces,
      forceSelect: false,
    });

    // 1. 瞬时直达：仅命中唯一名称且纯导航时 0ms 直接返回，不调模型
    if (direct.kind === 'workspace' && direct.isPureNav === true) {
      const hit = direct.workspace;
      return {
        kind: 'workspace',
        workspace: hit,
        workspaceId: hit.id,
        workspaceName: hit.title || baseNameOfPath(hit.path),
        isPureNav: true,
        tier: null,
        confidence: 1,
        reason: '命中工作区名称',
        source: 'name',
        matchReason: 'name',
      };
    }

    // 2. 快速模型路由（带缓存 + single-flight）
    const routerEnabled = settings.modelRouting?.routerEnabled !== false;
    const tieringActive = Boolean(
      settings.modelRouting?.tieringEnabled
      && TIERS.some((k) => settings.modelRouting?.tiers?.[k]?.provider && settings.modelRouting?.tiers?.[k]?.model),
    );
    const llm = this.getLlm ? this.getLlm() : null;
    let routerErrMsg = null;

    if (routerEnabled && llm && typeof llm.prepareCall === 'function') {
      const routerSlot = settings.modelRouting?.routerModel;
      let routeModel = routerSlot?.provider && routerSlot?.model ? routerSlot : null;
      if (!routeModel && this.sessions && typeof this.sessions.modelCatalog === 'function') {
        const cat = await this.sessions.modelCatalog().catch(() => null);
        if (cat?.default?.provider && cat?.default?.model) {
          routeModel = cat.default;
        }
      }

      if (routeModel) {
        try {
          const validIds = new Set(userWorkspaces.map((w) => w.id));
          const byId = new Map(userWorkspaces.map((w) => [w.id, w]));
          const cacheKey = `${routeModel.provider}/${routeModel.model}:${cleanText}`;
          const llmRes = await this.#routeCache.getOrRun(
            cacheKey,
            async () => {
              const examples = await this.#routeLog.recentCorrections(10).catch(() => []);
              const system = buildRouterSystemPrompt({
                directory: this.#routerDirectoryEntries,
                rules: settings.routingRules ?? [],
                examples,
              });
              const res = await callRouterModel(llm, {
                provider: routeModel.provider,
                model: routeModel.model,
                system,
                input: cleanText,
                maxTokens: 1024,
                timeoutMs,
                signal,
              });
              const parsed = parseRouterOutput(res.text, validIds);
              if (!parsed) {
                throw new Error('ROUTER_PARSE_FAILED: model output is not valid router JSON');
              }
              return { ...parsed, latencyMs: res.latencyMs };
            },
            { skipCache },
          );

          if (llmRes.confidence < 0.5) {
            const candidateIds = [llmRes.workspaceId, ...(llmRes.alternatives ?? [])].slice(0, 3);
            return {
              kind: 'candidates',
              candidates: this.#buildCandidateList(userWorkspaces, candidateIds),
              tier: tieringActive ? llmRes.tier : null,
              confidence: llmRes.confidence,
              reason: llmRes.reason,
              source: 'llm',
              latencyMs: llmRes.latencyMs,
              cached: Boolean(llmRes.cached),
            };
          }

          if (llmRes.workspaceId === 'sandbox') {
            return {
              kind: 'sandbox',
              workspaceId: 'sandbox',
              workspaceName: 'fleet-sandbox',
              isPureNav: false,
              tier: tieringActive ? llmRes.tier : null,
              confidence: llmRes.confidence,
              reason: llmRes.reason,
              source: 'llm',
              matchReason: 'sandbox',
              latencyMs: llmRes.latencyMs,
              cached: Boolean(llmRes.cached),
            };
          }

          const hit = byId.get(llmRes.workspaceId);
          if (hit) {
            return {
              kind: 'workspace',
              workspace: hit,
              workspaceId: hit.id,
              workspaceName: hit.title || baseNameOfPath(hit.path),
              isPureNav: llmRes.isPureNav,
              tier: tieringActive ? llmRes.tier : null,
              confidence: llmRes.confidence,
              reason: llmRes.reason,
              source: 'llm',
              matchReason: 'llm',
              latencyMs: llmRes.latencyMs,
              cached: Boolean(llmRes.cached),
            };
          }
        } catch (err) {
          if (signal?.aborted) throw err;
          routerErrMsg = String(err?.message ?? err);
        }
      } else {
        routerErrMsg = 'no_router_model_configured';
      }
    } else {
      routerErrMsg = !routerEnabled ? 'router_disabled' : 'llm_unavailable';
    }

    // 3. 模型不可用或失败时：退回名称直配；无名称命中则返回 unavailable（不再猜）
    if (direct.kind === 'workspace') {
      const hit = direct.workspace;
      return {
        kind: 'workspace',
        workspace: hit,
        workspaceId: hit.id,
        workspaceName: hit.title || baseNameOfPath(hit.path),
        isPureNav: direct.isPureNav,
        tier: null,
        confidence: 0.8,
        reason: '名称匹配（降级）',
        source: 'fallback',
        matchReason: 'fallback',
        routerError: routerErrMsg,
      };
    }
    if (direct.kind === 'candidates') {
      return {
        kind: 'candidates',
        candidates: direct.candidates,
        source: 'fallback',
        routerError: routerErrMsg,
      };
    }
    return {
      kind: 'unavailable',
      error: routerErrMsg ?? 'router_unavailable',
    };
  }

  async getModelRoutingStatus() {
    const llm = this.getLlm ? this.getLlm() : null;
    const llmAvailable = Boolean(llm && typeof llm.prepareCall === 'function');
    const selectModelAvailable = Boolean(this.sessions && typeof this.sessions.selectModel === 'function');
    const catalog = (this.sessions && typeof this.sessions.modelCatalog === 'function')
      ? await this.sessions.modelCatalog().catch(() => null)
      : null;
    const settings = await this.home.readSettings();
    return {
      ok: true,
      llmAvailable,
      selectModelAvailable,
      catalog,
      modelRouting: settings.modelRouting,
      routingRules: settings.routingRules,
    };
  }

  async testModelRouting() {
    const res = await this.routeIntent({
      text: '帮我查一下当前项目里的未提交改动并修一个小样式',
      timeoutMs: 10000,
      skipCache: true,
    });
    return {
      ok: res.kind !== 'unavailable',
      result: res,
    };
  }

  async launchSession({
    text = '',
    workspaceId = null,
    useSandbox = false,
    botIds = [],
    expertBotIds = [],
    draftOnly = false,
    forceSelect = false,
    originSessionId = null,
    tier = null,
    routeSuggestion = null,
    preRouted = null,
  } = {}) {
    if (text !== undefined && text !== null && typeof text !== 'string') {
      throw new FleetServiceError('INVALID_INPUT', 'text must be a string');
    }
    const cleanText = String(text ?? '').trim();
    if (cleanText.length > MAX_LAUNCH_TEXT_CHARS) {
      throw new FleetServiceError('INVALID_INPUT', `text exceeds ${MAX_LAUNCH_TEXT_CHARS} chars`);
    }
    if (botIds !== undefined && !Array.isArray(botIds)) {
      throw new FleetServiceError('INVALID_INPUT', 'botIds must be an array');
    }
    if (expertBotIds !== undefined && !Array.isArray(expertBotIds)) {
      throw new FleetServiceError('INVALID_INPUT', 'expertBotIds must be an array');
    }
    let explicitTier = null;
    if (tier !== undefined && tier !== null && tier !== '') {
      if (!TIERS.includes(tier)) {
        throw new FleetServiceError('INVALID_INPUT', `tier must be one of ${TIERS.join('|')}`);
      }
      explicitTier = tier;
    }

    // 1. 显式挂载 Bot 解析（统一抽象：自动路由绝不串台，用户主动选择/传入即显式跨区授权；仅发规范标记，不灌 4KB 明文）
    const resolvedBots = [];
    const seenBotIds = new Set();
    for (const rawBotId of [...(botIds ?? []), ...(expertBotIds ?? [])]) {
      const botId = String(rawBotId ?? '').trim();
      if (!botId || seenBotIds.has(botId)) continue;
      seenBotIds.add(botId);
      const bot = await this.home.getBot(botId);
      if (!bot) throw new FleetServiceError('BOT_NOT_FOUND', `fleet bot not found: ${botId}`);
      resolvedBots.push(bot);
    }

    const settings = await this.home.readSettings();
    const userWorkspaces = await this.#listUserWorkspaces(settings);

    // 2. 目标工作区解析
    let target = null;
    let isPureNav = false;
    let matchReason = 'explicit';
    let routedTier = null;
    let routerDegraded = false;
    let routerError = null;

    if (useSandbox === true || workspaceId === 'sandbox') {
      target = await this.#ensureSandboxWorkspace(settings);
      isPureNav = preRouted?.isPureNav !== undefined ? Boolean(preRouted.isPureNav) : cleanText.length === 0;
      matchReason = typeof preRouted?.matchReason === 'string' ? preRouted.matchReason : 'sandbox';
    } else if (typeof workspaceId === 'string' && workspaceId.trim()) {
      const q = workspaceId.trim();
      const qNorm = normSlug(q);
      const hit = userWorkspaces.find((w) => w.id === q)
        ?? userWorkspaces.find((w) => String(w.title ?? '').toLowerCase() === q.toLowerCase())
        ?? userWorkspaces.find((w) => normSlug(w.title) === qNorm || normSlug(path.basename(w.path)) === qNorm);
      if (!hit) {
        throw new FleetServiceError('WORKSPACE_NOT_FOUND', `workspace not found: ${q}`);
      }
      target = { id: hit.id, path: hit.path, title: hit.title || path.basename(hit.path), isSandbox: false };
      isPureNav = preRouted?.isPureNav !== undefined
        ? Boolean(preRouted.isPureNav)
        : (cleanText.length === 0 || detectPureNavigationIntent(cleanText, [hit.title, path.basename(hit.path)]));
      matchReason = typeof preRouted?.matchReason === 'string' ? preRouted.matchReason : 'explicit';
    } else if (!cleanText) {
      target = await this.#ensureSandboxWorkspace(settings);
      isPureNav = true;
      matchReason = 'sandbox';
    } else {
      const routed = await this.routeIntent({ text: cleanText });
      if (routed.kind === 'candidates') {
        if (!forceSelect) {
          return {
            ok: true,
            mode: 'candidates',
            cleanText,
            candidates: routed.candidates,
            ...(routed.routerError ? { routerError: routed.routerError } : {}),
          };
        }
        const first = routed.candidates[0];
        if (!first || first.isSandbox || first.workspaceId === 'sandbox') {
          target = await this.#ensureSandboxWorkspace(settings);
          matchReason = 'sandbox';
        } else {
          const hit = userWorkspaces.find((w) => w.id === first.workspaceId);
          if (hit) {
            target = { id: hit.id, path: hit.path, title: hit.title || path.basename(hit.path), isSandbox: false };
            matchReason = routed.source === 'llm' ? 'llm' : 'name';
          } else {
            target = await this.#ensureSandboxWorkspace(settings);
            matchReason = 'sandbox';
          }
        }
        routedTier = routed.tier ?? null;
      } else if (routed.kind === 'unavailable') {
        if (!forceSelect) {
          const adoptedFirst = userWorkspaces.filter((w) => w.adopted).concat(userWorkspaces.filter((w) => !w.adopted));
          const candidates = [
            ...adoptedFirst.slice(0, 4).map((w) => ({
              workspaceId: w.id,
              workspaceName: w.title || baseNameOfPath(w.path),
              routingProfile: w.routingProfile ?? '',
              isSandbox: false,
            })),
            {
              workspaceId: 'sandbox',
              workspaceName: '临时沙箱 (fleet-sandbox)',
              routingProfile: '无特定项目归属的临时对话与脚本',
              isSandbox: true,
            },
          ];
          return {
            ok: true,
            mode: 'candidates',
            cleanText,
            candidates,
            routerError: routed.error,
          };
        }
        target = await this.#ensureSandboxWorkspace(settings);
        isPureNav = false;
        matchReason = 'fallback';
        routerDegraded = true;
        routerError = routed.error;
      } else if (routed.kind === 'workspace') {
        const hit = routed.workspace;
        target = { id: hit.id, path: hit.path, title: hit.title || path.basename(hit.path), isSandbox: false };
        isPureNav = routed.isPureNav;
        matchReason = routed.matchReason;
        routedTier = routed.tier ?? null;
        if (routed.source === 'fallback') {
          routerDegraded = true;
          routerError = routed.routerError ?? null;
        }
      } else {
        target = await this.#ensureSandboxWorkspace(settings);
        isPureNav = routed.isPureNav;
        matchReason = routed.matchReason;
        routedTier = routed.tier ?? null;
      }
    }

    const tieringEnabled = settings.modelRouting?.tieringEnabled === true;
    const effectiveTier = tieringEnabled
      ? (explicitTier
        ?? settings.modelRouting?.workspaceTiers?.[target.id]
        ?? routedTier
        ?? null)
      : null;

    const recordRouteDecision = async (finalTier) => {
      if (!routeSuggestion || typeof routeSuggestion !== 'object' || !cleanText) return;
      const finalWsId = target.isSandbox ? 'sandbox' : target.id;
      const sugWsId = typeof routeSuggestion.workspaceId === 'string' ? routeSuggestion.workspaceId : null;
      const sugTier = typeof routeSuggestion.tier === 'string' ? routeSuggestion.tier : null;
      const corrected = (sugWsId && sugWsId !== finalWsId)
        || (sugTier && finalTier && sugTier !== finalTier);
      await this.#routeLog.append({
        text: cleanText,
        suggested: { workspaceId: sugWsId, tier: sugTier },
        final: { workspaceId: finalWsId, tier: finalTier },
        corrected,
      }).catch(() => {});
    };

    // 3. 分支一：空白会话 / 仅预填草稿（不发废话消息；已知限制：不建会话无法提前 selectModel）
    const attachedBotsSummary = resolvedBots.map((b) => ({ id: b.id, name: b.name, kind: b.kind }));
    if (draftOnly === true || (isPureNav && resolvedBots.length === 0)) {
      const botNamesPrefix = resolvedBots.map((b) => `@${b.name}`).join(' ');
      const draftPrompt = draftOnly === true ? [botNamesPrefix, cleanText].filter(Boolean).join(' ') : '';
      await recordRouteDecision(null);
      const payload = {
        jumpId: newRequestId(),
        mode: 'blank',
        workspaceId: target.id,
        workspaceName: target.title,
        isSandbox: Boolean(target.isSandbox),
        matchReason,
        tier: null,
        draftPrompt,
        at: this.now().toISOString(),
        ...(attachedBotsSummary.length > 0 ? { attachedBots: attachedBotsSummary } : {}),
        ...(routerDegraded ? { routerDegraded: true, routerError } : {}),
      };
      if (typeof originSessionId === 'string' && originSessionId) {
        this.#recordPendingJump(originSessionId, payload);
      }
      return { ok: true, ...payload };
    }

    // 4. 分支二：创建干净原生会话 -> 按档位选模型 -> 发送纯净用户消息
    const sessions = this.requireSessions();
    const created = await sessions.create({ workspaceId: target.id });
    const sessionTitle = (cleanText.split('\n')[0] || target.title).slice(0, 50);
    await sessions.rename({ sessionId: created.sessionId, title: sessionTitle }).catch(() => {});

    let selectedModel = null;
    let modelSelectError = null;
    const tierSlot = effectiveTier ? settings.modelRouting?.tiers?.[effectiveTier] : null;
    if (tierSlot && tierSlot.provider && tierSlot.model && typeof sessions.selectModel === 'function') {
      const cat = typeof sessions.modelCatalog === 'function'
        ? await sessions.modelCatalog().catch(() => null)
        : null;
      const def = cat?.default;
      const sameAsDefault = Boolean(
        def
        && def.provider === tierSlot.provider
        && def.model === tierSlot.model
        && (def.reasoningEffort ?? undefined) === (tierSlot.reasoningEffort ?? undefined),
      );
      if (!sameAsDefault) {
        try {
          const selRes = await sessions.selectModel({
            sessionId: created.sessionId,
            provider: tierSlot.provider,
            model: tierSlot.model,
            ...(tierSlot.reasoningEffort ? { reasoningEffort: tierSlot.reasoningEffort } : {}),
          });
          selectedModel = selRes?.selected ?? {
            provider: tierSlot.provider,
            model: tierSlot.model,
            ...(tierSlot.reasoningEffort ? { reasoningEffort: tierSlot.reasoningEffort } : {}),
          };
        } catch (err) {
          modelSelectError = String(err?.message ?? err);
        }
      } else {
        selectedModel = def;
      }
    }

    if (resolvedBots.length > 0) {
      await this.grantSessionBots(created.sessionId, resolvedBots.map((b) => b.id));
    }
    const mentionPrefix = resolvedBots.map((b) => formatBotMention(b)).join(' ');
    const promptText = mentionPrefix
      ? (cleanText ? `${mentionPrefix} ${cleanText}` : mentionPrefix)
      : cleanText;

    await sessions.prompt({
      sessionId: created.sessionId,
      requestId: newRequestId(),
      mode: 'queue',
      text: promptText,
    });

    await recordRouteDecision(effectiveTier);

    const payload = {
      jumpId: newRequestId(),
      mode: 'session',
      sessionId: created.sessionId,
      workspaceId: target.id,
      workspaceName: target.title,
      title: sessionTitle,
      isSandbox: Boolean(target.isSandbox),
      matchReason,
      tier: effectiveTier,
      model: selectedModel,
      at: this.now().toISOString(),
      ...(attachedBotsSummary.length > 0 ? { attachedBots: attachedBotsSummary } : {}),
      ...(modelSelectError ? { modelSelectError } : {}),
      ...(routerDegraded ? { routerDegraded: true, routerError } : {}),
    };
    if (typeof originSessionId === 'string' && originSessionId) {
      this.#recordPendingJump(originSessionId, payload);
    }
    return { ok: true, ...payload };
  }

  #recordPendingJump(originSessionId, jump) {
    this.#pendingJumps.set(originSessionId, { ...jump, expiresAt: this.now().getTime() + JUMP_TTL_MS });
    if (this.#pendingJumps.size > 50) {
      const oldest = this.#pendingJumps.keys().next().value;
      if (oldest) this.#pendingJumps.delete(oldest);
    }
  }

  async consumePendingJump({ sessionId } = {}) {
    if (typeof sessionId !== 'string' || !sessionId) {
      return { ok: true, jump: null };
    }
    const entry = this.#pendingJumps.get(sessionId);
    if (!entry) return { ok: true, jump: null };
    this.#pendingJumps.delete(sessionId);
    if (this.now().getTime() > entry.expiresAt) {
      return { ok: true, jump: null };
    }
    const { expiresAt: _ignore, ...jump } = entry;
    return { ok: true, jump };
  }

  // ---------- 全局全景与智能参谋 ----------

  panelHome() {
    return pulseOps.panelHome(this);
  }

  generateSmartBriefing(opts) {
    return pulseOps.generateSmartBriefing(this, opts);
  }

  pulseRefresh() {
    return pulseOps.pulseRefresh(this, this.#pulseState);
  }

  pulseSnapshot() {
    return pulseOps.pulseSnapshot(this.controlRoot);
  }

  // ---------- 主工作区与 Bot 身份判定 ----------

  async isRouterSession(sessionId) {
    const controlRoot = this.#canonicalControlRoot();
    if (!this.sessions) {
      return { ok: false, controlRoot, reason: 'sessions-unavailable' };
    }
    let session;
    try {
      session = await this.sessions.get(sessionId);
    } catch {
      return { ok: false, controlRoot, reason: 'sessions-error' };
    }
    if (!session || typeof session.cwd !== 'string') {
      return { ok: false, controlRoot, reason: 'session-not-found' };
    }
    if (path.resolve(session.cwd) !== controlRoot) {
      return { ok: false, controlRoot, reason: 'cwd-mismatch' };
    }
    return { ok: true, controlRoot, via: 'cwd' };
  }

  #canonicalControlRoot() {
    return path.resolve(this.controlRoot);
  }

  async isBotSelfSession(sessionId, targetBotId) {
    if (typeof sessionId !== 'string' || sessionId === '' || typeof targetBotId !== 'string' || targetBotId === '') {
      return { ok: false, reason: 'missing-identity' };
    }
    if (!this.sessions) return { ok: false, reason: 'sessions-unavailable' };
    let session;
    try {
      session = await this.sessions.get(sessionId);
    } catch {
      return { ok: false, reason: 'sessions-error' };
    }
    if (!session || typeof session.cwd !== 'string') return { ok: false, reason: 'session-not-found' };
    let bot = null;
    try {
      bot = await this.home.getBot(targetBotId);
    } catch {
      bot = null;
    }
    if (!bot) return { ok: false, reason: 'bot-not-found' };
    const resolvedCwd = path.resolve(session.cwd);
    const botWorkspace = await memOps.resolveBotWorkspacePath(this, bot).catch(() => null);
    const matchesWorkspace = Boolean(botWorkspace && resolvedCwd === path.resolve(botWorkspace));
    const matchesLegacyDir = resolvedCwd === path.resolve(this.home.botDirPath(targetBotId));
    if (!matchesWorkspace && !matchesLegacyDir) {
      return { ok: false, reason: 'cwd-mismatch' };
    }
    return { ok: true, via: 'bot-self' };
  }

  async routerStatus() {
    const settings = await this.home.readSettings();
    const controlRoot = this.#canonicalControlRoot();
    let sessionCount = 0;
    let latestSessionId = null;
    if (this.sessions && typeof this.sessions.list === 'function') {
      try {
        const list = await this.sessions.list();
        const main = list
          .filter((s) => typeof s?.cwd === 'string' && path.resolve(s.cwd) === controlRoot && !this.isInternalSession(s.sessionId))
          .sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0));
        sessionCount = main.length;
        latestSessionId = main[0]?.sessionId ?? null;
      } catch { /* 会话列表不可读：计数 0 */ }
    }
    return {
      ok: true,
      controlRoot,
      workspaceId: this.#fleetWorkspaceId(),
      sessionCount,
      latestSessionId,
      agentsVersion: settings.agentsVersion ?? null,
      agentsDocCurrent: AGENTS_DOC_VERSION,
    };
  }

  #fleetWorkspaceId() {
    if (!this.workspaceRegistry || typeof this.workspaceRegistry.list !== 'function') return null;
    const found = this.workspaceRegistry.list().find((w) => path.resolve(w.path) === this.#canonicalControlRoot());
    return found?.id ?? null;
  }

  async refreshRouterDirectoryCache() {
    try {
      const settings = await this.home.readSettings();
      const userWorkspaces = await this.#listUserWorkspaces(settings);
      const sandboxPath = this.home.effectiveSandboxPath(settings);
      const bots = await this.home.listBots();
      const experts = bots.filter((b) => b.kind === 'expert').slice(0, 12);

      const adopted = userWorkspaces.filter((w) => w.adopted).slice(0, 12);
      const unadopted = userWorkspaces.filter((w) => !w.adopted).slice(0, 8);
      const formatWorkspaceRoute = (w) => {
        const profile = typeof w.routingProfile === 'string' && w.routingProfile.trim()
          ? `（${w.routingProfile.trim().slice(0, 60)}）`
          : '';
        return `${w.title || w.id}${profile}(${w.path})`;
      };

      const lines = ['[Fleet 路由名录（命中即调用 fleet_jump 干净跳转，无归属进沙箱）]'];
      if (adopted.length > 0) {
        lines.push('已接管工作区：' + adopted.map(formatWorkspaceRoute).join('；'));
      }
      if (unadopted.length > 0) {
        lines.push('未接管工作区：' + unadopted.map(formatWorkspaceRoute).join('；'));
      }
      if (experts.length > 0) {
        const expItems = [];
        for (const b of experts) {
          const bDir = await memOps.resolveBotWorkspacePath(this, b).catch(() => null);
          expItems.push(`${b.name}${b.description ? `(${b.description.slice(0, 40)})` : ''}${bDir ? `[${bDir}]` : ''}`);
        }
        lines.push('跨项目专家（用户主动 @ 召唤或需协同时可传 bot_ids）：' + expItems.join('；'));
      }
      lines.push(`统一沙箱工作区：${sandboxPath}（无明确工作区归属时传 use_sandbox: true 落入此处）`);
      this.#routerDirectoryCache = { text: lines.join('\n'), updatedAt: Date.now() };
      const entries = this.#toRouterDirectoryEntries(userWorkspaces);
      const entriesKey = JSON.stringify(entries);
      if (entriesKey !== this.#routerDirectoryKey) {
        this.#routerDirectoryEntries = entries;
        this.#routerDirectoryKey = entriesKey;
        this.#routeCache.clear();
      }
    } catch { /* 静默 */ }
  }

  readRouterDirectorySection(context) {
    const cwd = context?.agent?.session?.header?.cwd;
    if (typeof cwd !== 'string' || cwd.length === 0) return '';
    if (path.resolve(cwd) !== this.#canonicalControlRoot()) return '';
    const sessionId = context?.agent?.session?.id;
    if (typeof sessionId === 'string' && this.isInternalSession(sessionId)) return '';
    return this.#routerDirectoryCache.text;
  }

  // ---------- Bot 与记忆操作委托 ----------

  listFleetBots() { return memOps.listFleetBots(this); }
  readFleetBotDoc(opts) { return memOps.readFleetBotDoc(this, opts); }
  renderSummonedBotsContext(opts) { return memOps.renderSummonedBotsContext(this, opts); }
  grantSessionBots(sessionId, botIds) { return this.#botGrants.grant(sessionId, botIds); }
  listSessionGrantedBots(sessionId) { return this.#botGrants.list(sessionId); }
  isBotSummonedInSession(sessionId, botId) { return this.#botGrants.has(sessionId, botId); }
  getFleetBotContext(opts) { return memOps.getFleetBotContext(this, opts); }
  createFleetBot(body) { return memOps.createFleetBot(this, body); }
  updateFleetBot(opts) { return memOps.updateFleetBot(this, opts); }
  getFleetBotMemory(opts) { return memOps.getFleetBotMemory(this, opts); }
  addFleetMemory(opts) { return memOps.addFleetMemory(this, opts); }
  proposeBotCreation(opts) { return memOps.proposeBotCreation(this, opts); }
  listBotCreationProposals() { return memOps.listBotCreationProposals(this); }
  confirmBotCreation(opts) { return memOps.confirmBotCreation(this, opts); }
  rejectBotCreation(opts) { return memOps.rejectBotCreation(this, opts); }
  getBotChatStatus(opts) { return memOps.getBotChatStatus(this, opts); }
  ensureBotChatSession(opts) { return memOps.ensureBotChatSession(this, opts); }
  teachFleetMemory(opts) { return memOps.teachFleetMemory(this, opts); }
  forgetFleetMemory(opts) { return memOps.forgetFleetMemory(this, opts); }
  searchFleetMemory(opts) { return memOps.searchFleetMemory(this, opts); }
  listFleetMemoryPatches(opts) { return memOps.listFleetMemoryPatches(this, opts); }
  applyFleetMemoryPatch(opts) { return memOps.applyFleetMemoryPatch(this, opts); }
  rejectFleetMemoryPatch(opts) { return memOps.rejectFleetMemoryPatch(this, opts); }
  dreamFleetBot(opts) { return memOps.dreamFleetBot(this, opts); }
  proposeSemanticDream(opts) { return memOps.proposeSemanticDream(this, opts); }
  revokeFleetMemory(opts) { return memOps.revokeFleetMemory(this, opts); }
  unrevokeFleetMemory(opts) { return memOps.unrevokeFleetMemory(this, opts); }
  updateFleetMemory(opts) { return memOps.updateFleetMemory(this, opts); }
  deleteFleetMemory(opts) { return memOps.deleteFleetMemory(this, opts); }
  syncProjectSharedMemory(botId) { return memOps.syncProjectSharedMemory(this, botId); }
  dreamWorkspace(opts) { return memOps.dreamWorkspace(this, opts); }
  dreamExpertBot(opts) { return memOps.dreamExpertBot(this, opts); }
  ingestBotDoc(opts) { return memOps.ingestBotDoc(this, opts); }
  resolveBotWorkspacePath(bot) { return memOps.resolveBotWorkspacePath(this, bot); }

  // ---------- 基础辅助 ----------

  attachSessions(sessions) {
    this.sessions = sessions;
  }

  requireSessions() {
    if (!this.sessions) {
      throw new FleetServiceError('SESSIONS_UNAVAILABLE', 'session adapter is not attached to the service');
    }
    return this.sessions;
  }

  async #redaction() {
    if (this.redactionCache) return this.redactionCache;
    const rulesPath = path.join(this.controlRoot, '.fleet', 'redaction-rules.json');
    try {
      this.redactionCache = await RedactionRules.loadFile(rulesPath, readFile);
    } catch {
      this.redactionCache = new RedactionRules([]);
    }
    return this.redactionCache;
  }

  async redactText(text) {
    return (await this.#redaction()).apply(text);
  }

  async writeDispatchReceipt(requestId, receipt) {
    const dir = path.join(this.controlRoot, '.fleet', 'operations');
    await mkdir(dir, { recursive: true });
    const safeId = String(requestId).replace(/[^A-Za-z0-9._-]/g, '_');
    await atomicWriteAbs(path.join(dir, `op-${safeId}.json`), `${canonicalize(receipt)}\n`);
  }
}
