// 阶段 A：业务项目工作区 .memory/ 后台自动整理引擎（零运行时依赖）。
// 安全红线：
// 1. 零工具调用：Host 采集增量 -> 整理模型纯输出结构化 JSON -> Host 白名单校验落盘；
// 2. 分文件硬权限：可刷新 NOW.md、只追加 timeline.md / pitfalls.md / 补捞 episodes/；
//    后台严禁修改 AGENTS.md，严禁删除或覆盖既有 decisions.md / architecture.md 定论；
// 3. 脏文件保护：用户正在编辑的 .memory/* 文件绝不覆盖；
// 4. 完整可逆：Git 仓走安全 pull/commit/push 与 chore(memory) revert，非 Git 仓自动留存近 3 份快照。

import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { callRouterModel } from './llm-router.js';
import { resolveAuxiliaryModelSlot } from './dsh-adapter.js';
import { detectSecret } from './home.js';
import { dreamWorkspaceMemory, scanWorkspaceMemory } from './workspace-memory.js';
import {
  defaultGitSyncRunner,
  finalizeGitSyncAfterWrite,
  prepareGitSyncBeforeWrite,
  rollbackGitMemoryCommit,
} from './git-memory-sync.js';
import { resolveEffectiveSessionModel } from './service.js';

const MAX_BACKUPS_PER_WORKSPACE = 3;
const NOW_LINE_BUDGET = 60;

