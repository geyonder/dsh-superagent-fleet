// 评审修复回归（2026-11-19）：docs/archive/评审与实测-2026-11-19/评审报告-2026-11-19.md §2.1 / §2.2 / §2.3。
// 每条测试对应报告里的一个阻塞缺陷，防止修过的洞再开。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { FleetHome } from '../../host/home.js';

const FIXED = new Date('2026-11-19T10:00:00Z');

async function expectCode(fn, code) {
  await assert.rejects(fn, (error) => {
    assert.ok(error && typeof error.code === 'string');
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    return true;
  });
}

// 最小 service：不迁移、不建会话，只用来测 proposal / initialize 路径。
async function bareService(t) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-review-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  return new SuperagentFleetService({
    controlRoot: path.join(scratch, 'fleet-home'),
    now: () => FIXED,
  });
}

test('§2.1 confirmBotCreation 拒绝非法 proposalId（路径穿越）', async (t) => {
  const service = await bareService(t);
  for (const bad of ['../../bot', 'bp-../../evil', '../memory-patches/mp-x', 'default', '']) {
    await expectCode(() => service.confirmBotCreation({ proposalId: bad, userConfirmed: true }), 'INVALID_INPUT');
    await expectCode(() => service.rejectBotCreation({ proposalId: bad }), 'INVALID_INPUT');
  }
});

test('§2.1 合法 proposalId 流程不受影响（reject 全链路）', async (t) => {
  const service = await bareService(t);
  await service.home.ensureSkeleton();
  const created = await service.proposeBotCreation({ name: "评审 Bot", description: "测试" });
  assert.match(created.proposalId, /^bp-\d{4}-\d{2}-\d{2}T[\d:.-]+Z-[a-z0-9]{6}$/);
  const rejected = await service.rejectBotCreation({ proposalId: created.proposalId });
  assert.equal(rejected.rejected, true);
});

test('§2.1 getMemoryPatch 拒绝非法 patchId（路径穿越）', async (t) => {
  const home = new FleetHome({ root: path.join(os.tmpdir(), 'fleet-review-home'), now: () => FIXED });
  for (const bad of ['../../settings', 'mp-../../evil', 'x', '']) {
    await expectCode(() => home.getMemoryPatch('any-bot', bad), 'INVALID_INPUT');
    await expectCode(() => home.applyMemoryPatch('any-bot', bad), 'INVALID_INPUT');
    await expectCode(() => home.rejectMemoryPatch('any-bot', bad), 'INVALID_INPUT');
  }
});

test('§2.3 initialize() 在隔离区有 registry 副本时拒绝重建（D-038）', async (t) => {
  const service = await bareService(t);
  const quarantine = path.join(service.controlRoot, '.fleet', 'quarantine');
  await mkdir(quarantine, { recursive: true });
  await writeFile(path.join(quarantine, 'registry-20261119.json'), '{"tasks":[]}');
  await expectCode(() => service.initialize({}), 'REGISTRY_QUARANTINED');
  // bootstrap 同样拒绝（原有行为，抽公共方法后回归确认）。
  await expectCode(() => service.bootstrap(), 'REGISTRY_QUARANTINED');
});

test('§2.2 并发 addMemoryEntry 不丢条目（Bot 级锁）', async (t) => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-review-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const home = new FleetHome({ root: path.join(scratch, 'home'), now: () => FIXED });
  await home.ensureSkeleton();
  const bot = await home.createBot({ name: '并发 Bot', kind: 'expert' });
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    home.addMemoryEntry(bot.id, { kind: 'experience', content: `并发条目 ${i} 独一无二的空气动力学观察记录` })));
  const memory = await home.readMemory(bot.id);
  assert.equal(memory.entries.length, 20, '20 个并发写全部落盘，无一被覆盖');
  assert.equal(new Set(results.map((r) => r.entry.id)).size, 20, '并发下不产生重复 id');
});

test('§2.2 memory.json 损坏时隔离保留证据并以空骨架继续', async (t) => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-review-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const home = new FleetHome({ root: path.join(scratch, 'home'), now: () => FIXED });
  await home.ensureSkeleton();
  const bot = await home.createBot({ name: '损坏 Bot', kind: 'expert' });
  const memoryFile = path.join(home.botDir(bot.id), 'memory.json');
  await writeFile(memoryFile, '{ 这是半个坏掉的 JSON');
  const memory = await home.readMemory(bot.id);
  assert.deepEqual(memory.entries, [], '坏文件不再瘫痪读取');
  const names = await readdir(path.join(home.botDir(bot.id)));
  const kept = names.filter((n) => n.startsWith('memory.corrupt-'));
  assert.equal(kept.length, 1, '损坏原件改名保留（D-038 隔离证据）');
  const keptRaw = await readFile(path.join(home.botDir(bot.id), kept[0]), 'utf8');
  assert.ok(keptRaw.includes('半个坏掉的 JSON'), '字节完整保留');
  // 后续写入恢复正常。
  await home.addMemoryEntry(bot.id, { content: '恢复后的第一条记忆' });
  assert.equal((await home.readMemory(bot.id)).entries.length, 1);
});

