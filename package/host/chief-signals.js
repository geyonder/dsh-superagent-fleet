// 高增量参谋信号探测器（v0.6.0）：
// - 4 类零 Token 信号：stale_dirty（>24h 静置脏现场）、stalled_todo（>5d 拖延待办）、
//   cross_repo_link（跨仓线索联动，只读 episodes 文件名与前 40 行）、multi_front_entropy（多战线熵增收口）
// - SHA-256 指纹缓存（无新增量 0 Token 不开口）+ 忽略状态持久化（7 天 TTL）

import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { atomicWriteAbs } from './service-shared.js';

export const STALE_DIRTY_HOURS = 24;
export const STALLED_TODO_DAYS = 5;
export const MULTI_FRONT_THRESHOLD = 3;
export const DISMISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const EPISODE_PREVIEW_LINES = 40;

const TOPIC_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'when', 'then',
  'todo', 'now', 'done', 'plan', 'file', 'code', 'test', 'docs', 'feat', 'fix',
  '项目', '工作区', '记忆', '当前', '更新', '日期', '完成', '进行', '待办', '建议', '方案', '系统', '问题', '代码', '测试', '推进',
]);

function extractTopicTokens(text) {
  const tokens = new Set();
  const raw = String(text ?? '');
  // 英文/数字标识符（长度 >= 3）与中文双字以上连续词组片段
  const asciiMatches = raw.match(/[A-Za-z][A-Za-z0-9_-]{2,28}/g) ?? [];
  for (const m of asciiMatches) {
    const low = m.toLowerCase();
    if (!TOPIC_STOPWORDS.has(low) && !/^\d+$/.test(low)) {
      tokens.add(low);
    }
  }
  const zhMatches = raw.match(/[\u4e00-\u9fa5]{2,8}/g) ?? [];
  for (const m of zhMatches) {
    if (!TOPIC_STOPWORDS.has(m)) {
      tokens.add(m);
    }
  }
  return tokens;
}

async function readHeadLines(filePath, maxLines = EPISODE_PREVIEW_LINES) {
  try {
    const raw = await readFile(filePath, 'utf8');
    return raw.split(/\r?\n/).slice(0, maxLines).join('\n');
  } catch {
    return '';
  }
}

async function collectWorkspaceKeywords(wsPath, nowDigest) {
  const tokens = new Set();
  const sources = [];
  for (const s of nowDigest?.summaryItems ?? []) {
    for (const t of extractTopicTokens(s)) tokens.add(t);
  }
  for (const s of nowDigest?.todoItems ?? []) {
    for (const t of extractTopicTokens(s)) tokens.add(t);
  }

  const episodesDir = path.join(wsPath, '.memory', 'episodes');
  try {
    const files = (await readdir(episodesDir))
      .filter((f) => f.endsWith('.md'))
      .sort()
      .reverse()
      .slice(0, 6);
    for (const f of files) {
      sources.push(f);
      for (const t of extractTopicTokens(f)) tokens.add(t);
      const head = await readHeadLines(path.join(episodesDir, f), EPISODE_PREVIEW_LINES);
      for (const t of extractTopicTokens(head)) tokens.add(t);
    }
  } catch {
    // 无 episodes 目录时静默忽略
  }
  return { tokens, episodes: sources };
}

async function getNowUpdatedTimeMs(wsPath, nowDigest) {
  const dateField = nowDigest?.updatedDate ?? nowDigest?.updatedAt;
  if (typeof dateField === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dateField)) {
    const parsed = Date.parse(dateField);
    if (Number.isFinite(parsed)) return parsed;
  }
  try {
    const st = await stat(path.join(wsPath, '.memory', 'NOW.md'));
    return st.mtimeMs;
  } catch {
    return null;
  }
}

export function computeChiefFingerprint(signals = []) {
  const canonical = signals.map((s) => ({
    kind: s.kind,
    workspaceId: s.workspaceId,
    relatedWorkspaceIds: s.relatedWorkspaceIds ?? [],
    key: s.signalKey ?? s.id,
  }));
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex').slice(0, 20);
}

