// SuperagentFleetService：v0.3.0 极简主入口（统一发射台、纯净跳转、工作区记忆与目录型 Bot）。
// 彻底退役旧 Task 状态机、plan.md 门禁、5 阶段 Handoff 与二手回报轮询，让 DSH 原生会话直面用户。

import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PLUGIN_VERSION = (() => {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return typeof pkg?.version === 'string' && pkg.version.trim() ? pkg.version.trim() : 'unknown';
  } catch {
    return 'unknown';
  }
})();

import {
  FleetHome,
  AGENTS_DOC_VERSION,
  ASSISTANT_AGENTS_DOC_VERSION,
  LEGACY_TIER_TO_PROFILE,
  MEMORY_AUTOMATION_PRESETS,
  PROFILE_TO_LEGACY_TIER,
  detectSecret,
  normalizeAssistantSettings,
  normalizeMemoryAutomation,
  normalizeRoutingRules,
  normalizeModelRouting,
  normalizeModelSlot,
  normalizeTagList,
  syncProactivityFromMemoryAutomation,
} from './home.js';
import { rollbackGitMemoryCommit } from './git-memory-sync.js';
import { RedactionRules } from './redaction.js';
import {
  routerAgentsDoc,
  assistantAgentsDoc,
  assistantMemorySeedDocs,
  redactionRulesSeed,
  extractMeaningfulAssistantBody,
} from './templates.js';
import { FleetRecallIndex } from './recall-index.js';
import {
  AssistantDreamer,
  DREAM_AGENT_TASK_FILENAME,
  DREAM_AGENT_TASK_MAX_CHARS,
  DREAM_CUSTOM_FILENAME,
  DREAM_CUSTOM_MAX_CHARS,
  STANDARD_DREAM_SYSTEM_PROMPT,
  countAssistantPendingPrepItems,
  readCustomDreamPrompts,
} from './assistant-dreamer.js';
import { AssistantMemoryStore } from './assistant-memory.js';
import { AssistantDelegationManager } from './assistant-delegation.js';
import { AssistantNotifier } from './assistant-notifier.js';
import {
  ensureWorkspaceExtraDirs,
  resolveAuxiliaryModelSlot,
  resolveWorkspaceEnvironment,
  resolveWorkspaceMainDir,
} from './dsh-adapter.js';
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
  readBotDirectoryDoc,
  readWorkspaceNowDigest,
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

/**
 * 严格的纯导航安全门禁：绝不盲信小模型返回的 isPureNav=true，防止误删用户的真实指令。
 * 只有以下两类才允许被视为「纯导航（不创建会话、丢弃文本）」：
 * 1) 空文本或精确命中 detectPureNavigationIntent（导航词 + 工作区名/别名 + 尾部语气词）；
 * 2) 极短口语导航（<= 16 字、无分句标点/换行、无任务动词，且以明确导航动词开头，如「打开视频那个项目」「去个人助理」）。
 */
export function isStrictlyPureNavigation(text, matchedNames = []) {
  const clean = String(text ?? '').trim();
  if (!clean) return true;
  if (Array.isArray(matchedNames) && matchedNames.length > 0 && detectPureNavigationIntent(clean, matchedNames)) {
    return true;
  }
  if (clean.length > 16) return false;
  if (/[，,。；;：:\n？?！!]/.test(clean)) return false;
  if (/(帮我|记录|待办|问题|修复|排查|分析|搜索|查一下|看看为什么|怎么|能不能|可以吗|写一个|优化|部署|升级|重构|评审|总结|调研|过滤|显示|修改|创建|删除|安装|运行|测试|整理|盘点)/.test(clean)) {
    return false;
  }
  return /^(我想去|我要去|想去|先去|直接去|去|帮我打开|打开|进入|切换到|切到|切去|跳到|跳去|回到|open\s+|go\s+to\s+|switch\s+to\s+)/i.test(clean);
}

function baseNameOfPath(p) {
  return String(p ?? '').replace(/[/\\]+$/, '').split(/[/\\]/).pop() || '';
}

function workspaceCandidateNames(w) {
  const aliases = Array.isArray(w?.routingAliases) ? w.routingAliases : [];
  return [w?.title, baseNameOfPath(w?.path), ...aliases]
    .filter((n) => typeof n === 'string' && n.trim().length > 0);
}

/**
 * Pure deterministic name-matching router shared by backend launchSession() and frontend live preview.
 */
export function resolveSmartRoute({ text, workspaces = [], forceSelect = false } = {}) {
  const cleanText = String(text ?? '').trim();
  if (!cleanText) {
    return { kind: 'assistant', isPureNav: true, matchReason: 'assistant' };
  }
  const normInput = normSlug(cleanText);
  const directHits = workspaces.filter((w) => workspaceCandidateNames(w).some((name) => {
    const ns = normSlug(name);
    return ns.length >= 2 && normInput.includes(ns);
  }));
  if (directHits.length === 1) {
    const hit = directHits[0];
    return {
      kind: 'workspace',
      workspace: hit,
      isPureNav: detectPureNavigationIntent(cleanText, workspaceCandidateNames(hit)),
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
          isAssistant: false,
          isSandbox: false,
        })),
        {
          workspaceId: 'assistant',
          workspaceName: '个人助理',
          routingProfile: '日常对话、跨项目整理与临时实验',
          isAssistant: true,
          isSandbox: false,
        },
      ],
    };
  }
  if (directHits.length > 1 && forceSelect) {
    const hit = directHits[0];
    return {
      kind: 'workspace',
      workspace: hit,
      isPureNav: detectPureNavigationIntent(cleanText, workspaceCandidateNames(hit)),
      matchReason: 'name',
    };
  }
  return { kind: 'none', isPureNav: false, matchReason: null };
}

function slotOfProfile(profile) {
  if (!profile || !profile.provider || !profile.model) return null;
  return {
    provider: profile.provider,
    model: profile.model,
    ...(profile.reasoningEffort ? { reasoningEffort: profile.reasoningEffort } : {}),
  };
}

export function modelSlotKey(slot) {
  if (!slot || typeof slot !== 'object' || !slot.provider || !slot.model) return null;
  return `${slot.provider}/${slot.model}:${slot.reasoningEffort ?? ''}`;
}

export function listActiveProfiles(modelRouting) {
  const list = Array.isArray(modelRouting?.profiles) ? modelRouting.profiles : [];
  return list.filter((p) => p && p.enabled !== false && p.provider && p.model);
}

/**
 * 确定性模型选型优先级链：
 * 1. 本次发射台手选具体模型 (explicitModel)
 * 2. 本次发射台手选档案 (explicitProfileId) 或旧档位 (explicitTier，需 tieringEnabled)
 * 3. 工作区固定策略 (workspaceModels[targetWorkspaceId]: 具体模型永远生效；档案需 tieringEnabled)
 * 4. 路由器智能匹配 (routedProfileId / routedTier，需 tieringEnabled)
 * 5. Fleet 全局兜底默认 (defaultModel: profile 或 model 永远生效，消灭 DSH 上一模型盲盒)
 * 6. DSH 当前默认 (dsh-default，返回 slot: null)
 */
export function resolveEffectiveSessionModel({
  modelRouting,
  targetWorkspaceId = null,
  isSandbox = false,
  isAssistant = false,
  assistantSettings = null,
  preferThinkingFallback = false,
  explicitModel = null,
  explicitProfileId = null,
  explicitTier = null,
  routedProfileId = null,
  routedTier = null,
} = {}) {
  const mr = modelRouting && typeof modelRouting === 'object' ? modelRouting : {};
  const profiles = Array.isArray(mr.profiles) ? mr.profiles : [];
  const byId = new Map(profiles.map((p) => [p.id, p]));
  const tieringEnabled = mr.tieringEnabled === true;

  const packProfile = (p, source, fallbackTier = null) => {
    const slot = slotOfProfile(p);
    if (!slot) return null;
    return {
      slot,
      profileId: p.id,
      profileName: p.name || p.id,
      profileIcon: p.icon || '✨',
      tier: PROFILE_TO_LEGACY_TIER[p.id] ?? fallbackTier ?? null,
      source,
    };
  };

  // 1. 发射台临时手选具体模型（最高优先级，不受 tieringEnabled 限制）
  const normExplicitModel = normalizeModelSlot(explicitModel);
  if (normExplicitModel) {
    return {
      slot: normExplicitModel,
      profileId: null,
      profileName: null,
      profileIcon: null,
      tier: null,
      source: 'explicit-model',
    };
  }

  // 2a. 发射台手动选择具体档案（不受 tieringEnabled 限制）
  if (typeof explicitProfileId === 'string' && explicitProfileId.trim()) {
    const p = byId.get(explicitProfileId.trim());
    const hit = packProfile(p, 'explicit-profile');
    if (hit) return hit;
  }

  // 2b. 兼容旧显式 tier（按原有契约，需 tieringEnabled）
  if (tieringEnabled && typeof explicitTier === 'string' && explicitTier) {
    const mappedId = LEGACY_TIER_TO_PROFILE[explicitTier];
    const hit = mappedId ? packProfile(byId.get(mappedId), 'explicit-profile', explicitTier) : null;
    if (hit) return hit;
    const legacySlot = normalizeModelSlot(mr.tiers?.[explicitTier]);
    if (legacySlot) {
      return {
        slot: legacySlot,
        profileId: mappedId ?? null,
        profileName: null,
        profileIcon: null,
        tier: explicitTier,
        source: 'explicit-profile',
      };
    }
  }

  // 2c. 个人助理手动锁定模型（mode === 'auto' 时放开给下方模型档案路由决定）
  const asstMode = isAssistant
    ? (assistantSettings?.model?.mode || 'auto')
    : null;
  if (isAssistant && asstMode !== 'auto') {
    const asstCfg = assistantSettings.model;
    if (asstMode === 'model') {
      const asstSlot = normalizeModelSlot(asstCfg.model);
      if (asstSlot) {
        return {
          slot: asstSlot,
          profileId: null,
          profileName: null,
          profileIcon: null,
          tier: null,
          source: 'assistant-model',
        };
      }
    } else if (asstMode === 'profile' && asstCfg.profileId) {
      const hit = packProfile(byId.get(asstCfg.profileId), 'assistant-profile');
      if (hit) return hit;
    } else if (asstMode === 'dsh') {
      return {
        slot: null,
        profileId: null,
        profileName: null,
        profileIcon: null,
        tier: null,
        source: 'dsh-default',
      };
    }
  }

  // 3. 工作区固定模型策略
  if (!isSandbox && !isAssistant && typeof targetWorkspaceId === 'string' && targetWorkspaceId) {
    const wm = mr.workspaceModels?.[targetWorkspaceId] ?? null;
    if (wm?.mode === 'model') {
      const wsSlot = normalizeModelSlot(wm.model);
      if (wsSlot) {
        return {
          slot: wsSlot,
          profileId: null,
          profileName: null,
          profileIcon: null,
          tier: null,
          source: 'workspace-model',
        };
      }
    }
    if (wm?.mode === 'profile' && wm.profileId && tieringEnabled) {
      const hit = packProfile(byId.get(wm.profileId), 'workspace-profile');
      if (hit) return hit;
    }
    if (tieringEnabled && mr.workspaceTiers?.[targetWorkspaceId]) {
      const wt = mr.workspaceTiers[targetWorkspaceId];
      const mappedId = LEGACY_TIER_TO_PROFILE[wt];
      const hit = mappedId ? packProfile(byId.get(mappedId), 'workspace-profile', wt) : null;
      if (hit) return hit;
      const legacySlot = normalizeModelSlot(mr.tiers?.[wt]);
      if (legacySlot) {
        return {
          slot: legacySlot,
          profileId: mappedId ?? null,
          profileName: null,
          profileIcon: null,
          tier: wt,
          source: 'workspace-profile',
        };
      }
    }
  }

  // 4. 路由器智能匹配（对普通项目与 mode==='auto' 的个人助理统一生效）
  if (tieringEnabled) {
    if (typeof routedProfileId === 'string' && routedProfileId.trim()) {
      const p = byId.get(routedProfileId.trim());
      if (p && p.enabled !== false) {
        const hit = packProfile(p, 'router-profile');
        if (hit) return hit;
      }
    }
    if (typeof routedTier === 'string' && routedTier) {
      const mappedId = LEGACY_TIER_TO_PROFILE[routedTier];
      const p = mappedId ? byId.get(mappedId) : null;
      if (p && p.enabled !== false) {
        const hit = packProfile(p, 'router-profile', routedTier);
        if (hit) return hit;
      }
      const legacySlot = normalizeModelSlot(mr.tiers?.[routedTier]);
      if (legacySlot) {
        return {
          slot: legacySlot,
          profileId: mappedId ?? null,
          profileName: null,
          profileIcon: null,
          tier: routedTier,
          source: 'router-profile',
        };
      }
    }
  }

  // 4.5 后台静默整理无路由输入时，优先使用思考能力更强的档案
  if (isAssistant && preferThinkingFallback) {
    for (const pid of ['deep', 'standard']) {
      const p = byId.get(pid);
      if (p && p.enabled !== false) {
        const hit = packProfile(p, 'assistant-profile');
        if (hit) return hit;
      }
    }
  }

  // 5. Fleet 全局兜底默认模型（不受 tieringEnabled 限制）
  const def = mr.defaultModel;
  if (def && typeof def === 'object') {
    if (def.mode === 'profile' && def.profileId) {
      const hit = packProfile(byId.get(def.profileId), 'fleet-default');
      if (hit) return hit;
    } else if (def.mode === 'model') {
      const defSlot = normalizeModelSlot(def.model);
      if (defSlot) {
        return {
          slot: defSlot,
          profileId: null,
          profileName: null,
          profileIcon: null,
          tier: null,
          source: 'fleet-default',
        };
      }
    }
  }

  // 5.5 个人助理自动模式且未设 Fleet 兜底时，回退至 deep / standard 档案
  if (isAssistant && asstMode === 'auto') {
    for (const pid of ['deep', 'standard']) {
      const p = byId.get(pid);
      if (p && p.enabled !== false) {
        const hit = packProfile(p, 'assistant-profile');
        if (hit) return hit;
      }
    }
  }

  // 6. 显式跟随 DSH 当前默认
  return {
    slot: null,
    profileId: null,
    profileName: null,
    profileIcon: null,
    tier: null,
    source: 'dsh-default',
  };
}