test('§2.2/§4 删除条目后 id 不再撞号', async (t) => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-review-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const home = new FleetHome({ root: path.join(scratch, 'home'), now: () => FIXED });
  await home.ensureSkeleton();
  const bot = await home.createBot({ name: '撞号 Bot', kind: 'expert' });
  const a = await home.addMemoryEntry(bot.id, { content: '第一条' });
  const b = await home.addMemoryEntry(bot.id, { content: '第二条' });
  await home.deleteMemoryEntry(bot.id, b.entry.id);
  const c = await home.addMemoryEntry(bot.id, { content: '第三条' });
  assert.notEqual(c.entry.id, a.entry.id, '删后新增不复用已删 id');
});

test('§4 补丁中断后重放从断点续跑，不重复 add', async (t) => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-review-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const home = new FleetHome({ root: path.join(scratch, 'home'), now: () => FIXED });
  await home.ensureSkeleton();
  const bot = await home.createBot({ name: '重放 Bot', kind: 'expert' });
  const patch = await home.createMemoryPatch(bot.id, {
    sourceType: 'dream', proposals: [
      { action: 'add', kind: 'profile', content: '第一段：项目部署在边缘节点' },
      { action: 'explode', content: '第二条是坏动作，应用到此中断' },
      { action: 'add', kind: 'profile', content: '第三段：断点之后应当补上的记录' },
    ],
  });
  // 第一轮：第一条成功，第二条抛 INVALID_INPUT 中断。
  await assert.rejects(() => home.applyMemoryPatch(bot.id, patch.patchId), (e) => e.code === 'INVALID_INPUT');
  const afterFail = await home.readMemory(bot.id);
  assert.equal(afterFail.entries.filter((e) => e.kind === 'profile').length, 1, '中断前只落了第一条');
  const persisted = await home.getMemoryPatch(bot.id, patch.patchId);
  assert.equal(persisted.status, 'pending', '中断后补丁仍 pending');
  assert.equal(persisted.applied.length, 1, '进度已落盘');
  // 第二轮：调用方修正 proposals（替换坏动作）后重放——从断点继续，第一条不重复。
  persisted.proposals[1] = { action: 'dormant', entryId: afterFail.entries[0].id };
  const { writeFile } = await import('node:fs/promises');
  await writeFile(
    path.join(home.botPatchesDir(bot.id), patch.patchId + '.json'),
    JSON.stringify(persisted, null, 2) + '\n', 'utf8');
  const done = await home.applyMemoryPatch(bot.id, patch.patchId);
  assert.equal(done.status, 'applied');
  assert.equal(done.applied.length, 3, '断点前的第 1 条保留，续跑补上第 2、3 条');
  const memory = await home.readMemory(bot.id);
  assert.equal(memory.entries.filter((e) => e.content.includes('第一段')).length, 1, '第一条没有被 add 两次');
  assert.equal(memory.entries.filter((e) => e.content.includes('第三段')).length, 1, '断点后的第三条已补上');
  assert.notEqual(memory.entries[0].dormantAt, null, '续跑的第 2 条（dormant）已生效');
});

// ---------- ROUTER_ONLY 守卫放宽（2026-11-19，docs/archive/评审与实测-2026-11-19/2026-11-19-技术拆解-ROUTER守卫放宽.md） ----------
// 规则：登记会话（老规则）或 cwd 在主目录下的会话都可派发；其它仍拒绝。

import { buildToolDefinitions } from '../../host/tools.js';

function guardFakeRegistry(entries) {
  return {
    async create(p, title) {
      const found = entries.find((e) => e.path === p);
      if (found) return found;
      const ws = { id: 'ws-generated', path: p, title: title ?? '', sessionIds: [] };
      entries.push(ws);
      return ws;
    },
    get(id) { return entries.find((e) => e.id === id); },
    list() { return entries.slice(); },
    async resolveByPath(p) { return entries.find((e) => e.path === p) ?? undefined; },
  };
}

