// Phase J2.1：后台静默做梦引擎、跨 Agent 双水位消化与罕见拍肩机制（零运行时依赖）。

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { callRouterModel } from './llm-router.js';
import { resolveEffectiveSessionModel } from './service.js';
import { newRequestId } from './service-shared.js';
import { ASSISTANT_SEED_MARKER } from './templates.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const NUDGE_SIGNAL_COOLDOWN_MS = 7 * DAY_MS;

export function normalizeBlindspotKey(raw) {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function byteSafeTruncate(text, maxBytes) {
  const s = String(text ?? '');
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s;
  const buf = Buffer.from(s, 'utf8');
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xC0) === 0x80) end -= 1;
  return buf.toString('utf8', 0, end);
}

/**
 * 判断当前时间是否处于免打扰时段（支持跨午夜如 23:00-08:00）。
 */
export function isWithinQuietHours(nowDate, quietHoursStr) {
  if (typeof quietHoursStr !== 'string' || !quietHoursStr.trim()) return false;
  const m = quietHoursStr.trim().match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
  if (!m) return false;
  const sh = Number(m[1]);
  const sm = Number(m[2]);
  const eh = Number(m[3]);
  const em = Number(m[4]);
  if (sh > 23 || eh > 23 || sm > 59 || em > 59) return false;
  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;
  if (startMin === endMin) return false;

  const d = nowDate instanceof Date ? nowDate : new Date(nowDate);
  if (Number.isNaN(d.getTime())) return false;
  const curMin = d.getHours() * 60 + d.getMinutes();

  if (startMin < endMin) {
    return curMin >= startMin && curMin < endMin;
  }
  return curMin >= startMin || curMin < endMin;
}

/**
 * 双段式 episodes/ 抽金切片（单篇 <= maxBytes，默认 2KB）：
 * - 上半段：保留标题、专题结论与被否决方案；
 * - 下半段：仅抽离用户原话/关键指令，剥离外部助手大段回复。
 */
export function sliceEpisodeForDream(rawText, { maxBytes = 2048 } = {}) {
  const raw = String(rawText ?? '').replace(/\r\n/g, '\n').trim();
  if (!raw) return '';
  if (Buffer.byteLength(raw, 'utf8') <= maxBytes) return raw;

  const dividerMatch = raw.match(/^##\s*(?:二、|2[.\s、]|原始|原话|交锋|对话|Transcript).*$/m);
  if (!dividerMatch || dividerMatch.index === undefined) {
    const lines = raw.split('\n');
    const kept = [];
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      if (t.startsWith('#') || t.startsWith('- ') || t.startsWith('* ') || t.startsWith('|')) {
        kept.push(line);
      } else if (kept.length < 4) {
        kept.push(line);
      }
      if (Buffer.byteLength(kept.join('\n'), 'utf8') >= maxBytes - 16) break;
    }
    const joined = kept.join('\n').trim() || raw;
    if (Buffer.byteLength(joined, 'utf8') <= maxBytes) return joined;
    return `${byteSafeTruncate(joined, Math.max(0, maxBytes - 4)).trimEnd()}…`;
  }

  const splitIdx = dividerMatch.index;
  const upperRaw = raw.slice(0, splitIdx).trim();
  const lowerRaw = raw.slice(splitIdx).trim();

  const upperBudget = Math.floor(maxBytes * 0.65);
  let upperPart = upperRaw;
  if (Buffer.byteLength(upperPart, 'utf8') > upperBudget) {
    upperPart = `${byteSafeTruncate(upperPart, Math.max(0, upperBudget - 4)).trimEnd()}…`;
  }

  // 从下半段仅提取用户原话/关键指令，过滤助手大段回复
  const userBlocks = [];
  const lowerLines = lowerRaw.split('\n');
  let capturingUser = false;
  let currentBlock = [];
  const flushBlock = () => {
    if (currentBlock.length > 0) {
      const text = currentBlock.join('\n').trim();
      if (text) userBlocks.push(text);
      currentBlock = [];
    }
  };

  for (const line of lowerLines) {
    const t = line.trim();
    const isUserHeader = /^>\s*\*{0,2}用户/.test(t) || /^###\s*第\s*\d+\s*轮/.test(t) || /^用户(?:原话|指令)?[：:]/.test(t);
    const isAssistantHeader = /^>\s*\*{0,2}(?:助手|AI|Agent|Claude|Codex|Antigravity)/i.test(t)
      || /^(?:助手|AI|Agent)[：:]/i.test(t);
    if (isUserHeader) {
      flushBlock();
      capturingUser = true;
      currentBlock.push(t);
      continue;
    }
    if (isAssistantHeader) {
      flushBlock();
      capturingUser = false;
      continue;
    }
    if (capturingUser) {
      if (t === '---') {
        flushBlock();
        capturingUser = false;
      } else if (t) {
        currentBlock.push(t);
      }
    }
  }
  flushBlock();

  if (userBlocks.length === 0) {
    return upperPart;
  }

  const lowerHeader = '\n\n## 用户原话摘录\n';
  const remainingBytes = maxBytes - Buffer.byteLength(upperPart, 'utf8') - Buffer.byteLength(lowerHeader, 'utf8');
  if (remainingBytes <= 32) {
    return upperPart;
  }

  let lowerBody = userBlocks.join('\n');
  if (Buffer.byteLength(lowerBody, 'utf8') > remainingBytes) {
    lowerBody = `${byteSafeTruncate(lowerBody, Math.max(0, remainingBytes - 4)).trimEnd()}…`;
  }
  const combined = `${upperPart}${lowerHeader}${lowerBody}`;
  if (Buffer.byteLength(combined, 'utf8') <= maxBytes) return combined;
  return `${byteSafeTruncate(combined, Math.max(0, maxBytes - 4)).trimEnd()}…`;
}

