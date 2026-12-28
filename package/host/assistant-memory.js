// 个人助理 4 层记忆引擎（v0.13.0）：
// - 第 1 层 core.md：核心画像与原则（常驻极简；核心原则与底线受保护）
// - 第 2 层 active.md：此刻挂着的事（有状态生命周期，完成/取消后移入第 4 层归档）
// - 第 3 层 people/ topics/ artifacts/：按需知识地图（平时只注入极简目录）
// - 第 4 层 evidence/YYYY-MM.md：证据与变更记录（只追加，遗忘日志不复述被遗忘正文）
// - 临时脚本/实验文件隔离在 scratch/（严禁索引或当作记忆读取）
// 零运行时依赖；全部写入均做路径边界校验、密钥检测、异步互斥与 fsync 原子替换。

import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, open, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { detectSecret } from './home.js';
import { FleetServiceError } from './service-shared.js';
import { ASSISTANT_SEED_MARKER, LEGACY_PREF_SEED_LINES, extractMeaningfulAssistantBody } from './templates.js';

export const ASSISTANT_MEMORY_LAYERS = Object.freeze(['core', 'active', 'people', 'topics', 'artifacts', 'evidence']);
export const ACTIVE_STATUSES = Object.freeze(['active', 'waiting', 'delegated', 'paused']);
export const CONFIDENCE_LEVELS = Object.freeze(['fact', 'observation', 'hypothesis']);
export const KNOWLEDGE_CATEGORIES = Object.freeze(['people', 'topics', 'artifacts']);
export const CORE_SECTIONS = Object.freeze(['profile', 'habits', 'principles']);
export const ASSISTANT_BRIEFING_MAX_CHARS = 2400;

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_READ_BYTES = 24_000;
const MAX_KNOWLEDGE_FILES_PER_CAT = 40;
const LEGACY_FILES = ['profile.md', 'focus.md', 'preferences.md', 'inbox.md'];

const STATUS_TO_ZH = Object.freeze({
  active: '进行中',
  waiting: '等待回复',
  delegated: '已委托',
  paused: '暂缓',
});
const ZH_TO_STATUS = Object.freeze({
  '进行中': 'active',
  '等待回复': 'waiting',
  '已委托': 'delegated',
  '暂缓': 'paused',
  active: 'active',
  waiting: 'waiting',
  delegated: 'delegated',
  paused: 'paused',
});

const CONF_TO_ZH = Object.freeze({
  fact: '事实',
  observation: '观察',
  hypothesis: '推测',
});
const ZH_TO_CONF = Object.freeze({
  '事实': 'fact',
  '观察': 'observation',
  '推测': 'hypothesis',
  fact: 'fact',
  observation: 'observation',
  hypothesis: 'hypothesis',
});

function formatDateYmd(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatYearMonth(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function compactDateTag(date = new Date()) {
  return formatDateYmd(date).replace(/-/g, '');
}

function shortToken() {
  return randomBytes(2).toString('hex');
}

function newEntryId(prefix = 'act', date = new Date()) {
  return `${prefix}-${compactDateTag(date)}-${shortToken()}`;
}

function sanitizeSlug(raw) {
  const cleaned = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[/\\]+/g, '-')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new FleetServiceError('INVALID_INPUT', `invalid knowledge slug: ${String(raw ?? '')}`);
  }
  return cleaned;
}

function isInsideDir(parentReal, childReal) {
  if (childReal === parentReal) return true;
  return childReal.startsWith(parentReal + path.sep);
}

function isUnsafeRelPath(relPath) {
  const norm = String(relPath ?? '').trim().replace(/^(\.\/)+/, '').replace(/\\/g, '/');
  if (!norm || norm.includes('\0') || path.isAbsolute(norm)) return true;
  const segs = norm.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..' || s === 'scratch' || s === '.env' || s.startsWith('.env.'))) {
    return true;
  }
  if (norm.includes('.bak-')) return true;
  return false;
}

async function writeFileAtomicFsync(filePath, content) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${shortToken()}.tmp`;
  const handle = await open(tmp, 'w');
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(tmp, filePath);
}

async function readTextIfExists(filePath) {
  try {
    if (!existsSync(filePath)) return '';
    return await readFile(filePath, 'utf8');
  } catch {
    return '';
  }
}

function extractSectionsByH2(mdText) {
  const sections = [];
  let curHeading = '';
  let curLines = [];
  for (const rawLine of String(mdText ?? '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (/^##\s+/.test(trimmed)) {
      if (curHeading || curLines.length > 0) {
        sections.push({ heading: curHeading, lines: curLines });
      }
      curHeading = trimmed.replace(/^##\s+/, '').trim();
      curLines = [];
      continue;
    }
    if (/^#\s+/.test(trimmed) || trimmed.startsWith('>') || trimmed === ASSISTANT_SEED_MARKER) {
      continue;
    }
    if (trimmed) {
      curLines.push(trimmed);
    }
  }
  if (curHeading || curLines.length > 0) {
    sections.push({ heading: curHeading, lines: curLines });
  }
  return sections;
}

export function isOwnedAssistantLayerFile(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return false;
  if (!rawText.includes(ASSISTANT_SEED_MARKER)) return true;
  return Boolean(extractMeaningfulAssistantBody(rawText));
}

function extractSectionEntries(lines, { ignoreLegacyPrefDefaults = false } = {}) {
  const out = [];
  for (const rawLine of lines) {
    const trimmed = String(rawLine ?? '').trim();
    if (!trimmed) continue;
    if (/^<!--[\s\S]*-->$/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)) continue;
    if (/^#{1,6}\s+/.test(trimmed) || trimmed.startsWith('>')) continue;
    const cleaned = trimmed
      .replace(/^[-*+•]\s+/, '')
      .replace(/^\d+(?:[.)]\s+|、\s*)/, '')
      .trim();
    if (!cleaned) continue;
    if (/^[（(](?:待[^）)]*|暂无)[）)]$/.test(cleaned) || /^[（(]待/.test(cleaned)) continue;
    if (ignoreLegacyPrefDefaults && LEGACY_PREF_SEED_LINES.has(cleaned)) continue;
    out.push(cleaned);
  }
  return out;
}

function stripBulletMeta(line) {
  return String(line ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatMetaTags({ status, due, project, owner, confidence, source, updatedAt, expiresAt }) {
  const parts = [];
  if (status && STATUS_TO_ZH[status]) parts.push(`状态:${STATUS_TO_ZH[status]}`);
  if (due) parts.push(`期限:${due}`);
  if (project) parts.push(`关联:${project}`);
  if (owner) parts.push(`负责:${owner}`);
  if (confidence && CONF_TO_ZH[confidence]) parts.push(`可信:${CONF_TO_ZH[confidence]}`);
  if (source) parts.push(`来源:${source}`);
  if (expiresAt) parts.push(`有效期至:${expiresAt}`);
  if (updatedAt) parts.push(`更新:${updatedAt}`);
  return parts.length > 0 ? ` [${parts.join(' | ')}]` : '';
}

function parseMetaBlock(metaStr) {
  const out = {};
  if (!metaStr) return out;
  for (const part of metaStr.split('|')) {
    const idx = part.indexOf(':');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!val) continue;
    if (key === '状态') out.status = ZH_TO_STATUS[val] ?? 'active';
    else if (key === '期限') out.due = val;
    else if (key === '关联') out.project = val;
    else if (key === '负责') out.owner = val;
    else if (key === '可信') out.confidence = ZH_TO_CONF[val] ?? 'fact';
    else if (key === '来源') out.source = val;
    else if (key === '有效期至') out.expiresAt = val;
    else if (key === '更新') out.updatedAt = val;
  }
  return out;
}

function normalizeIsoDate(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  return null;
}

export function parseCoreSections(coreText) {
  const result = { profile: [], habits: [], principles: [] };
  const sections = extractSectionsByH2(coreText);
  for (const sec of sections) {
    const h = sec.heading;
    let key = 'profile';
    if (/原则|底线|红线|守住/.test(h)) key = 'principles';
    else if (/习惯|风格|偏好/.test(h)) key = 'habits';
    else if (/身份|背景|版图|项目|领域/.test(h)) key = 'profile';
    for (const b of extractSectionEntries(sec.lines)) {
      result[key].push(b);
    }
  }
  return result;
}

export function renderCoreMarkdown({ profile = [], habits = [], principles = [] }, { includeSeedMarker = false } = {}) {
  const lines = ['# Core（核心画像与原则）', ''];
  if (includeSeedMarker) lines.push(ASSISTANT_SEED_MARKER, '');
  lines.push('> 每次开新窗口必带的极简个人画像、协作习惯与不可违背的原则底线。', '');

  const pushGroup = (title, items, placeholder) => {
    lines.push(`## ${title}`, '');
    const list = items.filter((x) => String(x ?? '').trim());
    if (list.length === 0) {
      lines.push(`- ${placeholder}`);
    } else {
      for (const item of list) lines.push(`- ${String(item).trim()}`);
    }
    lines.push('');
  };

  pushGroup('身份与工作版图', profile, '（待补充：你的主要角色、长期关注领域或工作重心）');
  lines.push('## 协作习惯', '');
  const habitList = habits.filter((x) => String(x ?? '').trim());
  if (habitList.length === 0) {
    lines.push('> 默认风格：直接给结论和可执行下一步，少说空话套话；重要取舍先说明利弊再给推荐。');
    lines.push('- （待补充：按你的偏好随时增改）');
  } else {
    for (const item of habitList) lines.push(`- ${String(item).trim()}`);
  }
  lines.push('');
  pushGroup('核心原则与底线', principles, '（待补充：只有你明确确认后才能修改的原则与底线）');

  return `${lines.join('\n').trimEnd()}\n`;
}

