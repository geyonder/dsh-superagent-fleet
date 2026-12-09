// Fleet Brain 派生全文索引与可选 qmd 只读适配器（v0.8.0）：
// - 基于 Node 24 内置 node:sqlite FTS5 (unicode61)，零运行时依赖、纯派生可随时删库重建
// - 索引范围：global-memory/ME.md、已接管工作区 .memory/{NOW,architecture,decisions,pitfalls,timeline}.md、目录型 @Bot AGENTS.md 与专题文档
// - 安全护栏：自动跳过敏感文件名与 .memory/episodes/ 默认正文、全量经过 redactText 脱敏
// - 可选 qmd 插槽：仅当 brainSearchBackend === 'qmd' 且本机探测到 qmd 时尝试只读检索，失败/超时自动无损回退 FTS5

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

import { FleetServiceError } from './service-shared.js';

const execFileAsync = promisify(execFile);

const SENSITIVE_NAME_RE = /\.(env|pem|key|p12|pfx|crt|cer|credentials)$/i;
const WORKSPACE_CORE_DOCS = ['NOW.md', 'architecture.md', 'decisions.md', 'pitfalls.md', 'timeline.md'];

function isSensitiveFilename(name) {
  const base = path.basename(String(name ?? '')).toLowerCase();
  if (!base) return true;
  if (base.startsWith('.env') || base.includes('secret') || base.includes('credential') || base.includes('token') || base.includes('id_rsa')) {
    return true;
  }
  return SENSITIVE_NAME_RE.test(base);
}

function buildFtsQuery(rawQuery) {
  const cleaned = String(rawQuery ?? '')
    .replace(/["'`(){}[\]^~*:<>\\/|!?.,，。；：、]+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const terms = cleaned
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .slice(0, 8);
  if (terms.length === 0) return '';
  return terms.map((t) => `"${t}"`).join(' OR ');
}

export async function detectQmd() {
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const { stdout } = await execFileAsync(cmd, ['qmd'], { timeout: 2000, windowsHide: true });
    const binPath = String(stdout ?? '').trim().split(/\r?\n/)[0] || '';
    return { available: Boolean(binPath), path: binPath || null };
  } catch {
    return { available: false, path: null };
  }
}

export async function searchViaQmd(query, { limit = 8, timeoutMs = 4000 } = {}) {
  const clean = String(query ?? '').trim();
  if (!clean) return { ok: false, reason: 'empty_query', results: [] };
  try {
    const { stdout } = await execFileAsync(
      'qmd',
      ['search', clean, '--json', '-n', String(Math.min(Math.max(limit, 1), 20))],
      { timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true },
    );
    const parsed = JSON.parse(String(stdout ?? '[]'));
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.results) ? parsed.results : []);
    return {
      ok: true,
      backend: 'qmd',
      results: list.slice(0, limit).map((item, idx) => ({
        docId: String(item.id ?? item.path ?? `qmd-${idx}`),
        kind: 'qmd',
        workspaceId: '',
        title: String(item.title ?? path.basename(String(item.path ?? 'doc'))),
        filePath: String(item.path ?? ''),
        snippet: String(item.snippet ?? item.excerpt ?? item.content ?? '').slice(0, 320),
        score: Number(item.score ?? 0),
      })),
    };
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err), results: [] };
  }
}

export class BrainIndex {
  #dbPath;
  #now;

  constructor({ controlRoot, now = () => new Date() } = {}) {
    this.#dbPath = path.join(controlRoot, '.fleet', 'brain-fts.sqlite');
    this.#now = now;
  }

  get dbPath() {
    return this.#dbPath;
  }

