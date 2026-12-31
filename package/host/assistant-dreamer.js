// Phase J2 / v0.13.0：个人助理后台静默整理引擎（零运行时依赖）。
// 已移除旧机械规则（连续进沙箱 / 未提交 3 天 / 暂缓关键词），改为盯第 2 层 active.md 的真实期限。

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { callRouterModel } from './llm-router.js';
import {
  ACTIVE_STATUSES,
  CONFIDENCE_LEVELS,
  KNOWLEDGE_CATEGORIES,
  isOwnedAssistantLayerFile,
  migrateLegacyAssistantMemoryIfNeeded,
  parseActiveItems,
  parseDueActiveItems,
} from './assistant-memory.js';
import { resolveEffectiveSessionModel } from './service.js';
import { newRequestId } from './service-shared.js';
import { detectSecret } from './home.js';
import { WorkspaceDreamer, resolveDreamModelSlot } from './workspace-dreamer.js';
import {
  buildSmartGitSyncPrompt,
  defaultGitSyncRunner,
  finalizeGitSyncAfterWrite,
  inspectGitRepoHealth,
  prepareGitSyncBeforeWrite,
  scanWorkspacesGitSyncNeeds,
} from './git-memory-sync.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const NUDGE_SIGNAL_COOLDOWN_MS = 7 * DAY_MS;

export const DREAM_CUSTOM_FILENAME = 'dream-custom.md';
export const DREAM_AGENT_TASK_FILENAME = 'dream-agent-task.md';
export const DREAM_CUSTOM_MAX_CHARS = 4000;
export const DREAM_AGENT_TASK_MAX_CHARS = 8000;

export const STANDARD_DREAM_SYSTEM_PROMPT = [
  '你是用户跨项目个人助理的目标驱动后台整理助手。',
  '你的任务是围绕用户当前挂着的事（activeItems）与按需知识地图（knowledgeMap），把本轮新增对话、各项目 .memory/ 与讨论原片切片提纯为结构化更新 JSON。',
  '核心原则（宁缺毋滥、只说人话、严禁凑数复读、绝不碰核心原则底线）：',
  '1. 只输出一个合法 JSON 对象，不要 markdown 代码块外废话。',
  '2. 所有文字必须使用自然直白的日常语言，绝不使用内部术语或文件名代号。',
  '3. 严格基于本轮新增增量（sessionSignals / memoryDeltas / episodeDeltas）提炼新事实；若某字段无新内容或已被现状覆盖，必须输出空数组 []，绝不对旧状态换词复读。',
  '4. activeUpdates（0–5 项）：围绕用户正在推进的事更新进度、补齐新出现的明确事项或截止日期；若新增对话中提到明确时间节点或相对日期（如“明天上午”“下周三前”“月底续费”），请对照 inputPayload.now 换算为精确 YYYY-MM-DD 填入 due 字段；只有在本轮新增记录中有明确完成/取消证据时，才输出 op:"complete" 或 op:"cancel" 并附 reason（有对应既有事项时务必复用其 entryId）。字段：{ op: "upsert"|"complete"|"cancel", entryId?: string, title: string, status?: "active"|"waiting"|"delegated"|"paused", due?: "YYYY-MM-DD", project?: string, owner?: string, confidence?: "fact"|"observation"|"hypothesis", reason?: string }。',
  '5. knowledgeUpdates（0–4 项）：提炼值得长期沉淀的新人物背景、专题结论或环境信息写入按需知识地图（严禁修改用户核心原则与底线）。category 严格区分：people=人物，topics=技术专题/排障结论/长期经验，artifacts=仅限确实落盘保存的正式文档/报告成品（普通结论勿归入 artifacts）。若发现旧说法已被推翻，可带 supersedesText。字段：{ category: "people"|"topics"|"artifacts", slug?: string, title: string, summary?: string, content: string, confidence?: "fact"|"observation"|"hypothesis", expiresAt?: "YYYY-MM-DD", supersedesText?: string, reason?: string }。',
  '6. evidenceNotes（0–5 条，每条 ≤ 140 字）：记录值得留档的新进展、决策结论或踩坑教训（不要重复 recentEvidence 已有内容，不要写对账提醒）。',
  '7. blindspotCandidates（0–3 项，每项含 key/pattern/evidence）：仅当新增记录中出现新的独立习惯/踩坑证据时上报，语义一致时必须复用 existingBlindspots 的既有 key。',
  '8. staleMemoryNotes（0–5 条，每条 ≤ 120 字）：仅列出当前仍成立且未被本轮自动修复的项目记忆滞后提醒；凡已列在 inputPayload.justUpdatedWorkspaces 中的项目本轮刚刚更新完毕，绝不要再重复报滞后。',
  '9. nudge：{ shouldNudge: boolean, severity: "low"|"high", title: string, summary: string, reason: string }；只有确有紧急期限风险或重大断线才给 high。',
].join('\n');

/**
 * 去除 HTML 注释、单行 // 注释与多余首尾空白，判断自然语言自定义 Prompt 是否有效并做长度上限保护。
 */
export function extractEffectivePromptBody(raw, { maxChars = DREAM_CUSTOM_MAX_CHARS } = {}) {
  const cleaned = String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n')
    .trim();
  if (!cleaned) return '';
  if (Number.isFinite(maxChars) && maxChars > 0 && cleaned.length > maxChars) {
    return cleaned.slice(0, maxChars).trimEnd();
  }
  return cleaned;
}

/**
 * 构造实际送往后台记忆整理模型的 systemPrompt（内置标准规则 + 可选 dream-custom.md）。
 */
export function buildDreamSystemPrompt(customMemoryPrompt = '') {
  const effective = extractEffectivePromptBody(customMemoryPrompt, { maxChars: DREAM_CUSTOM_MAX_CHARS });
  if (!effective) return STANDARD_DREAM_SYSTEM_PROMPT;
  return [
    STANDARD_DREAM_SYSTEM_PROMPT,
    '',
    '## 用户自定义整理偏好（仅作补充，不得破坏上述 JSON 输出格式，绝不可修改用户核心原则底线）',
    effective,
  ].join('\n');
}

/**
 * 构造后台自定义例行任务的个人助理会话 Prompt（包裹轻度系统说明，安全兜底）。
 */
export function buildCustomAgentTaskPrompt(taskContent, { dateStr = null } = {}) {
  const ymd = dateStr || formatDateYmd(new Date());
  const body = extractEffectivePromptBody(taskContent, { maxChars: DREAM_AGENT_TASK_MAX_CHARS });
  return [
    `[后台自定义例行任务 · ${ymd}]`,
    '本次会话由 Superagent Fleet「后台值守与例行任务」自动触发，请你作为个人助理按下方用户自定义任务说明执行。',
    '执行约定：',
    '- 按任务要求完成检查、运行脚本或整理操作，完成后简明汇报结果与关键变动；',
    '- 严禁提交或泄露任何密钥/令牌，严禁强推（force push）或破坏性覆盖用户未提交内容；',
    '- 如遇失败、权限受限或外部依赖不可用，请清晰记录原因与建议，不要反复重试或卡死。',
    '',
    '---',
    '## 用户自定义任务内容',
    body,
  ].join('\n');
}

export async function readCustomDreamPrompts(assistantDir) {
  const memDir = path.join(assistantDir, '.memory');
  const customMemoryPath = path.join(memDir, DREAM_CUSTOM_FILENAME);
  const customAgentTaskPath = path.join(memDir, DREAM_AGENT_TASK_FILENAME);
  const [customMemoryPrompt, customAgentTaskPrompt] = await Promise.all([
    readFile(customMemoryPath, 'utf8').catch(() => ''),
    readFile(customAgentTaskPath, 'utf8').catch(() => ''),
  ]);
  return {
    customMemoryPrompt,
    customAgentTaskPrompt,
    customMemoryPath,
    customAgentTaskPath,
  };
}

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

