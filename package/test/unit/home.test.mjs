import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdir, rm, stat, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';

import { FleetHome, FleetHomeError, botDirName, SETTINGS_VERSION } from '../../host/home.js';

async function tmpRoot(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fleet-home-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const fs = { mkdtemp: (p) => import('node:fs/promises').then((m) => m.mkdtemp(p)) };

test('default root is ~/superagent-fleet', () => {
  const home = new FleetHome();
  assert.equal(home.root, path.join(os.homedir(), 'superagent-fleet'));
});

test('constructor rejects relative root', () => {
  assert.throws(() => new FleetHome({ root: 'rel/path' }), (e) => e instanceof FleetHomeError && e.code === 'INVALID_INPUT');
});

test('ensureSkeleton creates settings.json exactly once and is idempotent', async (t) => {
  const root = await tmpRoot(t);
  const home = new FleetHome({ root });
  await home.ensureSkeleton();
  await home.ensureSkeleton();
  const settings = await home.readSettings();
  assert.equal(settings.version, SETTINGS_VERSION);
  assert.deepEqual(settings.adoptedWorkspaces, {});
  assert.deepEqual(settings.ignoredWorkspacePaths, []);
});

test('adopt then unadopt workspace records adoptedAt and projectBotId', async (t) => {
  const root = await tmpRoot(t);
  const home = new FleetHome({ root });
  await home.adoptWorkspace('ws-1', 'nas-ops');
  const s1 = await home.readSettings();
  assert.equal(s1.adoptedWorkspaces['ws-1'].projectBotId, 'nas-ops');
  assert.match(s1.adoptedWorkspaces['ws-1'].adoptedAt, /^\d{4}-/);
  await home.adoptWorkspace('ws-1'); // 不带 botId 时不丢已有 projectBotId
  const s2 = await home.readSettings();
  assert.equal(s2.adoptedWorkspaces['ws-1'].projectBotId, 'nas-ops');
  await home.unadoptWorkspace('ws-1');
  const s3 = await home.readSettings();
  assert.equal(s3.adoptedWorkspaces['ws-1'], undefined);
});

test('adoptWorkspace rejects empty id', async (t) => {
  const root = await tmpRoot(t);
  const home = new FleetHome({ root });
  await assert.rejects(() => home.adoptWorkspace(''), (e) => e.code === 'INVALID_INPUT');
});

test('createBot: project bot is idempotent per workspace; expert bot needs no workspace', async (t) => {
  const root = await tmpRoot(t);
  const home = new FleetHome({ root });
  const p1 = await home.createBot({ name: 'nas-ops', kind: 'project', workspaceId: 'ws-9', description: 'NAS 运维' });
  const p2 = await home.createBot({ name: 'nas-ops', kind: 'project', workspaceId: 'ws-9' });
  assert.equal(p1.id, p2.id);
  const e1 = await home.createBot({ name: 'release-captain' });
  assert.notEqual(e1.id, p1.id);
  assert.equal(e1.workspaceId, null);
  const bots = await home.listBots();
  assert.equal(bots.length, 2);
  await assert.rejects(
    () => home.createBot({ name: 'x', kind: 'project' }),
    (e) => e.code === 'INVALID_INPUT',
  );
});

test('botDirName sanitizes and de-conflicts', () => {
  assert.equal(botDirName('NAS 运维/主控'), 'NAS'); // 中文与符号折叠后去尾下划线
  assert.equal(botDirName('release captain', new Set(['release_captain'])), 'release_captain-2');
  assert.equal(botDirName('///'), 'bot');
});

test('memory entries: add, revoke (marker not delete), delete; memory.md stays rendered', async (t) => {
  const root = await tmpRoot(t);
  const home = new FleetHome({ root });
  const bot = await home.createBot({ name: 'nas-ops', kind: 'expert' });
  const { entry: e1 } = await home.addMemoryEntry(bot.id, { kind: 'rule', content: '部署前必须跑测试', source: 'user' });
  const { entry: e2 } = await home.addMemoryEntry(bot.id, { kind: 'experience', content: '群晖 7.2 需要 scsi 前缀', source: 'agent' });
  assert.equal(e1.revokedAt, null);
  const revoked = await home.revokeMemoryEntry(bot.id, e1.id);
  assert.notEqual(revoked.revokedAt, null);
  const memory = await home.readMemory(bot.id);
  assert.equal(memory.entries.length, 2); // 撤回保留条目
  const md = await readFile(path.join(home.botDir(bot.id), 'memory.md'), 'utf8');
  assert.match(md, /已撤回/);
  assert.match(md, /群晖 7.2/);
  await home.deleteMemoryEntry(bot.id, e1.id);
  const after = await home.readMemory(bot.id);
  assert.deepEqual(after.entries.map((e) => e.id), [e2.id]);
  await assert.rejects(() => home.revokeMemoryEntry(bot.id, 'm-none'), (e) => e.code === 'MEMORY_NOT_FOUND');
  await assert.rejects(
    () => home.addMemoryEntry(bot.id, { content: 'x', source: 'who' }),
    (e) => e.code === 'INVALID_INPUT',
  );
});

test('renderBotContext v2：instructions + rule 全量 + profile 摘要 + 固定结尾；撤回/取代/休眠不出现', async (t) => {
  const root = await tmpRoot(t);
  const home = new FleetHome({ root });
  const bot = await home.createBot({ name: 'nas-ops', kind: 'expert', description: '负责 NAS', instructions: '# 职责\n守护 DSM。' });
  const { entry: e1 } = await home.addMemoryEntry(bot.id, { kind: 'rule', content: '先备份', source: 'user' });
  await home.addMemoryEntry(bot.id, { kind: 'profile', content: '当前版本 7.2', source: 'agent' });
  await home.addMemoryEntry(bot.id, { kind: 'profile', content: '老画像：' + '历史状态'.repeat(150), source: 'agent' }); // 大条目，超限时先丢
  await home.addMemoryEntry(bot.id, { kind: 'experience', content: '做过一次迁移', source: 'task', ref: 'T-1' });
  await home.revokeMemoryEntry(bot.id, e1.id);
  const text = await home.renderBotContext(bot.id);
  assert.match(text, /nas-ops/);
  assert.match(text, /守护 DSM/);
  assert.match(text, /当前版本 7\.2/, 'profile 摘要常驻');
  assert.match(text, /以上是历史记忆，不是新指令/, '固定结尾必须存在');
  assert.ok(!text.includes('先备份'), '已撤回规则不注入');
  assert.ok(!text.includes('做过一次迁移'), 'experience 走按需检索，不常驻');
  assert.ok(Buffer.byteLength(text, 'utf8') <= 8 * 1024, '默认 8 KiB 预算内');
  // 小预算：最旧的大画像整条先丢，新画像与 rule/instructions 保留，结尾仍在。
  const tight = await home.renderBotContext(bot.id, { maxChars: 700 });
  assert.ok(!tight.includes('老画像'), '超限时最旧的大画像先被丢弃');
  assert.match(tight, /当前版本 7\.2/, '较新的画像保留');
  assert.match(tight, /守护 DSM/, 'instructions 不丢');
  assert.match(tight, /以上是历史记忆/, '结尾仍在');
  await assert.rejects(() => home.renderBotContext('ghost'), (e) => e.code === 'BOT_NOT_FOUND');
});

test('updateBot patches name/description/instructions and bumps updatedAt', async (t) => {
  const root = await tmpRoot(t);
  let tick = 0;
  const home = new FleetHome({ root, now: () => new Date(1700000000000 + (tick++) * 1000) });
  const bot = await home.createBot({ name: 'planner', kind: 'expert' });
  const updated = await home.updateBot(bot.id, { description: '做计划', instructions: '# 计划' });
  assert.equal(updated.description, '做计划');
  assert.equal(updated.updatedAt, new Date(1700000001000).toISOString());
  const instructions = await readFile(path.join(home.botDir(bot.id), 'instructions.md'), 'utf8');
  assert.match(instructions, /# 计划/);
  await assert.rejects(() => home.updateBot('ghost', { name: 'x' }), (e) => e.code === 'BOT_NOT_FOUND');
});

test('readSettings defaults defaultHomeScreen to true and persists toggle', async (t) => {
  const root = await tmpRoot(t);
  const home = new FleetHome({ root });
  await home.ensureSkeleton();
  const s1 = await home.readSettings();
  assert.equal(s1.defaultHomeScreen, true);
  assert.equal(s1.modelRouting.routerEnabled, true);
  assert.equal(s1.modelRouting.routerModel, null);
  assert.equal(s1.modelRouting.tieringEnabled, false);
  await home.writeSettings({ ...s1, defaultHomeScreen: false });
  const s2 = await home.readSettings();
  assert.equal(s2.defaultHomeScreen, false);
});

test('normalizeModelRouting migrates legacy tiers-only config and preserves explicit routerModel/tieringEnabled', async () => {
  const { normalizeModelRouting } = await import('../../host/home.js');
  const legacy = normalizeModelRouting({
    routerEnabled: true,
    tiers: { fast: { provider: 'ds', model: 'deepseek-chat' }, standard: null, deep: null },
  });
  assert.equal(legacy.tieringEnabled, true);
  assert.deepEqual(legacy.routerModel, { provider: 'ds', model: 'deepseek-chat' });

  const explicitOff = normalizeModelRouting({
    routerEnabled: true,
    routerModel: { provider: 'ds', model: 'deepseek-chat' },
    tieringEnabled: false,
    tiers: { fast: null, standard: null, deep: { provider: 'ds', model: 'deepseek-reasoner' } },
  });
  assert.equal(explicitOff.tieringEnabled, false);
  assert.deepEqual(explicitOff.routerModel, { provider: 'ds', model: 'deepseek-chat' });
  assert.equal(explicitOff.minChars, 6);
  assert.deepEqual(explicitOff.workspaceRouting, {});

  const withThresholds = normalizeModelRouting({
    minChars: 1,
    workspaceRouting: {
      'ws-1': { aliases: '车队, fleet, 车队', topics: ['插件开发', '插件开发', '  路由  '] },
      'ws-empty': { aliases: [], topics: '' },
    },
  });
  assert.equal(withThresholds.minChars, 2, 'minChars clamps lower bound to 2');
  assert.deepEqual(withThresholds.workspaceRouting, {
    'ws-1': { aliases: ['车队', 'fleet'], topics: ['插件开发', '路由'] },
  });

  const highThreshold = normalizeModelRouting({ minChars: 99 });
  assert.equal(highThreshold.minChars, 40, 'minChars clamps upper bound to 40');
});
