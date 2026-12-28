// 统一跨库与跨会话情景回忆引擎（v0.16.0，DSH 0.4 原生瘦身版）：
// - 严格遵守已接管工作区 + 个人助理 + 沙箱 + 专家 Bot 白名单隔离与 redactText 脱敏；
// - 自有零依赖 node:sqlite FTS5 仅索引 DSH 不索引的纯 Markdown 知识资产（个人助理 4 层记忆、成品、项目 .memory/、episodes/、docs 与专家 Bot）；
// - 历史会话全文检索直接透传 DSH 0.4 原生 ctx.sessionSearch（不再将 120 场历史会话抄写进自有 SQLite）。

import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import { isOwnedAssistantLayerFile } from './assistant-memory.js';
import { searchHostSessions } from './dsh-adapter.js';
import { extractMeaningfulAssistantBody } from './templates.js';
import { readWorkspaceNowDigest } from './workspace-memory.js';

const MAX_FILE_BYTES = 256 * 1024;
const MAX_DOCS_PER_REPO = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function isCJK(ch) {
  const code = ch.charCodeAt(0);
  return (code >= 0x4e00 && code <= 0x9fff)
    || (code >= 0x3400 && code <= 0x4dbf)
    || (code >= 0xf900 && code <= 0xfaff);
}

// 将中英文混合文本切分为适合 SQLite FTS5 unicode61 的词元流：
// - 英文/数字/下划线词元原样保留（小写）；
// - 连续中文片段切为重叠 2 字词（单字片段保留单字）。
export function tokenizeForFts(text, maxTokens = 4000) {
  const raw = String(text ?? '');
  if (!raw.trim()) return '';
  const tokens = [];
  let asciiBuf = '';
  let cjkBuf = '';

  const flushAscii = () => {
    if (!asciiBuf) return;
    const parts = asciiBuf.toLowerCase().split(/[^a-z0-9_]+/).filter(Boolean);
    for (const p of parts) {
      if (p.length >= 2 || /^\d+$/.test(p)) tokens.push(p);
    }
    asciiBuf = '';
  };

  const flushCjk = () => {
    if (!cjkBuf) return;
    if (cjkBuf.length === 1) {
      tokens.push(cjkBuf);
    } else {
      for (let i = 0; i < cjkBuf.length - 1; i += 1) {
        tokens.push(cjkBuf.slice(i, i + 2));
      }
    }
    cjkBuf = '';
  };

  for (let i = 0; i < raw.length && tokens.length < maxTokens; i += 1) {
    const ch = raw[i];
    if (isCJK(ch)) {
      flushAscii();
      cjkBuf += ch;
    } else if (/[A-Za-z0-9_.-]/.test(ch)) {
      flushCjk();
      asciiBuf += ch;
    } else {
      flushAscii();
      flushCjk();
    }
  }
  flushAscii();
  flushCjk();
  return tokens.slice(0, maxTokens).join(' ');
}

function buildSearchTerms(query) {
  const clean = String(query ?? '').trim();
  const ftsTokens = [...new Set(tokenizeForFts(clean, 48).split(/\s+/).filter(Boolean))].slice(0, 16);
  const plainTerms = [];
  const seen = new Set();
  for (const part of clean.toLowerCase().split(/\s+/)) {
    if (part.length >= 2 && !seen.has(part)) {
      seen.add(part);
      plainTerms.push(part);
    }
  }
  for (const tok of ftsTokens) {
    if (!seen.has(tok)) {
      seen.add(tok);
      plainTerms.push(tok);
    }
  }
  return {
    ftsQuery: ftsTokens.join(' OR '),
    ftsTokens,
    plainTerms: plainTerms.slice(0, 16),
  };
}

function extractSnippet(text, terms, maxLen = 260) {
  const norm = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!norm) return '';
  if (norm.length <= maxLen) return norm;
  const lower = norm.toLowerCase();
  let hitIdx = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term.toLowerCase());
    if (idx !== -1 && (hitIdx === -1 || idx < hitIdx)) {
      hitIdx = idx;
    }
  }
  if (hitIdx === -1) return `${norm.slice(0, maxLen - 1)}…`;
  const half = Math.floor(maxLen / 3);
  const start = Math.max(0, hitIdx - half);
  const end = Math.min(norm.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < norm.length ? '…' : '';
  return `${prefix}${norm.slice(start, end)}${suffix}`;
}

function pathInside(parentReal, childReal) {
  if (childReal === parentReal) return true;
  return childReal.startsWith(parentReal + path.sep);
}

function isSensitiveOrIgnored(candidatePath, blockedSet) {
  if (!candidatePath) return true;
  const resolved = path.resolve(candidatePath);
  for (const blocked of blockedSet) {
    if (!blocked) continue;
    if (resolved === blocked || resolved.startsWith(blocked + path.sep)) return true;
  }
  return false;
}

async function readSafeMarkdown(filePath, rootReal) {
  try {
    const fileReal = await realpath(filePath);
    if (!pathInside(rootReal, fileReal)) return null;
    const st = await stat(fileReal);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
    const text = await readFile(fileReal, 'utf8');
    return { text, mtimeMs: Math.round(st.mtimeMs) };
  } catch {
    return null;
  }
}

async function collectDocsMarkdown(baseDir, rootReal, maxDepth = 2, maxFiles = MAX_DOCS_PER_REPO) {
  const out = [];
  const walk = async (dir, depth) => {
    if (out.length >= maxFiles || depth > maxDepth) return;
    let entries = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (out.length >= maxFiles) break;
      if (ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (depth < maxDepth) await walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.md')) {
        const rel = path.relative(baseDir, full).replace(/\\/g, '/');
        out.push({ fullPath: full, relPath: `docs/${rel}` });
      }
    }
  };
  await walk(baseDir, 1);
  return out.filter((item) => Boolean(item.fullPath && rootReal));
}