export function parseActiveItems(mdText) {
  const items = [];
  let sectionStatus = 'active';
  const lines = String(mdText ?? '').split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const trimmed = lines[idx].trim();
    if (!trimmed || trimmed.startsWith('>') || trimmed === ASSISTANT_SEED_MARKER || /^<!--[\s\S]*-->$/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)) continue;
    if (/^##\s+/.test(trimmed)) {
      if (/等待|委托/.test(trimmed)) sectionStatus = 'waiting';
      else if (/暂缓|Not\s*Now/i.test(trimmed)) sectionStatus = 'paused';
      else sectionStatus = 'active';
      continue;
    }
    if (/^#{1,6}\s+/.test(trimmed)) continue;

    const body = trimmed
      .replace(/^[-*+•]\s+/, '')
      .replace(/^\d+(?:[.)]\s+|、\s*)/, '')
      .trim();
    if (!body || /^[（(](?:待[^）)]*|暂无)[）)]$/.test(body) || /^[（(]待/.test(body)) continue;

    const superseded = /\[已取代\s*@/.test(body);
    let entryId = null;
    let rest = body;
    const idMatch = rest.match(/^\[([A-Za-z0-9_-]{4,48})\]\s+([\s\S]+)$/);
    if (idMatch) {
      entryId = idMatch[1];
      rest = idMatch[2].trim();
    }

    let meta = {};
    const metaMatch = rest.match(/^(.*?)\s+\[(状态:[^\]\n]+|期限:[^\]\n]+|关联:[^\]\n]+|负责:[^\]\n]+|可信:[^\]\n]+|来源:[^\]\n]+|有效期至:[^\]\n]+|更新:[^\]\n]+)\]\s*$/);
    if (metaMatch) {
      rest = metaMatch[1].trim();
      meta = parseMetaBlock(metaMatch[2]);
    }

    items.push({
      id: entryId || `line-${idx + 1}`,
      hasExplicitId: Boolean(entryId),
      title: rest,
      status: ACTIVE_STATUSES.includes(meta.status) ? meta.status : sectionStatus,
      due: meta.due ?? null,
      project: meta.project ?? null,
      owner: meta.owner ?? null,
      confidence: CONFIDENCE_LEVELS.includes(meta.confidence) ? meta.confidence : 'fact',
      source: meta.source ?? null,
      updatedAt: meta.updatedAt ?? null,
      superseded,
      rawLine: trimmed,
    });
  }
  return items;
}

export function renderActiveMarkdown(items, { includeSeedMarker = false } = {}) {
  const list = Array.isArray(items) ? items : [];
  const activeGroup = [];
  const waitingGroup = [];
  const pausedGroup = [];

  for (const item of list) {
    if (!item || !item.title) continue;
    if (item.status === 'waiting' || item.status === 'delegated') waitingGroup.push(item);
    else if (item.status === 'paused') pausedGroup.push(item);
    else activeGroup.push(item);
  }

  const formatItem = (item) => {
    const idPart = item.id && !item.id.startsWith('line-') ? `[${item.id}] ` : '';
    const tags = item.hasExplicitId === false && !item.due && !item.project && !item.owner && !item.source && !item.updatedAt
      ? ''
      : formatMetaTags({
        status: item.status ?? 'active',
        due: item.due,
        project: item.project,
        owner: item.owner,
        confidence: item.confidence ?? 'fact',
        source: item.source,
        updatedAt: item.updatedAt,
      });
    return `- ${idPart}${stripBulletMeta(item.title)}${tags}`;
  };

  const lines = ['# Active（此刻挂着的事）', ''];
  if (includeSeedMarker) lines.push(ASSISTANT_SEED_MARKER, '');
  lines.push('> 有状态生命周期的当前事项；做完或取消后移入第 4 层记录归档，不在此积灰。', '');

  const pushSection = (heading, group, emptyText) => {
    lines.push(`## ${heading}`, '');
    if (group.length === 0) {
      lines.push(`- ${emptyText}`);
    } else {
      for (const item of group) lines.push(formatItem(item));
    }
    lines.push('');
  };

  pushSection('正在推进', activeGroup, '（暂无）');
  pushSection('等待回复与委托', waitingGroup, '（暂无）');
  pushSection('明确暂缓', pausedGroup, '（暂无）');
  return `${lines.join('\n').trimEnd()}\n`;
}

/**
 * 解析 active.md 中带有明确 YYYY-MM-DD 期限且已到期或 24 小时内到期的活跃事项。
 * 暂停（paused）或已取代（superseded）事项不触发提醒。
 */
export function parseDueActiveItems(activeMarkdown, nowMs = Date.now()) {
  const items = parseActiveItems(activeMarkdown);
  const due = [];
  for (const item of items) {
    if (item.superseded || item.status === 'paused') continue;
    const dueDate = normalizeIsoDate(item.due);
    if (!dueDate) continue;
    const m = dueDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) continue;
    const dueStartMs = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0).getTime();
    if (!Number.isFinite(dueStartMs)) continue;
    if (dueStartMs <= nowMs + DAY_MS) {
      const overdue = dueStartMs + DAY_MS <= nowMs;
      due.push({
        id: item.id,
        title: item.title,
        status: item.status,
        due: dueDate,
        overdue,
        project: item.project,
        owner: item.owner,
      });
    }
  }
  return due;
}

/**
 * 确保 4 层目录骨架与 scratch/ 隔离目录存在；
 * 若存在已填写的旧版 profile/focus/preferences/inbox.md 且 core.md / active.md 尚未创建，则无损迁移（绝不删除旧文件）。
 */
export async function migrateLegacyAssistantMemoryIfNeeded(assistantDir, { now = new Date() } = {}) {
  const memDir = path.join(assistantDir, '.memory');
  const scratchDir = path.join(assistantDir, 'scratch');
  await mkdir(scratchDir, { recursive: true });
  await mkdir(memDir, { recursive: true });
  for (const sub of ['people', 'topics', 'artifacts', 'evidence', 'journal']) {
    await mkdir(path.join(memDir, sub), { recursive: true });
  }

  const migratedFiles = [];
  const today = formatDateYmd(now);

  // 1. 迁移 profile.md + preferences.md -> core.md
  const corePath = path.join(memDir, 'core.md');
  const existingCore = await readTextIfExists(corePath);
  if (!isOwnedAssistantLayerFile(existingCore)) {
    const profileRaw = await readTextIfExists(path.join(memDir, 'profile.md'));
    const prefRaw = await readTextIfExists(path.join(memDir, 'preferences.md'));
    const hasLegacyCore = Boolean(extractMeaningfulAssistantBody(profileRaw) || extractMeaningfulAssistantBody(prefRaw));
    if (hasLegacyCore) {
      const profile = [];
      for (const sec of extractSectionsByH2(profileRaw)) {
        profile.push(...extractSectionEntries(sec.lines));
      }
      const habits = [];
      const principles = [];
      const ignoreLegacyPrefDefaults = prefRaw.includes(ASSISTANT_SEED_MARKER);
      for (const sec of extractSectionsByH2(prefRaw)) {
        const entries = extractSectionEntries(sec.lines, { ignoreLegacyPrefDefaults });
        if (/原则|底线|红线/.test(sec.heading)) {
          principles.push(...entries);
        } else if (/坑|提醒/.test(sec.heading)) {
          principles.push(...entries);
        } else {
          habits.push(...entries);
        }
      }
      if (profile.length + habits.length + principles.length > 0) {
        await writeFileAtomicFsync(corePath, renderCoreMarkdown({ profile, habits, principles }, { includeSeedMarker: false }));
        migratedFiles.push('core.md');
      }
    }
  }

  // 2. 迁移 focus.md + inbox.md -> active.md
  const activePath = path.join(memDir, 'active.md');
  const existingActive = await readTextIfExists(activePath);
  if (!isOwnedAssistantLayerFile(existingActive)) {
    const focusRaw = await readTextIfExists(path.join(memDir, 'focus.md'));
    const inboxRaw = await readTextIfExists(path.join(memDir, 'inbox.md'));
    const hasLegacyActive = Boolean(extractMeaningfulAssistantBody(focusRaw) || extractMeaningfulAssistantBody(inboxRaw));
    if (hasLegacyActive) {
      const items = [];
      const seenTitles = new Set();
      const pushUnique = (text, status, source, confidence) => {
        const key = text.toLowerCase();
        if (!key || seenTitles.has(key)) return;
        seenTitles.add(key);
        items.push({
          id: newEntryId('act', now),
          hasExplicitId: true,
          title: text,
          status,
          confidence,
          source,
          updatedAt: today,
        });
      };
      for (const sec of extractSectionsByH2(focusRaw)) {
        const status = /暂缓|Not\s*Now/i.test(sec.heading) ? 'paused' : 'active';
        for (const text of extractSectionEntries(sec.lines)) {
          pushUnique(text, status, 'legacy:focus.md', 'fact');
        }
      }
      for (const sec of extractSectionsByH2(inboxRaw)) {
        const status = /灵感|暂存/.test(sec.heading) ? 'paused' : 'active';
        for (const text of extractSectionEntries(sec.lines)) {
          pushUnique(text, status, 'legacy:inbox.md', 'observation');
        }
      }
      if (items.length > 0) {
        await writeFileAtomicFsync(activePath, renderActiveMarkdown(items, { includeSeedMarker: false }));
        migratedFiles.push('active.md');
      }
    }
  }

  return { scratchDir, memoryDir: memDir, migratedFiles };
}

/**
 * 遗忘墓碑存储（<controlRoot>/.fleet/assistant-forgotten.json）：
 * 用于拦截不可篡改的历史对话（sessions）或残留检索切片重新把用户要求忘记的内容带回来。
 */
