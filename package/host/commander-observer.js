// 主理人活画像（ME.md, v0.7.0）与品味自学习观察器（commander-observer.js）：
// - 白盒文件 global-memory/ME.md（硬约束 <=60 行，8 类密钥硬拒，改前自动备份）
// - 从 route-log.jsonl 纠偏记录、近 14 天跨仓 episodes/ 原话、以及跨仓重复 pitfalls.md 踩坑中提炼品味提案或 @Bot 升维提案
// - 全程走呈批制（MeProposalStore），批准后才写入 ME.md 或生成专家 Bot

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { detectSecret, PROPOSAL_TTL_MS } from './home.js';
import { callSimpleLlm } from './llm-router.js';
import { atomicWriteAbs, FleetServiceError } from './service-shared.js';

export const ME_MAX_LINES = 60;
export const ME_EPISODE_WINDOW_DAYS = 14;
export const ME_EPISODE_HEAD_LINES = 40;
export const ME_MAX_PROPOSALS = 40;

export const DEFAULT_ME_TEMPLATE = [
  '# ME（主理人活画像｜<=60行白盒工作偏好）',
  '',
  '## 1. 工程与产品品味',
  '<!-- 经你批准的跨项目硬偏好会沉淀在这里 -->',
  '',
  '## 2. 沟通与交互习惯',
  '<!-- 例如：先给结论与差异、默认只读探路后呈批、少废话等 -->',
  '',
  '## 3. 路由与协作分工',
  '<!-- 例如：某类话题优先路由到哪、何时召唤专家 @Bot -->',
  '',
].join('\n');

function countLines(text) {
  if (!text) return 0;
  return String(text).trimEnd().split(/\r?\n/).length;
}

export function stripMeCommentsAndBlank(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .filter((line) => {
      const t = line.trim();
      if (!t) return false;
      if (t.startsWith('<!--') && t.endsWith('-->')) return false;
      if (t.startsWith('#')) return false;
      return true;
    });
}

export function renderMePromptSection(meContent) {
  const substantive = stripMeCommentsAndBlank(meContent);
  if (substantive.length === 0) return '';
  const trimmed = String(meContent ?? '').trim().split(/\r?\n/).slice(0, ME_MAX_LINES).join('\n');
  return [
    '[主理人活画像（global-memory/ME.md，跨项目一致遵守）]',
    trimmed,
  ].join('\n');
}

export function getMeFilePath(globalMemoryRoot) {
  return path.join(globalMemoryRoot, 'ME.md');
}

export async function readMeProfile({ globalMemoryRoot } = {}) {
  const filePath = getMeFilePath(globalMemoryRoot);
  if (!existsSync(filePath)) {
    return {
      exists: false,
      path: filePath,
      content: DEFAULT_ME_TEMPLATE,
      lineCount: countLines(DEFAULT_ME_TEMPLATE),
      hasSubstantiveContent: false,
    };
  }
  const content = await readFile(filePath, 'utf8');
  return {
    exists: true,
    path: filePath,
    content,
    lineCount: countLines(content),
    hasSubstantiveContent: stripMeCommentsAndBlank(content).length > 0,
  };
}

export async function writeMeProfile({ controlRoot, globalMemoryRoot, content, now = () => new Date() } = {}) {
  if (typeof content !== 'string') {
    throw new FleetServiceError('INVALID_INPUT', 'ME.md content must be a string');
  }
  const normalized = `${content.replace(/\r\n/g, '\n').trimEnd()}\n`;
  const lines = countLines(normalized);
  if (lines > ME_MAX_LINES) {
    throw new FleetServiceError('ME_LINE_LIMIT_EXCEEDED', `ME.md must not exceed ${ME_MAX_LINES} lines (got ${lines})`);
  }
  const secretHit = detectSecret(normalized);
  if (secretHit) {
    throw new FleetServiceError('SECRET_DETECTED', `Refusing to save ME.md containing secret (${secretHit})`);
  }

  const filePath = getMeFilePath(globalMemoryRoot);
  await mkdir(path.dirname(filePath), { recursive: true });
  let backupPath = null;
  if (existsSync(filePath)) {
    const oldText = await readFile(filePath, 'utf8');
    const backupDir = path.join(controlRoot, 'backups', 'me');
    await mkdir(backupDir, { recursive: true });
    backupPath = path.join(backupDir, `ME-${now().getTime()}.md`);
    await atomicWriteAbs(backupPath, oldText);
  }
  await atomicWriteAbs(filePath, normalized);
  return {
    ok: true,
    path: filePath,
    content: normalized,
    lineCount: lines,
    hasSubstantiveContent: stripMeCommentsAndBlank(normalized).length > 0,
    backupPath,
  };
}