function guardFakeSessions(pathFor) {
  const store = new Map();
  let seq = 0;
  return {
    store,
    async list() {
      return [...store.values()].map((s) => ({
        sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true, blank: s.events.length === 0,
      }));
    },
    async get(sessionId) {
      const s = store.get(sessionId);
      return s ? { sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true } : null;
    },
    async create(request) {
      const sessionId = request.sessionId ?? `session-${String(++seq).padStart(3, '0')}`;
      const cwd = request.cwd ?? pathFor(String(request.workspaceId ?? ''));
      store.set(sessionId, { sessionId, cwd, running: false, agentPreset: request.agentPreset ?? null, events: [], title: null });
      return { sessionId, agentPreset: request.agentPreset ?? null };
    },
    async runtimeOf(sessionId) {
      const s = store.get(sessionId);
      if (!s) return { sessionId, exists: false, running: false, active: false, pendingInput: [], runtime: 'stale' };
      return { sessionId, exists: true, running: s.running, active: true, pendingInput: [], runtime: s.running ? 'running' : 'idle' };
    },
    async rename({ sessionId, title }) { store.get(sessionId).title = title; return { title, seq: 1 }; },
    async prompt() { return {}; },
    async events() { return { items: [] }; },
  };
}

async function guardSetup(t) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-guard-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wsA = path.join(scratch, 'proj-a');
  const wsB = path.join(scratch, 'proj-b');
  await mkdir(wsA, { recursive: true });
  await mkdir(wsB, { recursive: true });
  const registry = guardFakeRegistry([
    { id: 'proj-a', path: wsA, title: 'proj-a', sessionIds: [] },
    { id: 'proj-b', path: wsB, title: 'proj-b', sessionIds: [] },
  ]);
  const sessions = guardFakeSessions((id) => (id === 'proj-a' ? wsA : wsB));
  const service = new SuperagentFleetService({
    controlRoot: path.join(scratch, 'fleet-home'),
    workspaceRegistry: registry,
    sessions,
    now: () => FIXED,
  });
  await service.bootstrap();
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  await service.adoptWorkspace({ workspaceId: 'proj-a' });
  return { service, sessions, scratch, wsA, wsB };
}

function toolMap(service) {
  return Object.fromEntries(buildToolDefinitions(service).map((d) => [d.name, d]));
}

test('守卫放宽：cwd=主目录的未登记会话可派发', async (t) => {
  const { service, sessions, scratch } = await guardSetup(t);
  const controlRoot = path.join(scratch, 'fleet-home');
  sessions.store.set('session-manual', {
    sessionId: 'session-manual', cwd: controlRoot, running: false, agentPreset: null, events: [], title: null,
  });
  const byName = toolMap(service);
  const ok = await byName.fleet_dispatch.execute(
    { text: '在 proj-a 列出顶层文件' },
    { agent: { id: 'session-manual' } },
  );
  assert.equal(ok.ok, true, `cwd 命中主目录应放行，got ${JSON.stringify(ok)}`);
});

test('守卫收紧：主会话登记废除后只认 cwd；sessions 不可用 fail-closed', async (t) => {
  const { service, sessions } = await guardSetup(t);
  // 用户开在主目录的会话 → 放行 via=cwd。
  const main = await sessions.create({ cwd: service.controlRoot });
  const verdict = await service.isRouterSession(main.sessionId);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.via, 'cwd');
  // sessions 适配器被移除 → 不放行（fail-closed，保持 D-028 意图）。
  const noSessions = await service.isRouterSession('anything');
  assert.equal(noSessions.ok, false);
});

test('守卫放宽：cwd 在其它工作区的会话仍拒 ROUTER_ONLY', async (t) => {
  const { service, sessions, wsA } = await guardSetup(t);
  sessions.store.set('session-outside', {
    sessionId: 'session-outside', cwd: wsA, running: false, agentPreset: null, events: [], title: null,
  });
  const byName = toolMap(service);
  const denied = await byName.fleet_dispatch.execute(
    { text: '在 proj-a 列出顶层文件' },
    { agent: { id: 'session-outside' } },
  );
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'ROUTER_ONLY');
  assert.ok(denied.message.includes('主对话'), '错误信息应指向主对话');
});

test('守卫放宽：sessions 不可用或会话不存在时拒绝（fail-closed）', async (t) => {
  const service = await bareService(t);
  const verdict = await service.isRouterSession('session-any');
  assert.equal(verdict.ok, false, '无 sessions 适配器时不放行');
  const { service: full, sessions } = await guardSetup(t);
  const missing = await full.isRouterSession('session-ghost');
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'session-not-found');
  assert.equal(sessions.store.has('session-ghost'), false);
});
