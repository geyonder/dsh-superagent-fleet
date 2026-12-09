import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { BrainIndex } from '../../host/brain-index.js';

test('BrainIndex：SQLite FTS5 中英文检索、敏感文件排除、脱敏与删库重建', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-brain-unit-'));
  const controlRoot = path.join(root, 'control');
  const globalMemoryRoot = path.join(controlRoot, 'global-memory');
  const wsDir = path.join(root, 'proj-alpha');
  const botDir = path.join(globalMemoryRoot, 'experts', 'sec');
  await mkdir(path.join(wsDir, '.memory', 'episodes'), { recursive: true });
  await mkdir(botDir, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeFile(path.join(globalMemoryRoot, 'ME.md'), '# ME\n- 偏好：默认先走只读探路 Scout Mode\n', 'utf8');
  await writeFile(path.join(wsDir, '.memory', 'NOW.md'), '# NOW\n- 当前推进 sqlite FTS5 检索引擎与跨仓联动\n', 'utf8');
  await writeFile(path.join(wsDir, '.memory', 'episodes', '2026-12-09-cold.md'), 'episode_secret_only_marker_999', 'utf8');
  await writeFile(path.join(botDir, 'AGENTS.md'), '# 安全专家\n专注审计 SQLite 注入与凭证隔离\n', 'utf8');
  await writeFile(path.join(botDir, '.env'), 'SECRET=should_not_be_indexed', 'utf8');

  const idx = new BrainIndex({ controlRoot });
  const res = await idx.reindex({
    globalMemoryRoot,
    workspaces: [{ id: 'ws-alpha', title: 'proj-alpha', path: wsDir, adopted: true, projectBotId: null }],
    bots: [{ id: 'sec-1', name: '安全专家', kind: 'expert' }],
    resolveBotDir: async () => botDir,
    redactText: async (s) => s.replace(/审计/g, '核查'),
  });
  assert.equal(res.ok, true);
  assert.equal(res.docCount, 3); // ME.md + NOW.md + AGENTS.md

  const ftsHit = await idx.search('FTS5');
  assert.equal(ftsHit.backend, 'fts5');
  assert.equal(ftsHit.results.length, 1);
  assert.equal(ftsHit.results[0].workspaceId, 'ws-alpha');

  const zhHit = await idx.search('只读探路');
  assert.equal(zhHit.results.length, 1);
  assert.equal(zhHit.results[0].kind, 'me');

  const redactedHit = await idx.search('核查');
  assert.equal(redactedHit.results.length, 1);
  assert.equal(redactedHit.results[0].botId, 'sec-1');

  // episodes 与敏感文件不得被索引
  const epMiss = await idx.search('episode_secret_only_marker_999');
  assert.equal(epMiss.results.length, 0);
  const envMiss = await idx.search('should_not_be_indexed');
  assert.equal(envMiss.results.length, 0);

  // 删库后可完整重建
  await rm(idx.dbPath, { force: true });
  const beforeRebuild = await idx.status();
  assert.equal(beforeRebuild.exists, false);
  await idx.reindex({
    globalMemoryRoot,
    workspaces: [{ id: 'ws-alpha', title: 'proj-alpha', path: wsDir, adopted: true }],
    bots: [],
  });
  const afterRebuild = await idx.status();
  assert.equal(afterRebuild.exists, true);
  assert.equal(afterRebuild.docCount, 2);
});