export class AssistantForgottenStore {
  constructor({ controlRoot, now = () => new Date() } = {}) {
    this.filePath = path.join(controlRoot, '.fleet', 'assistant-forgotten.json');
    this.now = now;
    this.#cache = null;
    this.#writeQueue = Promise.resolve();
  }

  #cache;
  #writeQueue;

  async load() {
    if (this.#cache) return this.#cache;
    let data = { version: 1, terms: [], sessionIds: [] };
    if (existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(await readFile(this.filePath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          data = {
            version: 1,
            terms: Array.isArray(parsed.terms) ? parsed.terms.filter((t) => t && typeof t.term === 'string' && t.term.trim()) : [],
            sessionIds: Array.isArray(parsed.sessionIds) ? parsed.sessionIds.filter((s) => s && typeof s.sessionId === 'string' && s.sessionId.trim()) : [],
          };
        }
      } catch { /* 损坏文件回退空表 */ }
    }
    this.#cache = data;
    return this.#cache;
  }

  async #save(data) {
    const trimmed = {
      version: 1,
      terms: data.terms.slice(-200),
      sessionIds: data.sessionIds.slice(-200),
    };
    await writeFileAtomicFsync(this.filePath, `${JSON.stringify(trimmed, null, 2)}\n`);
    this.#cache = trimmed;
    return trimmed;
  }

  async addTerms(terms, { scope = 'all' } = {}) {
    const incoming = (Array.isArray(terms) ? terms : [terms])
      .map((t) => String(t ?? '').trim())
      .filter((t) => t.length >= 2);
    if (incoming.length === 0) return this.load();
    const run = this.#writeQueue.then(async () => {
      const data = await this.load();
      const nextTerms = data.terms.slice();
      const seen = new Set(nextTerms.map((t) => t.term.toLowerCase()));
      const at = this.now().toISOString();
      for (const term of incoming) {
        const key = term.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        nextTerms.push({ id: `fgt-${shortToken()}`, term: term.slice(0, 120), scope, at });
      }
      return this.#save({ ...data, terms: nextTerms });
    });
    this.#writeQueue = run.catch(() => {});
    return run;
  }

  async addSessionId(sessionId) {
    const sid = String(sessionId ?? '').trim();
    if (!sid) return this.load();
    const run = this.#writeQueue.then(async () => {
      const data = await this.load();
      if (data.sessionIds.some((s) => s.sessionId === sid)) return data;
      const nextSessions = [...data.sessionIds, { id: `fgs-${shortToken()}`, sessionId: sid, at: this.now().toISOString() }];
      return this.#save({ ...data, sessionIds: nextSessions });
    });
    this.#writeQueue = run.catch(() => {});
    return run;
  }

  async list() {
    const data = await this.load();
    return {
      terms: data.terms.map((t) => ({ ...t })),
      sessionIds: data.sessionIds.map((s) => ({ ...s })),
    };
  }

  async removeTerm(id) {
    const targetId = String(id ?? '').trim();
    if (!targetId) return false;
    const run = this.#writeQueue.then(async () => {
      const data = await this.load();
      const nextTerms = data.terms.filter((t) => t.id !== targetId);
      if (nextTerms.length === data.terms.length) return false;
      await this.#save({ ...data, terms: nextTerms });
      return true;
    });
    this.#writeQueue = run.catch(() => false);
    return run;
  }

  async removeSessionId(id) {
    const targetId = String(id ?? '').trim();
    if (!targetId) return false;
    const run = this.#writeQueue.then(async () => {
      const data = await this.load();
      const nextSessions = data.sessionIds.filter((s) => s.id !== targetId && s.sessionId !== targetId);
      if (nextSessions.length === data.sessionIds.length) return false;
      await this.#save({ ...data, sessionIds: nextSessions });
      return true;
    });
    this.#writeQueue = run.catch(() => false);
    return run;
  }

  matchesTextSync(text, snapshot = null) {
    const data = snapshot ?? this.#cache;
    if (!data || !Array.isArray(data.terms) || data.terms.length === 0) return false;
    const hay = String(text ?? '').toLowerCase();
    if (!hay) return false;
    return data.terms.some((t) => t?.term && hay.includes(t.term.toLowerCase()));
  }

  isSessionForgottenSync(sessionId, snapshot = null) {
    const data = snapshot ?? this.#cache;
    if (!data || !sessionId || !Array.isArray(data.sessionIds)) return false;
    return data.sessionIds.some((s) => s.sessionId === sessionId);
  }

  filterLinesSync(text, snapshot = null) {
    const data = snapshot ?? this.#cache;
    const raw = String(text ?? '');
    if (!raw || !data || !Array.isArray(data.terms) || data.terms.length === 0) return raw;
    return raw
      .split(/\r?\n/)
      .filter((line) => !this.matchesTextSync(line, data))
      .join('\n');
  }

  async matchesText(text) {
    return this.matchesTextSync(text, await this.load());
  }

  async isSessionForgotten(sessionId) {
    return this.isSessionForgottenSync(sessionId, await this.load());
  }

  async filterLines(text) {
    return this.filterLinesSync(text, await this.load());
  }
}

export class AssistantMemoryStore {
  #service;
  #forgotten;
  #lock = Promise.resolve();

