// LLM-based workspace & tier router helper (zero runtime dependencies).

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const TIERS = Object.freeze(['fast', 'standard', 'deep']);
const LOW_EFFORT_ORDER = ['none', 'minimal', 'low'];
const ROUTE_CACHE_MAX = 50;
const ROUTE_CACHE_TTL_MS = 10 * 60 * 1000;
const ROUTE_LOG_MAX_LINES = 1000;
const ROUTE_LOG_KEEP_LINES = 500;

/**
 * Lazily resolve the optional Cordis `llm` service via ctx.reflect.get.
 */
export function resolveLlm(ctx) {
  let llm = null;
  try {
    llm = typeof ctx?.reflect?.get === 'function' ? ctx.reflect.get('llm') : null;
  } catch {
    llm = null;
  }
  return llm && typeof llm.prepareCall === 'function' ? llm : null;
}

/**
 * Pick the lowest non-heavy reasoning effort supported by the model,
 * falling back to efforts[0] (least effort per DSH spec).
 */
function pickLowReasoningEffort(model) {
  const efforts = model?.reasoning?.efforts;
  if (!Array.isArray(efforts) || efforts.length === 0) return undefined;
  for (const target of LOW_EFFORT_ORDER) {
    const found = efforts.find((e) => e?.id === target);
    if (found?.id) return found.id;
  }
  const first = efforts[0];
  return typeof first === 'string' ? first : first?.id;
}

function extractFirstJsonObject(text) {
  const s = String(text ?? '');
  const start = s.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let escape = false;
  for (let i = start; i < s.length; i += 1) {
    const ch = s[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === '\\' && inStr) {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inStr = !inStr;
      continue;
    }
    if (inStr) continue;
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return s.slice(start, i + 1);
      }
    }
  }
  return null;
}

function hasCompleteJsonObject(text) {
  const raw = extractFirstJsonObject(text);
  if (!raw) return false;
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
}

/**
 * Normalize DSH ModelCatalog (official fields: group.id / model.id) into a unified shape.
 */
export function normalizeModelCatalog(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const groups = Array.isArray(raw.groups)
    ? raw.groups.map((g) => {
      const provider = g.id ?? g.provider ?? '';
      return {
        provider,
        name: g.name ?? provider,
        models: Array.isArray(g.models)
          ? g.models.map((m) => {
            const model = m.id ?? m.model ?? '';
            const rawEfforts = Array.isArray(m.reasoning?.efforts)
              ? m.reasoning.efforts
              : (Array.isArray(m.efforts) ? m.efforts : []);
            const efforts = rawEfforts
              .map((e) => (typeof e === 'string' ? e : e?.id))
              .filter((e) => typeof e === 'string' && e.length > 0);
            return {
              model,
              name: m.name ?? model,
              efforts,
              defaultEffort: m.reasoning?.defaultEffort ?? m.defaultEffort ?? null,
            };
          }).filter((m) => m.model)
          : [],
      };
    }).filter((g) => g.provider && g.models.length > 0)
    : [];

  return {
    default: raw.default && raw.default.provider && raw.default.model
      ? {
        provider: raw.default.provider,
        model: raw.default.model,
        ...(raw.default.reasoningEffort ? { reasoningEffort: raw.default.reasoningEffort } : {}),
      }
      : null,
    routableProviders: Array.isArray(raw.routableProviders) ? raw.routableProviders.slice() : groups.map((g) => g.provider),
    groups,
    failures: Array.isArray(raw.failures) ? raw.failures : [],
  };
}

/**
 * Invoke a single fast router call via DSH `llm.prepareCall` + `call.stream`.
 */