/**
 * 基于已接管项目脉搏生成稳定指纹（0-Token 变更检测）。
 */
export function computePulseFingerprint(projects) {
  const list = Array.isArray(projects) ? projects : [];
  const normalized = list
    .map((p) => ({
      id: String(p?.id ?? ''),
      dirtyCount: Number(p?.pulse?.dirtyCount ?? p?.dirtyCount ?? 0) || 0,
      lastCommitAt: p?.pulse?.lastCommitAt ?? p?.lastCommitAt ?? null,
      nowStale: Boolean(p?.nowStale),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return createHash('sha1').update(JSON.stringify(normalized)).digest('hex');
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
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * 容错解析静默做梦 LLM 输出并强制条数上限。
 */
export function parseDreamJsonOutput(rawText) {
  const jsonStr = extractFirstJsonObject(rawText);
  if (!jsonStr) {
    throw new Error('DREAM_PARSE_ERROR: no JSON object found in dream output');
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonStr);
  } catch (err) {
    throw new Error(`DREAM_PARSE_ERROR: invalid JSON (${err.message})`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('DREAM_PARSE_ERROR: dream output must be a JSON object');
  }

  const cleanList = (arr, limit, maxLen = 360) => {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const item of arr) {
      const s = String(item ?? '').replace(/\s+/g, ' ').trim();
      if (!s) continue;
      out.push(s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s);
      if (out.length >= limit) break;
    }
    return out;
  };

  const blindspotCandidates = [];
  if (Array.isArray(parsed.blindspotCandidates)) {
    for (const item of parsed.blindspotCandidates) {
      if (!item || typeof item !== 'object') continue;
      const key = normalizeBlindspotKey(item.key);
      const pattern = String(item.pattern ?? '').replace(/\s+/g, ' ').trim().slice(0, 220);
      const evidence = String(item.evidence ?? '').replace(/\s+/g, ' ').trim().slice(0, 220);
      if (!key || !pattern) continue;
      blindspotCandidates.push({ key, pattern, evidence: evidence || pattern });
      if (blindspotCandidates.length >= 3) break;
    }
  }

  let nudge = null;
  if (parsed.nudge && typeof parsed.nudge === 'object' && !Array.isArray(parsed.nudge)) {
    const severity = parsed.nudge.severity === 'high' ? 'high' : 'low';
    const shouldNudge = Boolean(parsed.nudge.shouldNudge);
    const title = String(parsed.nudge.title ?? '').trim().slice(0, 120);
    const summary = String(parsed.nudge.summary ?? '').trim().slice(0, 400);
    const reason = String(parsed.nudge.reason ?? '').trim().slice(0, 200);
    if (shouldNudge && (summary || title)) {
      nudge = { shouldNudge, severity, title, summary, reason };
    }
  }

  return {
    journalBullets: cleanList(parsed.journalBullets, 5),
    inboxItems: cleanList(parsed.inboxItems, 3),
    blindspotCandidates,
    staleMemoryNotes: cleanList(parsed.staleMemoryNotes, 5),
    nudge,
  };
}

/**
 * 提取 focus.md 中「明确暂缓 / Not Now」段落的关键词。
 */
function extractNotNowKeywords(focusText) {
  if (typeof focusText !== 'string' || !focusText.trim()) return [];
  const lines = focusText.split(/\r?\n/);
  let inNotNow = false;
  const keywords = [];
  for (const line of lines) {
    const t = line.trim();
    if (/^##\s+/.test(t)) {
      inNotNow = /暂缓|Not\s*Now/i.test(t);
      continue;
    }
    if (!inNotNow) continue;
    if (!t.startsWith('- ') && !t.startsWith('* ')) continue;
    const body = t.slice(2).replace(/（待补充[^）]*）/g, '').trim();
    if (!body || body.startsWith('（待')) continue;
    for (const seg of body.split(/[、，,；;：:\/()（）\s]+/)) {
      const clean = seg.trim().toLowerCase();
      if (clean.length >= 2 && !['明确', '暂缓', '必须', '等待', '收尾'].includes(clean)) {
        keywords.push(clean);
      }
    }
  }
  return [...new Set(keywords)].slice(0, 16);
}

/**
 * 硬信号检测（不依赖 LLM 臆断）：
 * 1) 最近 >= 3 场新会话均为沙箱，或会话高频命中 Not Now 清单关键词；
 * 2) 已接管核心仓存在 dirtyCount > 0 且 lastCommitAt 距今 >= 3 天。
 */
export function detectHardNudgeSignals({ focusText = '', signals = [], pulseProjects = [], nowMs = Date.now() } = {}) {
  const hardSignals = [];
  const list = Array.isArray(signals) ? signals : [];
  const nonAssistant = list.filter((s) => !s?.isAssistant);

  if (nonAssistant.length >= 3 && nonAssistant.slice(0, 3).every((s) => Boolean(s?.isSandbox))) {
    const top3 = nonAssistant.slice(0, 3);
    hardSignals.push({
      fingerprint: `sandbox-streak:${top3.map((s) => s?.sessionId || s?.title || '').join(',')}`,
      reason: `近期连续 ${top3.length} 场活跃会话停留在沙箱，可能偏离主线项目`,
    });
  }

  const notNowKeywords = extractNotNowKeywords(focusText);
  if (notNowKeywords.length > 0 && nonAssistant.length > 0) {
    let hitSessions = 0;
    const hitTerms = new Set();
    for (const s of nonAssistant.slice(0, 8)) {
      const hay = `${s?.title ?? ''}\n${(s?.userPrompts ?? []).join('\n')}`.toLowerCase();
      let matched = false;
      for (const kw of notNowKeywords) {
        if (hay.includes(kw)) {
          matched = true;
          hitTerms.add(kw);
        }
      }
      if (matched) hitSessions += 1;
    }
    if (hitSessions >= 2) {
      const sortedTerms = [...hitTerms].sort().slice(0, 3);
      hardSignals.push({
        fingerprint: `not-now:${sortedTerms.join(',')}:${nonAssistant.slice(0, 2).map((s) => s?.sessionId || '').join(',')}`,
        reason: `近期 ${hitSessions} 场会话命中「明确暂缓 / Not Now」边界词（${sortedTerms.join('、')}）`,
      });
    }
  }

  const projects = Array.isArray(pulseProjects) ? pulseProjects : [];
  for (const p of projects) {
    const dirty = Number(p?.pulse?.dirtyCount ?? p?.dirtyCount ?? 0) || 0;
    const lastCommitAt = p?.pulse?.lastCommitAt ?? p?.lastCommitAt ?? null;
    if (dirty <= 0 || !lastCommitAt) continue;
    const ts = Date.parse(lastCommitAt);
    if (!Number.isNaN(ts) && nowMs - ts >= 3 * DAY_MS) {
      const days = Math.floor((nowMs - ts) / DAY_MS);
      hardSignals.push({
        fingerprint: `dirty:${String(p.id || p.title || 'unknown')}:${String(lastCommitAt)}`,
        reason: `项目「${p.title || p.id}」有 ${dirty} 处未提交改动且已静置 ${days} 天`,
      });
    }
  }

  return {
    triggered: hardSignals.length > 0,
    reasons: hardSignals.map((s) => s.reason),
    signals: hardSignals,
  };
}

/**
 * 按信号指纹过滤近 7 天内已提醒过的硬信号，防止同一未提交仓库每 24h 重复打扰。
 */
export function filterFreshHardNudgeSignals(hardSignals, nudgedMap = {}, nowMs = Date.now(), cooldownMs = NUDGE_SIGNAL_COOLDOWN_MS) {
  const list = Array.isArray(hardSignals) ? hardSignals : [];
  const map = nudgedMap && typeof nudgedMap === 'object' ? nudgedMap : {};
  return list.filter((sig) => {
    if (!sig?.fingerprint) return true;
    const prevIso = map[sig.fingerprint];
    if (typeof prevIso !== 'string' || !prevIso) return true;
    const prevMs = Date.parse(prevIso);
    if (Number.isNaN(prevMs)) return true;
    return (nowMs - prevMs) >= cooldownMs;
  });
}

/**
 * 判断周期节拍器是否到期（off 恒 false）。
 */
export function isCadenceDue({ cadence = 'off', lastCadenceAt = null, nowDate = new Date() } = {}) {
  if (cadence !== 'weekly' && cadence !== 'daily') return false;
  if (!lastCadenceAt) return true;
  const prevMs = Date.parse(lastCadenceAt);
  if (Number.isNaN(prevMs)) return true;
  const nowMs = (nowDate instanceof Date ? nowDate : new Date(nowDate)).getTime();
  const thresholdMs = cadence === 'weekly' ? 6.5 * DAY_MS : 22 * HOUR_MS;
  return (nowMs - prevMs) >= thresholdMs;
}

function formatYearMonth(date) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function formatDateYmd(date) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function appendJournalBullets(assistantDir, date, bullets) {
  if (!Array.isArray(bullets) || bullets.length === 0) return { appended: 0, file: null };
  const ym = formatYearMonth(date);
  const ymd = formatDateYmd(date);
  const journalDir = path.join(assistantDir, '.memory', 'journal');
  await mkdir(journalDir, { recursive: true });
  const file = path.join(journalDir, `${ym}.md`);
  let existing = '';
  if (existsSync(file)) {
    existing = await readFile(file, 'utf8').catch(() => '');
  } else {
    existing = `# Journal（${ym}）\n\n> 个人助理静默整理与跨项目观察纪要。\n`;
  }

  const existingNorm = new Set(
    existing
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^-\s*(\[\d{4}-\d{2}-\d{2}\]\s*)?/, '').toLowerCase())
      .filter(Boolean),
  );

  const toAppend = [];
  const addedItems = [];
  for (const b of bullets) {
    const clean = String(b ?? '').trim();
    if (!clean) continue;
    const norm = clean.toLowerCase();
    if (existingNorm.has(norm)) continue;
    existingNorm.add(norm);
    toAppend.push(`- [${ymd}] ${clean}`);
    addedItems.push(clean);
  }
  if (toAppend.length === 0) return { appended: 0, addedItems: [], file };

  const sep = existing.endsWith('\n') ? '' : '\n';
  await writeFile(file, `${existing}${sep}${toAppend.join('\n')}\n`, 'utf8');
  return { appended: toAppend.length, addedItems, file };
}

async function appendInboxPoolItems(assistantDir, items) {
  if (!Array.isArray(items) || items.length === 0) return { appended: 0, addedItems: [], file: null };
  const file = path.join(assistantDir, '.memory', 'inbox.md');
  let raw = '';
  if (existsSync(file)) {
    raw = await readFile(file, 'utf8').catch(() => '');
  }
  if (!raw.trim()) {
    raw = '# Inbox（跨项目待办、暂存灵感与非工程事务）\n\n## 待推进\n\n## 灵感暂存池（被主线拦截但值得保留的想法）\n';
  }

  const existingNorm = new Set(
    raw
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^-\s*/, '').toLowerCase())
      .filter(Boolean),
  );

  const fresh = [];
  const addedItems = [];
  for (const item of items) {
    const clean = String(item ?? '').trim();
    if (!clean) continue;
    if (existingNorm.has(clean.toLowerCase())) continue;
    existingNorm.add(clean.toLowerCase());
    fresh.push(`- ${clean}`);
    addedItems.push(clean);
  }
  if (fresh.length === 0) return { appended: 0, addedItems: [], file };

  let next = raw.replace(`${ASSISTANT_SEED_MARKER}\n`, '').replace(ASSISTANT_SEED_MARKER, '');
  next = next.replace(/^-\s*（待补充）\s*\n?/gm, '');

  const sectionMatch = next.match(/^##\s*灵感暂存池[^\n]*$/m);
  if (sectionMatch && sectionMatch.index !== undefined) {
    const afterHeaderIdx = sectionMatch.index + sectionMatch[0].length;
    const rest = next.slice(afterHeaderIdx);
    const nextHeading = rest.match(/\n##\s+/);
    const insertIdx = nextHeading && nextHeading.index !== undefined
      ? afterHeaderIdx + nextHeading.index
      : next.length;
    const before = next.slice(0, insertIdx).trimEnd();
    const after = next.slice(insertIdx);
    next = `${before}\n${fresh.join('\n')}\n${after.replace(/^\n+/, '')}`;
  } else {
    const sep = next.endsWith('\n') ? '' : '\n';
    next = `${next}${sep}\n## 灵感暂存池（被主线拦截但值得保留的想法）\n${fresh.join('\n')}\n`;
  }

  await writeFile(file, `${next.trimEnd()}\n`, 'utf8');
  return { appended: fresh.length, addedItems, file };
}

async function readRecentJournalBullets(assistantDir, limit = 8) {
  const journalDir = path.join(assistantDir, '.memory', 'journal');
  if (!existsSync(journalDir)) return [];
  const files = (await readdir(journalDir).catch(() => [])).filter((n) => n.endsWith('.md')).sort();
  if (files.length === 0) return [];
  const latest = await readFile(path.join(journalDir, files[files.length - 1]), 'utf8').catch(() => '');
  return latest
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => (l.startsWith('- ') || l.startsWith('* ')) && !l.includes('[对账]'))
    .map((l) => l.replace(/^[-*]\s*/, '').trim())
    .filter(Boolean)
    .slice(-limit);
}