  constructor(service) {
    this.#service = service;
    this.#forgotten = new AssistantForgottenStore({
      controlRoot: service.controlRoot,
      now: service.now,
    });
  }

  get forgottenStore() {
    return this.#forgotten;
  }

  #withLock(fn) {
    const run = this.#lock.catch(() => {}).then(fn);
    this.#lock = run.catch(() => {});
    return run;
  }

  async #resolveDirs() {
    const settings = await this.#service.home.readSettings();
    const assistantDir = this.#service.home.effectiveAssistantPath(settings);
    const memDir = path.join(assistantDir, '.memory');
    const scratchDir = path.join(assistantDir, 'scratch');
    const deliverablesDir = path.join(assistantDir, 'artifacts');
    await mkdir(scratchDir, { recursive: true });
    await mkdir(deliverablesDir, { recursive: true });
    await mkdir(memDir, { recursive: true });
    for (const sub of ['people', 'topics', 'artifacts', 'evidence', 'journal']) {
      await mkdir(path.join(memDir, sub), { recursive: true });
    }
    const memReal = await realpath(memDir).catch(() => path.resolve(memDir));
    const deliverablesReal = await realpath(deliverablesDir).catch(() => path.resolve(deliverablesDir));
    return { settings, assistantDir, memDir, scratchDir, deliverablesDir, memReal, deliverablesReal };
  }

  async #resolveSafeMemPath(memDir, memReal, relDoc) {
    if (isUnsafeRelPath(relDoc)) {
      throw new FleetServiceError('INVALID_INPUT', `invalid or unsafe assistant memory path: ${String(relDoc ?? '')}`);
    }
    const norm = String(relDoc).trim().replace(/^(\.\/)+/, '').replace(/\\/g, '/');
    const target = path.resolve(memDir, norm);
    if (!isInsideDir(path.resolve(memDir), target)) {
      throw new FleetServiceError('INVALID_INPUT', `path escapes assistant .memory directory: ${relDoc}`);
    }
    if (existsSync(target)) {
      const targetReal = await realpath(target);
      if (!isInsideDir(memReal, targetReal)) {
        throw new FleetServiceError('INVALID_INPUT', `symlink escapes assistant .memory directory: ${relDoc}`);
      }
      return { norm, target, targetReal };
    }
    const parentReal = await realpath(path.dirname(target)).catch(() => path.resolve(path.dirname(target)));
    if (!isInsideDir(memReal, parentReal)) {
      throw new FleetServiceError('INVALID_INPUT', `parent directory escapes assistant .memory: ${relDoc}`);
    }
    return { norm, target, targetReal: target };
  }

  async #appendEvidenceLine({ memDir, type, confidence = 'fact', source = null, summary, now = null }) {
    const dt = now ?? this.#service.now();
    const ym = formatYearMonth(dt);
    const ymd = formatDateYmd(dt);
    const file = path.join(memDir, 'evidence', `${ym}.md`);
    let existing = await readTextIfExists(file);
    if (!existing.trim()) {
      existing = `# Evidence（${ym}）\n\n> 个人助理第 4 层证据与变更记录（只追加，不篡改）。\n\n`;
    }
    const tags = [`可信:${CONF_TO_ZH[confidence] ?? '事实'}`];
    if (source) tags.push(`来源:${String(source).replace(/[\r\n|[\]]+/g, ' ').trim().slice(0, 80)}`);
    const cleanSummary = String(summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 400);
    const sep = existing.endsWith('\n') ? '' : '\n';
    await writeFileAtomicFsync(file, `${existing}${sep}- [${ymd}] [${type}] ${cleanSummary} [${tags.join(' | ')}]\n`);
    return `evidence/${ym}.md`;
  }

  async #readCoreWithFallback(memDir) {
    const coreRaw = await readTextIfExists(path.join(memDir, 'core.md'));
    if (isOwnedAssistantLayerFile(coreRaw)) {
      return { text: coreRaw, source: 'core.md', sections: parseCoreSections(coreRaw) };
    }
    const profRaw = await readTextIfExists(path.join(memDir, 'profile.md'));
    const prefRaw = await readTextIfExists(path.join(memDir, 'preferences.md'));
    if (extractMeaningfulAssistantBody(profRaw) || extractMeaningfulAssistantBody(prefRaw)) {
      const profile = [];
      for (const sec of extractSectionsByH2(profRaw)) profile.push(...extractSectionEntries(sec.lines));
      const habits = [];
      const principles = [];
      const ignoreLegacyPrefDefaults = prefRaw.includes(ASSISTANT_SEED_MARKER);
      for (const sec of extractSectionsByH2(prefRaw)) {
        const entries = extractSectionEntries(sec.lines, { ignoreLegacyPrefDefaults });
        if (/原则|底线|红线|坑|提醒/.test(sec.heading)) principles.push(...entries);
        else habits.push(...entries);
      }
      if (profile.length + habits.length + principles.length > 0) {
        return {
          text: renderCoreMarkdown({ profile, habits, principles }, { includeSeedMarker: false }),
          source: 'legacy',
          sections: { profile, habits, principles },
        };
      }
    }
    return { text: '', source: null, sections: { profile: [], habits: [], principles: [] } };
  }

  async #readActiveWithFallback(memDir) {
    const activeRaw = await readTextIfExists(path.join(memDir, 'active.md'));
    if (isOwnedAssistantLayerFile(activeRaw)) {
      return { text: activeRaw, source: 'active.md', items: parseActiveItems(activeRaw) };
    }
    const focusRaw = await readTextIfExists(path.join(memDir, 'focus.md'));
    const inboxRaw = await readTextIfExists(path.join(memDir, 'inbox.md'));
    if (extractMeaningfulAssistantBody(focusRaw) || extractMeaningfulAssistantBody(inboxRaw)) {
      const items = [];
      const seenTitles = new Set();
      const pushUnique = (idPrefix, text, status, source, confidence) => {
        const key = text.toLowerCase();
        if (!key || seenTitles.has(key)) return;
        seenTitles.add(key);
        items.push({ id: `${idPrefix}-${items.length + 1}`, hasExplicitId: false, title: text, status, due: null, project: null, owner: null, confidence, source, updatedAt: null, superseded: false });
      };
      for (const sec of extractSectionsByH2(focusRaw)) {
        const status = /暂缓|Not\s*Now/i.test(sec.heading) ? 'paused' : 'active';
        for (const text of extractSectionEntries(sec.lines)) {
          pushUnique('legacy-f', text, status, 'legacy:focus.md', 'fact');
        }
      }
      for (const sec of extractSectionsByH2(inboxRaw)) {
        const status = /灵感|暂存/.test(sec.heading) ? 'paused' : 'active';
        for (const text of extractSectionEntries(sec.lines)) {
          pushUnique('legacy-i', text, status, 'legacy:inbox.md', 'observation');
        }
      }
      if (items.length > 0) {
        return {
          text: renderActiveMarkdown(items, { includeSeedMarker: false }),
          source: 'legacy',
          items,
        };
      }
    }
    return { text: '', source: null, items: [] };
  }

  async #scanKnowledgeDir(memDir, memReal, category, { includeExpired = false, forgottenSnap = null } = {}) {
    const dir = path.join(memDir, category);
    if (!existsSync(dir)) return [];
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const today = formatDateYmd(this.#service.now());
    const out = [];
    const sorted = entries
      .filter((e) => e.isFile() && e.name.endsWith('.md') && !e.name.includes('.bak-'))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, MAX_KNOWLEDGE_FILES_PER_CAT);

    for (const ent of sorted) {
      const fullPath = path.join(dir, ent.name);
      const real = await realpath(fullPath).catch(() => null);
      if (!real || !isInsideDir(memReal, real)) continue;
      const st = await stat(real).catch(() => null);
      if (!st || !st.isFile()) continue;
      const raw = await readFile(real, 'utf8').catch(() => '');
      const topLines = raw.split(/\r?\n/).slice(0, 16);
      let title = ent.name.replace(/\.md$/i, '');
      let summary = '';
      let expiresAt = null;
      let artifactPath = null;
      for (const l of topLines) {
        const t = l.trim();
        if (t.startsWith('# ')) title = t.slice(2).trim();
        else if (/^>\s*摘要[：:]/.test(t)) summary = t.replace(/^>\s*摘要[：:]\s*/, '').trim();
        else if (/^>\s*有效期至[：:]/.test(t)) expiresAt = normalizeIsoDate(t.replace(/^>\s*有效期至[：:]\s*/, '').trim());
        else if (/^>\s*成品路径[：:]/.test(t)) artifactPath = t.replace(/^>\s*成品路径[：:]\s*/, '').trim();
      }
      if (forgottenSnap && (this.#forgotten.matchesTextSync(title, forgottenSnap) || this.#forgotten.matchesTextSync(summary, forgottenSnap))) {
        continue;
      }
      const expired = Boolean(expiresAt && expiresAt < today);
      if (expired && !includeExpired) continue;
      out.push({
        slug: ent.name.replace(/\.md$/i, ''),
        relPath: `${category}/${ent.name}`,
        title,
        summary,
        updatedAt: st.mtime.toISOString(),
        ...(expiresAt ? { expiresAt } : {}),
        ...(artifactPath ? { artifactPath } : {}),
        expired,
      });
    }
    return out;
  }

  async isColdStart(assistantPath = null) {
    const targetDir = assistantPath || this.#service.home.effectiveAssistantPath(await this.#service.home.readSettings().catch(() => null));
    const memDir = path.join(targetDir, '.memory');
    const coreRaw = await readTextIfExists(path.join(memDir, 'core.md'));
    const activeRaw = await readTextIfExists(path.join(memDir, 'active.md'));
    if (extractMeaningfulAssistantBody(coreRaw) || extractMeaningfulAssistantBody(activeRaw)) {
      return false;
    }
    if (!isOwnedAssistantLayerFile(coreRaw)) {
      const profileRaw = await readTextIfExists(path.join(memDir, 'profile.md'));
      const prefRaw = await readTextIfExists(path.join(memDir, 'preferences.md'));
      if (extractMeaningfulAssistantBody(profileRaw) || extractMeaningfulAssistantBody(prefRaw)) {
        return false;
      }
    }
    if (!isOwnedAssistantLayerFile(activeRaw)) {
      const focusRaw = await readTextIfExists(path.join(memDir, 'focus.md'));
      const inboxRaw = await readTextIfExists(path.join(memDir, 'inbox.md'));
      if (extractMeaningfulAssistantBody(focusRaw) || extractMeaningfulAssistantBody(inboxRaw)) {
        return false;
      }
    }
    for (const cat of KNOWLEDGE_CATEGORIES) {
      const dir = path.join(memDir, cat);
      if (!existsSync(dir)) continue;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      if (entries.some((e) => e.isFile() && e.name.endsWith('.md') && !e.name.includes('.bak-'))) {
        return false;
      }
    }
    return true;
  }

  async appendPausedIdeas(items, { source = 'dream' } = {}) {
    return this.#withLock(async () => {
      const cleaned = (Array.isArray(items) ? items : [])
        .map((x) => stripBulletMeta(x))
        .filter(Boolean);
      if (cleaned.length === 0) {
        return { appended: 0, addedItems: [], file: null };
      }

      const { assistantDir, memDir } = await this.#resolveDirs();
      const now = this.#service.now();
      const today = formatDateYmd(now);
      await migrateLegacyAssistantMemoryIfNeeded(assistantDir, { now });

      const forgottenSnap = await this.#forgotten.load();
      const current = await this.#readActiveWithFallback(memDir);
      const existingNorm = new Set(
        current.items.map((it) => String(it.title ?? '').trim().toLowerCase()).filter(Boolean),
      );

      const addedItems = [];
      const newItems = [];
      for (const clean of cleaned) {
        const key = clean.toLowerCase();
        if (existingNorm.has(key)) continue;
        if (detectSecret(clean)) continue;
        if (this.#forgotten.matchesTextSync(clean, forgottenSnap)) continue;
        existingNorm.add(key);
        addedItems.push(clean);
        newItems.push({
          id: newEntryId('act', now),
          hasExplicitId: true,
          title: clean,
          status: 'paused',
          due: null,
          project: null,
          owner: null,
          confidence: 'observation',
          source,
          updatedAt: today,
          superseded: false,
        });
      }

      const activePath = path.join(memDir, 'active.md');
      if (addedItems.length === 0) {
        return { appended: 0, addedItems: [], file: activePath };
      }

      await writeFileAtomicFsync(
        activePath,
        renderActiveMarkdown([...current.items, ...newItems], { includeSeedMarker: false }),
      );
      await this.#appendEvidenceLine({
        memDir,
        type: 'dream_ideas',
        confidence: 'observation',
        source,
        summary: `后台整理新增 ${addedItems.length} 条暂存灵感：${addedItems.join('；')}`,
        now,
      });

      await this.#service.refreshAssistantBriefingCache?.().catch(() => {});
      const recallIndex = this.#service.getRecallIndex?.();
      if (recallIndex && typeof recallIndex.syncSources === 'function') {
        await recallIndex.syncSources().catch(() => {});
      }

      return { appended: addedItems.length, addedItems, file: activePath };
    });
  }

  async #resolveDirsReadOnly() {
    const settings = await this.#service.home.readSettings();
    const assistantDir = this.#service.home.effectiveAssistantPath(settings);
    const memDir = path.join(assistantDir, '.memory');
    const scratchDir = path.join(assistantDir, 'scratch');
    const deliverablesDir = path.join(assistantDir, 'artifacts');
    const memReal = existsSync(memDir)
      ? await realpath(memDir).catch(() => path.resolve(memDir))
      : path.resolve(memDir);
    const deliverablesReal = existsSync(deliverablesDir)
      ? await realpath(deliverablesDir).catch(() => path.resolve(deliverablesDir))
      : path.resolve(deliverablesDir);
    return { settings, assistantDir, memDir, scratchDir, deliverablesDir, memReal, deliverablesReal };
  }

  async read({ layer = 'overview', doc = null, includeExpired = false, maxChars = 8192 } = {}) {
    const { memDir, scratchDir, deliverablesDir, memReal, deliverablesReal } = await this.#resolveDirsReadOnly();
    const forgottenSnap = await this.#forgotten.load();
    const cap = Math.min(Math.max(Number(maxChars) || 8192, 256), MAX_READ_BYTES);

    if (typeof doc === 'string' && doc.trim()) {
      const rawRel = doc.trim().replace(/^\.memory\//i, '');
      const { norm, target } = await this.#resolveSafeMemPath(memDir, memReal, rawRel);
      let resolvedTarget = target;
      let resolvedNorm = norm;
      if (!existsSync(resolvedTarget) && norm.startsWith('artifacts/')) {
        const subName = norm.slice('artifacts/'.length);
        if (subName && !subName.includes('/') && !subName.includes('..') && existsSync(deliverablesDir)) {
          const candidate = path.resolve(deliverablesDir, subName);
          if (isInsideDir(path.resolve(deliverablesDir), candidate) && existsSync(candidate)) {
            const realCand = await realpath(candidate).catch(() => null);
            if (realCand && isInsideDir(deliverablesReal, realCand)) {
              resolvedTarget = realCand;
              resolvedNorm = `artifacts/${subName}`;
            }
          }
        }
      }
      if (!existsSync(resolvedTarget)) {
        throw new FleetServiceError('DOC_NOT_FOUND', `assistant memory doc not found: ${norm}`);
      }
      const st = await stat(resolvedTarget);
      const raw = await readFile(resolvedTarget, 'utf8');
      const filtered = this.#forgotten.filterLinesSync(raw, forgottenSnap);
      const redacted = await this.#service.redactText(filtered, { maxChars: cap });
      return {
        ok: true,
        doc: resolvedNorm,
        updatedAt: st.mtime.toISOString(),
        truncated: filtered.length > cap,
        content: redacted,
      };
    }

    const core = await this.#readCoreWithFallback(memDir);
    const active = await this.#readActiveWithFallback(memDir);
    const filterArr = (arr) => arr.filter((line) => !this.#forgotten.matchesTextSync(line, forgottenSnap));
    const coreClean = {
      source: core.source,
      profile: filterArr(core.sections.profile),
      habits: filterArr(core.sections.habits),
      principles: filterArr(core.sections.principles),
    };
    const activeItems = active.items.filter((it) => !this.#forgotten.matchesTextSync(it.title, forgottenSnap));
    const knowledgeMap = {
      people: await this.#scanKnowledgeDir(memDir, memReal, 'people', { includeExpired, forgottenSnap }),
      topics: await this.#scanKnowledgeDir(memDir, memReal, 'topics', { includeExpired, forgottenSnap }),
      artifacts: await this.#scanKnowledgeDir(memDir, memReal, 'artifacts', { includeExpired, forgottenSnap }),
    };

    const listDirMd = async (sub) => {
      const dir = path.join(memDir, sub);
      if (!existsSync(dir)) return [];
      return (await readdir(dir).catch(() => []))
        .filter((f) => f.endsWith('.md'))
        .sort()
        .map((f) => `${sub}/${f}`);
    };
    const evidenceFiles = [
      ...(await listDirMd('evidence')),
      ...(await listDirMd('journal')),
    ];

    const out = {
      ok: true,
      layer,
      scratchDir,
      core: coreClean,
      active: { source: active.source, items: activeItems },
      knowledgeMap,
      evidenceFiles,
    };
    if (layer === 'core') return { ok: true, layer, core: coreClean };
    if (layer === 'active') return { ok: true, layer, active: out.active };
    if (KNOWLEDGE_CATEGORIES.includes(layer)) return { ok: true, layer, items: knowledgeMap[layer] };
    if (layer === 'evidence') return { ok: true, layer, evidenceFiles };
    return out;
  }

  async write(params = {}) {
    return this.#withLock(async () => {
      const {
        action,
        section = null,
        entryId = null,
        content = '',
        title = '',
        status = 'active',
        due = null,
        expiresAt = null,
        owner = null,
        project = null,
        category = null,
        slug = null,
        summary = '',
        artifactPath = null,
        replaceBody = false,
        confidence = 'fact',
        source = null,
        supersedesId = null,
        supersedesText = null,
        reason = null,
        doc = null,
        userConfirmed = false,
        callerRole = 'assistant',
        outcome = 'completed',
        skipRefresh = false,
      } = params;

      if (typeof action !== 'string' || !action.trim()) {
        throw new FleetServiceError('INVALID_INPUT', 'action is required');
      }
      const normConf = CONFIDENCE_LEVELS.includes(confidence) ? confidence : 'fact';
      const checkSecrets = [content, title, summary, reason, source, owner, project].filter(Boolean).join('\n');
      const secretHit = detectSecret(checkSecrets);
      if (secretHit) {
        throw new FleetServiceError('SECRET_DETECTED', `拒绝写入疑似密钥/凭据（${secretHit}）`);
      }

      const { assistantDir, memDir, memReal } = await this.#resolveDirs();
      const now = this.#service.now();
      const today = formatDateYmd(now);
      await migrateLegacyAssistantMemoryIfNeeded(assistantDir, { now }).catch(() => {});

      // 后台整理写入严格受遗忘墓碑拦截，绝不复活用户已要求遗忘的内容
      if (callerRole === 'background' && action !== 'complete_active') {
        const forgottenSnap = await this.#forgotten.load();
        const candidateText = [title, content, summary].filter(Boolean).join('\n');
        if (candidateText && this.#forgotten.matchesTextSync(candidateText, forgottenSnap)) {
          return { ok: true, skipped: true, reason: 'forgotten_blocked', action };
        }
      }

      let result = null;
      let evidenceFile = null;

      if (action === 'upsert_core') {
        const targetSec = CORE_SECTIONS.includes(section) ? section : 'profile';
        if (targetSec === 'principles') {
          if (callerRole === 'background') {
            throw new FleetServiceError('CORE_PRINCIPLES_PROTECTED', '后台整理禁止修改核心原则与底线');
          }
          if (userConfirmed !== true) {
            throw new FleetServiceError('CONFIRMATION_REQUIRED', '修改核心原则与底线需要用户明确确认（user_confirmed: true）');
          }
        }
        const cleanContent = stripBulletMeta(content || title);
        if (!cleanContent) {
          throw new FleetServiceError('INVALID_INPUT', 'content is required for upsert_core');
        }
        const corePath = path.join(memDir, 'core.md');
        const current = await this.#readCoreWithFallback(memDir);
        const sections = {
          profile: current.sections.profile.slice(),
          habits: current.sections.habits.slice(),
          principles: current.sections.principles.slice(),
        };
        const formatted = `${cleanContent}${formatMetaTags({ confidence: normConf, source, updatedAt: today })}`;
        const list = sections[targetSec];
        const dupIdx = list.findIndex((x) => x.startsWith(cleanContent) || (entryId && x.includes(`[${entryId}]`)));
        if (dupIdx >= 0) list[dupIdx] = formatted;
        else list.push(formatted);
        await writeFileAtomicFsync(corePath, renderCoreMarkdown(sections, { includeSeedMarker: false }));
        evidenceFile = await this.#appendEvidenceLine({
          memDir, type: 'core_updated', confidence: normConf, source: source || callerRole,
          summary: `更新核心记忆(${targetSec})：${cleanContent}`, now,
        });
        result = { ok: true, action, doc: 'core.md', section: targetSec, evidenceFile };
      } else if (action === 'upsert_active') {
        const cleanTitle = stripBulletMeta(title || content);
        if (!cleanTitle) {
          throw new FleetServiceError('INVALID_INPUT', 'title or content is required for upsert_active');
        }
        const normStatus = ACTIVE_STATUSES.includes(status) ? status : 'active';
        const normDue = normalizeIsoDate(due);
        const activePath = path.join(memDir, 'active.md');
        const current = await this.#readActiveWithFallback(memDir);
        const items = current.items.slice();
        const id = (typeof entryId === 'string' && entryId.trim()) ? entryId.trim().slice(0, 48) : newEntryId('act', now);
        const existingIdx = items.findIndex((it) => it.id === id);
        const nextItem = {
          id,
          hasExplicitId: true,
          title: cleanTitle,
          status: normStatus,
          due: normDue ?? (existingIdx >= 0 ? items[existingIdx].due : null),
          project: project ? String(project).trim().slice(0, 64) : (existingIdx >= 0 ? items[existingIdx].project : null),
          owner: owner ? String(owner).trim().slice(0, 64) : (existingIdx >= 0 ? items[existingIdx].owner : null),
          confidence: normConf,
          source: source ? String(source).trim().slice(0, 80) : (existingIdx >= 0 ? items[existingIdx].source : callerRole),
          updatedAt: today,
          superseded: false,
        };
        if (existingIdx >= 0) items[existingIdx] = nextItem;
        else items.push(nextItem);
        await writeFileAtomicFsync(activePath, renderActiveMarkdown(items, { includeSeedMarker: false }));
        evidenceFile = await this.#appendEvidenceLine({
          memDir, type: existingIdx >= 0 ? 'active_updated' : 'active_added', confidence: normConf,
          source: nextItem.source, summary: `[${id}] ${cleanTitle}（${STATUS_TO_ZH[normStatus]}${nextItem.due ? `，期限 ${nextItem.due}` : ''}）`, now,
        });
        result = { ok: true, action, doc: 'active.md', entryId: id, item: nextItem, evidenceFile };
      } else if (action === 'complete_active') {
        const activePath = path.join(memDir, 'active.md');
        const current = await this.#readActiveWithFallback(memDir);
        const items = current.items.slice();
        const matchIdx = items.findIndex((it) => {
          if (entryId && it.id === entryId) return true;
          if (title && it.title.toLowerCase().includes(String(title).trim().toLowerCase())) return true;
          if (content && it.title.toLowerCase().includes(String(content).trim().toLowerCase())) return true;
          return false;
        });
        if (matchIdx === -1) {
          throw new FleetServiceError('MEMORY_NOT_FOUND', `active item not found: ${entryId || title || content}`);
        }
        const [removed] = items.splice(matchIdx, 1);
        await writeFileAtomicFsync(activePath, renderActiveMarkdown(items, { includeSeedMarker: false }));
        const evType = outcome === 'cancelled' ? 'cancelled' : 'completed';
        evidenceFile = await this.#appendEvidenceLine({
          memDir, type: evType, confidence: normConf, source: source || callerRole,
          summary: `[${removed.id}] ${removed.title}${reason ? `（${reason}）` : ''}`, now,
        });
        result = { ok: true, action, doc: 'active.md', removedEntryId: removed.id, outcome: evType, evidenceFile };
      } else if (action === 'upsert_knowledge') {
        if (!KNOWLEDGE_CATEGORIES.includes(category)) {
          throw new FleetServiceError('INVALID_INPUT', `category must be one of ${KNOWLEDGE_CATEGORIES.join('|')}`);
        }
        const safeSlug = sanitizeSlug(slug || title);
        const relDoc = `${category}/${safeSlug}.md`;
        const { target } = await this.#resolveSafeMemPath(memDir, memReal, relDoc);
        const normExp = normalizeIsoDate(expiresAt);
        const cleanTitle = stripBulletMeta(title || safeSlug);
        const cleanSummary = stripBulletMeta(summary);
        const cleanBody = String(content ?? '').trim();

        let nextDoc = '';
        const cleanArtifactPath = typeof artifactPath === 'string' && artifactPath.trim() ? artifactPath.trim() : null;
        const cleanLinkedId = typeof entryId === 'string' && entryId.trim() ? entryId.trim().slice(0, 48) : null;
        if (existsSync(target) && replaceBody !== true) {
          const existing = await readFile(target, 'utf8');
          const lines = existing.split(/\r?\n/);
          let updatedSummary = false;
          let updatedExp = false;
          let updatedArtifact = false;
          let updatedLinked = false;
          const outLines = lines.map((l) => {
            if (cleanSummary && /^>\s*摘要[：:]/.test(l.trim())) {
              updatedSummary = true;
              return `> 摘要：${cleanSummary}`;
            }
            if (normExp && /^>\s*有效期至[：:]/.test(l.trim())) {
              updatedExp = true;
              return `> 有效期至：${normExp}`;
            }
            if (cleanArtifactPath && /^>\s*成品路径[：:]/.test(l.trim())) {
              updatedArtifact = true;
              return `> 成品路径：${cleanArtifactPath}`;
            }
            if (cleanLinkedId && /^>\s*关联事项[：:]/.test(l.trim())) {
              updatedLinked = true;
              return `> 关联事项：${cleanLinkedId}`;
            }
            return l;
          });
          const insertMetaAfterHeader = (lineText) => {
            const hIdx = outLines.findIndex((l) => l.startsWith('# '));
            let pos = hIdx >= 0 ? hIdx + 1 : 0;
            while (pos < outLines.length && outLines[pos].trim().startsWith('>')) pos += 1;
            outLines.splice(pos, 0, lineText);
          };
          if (cleanSummary && !updatedSummary) insertMetaAfterHeader(`> 摘要：${cleanSummary}`);
          if (normExp && !updatedExp) insertMetaAfterHeader(`> 有效期至：${normExp}`);
          if (cleanArtifactPath && !updatedArtifact) insertMetaAfterHeader(`> 成品路径：${cleanArtifactPath}`);
          if (cleanLinkedId && !updatedLinked) insertMetaAfterHeader(`> 关联事项：${cleanLinkedId}`);
          nextDoc = outLines.join('\n').trimEnd();
          if (cleanBody) {
            const cleanBullet = stripBulletMeta(cleanBody);
            const alreadyPresent = existing.toLowerCase().includes(cleanBullet.toLowerCase());
            if (!alreadyPresent) {
              nextDoc += `\n- [${today}] ${cleanBullet}${formatMetaTags({ confidence: normConf, source: source || callerRole })}`;
            }
          }
          nextDoc += '\n';
        } else {
          const hdr = [`# ${cleanTitle}`];
          if (cleanSummary) hdr.push(`> 摘要：${cleanSummary}`);
          if (normExp) hdr.push(`> 有效期至：${normExp}`);
          if (cleanArtifactPath) hdr.push(`> 成品路径：${cleanArtifactPath}`);
          if (cleanLinkedId) hdr.push(`> 关联事项：${cleanLinkedId}`);
          hdr.push('');
          if (cleanBody) {
            hdr.push(`- [${today}] ${stripBulletMeta(cleanBody)}${formatMetaTags({ confidence: normConf, source: source || callerRole })}`);
          }
          nextDoc = `${hdr.join('\n').trimEnd()}\n`;
        }
        await writeFileAtomicFsync(target, nextDoc);
        evidenceFile = await this.#appendEvidenceLine({
          memDir, type: 'knowledge_updated', confidence: normConf, source: source || callerRole,
          summary: `更新知识地图 ${relDoc}：${cleanSummary || cleanTitle}`, now,
        });
        result = { ok: true, action, doc: relDoc, slug: safeSlug, ...(cleanArtifactPath ? { artifactPath: cleanArtifactPath } : {}), evidenceFile };
      } else if (action === 'supersede') {
        const cleanNew = stripBulletMeta(content || title);
        if (!cleanNew) {
          throw new FleetServiceError('INVALID_INPUT', 'content is required for supersede');
        }
        const relDoc = typeof doc === 'string' && doc.trim()
          ? doc.trim().replace(/^\.memory\//i, '')
          : (category && slug ? `${category}/${sanitizeSlug(slug)}.md` : 'core.md');
        const { norm, target } = await this.#resolveSafeMemPath(memDir, memReal, relDoc);
        if (norm === 'core.md') {
          const current = await this.#readCoreWithFallback(memDir);
          const isPrincipleTarget = section === 'principles' || (supersedesText && current.sections.principles.some((p) => p.includes(supersedesText)));
          if (isPrincipleTarget) {
            if (callerRole === 'background') {
              throw new FleetServiceError('CORE_PRINCIPLES_PROTECTED', '后台整理禁止修改核心原则与底线');
            }
            if (userConfirmed !== true) {
              throw new FleetServiceError('CONFIRMATION_REQUIRED', '取代核心原则与底线需要用户明确确认（user_confirmed: true）');
            }
          }
        }
        if (!existsSync(target)) {
          throw new FleetServiceError('DOC_NOT_FOUND', `target doc not found for supersede: ${norm}`);
        }
        const raw = await readFile(target, 'utf8');
        const lines = raw.split(/\r?\n/);
        let replacedLine = false;
        const matchNeedle = String(supersedesId || supersedesText || '').trim();
        if (!matchNeedle) {
          throw new FleetServiceError('INVALID_INPUT', 'supersedesId or supersedesText is required for supersede');
        }
        const outLines = lines.map((line) => {
          if (replacedLine || !line.includes(matchNeedle) || line.includes('[已取代 @')) return line;
          replacedLine = true;
          return `${line.trimEnd()} [已取代 @ ${today}]`;
        });
        if (!replacedLine) {
          throw new FleetServiceError('MEMORY_NOT_FOUND', `entry to supersede not found in ${norm}`);
        }
        const sepIdx = outLines.length;
        outLines.splice(sepIdx, 0, `- [${today}] ${cleanNew}${formatMetaTags({ confidence: normConf, source: source || callerRole })}`);
        await writeFileAtomicFsync(target, `${outLines.join('\n').trimEnd()}\n`);
        evidenceFile = await this.#appendEvidenceLine({
          memDir, type: 'superseded', confidence: normConf, source: source || callerRole,
          summary: `${norm} 新旧取代（原因：${reason || '信息更新'}）：${cleanNew}`, now,
        });
        result = { ok: true, action, doc: norm, evidenceFile };
      } else if (action === 'save_artifact') {
        return this.#saveArtifactUnlocked({
          slug,
          title,
          summary,
          content,
          project,
          linkedActiveId: entryId,
          source: source || callerRole,
          confidence: normConf,
          callerRole,
          filename: typeof artifactPath === 'string' && artifactPath.trim() ? path.basename(artifactPath.trim()) : null,
          skipRefresh,
        });
      } else if (action === 'append_evidence') {
        const cleanContent = stripBulletMeta(content || title);
        if (!cleanContent) {
          throw new FleetServiceError('INVALID_INPUT', 'content is required for append_evidence');
        }
        evidenceFile = await this.#appendEvidenceLine({
          memDir, type: 'note', confidence: normConf, source: source || callerRole, summary: cleanContent, now,
        });
        result = { ok: true, action, doc: evidenceFile, evidenceFile };
      } else {
        throw new FleetServiceError('INVALID_INPUT', `unsupported assistant memory action: ${action}`);
      }

      if (!skipRefresh) {
        await this.#service.refreshAssistantBriefingCache?.().catch(() => {});
        const recallIndex = this.#service.getRecallIndex?.();
        if (recallIndex && typeof recallIndex.syncSources === 'function') {
          await recallIndex.syncSources().catch(() => {});
        }
      }
      return result;
    });
  }

  /**
   * 落盘一份正式交付成品到 <assistantDir>/artifacts/ 并同步登记到 .memory/artifacts/<slug>.md 知识地图目录。
   */
  async saveArtifact(opts = {}) {
    return this.#withLock(() => this.#saveArtifactUnlocked(opts));
  }

  async #saveArtifactUnlocked({
    slug = null,
    title = '',
    summary = '',
    content = '',
    project = null,
    linkedActiveId = null,
    source = 'assistant',
    confidence = 'fact',
    callerRole = 'assistant',
    filename = null,
    skipRefresh = false,
  } = {}) {
    const cleanTitle = stripBulletMeta(title || slug);
    const cleanBody = String(content ?? '').trim();
    if (!cleanTitle || !cleanBody) {
      throw new FleetServiceError('INVALID_INPUT', 'title and content are required to save artifact');
    }
    const secretHit = detectSecret([cleanTitle, summary, cleanBody, project].filter(Boolean).join('\n'));
    if (secretHit) {
      throw new FleetServiceError('SECRET_DETECTED', `拒绝写入疑似密钥/凭据（${secretHit}）`);
    }

    const { assistantDir, memDir, deliverablesDir, memReal, deliverablesReal } = await this.#resolveDirs();
    const now = this.#service.now();
    const today = formatDateYmd(now);
    await migrateLegacyAssistantMemoryIfNeeded(assistantDir, { now }).catch(() => {});

    if (callerRole === 'background') {
      const forgottenSnap = await this.#forgotten.load();
      if (this.#forgotten.matchesTextSync(`${cleanTitle}\n${summary}\n${cleanBody}`, forgottenSnap)) {
        return { ok: true, skipped: true, reason: 'forgotten_blocked' };
      }
    }

    const safeSlug = sanitizeSlug(slug || cleanTitle);
    const fileName = (typeof filename === 'string' && filename.trim())
      ? `${sanitizeSlug(filename.replace(/\.md$/i, ''))}.md`
      : `${today}-${safeSlug}.md`;
    const deliverablePath = path.resolve(deliverablesDir, fileName);
    if (!isInsideDir(path.resolve(deliverablesDir), deliverablePath)) {
      throw new FleetServiceError('INVALID_INPUT', `artifact filename escapes deliverables dir: ${fileName}`);
    }
    if (existsSync(deliverablePath)) {
      const realExisting = await realpath(deliverablePath);
      if (!isInsideDir(deliverablesReal, realExisting)) {
        throw new FleetServiceError('INVALID_INPUT', `artifact symlink escapes deliverables dir: ${fileName}`);
      }
    }

    const cleanSummary = stripBulletMeta(summary) || cleanTitle.slice(0, 120);
    const relArtifactPath = `artifacts/${fileName}`;
    const normConf = CONFIDENCE_LEVELS.includes(confidence) ? confidence : 'fact';

    const deliverableDoc = [
      `# ${cleanTitle}`,
      '',
      `> 生成日期：${today}`,
      ...(project ? [`> 关联项目：${stripBulletMeta(project)}`] : []),
      ...(linkedActiveId ? [`> 关联事项：${stripBulletMeta(linkedActiveId)}`] : []),
      `> 来源：${stripBulletMeta(source || callerRole)}`,
      `> 摘要：${cleanSummary}`,
      '',
      cleanBody,
      '',
    ].join('\n');
    await writeFileAtomicFsync(deliverablePath, deliverableDoc);

    const cardRel = `artifacts/${safeSlug}.md`;
    const { target: cardTarget } = await this.#resolveSafeMemPath(memDir, memReal, cardRel);
    const cardDoc = [
      `# ${cleanTitle}`,
      `> 摘要：${cleanSummary}`,
      `> 成品路径：${relArtifactPath}`,
      ...(linkedActiveId ? [`> 关联事项：${stripBulletMeta(linkedActiveId)}`] : []),
      '',
      `- [${today}] 成品已落盘（${relArtifactPath}）${project ? `，关联项目 ${stripBulletMeta(project)}` : ''}${formatMetaTags({ confidence: normConf, source: source || callerRole })}`,
      '',
    ].join('\n');
    await writeFileAtomicFsync(cardTarget, cardDoc);

    const evidenceFile = await this.#appendEvidenceLine({
      memDir,
      type: 'artifact_saved',
      confidence: normConf,
      source: source || callerRole,
      summary: `保存成品「${cleanTitle}」→ ${relArtifactPath}`,
      now,
    });

    if (!skipRefresh) {
      await this.#service.refreshAssistantBriefingCache?.().catch(() => {});
      const recallIndex = this.#service.getRecallIndex?.();
      if (recallIndex && typeof recallIndex.syncSources === 'function') {
        await recallIndex.syncSources().catch(() => {});
      }
    }

    return {
      ok: true,
      action: 'save_artifact',
      slug: safeSlug,
      doc: cardRel,
      artifactPath: relArtifactPath,
      fullPath: deliverablePath,
      evidenceFile,
    };
  }

  async #listAllMemoryFiles(memDir, memReal) {
    const out = [];
    const walk = async (dir) => {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const ent of entries) {
        if (ent.name.includes('.bak-')) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (ent.name === 'scratch') continue;
          await walk(full);
        } else if (ent.isFile() && ent.name.endsWith('.md')) {
          const real = await realpath(full).catch(() => null);
          if (!real || !isInsideDir(memReal, real)) continue;
          out.push({ full, rel: path.relative(memDir, full).replace(/\\/g, '/') });
        }
      }
    };
    await walk(memDir);
    return out.sort((a, b) => a.rel.localeCompare(b.rel));
  }

  async forget({ entryId = null, doc = null, query = null, sessionId = null, blockRecall = true, dryRun = false, userConfirmed = false } = {}) {
    return this.#withLock(async () => {
      const cleanEntryId = typeof entryId === 'string' && entryId.trim() ? entryId.trim() : null;
      const cleanDoc = typeof doc === 'string' && doc.trim() ? doc.trim().replace(/^\.memory\//i, '') : null;
      const cleanQuery = typeof query === 'string' && query.trim() ? query.trim() : null;
      const cleanSessionId = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : null;

      if (!cleanEntryId && !cleanDoc && !cleanQuery && !cleanSessionId) {
        throw new FleetServiceError('INVALID_INPUT', 'at least one of entryId, doc, query, or sessionId is required');
      }

      const { memDir, deliverablesDir, memReal, deliverablesReal } = await this.#resolveDirs();
      let deleteDocTarget = null;
      let deleteDeliverableTargets = [];
      if (cleanDoc) {
        const checked = await this.#resolveSafeMemPath(memDir, memReal, cleanDoc);
        if (checked.norm === 'core.md' || checked.norm === 'active.md' || LEGACY_FILES.includes(checked.norm)) {
          throw new FleetServiceError('INVALID_INPUT', `cannot delete core file ${checked.norm} as a whole; pass entryId or query instead`);
        }
        const topDir = checked.norm.split('/')[0];
        if (!KNOWLEDGE_CATEGORIES.includes(topDir)) {
          throw new FleetServiceError('INVALID_INPUT', `whole-file delete only allowed under ${KNOWLEDGE_CATEGORIES.join('/')}`);
        }
        deleteDocTarget = checked;
        if (topDir === 'artifacts' && existsSync(checked.target)) {
          const cardRaw = await readFile(checked.target, 'utf8').catch(() => '');
          const m = cardRaw.match(/^>\s*成品路径[：:]\s*artifacts\/([^\s/\r\n]+\.md)/m);
          if (m?.[1]) {
            const linked = path.resolve(deliverablesDir, m[1]);
            if (isInsideDir(path.resolve(deliverablesDir), linked) && existsSync(linked)) {
              const realLinked = await realpath(linked).catch(() => null);
              if (realLinked && isInsideDir(deliverablesReal, realLinked)) {
                deleteDeliverableTargets.push({ full: realLinked, rel: `artifacts/${m[1]}` });
              }
            }
          }
        }
      }

      const needles = [cleanEntryId, cleanQuery, cleanSessionId].filter(Boolean).map((x) => x.toLowerCase());
      const matchesLine = (line) => {
        const lower = String(line ?? '').toLowerCase();
        return needles.some((n) => lower.includes(n));
      };

      const allFiles = await this.#listAllMemoryFiles(memDir, memReal);
      const affectedFiles = [];
      let matchedCount = 0;

      if (deleteDocTarget && existsSync(deleteDocTarget.target)) {
        affectedFiles.push({ doc: deleteDocTarget.norm, mode: 'delete-file', count: 1 });
        matchedCount += 1;
      }
      for (const delTarget of deleteDeliverableTargets) {
        affectedFiles.push({ doc: delTarget.rel, mode: 'delete-deliverable', count: 1 });
        matchedCount += 1;
      }

      const fileEdits = [];
      if (needles.length > 0) {
        for (const f of allFiles) {
          if (deleteDocTarget && f.rel === deleteDocTarget.norm) continue;
          const raw = await readFile(f.full, 'utf8').catch(() => '');
          if (!raw) continue;
          const lines = raw.split(/\r?\n/);
          const kept = [];
          let removed = 0;
          for (const line of lines) {
            if (matchesLine(line)) removed += 1;
            else kept.push(line);
          }
          if (removed > 0) {
            matchedCount += removed;
            affectedFiles.push({ doc: f.rel, mode: 'strip-lines', count: removed });
            fileEdits.push({ full: f.full, content: kept.join('\n') });
          }
        }
        // 同步扫描 <assistantDir>/artifacts/*.md 成品文件
        if (existsSync(deliverablesDir)) {
          const delEnts = await readdir(deliverablesDir, { withFileTypes: true }).catch(() => []);
          const alreadyDeleting = new Set(deleteDeliverableTargets.map((d) => d.full));
          for (const ent of delEnts) {
            if (!ent.isFile() || !ent.name.endsWith('.md') || ent.name.includes('.bak-')) continue;
            const full = path.join(deliverablesDir, ent.name);
            const real = await realpath(full).catch(() => null);
            if (!real || !isInsideDir(deliverablesReal, real) || alreadyDeleting.has(real)) continue;
            const raw = await readFile(real, 'utf8').catch(() => '');
            if (!raw) continue;
            const lines = raw.split(/\r?\n/);
            const kept = [];
            let removed = 0;
            for (const line of lines) {
              if (matchesLine(line)) removed += 1;
              else kept.push(line);
            }
            if (removed > 0) {
              matchedCount += removed;
              affectedFiles.push({ doc: `artifacts/${ent.name}`, mode: 'strip-lines', count: removed });
              fileEdits.push({ full: real, content: kept.join('\n') });
            }
          }
        }
      }

      // 扫描 assistant-state.json 缓存与观察记录
      const state = await this.#service.home.readAssistantState();
      let stateHits = 0;
      const nextBlindspots = (state.blindspotCandidates ?? []).filter((c) => {
        const hit = needles.length > 0 && (matchesLine(c.key) || matchesLine(c.pattern) || (c.evidences ?? []).some(matchesLine));
        if (hit) stateHits += 1;
        return !hit;
      });
      const nextStale = (state.latestStaleNotes ?? []).filter((n) => {
        const hit = needles.length > 0 && matchesLine(n);
        if (hit) stateHits += 1;
        return !hit;
      });
      const nextDreams = (state.recentDreams ?? []).map((rec) => {
        const filterL = (arr) => (arr ?? []).filter((x) => {
          const hit = needles.length > 0 && matchesLine(x);
          if (hit) stateHits += 1;
          return !hit;
        });
        return {
          ...rec,
          summary: needles.length > 0 && matchesLine(rec.summary) ? '（相关记录已遗忘）' : rec.summary,
          activeUpdates: filterL(rec.activeUpdates),
          knowledgeUpdates: filterL(rec.knowledgeUpdates),
          evidenceNotes: filterL(rec.evidenceNotes),
          journalBullets: filterL(rec.journalBullets),
          inboxItems: filterL(rec.inboxItems),
          staleMemoryNotes: filterL(rec.staleMemoryNotes),
          blindspotNotes: filterL(rec.blindspotNotes),
        };
      });
      if (stateHits > 0) {
        matchedCount += stateHits;
        affectedFiles.push({ doc: '.fleet/assistant-state.json', mode: 'clean-state', count: stateHits });
      }

      const willBlockRecall = Boolean(blockRecall !== false && (cleanQuery || cleanSessionId));
      if (dryRun === true) {
        return {
          ok: true,
          dryRun: true,
          matchedCount,
          affectedFiles,
          willBlockRecall,
        };
      }

      if (userConfirmed !== true) {
        throw new FleetServiceError('CONFIRMATION_REQUIRED', '彻底遗忘操作不可逆，请向用户确认范围后传 user_confirmed: true 执行');
      }

      // 1. 删除文件或清理匹配行
      if (deleteDocTarget && existsSync(deleteDocTarget.target)) {
        await rm(deleteDocTarget.target, { force: true });
      }
      for (const delTarget of deleteDeliverableTargets) {
        await rm(delTarget.full, { force: true });
      }
      for (const edit of fileEdits) {
        await writeFileAtomicFsync(edit.full, edit.content);
      }

      // 2. 清理 assistant-state.json
      if (stateHits > 0) {
        await this.#service.home.writeAssistantState({
          blindspotCandidates: nextBlindspots,
          latestStaleNotes: nextStale,
          recentDreams: nextDreams,
        });
      }

      // 3. 记录遗忘墓碑，阻止历史对话与检索切片回流
      if (blockRecall !== false) {
        if (cleanQuery) await this.#forgotten.addTerms([cleanQuery], { scope: 'all' });
        if (cleanSessionId) await this.#forgotten.addSessionId(cleanSessionId);
      }

      // 4. 在第 4 层追加脱敏审计记录（绝不复述被遗忘的正文/关键词）
      const refId = `fgt-${shortToken()}`;
      const evidenceFile = await this.#appendEvidenceLine({
        memDir,
        type: 'forgotten',
        confidence: 'fact',
        source: 'user',
        summary: `按用户要求完成全链路遗忘（清理 ${matchedCount} 处记录，ref: ${refId}）`,
        now: this.#service.now(),
      });

      // 5. 同步清除并重建索引与必达底牌缓存
      const recallIndex = this.#service.getRecallIndex?.();
      if (recallIndex) {
        if (typeof recallIndex.purgeAndResyncAssistant === 'function') {
          await recallIndex.purgeAndResyncAssistant().catch(() => {});
        } else if (typeof recallIndex.syncSources === 'function') {
          await recallIndex.syncSources().catch(() => {});
        }
      }
      await this.#service.refreshAssistantBriefingCache?.().catch(() => {});

      return {
        ok: true,
        dryRun: false,
        refId,
        matchedCount,
        affectedFiles,
        blockedRecall: willBlockRecall,
        evidenceFile,
      };
    });
  }

  /**
   * 瘦身版新窗口必达底牌（硬上限 <= 2400 字符）：
   * - 不再堆砌 12 个无关项目的 Git 状态或 NOW.md 正文
   * - 仅携带第 1 层核心 + 第 2 层活跃事项 + 第 3 层极简目录 + 紧凑项目索引
   */
  async buildSlimBriefing() {
    const { settings, memDir, memReal } = await this.#resolveDirsReadOnly();
    const forgottenSnap = await this.#forgotten.load();
    const isCold = await this.isColdStart(this.#service.home.effectiveAssistantPath(settings));

    const sections = ['[Fleet 个人助理必达底牌（极薄热上下文；简单问题直接答，需要背景或项目细节时按需调工具）]'];

    if (isCold) {
      sections.push('尚未建档：日常简单问题直接干脆回答，不要主动推销建档；仅当用户想建立个人档案或盘点全局时，再调用 `fleet_recall({ mode: "bootstrap_digest" })`。');
    } else {
      const core = await this.#readCoreWithFallback(memDir);
      const coreLines = [];
      if (core.sections.profile.length > 0) coreLines.push(`- 身份：${core.sections.profile.slice(0, 3).join('；')}`);
      if (core.sections.habits.length > 0) coreLines.push(`- 习惯：${core.sections.habits.slice(0, 3).join('；')}`);
      if (core.sections.principles.length > 0) coreLines.push(`- 原则：${core.sections.principles.slice(0, 4).join('；')}`);
      const filteredCore = this.#forgotten.filterLinesSync(coreLines.join('\n'), forgottenSnap).trim();
      if (filteredCore) {
        const redactedCore = await this.#service.redactText(filteredCore, { maxChars: 600 });
        sections.push(`## 核心画像与原则\n${redactedCore}`);
      }

      const active = await this.#readActiveWithFallback(memDir);
      const activeItems = active.items
        .filter((it) => !it.superseded && !this.#forgotten.matchesTextSync(it.title, forgottenSnap))
        .slice(0, 12);
      if (activeItems.length > 0) {
        const activeLines = activeItems.map((it) => {
          const extra = [];
          if (it.status && it.status !== 'active') extra.push(STATUS_TO_ZH[it.status] ?? it.status);
          if (it.due) extra.push(`期限:${it.due}`);
          if (it.project) extra.push(it.project);
          const idTag = it.id && !it.id.startsWith('line-') ? `[${it.id}] ` : '';
          return `- ${idTag}${it.title}${extra.length > 0 ? `（${extra.join(' · ')}）` : ''}`;
        });
        const redactedActive = await this.#service.redactText(activeLines.join('\n'), { maxChars: 700 });
        sections.push(`## 此刻挂着的事\n${redactedActive}`);
      }

      const people = await this.#scanKnowledgeDir(memDir, memReal, 'people', { forgottenSnap });
      const topics = await this.#scanKnowledgeDir(memDir, memReal, 'topics', { forgottenSnap });
      const artifacts = await this.#scanKnowledgeDir(memDir, memReal, 'artifacts', { forgottenSnap });
      const mapLines = [];
      if (people.length > 0) {
        mapLines.push(`- 人物：${people.slice(0, 8).map((p) => (p.summary ? `${p.title}(${p.summary.slice(0, 24)})` : p.title)).join('、')}`);
      }
      if (topics.length > 0) {
        mapLines.push(`- 专题：${topics.slice(0, 10).map((t) => (t.summary ? `${t.title}(${t.summary.slice(0, 24)})` : t.title)).join('、')}`);
      }
      if (artifacts.length > 0) {
        mapLines.push(`- 成品：${artifacts.slice(0, 8).map((a) => a.title).join('、')}`);
      }
      if (mapLines.length > 0) {
        sections.push(`## 按需知识地图\n${mapLines.join('\n')}\n（仅目录；需要正文时调 \`fleet_assistant_memory_read\`）`);
      }
    }

    // 极简已接管项目索引：只带名称与 ID，绝不灌注 12 个仓库的 Git 状态或 NOW.md 正文
    const discovered = await this.#service.listDiscoveredWorkspaces().catch(() => []);
    const adopted = discovered.filter((w) => w.adopted).slice(0, 12);
    if (adopted.length > 0) {
      sections.push(`## 已接管项目索引\n${adopted.map((w) => `${w.title || w.id} [${w.id}]`).join(' · ')}`);
    }

    const bots = await this.#service.home.listBots().catch(() => []);
    const experts = bots.filter((b) => b.kind === 'expert').slice(0, 8);
    if (experts.length > 0) {
      sections.push(`## 跨项目专家\n${experts.map((b) => `@${b.name}`).join('、')}`);
    }

    const home = await this.#service.panelHome().catch(() => null);
    const waiting = (home?.activeSessions ?? []).filter((s) => s.waitingUser).slice(0, 2);
    if (waiting.length > 0) {
      sections.push(`## 待拍板会话\n${waiting.map((s) => `- [${s.workspaceName}] ${s.title}`).join('\n')}`);
    }

    let finalText = sections.join('\n\n');
    finalText = this.#forgotten.filterLinesSync(finalText, forgottenSnap);
    finalText = await this.#service.redactText(finalText, { maxChars: ASSISTANT_BRIEFING_MAX_CHARS });
    if (finalText.length > ASSISTANT_BRIEFING_MAX_CHARS) {
      finalText = `${finalText.slice(0, ASSISTANT_BRIEFING_MAX_CHARS - 16)}\n…（已按 2.4KB 截断）`;
    }
    return finalText;
  }
}