function sanitizeSlug(raw, fallback = 'ws') {
  return String(raw ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || fallback;
}

function formatDateYmd(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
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
 * 解析单工作区的有效记忆自动化与 Git 同步策略（单仓覆写 > 全局默认）。
 */
export function resolveEffectiveWorkspacePolicy(wsId, memoryAutomation) {
  const ma = memoryAutomation ?? {};
  const pol = (wsId && ma.workspacePolicies && typeof ma.workspacePolicies === 'object')
    ? ma.workspacePolicies[wsId]
    : null;
  const globalWorkspaceEnabled = ma.scopes?.workspaceMemory !== false;
  const automationEnabled = pol?.automation === 'disabled'
    ? false
    : (pol?.automation === 'enabled' ? true : globalWorkspaceEnabled);
  const gitSyncMode = pol?.gitSyncMode && pol.gitSyncMode !== 'inherit'
    ? pol.gitSyncMode
    : (ma.gitSync?.workspaceDefaultMode ?? 'commit');
  const excludeEpisodesOnPush = typeof pol?.excludeEpisodesOnPush === 'boolean'
    ? pol.excludeEpisodesOnPush
    : Boolean(ma.gitSync?.excludeEpisodesOnPush);
  const rawDirty = ma.gitSync?.dirtyRepoPolicy;
  let dirtyRepoPolicy = ['commit_memory', 'write_no_commit', 'skip'].includes(rawDirty)
    ? rawDirty
    : 'commit_memory';
  // 开启「Git 仓库智能同步（由 AI 综合处理）」时，脏业务仓不再碎片化单提 .memory/，留给智能同步会话连代码带记忆一起处理
  if (ma.gitSync?.smartRepoSyncEnabled === true && dirtyRepoPolicy === 'commit_memory') {
    dirtyRepoPolicy = 'write_no_commit';
  }
  return {
    automationEnabled,
    gitSyncMode: ['off', 'commit', 'sync'].includes(gitSyncMode) ? gitSyncMode : 'commit',
    excludeEpisodesOnPush,
    dirtyRepoPolicy,
    commitMessagePrefix: ma.gitSync?.commitMessagePrefix || 'chore(memory):',
  };
}

/**
 * 解析后台整理专用模型槽位：
 * 优先级：夜间覆写(isNightly) -> 配置模式(custom / profile / auxiliary / follow_assistant) -> 兜底 catalog.default
 */
export async function resolveDreamModelSlot({
  settings,
  isNightly = false,
  getAuxiliaryModel = null,
  sessions = null,
} = {}) {
  const ma = settings?.memoryAutomation ?? {};
  const modelCfg = ma.model ?? { mode: 'follow_assistant' };
  const profiles = settings?.modelRouting?.profiles ?? [];

  const trySpec = async (spec, sourceTag) => {
    if (!spec || typeof spec !== 'object') return null;
    if (spec.mode === 'custom' && spec.slot?.provider && spec.slot?.model) {
      return {
        slot: spec.slot,
        source: `${sourceTag}:custom`,
        label: `${spec.slot.provider}/${spec.slot.model}`,
      };
    }
    if (spec.mode === 'profile' && spec.profileId) {
      const prof = profiles.find((p) => p.id === spec.profileId && p.provider && p.model);
      if (prof) {
        const slot = {
          provider: prof.provider,
          model: prof.model,
          ...(prof.reasoningEffort ? { reasoningEffort: prof.reasoningEffort } : {}),
        };
        return {
          slot,
          source: `${sourceTag}:profile:${prof.id}`,
          label: `${prof.name || prof.id} (${slot.provider}/${slot.model})`,
        };
      }
    }
    if (spec.mode === 'auxiliary' && typeof getAuxiliaryModel === 'function') {
      const auxSvc = getAuxiliaryModel();
      const catalog = sessions && typeof sessions.modelCatalog === 'function'
        ? await sessions.modelCatalog().catch(() => null)
        : null;
      const auxRes = resolveAuxiliaryModelSlot({ auxiliaryModel: auxSvc, catalog });
      const auxSlot = auxRes?.slot ?? null;
      if (auxSlot?.provider && auxSlot?.model) {
        return {
          slot: auxSlot,
          source: `${sourceTag}:auxiliary`,
          label: `auxiliary (${auxSlot.provider}/${auxSlot.model})`,
        };
      }
    }
    if (spec.mode === 'follow_assistant') {
      const resolved = resolveEffectiveSessionModel({
        modelRouting: settings?.modelRouting,
        isAssistant: true,
        assistantSettings: settings?.assistant,
        preferThinkingFallback: true,
      });
      if (resolved?.slot?.provider && resolved?.slot?.model) {
        return {
          slot: resolved.slot,
          source: `${sourceTag}:follow_assistant`,
          label: `${resolved.slot.provider}/${resolved.slot.model}`,
        };
      }
    }
    return null;
  };

  if (isNightly && modelCfg.nightlyOverride) {
    const over = await trySpec(modelCfg.nightlyOverride, 'nightly');
    if (over) return over;
  }

  const primary = await trySpec(modelCfg, 'dream');
  if (primary) return primary;

  // 兜底：若 auxiliary 或 profile 暂不可用，先回退到 follow_assistant，再回退到 catalog.default
  if (modelCfg.mode !== 'follow_assistant') {
    const fallbackAsst = await trySpec({ mode: 'follow_assistant' }, 'fallback');
    if (fallbackAsst) return fallbackAsst;
  }
  if (sessions && typeof sessions.modelCatalog === 'function') {
    const cat = await sessions.modelCatalog().catch(() => null);
    if (cat?.default?.provider && cat?.default?.model) {
      return {
        slot: cat.default,
        source: 'fallback:catalog_default',
        label: `${cat.default.provider}/${cat.default.model}`,
      };
    }
  }
  return { slot: null, source: 'unavailable', label: null };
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

async function collectSafePendingMemoryPaths(workspacePath, dirtyMemoryPaths = []) {
  const root = path.resolve(workspacePath);
  const safe = [];
  const seen = new Set();
  for (const raw of Array.isArray(dirtyMemoryPaths) ? dirtyMemoryPaths : []) {
    const rel = String(raw ?? '').replace(/\\/g, '/').replace(/^\.\/+/, '').trim();
    if (!rel || !rel.startsWith('.memory/') || rel.includes('..') || seen.has(rel)) continue;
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
 * 容错解析项目记忆整理模型输出。
 */
export function parseWorkspaceDreamJson(rawText) {
  const jsonStr = extractFirstJsonObject(rawText);
  if (!jsonStr) {
    throw new Error('WORKSPACE_DREAM_PARSE_ERROR: no JSON object found');
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonStr);
  } catch (err) {
    throw new Error(`WORKSPACE_DREAM_PARSE_ERROR: invalid JSON (${err.message})`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('WORKSPACE_DREAM_PARSE_ERROR: output must be a JSON object');
  }

  const cleanList = (arr, limit, maxLen = 240) => {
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

  let nowContent = null;
  if (typeof parsed.nowContent === 'string' && parsed.nowContent.trim().length > 10) {
    const lines = parsed.nowContent.replace(/\r\n/g, '\n').trim().split('\n');
    const bounded = lines.length > NOW_LINE_BUDGET ? lines.slice(0, NOW_LINE_BUDGET) : lines;
    nowContent = bounded.join('\n').trim();
  }

  let episode = null;
  if (parsed.episode && typeof parsed.episode === 'object' && !Array.isArray(parsed.episode)) {
    const shouldArchive = parsed.episode.shouldArchive !== false;
    const title = String(parsed.episode.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const slug = String(parsed.episode.slug ?? title).replace(/\s+/g, '-').trim().slice(0, 56);
    const summary = String(parsed.episode.summary ?? '').trim().slice(0, 3200);
    const userQuotes = cleanList(parsed.episode.userQuotes, 8, 400);
    const rejectedAlternatives = cleanList(parsed.episode.rejectedAlternatives, 5, 240);
    if (shouldArchive && title && summary.length >= 20) {
      episode = { title, slug, summary, userQuotes, rejectedAlternatives };
    }
  }

  const summary = typeof parsed.summary === 'string' && parsed.summary.trim()
    ? parsed.summary.replace(/[\r\n]+/g, ' ').trim().slice(0, 96)
    : 'auto-consolidate project memory';

  return {
    changed: parsed.changed !== false,
    summary,
    nowContent,
    timelineNotes: cleanList(parsed.timelineNotes, 3, 220),
    pitfallNotes: cleanList(parsed.pitfallNotes, 3, 240),
    decisionAppends: cleanList(parsed.decisionAppends, 2, 240),
    episode,
  };
}

/**
 * 为非 Git 或通用工作区记忆变更保存写入前快照（每工作区保留最近 3 份）。
 */
export async function backupWorkspaceMemorySnapshot(controlRoot, wsId, workspacePath, relFiles = [], nowMs = Date.now()) {
  const safeId = sanitizeSlug(wsId, 'ws');
  const backupId = `bk-${nowMs}-${Math.random().toString(16).slice(2, 6)}`;
  const wsBackupRoot = path.join(controlRoot, '.fleet', 'backups', 'memory', safeId);
  const snapDir = path.join(wsBackupRoot, backupId);
  const root = path.resolve(workspacePath);
  const manifest = {
    version: 1,
    backupId,
    workspaceId: wsId,
    workspacePath: root,
    createdAt: new Date(nowMs).toISOString(),
    files: [],
  };

  await mkdir(snapDir, { recursive: true });
  for (const rawRel of relFiles) {
    const rel = String(rawRel ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!rel || !rel.startsWith('.memory/') || rel.includes('..')) continue;
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root + path.sep)) continue;
    const existed = existsSync(abs);
    if (existed) {
      const dst = path.join(snapDir, rel);
      await mkdir(path.dirname(dst), { recursive: true });
      await copyFile(abs, dst);
    }
    manifest.files.push({ rel, existed });
  }
  await writeFile(path.join(snapDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  // 清理超过 3 份的旧快照
  const entries = (await readdir(wsBackupRoot).catch(() => []))
    .filter((n) => n.startsWith('bk-'))
    .sort();
  if (entries.length > MAX_BACKUPS_PER_WORKSPACE) {
    for (const stale of entries.slice(0, entries.length - MAX_BACKUPS_PER_WORKSPACE)) {
      await rm(path.join(wsBackupRoot, stale), { recursive: true, force: true }).catch(() => {});
    }
  }
  return { backupId, snapDir, fileCount: manifest.files.length };
}

/**
 * 从快照一键恢复工作区 .memory/ 文件。
 */
export async function restoreWorkspaceMemorySnapshot(controlRoot, wsId, workspacePath, backupId) {
  const safeId = sanitizeSlug(wsId, 'ws');
  const safeBk = sanitizeSlug(backupId, '');
  if (!safeBk) return { ok: false, code: 'INVALID_BACKUP_ID', message: 'Invalid backupId' };
  const snapDir = path.join(controlRoot, '.fleet', 'backups', 'memory', safeId, safeBk);
  const manifestPath = path.join(snapDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    return { ok: false, code: 'BACKUP_NOT_FOUND', message: `Memory backup ${safeBk} not found` };
  }
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const root = path.resolve(workspacePath);
  const restored = [];
  const removed = [];
  for (const entry of manifest.files ?? []) {
    const rel = String(entry?.rel ?? '').replace(/\\/g, '/');
    if (!rel || !rel.startsWith('.memory/') || rel.includes('..')) continue;
    const dstAbs = path.resolve(root, rel);
    if (!dstAbs.startsWith(root + path.sep)) continue;
    if (entry.existed) {
      const srcAbs = path.join(snapDir, rel);
      if (existsSync(srcAbs)) {
        await mkdir(path.dirname(dstAbs), { recursive: true });
        await copyFile(srcAbs, dstAbs);
        restored.push(rel);
      }
    } else if (existsSync(dstAbs)) {
      await rm(dstAbs, { force: true });
      removed.push(rel);
    }
  }
  return { ok: true, backupId: safeBk, restored, removed };
}

function appendDedupBullets(existingText, headerTitle, dateStr, items, { tag = '' } = {}) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const base = existingText && existingText.trim()
    ? existingText
    : `# ${headerTitle}\n\n> 更新日期：${dateStr}\n`;
  const existingNorm = new Set(
    base
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^[-*]\s*(\[\d{4}-\d{2}-\d{2}\]\s*)?/, '').toLowerCase())
      .filter(Boolean),
  );
  const toAdd = [];
  for (const item of items) {
    const clean = String(item ?? '')
      .trim()
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*]\s+/, '')
      .replace(/^\[?\d{4}-\d{2}-\d{2}\]?\s*[｜|—:-]?\s*/, '')
      .trim();
    if (!clean) continue;
    if (existingNorm.has(clean.toLowerCase())) continue;
    existingNorm.add(clean.toLowerCase());
    toAdd.push(`- [${dateStr}]${tag ? ` ${tag}` : ''} ${clean}`);
  }
  if (toAdd.length === 0) return null;
  return `${base.replace(/\s*$/, '')}\n${toAdd.join('\n')}\n`;
}

function buildAutoEpisodeMarkdown(episode, { dateStr, sessionTitle = null } = {}) {
  const lines = [
    `# ${episode.title}（${dateStr}）`,
    '',
    `> 日期：${dateStr} ｜ 来源：夜间自动补捞归档（auto-archived）${sessionTitle ? ` ｜ 会话：${sessionTitle}` : ''}`,
    '',
    '## 一、专题结论与方案骨架',
    '',
    episode.summary,
  ];
  if (Array.isArray(episode.rejectedAlternatives) && episode.rejectedAlternatives.length > 0) {
    lines.push('', '### 淘汰/未采用路线', ...episode.rejectedAlternatives.map((x) => `- ${x}`));
  }
  lines.push('', '## 二、原始交锋与关键指令记录', '');
  if (Array.isArray(episode.userQuotes) && episode.userQuotes.length > 0) {
    for (const q of episode.userQuotes) {
      lines.push(`> **用户原话**：${q}`, '');
    }
  } else {
    lines.push('- （本篇由夜间后台从近期会话提炼补捞，原始对话保留在 DSH 会话记录中）', '');
  }
  return lines.join('\n').trimEnd() + '\n';
}

async function readLatestMemoryMtimeMs(workspacePath) {
  const memDir = path.join(path.resolve(workspacePath), '.memory');
  if (!existsSync(memDir)) return 0;
  let maxMs = 0;
  const names = ['NOW.md', 'architecture.md', 'decisions.md', 'pitfalls.md', 'timeline.md'];
  for (const name of names) {
    const p = path.join(memDir, name);
    try {
      const st = await stat(p);
      if (st.mtimeMs > maxMs) maxMs = st.mtimeMs;
    } catch { /* ignore */ }
  }
  return Math.round(maxMs);
}

async function collectGitCommitsSince(workspacePath, lastCommitSha, { gitRunner = defaultGitSyncRunner } = {}) {
  const root = path.resolve(workspacePath);
  const headRes = await gitRunner(root, ['rev-parse', 'HEAD']);
  if (headRes.code !== 0 || !headRes.stdout.trim()) {
    return { headSha: null, commits: [], commitCount: 0 };
  }
  const headSha = headRes.stdout.trim();
  if (lastCommitSha && lastCommitSha === headSha) {
    return { headSha, commits: [], commitCount: 0 };
  }

  let rangeArg = '-n';
  let rangeVal = '6';
  if (lastCommitSha) {
    const anc = await gitRunner(root, ['merge-base', '--is-ancestor', lastCommitSha, 'HEAD']);
    if (anc.code === 0) {
      rangeArg = `${lastCommitSha}..HEAD`;
      rangeVal = null;
    }
  }
  const logArgs = rangeVal
    ? ['log', rangeArg, rangeVal, '--no-merges', '--stat=72', '--format=---COMMIT---%n%h %cs %s']
    : ['log', rangeArg, '--max-count=15', '--no-merges', '--stat=72', '--format=---COMMIT---%n%h %cs %s'];
  const logRes = await gitRunner(root, logArgs);
  if (logRes.code !== 0 || !logRes.stdout.trim()) {
    return { headSha, commits: [], commitCount: 0 };
  }

  const commits = [];
  for (const block of logRes.stdout.split('---COMMIT---')) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    const lines = trimmed.split(/\r?\n/);
    const header = lines[0]?.trim() || '';
    if (!header) continue;
    // 跳过纯记忆自动提交本身，防止自我循环触发整理
    if (/\bchore\(memory\):/i.test(header)) continue;
    const statLines = lines.slice(1).map((l) => l.trim()).filter(Boolean).slice(0, 6);
    commits.push({
      header: header.slice(0, 140),
      files: statLines.join('; ').slice(0, 240),
    });
    if (commits.length >= 12) break;
  }
  return { headSha, commits, commitCount: commits.length };
}

export class WorkspaceDreamer {
  #service;

  constructor(service) {
    this.#service = service;
  }

  async #collectWorkspaceSessions(ws, sinceMs, { maxSessions = 6 } = {}) {
    const svc = this.#service;
    const sessions = svc.sessions;
    if (!sessions || typeof sessions.listSessionsForRecall !== 'function') {
      return { sessions: [], maxUpdatedAtMs: sinceMs };
    }
    const wsCanon = path.resolve(ws.path);
    const extraCanons = (ws.extraDirs ?? []).filter(Boolean).map((d) => path.resolve(d));
    const allowedCwds = [wsCanon, ...extraCanons];
    const all = await sessions.listSessionsForRecall({ allowedCwds }).catch(() => []);
    const matchesCwd = (cwd) => {
      if (!cwd) return false;
      const c = path.resolve(cwd);
      return c === wsCanon || extraCanons.includes(c);
    };

    const getUpd = (s) => Number(s?.updatedAtMs ?? s?.updatedAt ?? s?.createdAtMs ?? 0) || 0;
    const filtered = all
      .filter((s) => s && s.origin !== 'subagent' && matchesCwd(s.cwd))
      .filter((s) => getUpd(s) > sinceMs)
      .sort((a, b) => getUpd(b) - getUpd(a))
      .slice(0, maxSessions);

    const out = [];
    let maxUpdatedAtMs = sinceMs;
    for (const meta of filtered) {
      const upd = getUpd(meta);
      if (upd > maxUpdatedAtMs) maxUpdatedAtMs = upd;
      let turns = [];
      if (typeof sessions.readSessionTurns === 'function') {
        const res = await sessions.readSessionTurns(meta.sessionId, { maxTurns: 12, maxChars: 3200 }).catch(() => null);
        turns = Array.isArray(res?.turns) ? res.turns : [];
      }
      const userTurns = turns.filter((t) => t.role === 'user');
      const snippets = [];
      for (const t of turns.slice(-8)) {
        const roleLabel = t.role === 'user' ? '用户' : '助手';
        const txt = await svc.redactText(String(t.text ?? '').replace(/\s+/g, ' ').trim(), { maxChars: 280 });
        if (txt) snippets.push(`${roleLabel}：${txt}`);
      }
      out.push({
        sessionId: meta.sessionId,
        title: String(meta.title ?? '').slice(0, 100),
        updatedAt: upd,
        userTurnCount: userTurns.length,
        snippets,
      });
    }
    return { sessions: out, maxUpdatedAtMs };
  }

  async consolidateOneWorkspace({
    workspace,
    memoryAutomation,
    slot,
    llm,
    nowDate = new Date(),
    ignoreDelta = false,
    gitRunner = defaultGitSyncRunner,
  }) {
    const svc = this.#service;
    const ws = workspace;
    const policy = resolveEffectiveWorkspacePolicy(ws.id, memoryAutomation);
    if (!policy.automationEnabled) {
      return {
        workspaceId: ws.id,
        workspaceName: ws.title,
        status: 'disabled_by_policy',
        written: [],
      };
    }

    const scan = await scanWorkspaceMemory(ws.path);
    if (!scan.memoryEnabled) {
      return {
        workspaceId: ws.id,
        workspaceName: ws.title,
        status: 'memory_not_enabled',
        written: [],
      };
    }

    const allState = await svc.home.readWorkspaceConsolidationState();
    const wsState = allState.workspaces[ws.id] ?? {
      lastCommitSha: null,
      lastSessionUpdatedAt: 0,
      lastMemoryMtimeMs: 0,
      lastConsolidatedAt: null,
    };

    // 先做前置 Git 同步准备（sync 模式下先 pull --ff-only 再采集增量，避免基于旧状态整理）
    const prep = await prepareGitSyncBeforeWrite(ws.path, {
      mode: policy.gitSyncMode,
      dirtyRepoPolicy: policy.dirtyRepoPolicy,
      gitRunner,
    });

    if (!prep.allowWrite) {
      await svc.home.writeWorkspaceConsolidationState(ws.id, {
        lastGitSyncStatus: prep.action,
        lastError: prep.reason || prep.pullError || prep.action,
      }).catch(() => {});
      return {
        workspaceId: ws.id,
        workspaceName: ws.title,
        status: 'skipped_git_guard',
        gitStatus: prep.action,
        reason: prep.reason || prep.pullError || prep.action,
        pulled: false,
        pushed: false,
        written: [],
      };
    }

    const gitDelta = prep.isGitRepo
      ? await collectGitCommitsSince(ws.path, wsState.lastCommitSha, { gitRunner })
      : { headSha: null, commits: [], commitCount: 0 };

    const maxSess = Math.min(8, Math.max(2, Number(memoryAutomation?.budget?.maxSessionsPerRun) || 6));
    const sessDelta = await this.#collectWorkspaceSessions(ws, wsState.lastSessionUpdatedAt || 0, { maxSessions: maxSess });
    const latestMemMtime = await readLatestMemoryMtimeMs(ws.path);
    const hasDelta = gitDelta.commitCount > 0 || sessDelta.sessions.length > 0;

    if (!hasDelta && !ignoreDelta && memoryAutomation?.budget?.skipIfNoDelta !== false) {
      const pendingMemPaths = (policy.dirtyRepoPolicy === 'commit_memory'
        && prep.allowCommit
        && (policy.gitSyncMode === 'commit' || policy.gitSyncMode === 'sync'))
        ? await collectSafePendingMemoryPaths(ws.path, prep.health?.dirtyMemoryPaths)
        : [];
      const hasPendingPush = policy.gitSyncMode === 'sync'
        && prep.allowPush
        && ((prep.ahead || 0) > 0 || Boolean(prep.rebased));

      // 若存在未提交的受控 .memory/ 改动或积压/刚变基的本地提交，顺手 0-Token 完成提交/推送
      if (pendingMemPaths.length > 0 || hasPendingPush) {
        const syncOnly = await finalizeGitSyncAfterWrite(ws.path, {
          prep,
          pathsToStage: pendingMemPaths,
          excludeEpisodesOnPush: policy.excludeEpisodesOnPush,
          commitMessagePrefix: policy.commitMessagePrefix,
          summary: pendingMemPaths.length > 0
            ? `sync pending project memory (${formatDateYmd(nowDate)})`
            : 'sync pending memory commits',
          gitRunner,
        });
        const postHeadRes = prep.isGitRepo
          ? await gitRunner(path.resolve(ws.path), ['rev-parse', 'HEAD'])
          : { code: 1, stdout: '' };
        const finalHeadSha = postHeadRes.code === 0 && postHeadRes.stdout.trim()
          ? postHeadRes.stdout.trim()
          : (gitDelta.headSha ?? wsState.lastCommitSha);
        await svc.home.writeWorkspaceConsolidationState(ws.id, {
          lastCommitSha: finalHeadSha,
          lastGitSyncStatus: syncOnly.status,
          ...(syncOnly.commitHash ? { lastCommitHash: syncOnly.commitHash } : {}),
          lastError: syncOnly.pushError ?? syncOnly.error ?? null,
        }).catch(() => {});
        const didSync = Boolean(syncOnly.pushed || syncOnly.committed);
        return {
          workspaceId: ws.id,
          workspaceName: ws.title,
          status: didSync ? 'synced_pending' : 'no_delta',
          gitStatus: syncOnly.status,
          commitHash: syncOnly.commitHash ?? null,
          pulled: Boolean(syncOnly.pulled || prep.pulled),
          pushed: Boolean(syncOnly.pushed),
          reason: syncOnly.pushError || syncOnly.error || syncOnly.reason || null,
          written: syncOnly.stagedPaths ?? [],
        };
      }
      return {
        workspaceId: ws.id,
        workspaceName: ws.title,
        status: prep.pulled ? 'pulled_no_delta' : 'no_delta',
        gitStatus: prep.pulled ? 'pulled_no_changes' : null,
        pulled: Boolean(prep.pulled),
        pushed: false,
        written: [],
      };
    }

    const memDir = path.join(path.resolve(ws.path), '.memory');
    const readMem = async (name) => readFile(path.join(memDir, name), 'utf8').catch(() => '');
    const [nowRaw, timelineRaw, pitfallsRaw, decisionsRaw] = await Promise.all([
      readMem('NOW.md'),
      readMem('timeline.md'),
      readMem('pitfalls.md'),
      readMem('decisions.md'),
    ]);

    const minTurnsForEp = Number(memoryAutomation?.budget?.minSessionTurnsForEpisode) || 3;
    const allowEpisodes = memoryAutomation?.scopes?.autoArchiveEpisodes !== false;
    const allowDecisionsAppend = memoryAutomation?.scopes?.allowDecisionsAppend === true;
    const qualifyingSessions = sessDelta.sessions.filter((s) => s.userTurnCount >= minTurnsForEp);

    const dateStr = formatDateYmd(nowDate);
    const systemPrompt = [
      '你是项目记忆后台自动整理助手。你的任务是根据本轮新增 Git 提交与新增对话摘要，精准更新该项目的 `.memory/` 文件。',
      '严格规则：',
      '1. 只输出一个合法 JSON 对象，不要 markdown 代码块外的任何说明。',
      '2. 绝对忠于新增事实，绝不杜撰未发生的改动；如果新增信息不足以改写某文件，该字段输出 null 或 []。',
      '3. nowContent（字符串或 null）：仅在当前进度/基线/下一步确实有实质变化时输出完整的更新后 NOW.md 正文，必须 ≤ 55 行、日期使用绝对日期 ' + dateStr + '、保留原文件中仍未完成的待办与有效上下文，禁止写内部黑话。',
      '4. timelineNotes（0–3 条字符串）：把有意义的里程碑/交付聚合成精炼记录，绝不逐条抄碎 commit 流水账；不要重复已有 timeline.md 内容。',
      '5. pitfallNotes（0–3 条字符串）：仅当新增提交或会话出现明确根因与解决方案时记录。',
      allowDecisionsAppend
        ? '6. decisionAppends（0–2 条字符串）：仅记录新增的明确架构/方案拍板，绝不删改或推翻既有决策。'
        : '6. decisionAppends：当前配置禁用自动写 decisions.md，请固定输出 []。',
      (allowEpisodes && qualifyingSessions.length > 0)
        ? '7. episode（对象或 null）：仅当新增会话中存在已收敛的实质架构设计/深度对比/重大方案拍板（非琐碎修 bug）时，输出 { shouldArchive: true, title, slug, summary, rejectedAlternatives: [], userQuotes: [] }；否则输出 null。'
        : '7. episode：固定输出 null。',
      '8. summary：不超过 50 字的一句话中文摘要（用于独立提交信息与整理记录）。',
      '9. 严禁写入任何密钥、Token、密码或 Cookie。',
    ].join('\n');

    const inputPayload = {
      project: ws.title,
      today: dateStr,
      currentNowMd: await svc.redactText(nowRaw, { maxChars: 2400 }),
      recentTimelineTail: await svc.redactText(timelineRaw.split(/\r?\n/).slice(-18).join('\n'), { maxChars: 1400 }),
      recentPitfallsTail: await svc.redactText(pitfallsRaw.split(/\r?\n/).slice(-15).join('\n'), { maxChars: 1200 }),
      ...(allowDecisionsAppend ? { recentDecisionsTail: await svc.redactText(decisionsRaw.split(/\r?\n/).slice(-15).join('\n'), { maxChars: 1200 }) } : {}),
      newCommits: gitDelta.commits,
      newSessions: sessDelta.sessions.map((s) => ({
        title: s.title,
        userTurnCount: s.userTurnCount,
        snippets: s.snippets,
      })),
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
      parsed = parseWorkspaceDreamJson(res.text);
    } catch (err) {
      await svc.home.writeWorkspaceConsolidationState(ws.id, {
        lastError: String(err?.message ?? err).slice(0, 220),
      }).catch(() => {});
      return {
        workspaceId: ws.id,
        workspaceName: ws.title,
        status: 'llm_error',
        reason: String(err?.message ?? err).slice(0, 200),
        pulled: Boolean(prep.pulled),
        pushed: false,
        written: [],
      };
    }

    const protectedSet = new Set((prep.protectedPaths ?? []).map((p) => p.replace(/\\/g, '/')));
    const forgottenTerms = svc.assistantMemory?.forgotten
      ? await svc.assistantMemory.forgotten.read().then((f) => f.terms ?? []).catch(() => [])
      : [];
    const containsForgotten = (text) => {
      const lower = String(text ?? '').toLowerCase();
      return forgottenTerms.some((term) => term && lower.includes(String(term).toLowerCase()));
    };
    const isSafeText = (text) => Boolean(text) && !detectSecret(text) && !containsForgotten(text);

    const upserts = {};
    const targetRelFiles = [];

    if (parsed.nowContent && !protectedSet.has('.memory/NOW.md') && isSafeText(parsed.nowContent)) {
      if (parsed.nowContent.trim() !== nowRaw.trim()) {
        upserts['NOW.md'] = parsed.nowContent;
        targetRelFiles.push('.memory/NOW.md');
      }
    }

    const safePitfalls = parsed.pitfallNotes.filter(isSafeText);
    if (safePitfalls.length > 0 && !protectedSet.has('.memory/pitfalls.md')) {
      const nextPitfalls = appendDedupBullets(pitfallsRaw, `Pitfalls（${ws.title} 踩坑记录）`, dateStr, safePitfalls);
      if (nextPitfalls) {
        upserts['pitfalls.md'] = nextPitfalls;
        targetRelFiles.push('.memory/pitfalls.md');
      }
    }

    const safeDecisions = allowDecisionsAppend ? parsed.decisionAppends.filter(isSafeText) : [];
    if (safeDecisions.length > 0 && !protectedSet.has('.memory/decisions.md')) {
      const nextDecisions = appendDedupBullets(decisionsRaw, `Decisions（${ws.title} 核心决策）`, dateStr, safeDecisions, { tag: '[夜间整理]' });
      if (nextDecisions) {
        upserts['decisions.md'] = nextDecisions;
        targetRelFiles.push('.memory/decisions.md');
      }
    }

    let episodeSpec = null;
    if (allowEpisodes && qualifyingSessions.length > 0 && parsed.episode) {
      const epMd = buildAutoEpisodeMarkdown(parsed.episode, {
        dateStr,
        sessionTitle: qualifyingSessions[0]?.title || null,
      });
      if (isSafeText(epMd)) {
        episodeSpec = {
          slug: parsed.episode.slug,
          title: parsed.episode.title,
          content: epMd,
        };
      }
    }

    const safeTimelineNotes = parsed.timelineNotes.filter(isSafeText);
    const timelineNote = safeTimelineNotes.length > 0 ? safeTimelineNotes.join('；') : null;
    if ((timelineNote || episodeSpec) && !protectedSet.has('.memory/timeline.md')) {
      targetRelFiles.push('.memory/timeline.md');
    }

    const hasAnyWrite = Object.keys(upserts).length > 0 || Boolean(timelineNote) || Boolean(episodeSpec);
    if (!hasAnyWrite) {
      await svc.home.writeWorkspaceConsolidationState(ws.id, {
        lastCommitSha: gitDelta.headSha ?? wsState.lastCommitSha,
        lastSessionUpdatedAt: Math.max(wsState.lastSessionUpdatedAt || 0, sessDelta.maxUpdatedAtMs || 0),
        lastMemoryMtimeMs: latestMemMtime,
        lastConsolidatedAt: nowDate.toISOString(),
        lastGitSyncStatus: prep.pulled ? 'pulled_no_changes' : 'no_changes',
        lastError: null,
      }).catch(() => {});
      return {
        workspaceId: ws.id,
        workspaceName: ws.title,
        status: 'no_changes',
        gitStatus: prep.pulled ? 'pulled_no_changes' : 'no_changes',
        pulled: Boolean(prep.pulled),
        pushed: false,
        written: [],
      };
    }

    // 写入前预估快照（即使非 Git 仓也支持一键回滚）
    let backupId = null;
    try {
      const bk = await backupWorkspaceMemorySnapshot(
        svc.home.root,
        ws.id,
        ws.path,
        targetRelFiles,
        nowDate.getTime(),
      );
      backupId = bk.backupId;
    } catch { /* 快照失败不阻断写入 */ }

    const dreamRes = await dreamWorkspaceMemory(ws.path, {
      summary: parsed.summary,
      template: 'project',
      upserts,
      timelineNote: protectedSet.has('.memory/timeline.md') ? null : timelineNote,
      episode: episodeSpec,
      allowSecrets: false,
      commitMemory: false,
      now: nowDate,
      gitRunner,
    });

    const written = Array.isArray(dreamRes?.written) ? dreamRes.written : [];
    const episodeFile = dreamRes?.episodeFile ?? null;
    // 若新写了 episode，在快照 manifest 中登记为原先不存在以便回滚时一并清理
    if (backupId && episodeFile) {
      try {
        const snapManifestPath = path.join(
          svc.home.root,
          '.fleet',
          'backups',
          'memory',
          sanitizeSlug(ws.id, 'ws'),
          backupId,
          'manifest.json',
        );
        const m = JSON.parse(await readFile(snapManifestPath, 'utf8'));
        if (!m.files.some((f) => f.rel === episodeFile)) {
          m.files.push({ rel: episodeFile, existed: false });
          await writeFile(snapManifestPath, JSON.stringify(m, null, 2) + '\n', 'utf8');
        }
      } catch { /* ignore */ }
    }

    const gitSyncRes = await finalizeGitSyncAfterWrite(ws.path, {
      prep,
      pathsToStage: written,
      excludeEpisodesOnPush: policy.excludeEpisodesOnPush,
      commitMessagePrefix: policy.commitMessagePrefix,
      summary: `${parsed.summary} (${dateStr})`,
      gitRunner,
    });

    const postHeadRes = prep.isGitRepo
      ? await gitRunner(path.resolve(ws.path), ['rev-parse', 'HEAD'])
      : { code: 1, stdout: '' };
    const finalHeadSha = postHeadRes.code === 0 && postHeadRes.stdout.trim()
      ? postHeadRes.stdout.trim()
      : (gitDelta.headSha ?? wsState.lastCommitSha);
    const finalMemMtime = await readLatestMemoryMtimeMs(ws.path);

    await svc.home.writeWorkspaceConsolidationState(ws.id, {
      lastCommitSha: finalHeadSha,
      lastSessionUpdatedAt: Math.max(wsState.lastSessionUpdatedAt || 0, sessDelta.maxUpdatedAtMs || 0),
      lastMemoryMtimeMs: finalMemMtime,
      lastConsolidatedAt: nowDate.toISOString(),
      lastGitSyncStatus: gitSyncRes.status,
      lastCommitHash: gitSyncRes.commitHash ?? null,
      lastBackupId: backupId,
      lastError: gitSyncRes.pushError || gitSyncRes.error || null,
    }).catch(() => {});

    return {
      workspaceId: ws.id,
      workspaceName: ws.title,
      status: 'updated',
      summary: parsed.summary,
      written,
      episodeFile,
      gitStatus: gitSyncRes.status,
      commitHash: gitSyncRes.commitHash ?? null,
      pulled: Boolean(gitSyncRes.pulled),
      pushed: Boolean(gitSyncRes.pushed),
      backupId,
      reason: gitSyncRes.pushError || gitSyncRes.error || gitSyncRes.reason || null,
    };
  }

  async consolidateEligibleWorkspaces({
    workspaces = [],
    memoryAutomation,
    slot,
    llm,
    nowDate = new Date(),
    ignoreDelta = false,
    gitRunner = defaultGitSyncRunner,
  }) {
    const maxWs = Math.min(20, Math.max(1, Number(memoryAutomation?.budget?.maxWorkspacesPerRun) || 5));
    const candidates = workspaces
      .filter((w) => w && w.adopted && w.path)
      .filter((w) => resolveEffectiveWorkspacePolicy(w.id, memoryAutomation).automationEnabled)
      .sort((a, b) => {
        const ta = Date.parse(a?.pulse?.lastCommitAt || 0) || 0;
        const tb = Date.parse(b?.pulse?.lastCommitAt || 0) || 0;
        return tb - ta;
      })
      .slice(0, maxWs);

    const results = [];
    for (const ws of candidates) {
      try {
        const res = await this.consolidateOneWorkspace({
          workspace: ws,
          memoryAutomation,
          slot,
          llm,
          nowDate,
          ignoreDelta,
          gitRunner,
        });
        results.push(res);
      } catch (err) {
        results.push({
          workspaceId: ws.id,
          workspaceName: ws.title,
          status: 'error',
          reason: String(err?.message ?? err).slice(0, 200),
          written: [],
        });
      }
    }
    return results;
  }

  async rollbackWorkspaceConsolidation({
    workspaceId,
    workspacePath,
    commitHash = null,
    backupId = null,
    commitMessagePrefix = 'chore(memory):',
    gitRunner = defaultGitSyncRunner,
  }) {
    if (commitHash) {
      const gitRes = await rollbackGitMemoryCommit(workspacePath, {
        commitHash,
        allowedPrefix: commitMessagePrefix,
        gitRunner,
      });
      if (gitRes.ok) {
        return { ok: true, method: 'git_revert', ...gitRes };
      }
      if (!backupId) return gitRes;
    }
    if (backupId) {
      const snapRes = await restoreWorkspaceMemorySnapshot(
        this.#service.home.root,
        workspaceId,
        workspacePath,
        backupId,
      );
      return { ...snapRes, method: 'snapshot_restore' };
    }
    return { ok: false, code: 'NO_ROLLBACK_TARGET', message: 'Either commitHash or backupId is required' };
  }
}