export async function detectChiefSignals({
  projects = [],
  activeSessions = [],
  dismissedIds = new Set(),
  now = () => new Date(),
} = {}) {
  const nowMs = now().getTime();
  const adopted = projects.filter((p) => p.adopted && p.path);
  const runningByWs = new Set(
    (activeSessions ?? [])
      .filter((s) => s.runtime === 'running' && s.workspaceId)
      .map((s) => s.workspaceId),
  );

  const signals = [];
  const dirtyProjects = [];
  const keywordIndex = [];

  for (const proj of adopted) {
    const dirtyCount = proj.pulse?.dirtyCount ?? 0;
    const isRunning = runningByWs.has(proj.id) || (proj.runningCount ?? 0) > 0;

    if (dirtyCount > 0) {
      dirtyProjects.push(proj);
      if (!isRunning) {
        const lastCommitMs = proj.pulse?.lastCommitAt ? Date.parse(proj.pulse.lastCommitAt) : NaN;
        const lastActMs = Number.isFinite(proj.lastActivityMs) && proj.lastActivityMs > 0
          ? proj.lastActivityMs
          : (proj.pulse?.lastSessionActivityAt ? Date.parse(proj.pulse.lastSessionActivityAt) : NaN);
        const latestTouchMs = [lastCommitMs, lastActMs].filter(Number.isFinite).sort((a, b) => b - a)[0];
        const staleHours = Number.isFinite(latestTouchMs) ? (nowMs - latestTouchMs) / 3_600_000 : STALE_DIRTY_HOURS + 1;
        if (staleHours >= STALE_DIRTY_HOURS) {
          const roundedHours = Math.max(STALE_DIRTY_HOURS, Math.floor(staleHours));
          signals.push({
            id: `stale_dirty:${proj.id}`,
            signalKey: `stale_dirty:${proj.id}:${dirtyCount}`,
            kind: 'stale_dirty',
            priority: 'high',
            workspaceId: proj.id,
            workspaceName: proj.title,
            actionType: 'scout',
            title: `${proj.title} 静置超 ${roundedHours}h 仍有 ${dirtyCount} 处未提交改动`,
            reason: '工作区长时间静置且无活跃会话，建议派 Scout 只读还原改到一半的现场再决定收尾。',
            prompt: `我之前在这个仓库改到一半放下了（当前有 ${dirtyCount} 处未提交改动）。请先只读检查 git status/diff 与 .memory/NOW.md，帮我还原当时做到哪一步、还差什么收尾，拆出选项供我拍板。`,
          });
        }
      }
    }

    const todos = proj.nowDigest?.todoItems ?? [];
    if (todos.length > 0 && proj.memoryEnabled) {
      const updatedMs = await getNowUpdatedTimeMs(proj.path, proj.nowDigest);
      const ageDays = Number.isFinite(updatedMs) ? (nowMs - updatedMs) / 86_400_000 : 0;
      if (ageDays >= STALLED_TODO_DAYS) {
        const firstTodo = todos[0];
        signals.push({
          id: `stalled_todo:${proj.id}`,
          signalKey: `stalled_todo:${proj.id}:${firstTodo.slice(0, 40)}`,
          kind: 'stalled_todo',
          priority: 'medium',
          workspaceId: proj.id,
          workspaceName: proj.title,
          actionType: 'scout',
          title: `${proj.title} 有一项待办已挂起 ${Math.floor(ageDays)} 天`,
          reason: `待办「${firstTodo.slice(0, 50)}」长期未推进，可派 Scout 先行只读调研摸清破冰方案。`,
          prompt: `针对 .memory/NOW.md 中挂起多日的待办「${firstTodo}」，请只读调查当前代码上下文与阻塞点，整理出可直接落地的 2 个推进方案。`,
        });
      }
    }

    const kw = await collectWorkspaceKeywords(proj.path, proj.nowDigest);
    if (kw.tokens.size > 0) {
      keywordIndex.push({ proj, tokens: kw.tokens, episodes: kw.episodes });
    }
  }

  // 3. 跨仓线索联动（>=2 个工作区共享强关键词）
  if (keywordIndex.length >= 2) {
    const tokenToProjs = new Map();
    for (const item of keywordIndex) {
      for (const tok of item.tokens) {
        if (tok.length < 3) continue;
        if (!tokenToProjs.has(tok)) tokenToProjs.set(tok, []);
        tokenToProjs.get(tok).push(item.proj);
      }
    }
    const pairMap = new Map();
    for (const [tok, list] of tokenToProjs.entries()) {
      if (list.length < 2) continue;
      for (let i = 0; i < list.length; i += 1) {
        for (let j = i + 1; j < list.length; j += 1) {
          const a = list[i];
          const b = list[j];
          const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
          if (!pairMap.has(key)) pairMap.set(key, { a, b, tokens: [] });
          const entry = pairMap.get(key);
          if (entry.tokens.length < 5 && !entry.tokens.includes(tok)) {
            entry.tokens.push(tok);
          }
        }
      }
    }
    for (const pair of pairMap.values()) {
      if (pair.tokens.length >= 2) {
        const kwText = pair.tokens.slice(0, 3).join(' / ');
        signals.push({
          id: `cross_repo_link:${pair.a.id}:${pair.b.id}`,
          signalKey: `cross_repo_link:${pair.a.id}:${pair.b.id}:${kwText}`,
          kind: 'cross_repo_link',
          priority: 'medium',
          workspaceId: pair.a.id,
          workspaceName: pair.a.title,
          relatedWorkspaceIds: [pair.a.id, pair.b.id],
          actionType: 'draft',
          title: `跨仓线索：${pair.a.title} ↔ ${pair.b.title} 共享主题「${kwText}」`,
          reason: `两个仓库近期的记忆或原片同时围绕「${kwText}」演进，可能存在协议/素材联动或可复用沉淀。`,
          prompt: `请结合工作区「${pair.a.title}」与关联项目「${pair.b.title}」在「${kwText}」上的近期进展，梳理是否存在需要同步的契约、文档或复用点。`,
        });
        break;
      }
    }
  }

  // 4. 多战线熵增收口预警（>=3 个工作区同时有脏改动）
  if (dirtyProjects.length >= MULTI_FRONT_THRESHOLD) {
    const names = dirtyProjects.slice(0, 4).map((p) => p.title).join('、');
    const lead = dirtyProjects[0];
    signals.push({
      id: 'multi_front_entropy',
      signalKey: `multi_front_entropy:${dirtyProjects.map((p) => p.id).sort().join(',')}`,
      kind: 'multi_front_entropy',
      priority: 'high',
      workspaceId: lead.id,
      workspaceName: lead.title,
      relatedWorkspaceIds: dirtyProjects.map((p) => p.id),
      actionType: 'draft',
      title: `多战线熵增预警：${dirtyProjects.length} 个项目同时处于未提交状态`,
      reason: `当前 ${names} 均有未提交改动，上下文切换成本升高，建议先选一个优先收口提交。`,
      prompt: `当前有 ${dirtyProjects.length} 个项目存在未提交改动（${names}）。请先帮我盘点本仓库未提交改动并收口验证提交，减少并行战线。`,
    });
  }

  const visible = signals.filter((s) => !dismissedIds.has(s.id));
  const order = { high: 0, medium: 1, normal: 2 };
  visible.sort((a, b) => (order[a.priority] ?? 9) - (order[b.priority] ?? 9));

  return {
    signals: visible.slice(0, 8),
    fingerprint: computeChiefFingerprint(visible),
  };
}