  async #openDb() {
    await mkdir(path.dirname(this.#dbPath), { recursive: true });
    const db = new DatabaseSync(this.#dbPath);
    db.exec(`
      CREATE TABLE IF NOT EXISTS brain_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS brain_docs (
        doc_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        title TEXT NOT NULL,
        file_path TEXT NOT NULL,
        mtime_ms INTEGER NOT NULL,
        body TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS brain_fts USING fts5(
        doc_id UNINDEXED,
        kind UNINDEXED,
        workspace_id UNINDEXED,
        bot_id UNINDEXED,
        title,
        body,
        tokenize='unicode61'
      );
    `);
    return db;
  }

  async reindex({
    globalMemoryRoot,
    workspaces = [],
    bots = [],
    resolveBotDir = async (b) => b.workspacePath ?? null,
    redactText = async (t) => t,
  } = {}) {
    const docs = [];

    // 1. ME.md
    if (globalMemoryRoot) {
      const mePath = path.join(globalMemoryRoot, 'ME.md');
      if (existsSync(mePath)) {
        const st = await stat(mePath).catch(() => null);
        const raw = await readFile(mePath, 'utf8').catch(() => '');
        if (raw.trim()) {
          docs.push({
            docId: 'me:ME.md',
            kind: 'me',
            workspaceId: '',
            botId: '',
            title: 'ME.md 主理人活画像',
            filePath: mePath,
            mtimeMs: Math.trunc(st?.mtimeMs ?? 0),
            body: await redactText(raw),
          });
        }
      }
    }

    // 2. 已接管工作区 .memory/ 核心文件（跳过 episodes/ 冷原片）
    for (const ws of workspaces.filter((w) => w.adopted && w.path)) {
      const memDir = path.join(ws.path, '.memory');
      if (!existsSync(memDir)) continue;
      for (const fileName of WORKSPACE_CORE_DOCS) {
        const full = path.join(memDir, fileName);
        if (!existsSync(full) || isSensitiveFilename(fileName)) continue;
        const st = await stat(full).catch(() => null);
        const raw = await readFile(full, 'utf8').catch(() => '');
        if (!raw.trim()) continue;
        docs.push({
          docId: `ws:${ws.id}:${fileName}`,
          kind: 'workspace_memory',
          workspaceId: ws.id,
          botId: ws.projectBotId ?? '',
          title: `${ws.title || path.basename(ws.path)} · .memory/${fileName}`,
          filePath: full,
          mtimeMs: Math.trunc(st?.mtimeMs ?? 0),
          body: await redactText(raw.slice(0, 48_000)),
        });
      }
    }

    // 3. 目录型 @Bot 文档（仅索引 AGENTS.md 与顶层专题 .md）
    for (const bot of bots) {
      const dir = await resolveBotDir(bot).catch(() => null);
      if (!dir || !existsSync(dir)) continue;
      let entries = [];
      try {
        entries = await readdir(dir);
      } catch { continue; }
      for (const name of entries) {
        if (!name.endsWith('.md') || isSensitiveFilename(name)) continue;
        const full = path.join(dir, name);
        const st = await stat(full).catch(() => null);
        if (!st?.isFile()) continue;
        const raw = await readFile(full, 'utf8').catch(() => '');
        if (!raw.trim()) continue;
        docs.push({
          docId: `bot:${bot.id}:${name}`,
          kind: 'bot_doc',
          workspaceId: bot.workspaceId ?? '',
          botId: bot.id,
          title: `@${bot.name} · ${name}`,
          filePath: full,
          mtimeMs: Math.trunc(st.mtimeMs),
          body: await redactText(raw.slice(0, 48_000)),
        });
      }
    }

    const db = await this.#openDb();
    try {
      db.exec('BEGIN');
      db.exec('DELETE FROM brain_docs');
      db.exec('DELETE FROM brain_fts');
      const insDoc = db.prepare(`
        INSERT INTO brain_docs (doc_id, kind, workspace_id, bot_id, title, file_path, mtime_ms, body)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insFts = db.prepare(`
        INSERT INTO brain_fts (doc_id, kind, workspace_id, bot_id, title, body)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const d of docs) {
        insDoc.run(d.docId, d.kind, d.workspaceId, d.botId, d.title, d.filePath, d.mtimeMs, d.body);
        insFts.run(d.docId, d.kind, d.workspaceId, d.botId, d.title, d.body);
      }
      const indexedAt = this.#now().toISOString();
      db.prepare('INSERT OR REPLACE INTO brain_meta (key, value) VALUES (?, ?)').run('lastIndexedAt', indexedAt);
      db.exec('COMMIT');
      return { ok: true, docCount: docs.length, lastIndexedAt: indexedAt, dbPath: this.#dbPath };
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* 忽略 */ }
      throw err;
    } finally {
      db.close();
    }
  }

  async status() {
    if (!existsSync(this.#dbPath)) {
      return { exists: false, dbPath: this.#dbPath, docCount: 0, lastIndexedAt: null };
    }
    const db = await this.#openDb();
    try {
      const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM brain_docs').get();
      const metaRow = db.prepare('SELECT value FROM brain_meta WHERE key = ?').get('lastIndexedAt');
      return {
        exists: true,
        dbPath: this.#dbPath,
        docCount: Number(countRow?.cnt ?? 0),
        lastIndexedAt: metaRow?.value ?? null,
      };
    } finally {
      db.close();
    }
  }

  async search(query, { workspaceId = null, kind = null, limit = 8 } = {}) {
    const clean = String(query ?? '').trim();
    if (!clean) {
      throw new FleetServiceError('INVALID_INPUT', 'query is required');
    }
    const boundedLimit = Math.min(Math.max(Number(limit) || 8, 1), 30);
    if (!existsSync(this.#dbPath)) {
      return { ok: true, backend: 'fts5', query: clean, results: [] };
    }
    const ftsQuery = buildFtsQuery(clean);
    const db = await this.#openDb();
    try {
      let rows = [];
      if (ftsQuery) {
        const whereParts = ['brain_fts MATCH ?'];
        const params = [ftsQuery];
        if (workspaceId) {
          whereParts.push('brain_fts.workspace_id = ?');
          params.push(workspaceId);
        }
        if (kind) {
          whereParts.push('brain_fts.kind = ?');
          params.push(kind);
        }
        params.push(boundedLimit);
        const sql = `
          SELECT d.doc_id, d.kind, d.workspace_id, d.bot_id, d.title, d.file_path,
                 snippet(brain_fts, 5, '[', ']', '…', 18) AS snippet,
                 bm25(brain_fts) AS rank
          FROM brain_fts
          JOIN brain_docs d ON d.doc_id = brain_fts.doc_id
          WHERE ${whereParts.join(' AND ')}
          ORDER BY rank ASC
          LIMIT ?
        `;
        rows = db.prepare(sql).all(...params);
      }

      // CJK 子串兜底：unicode61 按词元切分，纯连续中文短语无空格时补 LIKE 兜底确保必中
      if (rows.length === 0) {
        const whereParts = ['(title LIKE ? OR body LIKE ?)'];
        const pattern = `%${clean.replace(/[%_]/g, '')}%`;
        const params = [pattern, pattern];
        if (workspaceId) {
          whereParts.push('workspace_id = ?');
          params.push(workspaceId);
        }
        if (kind) {
          whereParts.push('kind = ?');
          params.push(kind);
        }
        params.push(boundedLimit);
        const rawRows = db.prepare(`
          SELECT doc_id, kind, workspace_id, bot_id, title, file_path, body
          FROM brain_docs
          WHERE ${whereParts.join(' AND ')}
          LIMIT ?
        `).all(...params);
        rows = rawRows.map((r) => {
          const idx = r.body.toLowerCase().indexOf(clean.toLowerCase());
          const start = idx >= 0 ? Math.max(0, idx - 40) : 0;
          return {
            doc_id: r.doc_id,
            kind: r.kind,
            workspace_id: r.workspace_id,
            bot_id: r.bot_id,
            title: r.title,
            file_path: r.file_path,
            snippet: r.body.slice(start, start + 240),
            rank: 0,
          };
        });
      }

      return {
        ok: true,
        backend: 'fts5',
        query: clean,
        results: rows.map((r) => ({
          docId: r.doc_id,
          kind: r.kind,
          workspaceId: r.workspace_id,
          botId: r.bot_id,
          title: r.title,
          filePath: r.file_path,
          snippet: String(r.snippet ?? '').slice(0, 320),
          score: Number(r.rank ?? 0),
        })),
      };
    } finally {
      db.close();
    }
  }
}