function extractHighlights(mdText, maxItems = 4) {
  const lines = String(mdText ?? '').split(/\r?\n/);
  const items = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('- ') && !trimmed.startsWith('* ')) continue;
    const clean = trimmed.slice(2).replace(/\s+/g, ' ').trim();
    if (!clean || clean.startsWith('（待')) continue;
    items.push(clean.length > 140 ? `${clean.slice(0, 139)}…` : clean);
    if (items.length >= maxItems) break;
  }
  return items;
}

export class FleetRecallIndex {
  #service;
  #db = null;
  #sqliteUnavailable = false;
  #memoryDocs = new Map();
  #syncLock = null;

  constructor(service) {
    this.#service = service;
  }

  get dbPath() {
    return path.join(this.#service.controlRoot, '.fleet', 'recall-index.sqlite');
  }

  async close() {
    if (this.#db) {
      try {
        this.#db.close();
      } catch { /* 忽略关闭错误 */ }
      this.#db = null;
    }
    this.#memoryDocs.clear();
  }

  async #ensureDb() {
    if (this.#db) return this.#db;
    if (this.#sqliteUnavailable) return null;
    try {
      const { DatabaseSync } = await import('node:sqlite');
      await mkdir(path.dirname(this.dbPath), { recursive: true });
      const db = new DatabaseSync(this.dbPath);
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA busy_timeout = 3000;');
      db.exec(`
        CREATE TABLE IF NOT EXISTS docs_meta (
          doc_key TEXT PRIMARY KEY,
          source_type TEXT NOT NULL,
          workspace_id TEXT,
          workspace_name TEXT,
          rel_path TEXT,
          title TEXT,
          session_id TEXT,
          updated_at_ms INTEGER NOT NULL,
          mtime_ms INTEGER NOT NULL,
          content_plain TEXT NOT NULL
        );
      `);
      db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
          doc_key UNINDEXED,
          title_tok,
          body_tok,
          tokenize='unicode61'
        );
      `);
      this.#db = db;
      return db;
    } catch {
      this.#sqliteUnavailable = true;
      return null;
    }
  }

  async #getExistingMetaMap(db) {
    const map = new Map();
    if (db) {
      const rows = db.prepare('SELECT doc_key, mtime_ms, updated_at_ms FROM docs_meta').all();
      for (const r of rows) {
        map.set(r.doc_key, { mtimeMs: Number(r.mtime_ms), updatedAtMs: Number(r.updated_at_ms) });
      }
      return map;
    }
    for (const [k, v] of this.#memoryDocs) {
      map.set(k, { mtimeMs: v.mtimeMs, updatedAtMs: v.updatedAtMs });
    }
    return map;
  }

  #upsertDoc(db, doc) {
    const titleTok = tokenizeForFts(doc.title, 200);
    const bodyTok = tokenizeForFts(doc.contentPlain, 4000);
    if (db) {
      db.prepare(`
        INSERT INTO docs_meta (doc_key, source_type, workspace_id, workspace_name, rel_path, title, session_id, updated_at_ms, mtime_ms, content_plain)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(doc_key) DO UPDATE SET
          source_type = excluded.source_type,
          workspace_id = excluded.workspace_id,
          workspace_name = excluded.workspace_name,
          rel_path = excluded.rel_path,
          title = excluded.title,
          session_id = excluded.session_id,
          updated_at_ms = excluded.updated_at_ms,
          mtime_ms = excluded.mtime_ms,
          content_plain = excluded.content_plain
      `).run(
        doc.docKey,
        doc.sourceType,
        doc.workspaceId ?? null,
        doc.workspaceName ?? null,
        doc.relPath ?? null,
        doc.title ?? null,
        doc.sessionId ?? null,
        doc.updatedAtMs,
        doc.mtimeMs,
        doc.contentPlain,
      );
      db.prepare('DELETE FROM docs_fts WHERE doc_key = ?').run(doc.docKey);
      db.prepare('INSERT INTO docs_fts (doc_key, title_tok, body_tok) VALUES (?, ?, ?)').run(doc.docKey, titleTok, bodyTok);
      return;
    }
    this.#memoryDocs.set(doc.docKey, { ...doc, titleTok, bodyTok });
  }

  #deleteDoc(db, docKey) {
    if (db) {
      db.prepare('DELETE FROM docs_fts WHERE doc_key = ?').run(docKey);
      db.prepare('DELETE FROM docs_meta WHERE doc_key = ?').run(docKey);
      return;
    }
    this.#memoryDocs.delete(docKey);
  }

  async #resolveWhitelistContext() {
    const svc = this.#service;
    const settings = await svc.home.readSettings();
    const controlCanon = path.resolve(svc.controlRoot);
    const assistantPath = svc.home.effectiveAssistantPath(settings);
    const assistantCanon = path.resolve(assistantPath);
    const sandboxPath = svc.home.effectiveSandboxPath(settings);
    const sandboxCanon = path.resolve(sandboxPath);
    const expertsRoot = path.resolve(svc.home.effectiveGlobalMemoryRoot(settings), 'experts');
    const includeSandbox = settings.assistant?.recall?.includeSandbox !== false;

    const blockedSet = new Set();
    for (const p of settings.ignoredWorkspacePaths ?? []) {
      if (p) blockedSet.add(path.resolve(String(p)));
    }
    for (const p of settings.sensitivePaths ?? []) {
      const s = String(p ?? '').trim();
      if (!s) continue;
      if (path.isAbsolute(s) || s.startsWith('~')) {
        blockedSet.add(path.resolve(s.startsWith('~') ? path.join(process.env.HOME || '', s.slice(1)) : s));
      }
    }

    const discovered = await svc.listDiscoveredWorkspaces();
    const adoptedWorkspaces = [];
    const cwdInfoMap = new Map();

    cwdInfoMap.set(assistantCanon, { workspaceId: 'assistant', workspaceName: '个人助理', isAssistant: true, isSandbox: false, isExpert: false });
    if (includeSandbox && existsSync(sandboxCanon) && !isSensitiveOrIgnored(sandboxCanon, blockedSet)) {
      cwdInfoMap.set(sandboxCanon, { workspaceId: 'sandbox', workspaceName: 'fleet-sandbox', isAssistant: false, isSandbox: true, isExpert: false });
    }

    for (const ws of discovered) {
      if (!ws?.adopted || !ws.path || !existsSync(ws.path)) continue;
      const resolved = path.resolve(ws.path);
      if (resolved === controlCanon || resolved === assistantCanon || resolved === sandboxCanon || isSensitiveOrIgnored(resolved, blockedSet)) continue;
      adoptedWorkspaces.push(ws);
      const wsInfo = {
        workspaceId: ws.id,
        workspaceName: ws.title || path.basename(resolved),
        isAssistant: false,
        isSandbox: false,
        isExpert: false,
      };
      cwdInfoMap.set(resolved, wsInfo);
      for (const extra of ws.extraDirs ?? []) {
        if (!extra || !existsSync(extra)) continue;
        const extraResolved = path.resolve(extra);
        if (extraResolved === controlCanon || isSensitiveOrIgnored(extraResolved, blockedSet)) continue;
        if (!cwdInfoMap.has(extraResolved)) {
          cwdInfoMap.set(extraResolved, wsInfo);
        }
      }
    }

    const bots = await svc.home.listBots().catch(() => []);
    const expertBots = [];
    for (const bot of bots) {
      if (bot.kind !== 'expert') continue;
      const bDir = bot.workspacePath ? path.resolve(bot.workspacePath) : null;
      if (bDir && existsSync(bDir) && pathInside(expertsRoot, bDir)) {
        expertBots.push({ bot, dir: bDir });
        cwdInfoMap.set(bDir, {
          workspaceId: `bot:${bot.id}`,
          workspaceName: `@${bot.name}`,
          isAssistant: false,
          isSandbox: false,
          isExpert: true,
        });
      }
    }

    return {
      settings,
      assistantCanon,
      sandboxCanon,
      includeSandbox,
      adoptedWorkspaces,
      expertBots,
      cwdInfoMap,
      allowedCwds: [...cwdInfoMap.keys()],
    };
  }

  async syncSources() {
    if (this.#syncLock) return this.#syncLock;
    this.#syncLock = this.#doSyncSources().finally(() => {
      this.#syncLock = null;
    });
    return this.#syncLock;
  }

  async #doSyncSources() {
    const db = await this.#ensureDb();
    const existing = await this.#getExistingMetaMap(db);
    const wl = await this.#resolveWhitelistContext();
    const seenKeys = new Set();
    let totalDocs = 0;

    const syncMarkdownFile = async ({ docKey, sourceType, workspaceId, workspaceName, relPath, title, filePath, rootReal, skipIfSeed = false }) => {
      seenKeys.add(docKey);
      totalDocs += 1;
      let st;
      try {
        st = await stat(filePath);
      } catch {
        seenKeys.delete(docKey);
        totalDocs -= 1;
        return;
      }
      if (!st.isFile() || st.size > MAX_FILE_BYTES) return;
      const mtimeMs = Math.round(st.mtimeMs);
      const prev = existing.get(docKey);
      if (prev && prev.mtimeMs === mtimeMs) return;

      const loaded = await readSafeMarkdown(filePath, rootReal);
      if (!loaded) return;
      if (skipIfSeed && !extractMeaningfulAssistantBody(loaded.text)) {
        this.#deleteDoc(db, docKey);
        seenKeys.delete(docKey);
        return;
      }
      const redacted = await this.#service.redactText(loaded.text, { maxChars: 32000 });
      this.#upsertDoc(db, {
        docKey,
        sourceType,
        workspaceId,
        workspaceName,
        relPath,
        title,
        sessionId: null,
        updatedAtMs: mtimeMs,
        mtimeMs,
        contentPlain: redacted,
      });
    };

    // 1. 个人助理 4 层记忆（.memory/*.md + people/topics/artifacts/evidence/journal，严禁扫描 scratch/ 与 .bak-*）
    const asstMemDir = path.join(wl.assistantCanon, '.memory');
    if (existsSync(asstMemDir)) {
      const asstReal = await realpath(wl.assistantCanon).catch(() => wl.assistantCanon);
      const coreRaw = await readFile(path.join(asstMemDir, 'core.md'), 'utf8').catch(() => '');
      const activeRaw = await readFile(path.join(asstMemDir, 'active.md'), 'utf8').catch(() => '');
      const skipLegacyCore = isOwnedAssistantLayerFile(coreRaw);
      const skipLegacyActive = isOwnedAssistantLayerFile(activeRaw);
      const seedLikeNames = new Set(['core.md', 'active.md', 'profile.md', 'focus.md', 'preferences.md', 'inbox.md']);
      const rootEnts = await readdir(asstMemDir, { withFileTypes: true }).catch(() => []);
      for (const ent of rootEnts) {
        if (!ent.isFile() || !ent.name.endsWith('.md') || ent.name.includes('.bak-')) continue;
        if (skipLegacyCore && (ent.name === 'profile.md' || ent.name === 'preferences.md')) continue;
        if (skipLegacyActive && (ent.name === 'focus.md' || ent.name === 'inbox.md')) continue;
        await syncMarkdownFile({
          docKey: `asst:${ent.name}`,
          sourceType: 'assistant',
          workspaceId: 'assistant',
          workspaceName: '个人助理',
          relPath: `.memory/${ent.name}`,
          title: `个人助理 · ${ent.name}`,
          filePath: path.join(asstMemDir, ent.name),
          rootReal: asstReal,
          skipIfSeed: seedLikeNames.has(ent.name),
        });
      }
      for (const sub of ['people', 'topics', 'artifacts', 'evidence', 'journal']) {
        const subDir = path.join(asstMemDir, sub);
        if (!existsSync(subDir)) continue;
        const subEnts = await readdir(subDir, { withFileTypes: true }).catch(() => []);
        for (const ent of subEnts) {
          if (!ent.isFile() || !ent.name.endsWith('.md') || ent.name.includes('.bak-')) continue;
          await syncMarkdownFile({
            docKey: `asst:${sub}/${ent.name}`,
            sourceType: 'assistant',
            workspaceId: 'assistant',
            workspaceName: '个人助理',
            relPath: `.memory/${sub}/${ent.name}`,
            title: `个人助理 · ${sub}/${ent.name}`,
            filePath: path.join(subDir, ent.name),
            rootReal: asstReal,
          });
        }
      }
      // 同步索引 <assistantDir>/artifacts/*.md 正式交付成品（继续严禁扫描 scratch/）
      const deliverablesDir = path.join(wl.assistantCanon, 'artifacts');
      if (existsSync(deliverablesDir)) {
        const delEnts = await readdir(deliverablesDir, { withFileTypes: true }).catch(() => []);
        for (const ent of delEnts) {
          if (!ent.isFile() || !ent.name.endsWith('.md') || ent.name.includes('.bak-')) continue;
          await syncMarkdownFile({
            docKey: `asst:deliverable/${ent.name}`,
            sourceType: 'assistant',
            workspaceId: 'assistant',
            workspaceName: '个人助理',
            relPath: `artifacts/${ent.name}`,
            title: `个人助理成品 · ${ent.name}`,
            filePath: path.join(deliverablesDir, ent.name),
            rootReal: asstReal,
          });
        }
      }
    }

    // 2. 已接管工作区（.memory/ + episodes/ + AGENTS.md/CLAUDE.md/README.md + docs/*.md）
    for (const ws of wl.adoptedWorkspaces) {
      const wsReal = await realpath(ws.path).catch(() => null);
      if (!wsReal) continue;
      const wsName = ws.title || path.basename(ws.path);
      const memDir = path.join(ws.path, '.memory');
      if (existsSync(memDir)) {
        const memEnts = await readdir(memDir, { withFileTypes: true }).catch(() => []);
        for (const ent of memEnts) {
          if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
          await syncMarkdownFile({
            docKey: `ws:${ws.id}:.memory/${ent.name}`,
            sourceType: 'memory',
            workspaceId: ws.id,
            workspaceName: wsName,
            relPath: `.memory/${ent.name}`,
            title: `${wsName} · ${ent.name}`,
            filePath: path.join(memDir, ent.name),
            rootReal: wsReal,
          });
        }
        const epDir = path.join(memDir, 'episodes');
        if (existsSync(epDir)) {
          const epEnts = await readdir(epDir, { withFileTypes: true }).catch(() => []);
          for (const ent of epEnts) {
            if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
            await syncMarkdownFile({
              docKey: `ws:${ws.id}:.memory/episodes/${ent.name}`,
              sourceType: 'episodes',
              workspaceId: ws.id,
              workspaceName: wsName,
              relPath: `.memory/episodes/${ent.name}`,
              title: `${wsName} · ${ent.name}`,
              filePath: path.join(epDir, ent.name),
              rootReal: wsReal,
            });
          }
        }
      }

      const rootEnts = await readdir(ws.path, { withFileTypes: true }).catch(() => []);
      for (const targetName of ['README.md', 'AGENTS.md', 'CLAUDE.md']) {
        const hit = rootEnts.find((e) => e.isFile() && e.name.toLowerCase() === targetName.toLowerCase());
        if (!hit) continue;
        await syncMarkdownFile({
          docKey: `ws:${ws.id}:${targetName}`,
          sourceType: 'docs',
          workspaceId: ws.id,
          workspaceName: wsName,
          relPath: hit.name,
          title: `${wsName} · ${hit.name}`,
          filePath: path.join(ws.path, hit.name),
          rootReal: wsReal,
        });
      }

      const docsDir = path.join(ws.path, 'docs');
      if (existsSync(docsDir)) {
        const docFiles = await collectDocsMarkdown(docsDir, wsReal);
        for (const df of docFiles) {
          await syncMarkdownFile({
            docKey: `ws:${ws.id}:${df.relPath}`,
            sourceType: 'docs',
            workspaceId: ws.id,
            workspaceName: wsName,
            relPath: df.relPath,
            title: `${wsName} · ${df.relPath}`,
            filePath: df.fullPath,
            rootReal: wsReal,
          });
        }
      }
    }

    // 3. 专家 Bot 知识目录
    for (const { bot, dir } of wl.expertBots) {
      const botReal = await realpath(dir).catch(() => null);
      if (!botReal) continue;
      const ents = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const ent of ents) {
        if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
        await syncMarkdownFile({
          docKey: `bot:${bot.id}:${ent.name}`,
          sourceType: 'bots',
          workspaceId: `bot:${bot.id}`,
          workspaceName: `@${bot.name}`,
          relPath: ent.name,
          title: `@${bot.name} · ${ent.name}`,
          filePath: path.join(dir, ent.name),
          rootReal: botReal,
        });
      }
    }

    // 4. 清除失效、取消接管或旧版残留的 sess:* 索引项（历史会话全文检索交还 DSH 0.4 ctx.sessionSearch）
    for (const oldKey of existing.keys()) {
      if (!seenKeys.has(oldKey)) {
        this.#deleteDoc(db, oldKey);
      }
    }

    return { wl, totalDocs };
  }

  async purgeAndResyncAssistant() {
    const db = await this.#ensureDb();
    const forgottenStore = this.#service.getAssistantForgottenStore?.();
    const forgottenSnap = forgottenStore ? await forgottenStore.load().catch(() => null) : null;
    if (db) {
      const rows = db.prepare('SELECT doc_key, session_id, content_plain FROM docs_meta').all();
      for (const r of rows) {
        const isAsst = String(r.doc_key).startsWith('asst:');
        const isForgottenSess = Boolean(forgottenSnap && r.session_id && forgottenStore.isSessionForgottenSync(r.session_id, forgottenSnap));
        const hasForgottenTerm = Boolean(forgottenSnap && forgottenStore.matchesTextSync(r.content_plain, forgottenSnap));
        if (isAsst || isForgottenSess || hasForgottenTerm) {
          this.#deleteDoc(db, r.doc_key);
        }
      }
    } else {
      for (const [k, doc] of [...this.#memoryDocs.entries()]) {
        const isAsst = k.startsWith('asst:');
        const isForgottenSess = Boolean(forgottenSnap && doc.sessionId && forgottenStore.isSessionForgottenSync(doc.sessionId, forgottenSnap));
        const hasForgottenTerm = Boolean(forgottenSnap && forgottenStore.matchesTextSync(doc.contentPlain, forgottenSnap));
        if (isAsst || isForgottenSess || hasForgottenTerm) {
          this.#memoryDocs.delete(k);
        }
      }
    }
    return this.syncSources();
  }

  async search({ query, scopes = null, workspaceId = null, days = null, limit = 10 } = {}) {
    const cleanQuery = String(query ?? '').trim();
    if (!cleanQuery) {
      throw new Error('query is required');
    }
    const maxHits = Math.min(Math.max(Number(limit) || 10, 1), 25);
    const cutoffMs = Number.isFinite(Number(days)) && Number(days) > 0
      ? this.#service.now().getTime() - Number(days) * DAY_MS
      : 0;
    const scopeSet = Array.isArray(scopes) && scopes.length > 0
      ? new Set(scopes.map((s) => String(s).trim()).filter(Boolean))
      : null;

    const forgottenStore = this.#service.getAssistantForgottenStore?.();
    const forgottenSnap = forgottenStore ? await forgottenStore.load().catch(() => null) : null;
    if (forgottenSnap && forgottenStore.matchesTextSync(cleanQuery, forgottenSnap)) {
      return { ok: true, query: cleanQuery, totalIndexedDocs: 0, hits: [] };
    }

    const { wl, totalDocs } = await this.syncSources();
    const db = await this.#ensureDb();
    const { ftsQuery, plainTerms } = buildSearchTerms(cleanQuery);
    const nowMs = this.#service.now().getTime();

    const matchesFilter = (row) => {
      if (scopeSet && !scopeSet.has(row.source_type ?? row.sourceType)) return false;
      if (workspaceId && (row.workspace_id ?? row.workspaceId) !== workspaceId) return false;
      if (cutoffMs > 0 && Number(row.updated_at_ms ?? row.updatedAtMs ?? 0) < cutoffMs) return false;
      const sid = row.session_id ?? row.sessionId ?? null;
      if (forgottenSnap && sid && forgottenStore.isSessionForgottenSync(sid, forgottenSnap)) return false;
      return true;
    };

    const hitsMap = new Map();
    const pushHit = (row, baseScore) => {
      if (!matchesFilter(row)) return;
      const rawPlain = String(row.content_plain ?? row.contentPlain ?? '');
      if (forgottenSnap && forgottenStore.matchesTextSync(rawPlain, forgottenSnap)) {
        const filteredPlain = forgottenStore.filterLinesSync(rawPlain, forgottenSnap).trim();
        if (!filteredPlain) return;
        const stillMatchesQuery = plainTerms.length === 0 || plainTerms.some((t) => filteredPlain.toLowerCase().includes(t));
        if (!stillMatchesQuery) return;
      }
      const cleanPlain = forgottenSnap ? forgottenStore.filterLinesSync(rawPlain, forgottenSnap) : rawPlain;
      const docKey = row.doc_key ?? row.docKey;
      const updatedMs = Number(row.updated_at_ms ?? row.updatedAtMs ?? 0);
      const ageDays = updatedMs > 0 ? Math.max(0, (nowMs - updatedMs) / DAY_MS) : 30;
      const recencyBoost = 1 / (1 + ageDays / 30);
      const score = Number((baseScore + recencyBoost * 0.5).toFixed(4));
      const existing = hitsMap.get(docKey);
      if (existing && existing.score >= score) return;
      hitsMap.set(docKey, {
        docKey,
        sourceType: row.source_type ?? row.sourceType,
        workspaceId: row.workspace_id ?? row.workspaceId ?? null,
        workspaceName: row.workspace_name ?? row.workspaceName ?? null,
        relPath: row.rel_path ?? row.relPath ?? null,
        sessionId: row.session_id ?? row.sessionId ?? null,
        title: row.title ?? null,
        updatedAt: updatedMs > 0 ? new Date(updatedMs).toISOString() : null,
        score,
        snippet: extractSnippet(cleanPlain, plainTerms),
      });
    };

    if (db) {
      if (ftsQuery) {
        try {
          const rows = db.prepare(`
            SELECT m.*, (-bm25(docs_fts, 2.0, 1.0)) AS rank_score
            FROM docs_fts
            JOIN docs_meta m ON m.doc_key = docs_fts.doc_key
            WHERE docs_fts MATCH ?
            ORDER BY rank_score DESC
            LIMIT 60
          `).all(ftsQuery);
          for (const row of rows) {
            pushHit(row, Math.max(0.5, Number(row.rank_score) || 1));
          }
        } catch { /* FTS 失败转 LIKE 兜底 */ }
      }

      if (hitsMap.size < maxHits && plainTerms.length > 0) {
        const allRows = db.prepare('SELECT * FROM docs_meta ORDER BY updated_at_ms DESC LIMIT 300').all();
        for (const row of allRows) {
          const hay = `${row.title ?? ''}\n${row.content_plain ?? ''}`.toLowerCase();
          let matched = 0;
          for (const term of plainTerms) {
            if (hay.includes(term)) matched += 1;
          }
          if (matched > 0) {
            pushHit(row, matched * 0.6);
          }
        }
      }
    } else {
      for (const doc of this.#memoryDocs.values()) {
        const hay = `${doc.title ?? ''}\n${doc.contentPlain ?? ''}`.toLowerCase();
        let matched = 0;
        for (const term of plainTerms) {
          if (hay.includes(term)) matched += 1;
        }
        if (matched > 0) pushHit(doc, matched * 0.6);
      }
    }

    // 历史会话全文检索直接透传 DSH 0.4 原生 ctx.sessionSearch（白名单 + 排除内部/已遗忘会话 + 脱敏 + 墓碑过滤）
    if ((!scopeSet || scopeSet.has('sessions')) && wl.allowedCwds.length > 0) {
      const sessionSearch = this.#service.getSessionSearch?.() ?? null;
      if (sessionSearch) {
        const realCwdInfoMap = new Map();
        for (const [k, info] of wl.cwdInfoMap.entries()) {
          realCwdInfoMap.set(k, info);
          const real = await realpath(k).catch(() => null);
          if (real && !realCwdInfoMap.has(real)) realCwdInfoMap.set(real, info);
        }
        const excludeSessionIds = [
          ...(this.#service.listInternalSessionIds?.() ?? []),
          ...((forgottenSnap?.sessionIds ?? []).map((s) => s.sessionId)),
        ];
        const nativeRes = await searchHostSessions(sessionSearch, {
          query: cleanQuery,
          allowedPaths: wl.allowedCwds,
          excludeSessionIds,
          sinceMs: cutoffMs > 0 ? cutoffMs : null,
          limit: maxHits,
        });
        if (nativeRes.supported && Array.isArray(nativeRes.items)) {
          for (const item of nativeRes.items) {
            const sid = item?.sessionId;
            if (!sid) continue;
            if (this.#service.isInternalSession?.(sid)) continue;
            if (typeof item.title === 'string' && item.title.startsWith('[fleet-internal]')) continue;
            const docKey = `sess:${sid}`;
            if (hitsMap.has(docKey)) continue;
            const cwd = item.cwd ? path.resolve(item.cwd) : null;
            const info = cwd ? (realCwdInfoMap.get(cwd) ?? null) : null;
            if (!info) continue;
            const rawSnippet = item.match?.snippet ?? '';
            const rawTitle = item.title || sid;
            const snippet = await this.#service.redactText(rawSnippet, { maxChars: 360 });
            const safeTitle = await this.#service.redactText(rawTitle, { maxChars: 140 });
            pushHit({
              doc_key: docKey,
              source_type: 'sessions',
              workspace_id: info.workspaceId,
              workspace_name: info.workspaceName,
              rel_path: null,
              session_id: sid,
              title: `${info.workspaceName} · ${safeTitle}`,
              updated_at_ms: Number(item.match?.time || item.createdAt || 0),
              content_plain: snippet || safeTitle,
            }, 1.2);
          }
        }
      }
    }

    const hits = [...hitsMap.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, maxHits);

    return {
      ok: true,
      query: cleanQuery,
      totalIndexedDocs: totalDocs,
      hits,
    };
  }

  async buildBootstrapDigest({ days = 30 } = {}) {
    const windowDays = Math.min(Math.max(Number(days) || 30, 1), 90);
    const cutoffMs = this.#service.now().getTime() - windowDays * DAY_MS;
    const { wl } = await this.syncSources();
    const sessions = this.#service.sessions;
    const listedSessions = (sessions && typeof sessions.listSessionsForRecall === 'function' && wl.allowedCwds.length > 0)
      ? await sessions.listSessionsForRecall({ allowedCwds: wl.allowedCwds }).catch(() => [])
      : [];

    const home = await this.#service.panelHome().catch(() => null);
    const pulseByWs = new Map((home?.projects ?? []).map((p) => [p.id, p]));

    const workspaces = [];
    for (const ws of wl.adoptedWorkspaces.slice(0, 12)) {
      const pInfo = pulseByWs.get(ws.id);
      const nowDigest = pInfo?.nowDigest ?? await readWorkspaceNowDigest(ws.path).catch(() => null);
      let decisionHighlights = [];
      const decFile = path.join(ws.path, '.memory', 'decisions.md');
      if (existsSync(decFile)) {
        const wsReal = await realpath(ws.path).catch(() => ws.path);
        const loaded = await readSafeMarkdown(decFile, wsReal);
        if (loaded) {
          const redacted = await this.#service.redactText(loaded.text, { maxChars: 6000 });
          decisionHighlights = extractHighlights(redacted, 4);
        }
      }
      workspaces.push({
        id: ws.id,
        title: ws.title || path.basename(ws.path),
        routingProfile: ws.routingProfile ?? '',
        memoryEnabled: Boolean(ws.memoryEnabled),
        dirtyCount: pInfo?.pulse?.dirtyCount ?? null,
        lastCommitAt: pInfo?.pulse?.lastCommitAt ?? null,
        nowSummary: nowDigest?.summaryItems?.[0] ?? null,
        nowTodos: (nowDigest?.todoItems ?? []).slice(0, 3),
        decisionHighlights,
      });
    }

    const recentSessions = [];
    const activityCounts = {};
    let totalRecentSessions = 0;
    const forgottenStore = this.#service.getAssistantForgottenStore?.();
    const forgottenSnap = forgottenStore ? await forgottenStore.load().catch(() => null) : null;
    for (const s of listedSessions) {
      if (this.#service.isInternalSession(s.sessionId)) continue;
      if (forgottenSnap && forgottenStore.isSessionForgottenSync(s.sessionId, forgottenSnap)) continue;
      const ts = Number(s.updatedAtMs || s.createdAtMs || 0);
      if (ts > 0 && ts < cutoffMs) continue;
      const info = wl.cwdInfoMap.get(path.resolve(s.cwd));
      if (!info) continue;
      totalRecentSessions += 1;
      activityCounts[info.workspaceName] = (activityCounts[info.workspaceName] ?? 0) + 1;
      if (recentSessions.length >= 25) continue;

      let userPrompts = [];
      if (sessions && typeof sessions.readSessionTurns === 'function') {
        const turnRes = await sessions.readSessionTurns(s.sessionId, { maxTurns: 10, maxChars: 4000 }).catch(() => null);
        const rawUserLines = (turnRes?.turns ?? []).filter((t) => t.role === 'user').map((t) => `用户：${t.text}`);
        if (rawUserLines.length > 0) {
          let joined = await this.#service.redactText(rawUserLines.join('\n'), { maxChars: 2000 });
          if (forgottenSnap) joined = forgottenStore.filterLinesSync(joined, forgottenSnap);
          userPrompts = joined
            .split('\n')
            .filter((l) => l.startsWith('用户：'))
            .slice(0, 2)
            .map((l) => (l.length > 160 ? `${l.slice(0, 159)}…` : l));
        }
      }

      recentSessions.push({
        sessionId: s.sessionId,
        workspaceName: info.workspaceName,
        isSandbox: info.isSandbox,
        isAssistant: info.isAssistant,
        title: s.title || `${info.workspaceName} 会话`,
        updatedAt: ts > 0 ? new Date(ts).toISOString() : null,
        userPrompts,
      });
    }

    const totalAdoptedWorkspaces = wl.adoptedWorkspaces.length;
    const workspacesTruncated = totalAdoptedWorkspaces > workspaces.length;
    const sessionsTruncated = totalRecentSessions > recentSessions.length;
    const truncated = workspacesTruncated || sessionsTruncated;
    const truncationParts = [];
    if (workspacesTruncated) {
      truncationParts.push(`已接管工作区共 ${totalAdoptedWorkspaces} 个（当前仅展示前 ${workspaces.length} 个）`);
    }
    if (sessionsTruncated) {
      truncationParts.push(`近 ${windowDays} 天授权会话共 ${totalRecentSessions} 场（当前仅展示最新 ${recentSessions.length} 场）`);
    }
    const truncationNotice = truncated
      ? `发生截断：${truncationParts.join('；')}。向用户汇总建档或盘点结论时请明确说明存在截断，勿将局部样本表述为全量；如需补充其余项目或更早会话，请按需调用 fleet_workspaces、fleet_workspace_memory_read 或 fleet_recall({ mode: "search" })。`
      : null;

    return {
      ok: true,
      mode: 'bootstrap_digest',
      days: windowDays,
      truncated,
      truncationNotice,
      totalAdoptedWorkspaces,
      totalRecentSessions,
      workspaces,
      expertBots: wl.expertBots.map(({ bot }) => ({ id: bot.id, name: bot.name, description: bot.description ?? '' })),
      workspaceActivityCounts: activityCounts,
      recentSessions,
      maxSessionUpdatedAtMs: listedSessions.reduce((acc, s) => Math.max(acc, Number(s.updatedAtMs || 0)), 0),
    };
  }

  async buildUserSignalsSinceCursor({ cursorMs = 0, limit = 25, excludeSessionId = null } = {}) {
    const cap = Math.min(Math.max(Number(limit) || 25, 1), 60);
    const { wl } = await this.syncSources();
    const sessions = this.#service.sessions;
    const listedSessions = (sessions && typeof sessions.listSessionsForRecall === 'function' && wl.allowedCwds.length > 0)
      ? await sessions.listSessionsForRecall({ allowedCwds: wl.allowedCwds }).catch(() => [])
      : [];

    const newer = listedSessions.filter((s) => {
      if (excludeSessionId && s.sessionId === excludeSessionId) return false;
      if (this.#service.isInternalSession(s.sessionId)) return false;
      const ts = Number(s.updatedAtMs || s.createdAtMs || 0);
      return ts > cursorMs;
    });

    const workspaceDistribution = {};
    const signals = [];
    let maxUpdatedAtMs = cursorMs;

    const forgottenStore = this.#service.getAssistantForgottenStore?.();
    const forgottenSnap = forgottenStore ? await forgottenStore.load().catch(() => null) : null;
    for (const s of newer) {
      if (forgottenSnap && forgottenStore.isSessionForgottenSync(s.sessionId, forgottenSnap)) continue;
      const ts = Number(s.updatedAtMs || s.createdAtMs || 0);
      if (ts > maxUpdatedAtMs) maxUpdatedAtMs = ts;
      const info = wl.cwdInfoMap.get(path.resolve(s.cwd));
      if (!info) continue;
      workspaceDistribution[info.workspaceName] = (workspaceDistribution[info.workspaceName] ?? 0) + 1;
      if (signals.length >= cap) continue;

      let userPrompts = [];
      let lastAssistant = null;
      if (sessions && typeof sessions.readSessionTurns === 'function') {
        const turnRes = await sessions.readSessionTurns(s.sessionId, { maxTurns: 12, maxChars: 6000 }).catch(() => null);
        if (turnRes && Array.isArray(turnRes.turns) && turnRes.turns.length > 0) {
          const rawPlain = turnRes.turns
            .map((t) => `${t.role === 'user' ? '用户' : '助手'}：${t.text}`)
            .join('\n');
          let plain = await this.#service.redactText(rawPlain, { maxChars: 6000 });
          if (forgottenSnap) plain = forgottenStore.filterLinesSync(plain, forgottenSnap);
          const lines = plain.split('\n');
          userPrompts = lines
            .filter((l) => l.startsWith('用户：'))
            .slice(0, 3)
            .map((l) => (l.length > 180 ? `${l.slice(0, 179)}…` : l));
          const assistantLines = lines.filter((l) => l.startsWith('助手：'));
          lastAssistant = assistantLines.length > 0 ? assistantLines[assistantLines.length - 1] : null;
        }
      }

      signals.push({
        sessionId: s.sessionId,
        workspaceName: info.workspaceName,
        isSandbox: info.isSandbox,
        isAssistant: info.isAssistant,
        title: s.title || `${info.workspaceName} 会话`,
        updatedAt: ts > 0 ? new Date(ts).toISOString() : null,
        userPrompts,
        assistantConclusion: lastAssistant && lastAssistant.length > 220
          ? `${lastAssistant.slice(0, 219)}…`
          : lastAssistant,
      });
    }

    return {
      ok: true,
      mode: 'user_signals_since_cursor',
      sinceIso: cursorMs > 0 ? new Date(cursorMs).toISOString() : null,
      newSessionCount: newer.length,
      workspaceDistribution,
      signals,
      maxUpdatedAtMs,
    };
  }

  async collectMemoryDeltasSinceCursor({ cursorMtimeMs = 0, maxMemoryDocs = 6, maxEpisodes = 6 } = {}) {
    const cursor = Number.isFinite(Number(cursorMtimeMs)) ? Math.max(0, Number(cursorMtimeMs)) : 0;
    const memCap = Math.min(Math.max(Number(maxMemoryDocs) || 6, 1), 20);
    const epCap = Math.min(Math.max(Number(maxEpisodes) || 6, 1), 20);

    await this.syncSources();
    const db = await this.#ensureDb();

    let rows = [];
    if (db) {
      rows = db.prepare(`
        SELECT doc_key, source_type, workspace_id, workspace_name, rel_path, title, mtime_ms, content_plain
        FROM docs_meta
        WHERE source_type IN ('memory', 'episodes')
        ORDER BY mtime_ms DESC
      `).all();
    } else {
      rows = [...this.#memoryDocs.values()]
        .filter((d) => d.sourceType === 'memory' || d.sourceType === 'episodes')
        .sort((a, b) => Number(b.mtimeMs || 0) - Number(a.mtimeMs || 0))
        .map((d) => ({
          doc_key: d.docKey,
          source_type: d.sourceType,
          workspace_id: d.workspaceId,
          workspace_name: d.workspaceName,
          rel_path: d.relPath,
          title: d.title,
          mtime_ms: d.mtimeMs,
          content_plain: d.contentPlain,
        }));
    }

    let maxMemoryMtimeMs = cursor;
    let memoryDeltaCount = 0;
    let episodeDeltaCount = 0;
    const memoryItems = [];
    const episodeItems = [];

    for (const row of rows) {
      const mtimeMs = Number(row.mtime_ms || 0);
      if (mtimeMs > maxMemoryMtimeMs) maxMemoryMtimeMs = mtimeMs;
      if (mtimeMs <= cursor) continue;

      const item = {
        docKey: row.doc_key,
        sourceType: row.source_type,
        workspaceId: row.workspace_id ?? null,
        workspaceName: row.workspace_name ?? null,
        relPath: row.rel_path ?? null,
        title: row.title ?? null,
        mtimeMs,
        updatedAt: mtimeMs > 0 ? new Date(mtimeMs).toISOString() : null,
        contentPlain: row.content_plain ?? '',
      };

      if (row.source_type === 'episodes') {
        episodeDeltaCount += 1;
        if (episodeItems.length < epCap) {
          episodeItems.push(item);
        }
      } else if (row.source_type === 'memory') {
        memoryDeltaCount += 1;
        if (memoryItems.length < memCap) {
          memoryItems.push(item);
        }
      }
    }

    return {
      ok: true,
      sinceIso: cursor > 0 ? new Date(cursor).toISOString() : null,
      memoryDeltaCount,
      episodeDeltaCount,
      maxMemoryMtimeMs,
      memoryItems,
      episodeItems,
    };
  }
}