async function readExistingInboxItems(assistantDir, limit = 25) {
  const file = path.join(assistantDir, '.memory', 'inbox.md');
  if (!existsSync(file)) return [];
  const raw = await readFile(file, 'utf8').catch(() => '');
  return raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => (l.startsWith('- ') || l.startsWith('* ')) && !/^[-*]\s*（待/.test(l))
    .map((l) => l.replace(/^[-*]\s*/, '').trim())
    .filter(Boolean)
    .slice(0, limit);
}

function mergeBlindspotCandidates(existing, incoming, nowIso) {
  const map = new Map();
  for (const item of Array.isArray(existing) ? existing : []) {
    const normKey = normalizeBlindspotKey(item?.key);
    if (!normKey) continue;
    const prev = map.get(normKey);
    const evList = Array.isArray(item.evidences) ? item.evidences.filter(Boolean) : [];
    if (!prev) {
      map.set(normKey, {
        key: normKey,
        pattern: item.pattern,
        count: Number(item.count) || 1,
        evidences: evList.slice(-6),
        firstSeenAt: item.firstSeenAt ?? nowIso,
        lastSeenAt: item.lastSeenAt ?? nowIso,
        pendingPromotion: Boolean(item.pendingPromotion || (Number(item.count) || 1) >= 3),
      });
    } else {
      for (const ev of evList) {
        if (!prev.evidences.some((e) => e.toLowerCase() === ev.toLowerCase())) {
          prev.evidences = [...prev.evidences, ev].slice(-6);
        }
      }
      prev.count = Math.max(prev.count + (Number(item.count) || 1), prev.evidences.length);
      prev.pattern = item.pattern || prev.pattern;
      prev.lastSeenAt = item.lastSeenAt || prev.lastSeenAt;
      if (prev.count >= 3) prev.pendingPromotion = true;
    }
  }

  for (const inc of Array.isArray(incoming) ? incoming : []) {
    const normKey = normalizeBlindspotKey(inc?.key);
    if (!normKey || !inc?.pattern) continue;
    const prev = map.get(normKey);
    if (!prev) {
      map.set(normKey, {
        key: normKey,
        pattern: inc.pattern,
        count: 1,
        evidences: [inc.evidence || inc.pattern],
        firstSeenAt: nowIso,
        lastSeenAt: nowIso,
        pendingPromotion: false,
      });
      continue;
    }
    const ev = inc.evidence || inc.pattern;
    const hasEv = prev.evidences.some((e) => e.toLowerCase() === ev.toLowerCase());
    if (!hasEv) {
      prev.count += 1;
      prev.evidences = [...prev.evidences, ev].slice(-6);
    }
    prev.pattern = inc.pattern;
    prev.lastSeenAt = nowIso;
    if (prev.count >= 3) {
      prev.pendingPromotion = true;
    }
  }

  return [...map.values()].slice(-20);
}