function coerceDreamTextItem(item) {
  if (item == null) return '';
  if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
    return String(item);
  }
  if (typeof item === 'object' && !Array.isArray(item)) {
    const prefix = typeof item.project === 'string' && item.project.trim()
      ? `${item.project.trim()}：`
      : (typeof item.workspace === 'string' && item.workspace.trim() ? `${item.workspace.trim()}：` : '');
    const main = item.text ?? item.content ?? item.note ?? item.summary ?? item.message ?? item.description ?? item.detail ?? item.reason ?? item.title ?? '';
    const mainStr = typeof main === 'string' ? main.trim() : '';
    if (mainStr) {
      if (prefix && !mainStr.startsWith(prefix) && !mainStr.includes(prefix.slice(0, -1))) {
        return `${prefix}${mainStr}`;
      }
      return mainStr;
    }
    const vals = Object.values(item)
      .filter((v) => typeof v === 'string' && v.trim())
      .map((v) => v.trim());
    if (vals.length > 0) return vals.join('：');
  }
  return '';
}

async function collectSafeGlobalMemoryStagePaths(globalMemoryRoot, { gitRunner = defaultGitSyncRunner } = {}) {
  const root = path.resolve(globalMemoryRoot);
  const health = await inspectGitRepoHealth(root, { gitRunner });
  if (!health.isGitRepo) return [];
  const safe = [];
  const seen = new Set();
  for (const raw of health.dirtyPaths ?? []) {
    const rel = String(raw ?? '').replace(/\\/g, '/').replace(/^\.\/+/, '').trim();
    if (!rel || rel.includes('..') || seen.has(rel)) continue;
    const allowed = rel === '.gitignore'
      || rel === 'README.md'
      || rel.startsWith('assistant/.memory/')
      || rel.startsWith('assistant/artifacts/')
      || rel.startsWith('experts/');
    if (!allowed) continue;
    seen.add(rel);
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root + path.sep) || !existsSync(abs)) continue;
    try {
      const content = await readFile(abs, 'utf8');
      if (detectSecret(content)) continue;
      safe.push(rel);
    } catch { /* skip unreadable */ }
  }
  return safe;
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
      const s = coerceDreamTextItem(item).replace(/\s+/g, ' ').trim();
      if (!s || s === '[object Object]') continue;
      out.push(s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s);
      if (out.length >= limit) break;
    }
    return out;
  };

  const cleanShort = (val, maxLen = 220) => {
    const s = String(val ?? '').replace(/\s+/g, ' ').trim();
    if (!s) return null;
    return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
  };
  const cleanIsoDate = (val) => {
    if (typeof val !== 'string') return null;
    const t = val.trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null;
  };

  // v0.14.0 目标驱动结构化更新：第 2 层 active.md 事项更新（最多 5 条）
  const activeUpdates = [];
  if (Array.isArray(parsed.activeUpdates)) {
    for (const item of parsed.activeUpdates) {
      if (!item || typeof item !== 'object') continue;
      const rawOp = String(item.op ?? item.action ?? 'upsert').trim().toLowerCase();
      const op = rawOp === 'complete' || rawOp === 'done'
        ? 'complete'
        : (rawOp === 'cancel' || rawOp === 'cancelled' ? 'cancel' : 'upsert');
      const entryId = cleanShort(item.entryId ?? item.entry_id ?? item.id, 48);
      const title = cleanShort(item.title ?? item.content, 240);
      if (op === 'upsert' && !title) continue;
      if ((op === 'complete' || op === 'cancel') && !entryId && !title) continue;
      const rawStatus = String(item.status ?? 'active').trim().toLowerCase();
      const status = ACTIVE_STATUSES.includes(rawStatus) ? rawStatus : 'active';
      const rawConf = String(item.confidence ?? 'observation').trim().toLowerCase();
      const confidence = CONFIDENCE_LEVELS.includes(rawConf) ? rawConf : 'observation';
      activeUpdates.push({
        op,
        entryId,
        title,
        status,
        due: cleanIsoDate(item.due),
        project: cleanShort(item.project, 64),
        owner: cleanShort(item.owner, 64),
        confidence,
        source: cleanShort(item.source, 80) || 'dream',
        reason: cleanShort(item.reason, 180),
      });
      if (activeUpdates.length >= 5) break;
    }
  }

  // v0.14.0 第 3 层按需知识地图更新（people / topics / artifacts，最多 4 条）
  const knowledgeUpdates = [];
  if (Array.isArray(parsed.knowledgeUpdates)) {
    for (const item of parsed.knowledgeUpdates) {
      if (!item || typeof item !== 'object') continue;
      const cat = String(item.category ?? '').trim().toLowerCase();
      if (!KNOWLEDGE_CATEGORIES.includes(cat)) continue;
      const title = cleanShort(item.title, 120);
      const slug = cleanShort(item.slug, 64);
      const content = cleanShort(item.content, 360);
      const summary = cleanShort(item.summary, 160);
      if ((!title && !slug) || (!content && !summary)) continue;
      const rawConf = String(item.confidence ?? 'observation').trim().toLowerCase();
      const confidence = CONFIDENCE_LEVELS.includes(rawConf) ? rawConf : 'observation';
      knowledgeUpdates.push({
        category: cat,
        slug,
        title: title || slug,
        summary: summary || '',
        content: content || summary || '',
        confidence,
        source: cleanShort(item.source, 80) || 'dream',
        expiresAt: cleanIsoDate(item.expiresAt ?? item.expires_at),
        supersedesText: cleanShort(item.supersedesText ?? item.supersedes_text, 120),
        reason: cleanShort(item.reason, 160),
      });
      if (knowledgeUpdates.length >= 4) break;
    }
  }

  const evidenceNotes = cleanList(parsed.evidenceNotes, 5);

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
    activeUpdates,
    knowledgeUpdates,
    evidenceNotes,
    journalBullets: cleanList(parsed.journalBullets, 5),
    inboxItems: cleanList(parsed.inboxItems, 3),
    blindspotCandidates,
    staleMemoryNotes: cleanList(parsed.staleMemoryNotes, 5),
    nudge,
  };
}

/**
 * 真实期限提醒检测（已移除旧机械规则：不再按连续进沙箱、未提交 3 天或暂缓关键词报警）。
 * 仅当第 2 层 active.md 中存在明确 YYYY-MM-DD 期限且已到期或 24 小时内到期的活跃事项时触发。
 */