function buildRouterDiagnosis({ result, routerEnabled, llmAvailable }) {
  if (!routerEnabled) {
    return '已关闭 AI 智能路由，当前仅使用名称/别名直达与个人助理兜底。';
  }
  if (!llmAvailable) {
    return '当前 DSH 宿主未暴露 LLM 服务，未命中名称时将直接进入个人助理。';
  }
  const code = result?.routerErrorCode ?? null;
  if (code === 'LLM_MAX_TOKENS_REASONING') {
    return '所选模型在思考阶段耗尽了输出额度，建议在上方单独指定一个非思考快速模型。';
  }
  if (code === 'LLM_TIMEOUT') {
    return '路由模型响应超时，建议更换响应更快的轻量模型。';
  }
  if (code === 'ROUTER_PARSE_FAILED') {
    return '模型未按 JSON 格式返回结果，建议更换指令遵循更稳的快速模型。';
  }
  if (result?.routerDegraded) {
    return `路由模型调用异常（${result.routerError ?? '未知错误'}），已自动转交个人助理。`;
  }
  if (Number.isFinite(result?.latencyMs) && result.latencyMs >= 3500) {
    return '路由成功但耗时较长（超过 3.5 秒），建议单独指定轻量快速模型以获得无感预热体验。';
  }
  return null;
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
  constructor({
    controlRoot,
    sessions,
    now,
    workspaceRegistry,
    getSchedule,
    getLlm,
    getSubagents,
    getAuxiliaryModel,
    getSessionSearch,
    pulseGitRunner,
    fetchImpl,
    readonlyGuardInstalled = true,
  } = {}) {
    if (controlRoot !== undefined && (typeof controlRoot !== 'string' || !path.isAbsolute(controlRoot))) {
      throw new FleetServiceError('INVALID_INPUT', 'controlRoot must be an absolute path when provided');
    }
    this.controlRoot = controlRoot ?? path.join(os.homedir(), 'superagent-fleet');
    this.home = new FleetHome({ root: this.controlRoot, now });
    this.workspaceRegistry = workspaceRegistry ?? null;
    this.getSchedule = typeof getSchedule === 'function' ? getSchedule : null;
    this.getLlm = typeof getLlm === 'function' ? getLlm : null;
    this.getSubagents = typeof getSubagents === 'function' ? getSubagents : null;
    this.getAuxiliaryModel = typeof getAuxiliaryModel === 'function' ? getAuxiliaryModel : null;
    this.getSessionSearch = typeof getSessionSearch === 'function' ? getSessionSearch : null;
    this.sessions = sessions ?? null;
    this.now = now ?? (() => new Date());
    this.#routerDirectoryCache = { text: '', updatedAt: 0 };
    this.#routerDirectoryEntries = [];
    this.#routerDirectoryKey = '';
    this.#assistantBriefingCache = { text: '', updatedAt: 0 };
    this.#recallIndex = new FleetRecallIndex(this);
    this.#assistantMemory = new AssistantMemoryStore(this);
    this.#assistantDreamer = new AssistantDreamer(this);
    this.#assistantDelegation = new AssistantDelegationManager(this);
    this.#assistantNotifier = new AssistantNotifier(this, { fetchImpl });
    this.#lastUserActivityAtMs = this.now().getTime();
    this.#assistantBgTimer = null;
    this.#routeCache = new RouteCache({ now: () => this.now().getTime() });
    this.#routeLog = new RouteLog({ controlRoot: this.controlRoot, now: this.now });
    this.#pulseState = {
      refreshing: false,
      git: typeof pulseGitRunner === 'function' ? pulseGitRunner : pulseOps.realPulseGit,
    };
    this.#pendingJumps = new Map();
    this.#summaryCache = new Map();
    this.#internalSessionIds = new Set();
    this.#presetBlankModels = new Map();
    this.#botGrants = new SessionBotGrantStore({ controlRoot: this.controlRoot, now: this.now });
    this.#lastRouterDiagnostic = null;
    this.#assistantRootCache = path.resolve(this.home.effectiveAssistantPath(null));
    this.#readonlyGuardInstalled = readonlyGuardInstalled !== false;
    this.redactionCache = null;
  }

  #routerDirectoryCache;
  #routerDirectoryEntries;
  #routerDirectoryKey;
  #assistantBriefingCache;
  #recallIndex;
  #routeCache;
  #routeLog;
  #pulseState;
  #pendingJumps;
  #summaryCache;
  #internalSessionIds;
  #presetBlankModels;
  #botGrants;
  #lastRouterDiagnostic;
  #assistantRootCache;
  #readonlyGuardInstalled;
  #assistantMemory;
  #assistantDreamer;
  #assistantDelegation;
  #assistantNotifier;
  #lastUserActivityAtMs;
  #assistantBgTimer;

  get assistantMemory() {
    return this.#assistantMemory;
  }

  get assistantNotifier() {
    return this.#assistantNotifier;
  }

  touchUserActivity() {
    this.#lastUserActivityAtMs = this.now().getTime();
  }

  getLastUserActivityAtMs() {
    return this.#lastUserActivityAtMs;
  }

  getRecallIndex() {
    return this.#recallIndex;
  }

  getAssistantMemoryStore() {
    return this.#assistantMemory;
  }

  getAssistantForgottenStore() {
    return this.#assistantMemory.forgottenStore;
  }

  markInternalSession(sessionId) {
    if (typeof sessionId === 'string' && sessionId) {
      this.#internalSessionIds.add(sessionId);
    }
  }

  isInternalSession(sessionId) {
    return typeof sessionId === 'string' && this.#internalSessionIds.has(sessionId);
  }

  listInternalSessionIds() {
    return [...this.#internalSessionIds];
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

    const settings = await this.home.readSettings();
    const controlCanon = this.#canonicalControlRoot();
    const globalMemoryCanon = path.resolve(this.home.effectiveGlobalMemoryRoot(settings));
    const assistantCanon = path.resolve(this.home.effectiveAssistantPath(settings));
    const sandboxCanon = path.resolve(this.home.effectiveSandboxPath(settings));
    const expertsBase = path.resolve(globalMemoryCanon, 'experts');

    const discovered = await this.listDiscoveredWorkspaces();
    const projectBots = [];
    for (const ws of discovered) {
      if (ws.source !== 'dsh') continue;
      if (fleetWorkspace && ws.id === fleetWorkspace.id) continue;
      if (ws.path) {
        const wsCanon = path.resolve(ws.path);
        if (
          wsCanon === controlCanon
          || wsCanon === globalMemoryCanon
          || wsCanon === sandboxCanon
          || wsCanon === assistantCanon
          || wsCanon.startsWith(assistantCanon + path.sep)
          || wsCanon === expertsBase
          || wsCanon.startsWith(expertsBase + path.sep)
        ) {
          continue;
        }
      }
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
    const wsConsolidation = await this.home.readWorkspaceConsolidationState().catch(() => ({ workspaces: {} }));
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
        const env = resolveWorkspaceEnvironment(this.workspaceRegistry, ws);
        const wsPath = env.mainDir;
        const adopted = settings.adoptedWorkspaces[ws.id] ?? null;
        const projBot = (adopted?.projectBotId ? botById.get(adopted.projectBotId) : null)
          ?? projectBotByWsId.get(ws.id)
          ?? null;
        const memStatus = quickWorkspaceMemoryStatus(wsPath);
        const routingProfile = isDefaultProjectBotDescription(projBot?.description) ? '' : String(projBot.description).trim();
        const wsRouting = settings.modelRouting?.workspaceRouting?.[ws.id] ?? null;
        const wsTier = settings.modelRouting?.workspaceTiers?.[ws.id] ?? null;
        const wsModel = settings.modelRouting?.workspaceModels?.[ws.id] ?? null;
        const memPol = settings.memoryAutomation?.workspacePolicies?.[ws.id] ?? {
          automation: 'inherit',
          gitSyncMode: 'inherit',
          excludeEpisodesOnPush: 'inherit',
        };
        const consState = wsConsolidation.workspaces?.[ws.id] ?? null;
        items.push({
          id: ws.id,
          path: wsPath,
          extraDirs: env.extraDirs,
          environmentId: env.environmentId,
          title: ws.title,
          sessionCount: Array.isArray(ws.sessionIds) ? ws.sessionIds.length : 0,
          source: 'dsh',
          adopted: adopted !== null,
          adoptedAt: adopted?.adoptedAt ?? null,
          projectBotId: adopted?.projectBotId ?? projBot?.id ?? null,
          memoryEnabled: memStatus.memoryEnabled,
          memoryDocCount: memStatus.memoryDocCount,
          routingProfile,
          routingAliases: Array.isArray(wsRouting?.aliases) ? wsRouting.aliases : [],
          routingTopics: Array.isArray(wsRouting?.topics) ? wsRouting.topics : [],
          routingTier: wsTier,
          routingModel: wsModel,
          memoryPolicy: memPol,
          consolidationState: consState,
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
      pluginVersion: PLUGIN_VERSION,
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
    const assistantWorkspacePath = this.home.effectiveAssistantPath(settings);
    const sandboxWorkspacePath = this.home.effectiveSandboxPath(settings);
    return {
      ok: true,
      initializedConfirmed: settings.initializedConfirmed === true,
      initializedAt: settings.initializedAt ?? null,
      current: {
        controlRoot: this.controlRoot,
        globalMemoryRoot,
        assistantWorkspacePath,
        sandboxWorkspacePath,
      },
      willCreate: [
        { path: this.controlRoot, role: 'Fleet 主工作区（控制目录、AGENTS.md、设置与 Bot 注册卡）' },
        { path: globalMemoryRoot, role: '全局记忆与个人助理目录（assistant/ 含 4 层个人记忆与 scratch/ 临时实验隔离目录）' },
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
    const assistantWorkspace = await this.#ensureAssistantWorkspace(next).catch(() => null);
    const baseResult = await this.bootstrap();
    return {
      ...baseResult,
      initializedConfirmed: true,
      globalMemoryRoot: effGlobal,
      assistantWorkspacePath: this.home.effectiveAssistantPath(next),
      assistantWorkspace,
      sandboxWorkspacePath: effSandbox,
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
    const extracted = await extractWorkspaceRoutingProfile(ws.path, { maxChars: 140 });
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

  async updateWorkspaceRouting({ workspaceId, routingProfile, aliases, topics, tier, workspaceModel, memoryPolicy } = {}) {
    if (typeof workspaceId !== 'string' || workspaceId === '') {
      throw new FleetServiceError('INVALID_INPUT', 'workspaceId is required');
    }
    const discovered = await this.listDiscoveredWorkspaces();
    const ws = discovered.find((w) => w.id === workspaceId);
    if (!ws) throw new FleetServiceError('WORKSPACE_NOT_FOUND', 'workspace not discovered: ' + workspaceId);

    let cleanProfile = ws.routingProfile ?? '';
    if (routingProfile !== undefined) {
      const trimmed = String(routingProfile ?? '').replace(/\s+/g, ' ').trim();
      if (trimmed) {
        const secret = detectSecret(trimmed);
        if (secret) {
          throw new FleetServiceError('SECRET_DETECTED', `refusing to store suspected secret in routing profile (${secret})`);
        }
      }
      cleanProfile = trimmed.slice(0, 120);
      let bot = ws.projectBotId ? await this.home.getBot(ws.projectBotId) : null;
      if (!bot && ws.source === 'dsh') {
        bot = await this.home.createBot({
          name: ws.title || 'project',
          kind: 'project',
          workspaceId: ws.id,
          workspacePath: ws.path,
          description: cleanProfile,
          instructions: `# ${ws.title || ws.id}\n\n负责 ${ws.title || ws.id} 项目的开发与记忆维护。\n`,
        });
      } else if (bot) {
        await this.home.updateBot(bot.id, { description: cleanProfile });
      }
      if (bot && ws.adopted) {
        await this.home.adoptWorkspace(ws.id, bot.id);
      }
    }

    const current = await this.home.readSettings();
    const nextMr = normalizeModelRouting(current.modelRouting);
    let nextAliases = nextMr.workspaceRouting[workspaceId]?.aliases ?? [];
    let nextTopics = nextMr.workspaceRouting[workspaceId]?.topics ?? [];

    if (aliases !== undefined) {
      nextAliases = normalizeTagList(aliases, { maxItems: 12, maxChars: 32 });
      const secret = nextAliases.length > 0 ? detectSecret(nextAliases.join(' ')) : null;
      if (secret) {
        throw new FleetServiceError('SECRET_DETECTED', `refusing to store suspected secret in routing aliases (${secret})`);
      }
    }
    if (topics !== undefined) {
      nextTopics = normalizeTagList(topics, { maxItems: 16, maxChars: 40 });
      const secret = nextTopics.length > 0 ? detectSecret(nextTopics.join(' ')) : null;
      if (secret) {
        throw new FleetServiceError('SECRET_DETECTED', `refusing to store suspected secret in routing topics (${secret})`);
      }
    }

    if (nextAliases.length > 0 || nextTopics.length > 0) {
      nextMr.workspaceRouting[workspaceId] = { aliases: nextAliases, topics: nextTopics };
    } else {
      delete nextMr.workspaceRouting[workspaceId];
    }

    if (workspaceModel !== undefined) {
      if (workspaceModel === null || workspaceModel === '' || workspaceModel?.mode === 'auto') {
        delete nextMr.workspaceModels[workspaceId];
        delete nextMr.workspaceTiers[workspaceId];
      } else if (workspaceModel?.mode === 'profile') {
        const pid = typeof workspaceModel.profileId === 'string' ? workspaceModel.profileId.trim() : '';
        if (!pid || !nextMr.profiles.some((p) => p.id === pid)) {
          throw new FleetServiceError('INVALID_INPUT', `unknown model profile: ${pid}`);
        }
        nextMr.workspaceModels[workspaceId] = { mode: 'profile', profileId: pid };
        if (PROFILE_TO_LEGACY_TIER[pid]) {
          nextMr.workspaceTiers[workspaceId] = PROFILE_TO_LEGACY_TIER[pid];
        } else {
          delete nextMr.workspaceTiers[workspaceId];
        }
      } else if (workspaceModel?.mode === 'model') {
        const slot = normalizeModelSlot(workspaceModel.model ?? workspaceModel);
        if (!slot) {
          throw new FleetServiceError('INVALID_INPUT', 'workspaceModel.model requires provider and model');
        }
        nextMr.workspaceModels[workspaceId] = { mode: 'model', model: slot };
        delete nextMr.workspaceTiers[workspaceId];
      } else {
        throw new FleetServiceError('INVALID_INPUT', 'workspaceModel.mode must be auto|profile|model');
      }
    } else if (tier !== undefined) {
      if (tier === null || tier === '') {
        delete nextMr.workspaceTiers[workspaceId];
        delete nextMr.workspaceModels[workspaceId];
      } else if (TIERS.includes(tier)) {
        nextMr.workspaceTiers[workspaceId] = tier;
        const mappedId = LEGACY_TIER_TO_PROFILE[tier];
        if (mappedId && nextMr.profiles.some((p) => p.id === mappedId)) {
          nextMr.workspaceModels[workspaceId] = { mode: 'profile', profileId: mappedId };
        }
      } else {
        throw new FleetServiceError('INVALID_INPUT', `tier must be one of ${TIERS.join('|')}`);
      }
    }

    let nextMemoryAutomation = current.memoryAutomation;
    if (memoryPolicy !== undefined) {
      const nextPolicies = { ...(current.memoryAutomation?.workspacePolicies ?? {}) };
      if (memoryPolicy === null) {
        delete nextPolicies[workspaceId];
      } else if (typeof memoryPolicy === 'object' && !Array.isArray(memoryPolicy)) {
        nextPolicies[workspaceId] = {
          ...(nextPolicies[workspaceId] ?? {}),
          ...memoryPolicy,
        };
      } else {
        throw new FleetServiceError('INVALID_INPUT', 'memoryPolicy must be an object or null');
      }
      nextMemoryAutomation = normalizeMemoryAutomation(
        { ...(current.memoryAutomation ?? {}), workspacePolicies: nextPolicies },
        current.assistant?.proactivity,
        nextMr.profiles,
      );
    }

    const saved = await this.home.writeSettings({
      ...current,
      modelRouting: nextMr,
      memoryAutomation: nextMemoryAutomation,
    });
    this.#routeCache.clear();
    await this.refreshRouterDirectoryCache();
    return {
      ok: true,
      workspaceId,
      routingProfile: cleanProfile,
      aliases: nextAliases,
      topics: nextTopics,
      tier: saved.modelRouting.workspaceTiers[workspaceId] ?? null,
      workspaceModel: saved.modelRouting.workspaceModels[workspaceId] ?? null,
      memoryPolicy: saved.memoryAutomation?.workspacePolicies?.[workspaceId] ?? {
        automation: 'inherit',
        gitSyncMode: 'inherit',
        excludeEpisodesOnPush: 'inherit',
      },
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
    return {
      ok: true,
      pluginVersion: PLUGIN_VERSION,
      settings: await this.home.readSettings(),
      controlRoot: this.controlRoot,
    };
  }

  async updateSettings({ defaultHomeScreen, adoptedWorkspaces, ignoredWorkspacePaths, sensitivePaths, routingRules, modelRouting, assistant, memoryAutomation } = {}) {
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
      next.assistant = normalizeAssistantSettings(next.assistant, next.modelRouting.profiles);
      next.memoryAutomation = normalizeMemoryAutomation(next.memoryAutomation, next.assistant.proactivity, next.modelRouting.profiles);
      routingChanged = true;
    }
    if (assistant !== undefined) {
      if (typeof assistant !== 'object' || assistant === null || Array.isArray(assistant)) {
        throw new FleetServiceError('INVALID_INPUT', 'assistant must be an object');
      }
      const mergedAssistant = {
        ...current.assistant,
        ...assistant,
        ...(assistant.recall !== undefined ? { recall: { ...(current.assistant?.recall ?? {}), ...(assistant.recall ?? {}) } } : {}),
        ...(assistant.proactivity !== undefined ? { proactivity: { ...(current.assistant?.proactivity ?? {}), ...(assistant.proactivity ?? {}) } } : {}),
        ...(assistant.notifications !== undefined ? { notifications: { ...(current.assistant?.notifications ?? {}), ...(assistant.notifications ?? {}) } } : {}),
      };
      next.assistant = normalizeAssistantSettings(mergedAssistant, next.modelRouting.profiles);
      // 若调用方仅传了旧版 assistant.proactivity 而未传 memoryAutomation，则同步镜像到 memoryAutomation
      if (assistant.proactivity !== undefined && memoryAutomation === undefined) {
        const curMa = next.memoryAutomation ?? current.memoryAutomation ?? {};
        const proPatch = assistant.proactivity;
        next.memoryAutomation = normalizeMemoryAutomation({
          ...curMa,
          ...(proPatch.enabled !== undefined ? { enabled: proPatch.enabled === true } : {}),
          schedule: {
            ...(curMa.schedule ?? {}),
            ...(proPatch.quietHours !== undefined ? { quietHours: proPatch.quietHours } : {}),
            ...(proPatch.idleMinutes !== undefined ? { idleMinutes: proPatch.idleMinutes } : {}),
            ...(proPatch.cooldownMinutes !== undefined ? { cooldownMinutes: proPatch.cooldownMinutes } : {}),
          },
          scopes: {
            ...(curMa.scopes ?? {}),
            ...(proPatch.cadence !== undefined ? { periodicReview: proPatch.cadence } : {}),
            ...(proPatch.nudgeEnabled !== undefined ? { nudgeEnabled: proPatch.nudgeEnabled !== false } : {}),
          },
        }, next.assistant.proactivity, next.modelRouting.profiles);
      }
      routingChanged = true;
    }
    if (memoryAutomation !== undefined) {
      if (typeof memoryAutomation !== 'object' || memoryAutomation === null || Array.isArray(memoryAutomation)) {
        throw new FleetServiceError('INVALID_INPUT', 'memoryAutomation must be an object');
      }
      const curMa = next.memoryAutomation ?? current.memoryAutomation ?? {};
      const mergedMa = {
        ...curMa,
        ...memoryAutomation,
        ...(memoryAutomation.model !== undefined ? { model: { ...(curMa.model ?? {}), ...(memoryAutomation.model ?? {}) } } : {}),
        ...(memoryAutomation.schedule !== undefined ? { schedule: { ...(curMa.schedule ?? {}), ...(memoryAutomation.schedule ?? {}) } } : {}),
        ...(memoryAutomation.scopes !== undefined ? { scopes: { ...(curMa.scopes ?? {}), ...(memoryAutomation.scopes ?? {}) } } : {}),
        ...(memoryAutomation.budget !== undefined ? { budget: { ...(curMa.budget ?? {}), ...(memoryAutomation.budget ?? {}) } } : {}),
        ...(memoryAutomation.gitSync !== undefined ? { gitSync: { ...(curMa.gitSync ?? {}), ...(memoryAutomation.gitSync ?? {}) } } : {}),
        ...(memoryAutomation.customAgentTask !== undefined ? { customAgentTask: { ...(curMa.customAgentTask ?? {}), ...(memoryAutomation.customAgentTask ?? {}) } } : {}),
        ...(memoryAutomation.workspacePolicies !== undefined
          ? { workspacePolicies: { ...(curMa.workspacePolicies ?? {}), ...(memoryAutomation.workspacePolicies ?? {}) } }
          : {}),
      };
      next.memoryAutomation = normalizeMemoryAutomation(mergedMa, next.assistant?.proactivity, next.modelRouting.profiles);
      next.assistant = {
        ...next.assistant,
        proactivity: syncProactivityFromMemoryAutomation(next.assistant?.proactivity, next.memoryAutomation),
      };
      routingChanged = true;
    }
    const saved = await this.home.writeSettings(next);
    if (routingChanged) {
      this.#routeCache.clear();
    }
    await this.refreshAssistantBriefingCache().catch(() => {});
    return { ok: true, settings: saved };
  }

  // ---------- 核心能力：纯净跳转引擎（Omni-Launcher + fleet_jump 共用） ----------

  async #listUserWorkspaces(settings) {
    const controlCanon = this.#canonicalControlRoot();
    const sandboxCanon = path.resolve(this.home.effectiveSandboxPath(settings));
    const globalMemoryRoot = this.home.effectiveGlobalMemoryRoot(settings);
    const globalMemoryCanon = path.resolve(globalMemoryRoot);
    const assistantCanon = path.resolve(this.home.effectiveAssistantPath(settings));
    const expertsBase = path.resolve(globalMemoryRoot, 'experts');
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
      if (p === controlCanon || p === sandboxCanon || p === globalMemoryCanon) return false;
      if (p === assistantCanon || p.startsWith(assistantCanon + path.sep)) return false;
      if (p === expertsBase || p.startsWith(expertsBase + path.sep)) return false;
      if (expertPaths.has(p)) return false;
      if (ignoredSet.has(p)) return false;
      return true;
    });
  }

  async ensureAssistantWorkspace() {
    const settings = await this.home.readSettings();
    return this.#ensureAssistantWorkspace(settings);
  }

  /**
   * 插件启动时幂等为已初始化用户的 fleet-assistant 补挂 global-memory 附加目录；
   * 未完成初始化的新用户静默跳过，避免提前建出工作区。
   */
  async ensureAssistantWorkspaceIfInitialized() {
    if (!this.workspaceRegistry || typeof this.workspaceRegistry.create !== 'function') {
      return { ok: true, skipped: true, reason: 'no-registry' };
    }
    const settings = await this.home.readSettings();
    if (!settings?.initializedConfirmed) {
      return { ok: true, skipped: true, reason: 'not-initialized' };
    }
    const ws = await this.#ensureAssistantWorkspace(settings);
    return { ok: true, skipped: false, workspace: ws };
  }

  async #mountGlobalMemoryOnAssistant(ws, globalMemoryRoot) {
    if (!ws || !globalMemoryRoot) return null;
    try {
      return await ensureWorkspaceExtraDirs(this.workspaceRegistry, ws, [globalMemoryRoot]);
    } catch (err) {
      console.warn('[dsh-superagent-fleet] failed to mount global-memory onto fleet-assistant:', err?.message ?? err);
      return null;
    }
  }

  async #ensureAssistantWorkspace(settings) {
    const assistantPath = this.home.effectiveAssistantPath(settings);
    const globalMemoryRoot = this.home.effectiveGlobalMemoryRoot(settings);
    await this.home.ensureAssistantScaffold({
      agentsText: assistantAgentsDoc({
        assistantDir: assistantPath,
        globalMemoryRoot,
        controlDir: this.controlRoot,
      }),
      seedDocs: assistantMemorySeedDocs(),
      version: ASSISTANT_AGENTS_DOC_VERSION,
      settings,
    });
    this.#assistantRootCache = path.resolve(assistantPath);
    if (this.workspaceRegistry && typeof this.workspaceRegistry.create === 'function') {
      const ws = await this.workspaceRegistry.create(assistantPath, 'fleet-assistant');
      // DSH 0.4 多目录 Environment：幂等将完整个人知识库根目录（globalMemoryRoot）挂为助理附加目录，
      // 保留用户自行添加的其他目录，让助理原生具备完整知识库读写/Git 能力并在侧边栏直接可见。
      const envRes = await this.#mountGlobalMemoryOnAssistant(ws, globalMemoryRoot);
      const mainDir = envRes?.mainDir ?? resolveWorkspaceMainDir(this.workspaceRegistry, ws) ?? assistantPath;
      return {
        id: ws.id,
        path: mainDir,
        extraDirs: envRes?.extraDirs ?? [],
        title: '个人助理',
        isSandbox: false,
        isAssistant: true,
      };
    }
    throw new FleetServiceError('ASSISTANT_UNAVAILABLE', '当前环境不支持注册个人助理工作区');
  }

  async #ensureSandboxWorkspace(settings) {
    const sandboxPath = this.home.effectiveSandboxPath(settings);
    await mkdir(sandboxPath, { recursive: true });
    if (this.workspaceRegistry && typeof this.workspaceRegistry.create === 'function') {
      const ws = await this.workspaceRegistry.create(sandboxPath, 'fleet-sandbox');
      return {
        id: ws.id,
        path: resolveWorkspaceMainDir(this.workspaceRegistry, ws) ?? sandboxPath,
        title: ws.title || 'fleet-sandbox',
        isSandbox: true,
      };
    }
    throw new FleetServiceError('SANDBOX_UNAVAILABLE', '当前环境不支持注册统一沙箱工作区');
  }

  async resolveEffectiveRouterModel(settings = null, { catalog = undefined } = {}) {
    const cur = settings ?? await this.home.readSettings();
    const mr = cur.modelRouting ?? {};
    const mode = mr.routerModelMode === 'custom' ? 'custom' : 'auxiliary';
    if (mode === 'custom' && mr.routerModel?.provider && mr.routerModel?.model) {
      return {
        slot: mr.routerModel,
        source: 'custom',
        mode: 'custom',
      };
    }
    const cat = catalog !== undefined
      ? catalog
      : ((this.sessions && typeof this.sessions.modelCatalog === 'function')
        ? await this.sessions.modelCatalog().catch(() => null)
        : null);
    const aux = this.getAuxiliaryModel ? this.getAuxiliaryModel() : null;
    const fallbackSlot = (mr.routerModel?.provider && mr.routerModel?.model)
      ? mr.routerModel
      : (cat?.default?.provider && cat?.default?.model ? cat.default : null);
    const resolved = resolveAuxiliaryModelSlot({
      auxiliaryModel: aux,
      catalog: cat,
      fallbackSlot,
    });
    return {
      slot: resolved.slot,
      source: resolved.source,
      mode: 'auxiliary',
      auxiliaryMode: resolved.mode,
    };
  }

  #toRouterDirectoryEntries(userWorkspaces) {
    return (userWorkspaces ?? []).map((w) => ({
      id: w.id,
      title: w.title || path.basename(w.path || ''),
      dirName: baseNameOfPath(w.path),
      aliases: Array.isArray(w.routingAliases) ? w.routingAliases : [],
      topics: Array.isArray(w.routingTopics) ? w.routingTopics : [],
      routingProfile: String(w.routingProfile ?? '').replace(/\s+/g, ' ').trim().slice(0, 140),
    }));
  }

  #buildCandidateList(workspaces, ids) {
    const byId = new Map((workspaces ?? []).map((w) => [w.id, w]));
    const list = [];
    const seen = new Set();
    for (const id of ids) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (id === 'assistant' || id === 'sandbox') {
        if (seen.has('__assistant_added')) continue;
        seen.add('__assistant_added');
        list.push({
          workspaceId: 'assistant',
          workspaceName: '个人助理',
          routingProfile: '日常对话、跨项目整理与临时实验',
          isAssistant: true,
          isSandbox: false,
        });
      } else {
        const w = byId.get(id);
        if (!w) continue;
        list.push({
          workspaceId: w.id,
          workspaceName: w.title || baseNameOfPath(w.path),
          routingProfile: w.routingProfile ?? '',
          isAssistant: false,
          isSandbox: false,
        });
      }
    }
    if (!seen.has('__assistant_added')) {
      list.push({
        workspaceId: 'assistant',
        workspaceName: '个人助理',
        routingProfile: '日常对话、跨项目整理与临时实验',
        isAssistant: true,
        isSandbox: false,
      });
    }
    return list;
  }

  async routeIntent({
    text = '',
    timeoutMs = 8000,
    signal,
    skipCache = false,
    lockedWorkspaceId = null,
    lockedSandbox = false,
    lockedAssistant = false,
  } = {}) {
    const cleanText = String(text ?? '').trim();
    const settings = await this.home.readSettings();
    const mr = settings.modelRouting ?? {};
    const activeProfiles = listActiveProfiles(mr);
    const tieringActive = Boolean(mr.tieringEnabled && activeProfiles.length > 0);
    const routerEnabled = mr.routerEnabled !== false;

    const attachModelInfo = (res, { routedProfileId = null, routedTier = null } = {}) => {
      const isSandbox = res.kind === 'sandbox' || res.workspaceId === 'sandbox';
      const isAssistant = res.kind === 'assistant' || res.workspaceId === 'assistant';
      const targetWsId = (isSandbox || isAssistant) ? null : (res.workspaceId ?? null);
      const resolved = resolveEffectiveSessionModel({
        modelRouting: mr,
        targetWorkspaceId: targetWsId,
        isSandbox,
        isAssistant,
        assistantSettings: settings.assistant,
        routedProfileId: tieringActive ? routedProfileId : null,
        routedTier: tieringActive ? routedTier : null,
      });
      return {
        ...res,
        profileId: resolved.profileId,
        profileName: resolved.profileName,
        profileIcon: resolved.profileIcon,
        resolvedModel: resolved.slot,
        modelSource: resolved.source,
      };
    };

    if (!cleanText) {
      return attachModelInfo({
        kind: 'assistant',
        workspaceId: 'assistant',
        workspaceName: '个人助理',
        isPureNav: true,
        tier: null,
        confidence: 1,
        reason: '',
        source: 'name',
        matchReason: 'assistant',
      });
    }

    const userWorkspaces = await this.#listUserWorkspaces(settings);
    const adoptedWorkspaces = userWorkspaces.filter((w) => w.adopted);
    const routeScope = adoptedWorkspaces.length > 0 ? adoptedWorkspaces : userWorkspaces;
    const entries = this.#toRouterDirectoryEntries(routeScope);
    const entriesKey = JSON.stringify(entries);
    if (entriesKey !== this.#routerDirectoryKey) {
      this.#routerDirectoryEntries = entries;
      this.#routerDirectoryKey = entriesKey;
      this.#routeCache.clear();
    }

    const profilesSig = activeProfiles.map((p) => `${p.id}:${p.name}:${p.whenToUse}`).join('|');

    // 0. 已锁定目标（项目工作区或个人助理；旧 lockedSandbox/sandbox 静默转发至个人助理）
    const hasLockedTarget = lockedSandbox === true
      || lockedAssistant === true
      || (typeof lockedWorkspaceId === 'string' && lockedWorkspaceId.trim().length > 0);
    if (hasLockedTarget) {
      const isAssistantLocked = lockedAssistant === true
        || lockedSandbox === true
        || lockedWorkspaceId === 'assistant'
        || lockedWorkspaceId === 'sandbox';
      const lockedWs = !isAssistantLocked
        ? userWorkspaces.find((w) => w.id === lockedWorkspaceId)
        : null;
      const baseRes = isAssistantLocked || !lockedWs
        ? {
          kind: 'assistant',
          workspaceId: 'assistant',
          workspaceName: '个人助理',
          isPureNav: false,
          tier: null,
          confidence: 1,
          reason: '个人助理',
          source: 'locked',
          matchReason: 'assistant',
        }
        : {
          kind: 'workspace',
          workspace: lockedWs,
          workspaceId: lockedWs.id,
          workspaceName: lockedWs.title || baseNameOfPath(lockedWs.path),
          isPureNav: false,
          tier: null,
          confidence: 1,
          reason: '',
          source: 'locked',
          matchReason: 'explicit',
        };

      // 目标已有固定模型策略（项目固定模型/档案，或个人助理手动锁定 model/profile/dsh）→ 0ms 直接返回
      if (baseRes.kind === 'assistant') {
        const asstMode = settings.assistant?.model?.mode || 'auto';
        if (asstMode !== 'auto') {
          return attachModelInfo({ ...baseRes, reason: '个人助理固定模型' });
        }
      } else {
        const preResolved = resolveEffectiveSessionModel({
          modelRouting: mr,
          targetWorkspaceId: baseRes.workspaceId,
          isSandbox: false,
        });
        if (preResolved.source === 'workspace-model' || preResolved.source === 'workspace-profile') {
          return {
            ...baseRes,
            tier: preResolved.tier,
            profileId: preResolved.profileId,
            profileName: preResolved.profileName,
            profileIcon: preResolved.profileIcon,
            resolvedModel: preResolved.slot,
            modelSource: preResolved.source,
            reason: '工作区固定模型',
          };
        }
      }

      // 关闭路由或未启用档案自动选择或无可用档案 → 0ms 返回兜底默认
      if (!routerEnabled || !tieringActive) {
        return attachModelInfo({ ...baseRes, source: routerEnabled ? 'locked' : 'disabled' });
      }

      // 仅 1 个已激活档案 → 无需调模型判断，0ms 直接命中
      if (activeProfiles.length === 1) {
        const only = activeProfiles[0];
        return attachModelInfo(
          { ...baseRes, tier: PROFILE_TO_LEGACY_TIER[only.id] ?? null, reason: `唯一档案：${only.name}` },
          { routedProfileId: only.id },
        );
      }

      const llm = this.getLlm ? this.getLlm() : null;
      let routerErrMsg = null;
      let routerErrCode = null;
      let routerProviderCode = null;

      if (llm && typeof llm.prepareCall === 'function') {
        const resolvedRouter = await this.resolveEffectiveRouterModel(settings);
        const routeModel = resolvedRouter.slot;
        if (routeModel) {
          try {
            const profilesSnapshot = activeProfiles.slice();
            const cacheKey = `model-only:${routeModel.provider}/${routeModel.model}:${profilesSig}:${cleanText}`;
            const llmRes = await this.#routeCache.getOrRun(
              cacheKey,
              async () => {
                const examples = await this.#routeLog.recentCorrections(20).catch(() => []);
                const system = buildRouterSystemPrompt({
                  profiles: profilesSnapshot,
                  rules: settings.routingRules ?? [],
                  examples,
                  includeProfiles: true,
                  workspaceLocked: true,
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
                const parsed = parseRouterOutput(res.text, [], {
                  profiles: profilesSnapshot,
                  workspaceLocked: true,
                });
                if (!parsed || !parsed.profileId) {
                  const err = new Error('ROUTER_PARSE_FAILED: model output is not valid profile router JSON');
                  err.routerCode = 'ROUTER_PARSE_FAILED';
                  throw err;
                }
                return { ...parsed, latencyMs: res.latencyMs, provider: res.provider, model: res.model };
              },
              { skipCache },
            );

            this.#lastRouterDiagnostic = {
              at: this.now().toISOString(),
              ok: true,
              code: null,
              error: null,
              provider: llmRes.provider ?? routeModel.provider,
              model: llmRes.model ?? routeModel.model,
              latencyMs: llmRes.latencyMs ?? null,
            };

            return attachModelInfo({
              ...baseRes,
              tier: llmRes.tier ?? null,
              confidence: llmRes.confidence,
              reason: llmRes.reason,
              source: 'llm',
              latencyMs: llmRes.latencyMs,
              cached: Boolean(llmRes.cached),
            }, { routedProfileId: llmRes.profileId, routedTier: llmRes.tier });
          } catch (err) {
            if (signal?.aborted) throw err;
            routerErrMsg = String(err?.message ?? err);
            routerErrCode = typeof err?.routerCode === 'string'
              ? err.routerCode
              : (/LLM_TIMEOUT/i.test(routerErrMsg) ? 'LLM_TIMEOUT' : 'LLM_CALL_ERROR');
            routerProviderCode = typeof err?.providerCode === 'string' && err.providerCode ? err.providerCode : null;
            this.#lastRouterDiagnostic = {
              at: this.now().toISOString(),
              ok: false,
              code: routerErrCode,
              error: routerErrMsg,
              provider: routeModel.provider,
              model: routeModel.model,
              ...(routerProviderCode ? { providerCode: routerProviderCode } : {}),
              latencyMs: null,
            };
          }
        } else {
          routerErrMsg = 'no_router_model_configured';
          routerErrCode = 'NO_ROUTER_MODEL';
        }
      } else {
        routerErrMsg = 'llm_unavailable';
        routerErrCode = 'LLM_UNAVAILABLE';
      }

      return attachModelInfo({
        ...baseRes,
        source: 'fallback',
        routerDegraded: true,
        routerError: routerErrMsg ?? 'router_unavailable',
        routerErrorCode: routerErrCode ?? 'ROUTER_UNAVAILABLE',
        ...(routerProviderCode ? { routerProviderCode } : {}),
      });
    }

    const direct = resolveSmartRoute({
      text: cleanText,
      workspaces: userWorkspaces,
      forceSelect: false,
    });

    // 1. 瞬时直达：仅命中唯一名称/别名且纯导航时 0ms 直接返回，不调模型
    if (direct.kind === 'workspace' && direct.isPureNav === true) {
      const hit = direct.workspace;
      return attachModelInfo({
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
      });
    }

    // 2. 用户主动关闭 AI 路由：正常使用名称直配与沙箱兜底，不视作异常降级
    if (!routerEnabled) {
      if (direct.kind === 'workspace') {
        const hit = direct.workspace;
        return attachModelInfo({
          kind: 'workspace',
          workspace: hit,
          workspaceId: hit.id,
          workspaceName: hit.title || baseNameOfPath(hit.path),
          isPureNav: direct.isPureNav,
          tier: null,
          confidence: 0.9,
          reason: '命中工作区名称',
          source: 'disabled',
          matchReason: 'name',
        });
      }
      if (direct.kind === 'candidates') {
        return {
          kind: 'candidates',
          candidates: direct.candidates,
          source: 'disabled',
        };
      }
      return attachModelInfo({
        kind: 'assistant',
        workspaceId: 'assistant',
        workspaceName: '个人助理',
        isPureNav: false,
        tier: null,
        confidence: 1,
        reason: '',
        source: 'disabled',
        matchReason: 'assistant',
      });
    }

    // 3. 快速模型路由（数字编号清单 + 档案编号 + 容错解析 + 缓存 + single-flight）
    const llm = this.getLlm ? this.getLlm() : null;
    let routerErrMsg = null;
    let routerErrCode = null;
    let routerProviderCode = null;

    if (llm && typeof llm.prepareCall === 'function') {
      const resolvedRouter = await this.resolveEffectiveRouterModel(settings);
      const routeModel = resolvedRouter.slot;

      if (routeModel) {
        try {
          const byId = new Map(userWorkspaces.map((w) => [w.id, w]));
          // 快照编号目录与档案清单：闭包内 prompt 构建与 parse 必须用同一份数组，
          // 否则在飞的 8–10s 内目录或档案变更会错位路由。
          const directorySnapshot = this.#routerDirectoryEntries.slice();
          const profilesSnapshot = tieringActive ? activeProfiles.slice() : [];
          const cacheKey = `a:${routeModel.provider}/${routeModel.model}:${tieringActive ? profilesSig : 'n'}:${cleanText}`;
          const llmRes = await this.#routeCache.getOrRun(
            cacheKey,
            async () => {
              const examples = await this.#routeLog.recentCorrections(20).catch(() => []);
              const system = buildRouterSystemPrompt({
                directory: directorySnapshot,
                profiles: profilesSnapshot,
                rules: settings.routingRules ?? [],
                examples,
                includeProfiles: tieringActive,
                includeTier: tieringActive,
                includeAssistant: true,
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
              const parsed = parseRouterOutput(res.text, directorySnapshot, {
                profiles: profilesSnapshot,
                includeAssistant: true,
              });
              if (!parsed) {
                const err = new Error('ROUTER_PARSE_FAILED: model output is not valid router JSON');
                err.routerCode = 'ROUTER_PARSE_FAILED';
                throw err;
              }
              return { ...parsed, latencyMs: res.latencyMs, provider: res.provider, model: res.model };
            },
            { skipCache },
          );

          this.#lastRouterDiagnostic = {
            at: this.now().toISOString(),
            ok: true,
            code: null,
            error: null,
            provider: llmRes.provider ?? routeModel.provider,
            model: llmRes.model ?? routeModel.model,
            latencyMs: llmRes.latencyMs ?? null,
          };

          if (llmRes.confidence < 0.5 || llmRes.workspaceId === 'assistant' || llmRes.workspaceId === 'sandbox') {
            const isLow = llmRes.confidence < 0.5;
            return attachModelInfo({
              kind: 'assistant',
              workspaceId: 'assistant',
              workspaceName: '个人助理',
              isPureNav: !isLow && isStrictlyPureNavigation(cleanText, ['个人助理', '助理', 'assistant']),
              tier: tieringActive ? llmRes.tier : null,
              confidence: llmRes.confidence,
              reason: llmRes.reason,
              ...(isLow ? { lowConfidence: true } : {}),
              source: 'llm',
              matchReason: 'assistant',
              latencyMs: llmRes.latencyMs,
              cached: Boolean(llmRes.cached),
            }, { routedProfileId: llmRes.profileId, routedTier: llmRes.tier });
          }

          const hit = byId.get(llmRes.workspaceId);
          if (hit) {
            return attachModelInfo({
              kind: 'workspace',
              workspace: hit,
              workspaceId: hit.id,
              workspaceName: hit.title || baseNameOfPath(hit.path),
              isPureNav: isStrictlyPureNavigation(cleanText, workspaceCandidateNames(hit)),
              tier: tieringActive ? llmRes.tier : null,
              confidence: llmRes.confidence,
              reason: llmRes.reason,
              source: 'llm',
              matchReason: 'llm',
              latencyMs: llmRes.latencyMs,
              cached: Boolean(llmRes.cached),
            }, { routedProfileId: llmRes.profileId, routedTier: llmRes.tier });
          }
        } catch (err) {
          if (signal?.aborted) throw err;
          routerErrMsg = String(err?.message ?? err);
          routerErrCode = typeof err?.routerCode === 'string'
            ? err.routerCode
            : (/LLM_TIMEOUT/i.test(routerErrMsg) ? 'LLM_TIMEOUT' : 'LLM_CALL_ERROR');
          routerProviderCode = typeof err?.providerCode === 'string' && err.providerCode ? err.providerCode : null;
          this.#lastRouterDiagnostic = {
            at: this.now().toISOString(),
            ok: false,
            code: routerErrCode,
            error: routerErrMsg,
            provider: routeModel.provider,
            model: routeModel.model,
            ...(routerProviderCode ? { providerCode: routerProviderCode } : {}),
            latencyMs: null,
          };
        }
      } else {
        routerErrMsg = 'no_router_model_configured';
        routerErrCode = 'NO_ROUTER_MODEL';
      }
    } else {
      routerErrMsg = 'llm_unavailable';
      routerErrCode = 'LLM_UNAVAILABLE';
    }

    // 4. 模型不可用或失败时：命中名称退回名称直配；其余平滑进入沙箱（绝不阻塞报错）
    if (direct.kind === 'workspace') {
      const hit = direct.workspace;
      return attachModelInfo({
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
        routerDegraded: true,
        routerError: routerErrMsg,
        routerErrorCode: routerErrCode,
      });
    }
    if (direct.kind === 'candidates') {
      return {
        kind: 'candidates',
        candidates: direct.candidates,
        source: 'fallback',
        routerDegraded: true,
        routerError: routerErrMsg,
        routerErrorCode: routerErrCode,
      };
    }
    return attachModelInfo({
      kind: 'assistant',
      workspaceId: 'assistant',
      workspaceName: '个人助理',
      isPureNav: false,
      tier: null,
      confidence: 0,
      reason: '',
      source: 'fallback',
      matchReason: 'assistant',
      routerDegraded: true,
      routerError: routerErrMsg ?? 'router_unavailable',
      routerErrorCode: routerErrCode ?? 'ROUTER_UNAVAILABLE',
      ...(routerProviderCode ? { routerProviderCode } : {}),
    });
  }

  async getModelRoutingStatus() {
    const llm = this.getLlm ? this.getLlm() : null;
    const llmAvailable = Boolean(llm && typeof llm.prepareCall === 'function');
    const selectModelAvailable = Boolean(this.sessions && typeof this.sessions.selectModel === 'function');
    const catalog = (this.sessions && typeof this.sessions.modelCatalog === 'function')
      ? await this.sessions.modelCatalog().catch(() => null)
      : null;
    const settings = await this.home.readSettings();
    const resolvedRouter = await this.resolveEffectiveRouterModel(settings, { catalog });
    const auxiliaryAvailable = Boolean(this.getAuxiliaryModel && this.getAuxiliaryModel());
    return {
      ok: true,
      llmAvailable,
      selectModelAvailable,
      auxiliaryAvailable,
      catalog,
      modelRouting: settings.modelRouting,
      assistant: settings.assistant,
      routerModelMode: resolvedRouter.mode,
      resolvedRouterModel: resolvedRouter.slot,
      routerModelSource: resolvedRouter.source,
      effectiveRouterModel: resolvedRouter.slot,
      lastDiagnostic: this.#lastRouterDiagnostic,
      routingRules: settings.routingRules,
    };
  }

  async testModelRouting({ text, signal } = {}) {
    const sample = typeof text === 'string' && text.trim()
      ? text.trim()
      : '帮我查一下当前项目里的未提交改动并修一个小样式';
    const settings = await this.home.readSettings();
    const llm = this.getLlm ? this.getLlm() : null;
    const llmAvailable = Boolean(llm && typeof llm.prepareCall === 'function');
    const res = await this.routeIntent({
      text: sample,
      timeoutMs: 12000,
      signal,
      skipCache: true,
    });
    const ok = !res.routerDegraded && res.source !== 'fallback' && res.source !== 'disabled' && res.kind !== 'unavailable';
    const diagnosis = buildRouterDiagnosis({
      result: res,
      routerEnabled: settings.modelRouting?.routerEnabled !== false,
      llmAvailable,
    });
    return {
      ok,
      text: sample,
      result: res,
      diagnosis,
    };
  }

  async launchSession({
    text = '',
    workspaceId = null,
    useSandbox = false,
    useAssistant = false,
    botIds = [],
    expertBotIds = [],
    draftOnly = false,
    forceSelect = false,
    originSessionId = null,
    tier = null,
    profileId = null,
    model = null,
    routeSuggestion = null,
    preRouted = null,
  } = {}, { signal = null } = {}) {
    if (text !== undefined && text !== null && typeof text !== 'string') {
      throw new FleetServiceError('INVALID_INPUT', 'text must be a string');
    }
    this.touchUserActivity();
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
    const explicitProfileId = typeof profileId === 'string' && profileId.trim() ? profileId.trim() : null;
    const explicitModel = model !== undefined && model !== null ? normalizeModelSlot(model) : null;
    if (model !== undefined && model !== null && !explicitModel) {
      throw new FleetServiceError('INVALID_INPUT', 'model must contain non-empty provider and model');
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
    let targetCandidateNames = [];
    let isPureNav = false;
    let matchReason = 'explicit';
    const preRoutedFromRouter = !preRouted?.modelSource || preRouted.modelSource === 'router-profile';
    let routedTier = preRoutedFromRouter && typeof preRouted?.tier === 'string' ? preRouted.tier : null;
    let routedProfileId = preRoutedFromRouter && typeof preRouted?.profileId === 'string' && preRouted.profileId.trim()
      ? preRouted.profileId.trim()
      : null;
    let routerDegraded = false;
    let routerError = null;
    let routedSource = null;
    let routedLatencyMs = null;
    let routedErrorCode = null;
    let routedProviderCode = null;
    let workspaceExplicitlyLocked = false;

    // 二元模型：旧 useSandbox / workspaceId === 'sandbox' 一律静默转发至个人助理
    const forwardToAssistant = useAssistant === true
      || useSandbox === true
      || workspaceId === 'assistant'
      || workspaceId === 'sandbox';

    if (forwardToAssistant) {
      workspaceExplicitlyLocked = !preRouted;
      target = await this.#ensureAssistantWorkspace(settings);
      targetCandidateNames = ['个人助理', '助理', 'assistant'];
      await this.refreshAssistantBriefingCache().catch(() => {});
      isPureNav = cleanText.length === 0
        || (Boolean(preRouted?.isPureNav) && isStrictlyPureNavigation(cleanText, targetCandidateNames));
      matchReason = typeof preRouted?.matchReason === 'string' ? preRouted.matchReason : 'assistant';
      if (preRouted?.routerDegraded) {
        routerDegraded = true;
        routerError = preRouted.routerError ?? null;
        routedErrorCode = preRouted.routerErrorCode ?? null;
      }
      if (typeof preRouted?.source === 'string') routedSource = preRouted.source;
      if (Number.isFinite(preRouted?.latencyMs)) routedLatencyMs = preRouted.latencyMs;
    } else if (typeof workspaceId === 'string' && workspaceId.trim()) {
      workspaceExplicitlyLocked = !preRouted;
      const q = workspaceId.trim();
      const qNorm = normSlug(q);
      const hit = userWorkspaces.find((w) => w.id === q)
        ?? userWorkspaces.find((w) => String(w.title ?? '').toLowerCase() === q.toLowerCase())
        ?? userWorkspaces.find((w) => normSlug(w.title) === qNorm || normSlug(path.basename(w.path)) === qNorm);
      if (!hit) {
        throw new FleetServiceError('WORKSPACE_NOT_FOUND', `workspace not found: ${q}`);
      }
      target = { id: hit.id, path: hit.path, title: hit.title || path.basename(hit.path), isSandbox: false };
      targetCandidateNames = workspaceCandidateNames(hit);
      isPureNav = cleanText.length === 0
        || (preRouted?.isPureNav !== undefined
          ? (Boolean(preRouted.isPureNav) && isStrictlyPureNavigation(cleanText, targetCandidateNames))
          : detectPureNavigationIntent(cleanText, targetCandidateNames));
      matchReason = typeof preRouted?.matchReason === 'string' ? preRouted.matchReason : 'explicit';
      if (preRouted?.routerDegraded) {
        routerDegraded = true;
        routerError = preRouted.routerError ?? null;
        routedErrorCode = preRouted.routerErrorCode ?? null;
      }
      if (typeof preRouted?.source === 'string') routedSource = preRouted.source;
      if (Number.isFinite(preRouted?.latencyMs)) routedLatencyMs = preRouted.latencyMs;
    } else if (!cleanText) {
      target = await this.#ensureAssistantWorkspace(settings);
      await this.refreshAssistantBriefingCache().catch(() => {});
      isPureNav = true;
      matchReason = 'assistant';
    } else {
      const routed = await this.routeIntent({ text: cleanText, timeoutMs: 10000, signal });
      routedSource = routed.source ?? null;
      routedLatencyMs = Number.isFinite(routed.latencyMs) ? routed.latencyMs : null;
      routedErrorCode = routed.routerErrorCode ?? null;
      routedProviderCode = routed.routerProviderCode ?? null;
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
        if (!first || first.isAssistant || first.isSandbox || first.workspaceId === 'assistant' || first.workspaceId === 'sandbox') {
          target = await this.#ensureAssistantWorkspace(settings);
          await this.refreshAssistantBriefingCache().catch(() => {});
          matchReason = 'assistant';
        } else {
          const hit = userWorkspaces.find((w) => w.id === first.workspaceId);
          if (hit) {
            target = { id: hit.id, path: hit.path, title: hit.title || path.basename(hit.path), isSandbox: false };
            matchReason = routed.source === 'llm' ? 'llm' : 'name';
          } else {
            target = await this.#ensureAssistantWorkspace(settings);
            await this.refreshAssistantBriefingCache().catch(() => {});
            matchReason = 'assistant';
          }
        }
        routedTier = routed.modelSource === 'router-profile' ? (routed.tier ?? null) : null;
        routedProfileId = routed.modelSource === 'router-profile' ? (routed.profileId ?? null) : null;
      } else if (routed.kind === 'workspace') {
        const hit = routed.workspace;
        target = { id: hit.id, path: hit.path, title: hit.title || path.basename(hit.path), isSandbox: false };
        targetCandidateNames = workspaceCandidateNames(hit);
        isPureNav = Boolean(routed.isPureNav) && isStrictlyPureNavigation(cleanText, targetCandidateNames);
        matchReason = routed.matchReason;
        routedTier = routed.modelSource === 'router-profile' ? (routed.tier ?? null) : null;
        routedProfileId = routed.modelSource === 'router-profile' ? (routed.profileId ?? null) : null;
        if (routed.routerDegraded || routed.source === 'fallback') {
          routerDegraded = true;
          routerError = routed.routerError ?? null;
        }
      } else {
        target = await this.#ensureAssistantWorkspace(settings);
        targetCandidateNames = ['个人助理', '助理', 'assistant'];
        await this.refreshAssistantBriefingCache().catch(() => {});
        isPureNav = Boolean(routed.isPureNav) && isStrictlyPureNavigation(cleanText, targetCandidateNames);
        matchReason = routed.matchReason || 'assistant';
        routedTier = routed.modelSource === 'router-profile' ? (routed.tier ?? null) : null;
        routedProfileId = routed.modelSource === 'router-profile' ? (routed.profileId ?? null) : null;
        if (routed.routerDegraded || routed.source === 'fallback') {
          routerDegraded = true;
          routerError = routed.routerError ?? null;
        }
      }
    }

    // 2.5 目标已显式锁定时（含 mode==='auto' 的个人助理），自动补跑一次纯模型档案路由（优先复用缓存）
    const mr = settings.modelRouting ?? {};
    const activeProfiles = listActiveProfiles(mr);
    const assistantIsAuto = (settings.assistant?.model?.mode || 'auto') === 'auto';
    const shouldAutoPickProfile = Boolean(
      workspaceExplicitlyLocked
      && (!target.isAssistant || assistantIsAuto)
      && cleanText
      && !draftOnly
      && !(isPureNav && resolvedBots.length === 0)
      && !explicitModel
      && !explicitProfileId
      && !explicitTier
      && !routedProfileId
      && mr.routerEnabled !== false
      && mr.tieringEnabled === true
      && activeProfiles.length > 0,
    );
    if (shouldAutoPickProfile) {
      const preCheck = target.isAssistant
        ? { source: assistantIsAuto ? 'auto' : 'assistant-locked' }
        : resolveEffectiveSessionModel({
          modelRouting: mr,
          targetWorkspaceId: target.id,
          isSandbox: false,
        });
      if (preCheck.source !== 'workspace-model' && preCheck.source !== 'workspace-profile' && preCheck.source !== 'assistant-locked') {
        const modelRoute = await this.routeIntent({
          text: cleanText,
          timeoutMs: 8000,
          signal,
          lockedWorkspaceId: target.isAssistant ? null : target.id,
          lockedAssistant: Boolean(target.isAssistant),
        });
        routedProfileId = modelRoute.modelSource === 'router-profile' ? (modelRoute.profileId ?? null) : null;
        routedTier = modelRoute.modelSource === 'router-profile' ? (modelRoute.tier ?? null) : null;
        if (!routedSource && modelRoute.source) routedSource = modelRoute.source;
        if (routedLatencyMs == null && Number.isFinite(modelRoute.latencyMs)) routedLatencyMs = modelRoute.latencyMs;
        if (modelRoute.routerDegraded) {
          routerDegraded = true;
          routerError = modelRoute.routerError ?? routerError;
          routedErrorCode = modelRoute.routerErrorCode ?? routedErrorCode;
        }
      }
    }

    const resolvedModelInfo = resolveEffectiveSessionModel({
      modelRouting: mr,
      targetWorkspaceId: (target.isSandbox || target.isAssistant) ? null : target.id,
      isSandbox: Boolean(target.isSandbox),
      isAssistant: Boolean(target.isAssistant),
      assistantSettings: settings.assistant,
      explicitModel,
      explicitProfileId,
      explicitTier,
      routedProfileId,
      routedTier,
    });
    const effectiveTier = resolvedModelInfo.tier;
    const effectiveProfileId = resolvedModelInfo.profileId;

    const recordRouteDecision = async (finalTier, finalProfileId) => {
      if (!cleanText) return;
      const hasSuggestion = routeSuggestion && typeof routeSuggestion === 'object';
      if (!hasSuggestion && !routedSource) return;
      const finalWsId = target.isAssistant ? 'assistant' : (target.isSandbox ? 'sandbox' : target.id);
      const sugWsId = hasSuggestion && typeof routeSuggestion.workspaceId === 'string' ? routeSuggestion.workspaceId : null;
      const sugTier = hasSuggestion && typeof routeSuggestion.tier === 'string' ? routeSuggestion.tier : null;
      const sugProfileId = hasSuggestion && typeof routeSuggestion.profileId === 'string' ? routeSuggestion.profileId : null;
      const corrected = Boolean(
        hasSuggestion
        && (
          (sugWsId && sugWsId !== finalWsId)
          || (sugProfileId && finalProfileId && sugProfileId !== finalProfileId)
          || (sugTier && finalTier && sugTier !== finalTier)
        ),
      );
      await this.#routeLog.append({
        text: cleanText,
        suggested: hasSuggestion ? { workspaceId: sugWsId, tier: sugTier, profileId: sugProfileId } : null,
        final: { workspaceId: finalWsId, tier: finalTier, profileId: finalProfileId },
        corrected,
        textLen: cleanText.length,
        source: routedSource ?? matchReason,
        ...(routedLatencyMs != null ? { latencyMs: routedLatencyMs } : {}),
        ...(routedErrorCode ? { routerErrorCode: routedErrorCode } : {}),
        ...(routedProviderCode ? { routerProviderCode: routedProviderCode } : {}),
      }).catch(() => {});
    };

    // 3. 分支一：空白会话 / 仅预填草稿（不发废话消息；切入目标工作区后同步预设模型）
    // 终极防丢指令守卫：任何有实质任务文本的请求绝不允许被误判为纯导航丢弃
    const safePureNav = Boolean(isPureNav) && isStrictlyPureNavigation(cleanText, targetCandidateNames);
    const attachedBotsSummary = resolvedBots.map((b) => ({ id: b.id, name: b.name, kind: b.kind }));
    if (draftOnly === true || (safePureNav && resolvedBots.length === 0)) {
      const botNamesPrefix = resolvedBots.map((b) => `@${b.name}`).join(' ');
      const draftPrompt = draftOnly === true ? [botNamesPrefix, cleanText].filter(Boolean).join(' ') : '';
      await recordRouteDecision(effectiveTier, effectiveProfileId);
      const payload = {
        jumpId: newRequestId(),
        mode: 'blank',
        workspaceId: target.id,
        workspaceName: target.title,
        isSandbox: Boolean(target.isSandbox),
        isAssistant: Boolean(target.isAssistant),
        matchReason,
        tier: effectiveTier,
        profileId: effectiveProfileId,
        modelSource: resolvedModelInfo.source,
        model: resolvedModelInfo.slot ?? null,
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

    // 4. 分支二：创建干净原生会话 -> 按确定性优先级链局部锁定模型 -> 发送纯净用户消息
    const sessions = this.requireSessions();
    const created = await sessions.create({ workspaceId: target.id });
    const sessionTitle = (cleanText.split('\n')[0] || target.title).slice(0, 50);
    await sessions.rename({ sessionId: created.sessionId, title: sessionTitle }).catch(() => {});

    let selectedModel = null;
    let modelSelectError = null;
    const targetSlot = resolvedModelInfo.slot;
    const alreadyPresetKey = this.#presetBlankModels.get(created.sessionId) ?? null;
    const targetSlotKey = modelSlotKey(targetSlot);
    if (targetSlot && targetSlot.provider && targetSlot.model && typeof sessions.selectModel === 'function') {
      const cat = typeof sessions.modelCatalog === 'function'
        ? await sessions.modelCatalog().catch(() => null)
        : null;
      const def = cat?.default;
      const sameAsDefault = Boolean(
        def
        && def.provider === targetSlot.provider
        && def.model === targetSlot.model
        && (def.reasoningEffort ?? undefined) === (targetSlot.reasoningEffort ?? undefined),
      );
      const needsSelect = alreadyPresetKey ? alreadyPresetKey !== targetSlotKey : !sameAsDefault;
      if (needsSelect) {
        try {
          const selRes = await sessions.selectModel({
            sessionId: created.sessionId,
            provider: targetSlot.provider,
            model: targetSlot.model,
            ...(targetSlot.reasoningEffort ? { reasoningEffort: targetSlot.reasoningEffort } : {}),
          });
          selectedModel = selRes?.selected ?? {
            provider: targetSlot.provider,
            model: targetSlot.model,
            ...(targetSlot.reasoningEffort ? { reasoningEffort: targetSlot.reasoningEffort } : {}),
          };
        } catch (err) {
          modelSelectError = String(err?.message ?? err);
        }
      } else {
        selectedModel = alreadyPresetKey ? { ...targetSlot } : def;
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
    this.#presetBlankModels.delete(created.sessionId);

    await recordRouteDecision(effectiveTier, effectiveProfileId);

    const payload = {
      jumpId: newRequestId(),
      mode: 'session',
      sessionId: created.sessionId,
      workspaceId: target.id,
      workspaceName: target.title,
      title: sessionTitle,
      isSandbox: Boolean(target.isSandbox),
      isAssistant: Boolean(target.isAssistant),
      matchReason,
      tier: effectiveTier,
      profileId: effectiveProfileId,
      profileName: resolvedModelInfo.profileName,
      profileIcon: resolvedModelInfo.profileIcon,
      modelSource: resolvedModelInfo.source,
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

  async getPanorama({ includeGitRecent = false } = {}) {
    const home = await this.panelHome();
    const projectInputs = home.projects;
    const projects = new Array(projectInputs.length);

    const buildProjectEntry = async (p) => {
      let lastCommitAt = p.pulse?.lastCommitAt ?? null;
      const entry = {
        id: p.id,
        title: p.title,
        adopted: p.adopted,
        memoryEnabled: p.memoryEnabled,
        dirtyCount: p.pulse?.dirtyCount ?? null,
        lastCommitAt,
        runningCount: p.runningCount ?? 0,
        lastActivityMs: p.lastActivityMs ?? 0,
        nowDigest: p.nowDigest,
        latestSessionId: p.latestSessionId,
      };
      if (includeGitRecent === true && p.adopted && p.path) {
        const recent = await pulseOps.readWorkspaceGitRecent(p.path, {
          limit: 3,
          gitRunner: this.#pulseState.git,
        });
        const redactedCommits = [];
        for (const c of recent.commits ?? []) {
          redactedCommits.push({
            hash: c.hash,
            committedAt: c.committedAt,
            subject: await this.redactText(c.subject),
          });
        }
        if (!lastCommitAt && redactedCommits[0]?.committedAt) {
          lastCommitAt = redactedCommits[0].committedAt;
          entry.lastCommitAt = lastCommitAt;
        }
        entry.recentCommits = redactedCommits;
        entry.nowStaleAfterCommit = await pulseOps.inspectNowStaleAfterCommit(p.path, lastCommitAt);
      }
      return entry;
    };

    if (includeGitRecent === true && projectInputs.length > 0) {
      let cursor = 0;
      const concurrency = Math.min(2, projectInputs.length);
      const worker = async () => {
        while (cursor < projectInputs.length) {
          const idx = cursor;
          cursor += 1;
          projects[idx] = await buildProjectEntry(projectInputs[idx]);
        }
      };
      await Promise.all(Array.from({ length: concurrency }, worker));
    } else {
      for (let i = 0; i < projectInputs.length; i += 1) {
        projects[i] = await buildProjectEntry(projectInputs[i]);
      }
    }

    const personalMemoryRepo = home.personalMemoryRepo
      ?? await pulseOps.collectPersonalMemoryRepoPulse(this, this.#pulseState.git).catch(() => null);

    return {
      ok: true,
      activeSessions: home.activeSessions,
      projects,
      personalMemoryRepo,
      globalMemoryRoot: home.globalMemoryRoot,
      suggestions: home.suggestions,
      assistant: home.assistant,
      assistantWorkspacePath: home.assistantWorkspacePath,
    };
  }

  async readWorkspaceMemoryDoc({ workspaceId, doc = null, maxChars = 8192 } = {}) {
    if (typeof workspaceId !== 'string' || !workspaceId.trim()) {
      throw new FleetServiceError('INVALID_INPUT', 'workspaceId is required');
    }
    const q = workspaceId.trim();
    const cap = Math.min(Math.max(Number(maxChars) || 8192, 256), 24_000);
    const settings = await this.home.readSettings();
    const assistantPath = this.home.effectiveAssistantPath(settings);
    const assistantCanon = path.resolve(assistantPath);

    let wsPath = null;
    let wsIdOut = q;
    let wsName = q;
    let isAssistantTarget = q === 'assistant';

    if (!isAssistantTarget) {
      const discovered = await this.listDiscoveredWorkspaces();
      let ws = discovered.find((w) => w.id === q);
      if (!ws) {
        const byTitle = discovered.filter((w) => (w.title || '') === q);
        if (byTitle.length === 1) ws = byTitle[0];
        else if (byTitle.length > 1) {
          throw new FleetServiceError('INVALID_INPUT', `工作区名称「${q}」命中多个项目，请改用 workspaceId`);
        }
      }
      if (!ws) {
        throw new FleetServiceError('WORKSPACE_NOT_FOUND', `workspace not found: ${q}`);
      }
      if (ws.path && path.resolve(ws.path) === assistantCanon) {
        isAssistantTarget = true;
      } else {
        if (!ws.adopted) {
          throw new FleetServiceError('WORKSPACE_NOT_ADOPTED', `工作区「${ws.title || ws.id}」尚未接管，拒绝跨区读取其内部记忆`);
        }
        if (!ws.path || !existsSync(ws.path)) {
          throw new FleetServiceError('WORKSPACE_PATH_MISSING', `workspace path missing: ${ws.path}`);
        }
        wsPath = ws.path;
        wsIdOut = ws.id;
        wsName = ws.title || baseNameOfPath(ws.path);
      }
    }

    if (isAssistantTarget) {
      await this.home.ensureAssistantScaffold({
        agentsText: assistantAgentsDoc({
          assistantDir: assistantPath,
          globalMemoryRoot: this.home.effectiveGlobalMemoryRoot(settings),
          controlDir: this.controlRoot,
        }),
        seedDocs: assistantMemorySeedDocs(),
        version: ASSISTANT_AGENTS_DOC_VERSION,
        settings,
      });
      wsPath = assistantPath;
      wsIdOut = 'assistant';
      wsName = '个人助理';
    }

    const cleanDoc = typeof doc === 'string' ? doc.trim() : '';
    const wsReal = await stat(wsPath).then(() => wsPath).catch(() => wsPath);
    const listSubMd = async (subDir, max = 30) => {
      if (!existsSync(subDir)) return [];
      const entries = await readdir(subDir, { withFileTypes: true }).catch(() => []);
      return entries
        .filter((e) => e.isFile() && e.name.endsWith('.md'))
        .map((e) => e.name)
        .sort()
        .slice(0, max);
    };

    if (!cleanDoc) {
      const memDir = path.join(wsPath, '.memory');
      const files = [];
      let episodesFiles = [];
      let journalFiles = [];
      if (existsSync(memDir)) {
        const entries = await readdir(memDir, { withFileTypes: true }).catch(() => []);
        for (const ent of entries) {
          if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
          const st = await stat(path.join(memDir, ent.name)).catch(() => null);
          if (!st) continue;
          files.push({
            name: ent.name,
            bytes: st.size,
            updatedAt: st.mtime.toISOString(),
          });
        }
        files.sort((a, b) => a.name.localeCompare(b.name));
        episodesFiles = await listSubMd(path.join(memDir, 'episodes'), 30);
        journalFiles = await listSubMd(path.join(memDir, 'journal'), 20);
      }
      const nowDigest = await readWorkspaceNowDigest(wsPath).catch(() => null);

      let hasReadme = false;
      let readmeDigest = null;
      let packageSummary = null;
      let docsFiles = [];
      if (!isAssistantTarget && wsReal) {
        const rootEnts = await readdir(wsPath, { withFileTypes: true }).catch(() => []);
        const readmeEnt = rootEnts.find((e) => e.isFile() && e.name.toLowerCase() === 'readme.md');
        if (readmeEnt) {
          hasReadme = true;
          const rd = await readBotDirectoryDoc(wsPath, readmeEnt.name, { maxChars: 600, maxCap: 1200 }).catch(() => null);
          if (rd?.content) {
            readmeDigest = await this.redactText(rd.content, { maxChars: 600 });
          }
        }
        const pkgEnt = rootEnts.find((e) => e.isFile() && e.name === 'package.json');
        if (pkgEnt) {
          const pk = await readBotDirectoryDoc(wsPath, 'package.json', { maxChars: 8192, maxCap: 16384 }).catch(() => null);
          if (pk?.content) {
            try {
              const parsed = JSON.parse(pk.content);
              packageSummary = {
                name: typeof parsed.name === 'string' ? parsed.name : null,
                version: typeof parsed.version === 'string' ? parsed.version : null,
                description: typeof parsed.description === 'string' ? await this.redactText(parsed.description, { maxChars: 300 }) : null,
                scripts: parsed.scripts && typeof parsed.scripts === 'object' ? Object.keys(parsed.scripts).slice(0, 15) : [],
                dependencies: parsed.dependencies && typeof parsed.dependencies === 'object' ? Object.keys(parsed.dependencies).slice(0, 20) : [],
              };
            } catch { /* 非标准 JSON 跳过 */ }
          }
        }
        const docsDir = path.join(wsPath, 'docs');
        if (existsSync(docsDir)) {
          const walkDocs = async (dir, depth) => {
            if (docsFiles.length >= 20 || depth > 2) return;
            const ents = await readdir(dir, { withFileTypes: true }).catch(() => []);
            ents.sort((a, b) => a.name.localeCompare(b.name));
            for (const ent of ents) {
              if (docsFiles.length >= 20) break;
              if (ent.name.startsWith('.')) continue;
              const full = path.join(dir, ent.name);
              if (ent.isDirectory() && depth < 2) {
                await walkDocs(full, depth + 1);
              } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.md')) {
                docsFiles.push(`docs/${path.relative(docsDir, full).replace(/\\/g, '/')}`);
              }
            }
          };
          await walkDocs(docsDir, 1);
        }
      }

      return {
        ok: true,
        workspaceId: wsIdOut,
        workspaceName: wsName,
        doc: null,
        hasMemory: existsSync(memDir),
        hasAgentsMd: existsSync(path.join(wsPath, 'AGENTS.md')),
        files,
        episodesCount: episodesFiles.length,
        episodesFiles,
        ...(journalFiles.length > 0 ? { journalFiles } : {}),
        nowDigest,
        ...(!isAssistantTarget ? {
          hasReadme,
          readmeDigest,
          packageSummary,
          docsFiles,
        } : {}),
      };
    }

    if (cleanDoc.toLowerCase() === 'git-summary') {
      const rawSummary = await pulseOps.readWorkspaceGitSummary(wsPath, { gitRunner: this.#pulseState.git });
      const dirtyFiles = [];
      for (const line of rawSummary.dirtyFiles ?? []) {
        dirtyFiles.push(await this.redactText(line));
      }
      const commits = [];
      for (const c of rawSummary.commits ?? []) {
        commits.push({
          hash: c.hash,
          committedAt: c.committedAt,
          subject: await this.redactText(c.subject),
        });
      }
      return {
        ok: true,
        workspaceId: wsIdOut,
        workspaceName: wsName,
        doc: 'git-summary',
        summary: {
          ...rawSummary,
          dirtyFiles,
          commits,
        },
      };
    }

    const wrapRead = async (baseDir, relDoc, publicName) => {
      try {
        const res = await readBotDirectoryDoc(baseDir, relDoc, { maxChars: cap, maxCap: 24_000 });
        return {
          ok: true,
          workspaceId: wsIdOut,
          workspaceName: wsName,
          doc: publicName(res.doc),
          lines: res.lines,
          truncated: res.truncated,
          updatedAt: res.updatedAt ?? null,
          content: await this.redactText(res.content, { maxChars: cap + 256 }),
        };
      } catch (err) {
        if (err?.code === 'DOC_NOT_FOUND') throw new FleetServiceError('DOC_NOT_FOUND', err.message);
        if (err?.code === 'INVALID_INPUT') throw new FleetServiceError('INVALID_INPUT', err.message);
        throw err;
      }
    };

    const normClean = cleanDoc.replace(/^(\.\/)+/, '').replace(/\\/g, '/');
    if (normClean.includes('\0') || path.isAbsolute(normClean) || normClean.split('/').some((seg) => seg === '..' || seg === '.env' || seg.startsWith('.env.') || (isAssistantTarget && seg === 'scratch'))) {
      throw new FleetServiceError('INVALID_INPUT', `invalid or unsafe doc path: ${cleanDoc}`);
    }
    const upperClean = normClean.toUpperCase();
    if (upperClean === 'AGENTS.MD' || upperClean === 'CLAUDE.MD' || upperClean === 'README.MD') {
      const rootEnts = await readdir(wsPath, { withFileTypes: true }).catch(() => []);
      const hit = rootEnts.find((e) => e.name.toLowerCase() === normClean.toLowerCase());
      return wrapRead(wsPath, hit ? hit.name : normClean, (d) => d);
    }

    if (normClean === 'package.json') {
      const rawPkg = await wrapRead(wsPath, 'package.json', () => 'package.json');
      try {
        const parsed = JSON.parse(rawPkg.content);
        const safeObj = {
          name: parsed.name ?? null,
          version: parsed.version ?? null,
          description: parsed.description ?? null,
          type: parsed.type ?? null,
          main: parsed.main ?? null,
          engines: parsed.engines ?? null,
          scripts: parsed.scripts && typeof parsed.scripts === 'object' ? Object.keys(parsed.scripts) : [],
          dependencies: parsed.dependencies && typeof parsed.dependencies === 'object' ? Object.keys(parsed.dependencies) : [],
          devDependencies: parsed.devDependencies && typeof parsed.devDependencies === 'object' ? Object.keys(parsed.devDependencies) : [],
        };
        rawPkg.content = await this.redactText(JSON.stringify(safeObj, null, 2), { maxChars: cap });
      } catch { /* 非标准截断内容保留原脱敏文本 */ }
      return rawPkg;
    }

    if (normClean.toLowerCase().startsWith('docs/')) {
      const subDoc = normClean.slice('docs/'.length);
      if (!subDoc || !subDoc.toLowerCase().endsWith('.md')) {
        throw new FleetServiceError('INVALID_INPUT', 'docs/ only supports reading markdown files');
      }
      const docsDir = path.join(wsPath, 'docs');
      if (!existsSync(docsDir)) {
        throw new FleetServiceError('DOC_NOT_FOUND', `docs directory not found for ${wsName}`);
      }
      return wrapRead(docsDir, subDoc, (d) => `docs/${d}`);
    }

    const memDir = path.join(wsPath, '.memory');
    if (!existsSync(memDir)) {
      throw new FleetServiceError('DOC_NOT_FOUND', `.memory directory not found for ${wsName}`);
    }
    const rel = normClean.replace(/^\.memory\//i, '');
    if (!rel) {
      throw new FleetServiceError('INVALID_INPUT', `invalid doc path: ${cleanDoc}`);
    }
    return wrapRead(memDir, rel, (d) => `.memory/${d}`);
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
          .filter((s) => typeof s?.cwd === 'string' && s.origin !== 'subagent' && path.resolve(s.cwd) === controlRoot && !this.isInternalSession(s.sessionId))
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
    const canon = this.#canonicalControlRoot();
    const found = this.workspaceRegistry.list().find((w) => {
      const mainDir = resolveWorkspaceMainDir(this.workspaceRegistry, w);
      return Boolean(mainDir && path.resolve(mainDir) === canon);
    });
    return found?.id ?? null;
  }

  #rememberPresetBlankModel(sessionId, slot) {
    const key = modelSlotKey(slot);
    if (!sessionId || !key) return;
    if (this.#presetBlankModels.has(sessionId)) {
      this.#presetBlankModels.delete(sessionId);
    }
    this.#presetBlankModels.set(sessionId, key);
    if (this.#presetBlankModels.size > 200) {
      const oldest = this.#presetBlankModels.keys().next().value;
      if (oldest) this.#presetBlankModels.delete(oldest);
    }
  }

  #resolveWorkspaceForCwd(cwd, settings) {
    if (typeof cwd !== 'string' || !cwd.trim()) {
      return { workspaceId: null, isSandbox: false, isAssistant: false };
    }
    const normCwd = path.resolve(cwd.trim());
    const assistantPath = this.home.effectiveAssistantPath(settings);
    if (assistantPath && path.resolve(assistantPath) === normCwd) {
      return { workspaceId: null, isSandbox: false, isAssistant: true };
    }
    const sandboxPath = this.home.effectiveSandboxPath(settings);
    if (sandboxPath && path.resolve(sandboxPath) === normCwd) {
      return { workspaceId: null, isSandbox: true, isAssistant: false };
    }
    if (this.workspaceRegistry && typeof this.workspaceRegistry.list === 'function') {
      for (const ws of this.workspaceRegistry.list()) {
        const env = resolveWorkspaceEnvironment(this.workspaceRegistry, ws);
        if (env.allDirs.some((d) => path.resolve(d) === normCwd)) {
          return { workspaceId: ws.id, isSandbox: false, isAssistant: false };
        }
      }
    }
    return { workspaceId: null, isSandbox: false, isAssistant: false };
  }

  async handleAgentCreated({ agent, source } = {}) {
    this.touchUserActivity();
    try {
      if (agent?.id && this.#assistantDelegation?.isManagedReadonlyAgent(agent.id)) {
        try {
          if (typeof this.sessions?.setSandboxMode === 'function') {
            this.sessions.setSandboxMode(agent.id, 'read-only');
          } else if (typeof agent.session?.append === 'function') {
            agent.session.append('sandbox/mode', { mode: 'read-only' });
          }
          if (this.isReadonlyGuardInstalled()) {
            if (typeof this.sessions?.setApprovalPolicy === 'function') {
              this.sessions.setApprovalPolicy(agent.id, 'never');
            } else if (typeof agent.session?.append === 'function') {
              agent.session.append('approval/policy', { policy: 'never' });
            }
          }
        } catch { /* ignore */ }
        return { applied: false, reason: 'readonly-delegation' };
      }
      if (!agent?.id || !agent?.model || typeof agent.model.select !== 'function') {
        return { applied: false, reason: 'invalid-agent' };
      }
      if (source !== 'startup' && source !== 'resume') {
        return { applied: false, reason: 'ignored-source' };
      }
      const info = typeof this.sessions?.inspectBlankAgent === 'function'
        ? this.sessions.inspectBlankAgent(agent)
        : null;
      if (!info || info.origin === 'subagent' || info.isSeeded || !info.isBlank) {
        return { applied: false, reason: 'not-blank' };
      }
      if (info.recordedSelection !== null) {
        return { applied: false, reason: 'already-selected' };
      }
      const settings = await this.home.readSettings();
      const { workspaceId, isSandbox, isAssistant } = this.#resolveWorkspaceForCwd(info.cwd, settings);
      if (isAssistant) {
        const assistantPath = this.home.effectiveAssistantPath(settings);
        const globalMemoryRoot = this.home.effectiveGlobalMemoryRoot(settings);
        await this.home.ensureAssistantScaffold({
          agentsText: assistantAgentsDoc({
            assistantDir: assistantPath,
            globalMemoryRoot,
            controlDir: this.controlRoot,
          }),
          seedDocs: assistantMemorySeedDocs(),
          version: ASSISTANT_AGENTS_DOC_VERSION,
          settings,
        }).catch(() => {});
        if (this.workspaceRegistry && typeof this.workspaceRegistry.list === 'function') {
          const normAsst = path.resolve(assistantPath);
          const asstWs = this.workspaceRegistry.list().find((w) => {
            const mainDir = resolveWorkspaceMainDir(this.workspaceRegistry, w);
            return Boolean(mainDir && path.resolve(mainDir) === normAsst);
          }) ?? null;
          if (asstWs) {
            await this.#mountGlobalMemoryOnAssistant(asstWs, globalMemoryRoot);
          }
        }
        this.refreshAssistantBriefingCache().catch(() => {});
      }
      const resolved = resolveEffectiveSessionModel({
        modelRouting: settings.modelRouting,
        targetWorkspaceId: workspaceId,
        isSandbox,
        isAssistant,
        assistantSettings: settings.assistant,
      });
      if (!resolved.slot) {
        return { applied: false, reason: 'follow-dsh', modelSource: resolved.source };
      }
      if (typeof this.sessions?.applyModelToAgent === 'function') {
        await this.sessions.applyModelToAgent(agent, resolved.slot);
      } else if (typeof this.sessions?.selectModel === 'function') {
        await this.sessions.selectModel({ sessionId: agent.id, ...resolved.slot });
      } else {
        return { applied: false, reason: 'unavailable' };
      }
      this.#rememberPresetBlankModel(agent.id, resolved.slot);
      return {
        applied: true,
        sessionId: agent.id,
        model: resolved.slot,
        modelSource: resolved.source,
        profileId: resolved.profileId,
      };
    } catch {
      return { applied: false, reason: 'error' };
    }
  }

  async presetBlankSessionModel({
    sessionId,
    workspaceId = null,
    model = null,
    profileId = null,
    force = false,
  } = {}) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new FleetServiceError('INVALID_INPUT', 'sessionId is required');
    }
    const sid = sessionId.trim();
    const settings = await this.home.readSettings();

    const agent = typeof this.sessions?.getLiveAgent === 'function'
      ? this.sessions.getLiveAgent(sid)
      : null;
    let info = null;
    if (agent && typeof this.sessions?.inspectBlankAgent === 'function') {
      info = this.sessions.inspectBlankAgent(agent);
      if (info.origin === 'subagent' || info.isSeeded || !info.isBlank) {
        return { ok: true, applied: false, reason: 'not-blank', sessionId: sid };
      }
      if (force !== true && info.recordedSelection !== null) {
        const recordedKey = modelSlotKey(info.recordedSelection);
        const rememberedKey = this.#presetBlankModels.get(sid) ?? null;
        if (recordedKey !== rememberedKey) {
          return { ok: true, applied: false, reason: 'user-selected', sessionId: sid };
        }
      }
    } else if (typeof this.sessions?.isBlankSession === 'function') {
      const blank = await this.sessions.isBlankSession(sid).catch(() => false);
      if (!blank) {
        return { ok: true, applied: false, reason: 'not-blank', sessionId: sid };
      }
    }

    let targetWorkspaceId = null;
    let isSandbox = false;
    let isAssistant = false;
    const wsId = typeof workspaceId === 'string' && workspaceId.trim() ? workspaceId.trim() : null;
    const sandboxPath = this.home.effectiveSandboxPath(settings);
    const assistantPath = this.home.effectiveAssistantPath(settings);
    if (wsId === 'assistant') {
      isAssistant = true;
    } else if (wsId === 'sandbox') {
      isSandbox = true;
    } else if (wsId) {
      const wsEntry = typeof this.workspaceRegistry?.get === 'function'
        ? this.workspaceRegistry.get(wsId)
        : (typeof this.workspaceRegistry?.list === 'function'
          ? this.workspaceRegistry.list().find((w) => w?.id === wsId)
          : null);
      if (wsEntry?.path && assistantPath && path.resolve(wsEntry.path) === path.resolve(assistantPath)) {
        isAssistant = true;
      } else if (wsEntry?.path && sandboxPath && path.resolve(wsEntry.path) === path.resolve(sandboxPath)) {
        isSandbox = true;
      } else {
        targetWorkspaceId = wsId;
      }
    } else if (info?.cwd) {
      const byCwd = this.#resolveWorkspaceForCwd(info.cwd, settings);
      targetWorkspaceId = byCwd.workspaceId;
      isSandbox = byCwd.isSandbox;
      isAssistant = byCwd.isAssistant;
    } else if (typeof this.sessions?.get === 'function') {
      const row = await this.sessions.get(sid).catch(() => null);
      if (row?.cwd) {
        const byCwd = this.#resolveWorkspaceForCwd(row.cwd, settings);
        targetWorkspaceId = byCwd.workspaceId;
        isSandbox = byCwd.isSandbox;
        isAssistant = byCwd.isAssistant;
      }
    }

    const resolved = resolveEffectiveSessionModel({
      modelRouting: settings.modelRouting,
      targetWorkspaceId,
      isSandbox,
      isAssistant,
      assistantSettings: settings.assistant,
      explicitModel: model,
      explicitProfileId: profileId,
    });
    if (!resolved.slot) {
      return { ok: true, applied: false, reason: 'follow-dsh', sessionId: sid, modelSource: resolved.source };
    }

    if (info?.recordedSelection && modelSlotKey(info.recordedSelection) === modelSlotKey(resolved.slot)) {
      this.#rememberPresetBlankModel(sid, resolved.slot);
      return {
        ok: true,
        applied: false,
        reason: 'already-matched',
        sessionId: sid,
        model: resolved.slot,
        modelSource: resolved.source,
        profileId: resolved.profileId,
      };
    }

    if (!this.sessions || typeof this.sessions.selectModel !== 'function') {
      return { ok: true, applied: false, reason: 'unavailable', sessionId: sid };
    }
    try {
      const selRes = await this.sessions.selectModel({ sessionId: sid, ...resolved.slot });
      const finalSlot = selRes?.selected ?? resolved.slot;
      this.#rememberPresetBlankModel(sid, finalSlot);
      return {
        ok: true,
        applied: true,
        sessionId: sid,
        model: finalSlot,
        modelSource: resolved.source,
        profileId: resolved.profileId,
      };
    } catch (err) {
      return {
        ok: true,
        applied: false,
        reason: 'select-failed',
        sessionId: sid,
        error: String(err?.message ?? err),
      };
    }
  }

  async refreshRouterDirectoryCache() {
    try {
    const settings = await this.home.readSettings();
    this.#assistantRootCache = path.resolve(this.home.effectiveAssistantPath(settings));
    const userWorkspaces = await this.#listUserWorkspaces(settings);
    const assistantPath = this.home.effectiveAssistantPath(settings);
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

    const lines = ['[Fleet 路由名录（明确改项目去对应工作区，其余一切默认转交个人助理）]'];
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
    lines.push(`个人助理工作区：${assistantPath}（日常问答、跨项目整理、调研与临时脚本传 use_assistant: true；旧 use_sandbox: true 同样转发至此）`);
      this.#routerDirectoryCache = { text: lines.join('\n'), updatedAt: Date.now() };
      const routeScope = adopted.length > 0 ? userWorkspaces.filter((w) => w.adopted) : userWorkspaces;
      const entries = this.#toRouterDirectoryEntries(routeScope);
      const entriesKey = JSON.stringify(entries);
      if (entriesKey !== this.#routerDirectoryKey) {
        this.#routerDirectoryEntries = entries;
        this.#routerDirectoryKey = entriesKey;
        this.#routeCache.clear();
      }
      await this.refreshAssistantBriefingCache().catch(() => {});
    } catch { /* 静默 */ }
  }

  readRouterDirectorySection(context) {
    const cwd = context?.agent?.session?.header?.cwd;
    if (typeof cwd !== 'string' || cwd.length === 0) return '';
    const resolvedCwd = path.resolve(cwd);
    if (resolvedCwd !== this.#canonicalControlRoot()) return '';
    const sessionId = context?.agent?.session?.id;
    if (typeof sessionId === 'string' && this.isInternalSession(sessionId)) return '';
    return this.#routerDirectoryCache.text;
  }

  isAssistantCwd(cwd) {
    if (typeof cwd !== 'string' || cwd.length === 0) return false;
    const assistantRoot = this.#assistantRootCache ?? path.resolve(this.home.effectiveAssistantPath(null));
    return path.resolve(cwd) === assistantRoot;
  }

  async inspectAssistantColdStart(assistantPath = null) {
    return this.#assistantMemory.isColdStart(assistantPath);
  }

  async refreshAssistantBriefingCacheIfStale(maxAgeMs = 15_000) {
    if (Date.now() - (this.#assistantBriefingCache.updatedAt || 0) > maxAgeMs) {
      await this.refreshAssistantBriefingCache().catch(() => {});
    }
  }

  async refreshAssistantBriefingCache() {
    try {
      const settings = await this.home.readSettings();
      this.#assistantRootCache = path.resolve(this.home.effectiveAssistantPath(settings));
      const finalText = await this.#assistantMemory.buildSlimBriefing();
      this.#assistantBriefingCache = { text: finalText, updatedAt: Date.now() };
      return finalText;
    } catch {
      return this.#assistantBriefingCache.text;
    }
  }

  readAssistantMemory(opts = {}) {
    return this.#assistantMemory.read(opts);
  }

  writeAssistantMemory(opts = {}) {
    return this.#assistantMemory.write(opts);
  }

  forgetAssistantMemory(opts = {}) {
    return this.#assistantMemory.forget(opts);
  }

  async listForgottenAssistantMemory() {
    const data = await this.#assistantMemory.forgottenStore.list();
    return { ok: true, ...data };
  }

  async unforgetAssistantMemory({ id, kind = 'term', userConfirmed = false } = {}) {
    if (userConfirmed !== true) {
      throw new FleetServiceError('CONFIRMATION_REQUIRED', '解除遗忘屏蔽项需要 userConfirmed: true');
    }
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) {
      throw new FleetServiceError('INVALID_INPUT', 'id is required');
    }
    const store = this.#assistantMemory.forgottenStore;
    let removed = false;
    if (kind === 'session') {
      removed = await store.removeSessionId(cleanId);
    } else if (kind === 'term') {
      removed = await store.removeTerm(cleanId);
    } else {
      throw new FleetServiceError('INVALID_INPUT', 'kind must be term or session');
    }
    if (removed) {
      await this.#recallIndex.syncSources().catch(() => {});
    }
    const data = await store.list();
    return { ok: true, removed, ...data };
  }

  appendAssistantPausedIdeas(items, opts = {}) {
    return this.#assistantMemory.appendPausedIdeas(items, opts);
  }

  isReadonlyGuardInstalled() {
    return this.#readonlyGuardInstalled === true;
  }

  registerReadonlyBackgroundSession(sessionId, opts = {}) {
    return this.#assistantDelegation.registerReadonlySession(sessionId, opts);
  }

  unregisterReadonlyBackgroundSession(sessionId) {
    return this.#assistantDelegation.unregisterReadonlySession(sessionId);
  }

  checkReadonlyDelegationToolCall(exec) {
    return this.#assistantDelegation.checkReadonlyToolCall(exec);
  }

  isManagedReadonlyDelegationAgent(agentId) {
    return this.#assistantDelegation.isManagedReadonlyAgent(agentId);
  }

  delegateReadonlyTask(opts = {}) {
    const parentAgent = opts.parentAgent
      ?? (opts.sessionId && typeof this.sessions?.getLiveAgent === 'function' ? this.sessions.getLiveAgent(opts.sessionId) : null);
    return this.#assistantDelegation.delegate({ ...opts, parentAgent });
  }

  listAssistantDelegations() {
    return this.#assistantDelegation.listDelegations();
  }

  waitForAssistantDelegations() {
    return this.#assistantDelegation.waitForIdle();
  }

  disposeReadonlyDelegations() {
    return this.#assistantDelegation.disposeAll();
  }

  readAssistantBriefingSection(context) {
    const cwd = context?.agent?.session?.header?.cwd;
    if (typeof cwd !== 'string' || cwd.length === 0) return '';
    if (!this.isAssistantCwd(cwd)) return '';
    const sessionId = context?.agent?.session?.id;
    if (typeof sessionId === 'string' && this.isInternalSession(sessionId)) return '';
    return this.#assistantBriefingCache.text;
  }

  async getAssistantStatus() {
    const settings = await this.home.readSettings();
    const assistantPath = this.home.effectiveAssistantPath(settings);
    const isColdStart = await this.inspectAssistantColdStart(assistantPath);
    const state = await this.home.readAssistantState();
    const wsConsolidation = await this.home.readWorkspaceConsolidationState().catch(() => ({ workspaces: {} }));
    const pendingPrepCount = await countAssistantPendingPrepItems(assistantPath);
    return {
      ok: true,
      assistantPath,
      isColdStart,
      agentsVersion: settings.assistantAgentsVersion ?? null,
      agentsDocCurrent: ASSISTANT_AGENTS_DOC_VERSION,
      recall: settings.assistant?.recall ?? { includeSandbox: true },
      proactivity: settings.assistant?.proactivity ?? { enabled: false },
      memoryAutomation: settings.memoryAutomation ?? null,
      presets: MEMORY_AUTOMATION_PRESETS,
      pendingPrepCount,
      state,
      workspaceConsolidation: wsConsolidation.workspaces ?? {},
    };
  }

  async recallAssistantMemory({
    mode = null,
    query = null,
    sessionId = null,
    scopes = null,
    workspaceId = null,
    days = null,
    aroundSeq = null,
    maxTurns = 16,
    maxChars = 12000,
    limit = 10,
    advanceCursor = false,
    callerSessionId = null,
  } = {}) {
    this.touchUserActivity();
    const resolvedMode = typeof mode === 'string' && mode.trim()
      ? mode.trim()
      : (typeof sessionId === 'string' && sessionId.trim() ? 'read_session' : 'search');

    if (resolvedMode === 'read_session') {
      const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
      if (!sid) {
        throw new FleetServiceError('INVALID_INPUT', 'sessionId is required for read_session');
      }
      const sessions = this.requireSessions();
      const settings = await this.home.readSettings();
      const assistantCanon = path.resolve(this.home.effectiveAssistantPath(settings));
      const sandboxCanon = path.resolve(this.home.effectiveSandboxPath(settings));
      const expertsRoot = path.resolve(this.home.effectiveGlobalMemoryRoot(settings), 'experts');
      const includeSandbox = settings.assistant?.recall?.includeSandbox !== false;

      const discovered = await this.listDiscoveredWorkspaces();
      const allowedCwdMeta = new Map();
      allowedCwdMeta.set(assistantCanon, { workspaceId: 'assistant', workspaceName: '个人助理' });
      if (includeSandbox) {
        allowedCwdMeta.set(sandboxCanon, { workspaceId: 'sandbox', workspaceName: 'fleet-sandbox' });
      }
      for (const ws of discovered) {
        if (ws.adopted && ws.path) {
          const info = {
            workspaceId: ws.id,
            workspaceName: ws.title || path.basename(ws.path),
          };
          allowedCwdMeta.set(path.resolve(ws.path), info);
          for (const extra of ws.extraDirs ?? []) {
            if (extra) allowedCwdMeta.set(path.resolve(extra), info);
          }
        }
      }
      for (const bot of await this.home.listBots().catch(() => [])) {
        if (bot.kind === 'expert' && bot.workspacePath) {
          const bDir = path.resolve(bot.workspacePath);
          if (bDir.startsWith(expertsRoot + path.sep)) {
            allowedCwdMeta.set(bDir, { workspaceId: `bot:${bot.id}`, workspaceName: `@${bot.name}` });
          }
        }
      }

      let meta = null;
      if (typeof sessions.listSessionsForRecall === 'function') {
        const all = await sessions.listSessionsForRecall().catch(() => []);
        meta = all.find((x) => x.sessionId === sid) ?? null;
      }
      if (!meta && typeof sessions.get === 'function') {
        meta = await sessions.get(sid).catch(() => null);
      }
      let turnData = null;
      let rawCwd = meta?.cwd ?? null;
      if (!rawCwd) {
        turnData = await sessions.readSessionTurns(sid, { aroundSeq, maxTurns, maxChars }).catch(() => null);
        rawCwd = turnData?.cwd ?? null;
      }
      if (!rawCwd) {
        throw new FleetServiceError('SESSION_NOT_FOUND', `session not found: ${sid}`);
      }
      const wsMeta = allowedCwdMeta.get(path.resolve(rawCwd));
      if (!wsMeta) {
        throw new FleetServiceError('WORKSPACE_NOT_ADOPTED', '该会话所属工作区尚未接管，拒绝跨区读取历史对话');
      }

      const forgottenStore = this.#assistantMemory.forgottenStore;
      const forgottenSnap = await forgottenStore.load().catch(() => null);
      if (forgottenSnap && forgottenStore.isSessionForgottenSync(sid, forgottenSnap)) {
        throw new FleetServiceError('SESSION_NOT_FOUND', `session has been forgotten: ${sid}`);
      }

      const finalTurns = turnData ?? await sessions.readSessionTurns(sid, { aroundSeq, maxTurns, maxChars });
      const redactedTurns = [];
      for (const item of finalTurns.turns ?? []) {
        const filtered = forgottenSnap ? forgottenStore.filterLinesSync(item.text, forgottenSnap) : item.text;
        if (!filtered.trim()) continue;
        redactedTurns.push({
          ...item,
          text: await this.redactText(filtered),
        });
      }
      return {
        ok: true,
        mode: 'read_session',
        sessionId: sid,
        workspaceId: wsMeta.workspaceId,
        workspaceName: wsMeta.workspaceName,
        title: finalTurns.title ? await this.redactText(finalTurns.title) : null,
        totalTurns: finalTurns.totalTurns ?? redactedTurns.length,
        truncated: Boolean(finalTurns.truncated),
        turns: redactedTurns,
      };
    }

    if (resolvedMode === 'bootstrap_digest') {
      const digest = await this.#recallIndex.buildBootstrapDigest({ days: days ?? 30 });
      if (advanceCursor === true) {
        const cur = await this.home.readAssistantState();
        await this.home.writeAssistantState({
          lastBootstrapAt: this.now().toISOString(),
          lastProcessedSessionAt: Math.max(cur.lastProcessedSessionAt, digest.maxSessionUpdatedAtMs || 0),
        });
        this.refreshAssistantBriefingCache().catch(() => {});
      }
      return digest;
    }

    if (resolvedMode === 'user_signals_since_cursor') {
      const state = await this.home.readAssistantState();
      const res = await this.#recallIndex.buildUserSignalsSinceCursor({
        cursorMs: state.lastProcessedSessionAt,
        limit: limit ?? 25,
        excludeSessionId: callerSessionId,
      });
      if (advanceCursor === true && res.maxUpdatedAtMs > state.lastProcessedSessionAt) {
        await this.home.writeAssistantState({ lastProcessedSessionAt: res.maxUpdatedAtMs });
        this.refreshAssistantBriefingCache().catch(() => {});
      }
      return res;
    }

    if (resolvedMode === 'search') {
      const cleanQuery = typeof query === 'string' ? query.trim() : '';
      if (!cleanQuery) {
        throw new FleetServiceError('INVALID_INPUT', 'query is required for recall search');
      }
      return this.#recallIndex.search({ query: cleanQuery, scopes, workspaceId, days, limit });
    }

    throw new FleetServiceError('INVALID_INPUT', `unsupported recall mode: ${resolvedMode}`);
  }

  async runAssistantDream(opts = {}) {
    return this.#assistantDreamer.runTick(opts);
  }

  async getAssistantDreamPrompts() {
    const settings = await this.home.readSettings();
    const assistantDir = this.home.effectiveAssistantPath(settings);
    const {
      customMemoryPrompt,
      customAgentTaskPrompt,
      customMemoryPath,
      customAgentTaskPath,
    } = await readCustomDreamPrompts(assistantDir);
    return {
      standardSystemPrompt: STANDARD_DREAM_SYSTEM_PROMPT,
      customMemoryPrompt,
      customAgentTaskPrompt,
      customMemoryPath,
      customAgentTaskPath,
      maxCustomMemoryChars: DREAM_CUSTOM_MAX_CHARS,
      maxCustomAgentTaskChars: DREAM_AGENT_TASK_MAX_CHARS,
    };
  }

  async saveAssistantDreamPrompts({ customMemoryPrompt, customAgentTaskPrompt } = {}) {
    if (customMemoryPrompt !== undefined && typeof customMemoryPrompt !== 'string') {
      throw new FleetServiceError('INVALID_INPUT', 'customMemoryPrompt must be a string');
    }
    if (customAgentTaskPrompt !== undefined && typeof customAgentTaskPrompt !== 'string') {
      throw new FleetServiceError('INVALID_INPUT', 'customAgentTaskPrompt must be a string');
    }
    if (typeof customMemoryPrompt === 'string') {
      if (customMemoryPrompt.length > DREAM_CUSTOM_MAX_CHARS) {
        throw new FleetServiceError('INVALID_INPUT', `customMemoryPrompt exceeds ${DREAM_CUSTOM_MAX_CHARS} characters`);
      }
      if (detectSecret(customMemoryPrompt)) {
        throw new FleetServiceError('SECRET_DETECTED', 'Refused to save customMemoryPrompt: suspected secret or token detected');
      }
    }
    if (typeof customAgentTaskPrompt === 'string') {
      if (customAgentTaskPrompt.length > DREAM_AGENT_TASK_MAX_CHARS) {
        throw new FleetServiceError('INVALID_INPUT', `customAgentTaskPrompt exceeds ${DREAM_AGENT_TASK_MAX_CHARS} characters`);
      }
      if (detectSecret(customAgentTaskPrompt)) {
        throw new FleetServiceError('SECRET_DETECTED', 'Refused to save customAgentTaskPrompt: suspected secret or token detected');
      }
    }

    const settings = await this.home.readSettings();
    const assistantDir = this.home.effectiveAssistantPath(settings);
    const memDir = path.join(assistantDir, '.memory');
    await mkdir(memDir, { recursive: true });

    const writeOrRemove = async (filename, value) => {
      if (value === undefined) return;
      const targetPath = path.join(memDir, filename);
      const normalized = value.replace(/\r\n/g, '\n');
      if (!normalized.trim()) {
        if (existsSync(targetPath)) {
          await rm(targetPath, { force: true });
        }
        return;
      }
      const content = normalized.endsWith('\n') ? normalized : `${normalized}\n`;
      await atomicWriteAbs(targetPath, content);
    };

    await writeOrRemove(DREAM_CUSTOM_FILENAME, customMemoryPrompt);
    await writeOrRemove(DREAM_AGENT_TASK_FILENAME, customAgentTaskPrompt);

    return {
      ok: true,
      ...(await this.getAssistantDreamPrompts()),
    };
  }

  async runSmartGitSync(opts = {}) {
    return this.#assistantDreamer.runSmartGitSyncTick(opts);
  }

  async rollbackMemoryConsolidation({ target = 'workspace', workspaceId = null, commitHash = null, backupId = null, gitRunner } = {}) {
    const settings = await this.home.readSettings();
    const prefix = settings.memoryAutomation?.gitSync?.commitMessagePrefix || 'chore(memory):';
    if (target === 'personal') {
      const globalMemoryRoot = this.home.effectiveGlobalMemoryRoot(settings);
      const res = await rollbackGitMemoryCommit(globalMemoryRoot, {
        commitHash,
        allowedPrefix: prefix,
        ...(gitRunner ? { gitRunner } : {}),
      });
      if (!res.ok) {
        throw new FleetServiceError('INVALID_INPUT', res.message || res.code || 'rollback failed');
      }
      await this.refreshAssistantBriefingCache().catch(() => {});
      await this.#recallIndex.syncSources().catch(() => {});
      return { ok: true, target: 'personal', ...res };
    }

    const wsId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
    if (!wsId) {
      throw new FleetServiceError('INVALID_INPUT', 'workspaceId is required for workspace memory rollback');
    }
    const discovered = await this.listDiscoveredWorkspaces();
    const ws = discovered.find((w) => w.id === wsId);
    if (!ws || !ws.path) {
      throw new FleetServiceError('WORKSPACE_NOT_FOUND', `workspace not found: ${wsId}`);
    }
    const res = await this.#assistantDreamer.workspaceDreamer.rollbackWorkspaceConsolidation({
      workspaceId: ws.id,
      workspacePath: ws.path,
      commitHash,
      backupId,
      commitMessagePrefix: prefix,
      ...(gitRunner ? { gitRunner } : {}),
    });
    if (!res.ok) {
      throw new FleetServiceError('INVALID_INPUT', res.message || res.code || 'rollback failed');
    }
    await this.#recallIndex.syncSources().catch(() => {});
    return { ok: true, target: 'workspace', workspaceId: ws.id, ...res };
  }

  async runAssistantInboxPrep(opts = {}) {
    return this.#assistantDreamer.runInboxPrepTick(opts);
  }

  async listAssistantNotifications(opts = {}) {
    return this.#assistantNotifier.listNotifications(opts);
  }

  async scanAssistantDueReminders(opts = {}) {
    return this.#assistantNotifier.scanDueItems(opts);
  }

  async actOnAssistantNotification(opts = {}) {
    return this.#assistantNotifier.actOnNotification(opts);
  }

  async sendAssistantTestNotification(opts = {}) {
    return this.#assistantNotifier.sendTestNotification(opts);
  }

  startAssistantBackgroundLoop({ intervalMs = 10 * 60 * 1000 } = {}) {
    this.stopAssistantBackgroundLoop();
    const ms = Math.max(10_000, Number(intervalMs) || 10 * 60 * 1000);
    // 独立 0-Token 到期巡检：不受 dream 的 no_delta 与冷却限制，确保有期限事项必触达
    this.#assistantNotifier.scanDueItems({ trigger: 'auto' }).catch(() => {});
    const timer = setInterval(() => {
      this.#assistantNotifier.scanDueItems({ trigger: 'auto' }).catch(() => {});
      this.runAssistantDream({ force: false, trigger: 'auto' }).catch(() => {});
    }, ms);
    if (typeof timer.unref === 'function') timer.unref();
    this.#assistantBgTimer = timer;
    return timer;
  }

  stopAssistantBackgroundLoop() {
    if (this.#assistantBgTimer) {
      clearInterval(this.#assistantBgTimer);
      this.#assistantBgTimer = null;
    }
  }

  async closeRecallIndex() {
    this.stopAssistantBackgroundLoop();
    await this.#recallIndex.close();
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
      try {
        const seed = JSON.parse(redactionRulesSeed());
        this.redactionCache = new RedactionRules(seed?.rules ?? []);
      } catch {
        this.redactionCache = new RedactionRules([]);
      }
    }
    return this.redactionCache;
  }

  async redactText(text, opts) {
    return (await this.#redaction()).apply(text, opts);
  }

  async writeDispatchReceipt(requestId, receipt) {
    const dir = path.join(this.controlRoot, '.fleet', 'operations');
    await mkdir(dir, { recursive: true });
    const safeId = String(requestId).replace(/[^A-Za-z0-9._-]/g, '_');
    await atomicWriteAbs(path.join(dir, `op-${safeId}.json`), `${canonicalize(receipt)}\n`);
  }
}