export class ChiefSignalDismissStore {
  #filePath;
  #now;
  #loadPromise = null;
  #items = new Map();

  constructor({ controlRoot, now = () => new Date() } = {}) {
    this.#filePath = path.join(controlRoot, '.fleet', 'chief-dismissed.json');
    this.#now = now;
  }

  async ensureLoaded() {
    if (!this.#loadPromise) {
      this.#loadPromise = (async () => {
        try {
          const raw = await readFile(this.#filePath, 'utf8');
          const parsed = JSON.parse(raw);
          const entries = parsed?.dismissed && typeof parsed.dismissed === 'object' ? parsed.dismissed : {};
          const nowMs = this.#now().getTime();
          for (const [id, atIso] of Object.entries(entries)) {
            const ts = Date.parse(atIso);
            if (Number.isFinite(ts) && nowMs - ts <= DISMISS_TTL_MS) {
              this.#items.set(id, atIso);
            }
          }
        } catch {
          // 无文件从空开始
        }
      })();
    }
    return this.#loadPromise;
  }

  async activeSet() {
    await this.ensureLoaded();
    const nowMs = this.#now().getTime();
    const set = new Set();
    let pruned = false;
    for (const [id, atIso] of this.#items.entries()) {
      const ts = Date.parse(atIso);
      if (!Number.isFinite(ts) || nowMs - ts > DISMISS_TTL_MS) {
        this.#items.delete(id);
        pruned = true;
      } else {
        set.add(id);
      }
    }
    if (pruned) await this.#persist();
    return set;
  }

  async dismiss(signalId) {
    await this.ensureLoaded();
    const atIso = this.#now().toISOString();
    this.#items.set(signalId, atIso);
    await this.#persist();
    return { ok: true, signalId, dismissedAt: atIso };
  }

  async #persist() {
    const obj = Object.fromEntries(this.#items.entries());
    await atomicWriteAbs(
      this.#filePath,
      JSON.stringify({ version: 1, updatedAt: this.#now().toISOString(), dismissed: obj }, null, 2) + '\n',
    );
  }
}