export class AssistantDreamer {
  #service;
  #inFlight = null;

  constructor(service) {
    this.#service = service;
  }

  async runTick(opts = {}) {
    if (this.#inFlight) return this.#inFlight;
    this.#inFlight = this.#doRunTick(opts).finally(() => {
      this.#inFlight = null;
    });
    return this.#inFlight;
  }

  async #doRunTick({ force = false, ignoreDelta = false, trigger = 'auto', allowNudge = null } = {}) {
    const svc = this.#service;
    const settings = await svc.home.readSettings();
    const pro = settings.assistant?.proactivity ?? {
      enabled: false,
      quietHours: '23:00-08:00',
      idleMinutes: 25,
      cooldownMinutes: 180,
      nudgeEnabled: true,
      cadence: 'off',
    };

    const nowDate = svc.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    const state = await svc.home.readAssistantState();

    // 1. 0-Token 闸门
    if (!force) {
      if (!pro.enabled) {
        return { ok: true, skipped: true, reason: 'disabled' };
      }
      if (isWithinQuietHours(nowDate, pro.quietHours)) {
        return { ok: true, skipped: true, reason: 'quiet_hours' };
      }
      if (state.lastDreamAt) {
        const lastMs = Date.parse(state.lastDreamAt);
        if (!Number.isNaN(lastMs) && (nowMs - lastMs) < (pro.cooldownMinutes || 180) * MINUTE_MS) {
          return { ok: true, skipped: true, reason: 'cooldown' };
        }
      }
      if (trigger === 'idle' || trigger === 'auto') {
        const idleMs = nowMs - (typeof svc.getLastUserActivityAtMs === 'function' ? svc.getLastUserActivityAtMs() : nowMs);
        const needIdleMs = (pro.idleMinutes || 25) * MINUTE_MS;
        const lastDreamMs = state.lastDreamAt ? Date.parse(state.lastDreamAt) : Number.NaN;
        const crossWindowFallback = !Number.isNaN(lastDreamMs) && (nowMs - lastDreamMs) >= 6 * HOUR_MS;
        if (idleMs < needIdleMs && !crossWindowFallback) {
          return { ok: true, skipped: true, reason: 'user_active' };
        }
      }
    }

    // 2. 双水位增量采集（0-Token）
    const sessionRes = await svc.recallAssistantMemory({
      mode: 'user_signals_since_cursor',
      limit: 20,
      advanceCursor: false,
    }).catch(() => ({
      newSessionCount: 0,
      signals: [],
      maxUpdatedAtMs: state.lastProcessedSessionAt,
    }));

    const recallIndex = typeof svc.getRecallIndex === 'function' ? svc.getRecallIndex() : null;
    const memRes = recallIndex
      ? await recallIndex.collectMemoryDeltasSinceCursor({
        cursorMtimeMs: state.lastProcessedMemoryMtimeMs,
        maxMemoryDocs: 6,
        maxEpisodes: 6,
      }).catch(() => ({
        memoryDeltaCount: 0,
        episodeDeltaCount: 0,
        maxMemoryMtimeMs: state.lastProcessedMemoryMtimeMs,
        memoryItems: [],
        episodeItems: [],
      }))
      : {
        memoryDeltaCount: 0,
        episodeDeltaCount: 0,
        maxMemoryMtimeMs: state.lastProcessedMemoryMtimeMs,
        memoryItems: [],
        episodeItems: [],
      };

    const home = await svc.panelHome().catch(() => null);
    const pulseProjects = (home?.projects ?? []).filter((p) => p.adopted);
    const pulseFingerprint = computePulseFingerprint(pulseProjects);
    const pulseChanged = pulseProjects.length > 0 && pulseFingerprint !== state.lastPulseFingerprint;
    const cadenceDue = isCadenceDue({ cadence: pro.cadence, lastCadenceAt: state.lastCadenceAt, nowDate });

    const hasDelta = (sessionRes.newSessionCount || 0) > 0
      || (memRes.memoryDeltaCount || 0) > 0
      || (memRes.episodeDeltaCount || 0) > 0
      || pulseChanged;

    if (!hasDelta && !cadenceDue && !ignoreDelta) {
      return { ok: true, skipped: true, reason: 'no_delta' };
    }

    // 3. 直接复用「个人助理思考模型」（若为跟随 DSH 默认，则取宿主 modelCatalog().default）
    const resolvedModel = resolveEffectiveSessionModel({
      modelRouting: settings.modelRouting,
      isAssistant: true,
      assistantSettings: settings.assistant,
    });
    let slot = resolvedModel?.slot ?? null;
    if ((!slot || !slot.provider || !slot.model) && svc.sessions && typeof svc.sessions.modelCatalog === 'function') {
      const cat = await svc.sessions.modelCatalog().catch(() => null);
      if (cat?.default?.provider && cat?.default?.model) {
        slot = cat.default;
      }
    }

    const llm = typeof svc.getLlm === 'function' ? svc.getLlm() : null;
    if (!llm || !slot?.provider || !slot?.model) {
      await svc.home.writeAssistantState({
        lastDreamAt: nowIso,
        lastDreamStatus: 'error:llm_unavailable',
        lastDreamSummary: '模型或 LLM 服务不可用',
      });
      return {
        ok: false,
        skipped: false,
        code: 'LLM_UNAVAILABLE',
        message: 'LLM service or model is not available for silent dream',
      };
    }

    const assistantDir = svc.home.effectiveAssistantPath(settings);
    await svc.home.ensureSkeleton();
    const focusRaw = await readFile(path.join(assistantDir, '.memory', 'focus.md'), 'utf8').catch(() => '');
    const prefRaw = await readFile(path.join(assistantDir, '.memory', 'preferences.md'), 'utf8').catch(() => '');
    const recentJournal = await readRecentJournalBullets(assistantDir, 8);
    const existingInbox = await readExistingInboxItems(assistantDir, 25);
    const existingBlindspots = (state.blindspotCandidates ?? []).slice(-20).map((c) => ({
      key: normalizeBlindspotKey(c.key),
      pattern: c.pattern,
      count: c.count,
    }));

    const episodeSlices = [];
    for (const ep of memRes.episodeItems ?? []) {
      const sliced = sliceEpisodeForDream(ep.contentPlain, { maxBytes: 2048 });
      const redacted = await svc.redactText(sliced, { maxChars: 2200 });
      episodeSlices.push({
        workspaceName: ep.workspaceName,
        relPath: ep.relPath,
        updatedAt: ep.updatedAt,
        excerpt: redacted,
      });
    }

    const memorySnippets = [];
    for (const m of memRes.memoryItems ?? []) {
      const redacted = await svc.redactText(m.contentPlain, { maxChars: 900 });
      memorySnippets.push({
        workspaceName: m.workspaceName,
        relPath: m.relPath,
        updatedAt: m.updatedAt,
        excerpt: redacted,
      });
    }

    const systemPrompt = [
      '你是用户跨项目个人助理的后台静默整理助手。',
      '你的任务是把本轮新增的对话记录、各项目 .memory/ 与归档讨论切片提纯为结构化 JSON。',
      '核心原则（宁缺毋滥、只说人话、严禁凑数复读）：',
      '1. 只输出一个合法 JSON 对象，不要 markdown 代码块外废话。',
      '2. 所有输出文字（纪要、灵感、提醒、习惯观察）必须使用自然直白的日常语言，绝不使用「冷轨」「热轨」「晋升」「水位」「Dreamer」「拍肩」「节拍」等内部术语。',
      '3. 严格基于本轮新增增量（sessionSignals / memoryDeltas / episodeDeltas）提炼新事实；若某字段无新内容或已被 recentJournal / existingInbox 覆盖，必须输出空数组 []，绝不对静态旧状态换词复读。',
      '4. journalBullets（0–5 条，每条 ≤ 120 字完整句子）：只记值得长期留档的新进展、决策或技术结论；不要写对账提醒，不要重复 recentJournal 已有内容。',
      '5. inboxItems（0–3 条，每条 ≤ 120 字）：只打捞「与当前主线无关、暂不该冲动开坑但值得留存」的新灵感或跨项目待调研点子；严禁把主线 P0/P1 的执行建议、催办或对账步骤塞进灵感池，严禁重复 existingInbox 已有条目。',
      '6. blindspotCandidates（0–3 项，每项含 key/pattern/evidence）：仅当本轮新增会话或新增记忆中出现新的独立习惯/踩坑证据时才上报，用自然人话描述；若与 existingBlindspots 中已有模式语义一致，必须复用其既有 key（全小写短横线连接），禁止另造同义新 key。',
      '7. staleMemoryNotes（0–5 条，每条 ≤ 120 字）：列出当前仍成立的个人重点或已接管项目记忆滞后/需要更新的事项（覆盖式当前快照，已对齐的不要再列，绝不直接改业务仓）。',
      '8. nudge：{ shouldNudge: boolean, severity: "low"|"high", title: string, summary: string, reason: string }；只有确实发生严重偏离重点或重大断线风险才给 high。',
    ].join('\n');

    const inputPayload = {
      now: nowIso,
      focusDigest: await svc.redactText(focusRaw, { maxChars: 1200 }),
      preferencesDigest: await svc.redactText(prefRaw, { maxChars: 1000 }),
      recentJournal: await Promise.all(recentJournal.map((line) => svc.redactText(line, { maxChars: 160 }))),
      existingInbox: await Promise.all(existingInbox.map((line) => svc.redactText(line, { maxChars: 140 }))),
      existingBlindspots,
      previousStaleNotes: (state.latestStaleNotes ?? []).slice(0, 5),
      pulseProjects: pulseProjects.slice(0, 12).map((p) => ({
        id: p.id,
        title: p.title,
        dirtyCount: p.pulse?.dirtyCount ?? 0,
        lastCommitAt: p.pulse?.lastCommitAt ?? null,
        nowSummary: p.nowDigest?.summaryItems?.[0] ?? null,
      })),
      sessionSignals: (sessionRes.signals ?? []).slice(0, 12),
      memoryDeltas: memorySnippets,
      episodeDeltas: episodeSlices,
    };

    let parsed;
    try {
      const res = await callRouterModel(llm, {
        provider: slot.provider,
        model: slot.model,
        system: systemPrompt,
        input: JSON.stringify(inputPayload, null, 2),
        maxTokens: null,
        timeoutMs: 90_000,
      });
      parsed = parseDreamJsonOutput(res.text);
    } catch (err) {
      await svc.home.writeAssistantState({
        lastDreamAt: nowIso,
        lastDreamStatus: `error:${err?.routerCode || 'dream_failed'}`,
        lastDreamSummary: String(err?.message ?? err).slice(0, 160),
      });
      return {
        ok: false,
        skipped: false,
        code: err?.routerCode || 'DREAM_FAILED',
        message: String(err?.message ?? err),
      };
    }

    // 4. 严格分级写权限落盘（仅允许 journal / inbox 暂存池 / assistant-state.json）
    // 注意：staleMemoryNotes 是易失的当前状态快照，写入 assistant-state.json.latestStaleNotes 覆盖更新，不再污染 append-only 的月度 journal。
    const journalRes = await appendJournalBullets(assistantDir, nowDate, parsed.journalBullets);
    const inboxRes = await appendInboxPoolItems(assistantDir, parsed.inboxItems);
    const nextCandidates = mergeBlindspotCandidates(state.blindspotCandidates, parsed.blindspotCandidates, nowIso);

    const nextSessionCursor = Math.max(state.lastProcessedSessionAt, Number(sessionRes.maxUpdatedAtMs || 0));
    const nextMemCursor = Math.max(state.lastProcessedMemoryMtimeMs, Number(memRes.maxMemoryMtimeMs || 0));
    const memDocCount = (memRes.memoryDeltaCount || 0) + (memRes.episodeDeltaCount || 0);
    const staleCount = parsed.staleMemoryNotes.length;
    const stalePart = staleCount > 0 ? `、${staleCount} 条待对账` : '';
    const summaryText = `新增 ${journalRes.appended} 条纪要、${inboxRes.appended} 条待办灵感${stalePart}（参考 ${sessionRes.newSessionCount || 0} 场对话、${memDocCount} 份项目记忆）`;

    const refWorkspaces = [...new Set([
      ...(sessionRes.signals ?? []).map((s) => s?.workspaceName).filter(Boolean),
      ...(memRes.memoryItems ?? []).map((m) => m?.workspaceName).filter(Boolean),
      ...(memRes.episodeItems ?? []).map((e) => e?.workspaceName).filter(Boolean),
    ])].slice(0, 8);
    const addedJournalBullets = Array.isArray(journalRes.addedItems) ? journalRes.addedItems : [];
    const addedInboxItems = Array.isArray(inboxRes.addedItems) ? inboxRes.addedItems : [];
    const dreamRecord = {
      id: `dream-${nowMs}`,
      at: nowIso,
      trigger,
      summary: summaryText,
      sessionCount: sessionRes.newSessionCount || 0,
      memoryDocCount: memDocCount,
      workspaces: refWorkspaces,
      journalBullets: addedJournalBullets.slice(0, 5),
      inboxItems: addedInboxItems.slice(0, 3),
      staleMemoryNotes: parsed.staleMemoryNotes.slice(0, 5),
      blindspotNotes: parsed.blindspotCandidates.map((c) => c.pattern).slice(0, 3),
    };
    const nextRecentDreams = [dreamRecord, ...(state.recentDreams ?? [])].slice(0, 5);

    await svc.home.writeAssistantState({
      lastProcessedSessionAt: nextSessionCursor,
      lastProcessedMemoryMtimeMs: nextMemCursor,
      lastPulseFingerprint: pulseFingerprint,
      lastDreamAt: nowIso,
      lastDreamStatus: 'ok',
      lastDreamSummary: summaryText,
      recentDreams: nextRecentDreams,
      latestStaleNotes: parsed.staleMemoryNotes,
      blindspotCandidates: nextCandidates,
    });
    await svc.refreshAssistantBriefingCache().catch(() => {});

    // 5. 第二层：罕见拍肩 / 可选周日节拍器（同指纹硬信号 7 天内不重复骚扰）
    const effectiveAllowNudge = allowNudge !== null ? Boolean(allowNudge) : !force;
    const hardSignals = detectHardNudgeSignals({
      focusText: focusRaw,
      signals: sessionRes.signals ?? [],
      pulseProjects,
      nowMs,
    });
    const freshHardSignals = filterFreshHardNudgeSignals(
      hardSignals.signals,
      state.nudgedSignalFingerprints,
      nowMs,
    );
    const nudgeCoolingDown = state.lastNudgeAt
      ? (!Number.isNaN(Date.parse(state.lastNudgeAt)) && (nowMs - Date.parse(state.lastNudgeAt)) < DAY_MS)
      : false;
    const llmHighNudge = parsed.nudge?.shouldNudge === true && parsed.nudge?.severity === 'high';
    const shouldSendNudge = pro.nudgeEnabled !== false && !nudgeCoolingDown && (freshHardSignals.length > 0 || llmHighNudge);

    let nudgeSessionId = null;
    if (effectiveAllowNudge && (shouldSendNudge || cadenceDue)) {
      const promptParts = [];
      if (shouldSendNudge) {
        promptParts.push('[个人助理提醒]');
        for (const sig of freshHardSignals) promptParts.push(`- 留意到：${sig.reason}`);
        if (llmHighNudge && parsed.nudge?.summary) {
          promptParts.push(`- 摘要：${parsed.nudge.summary}`);
        }
        promptParts.push('请结合我当前的重点和各项目最新状态，用 3 句话内说清楚风险并给 1 个具体建议。');
      } else {
        const label = pro.cadence === 'daily' ? '每日' : '每周';
        promptParts.push(`[个人助理${label}复盘]`);
        promptParts.push('请结合最近的整理纪要、值得留意的习惯提醒与各项目最新进展，用简洁直白的话帮我做一次周期复盘和下阶段优先级建议。');
      }
      const launched = await svc.launchSession({
        useAssistant: true,
        text: promptParts.join('\n'),
        draftOnly: false,
      }).catch(() => null);
      nudgeSessionId = launched?.sessionId ?? null;
      if (nudgeSessionId) {
        const nextFingerprints = { ...(state.nudgedSignalFingerprints ?? {}) };
        if (shouldSendNudge) {
          for (const sig of freshHardSignals) {
            if (sig.fingerprint) nextFingerprints[sig.fingerprint] = nowIso;
          }
        }
        await svc.home.writeAssistantState({
          ...(shouldSendNudge ? { lastNudgeAt: nowIso, nudgedSignalFingerprints: nextFingerprints } : {}),
          ...(cadenceDue ? { lastCadenceAt: nowIso } : {}),
        });
      }
    }

    let prepSessionId = null;
    if (!force && !nudgeSessionId) {
      const prepRes = await this.runInboxPrepTick({ force: false }).catch(() => null);
      if (prepRes && !prepRes.skipped && prepRes.sessionId) {
        prepSessionId = prepRes.sessionId;
      }
    }

    return {
      ok: true,
      skipped: false,
      trigger,
      summary: summaryText,
      journalAppended: journalRes.appended,
      inboxAppended: inboxRes.appended,
      sessionDeltaCount: sessionRes.newSessionCount || 0,
      memoryDeltaCount: memRes.memoryDeltaCount || 0,
      episodeDeltaCount: memRes.episodeDeltaCount || 0,
      pendingPromotions: nextCandidates.filter((c) => c.pendingPromotion).length,
      nudgeSessionId,
      prepSessionId,
      record: dreamRecord,
    };
  }

  async runInboxPrepTick({ force = false } = {}) {
    const svc = this.#service;
    const settings = await svc.home.readSettings();
    const pro = settings.assistant?.proactivity ?? { enabled: false, quietHours: '23:00-08:00' };
    const nowDate = svc.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    const state = await svc.home.readAssistantState();

    const assistantDir = svc.home.effectiveAssistantPath(settings);
    const inboxPath = path.join(assistantDir, '.memory', 'inbox.md');
    if (!existsSync(inboxPath)) {
      return { ok: true, skipped: true, reason: 'no_prep_items' };
    }
    const inboxRaw = await readFile(inboxPath, 'utf8').catch(() => '');
    const pending = parsePendingPrepItems(inboxRaw);
    if (pending.length === 0) {
      return { ok: true, skipped: true, reason: 'no_prep_items' };
    }

    if (!force) {
      if (!pro.enabled) {
        return { ok: true, skipped: true, reason: 'disabled' };
      }
      if (isWithinQuietHours(nowDate, pro.quietHours)) {
        return { ok: true, skipped: true, reason: 'quiet_hours' };
      }
      if (state.lastPrepAt) {
        const lastMs = Date.parse(state.lastPrepAt);
        if (!Number.isNaN(lastMs) && (nowMs - lastMs) < 30 * MINUTE_MS) {
          return { ok: true, skipped: true, reason: 'cooldown' };
        }
      }
    }

    const item = pending[0];
    const target = await svc.ensureAssistantWorkspace();
    const sessions = svc.requireSessions();
    const created = await sessions.create({ workspaceId: target.id });
    const title = `🧭 提前调研：${item.cleanTask.slice(0, 36)}`;
    await sessions.rename({ sessionId: created.sessionId, title }).catch(() => {});

    const resolvedModel = resolveEffectiveSessionModel({
      modelRouting: settings.modelRouting,
      isAssistant: true,
      assistantSettings: settings.assistant,
    });
    const slot = resolvedModel?.slot ?? null;
    if (slot?.provider && slot?.model && typeof sessions.selectModel === 'function') {
      await sessions.selectModel({
        sessionId: created.sessionId,
        provider: slot.provider,
        model: slot.model,
        ...(slot.reasoningEffort ? { reasoningEffort: slot.reasoningEffort } : {}),
      }).catch(() => {});
    }

    if (typeof sessions.setApprovalPolicy === 'function') {
      sessions.setApprovalPolicy(created.sessionId, 'never');
    }

    const prepPrompt = [
      `[后台提前调研] 请为以下个人待办/灵感完成只读调研与方案梳理：`,
      `> ${item.cleanTask}`,
      '',
      '执行要求（无值守安全边界）：',
      '1. 仅使用只读记忆与检索工具（如 `fleet_recall`、`fleet_workspace_memory_read`、`fleet_panorama` 及免审批只读工具），严禁修改任何业务仓库代码或执行高风险写操作；',
      '2. 输出精炼调研摘要：背景与既有约束、2 个可选方案对比、主要风险与避坑点、以及我下次开工的 1-3 个具体执行步骤。',
    ].join('\n');

    await sessions.prompt({
      sessionId: created.sessionId,
      requestId: newRequestId(),
      mode: 'queue',
      text: prepPrompt,
    });

    const nextInbox = markInboxItemPrepared(inboxRaw, item.rawLine, created.sessionId);
    await writeFile(inboxPath, nextInbox, 'utf8');
    await svc.home.writeAssistantState({
      lastPrepAt: nowIso,
      lastPrepSessionId: created.sessionId,
      lastPrepTask: item.cleanTask.slice(0, 160),
    });
    await svc.refreshAssistantBriefingCache().catch(() => {});

    return {
      ok: true,
      skipped: false,
      sessionId: created.sessionId,
      task: item.cleanTask,
      remainingCount: pending.length - 1,
    };
  }
}

