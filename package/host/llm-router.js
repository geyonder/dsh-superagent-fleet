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
  timeoutMs = 5000,
  signal: externalSignal,
} = {}) {
  if (!llm || typeof llm.prepareCall !== 'function') {
    throw new Error('LLM_UNAVAILABLE: llm service is not available');
  }
  if (!provider || !model) {
    throw new Error('LLM_ROUTE_MISSING: provider and model are required');
  }

  const ac = new AbortController();
  let timedOut = false;
  const timer = timeoutMs > 0
    ? setTimeout(() => {
      timedOut = true;
      ac.abort(new Error(`LLM_TIMEOUT after ${timeoutMs}ms`));
    }, timeoutMs)
    : null;

  const onExternalAbort = () => {
    ac.abort(externalSignal?.reason ?? new Error('LLM_ABORTED'));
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
    const call = await llm.prepareCall(
      { provider, model, maxTokens },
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
        const detail = finishReason.message ?? finishReason.code ?? finishReason.kind;
        throw new Error(`LLM_FINISH_${String(finishReason.kind).toUpperCase()}: ${detail}`);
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
      throw new Error(`LLM_TIMEOUT: router model timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Build deterministic system prompt for prefix-cache friendliness.
 */
export function buildRouterSystemPrompt({ directory = [], rules = [], examples = [] } = {}) {
  const lines = [
    '你是工作区路由器。根据用户一句话，判断该去哪个工作区、是否只是想打开该工作区、以及任务难度档位。',
    '直接输出一行合法 JSON，不要输出思考过程或额外文字：',
    '{"workspace":"<id 或 sandbox>","alternatives":["<id>"],"isPureNav":false,"tier":"fast|standard|deep","confidence":0.9,"reason":"≤12字中文"}',
    '规则：随口提及某库名≠要去该库，以"在哪里做事"为准；无明确归属→sandbox；只说"去/打开某库"且无具体任务→isPureNav=true。',
    'tier：fast=问答/查询/小改/命令；standard=常规编码/修bug；deep=架构设计/调研推演/多文件重构/写方案。',
    '',
    '[工作区名录]',
  ];

  if (directory.length === 0) {
    lines.push('（暂无工作区，默认使用 sandbox）');
  } else {
    for (const w of directory) {
      const id = String(w.id ?? '').trim();
      const title = String(w.title ?? '').trim();
      const dirName = String(w.dirName ?? '').trim();
      const profile = String(w.routingProfile ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
      lines.push(`${id} | ${title} | ${dirName}${profile ? ` | ${profile}` : ''}`);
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
    lines.push('', '[用户纠正示例]');
    for (const ex of examples) {
      const t = String(ex?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const ws = ex?.final?.workspaceId ?? ex?.finalWorkspaceId ?? '';
      const tr = ex?.final?.tier ?? ex?.finalTier ?? '';
      if (t && ws) {
        lines.push(`${t} → ${ws}${tr ? `, ${tr}` : ''}`);
      }
    }
  }

  return lines.join('\n');
}

/**
 * Parse and validate router model output JSON. Returns null when invalid.
 */
export function parseRouterOutput(text, validIds) {
  const rawJson = extractFirstJsonObject(text);
  if (!rawJson) return null;
  let obj;
  try {
    obj = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;

  const validSet = validIds instanceof Set ? validIds : new Set(Array.isArray(validIds) ? validIds : []);
  const workspaceId = typeof obj.workspace === 'string' ? obj.workspace.trim() : '';
  if (!workspaceId || (workspaceId !== 'sandbox' && !validSet.has(workspaceId))) {
    return null;
  }

  const rawTier = typeof obj.tier === 'string' ? obj.tier.trim().toLowerCase() : '';
  const tier = TIERS.includes(rawTier) ? rawTier : 'standard';

  const rawConf = Number(obj.confidence);
  const confidence = Number.isFinite(rawConf) ? Math.min(1, Math.max(0, rawConf)) : 0.7;

  const reason = typeof obj.reason === 'string'
    ? obj.reason.replace(/\s+/g, ' ').trim().slice(0, 24)
    : '';

  const alternatives = Array.isArray(obj.alternatives)
    ? [...new Set(obj.alternatives
      .map((a) => (typeof a === 'string' ? a.trim() : ''))
      .filter((a) => a && a !== workspaceId && (a === 'sandbox' || validSet.has(a))))].slice(0, 3)
    : [];

  return {
    workspaceId,
    alternatives,
    isPureNav: workspaceId === 'sandbox' ? false : obj.isPureNav === true,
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

  async append({ text, suggested = null, final = null, corrected = false } = {}) {
    const task = this.#queue.then(async () => {
      await mkdir(path.dirname(this.filePath), { recursive: true });
      const record = {
        at: this.now().toISOString(),
        text: String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
        suggested,
        final,
        corrected: Boolean(corrected),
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
        if (entry?.corrected === true && entry.text && entry.final?.workspaceId) {
          corrections.push(entry);
        }
      } catch { /* skip corrupt lines */ }
    }
    return corrections.slice(-Math.max(0, limit));
  }
}