export async function callRouterModel(llm, {
  provider,
  model,
  system,
  input,
  maxTokens = 1024,
  timeoutMs = 10000,
  signal: externalSignal,
} = {}) {
  if (!llm || typeof llm.prepareCall !== 'function') {
    const err = new Error('LLM_UNAVAILABLE: llm service is not available');
    err.routerCode = 'LLM_UNAVAILABLE';
    throw err;
  }
  if (!provider || !model) {
    const err = new Error('LLM_ROUTE_MISSING: provider and model are required');
    err.routerCode = 'LLM_ROUTE_MISSING';
    throw err;
  }

  const ac = new AbortController();
  let timedOut = false;
  const timer = timeoutMs > 0
    ? setTimeout(() => {
      timedOut = true;
      const err = new Error(`LLM_TIMEOUT after ${timeoutMs}ms`);
      err.routerCode = 'LLM_TIMEOUT';
      ac.abort(err);
    }, timeoutMs)
    : null;

  const onExternalAbort = () => {
    const reason = externalSignal?.reason;
    // 统一打 routerCode：single-flight 场景下，preview 被 abort 时共享同一 promise 的
    // launch 侧也会收到 reject；无 routerCode 会被误分类成 LLM_CALL_ERROR 而不必要降级沙箱。
    const err = reason instanceof Error ? reason : new Error('LLM_ABORTED');
    if (typeof err.routerCode !== 'string' || !err.routerCode) err.routerCode = 'LLM_ABORTED';
    ac.abort(err);
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      if (timer) clearTimeout(timer);
      throw externalSignal.reason ?? new Error('LLM_ABORTED');
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const started = Date.now();
  try {
    const prepareReq = {
      provider,
      model,
      ...(maxTokens != null && Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0
        ? { maxTokens: Number(maxTokens) }
        : {}),
    };
    const call = await llm.prepareCall(
      prepareReq,
      ac.signal,
      (controls, resolvedModel) => {
        const lowEffort = pickLowReasoningEffort(resolvedModel);
        if (lowEffort !== undefined) {
          return { ...controls, reasoningEffort: lowEffort };
        }
        return controls;
      },
    );

    const options = {
      ...call.config,
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: String(input ?? '') }],
        },
      ],
      ...(typeof system === 'string' && system ? { system } : {}),
      signal: ac.signal,
    };

    let text = '';
    let reasoningChars = 0;
    let finishReason = null;
    for await (const chunk of call.stream(options)) {
      if (ac.signal.aborted) {
        throw ac.signal.reason ?? new Error('LLM_ABORTED');
      }
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
        text += chunk.text;
      } else if (chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string') {
        reasoningChars += chunk.text.length;
      } else if (chunk?.type === 'finish') {
        finishReason = chunk.reason ?? null;
      }
    }
    if (ac.signal.aborted) {
      throw ac.signal.reason ?? new Error('LLM_ABORTED');
    }

    if (finishReason && finishReason.kind !== 'stop') {
      if (!(finishReason.kind === 'max-tokens' && hasCompleteJsonObject(text))) {
        if (finishReason.kind === 'max-tokens' && reasoningChars > 0 && text.trim().length === 0) {
          const err = new Error(`LLM_MAX_TOKENS_REASONING (LLM_FINISH_MAX-TOKENS): 思考过程耗尽了输出额度（${reasoningChars} 字符），未能输出 JSON`);
          err.routerCode = 'LLM_MAX_TOKENS_REASONING';
          throw err;
        }
        // kind 可能缺失（宿主只给 failure 或 message）：标签与 routerCode 都需可读降级。
        const kindLabel = typeof finishReason.kind === 'string' && finishReason.kind
          ? finishReason.kind
          : 'unknown';
        const failure = finishReason.failure;
        const failureCode = typeof failure?.code === 'string' && failure.code ? failure.code : null;
        const failureMsg = typeof failure?.message === 'string' && failure.message ? failure.message : null;
        // 多个来源的 message/code 全部拼接保留，避免 failureCode 短路吞掉宿主 finishReason.message。
        const detailParts = [];
        if (failureCode) detailParts.push(failureCode);
        if (failureMsg && !detailParts.includes(failureMsg)) detailParts.push(failureMsg);
        for (const extra of [finishReason.message, finishReason.code]) {
          if (typeof extra === 'string' && extra && !detailParts.includes(extra)) detailParts.push(extra);
        }
        if (detailParts.length === 0) detailParts.push(kindLabel);
        const detail = detailParts.join(': ');
        const codeLabel = String(kindLabel).toUpperCase();
        const err = new Error(`LLM_FINISH_${codeLabel}: ${detail}`);
        err.routerCode = `LLM_FINISH_${codeLabel.replace(/[^A-Z0-9]+/g, '_')}`;
        if (failureCode) err.providerCode = failureCode;
        throw err;
      }
    }

    return {
      text,
      latencyMs: Date.now() - started,
      reasoningChars,
      provider: call.config?.provider ?? provider,
      model: call.config?.model ?? model,
      reasoningEffort: call.config?.reasoningEffort,
    };
  } catch (err) {
    if (timedOut) {
      const timeoutErr = new Error(`LLM_TIMEOUT: router model timed out after ${timeoutMs}ms`);
      timeoutErr.routerCode = 'LLM_TIMEOUT';
      throw timeoutErr;
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

function normRouterSlug(value) {
  return String(value ?? '').toLowerCase().replace(/[\s_-]+/g, '');
}

const SANDBOX_TOKENS = new Set(['0', '[0]', 'sandbox', 'fleet-sandbox', '临时沙箱', '沙箱', 'none', 'default']);
const ASSISTANT_TOKENS = new Set(['a', '[a]', 'assistant', 'fleet-assistant', '个人助理', '助理', 'jarvis']);

const LEGACY_TIER_ALIAS = Object.freeze({
  fast: 'quick',
  standard: 'standard',
  deep: 'deep',
});
const PROFILE_TO_TIER = Object.freeze({
  quick: 'fast',
  standard: 'standard',
  deep: 'deep',
});

/**
 * Build deterministic system prompt for prefix-cache friendliness.
 */
export function buildRouterSystemPrompt({
  directory = [],
  profiles = [],
  rules = [],
  examples = [],
  includeTier = false,
  includeProfiles = false,
  workspaceLocked = false,
  includeAssistant = false,
} = {}) {
  const activeProfiles = Array.isArray(profiles)
    ? profiles.filter((p) => p && typeof p.id === 'string' && p.id)
    : [];
  const useProfiles = activeProfiles.length > 0 && (includeProfiles || includeTier || workspaceLocked);

  const profileIdToLabel = new Map();
  for (let i = 0; i < activeProfiles.length; i += 1) {
    const p = activeProfiles[i];
    profileIdToLabel.set(p.id, `${i + 1} (${p.name || p.id})`);
  }

  if (workspaceLocked && useProfiles) {
    const lines = [
      '你是模型档案路由器。工作区已确定，请仅根据用户本句话的任务性质，从下方模型档案清单中选择最合适的档案编号。',
      '直接输出一行合法 JSON，不要输出思考过程或额外文字：',
      '{"profile":1,"confidence":0.9,"reason":"≤12字中文"}',
      '规则：profile 填下方编号（1..N）；优先匹配最贴合任务复杂度与能力特长的档案。',
      '',
      '[模型档案清单]',
    ];
    for (let i = 0; i < activeProfiles.length; i += 1) {
      const p = activeProfiles[i];
      const name = String(p.name ?? p.id).replace(/\s+/g, ' ').trim();
      const desc = String(p.whenToUse ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
      lines.push(`${i + 1} | ${name}${desc ? ` | ${desc}` : ''}`);
    }
    if (Array.isArray(rules) && rules.length > 0) {
      lines.push('', '[用户偏好规则]');
      for (const r of rules) {
        const clean = String(r ?? '').trim();
        if (clean) lines.push(`- ${clean}`);
      }
    }
    if (Array.isArray(examples) && examples.length > 0) {
      const profileExamples = [];
      for (const ex of examples) {
        const sugPid = ex?.suggested?.profileId ?? LEGACY_TIER_ALIAS[ex?.suggested?.tier] ?? '';
        const rawPid = ex?.final?.profileId ?? LEGACY_TIER_ALIAS[ex?.final?.tier ?? ex?.finalTier] ?? '';
        if (sugPid && rawPid && sugPid === rawPid) continue;
        const t = String(ex?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
        const mapped = rawPid ? profileIdToLabel.get(rawPid) : null;
        if (t && mapped) profileExamples.push(`${t} → ${mapped}`);
      }
      const trimmedProfileExamples = profileExamples.slice(-5);
      if (trimmedProfileExamples.length > 0) {
        lines.push('', '[用户纠正示例]', ...trimmedProfileExamples);
      }
    }
    return lines.join('\n');
  }

  const schemaLine = useProfiles
    ? '{"target":0,"profile":1,"confidence":0.9,"reason":"≤12字中文"}'
    : (includeTier
      ? '{"target":0,"tier":"fast|standard|deep","confidence":0.9,"reason":"≤12字中文"}'
      : '{"target":0,"confidence":0.9,"reason":"≤12字中文"}');
  const lines = [
    useProfiles
      ? '你是工作区与模型档案路由器。根据用户一句话，判断该去哪个工作区（target 填编号）以及最匹配哪个模型档案（profile 填编号）。'
      : '你是工作区路由器。根据用户一句话，判断该去哪个工作区（填编号）。',
    '直接输出一行合法 JSON，不要输出思考过程或额外文字：',
    schemaLine,
    '规则1（强先验）：通用科普、上网搜索、第三方软件或其他插件排障、日常闲聊 → 优先填 0（临时沙箱）；只有明确要修改、排查或推进某个自有本地项目本身时，才填该项目编号。',
    `规则2：target 填下方工作区编号（${includeAssistant ? '跨项目盘点、问"今天/接下来先干嘛"、全局优先级排序与进度评审填 A；' : ''}随口提及某库名≠要去该库，以"在哪里做事"为准）。`,
  ];
  if (useProfiles) {
    lines.push('profile：填下方模型档案清单编号（1..N），按任务性质与复杂度选最合适的一项。');
  } else if (includeTier) {
    lines.push('tier：fast=问答/查询/小改/命令；standard=常规编码/修bug；deep=架构设计/调研推演/多文件重构/写方案。');
  }
  lines.push('', '[工作区名录]', '0 | 临时沙箱 (sandbox) | 无明确项目归属的通用问答、临时脚本与杂活');
  if (includeAssistant) {
    lines.push('A | 个人助理 (assistant) | 跨项目盘点、问"今天/接下来先干嘛"、多战线优先级排序、结合进度做全局评审与个人规划');
  }

  const idToLabel = new Map([['sandbox', '0 (sandbox)'], ['assistant', 'A (个人助理)']]);
  if (Array.isArray(directory) && directory.length > 0) {
    for (let i = 0; i < directory.length; i += 1) {
      const w = directory[i] ?? {};
      const num = i + 1;
      const id = String(w.id ?? '').trim();
      const title = String(w.title ?? '').trim() || String(w.dirName ?? '').trim() || id;
      const dirName = String(w.dirName ?? '').trim();
      const aliases = Array.isArray(w.aliases)
        ? w.aliases.map((x) => String(x ?? '').trim()).filter(Boolean)
        : (Array.isArray(w.routingAliases) ? w.routingAliases.map((x) => String(x ?? '').trim()).filter(Boolean) : []);
      const topics = Array.isArray(w.topics)
        ? w.topics.map((x) => String(x ?? '').trim()).filter(Boolean)
        : (Array.isArray(w.routingTopics) ? w.routingTopics.map((x) => String(x ?? '').trim()).filter(Boolean) : []);
      const profile = String(w.routingProfile ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);

      const parts = [`${num} | ${title}${dirName && dirName !== title ? ` (${dirName})` : ''}`];
      if (aliases.length > 0) parts.push(`别名: ${aliases.join('、')}`);
      if (topics.length > 0) parts.push(`负责: ${topics.join('、')}`);
      if (profile) parts.push(profile);
      lines.push(parts.join(' | '));
      if (id) idToLabel.set(id, `${num} (${title})`);
    }
  }

  if (useProfiles) {
    lines.push('', '[模型档案清单]');
    for (let i = 0; i < activeProfiles.length; i += 1) {
      const p = activeProfiles[i];
      const name = String(p.name ?? p.id).replace(/\s+/g, ' ').trim();
      const desc = String(p.whenToUse ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
      lines.push(`${i + 1} | ${name}${desc ? ` | ${desc}` : ''}`);
    }
  }

  if (Array.isArray(rules) && rules.length > 0) {
    lines.push('', '[用户偏好规则]');
    for (const r of rules) {
      const clean = String(r ?? '').trim();
      if (clean) lines.push(`- ${clean}`);
    }
  }

  if (Array.isArray(examples) && examples.length > 0) {
    const wsExamples = [];
    for (const ex of examples) {
      const sugWs = ex?.suggested?.workspaceId ?? null;
      const ws = ex?.final?.workspaceId ?? ex?.finalWorkspaceId ?? '';
      // 完整路由模式下只保留真正纠偏过工作区的短样本，过滤纯改模型档位的噪声
      if (sugWs && ws && sugWs === ws) continue;
      const t = String(ex?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
      const tr = ex?.final?.tier ?? ex?.finalTier ?? '';
      const rawPid = ex?.final?.profileId ?? LEGACY_TIER_ALIAS[tr] ?? '';
      if (t && ws) {
        const mappedWs = idToLabel.get(ws) ?? ws;
        if (useProfiles) {
          const mappedProfile = rawPid ? profileIdToLabel.get(rawPid) : null;
          wsExamples.push(`${t} → ${mappedWs}${mappedProfile ? `, ${mappedProfile}` : ''}`);
        } else {
          wsExamples.push(`${t} → ${mappedWs}${includeTier && tr ? `, ${tr}` : ''}`);
        }
      }
    }
    const trimmedWsExamples = wsExamples.slice(-5);
    if (trimmedWsExamples.length > 0) {
      lines.push('', '[用户纠正示例]', ...trimmedWsExamples);
    }
  }

  return lines.join('\n');
}

function resolveProfileToken(rawVal, profiles) {
  if (!Array.isArray(profiles) || profiles.length === 0) return null;
  if (typeof rawVal === 'number' && Number.isInteger(rawVal)) {
    if (rawVal >= 1 && rawVal <= profiles.length) return profiles[rawVal - 1].id;
    return null;
  }
  if (typeof rawVal !== 'string') return null;
  const token = rawVal.trim();
  if (!token) return null;
  const bracketNum = /^\[?(\d+)\]?$/.exec(token);
  if (bracketNum) {
    const idx = Number(bracketNum[1]);
    if (idx >= 1 && idx <= profiles.length) return profiles[idx - 1].id;
    return null;
  }
  const lower = token.toLowerCase();
  const byId = profiles.find((p) => String(p.id ?? '').toLowerCase() === lower);
  if (byId) return byId.id;
  const aliased = LEGACY_TIER_ALIAS[lower];
  if (aliased) {
    const byAlias = profiles.find((p) => p.id === aliased);
    if (byAlias) return byAlias.id;
  }
  const exactName = profiles.filter((p) => String(p.name ?? '').trim().toLowerCase() === lower);
  if (exactName.length === 1) return exactName[0].id;
  const slug = normRouterSlug(token);
  if (slug.length >= 2) {
    const slugHits = profiles.filter((p) => normRouterSlug(p.name) === slug || normRouterSlug(p.id) === slug);
    if (slugHits.length === 1) return slugHits[0].id;
  }
  return null;
}

/**
 * Parse and validate router model output JSON. Supports numeric index, id, title, dirName, aliases, profiles and sandbox synonyms.
 */
export function parseRouterOutput(text, validIdsOrDirectory, { profiles = [], workspaceLocked = false, includeAssistant = false } = {}) {
  const rawJson = extractFirstJsonObject(text);
  if (!rawJson) return null;
  let obj;
  try {
    obj = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;

  const activeProfiles = Array.isArray(profiles)
    ? profiles.filter((p) => p && typeof p.id === 'string' && p.id)
    : [];

  const rawProfileVal = obj.profile !== undefined ? obj.profile : (obj.profileId !== undefined ? obj.profileId : obj.tier);
  let profileId = activeProfiles.length > 0 ? resolveProfileToken(rawProfileVal, activeProfiles) : null;

  const rawTier = typeof obj.tier === 'string' ? obj.tier.trim().toLowerCase() : '';
  const tier = TIERS.includes(rawTier)
    ? rawTier
    : (profileId && PROFILE_TO_TIER[profileId] ? PROFILE_TO_TIER[profileId] : 'standard');

  const rawConf = Number(obj.confidence);
  const confidence = Number.isFinite(rawConf) ? Math.min(1, Math.max(0, rawConf)) : 0.75;

  const reason = typeof obj.reason === 'string'
    ? obj.reason.replace(/\s+/g, ' ').trim().slice(0, 24)
    : '';

  if (workspaceLocked) {
    if (!profileId) return null;
    return {
      workspaceId: null,
      alternatives: [],
      isPureNav: false,
      profileId,
      tier,
      confidence,
      reason,
    };
  }

  let directory = [];
  const validSet = new Set();
  if (validIdsOrDirectory instanceof Set) {
    for (const id of validIdsOrDirectory) {
      if (typeof id === 'string' && id) validSet.add(id);
    }
  } else if (Array.isArray(validIdsOrDirectory)) {
    for (const item of validIdsOrDirectory) {
      if (typeof item === 'string' && item) {
        validSet.add(item);
      } else if (item && typeof item === 'object' && typeof item.id === 'string' && item.id) {
        validSet.add(item.id);
        directory.push(item);
      }
    }
  }

  const resolveToken = (rawVal) => {
    if (typeof rawVal === 'number' && Number.isInteger(rawVal)) {
      if (rawVal === 0) return 'sandbox';
      if (directory.length > 0 && rawVal >= 1 && rawVal <= directory.length) {
        return directory[rawVal - 1].id;
      }
      return null;
    }
    if (typeof rawVal !== 'string') return null;
    const token = rawVal.trim();
    if (!token) return null;
    const lower = token.toLowerCase();
    if (SANDBOX_TOKENS.has(lower) || SANDBOX_TOKENS.has(token)) {
      return 'sandbox';
    }
    if (includeAssistant && (ASSISTANT_TOKENS.has(lower) || ASSISTANT_TOKENS.has(token))) {
      return 'assistant';
    }
    const bracketNum = /^\[?(\d+)\]?$/.exec(token);
    if (bracketNum) {
      const idx = Number(bracketNum[1]);
      if (idx === 0) return 'sandbox';
      if (directory.length > 0 && idx >= 1 && idx <= directory.length) {
        return directory[idx - 1].id;
      }
      return null;
    }
    if (validSet.has(token)) return token;
    if (directory.length === 0) return null;

    const getNames = (entry) => {
      const names = [entry.title, entry.dirName];
      const aliases = Array.isArray(entry.aliases)
        ? entry.aliases
        : (Array.isArray(entry.routingAliases) ? entry.routingAliases : []);
      for (const a of aliases) names.push(a);
      return names.map((n) => String(n ?? '').trim()).filter(Boolean);
    };

    const exactHits = directory.filter((entry) => getNames(entry).some((n) => n.toLowerCase() === lower));
    if (exactHits.length === 1) return exactHits[0].id;

    const slug = normRouterSlug(token);
    if (slug.length >= 2) {
      const slugHits = directory.filter((entry) => getNames(entry).some((n) => normRouterSlug(n) === slug));
      if (slugHits.length === 1) return slugHits[0].id;
    }
    return null;
  };

  const rawTarget = obj.target !== undefined ? obj.target : obj.workspace;
  const workspaceId = resolveToken(rawTarget);
  if (!workspaceId) return null;

  const alternatives = Array.isArray(obj.alternatives)
    ? [...new Set(obj.alternatives
      .map((a) => resolveToken(a))
      .filter((a) => a && a !== workspaceId))].slice(0, 3)
    : [];

  return {
    workspaceId,
    alternatives,
    // 路由模型不再输出/决定 isPureNav，统一由确定性规则判定，彻底杜绝小模型误判丢指令
    isPureNav: false,
    profileId,
    tier,
    confidence,
    reason,
  };
}

/**
 * LRU + TTL + single-flight cache for normalized route queries.
 */
export class RouteCache {
  constructor({ max = ROUTE_CACHE_MAX, ttlMs = ROUTE_CACHE_TTL_MS, now = () => Date.now() } = {}) {
    this.max = max;
    this.ttlMs = ttlMs;
    this.now = now;
    this.entries = new Map();
    this.inFlight = new Map();
  }

  static normalizeKey(text) {
    return String(text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  get(key) {
    const k = RouteCache.normalizeKey(key);
    if (!k) return null;
    const hit = this.entries.get(k);
    if (!hit) return null;
    if (this.now() - hit.at > this.ttlMs) {
      this.entries.delete(k);
      return null;
    }
    // Refresh LRU order
    this.entries.delete(k);
    this.entries.set(k, hit);
    return hit.value;
  }

  set(key, value) {
    const k = RouteCache.normalizeKey(key);
    if (!k) return;
    if (this.entries.has(k)) this.entries.delete(k);
    this.entries.set(k, { at: this.now(), value });
    while (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  clear() {
    this.entries.clear();
  }

  async getOrRun(key, fn, { skipCache = false } = {}) {
    const k = RouteCache.normalizeKey(key);
    if (!skipCache) {
      const cached = this.get(k);
      if (cached) return { ...cached, cached: true };
      const pending = this.inFlight.get(k);
      if (pending) return pending;
    }

    const promise = (async () => {
      const res = await fn();
      if (!skipCache && res && res.cacheable !== false) {
        this.set(k, res);
      }
      return res;
    })();

    if (!skipCache && k) {
      this.inFlight.set(k, promise);
      promise.finally(() => {
        if (this.inFlight.get(k) === promise) {
          this.inFlight.delete(k);
        }
      }).catch(() => {});
    }
    return promise;
  }
}

/**
 * Append-only route decision & user correction log (`<controlRoot>/routing/route-log.jsonl`).
 */
export class RouteLog {
  constructor({ controlRoot, now = () => new Date(), maxLines = ROUTE_LOG_MAX_LINES, keepLines = ROUTE_LOG_KEEP_LINES } = {}) {
    this.controlRoot = controlRoot;
    this.now = now;
    this.maxLines = maxLines;
    this.keepLines = keepLines;
    this.filePath = path.join(controlRoot, 'routing', 'route-log.jsonl');
    this.#queue = Promise.resolve();
  }

  #queue;

  async append({ text, suggested = null, final = null, corrected = false, textLen, source, latencyMs, routerErrorCode, routerProviderCode } = {}) {
    const task = this.#queue.then(async () => {
      await mkdir(path.dirname(this.filePath), { recursive: true });
      const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
      const record = {
        at: this.now().toISOString(),
        text: clean.slice(0, 200),
        suggested,
        final,
        corrected: Boolean(corrected),
        ...(Number.isFinite(textLen) ? { textLen } : {}),
        ...(typeof source === 'string' && source ? { source } : {}),
        ...(Number.isFinite(latencyMs) ? { latencyMs } : {}),
        ...(typeof routerErrorCode === 'string' && routerErrorCode ? { routerErrorCode } : {}),
        ...(typeof routerProviderCode === 'string' && routerProviderCode ? { routerProviderCode } : {}),
      };
      let lines = [];
      try {
        const raw = await readFile(this.filePath, 'utf8');
        lines = raw.split('\n').filter((l) => l.trim().length > 0);
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
      lines.push(JSON.stringify(record));
      if (lines.length > this.maxLines) {
        lines = lines.slice(-this.keepLines);
      }
      const tmp = `${this.filePath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
      await writeFile(tmp, `${lines.join('\n')}\n`, 'utf8');
      await rename(tmp, this.filePath);
      return record;
    });
    this.#queue = task.catch(() => {});
    return task;
  }

  async recentCorrections(limit = 10) {
    let raw;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return [];
      throw err;
    }
    const corrections = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const entry = JSON.parse(trimmed);
        if (entry?.corrected === true && entry.text && (entry.final?.workspaceId || entry.final?.profileId)) {
          corrections.push(entry);
        }
      } catch { /* skip corrupt lines */ }
    }
    return corrections.slice(-Math.max(0, limit));
  }
}