export function appendBulletToMeContent(existingContent, { section = '## 1. 工程与产品品味', bullet }) {
  const cleanBullet = String(bullet ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (!cleanBullet) return existingContent;
  const lineText = cleanBullet.startsWith('- ') ? cleanBullet : `- ${cleanBullet}`;
  const base = existingContent && existingContent.trim() ? existingContent : DEFAULT_ME_TEMPLATE;
  const lines = base.replace(/\r\n/g, '\n').trimEnd().split('\n');
  if (lines.some((l) => l.trim() === lineText)) {
    return `${lines.join('\n')}\n`;
  }
  const idx = lines.findIndex((l) => l.trim() === section);
  if (idx >= 0) {
    let insertAt = idx + 1;
    while (insertAt < lines.length && lines[insertAt].trim().startsWith('<!--')) insertAt += 1;
    lines.splice(insertAt, 0, lineText);
  } else {
    lines.push(lineText);
  }
  if (lines.length > ME_MAX_LINES) {
    throw new FleetServiceError('ME_LINE_LIMIT_EXCEEDED', `Appending rule would exceed ${ME_MAX_LINES} lines; please trim ME.md first`);
  }
  return `${lines.join('\n')}\n`;
}

export class MeProposalStore {
  #filePath;
  #now;
  #loadPromise = null;
  #proposals = [];

  constructor({ controlRoot, now = () => new Date() } = {}) {
    this.#filePath = path.join(controlRoot, '.fleet', 'me-proposals.json');
    this.#now = now;
  }

  async ensureLoaded() {
    if (!this.#loadPromise) {
      this.#loadPromise = (async () => {
        try {
          const raw = await readFile(this.#filePath, 'utf8');
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed?.proposals)) {
            this.#proposals = parsed.proposals.map((p) => ({ ...p }));
          }
        } catch {
          // 文件不存在从空开始
        }
      })();
    }
    return this.#loadPromise;
  }

  async #persist() {
    if (this.#proposals.length > ME_MAX_PROPOSALS) {
      this.#proposals = this.#proposals.slice(0, ME_MAX_PROPOSALS);
    }
    await atomicWriteAbs(
      this.#filePath,
      JSON.stringify({ version: 1, updatedAt: this.#now().toISOString(), proposals: this.#proposals }, null, 2) + '\n',
    );
  }

  #withExpiredFlag(item) {
    const nowMs = this.#now().getTime();
    const createdMs = Date.parse(item.createdAt);
    const expired = item.status === 'pending' && Number.isFinite(createdMs) && (nowMs - createdMs > PROPOSAL_TTL_MS);
    return { ...structuredClone(item), expired };
  }

  async list({ status = 'pending' } = {}) {
    await this.ensureLoaded();
    const filtered = status === 'all'
      ? this.#proposals
      : this.#proposals.filter((p) => p.status === status);
    return filtered.map((p) => this.#withExpiredFlag(p));
  }

  async addMany(candidates = []) {
    await this.ensureLoaded();
    const added = [];
    const nowIso = this.#now().toISOString();
    for (const c of candidates) {
      if (!c || !c.dedupKey || !c.title) continue;
      if (detectSecret(`${c.title}\n${c.proposedRule ?? ''}\n${c.evidence ?? ''}`)) continue;
      const dup = this.#proposals.find((p) => p.dedupKey === c.dedupKey && (p.status === 'pending' || p.status === 'applied'));
      if (dup) continue;
      const item = {
        id: `mep_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
        kind: c.kind === 'bot_upgrade' ? 'bot_upgrade' : 'me_patch',
        dedupKey: String(c.dedupKey),
        title: String(c.title).slice(0, 160),
        evidence: String(c.evidence ?? '').slice(0, 500),
        section: c.section || '## 1. 工程与产品品味',
        proposedRule: c.proposedRule ? String(c.proposedRule).slice(0, 260) : null,
        botDraft: c.botDraft ? structuredClone(c.botDraft) : null,
        status: 'pending',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.#proposals.unshift(item);
      added.push(this.#withExpiredFlag(item));
    }
    if (added.length > 0) await this.#persist();
    return added;
  }

  async markStatus(proposalId, status) {
    await this.ensureLoaded();
    const found = this.#proposals.find((p) => p.id === proposalId);
    if (!found) {
      throw new FleetServiceError('PROPOSAL_NOT_FOUND', `ME proposal not found: ${proposalId}`);
    }
    found.status = status;
    found.updatedAt = this.#now().toISOString();
    await this.#persist();
    return this.#withExpiredFlag(found);
  }
}

async function readHead(filePath, maxLines) {
  try {
    const raw = await readFile(filePath, 'utf8');
    return raw.split(/\r?\n/).slice(0, maxLines).join('\n');
  } catch {
    return '';
  }
}

function extractPitfallTokens(text) {
  const stop = new Set(['pitfalls', 'update', 'notes', 'error', 'check', '测试', '记录', '问题', '注意', '不要']);
  const out = new Set();
  for (const m of String(text ?? '').match(/[A-Za-z][A-Za-z0-9_-]{3,28}|[\u4e00-\u9fa5]{2,8}/g) ?? []) {
    const low = m.toLowerCase();
    if (!stop.has(low)) out.add(low);
  }
  return out;
}

export async function observeCommanderSignals({
  controlRoot,
  workspaces = [],
  scoutRuns = [],
  now = () => new Date(),
  redactText = async (x) => x,
  llm = null,
  modelSelection = null,
} = {}) {
  const candidates = [];
  const nowMs = now().getTime();
  const windowMs = ME_EPISODE_WINDOW_DAYS * 86_400_000;

  // 1. 解析 route-log.jsonl 路由改选模式（>=2 次纠正指向同一工作区）
  const routeLogPath = path.join(controlRoot, 'routing', 'route-log.jsonl');
  try {
    const raw = await readFile(routeLogPath, 'utf8');
    const counts = new Map();
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);
        if (entry?.corrected === true && entry?.final?.workspaceId) {
          const wsId = entry.final.workspaceId;
          if (!counts.has(wsId)) counts.set(wsId, []);
          counts.get(wsId).push(entry.text || '');
        }
      } catch { /* 跳过坏行 */ }
    }
    const wsById = new Map(workspaces.map((w) => [w.id, w]));
    for (const [wsId, samples] of counts.entries()) {
      if (samples.length < 2) continue;
      const wsName = wsId === 'sandbox' ? 'fleet-sandbox' : (wsById.get(wsId)?.title || wsId);
      const sampleText = await redactText(samples.slice(-2).map((s) => `「${s.slice(0, 40)}」`).join('、'));
      candidates.push({
        kind: 'me_patch',
        dedupKey: `route-corr:${wsId}:${samples.length >= 2 ? 'v1' : ''}`,
        section: '## 3. 路由与协作分工',
        title: `路由品味：同类诉求优先归入「${wsName}」`,
        evidence: `在路由日志中累计 ${samples.length} 次手动改选指向 ${wsName}（示例：${sampleText}）。`,
        proposedRule: `涉及 ${sampleText} 等表达时优先路由到 ${wsName}（并考虑补充工作区别名/话题）。`,
      });
    }
  } catch { /* 无 route-log */ }

  // 2. 扫描近 14 天跨项目 episodes/ 原话（只读前 40 行 + 过 redactText + 密钥过滤）
  const recentDirectives = [];
  const adopted = workspaces.filter((w) => w.adopted && w.path);
  for (const ws of adopted) {
    const epDir = path.join(ws.path, '.memory', 'episodes');
    let files = [];
    try {
      files = (await readdir(epDir)).filter((f) => f.endsWith('.md')).sort().reverse().slice(0, 5);
    } catch { continue; }
    for (const f of files) {
      const full = path.join(epDir, f);
      const st = await stat(full).catch(() => null);
      if (!st || (nowMs - st.mtimeMs) > windowMs) continue;
      const head = await readHead(full, ME_EPISODE_HEAD_LINES);
      if (detectSecret(head)) continue;
      const cleanHead = await redactText(head);
      if (detectSecret(cleanHead)) continue;
      // 抽取「原则 / 禁止 / 必须 / 不要 / 一律」类强指令句
      for (const line of cleanHead.split(/\r?\n/)) {
        const t = line.replace(/^[-*>\s]+/, '').trim();
        if (t.length >= 12 && t.length <= 120 && /(原则|铁律|必须|一律|绝不|禁止|优先|不要|不要问|直接)/.test(t)) {
          recentDirectives.push({ wsTitle: ws.title || path.basename(ws.path), text: t });
          if (recentDirectives.length >= 4) break;
        }
      }
      if (recentDirectives.length >= 4) break;
    }
  }

  if (recentDirectives.length >= 1) {
    let ruleLine = recentDirectives[0].text;
    if (llm && modelSelection?.provider && modelSelection?.model) {
      try {
        const res = await callSimpleLlm({
          llm,
          selection: modelSelection,
          timeoutMs: 10000,
          maxTokens: 200,
          systemPrompt: '将主理人在讨论原片中的指令片段提炼为 1 条通用跨项目工作原则（<=50字，不带项目名，不输出引号）。',
          userPrompt: recentDirectives.map((d) => `[${d.wsTitle}] ${d.text}`).join('\n'),
        });
        const refined = String(res?.text ?? '').replace(/[\r\n]+/g, ' ').trim();
        if (refined && refined.length >= 8 && !detectSecret(refined)) {
          ruleLine = refined.slice(0, 120);
        }
      } catch { /* 回退确定性提炼 */ }
    }
    candidates.push({
      kind: 'me_patch',
      dedupKey: `episode-taste:${ruleLine.slice(0, 32)}`,
      section: '## 1. 工程与产品品味',
      title: '从近期原片提炼主理人工作原则',
      evidence: `近期跨仓原片（${recentDirectives[0].wsTitle} 等）出现高频原话：${recentDirectives[0].text}`,
      proposedRule: ruleLine,
    });
  }

  // 3. 跨 >=2 个项目 pitfalls.md 重复踩坑主题 -> 提出 @Bot 升维提案
  const tokenToProjects = new Map();
  for (const ws of adopted) {
    const pitFile = path.join(ws.path, '.memory', 'pitfalls.md');
    if (!existsSync(pitFile)) continue;
    const raw = await readHead(pitFile, 60);
    if (detectSecret(raw)) continue;
    const clean = await redactText(raw);
    if (detectSecret(clean)) continue;
    for (const tok of extractPitfallTokens(clean)) {
      if (!tokenToProjects.has(tok)) tokenToProjects.set(tok, new Set());
      tokenToProjects.get(tok).add(ws.title || ws.id);
    }
  }
  for (const [tok, wsSet] of tokenToProjects.entries()) {
    if (wsSet.size >= 2) {
      const wsListText = Array.from(wsSet).slice(0, 3).join('、');
      candidates.push({
        kind: 'bot_upgrade',
        dedupKey: `bot-upgrade:${tok}`,
        section: '## 3. 路由与协作分工',
        title: `升维专家 @Bot：沉淀跨仓高频踩坑「${tok}」`,
        evidence: `在 ${wsListText} 等 ${wsSet.size} 个仓库的 pitfalls.md 中均出现了围绕「${tok}」的踩坑记录。`,
        proposedRule: null,
        botDraft: {
          name: `${tok} 顾问`,
          description: `跨项目沉淀 ${tok} 相关踩坑与验证清单的专家 Bot`,
          instructions: `专注排查跨项目 ${tok} 常见陷阱（来自 ${wsListText} 的历史教训），每次变更前先核对边界与验证命令。`,
        },
      });
      break;
    }
  }

  // 4. Scout 被拒反馈提炼
  const dismissedScouts = (scoutRuns ?? []).filter((r) => r.status === 'dismissed');
  if (dismissedScouts.length >= 2) {
    candidates.push({
      kind: 'me_patch',
      dedupKey: `scout-dismiss:${dismissedScouts.length}`,
      section: '## 2. 沟通与交互习惯',
      title: '探路呈批粒度的偏好校准',
      evidence: `近期有 ${dismissedScouts.length} 次 Scout 探路呈批卡被直接驳回，建议进一步聚焦探路目标与输出选项。`,
      proposedRule: '呈批输出优先精简到 3 条以内关键事实与 2 个可立即执行选项，避免泛泛背景介绍。',
    });
  }

  return candidates;
}