/**
 * 提取 inbox.md 中带 [待调研] 或 [待备料] 且尚未完成的列表项。
 */
export function parsePendingPrepItems(inboxMarkdown) {
  if (typeof inboxMarkdown !== 'string' || !inboxMarkdown.trim()) return [];
  const items = [];
  for (const line of inboxMarkdown.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('- ') && !trimmed.startsWith('* ')) continue;
    const hasTag = trimmed.includes('[待调研]') || trimmed.includes('[待备料]');
    const isDone = trimmed.includes('[已调研') || trimmed.includes('[已备料');
    if (!hasTag || isDone) continue;
    const cleanTask = trimmed
      .slice(2)
      .replace(/\[待调研\]|\[待备料\]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleanTask) continue;
    items.push({ rawLine: line, cleanTask });
  }
  return items;
}

/**
 * 将 inbox.md 指定行的 [待调研]/[待备料] 标记替换为已完成状态并附带会话编号。
 */
export function markInboxItemPrepared(inboxMarkdown, rawLine, sessionId) {
  const src = String(inboxMarkdown ?? '');
  const replacement = rawLine.includes('[待调研]')
    ? rawLine.replace('[待调研]', `[已调研 → 见会话 ${sessionId}]`)
    : rawLine.replace('[待备料]', `[已备料 → 见会话 ${sessionId}]`);
  return src.replace(rawLine, replacement);
}