export function detectHardNudgeSignals({ activeText = '', nowMs = Date.now() } = {}) {
  const dueItems = parseDueActiveItems(activeText, nowMs);
  const hardSignals = dueItems.map((item) => ({
    fingerprint: `due:${item.id}:${item.due}`,
    reason: item.overdue
      ? `事项「${item.title}」已过期限（${item.due}）`
      : `事项「${item.title}」将于 ${item.due} 到期`,
  }));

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

function parseHHMMToMinutes(timeStr, fallbackMin = 120) {
  if (typeof timeStr !== 'string') return fallbackMin;
  const m = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallbackMin;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallbackMin;
  return h * 60 + min;
}

/**
 * 为跨午夜免打扰时段计算统一的“当晚日期键”，保证 23:30 和次日 01:00 属于同一晚，每晚最多执行 1 次。
 */
export function computeNightKey(nowDate, quietHoursStr) {
  const d = nowDate instanceof Date ? nowDate : new Date(nowDate);
  if (typeof quietHoursStr === 'string' && quietHoursStr.trim()) {
    const m = quietHoursStr.trim().match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
    if (m) {
      const startMin = Number(m[1]) * 60 + Number(m[2]);
      const endMin = Number(m[3]) * 60 + Number(m[4]);
      const curMin = d.getHours() * 60 + d.getMinutes();
      if (startMin > endMin && curMin < endMin) {
        return formatDateYmd(new Date(d.getTime() - DAY_MS));
      }
    }
  }
  return formatDateYmd(d);
}

/**
 * 0-Token 调度闸门（彻底解耦“免打扰”与“夜间静默整理”）：
 * - quietHours 只拦弹窗/通知/主动发声，不拦夜间深度整理；
 * - 夜间深度整理支持 scheduled（固定时间窗口 + 可选唤醒补跑）与 quiet_idle（进免打扰且空闲即跑，每晚最多 1 次）；
 * - 白天空闲轻整理可独立开关，受 idleMinutes 与 cooldownMinutes 控制。
 */
export function evaluateDreamScheduleGate({
  memoryAutomation,
  state,
  nowDate,
  lastUserActivityAtMs,
  trigger = 'auto',
  force = false,
} = {}) {
  const d = nowDate instanceof Date ? nowDate : new Date(nowDate);
  const nowMs = d.getTime();
  const ma = memoryAutomation ?? {};
  const sched = ma.schedule ?? {};
  const inQuietHours = isWithinQuietHours(d, sched.quietHours ?? '23:00-08:00');
  const todayKey = formatDateYmd(d);
  const nightKey = computeNightKey(d, sched.quietHours ?? '23:00-08:00');

  if (force) {
    const isNightly = trigger === 'nightly' || trigger === 'manual';
    return {
      shouldRun: true,
      mode: trigger === 'nightly' ? 'nightly' : (trigger === 'manual' ? 'manual' : 'idle'),
      isNightly,
      inQuietHours,
      nightlyDateKey: trigger === 'nightly' ? (sched.nightlyTriggerMode === 'quiet_idle' ? nightKey : todayKey) : null,
    };
  }

  if (!ma.enabled) {
    return { shouldRun: false, reason: 'disabled', inQuietHours };
  }

  const idleMs = Math.max(0, nowMs - (Number.isFinite(Number(lastUserActivityAtMs)) ? Number(lastUserActivityAtMs) : nowMs));
  const needIdleMs = (Number(sched.idleMinutes) || 25) * MINUTE_MS;

  // 1. 夜间深度整理判断（优先于 quiet_hours 拦截！）
  if (sched.nightlyEnabled !== false) {
    const mode = sched.nightlyTriggerMode === 'quiet_idle' ? 'quiet_idle' : 'scheduled';
    if (mode === 'quiet_idle') {
      if (inQuietHours && idleMs >= needIdleMs && state?.lastNightlyDate !== nightKey) {
        return {
          shouldRun: true,
          mode: 'nightly',
          isNightly: true,
          inQuietHours,
          nightlyDateKey: nightKey,
        };
      }
    } else {
      // scheduled 模式：固定时间窗口（目标时间起 120 分钟内）直接允许运行；
      // 若开启 catchUpOnWake，在非免打扰时段且已过目标时间且用户空闲时补跑 1 次。
      const targetMin = parseHHMMToMinutes(sched.nightlyTime, 120);
      const curMin = d.getHours() * 60 + d.getMinutes();
      const alreadyRanToday = state?.lastNightlyDate === todayKey;
      if (!alreadyRanToday && curMin >= targetMin) {
        const withinScheduledWindow = (curMin - targetMin) < 120;
        if (withinScheduledWindow) {
          return {
            shouldRun: true,
            mode: 'nightly',
            isNightly: true,
            inQuietHours,
            nightlyDateKey: todayKey,
          };
        }
        if (sched.catchUpOnWake !== false && !inQuietHours && idleMs >= needIdleMs && state?.lastDreamAt) {
          return {
            shouldRun: true,
            mode: 'nightly_catchup',
            isNightly: true,
            inQuietHours,
            nightlyDateKey: todayKey,
          };
        }
      }
    }
  }

  // 2. 免打扰时段（非夜间整理窗口，或当晚已整理完毕）
  if (inQuietHours) {
    return { shouldRun: false, reason: 'quiet_hours', inQuietHours };
  }

  // 3. 白天空闲轻整理
  if (sched.daytimeIdleEnabled === false) {
    return { shouldRun: false, reason: 'daytime_disabled', inQuietHours };
  }

  if (state?.lastDreamAt) {
    const lastMs = Date.parse(state.lastDreamAt);
    const cooldownMs = (Number(sched.cooldownMinutes) || 180) * MINUTE_MS;
    if (!Number.isNaN(lastMs) && (nowMs - lastMs) < cooldownMs) {
      return { shouldRun: false, reason: 'cooldown', inQuietHours };
    }
  }

  if (trigger === 'idle' || trigger === 'auto') {
    const lastDreamMs = state?.lastDreamAt ? Date.parse(state.lastDreamAt) : Number.NaN;
    const crossWindowFallback = !Number.isNaN(lastDreamMs) && (nowMs - lastDreamMs) >= 6 * HOUR_MS;
    if (idleMs < needIdleMs && !crossWindowFallback) {
      return { shouldRun: false, reason: 'user_active', inQuietHours };
    }
  }

  return {
    shouldRun: true,
    mode: 'idle',
    isNightly: false,
    inQuietHours,
    nightlyDateKey: null,
  };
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

async function readRecentEvidenceLines(assistantDir, limit = 8) {
  const memDir = path.join(assistantDir, '.memory');
  const readLatestBullets = async (subDir) => {
    const dir = path.join(memDir, subDir);
    if (!existsSync(dir)) return [];
    const files = (await readdir(dir).catch(() => [])).filter((n) => n.endsWith('.md')).sort();
    if (files.length === 0) return [];
    const latest = await readFile(path.join(dir, files[files.length - 1]), 'utf8').catch(() => '');
    return latest
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => (l.startsWith('- ') || l.startsWith('* ')) && !l.includes('[对账]') && !l.includes('[forgotten]'))
      .map((l) => l.replace(/^[-*]\s*/, '').trim())
      .filter(Boolean)
      .slice(-limit);
  };
  const ev = await readLatestBullets('evidence');
  if (ev.length >= limit) return ev.slice(-limit);
  const jr = await readLatestBullets('journal');
  return [...jr, ...ev].slice(-limit);
}

async function readExistingInboxItems(assistantDir, limit = 25) {
  const memDir = path.join(assistantDir, '.memory');
  const activeFile = path.join(memDir, 'active.md');
  const activeRaw = existsSync(activeFile) ? await readFile(activeFile, 'utf8').catch(() => '') : '';
  const seen = new Set();
  const out = [];
  const pushUnique = (text) => {
    const clean = String(text ?? '').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };
  if (activeRaw) {
    for (const item of parseActiveItems(activeRaw)) {
      if (!item.superseded) pushUnique(item.title);
    }
  }
  if (!isOwnedAssistantLayerFile(activeRaw)) {
    const legacyInboxFile = path.join(memDir, 'inbox.md');
    if (existsSync(legacyInboxFile)) {
      const raw = await readFile(legacyInboxFile, 'utf8').catch(() => '');
      for (const l of raw.split(/\r?\n/)) {
        const trimmed = l.trim();
        if (!trimmed.startsWith('- ') && !trimmed.startsWith('* ')) continue;
        if (/^[-*]\s*（待/.test(trimmed)) continue;
        pushUnique(trimmed.replace(/^[-*]\s*/, ''));
      }
    }
  }
  return out.slice(0, limit);
}

export async function countAssistantPendingPrepItems(assistantDir) {
  const memDir = path.join(assistantDir, '.memory');
  const activePath = path.join(memDir, 'active.md');
  const activeRaw = existsSync(activePath) ? await readFile(activePath, 'utf8').catch(() => '') : '';
  let count = parsePendingPrepItems(activeRaw).length;
  if (!isOwnedAssistantLayerFile(activeRaw)) {
    const inboxPath = path.join(memDir, 'inbox.md');
    if (existsSync(inboxPath)) {
      const inboxRaw = await readFile(inboxPath, 'utf8').catch(() => '');
      count += parsePendingPrepItems(inboxRaw).length;
    }
  }
  return count;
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
  #workspaceDreamer;

  constructor(service) {
    this.#service = service;
    this.#workspaceDreamer = new WorkspaceDreamer(service);
  }

  get workspaceDreamer() {
    return this.#workspaceDreamer;
  }

  async runTick(opts = {}) {
    if (this.#inFlight) return this.#inFlight;
    this.#inFlight = this.#doRunTick(opts).finally(() => {
      this.#inFlight = null;
    });
    return this.#inFlight;
  }

  async #doRunTick({
    force = false,
    ignoreDelta = false,
    forceWorkspaces = false,
    trigger = 'auto',
    allowNudge = null,
    gitRunner = defaultGitSyncRunner,
  } = {}) {
    const svc = this.#service;
    const startedMs = Date.now();
    const settings = await svc.home.readSettings();
    const ma = settings.memoryAutomation ?? {
      enabled: settings.assistant?.proactivity?.enabled === true,
      model: { mode: 'follow_assistant', profileId: null, slot: null, nightlyOverride: null },
      schedule: {
        daytimeIdleEnabled: true,
        idleMinutes: settings.assistant?.proactivity?.idleMinutes ?? 25,
        cooldownMinutes: settings.assistant?.proactivity?.cooldownMinutes ?? 180,
        nightlyEnabled: true,
        nightlyTriggerMode: 'scheduled',
        nightlyTime: '02:00',
        catchUpOnWake: true,
        quietHours: settings.assistant?.proactivity?.quietHours ?? '23:00-08:00',
      },
      scopes: {
        assistantMemory: true,
        workspaceMemory: true,
        autoArchiveEpisodes: true,
        allowDecisionsAppend: false,
        inboxPrep: true,
        periodicReview: settings.assistant?.proactivity?.cadence ?? 'off',
        nudgeEnabled: settings.assistant?.proactivity?.nudgeEnabled !== false,
      },
      budget: {
        skipIfNoDelta: true,
        maxWorkspacesPerRun: 5,
        maxSessionsPerRun: 15,
        minSessionTurnsForEpisode: 3,
      },
      gitSync: {
        personalMemoryMode: 'commit',
        workspaceDefaultMode: 'commit',
        dirtyRepoPolicy: 'commit_memory',
        excludeEpisodesOnPush: false,
        commitMessagePrefix: 'chore(memory):',
      },
      customAgentTask: {
        schedule: 'nightly_only',
      },
      workspacePolicies: {},
    };
    const pro = settings.assistant?.proactivity ?? {
      enabled: ma.enabled,
      quietHours: ma.schedule?.quietHours ?? '23:00-08:00',
      idleMinutes: ma.schedule?.idleMinutes ?? 25,
      cooldownMinutes: ma.schedule?.cooldownMinutes ?? 180,
      nudgeEnabled: ma.scopes?.nudgeEnabled !== false,
      cadence: ma.scopes?.periodicReview ?? 'off',
    };

    const nowDate = svc.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    const state = await svc.home.readAssistantState();

    // 1. 0-Token 调度闸门（解耦 quietHours 与夜间整理）
    const lastActivityMs = typeof svc.getLastUserActivityAtMs === 'function' ? svc.getLastUserActivityAtMs() : nowMs;
    const gate = evaluateDreamScheduleGate({
      memoryAutomation: ma,
      state,
      nowDate,
      lastUserActivityAtMs: lastActivityMs,
      trigger,
      force,
    });
    if (!gate.shouldRun) {
      return { ok: true, skipped: true, reason: gate.reason };
    }

    // 2. 预采集面板项目与全局路径
    const home = await svc.panelHome().catch(() => null);
    const pulseProjects = (home?.projects ?? []).filter((p) => p.adopted);
    const pulseFingerprint = computePulseFingerprint(pulseProjects);
    const pulseChanged = pulseProjects.length > 0 && pulseFingerprint !== state.lastPulseFingerprint;
    const cadenceDue = isCadenceDue({ cadence: pro.cadence, lastCadenceAt: state.lastCadenceAt, nowDate });

    const maxSess = Math.min(40, Math.max(3, Number(ma.budget?.maxSessionsPerRun) || 15));
    const sessionRes = await svc.recallAssistantMemory({
      mode: 'user_signals_since_cursor',
      limit: maxSess,
      advanceCursor: false,
    }).catch(() => ({
      newSessionCount: 0,
      signals: [],
      maxUpdatedAtMs: state.lastProcessedSessionAt,
    }));

    const recallIndex = typeof svc.getRecallIndex === 'function' ? svc.getRecallIndex() : null;
    let memRes = recallIndex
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

    // 3. 解析后台整理专用模型（独立可配：auxiliary / follow_assistant / profile / custom + nightlyOverride）
    const resolvedDreamModel = await resolveDreamModelSlot({
      settings,
      isNightly: gate.isNightly,
      getAuxiliaryModel: typeof svc.getAuxiliaryModel === 'function' ? () => svc.getAuxiliaryModel() : null,
      sessions: svc.sessions,
    });
    const slot = resolvedDreamModel?.slot ?? null;
    const llm = typeof svc.getLlm === 'function' ? svc.getLlm() : null;

    // 4. 阶段 A：业务项目 .memory/ 后台自动整理（内置每仓 0-Token 增量探测与 Git 安全状态机）
    let workspaceResults = [];
    const wantWorkspaceStage = ma.scopes?.workspaceMemory !== false && pulseProjects.length > 0;
    if (wantWorkspaceStage && llm && slot?.provider && slot?.model) {
      workspaceResults = await this.#workspaceDreamer.consolidateEligibleWorkspaces({
        workspaces: pulseProjects,
        memoryAutomation: ma,
        slot,
        llm,
        nowDate,
        ignoreDelta: Boolean(forceWorkspaces),
        gitRunner,
      });
    }
    const updatedWorkspaces = workspaceResults.filter((r) => r.status === 'updated');
    const syncedPendingWorkspaces = workspaceResults.filter((r) => r.status === 'synced_pending');

    // 若阶段 A 更新了任意项目记忆，先刷新索引，确保阶段 B 个人助理立刻读到最新项目记忆！
    if (updatedWorkspaces.length > 0 && recallIndex && typeof recallIndex.syncSources === 'function') {
      await recallIndex.syncSources().catch(() => {});
      memRes = await recallIndex.collectMemoryDeltasSinceCursor({
        cursorMtimeMs: state.lastProcessedMemoryMtimeMs,
        maxMemoryDocs: 6,
        maxEpisodes: 6,
      }).catch(() => memRes);
    }

    const wantAssistantStage = ma.scopes?.assistantMemory !== false;
    const assistantDir = svc.home.effectiveAssistantPath(settings);
    const globalMemoryRoot = svc.home.effectiveGlobalMemoryRoot(settings);
    const personalGitMode = ma.gitSync?.personalMemoryMode ?? 'commit';
    let personalPrep = null;
    let personalGitSync = null;
    if (wantAssistantStage) {
      await svc.home.ensureSkeleton();
      await migrateLegacyAssistantMemoryIfNeeded(assistantDir, { now: nowDate }).catch(() => {});
      personalPrep = await prepareGitSyncBeforeWrite(globalMemoryRoot, {
        mode: personalGitMode,
        dirtyRepoPolicy: ma.gitSync?.dirtyRepoPolicy ?? 'commit_memory',
        isMemoryOnlyRepo: true,
        gitRunner,
      });
      if (personalPrep.pulled && recallIndex && typeof recallIndex.syncSources === 'function') {
        await recallIndex.syncSources().catch(() => {});
      }
    }

    const hasPendingPersonalSync = Boolean(
      wantAssistantStage
      && personalPrep?.isGitRepo
      && (
        (personalPrep.allowCommit
          && (personalGitMode === 'commit' || personalGitMode === 'sync')
          && (personalPrep.health?.dirtyPaths?.length ?? 0) > 0)
        || (personalGitMode === 'sync'
          && personalPrep.allowPush
          && ((personalPrep.ahead || 0) > 0 || Boolean(personalPrep.rebased)))
      ),
    );

    const hasAssistantDelta = (sessionRes.newSessionCount || 0) > 0
      || (memRes.memoryDeltaCount || 0) > 0
      || (memRes.episodeDeltaCount || 0) > 0
      || pulseChanged
      || updatedWorkspaces.length > 0;

    const skipByNoDelta = ma.budget?.skipIfNoDelta !== false && !ignoreDelta;
    const customTaskDateKey = gate.nightlyDateKey || formatDateYmd(nowDate);
    const customTaskCooldownMs = (Number(ma.schedule?.cooldownMinutes) || 180) * MINUTE_MS;

    if (!hasAssistantDelta && !cadenceDue && updatedWorkspaces.length === 0 && syncedPendingWorkspaces.length === 0 && !hasPendingPersonalSync && skipByNoDelta) {
      let smartRepoSyncNoDelta = null;
      if (ma.gitSync?.smartRepoSyncEnabled === true && (force || !gate.inQuietHours)) {
        const smartRes = await this.runSmartGitSyncTick({ force, gitRunner }).catch(() => null);
        if (smartRes?.dispatched) {
          smartRepoSyncNoDelta = {
            dispatched: true,
            sessionId: smartRes.sessionId,
            repoCount: smartRes.repoCount,
            repos: smartRes.repos,
          };
        }
      }

      let customAgentTaskNoDelta = null;
      const customTaskRes = await this.runCustomAgentTaskTick({
        force,
        isNightly: gate.isNightly,
        dateKey: customTaskDateKey,
        cooldownMs: customTaskCooldownMs,
      }).catch((err) => ({
        ok: false,
        skipped: false,
        dispatched: false,
        error: String(err?.message ?? err).slice(0, 200),
      }));
      if (customTaskRes?.dispatched) {
        customAgentTaskNoDelta = {
          dispatched: true,
          sessionId: customTaskRes.sessionId,
          title: customTaskRes.title || null,
          error: null,
        };
      }

      if (smartRepoSyncNoDelta || customAgentTaskNoDelta) {
        const noDeltaParts = [];
        if (smartRepoSyncNoDelta) noDeltaParts.push(`已拉起 Git 智能同步（${smartRepoSyncNoDelta.repoCount} 个仓库）`);
        if (customAgentTaskNoDelta) noDeltaParts.push('已拉起自定义后台任务');
        const noDeltaSummary = noDeltaParts.join('、');
        const noDeltaRecord = {
          id: `dream-${nowMs}`,
          at: nowIso,
          trigger,
          mode: gate.mode,
          modelUsed: resolvedDreamModel?.label ?? (slot ? `${slot.provider}/${slot.model}` : null),
          durationMs: Math.max(0, Date.now() - startedMs),
          summary: noDeltaSummary,
          sessionCount: 0,
          memoryDocCount: 0,
          workspaces: smartRepoSyncNoDelta ? smartRepoSyncNoDelta.repos.slice(0, 8) : [],
          workspaceResults: workspaceResults.filter((r) => r.status !== 'no_delta' && r.status !== 'memory_not_enabled' && r.status !== 'disabled_by_policy').slice(0, 12),
          personalGitSync: null,
          smartRepoSync: smartRepoSyncNoDelta,
          customAgentTask: customAgentTaskNoDelta,
          activeUpdates: [],
          knowledgeUpdates: [],
          evidenceNotes: [],
          journalBullets: [],
          inboxItems: [],
          staleMemoryNotes: [],
          blindspotNotes: [],
        };
        await svc.home.writeAssistantState({
          lastDreamAt: nowIso,
          lastDreamStatus: 'ok',
          lastDreamSummary: noDeltaSummary,
          ...(gate.isNightly && gate.nightlyDateKey ? { lastNightlyDate: gate.nightlyDateKey, lastNightlyAt: nowIso } : {}),
          recentDreams: [noDeltaRecord, ...(state.recentDreams ?? [])].slice(0, 5),
        }).catch(() => {});
        return {
          ok: true,
          skipped: false,
          trigger,
          mode: gate.mode,
          summary: noDeltaSummary,
          workspaceResults,
          smartRepoSync: smartRepoSyncNoDelta,
          customAgentTask: customAgentTaskNoDelta,
          record: noDeltaRecord,
        };
      }
      return {
        ok: true,
        skipped: true,
        reason: 'no_delta',
        mode: gate.mode,
        workspaceResults,
      };
    }

    const needAssistantLlm = wantAssistantStage
      && (hasAssistantDelta || cadenceDue || ignoreDelta)
      && (personalPrep ? personalPrep.allowWrite !== false : true);

    if (needAssistantLlm && (!llm || !slot?.provider || !slot?.model)) {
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

    // 5. 阶段 B：个人助理 4 层记忆整理 + 个人知识库（global-memory）安全 Git 同步

    const coreRaw = await readFile(path.join(assistantDir, '.memory', 'core.md'), 'utf8').catch(() => '');
    const activeRaw = await readFile(path.join(assistantDir, '.memory', 'active.md'), 'utf8').catch(() => '');
    const ownedActive = isOwnedAssistantLayerFile(activeRaw);
    const ownedCore = isOwnedAssistantLayerFile(coreRaw);
    const focusRaw = ownedActive
      ? activeRaw
      : await readFile(path.join(assistantDir, '.memory', 'focus.md'), 'utf8').catch(() => '');
    const prefRaw = ownedCore
      ? coreRaw
      : await readFile(path.join(assistantDir, '.memory', 'preferences.md'), 'utf8').catch(() => '');
    const memOverview = svc.assistantMemory
      ? await svc.assistantMemory.read({ layer: 'overview' }).catch(() => null)
      : null;
    const recentEvidence = await readRecentEvidenceLines(assistantDir, 8);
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

    const customPrompts = await readCustomDreamPrompts(assistantDir);
    const systemPrompt = buildDreamSystemPrompt(customPrompts.customMemoryPrompt);

    const activeItemsPayload = (memOverview?.active?.items ?? [])
      .filter((it) => !it.superseded)
      .slice(0, 20)
      .map((it) => ({
        id: it.id,
        title: it.title,
        status: it.status,
        ...(it.due ? { due: it.due } : {}),
        ...(it.project ? { project: it.project } : {}),
        ...(it.owner ? { owner: it.owner } : {}),
      }));
    const knowledgeMapPayload = memOverview?.knowledgeMap
      ? {
        people: (memOverview.knowledgeMap.people ?? []).slice(0, 12).map((x) => ({ slug: x.slug, title: x.title, summary: x.summary })),
        topics: (memOverview.knowledgeMap.topics ?? []).slice(0, 15).map((x) => ({ slug: x.slug, title: x.title, summary: x.summary })),
        artifacts: (memOverview.knowledgeMap.artifacts ?? []).slice(0, 10).map((x) => ({ slug: x.slug, title: x.title, summary: x.summary })),
      }
      : { people: [], topics: [], artifacts: [] };

    const redactedRecentEvidence = await Promise.all(recentEvidence.map((line) => svc.redactText(line, { maxChars: 160 })));
    const inputPayload = {
      now: nowIso,
      coreDigest: await svc.redactText(prefRaw, { maxChars: 900 }),
      activeItems: activeItemsPayload,
      knowledgeMap: knowledgeMapPayload,
      focusDigest: await svc.redactText(focusRaw, { maxChars: 1000 }),
      recentEvidence: redactedRecentEvidence,
      recentJournal: redactedRecentEvidence,
      existingInbox: await Promise.all(existingInbox.map((line) => svc.redactText(line, { maxChars: 140 }))),
      existingBlindspots,
      justUpdatedWorkspaces: updatedWorkspaces.map((w) => w.workspaceName).filter(Boolean),
      previousStaleNotes: (state.latestStaleNotes ?? [])
        .map((n) => coerceDreamTextItem(n).trim())
        .filter((n) => n && n !== '[object Object]')
        .slice(0, 5),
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

    const runAssistantLlm = needAssistantLlm;

    let parsed = {
      activeUpdates: [],
      knowledgeUpdates: [],
      evidenceNotes: [],
      journalBullets: [],
      inboxItems: [],
      blindspotCandidates: [],
      staleMemoryNotes: (state.latestStaleNotes ?? [])
        .map((n) => coerceDreamTextItem(n).trim())
        .filter((n) => n && n !== '[object Object]'),
      nudge: null,
    };
    if (runAssistantLlm) {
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
    }

    // 4. 目标驱动 4 层记忆受控落盘（统一走 AssistantMemoryStore callerRole:'background'，自动守住核心原则保护、遗忘墓碑与密钥检测）
    const appliedActiveSummaries = [];
    const appliedKnowledgeSummaries = [];
    const appliedEvidenceNotes = [];
    const recentEvNorm = new Set(recentEvidence.map((x) => x.toLowerCase()));

    if (runAssistantLlm && svc.assistantMemory) {
      for (const act of parsed.activeUpdates) {
        try {
          if (act.op === 'complete' || act.op === 'cancel') {
            const w = await svc.assistantMemory.write({
              action: 'complete_active',
              entryId: act.entryId,
              title: act.title || '',
              outcome: act.op === 'cancel' ? 'cancelled' : 'completed',
              reason: act.reason || '后台整理依据最新记录归档',
              confidence: act.confidence,
              source: act.source || 'dream',
              callerRole: 'background',
              skipRefresh: true,
            });
            if (w?.ok && !w.skipped) {
              appliedActiveSummaries.push(`${act.op === 'cancel' ? '已取消' : '已完成'}：${act.title || w.removedEntryId}`);
            }
          } else {
            const w = await svc.assistantMemory.write({
              action: 'upsert_active',
              entryId: act.entryId,
              title: act.title,
              status: act.status,
              due: act.due,
              project: act.project,
              owner: act.owner,
              confidence: act.confidence,
              source: act.source || 'dream',
              callerRole: 'background',
              skipRefresh: true,
            });
            if (w?.ok && !w.skipped) {
              const prefix = act.entryId ? '更新事项' : '新增事项';
              appliedActiveSummaries.push(`${prefix}：${act.title}${act.due ? `（期限 ${act.due}）` : ''}`);
            }
          }
        } catch {
          // 单条事项匹配不到或含密钥时跳过，不阻塞其余更新
        }
      }

      for (const kn of parsed.knowledgeUpdates) {
        try {
          let w = null;
          if (kn.supersedesText) {
            w = await svc.assistantMemory.write({
              action: 'supersede',
              category: kn.category,
              slug: kn.slug || kn.title,
              content: kn.content,
              supersedesText: kn.supersedesText,
              reason: kn.reason || '后台整理发现新结论取代旧记录',
              confidence: kn.confidence,
              source: kn.source || 'dream',
              callerRole: 'background',
              skipRefresh: true,
            }).catch(() => null);
          }
          if (!w || !w.ok) {
            w = await svc.assistantMemory.write({
              action: 'upsert_knowledge',
              category: kn.category,
              slug: kn.slug || kn.title,
              title: kn.title,
              summary: kn.summary,
              content: kn.content,
              expiresAt: kn.expiresAt,
              confidence: kn.confidence,
              source: kn.source || 'dream',
              callerRole: 'background',
              skipRefresh: true,
            });
          }
          if (w?.ok && !w.skipped) {
            const catLabel = kn.category === 'people' ? '人物' : (kn.category === 'artifacts' ? '成品' : '专题');
            appliedKnowledgeSummaries.push(`${catLabel}「${kn.title}」：${kn.summary || kn.content.slice(0, 60)}`);
          }
        } catch {
          // 跳过单条含密钥或非法条目
        }
      }

      for (const note of parsed.evidenceNotes) {
        const clean = String(note ?? '').trim();
        if (!clean || recentEvNorm.has(clean.toLowerCase())) continue;
        try {
          const w = await svc.assistantMemory.write({
            action: 'append_evidence',
            content: clean,
            confidence: 'observation',
            source: 'dream',
            callerRole: 'background',
            skipRefresh: true,
          });
          if (w?.ok && !w.skipped) {
            recentEvNorm.add(clean.toLowerCase());
            appliedEvidenceNotes.push(clean);
          }
        } catch {
          // 忽略单条含密钥记录
        }
      }
    }

    // 兼容旧格式 journalBullets / inboxItems（若模型或测试仍返回旧字段，平滑写入且不重复）
    const journalRes = runAssistantLlm
      ? await appendJournalBullets(assistantDir, nowDate, parsed.journalBullets)
      : { appended: 0, addedItems: [], file: null };
    const inboxRes = runAssistantLlm
      ? await svc.appendAssistantPausedIdeas(parsed.inboxItems, { source: 'dream' })
      : { appended: 0, addedItems: [] };
    const nextCandidates = mergeBlindspotCandidates(state.blindspotCandidates, parsed.blindspotCandidates, nowIso);

    // 个人知识库（global-memory）安全 Git 同步收尾（全仓逐文件密钥安检，绝不因历史未提交记忆卡死）
    if (wantAssistantStage && personalPrep && personalPrep.isGitRepo) {
      const stageRelPaths = await collectSafeGlobalMemoryStagePaths(globalMemoryRoot, { gitRunner });
      personalGitSync = await finalizeGitSyncAfterWrite(globalMemoryRoot, {
        prep: personalPrep,
        pathsToStage: stageRelPaths,
        excludeEpisodesOnPush: false,
        commitMessagePrefix: ma.gitSync?.commitMessagePrefix || 'chore(memory):',
        summary: `personal memory (${formatDateYmd(nowDate)})`,
        gitRunner,
      });
    } else if (wantAssistantStage && personalPrep) {
      personalGitSync = {
        mode: personalGitMode,
        status: personalPrep.action || 'non_git',
        pulled: false,
        committed: false,
        pushed: false,
        commitHash: null,
        reason: personalPrep.reason || null,
      };
    }

    // 若开启「Git 仓库智能同步（由 AI 综合处理）」，在记忆整理后顺手扫描所有已接管仓的未提交/远端提交/分叉，拉起助理会话综合处理
    let smartRepoSync = null;
    if (ma.gitSync?.smartRepoSyncEnabled === true && (force || !gate.inQuietHours)) {
      const smartRes = await this.runSmartGitSyncTick({ force, gitRunner }).catch(() => null);
      if (smartRes?.dispatched) {
        smartRepoSync = {
          dispatched: true,
          sessionId: smartRes.sessionId,
          repoCount: smartRes.repoCount,
          repos: smartRes.repos,
        };
      }
    }

    // 层 2：自定义后台例行任务（dream-agent-task.md），异常独立捕获绝不阻断标准记忆整理
    let customAgentTask = null;
    try {
      const customRes = await this.runCustomAgentTaskTick({
        force,
        isNightly: gate.isNightly,
        dateKey: customTaskDateKey,
        cooldownMs: customTaskCooldownMs,
      });
      if (customRes?.dispatched) {
        customAgentTask = {
          dispatched: true,
          sessionId: customRes.sessionId,
          title: customRes.title || null,
          error: null,
        };
      }
    } catch (err) {
      customAgentTask = {
        dispatched: false,
        sessionId: null,
        title: null,
        error: String(err?.message ?? err).slice(0, 200),
      };
    }

    const nextSessionCursor = Math.max(state.lastProcessedSessionAt, Number(sessionRes.maxUpdatedAtMs || 0));
    const nextMemCursor = Math.max(state.lastProcessedMemoryMtimeMs, Number(memRes.maxMemoryMtimeMs || 0));
    const memDocCount = (memRes.memoryDeltaCount || 0) + (memRes.episodeDeltaCount || 0);
    const staleCount = parsed.staleMemoryNotes.length;
    const summaryParts = [];
    if (updatedWorkspaces.length > 0) summaryParts.push(`更新 ${updatedWorkspaces.length} 个项目记忆`);
    if (syncedPendingWorkspaces.length > 0) summaryParts.push(`补推 ${syncedPendingWorkspaces.length} 个项目同步`);
    if (smartRepoSync?.dispatched) summaryParts.push(`拉起 ${smartRepoSync.repoCount} 个仓库智能同步`);
    if (customAgentTask?.dispatched) summaryParts.push('拉起自定义后台任务');
    if (appliedActiveSummaries.length > 0) summaryParts.push(`更新 ${appliedActiveSummaries.length} 件活跃事项`);
    if (appliedKnowledgeSummaries.length > 0) summaryParts.push(`刷新 ${appliedKnowledgeSummaries.length} 份知识卡片`);
    if (appliedEvidenceNotes.length > 0) summaryParts.push(`新增 ${appliedEvidenceNotes.length} 条进展记录`);
    if (journalRes.appended > 0) summaryParts.push(`新增 ${journalRes.appended} 条纪要`);
    if (inboxRes.appended > 0) summaryParts.push(`新增 ${inboxRes.appended} 条待办灵感`);
    if (staleCount > 0) summaryParts.push(`${staleCount} 条待对账`);
    const actionSummary = summaryParts.length > 0 ? summaryParts.join('、') : '本轮无新增记忆变动';
    const summaryText = `${actionSummary}（参考 ${sessionRes.newSessionCount || 0} 场对话、${memDocCount} 份项目记忆）`;

    const refWorkspaces = [...new Set([
      ...updatedWorkspaces.map((w) => w.workspaceName).filter(Boolean),
      ...(sessionRes.signals ?? []).map((s) => s?.workspaceName).filter(Boolean),
      ...(memRes.memoryItems ?? []).map((m) => m?.workspaceName).filter(Boolean),
      ...(memRes.episodeItems ?? []).map((e) => e?.workspaceName).filter(Boolean),
    ])].slice(0, 8);
    const addedJournalBullets = Array.isArray(journalRes.addedItems) ? journalRes.addedItems : [];
    const addedInboxItems = Array.isArray(inboxRes.addedItems) ? inboxRes.addedItems : [];
    const durationMs = Math.max(0, Date.now() - startedMs);
    const dreamRecord = {
      id: `dream-${nowMs}`,
      at: nowIso,
      trigger,
      mode: gate.mode,
      modelUsed: resolvedDreamModel?.label ?? (slot ? `${slot.provider}/${slot.model}` : null),
      durationMs,
      summary: summaryText,
      sessionCount: sessionRes.newSessionCount || 0,
      memoryDocCount: memDocCount,
      workspaces: refWorkspaces,
      workspaceResults: workspaceResults.filter((r) => r.status !== 'no_delta' && r.status !== 'memory_not_enabled' && r.status !== 'disabled_by_policy').slice(0, 12),
      personalGitSync,
      smartRepoSync,
      customAgentTask,
      activeUpdates: appliedActiveSummaries.slice(0, 6),
      knowledgeUpdates: appliedKnowledgeSummaries.slice(0, 5),
      evidenceNotes: appliedEvidenceNotes.slice(0, 5),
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
      ...(gate.isNightly && gate.nightlyDateKey ? { lastNightlyDate: gate.nightlyDateKey, lastNightlyAt: nowIso } : {}),
      ...(personalGitSync ? { lastPersonalGitSync: personalGitSync } : {}),
      recentDreams: nextRecentDreams,
      latestStaleNotes: parsed.staleMemoryNotes,
      blindspotCandidates: nextCandidates,
    });
    await svc.refreshAssistantBriefingCache().catch(() => {});
    if (recallIndex && typeof recallIndex.syncSources === 'function') {
      await recallIndex.syncSources().catch(() => {});
    }

    // 重新读取最新的 active.md 供下方期限提醒检测使用
    const latestActiveRaw = await readFile(path.join(assistantDir, '.memory', 'active.md'), 'utf8').catch(() => activeRaw);

    // 5. 第二层：到期事项改由 0-Token 独立提醒引擎推送（遵守免打扰，夜间整理绝不发声打扰睡觉）；
    if (svc.assistantNotifier && typeof svc.assistantNotifier.scanDueItems === 'function') {
      await svc.assistantNotifier.scanDueItems({ trigger: gate.inQuietHours ? 'auto' : trigger, force: false }).catch(() => {});
    }

    const allowNoisyOutput = !gate.inQuietHours || force;
    const explicitSessionNudge = allowNudge === true;
    const effectiveAllowCadence = allowNudge !== null ? Boolean(allowNudge) : !force;
    const hardSignals = detectHardNudgeSignals({
      activeText: isOwnedAssistantLayerFile(latestActiveRaw) ? latestActiveRaw : focusRaw,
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
    const shouldSendNudge = allowNoisyOutput
      && explicitSessionNudge
      && pro.nudgeEnabled !== false
      && !nudgeCoolingDown
      && (freshHardSignals.length > 0 || llmHighNudge);
    const shouldSendCadence = allowNoisyOutput && effectiveAllowCadence && cadenceDue;

    let nudgeSessionId = null;
    if (shouldSendNudge || shouldSendCadence) {
      const promptParts = [];
      let cadenceLabel = null;
      if (shouldSendNudge) {
        promptParts.push('[个人助理提醒]');
        for (const sig of freshHardSignals) promptParts.push(`- 留意到：${sig.reason}`);
        if (llmHighNudge && parsed.nudge?.summary) {
          promptParts.push(`- 摘要：${parsed.nudge.summary}`);
        }
        promptParts.push('请结合我当前的重点和各项目最新状态，用 3 句话内说清楚风险并给 1 个具体建议。');
      } else {
        cadenceLabel = pro.cadence === 'daily' ? '每日' : '每周';
        promptParts.push(`[个人助理${cadenceLabel}复盘]`);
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
          ...(shouldSendCadence ? { lastCadenceAt: nowIso } : {}),
        });
        if (cadenceLabel && svc.assistantNotifier && typeof svc.assistantNotifier.recordCadenceSession === 'function') {
          await svc.assistantNotifier.recordCadenceSession({ sessionId: nudgeSessionId, label: cadenceLabel }).catch(() => {});
        }
      }
    }

    let prepSessionId = null;
    if (!force && !nudgeSessionId && !gate.inQuietHours && ma.scopes?.inboxPrep !== false) {
      const prepRes = await this.runInboxPrepTick({ force: false }).catch(() => null);
      if (prepRes && !prepRes.skipped && prepRes.sessionId) {
        prepSessionId = prepRes.sessionId;
      }
    }

    return {
      ok: true,
      skipped: false,
      trigger,
      mode: gate.mode,
      modelUsed: dreamRecord.modelUsed,
      durationMs,
      summary: summaryText,
      workspaceUpdatedCount: updatedWorkspaces.length,
      workspaceResults,
      personalGitSync,
      smartRepoSync,
      customAgentTask,
      activeUpdatedCount: appliedActiveSummaries.length,
      knowledgeUpdatedCount: appliedKnowledgeSummaries.length,
      evidenceAppended: appliedEvidenceNotes.length,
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

  /**
   * 0-Token 扫描所有已接管项目与个人知识库的 Git 状态（未提交 / 远端新提交 / 分叉），
   * 存在待处理项时拉起一个正常个人助理会话由 AI 综合判断并一体化同步（代码 + 文档 + .memory/）。
   */
  async runSmartGitSyncTick({ force = false, gitRunner = defaultGitSyncRunner } = {}) {
    const svc = this.#service;
    const settings = await svc.home.readSettings();
    const ma = settings.memoryAutomation ?? {};
    const nowDate = svc.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    const state = await svc.home.readAssistantState();

    if (!force) {
      if (ma.gitSync?.smartRepoSyncEnabled !== true) {
        return { ok: true, skipped: true, reason: 'disabled', items: [] };
      }
      const quietHours = ma.schedule?.quietHours ?? settings.assistant?.proactivity?.quietHours ?? '23:00-08:00';
      if (isWithinQuietHours(nowDate, quietHours)) {
        return { ok: true, skipped: true, reason: 'quiet_hours', items: [] };
      }
    }

    const home = await svc.panelHome().catch(() => null);
    const adopted = (home?.projects ?? []).filter((p) => p && p.adopted && p.path);
    const targets = adopted.map((p) => ({ id: p.id, title: p.title, path: p.path }));
    const globalMemoryRoot = svc.home.effectiveGlobalMemoryRoot(settings);
    if (globalMemoryRoot && existsSync(path.join(globalMemoryRoot, '.git'))) {
      targets.push({ id: '__global_memory__', title: 'global-memory', path: globalMemoryRoot });
    }

    const { items, fingerprint } = await scanWorkspacesGitSyncNeeds(targets, {
      fetchRemote: true,
      gitRunner,
    });
    if (items.length === 0) {
      return { ok: true, skipped: true, reason: 'all_repos_synced', items: [] };
    }

    if (!force && state.lastSmartSyncFingerprint && state.lastSmartSyncFingerprint === fingerprint && state.lastSmartSyncAt) {
      const prevMs = Date.parse(state.lastSmartSyncAt);
      if (!Number.isNaN(prevMs) && (nowMs - prevMs) < 6 * HOUR_MS) {
        return { ok: true, skipped: true, reason: 'cooldown', items };
      }
    }

    const prompt = buildSmartGitSyncPrompt(items);
    const launched = await svc.launchSession({
      useAssistant: true,
      text: prompt,
      draftOnly: false,
    });
    const sessionId = launched?.sessionId ?? null;
    if (sessionId && svc.sessions && typeof svc.sessions.rename === 'function') {
      await svc.sessions.rename({
        sessionId,
        title: `🔄 Git 智能同步（${items.length} 个仓库）`,
      }).catch(() => {});
    }

    await svc.home.writeAssistantState({
      lastSmartSyncAt: nowIso,
      lastSmartSyncFingerprint: fingerprint,
      lastSmartSyncSessionId: sessionId,
    }).catch(() => {});

    return {
      ok: true,
      skipped: false,
      dispatched: Boolean(sessionId),
      sessionId,
      workspaceId: launched?.workspaceId ?? null,
      workspaceName: launched?.workspaceName ?? '',
      repoCount: items.length,
      repos: items.map((i) => i.name),
      items,
    };
  }

  /**
   * 层 2：执行用户自定义后台例行任务（assistant/.memory/dream-agent-task.md）。
   * - schedule === 'off' 或文件去除空白/注释后为空时 0 消耗跳过；
   * - 拥有完整个人助理会话工具权限，按频次自动拉起并重命名会话；
   * - 记录 lastCustomAgentTaskDate 与 lastCustomAgentTaskAt 防止同一晚/冷却期内重复触发。
   */
  async runCustomAgentTaskTick({
    force = false,
    isNightly = false,
    dateKey = null,
    cooldownMs = null,
  } = {}) {
    const svc = this.#service;
    const settings = await svc.home.readSettings();
    const ma = settings.memoryAutomation ?? {};
    const schedule = ma.customAgentTask?.schedule ?? 'nightly_only';
    if (schedule === 'off') {
      return { ok: true, skipped: true, dispatched: false, reason: 'disabled' };
    }

    const assistantDir = svc.home.effectiveAssistantPath(settings);
    const { customAgentTaskPrompt } = await readCustomDreamPrompts(assistantDir);
    const effectiveBody = extractEffectivePromptBody(customAgentTaskPrompt, { maxChars: DREAM_AGENT_TASK_MAX_CHARS });
    if (!effectiveBody) {
      return { ok: true, skipped: true, dispatched: false, reason: 'empty_task' };
    }

    const nowDate = svc.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    const ymd = formatDateYmd(nowDate);
    const effectiveDateKey = dateKey || ymd;
    const state = await svc.home.readAssistantState();

    if (!force) {
      if (schedule === 'nightly_only') {
        if (!isNightly) {
          return { ok: true, skipped: true, dispatched: false, reason: 'not_nightly' };
        }
        if (state.lastCustomAgentTaskDate === effectiveDateKey) {
          return { ok: true, skipped: true, dispatched: false, reason: 'already_ran_today' };
        }
      } else if (schedule === 'every_dream') {
        if (isNightly && state.lastCustomAgentTaskDate === effectiveDateKey) {
          return { ok: true, skipped: true, dispatched: false, reason: 'already_ran_today' };
        }
        if (!isNightly && state.lastCustomAgentTaskAt) {
          const prevMs = Date.parse(state.lastCustomAgentTaskAt);
          const effectiveCooldownMs = Number.isFinite(Number(cooldownMs))
            ? Math.max(0, Number(cooldownMs))
            : (Number(ma.schedule?.cooldownMinutes) || 180) * MINUTE_MS;
          if (!Number.isNaN(prevMs) && (nowMs - prevMs) < effectiveCooldownMs) {
            return { ok: true, skipped: true, dispatched: false, reason: 'cooldown' };
          }
        }
      }
    }

    const title = `🌙 自定义例行任务（${ymd}）`;
    const prompt = buildCustomAgentTaskPrompt(effectiveBody, { dateStr: ymd });
    const launched = await svc.launchSession({
      useAssistant: true,
      text: prompt,
      draftOnly: false,
    });
    const sessionId = launched?.sessionId ?? null;
    if (sessionId && svc.sessions && typeof svc.sessions.rename === 'function') {
      await svc.sessions.rename({ sessionId, title }).catch(() => {});
    }

    await svc.home.writeAssistantState({
      lastCustomAgentTaskDate: effectiveDateKey,
      lastCustomAgentTaskAt: nowIso,
      lastCustomAgentTaskSessionId: sessionId,
    }).catch(() => {});

    return {
      ok: true,
      skipped: false,
      dispatched: Boolean(sessionId),
      sessionId,
      title,
      workspaceId: launched?.workspaceId ?? null,
      workspaceName: launched?.workspaceName ?? '',
    };
  }

  async runInboxPrepTick({ force = false } = {}) {
    const svc = this.#service;
    const settings = await svc.home.readSettings();
    const ma = settings.memoryAutomation ?? null;
    const pro = settings.assistant?.proactivity ?? { enabled: false, quietHours: '23:00-08:00' };
    const nowDate = svc.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    const state = await svc.home.readAssistantState();

    const assistantDir = svc.home.effectiveAssistantPath(settings);
    const initialPendingCount = await countAssistantPendingPrepItems(assistantDir);
    if (initialPendingCount === 0) {
      return { ok: true, skipped: true, reason: 'no_prep_items' };
    }

    if (!force) {
      if (!pro.enabled || ma?.scopes?.inboxPrep === false) {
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

    const target = await svc.ensureAssistantWorkspace();
    const memDir = path.join(target.path || assistantDir, '.memory');
    const activePath = path.join(memDir, 'active.md');
    const activeRaw = existsSync(activePath) ? await readFile(activePath, 'utf8').catch(() => '') : '';
    const activePending = parsePendingPrepItems(activeRaw);

    let targetPath = activePath;
    let targetRaw = activeRaw;
    let pending = activePending;
    let remainingTotal = activePending.length;

    if (!isOwnedAssistantLayerFile(activeRaw)) {
      const legacyInboxPath = path.join(memDir, 'inbox.md');
      const legacyRaw = existsSync(legacyInboxPath) ? await readFile(legacyInboxPath, 'utf8').catch(() => '') : '';
      const legacyPending = parsePendingPrepItems(legacyRaw);
      remainingTotal += legacyPending.length;
      if (activePending.length === 0 && legacyPending.length > 0) {
        targetPath = legacyInboxPath;
        targetRaw = legacyRaw;
        pending = legacyPending;
      }
    }

    if (pending.length === 0) {
      return { ok: true, skipped: true, reason: 'no_prep_items' };
    }

    const item = pending[0];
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

    // 强制武装三层只读硬边界（先挂单调工具守卫 + 持久化只读沙箱，仅在守卫已挂载时才写入 approval/policy='never'）：
    svc.registerReadonlyBackgroundSession?.(created.sessionId, { kind: 'inbox-prep' });
    if (typeof sessions.setSandboxMode === 'function') {
      sessions.setSandboxMode(created.sessionId, 'read-only');
    }
    const guardInstalled = typeof svc.isReadonlyGuardInstalled === 'function'
      ? svc.isReadonlyGuardInstalled()
      : false;
    if (guardInstalled && typeof sessions.setApprovalPolicy === 'function') {
      sessions.setApprovalPolicy(created.sessionId, 'never');
    }

    const prepPrompt = [
      `[后台提前调研] 请为以下个人待办/灵感完成只读调研与方案梳理：`,
      `> ${item.cleanTask}`,
      '',
      '硬性约束（已由系统 ctx.tools.guard 只读白名单守卫与 read-only 沙箱强制执行）：',
      '1. 仅可使用纯只读文件/检索工具与 Fleet 只读记忆工具（`fleet_recall`、`fleet_workspace_memory_read`、`fleet_panorama` 等），禁止修改文件、执行命令或访问敏感凭据路径；',
      '2. 输出精炼调研摘要：背景与既有约束、2 个可选方案对比、主要风险与避坑点、以及我下次开工的 1-3 个具体执行步骤。',
    ].join('\n');

    await sessions.prompt({
      sessionId: created.sessionId,
      requestId: newRequestId(),
      mode: 'queue',
      text: prepPrompt,
    });

    const nextContent = markInboxItemPrepared(targetRaw, item.rawLine, created.sessionId);
    await writeFile(targetPath, nextContent, 'utf8');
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
      remainingCount: Math.max(0, remainingTotal - 1),
    };
  }
}

/**
 * 提取 active.md / inbox.md 中带 [待调研] 或 [待备料] 且尚未完成的列表项（兼容 4 层 entryId 与尾部元数据）。
 */
export function parsePendingPrepItems(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim()) return [];
  const items = [];
  for (const line of markdown.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('- ') && !trimmed.startsWith('* ')) continue;
    const hasTag = trimmed.includes('[待调研]') || trimmed.includes('[待备料]');
    const isDone = trimmed.includes('[已调研') || trimmed.includes('[已备料');
    if (!hasTag || isDone) continue;
    const cleanTask = trimmed
      .slice(2)
      .replace(/^\[[A-Za-z0-9_-]{4,48}\]\s+/, '')
      .replace(/\[待调研\]|\[待备料\]/g, '')
      .replace(/\s+\[(?:状态|期限|关联|负责|可信|来源|有效期至|更新):[^\]\n]+\]\s*$/, '')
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
