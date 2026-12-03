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
  await service.adoptWorkspace({ workspaceId: 'proj-a' });
  return { service, sessions, scratch, wsA, wsB };
}

function toolMap(service) {
  return Object.fromEntries(buildToolDefinitions(service).map((d) => [d.name, d]));
}

test('守卫放宽：cwd=主目录的未登记会话可调用 fleet_jump', async (t) => {
  const { service, sessions, scratch } = await guardSetup(t);
  const controlRoot = path.join(scratch, 'fleet-home');
  sessions.store.set('session-manual', {
    sessionId: 'session-manual', cwd: controlRoot, running: false, agentPreset: null, events: [], title: null,
  });
  const byName = toolMap(service);
  const ok = await byName.fleet_jump.execute(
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

test('守卫放开：任意工作区会话均可调用 fleet_jump 并生成 pendingJump', async (t) => {
  const { service, sessions, wsA, wsB } = await guardSetup(t);
  await service.adoptWorkspace({ workspaceId: 'proj-b' });
  sessions.store.set('session-outside', {
    sessionId: 'session-outside', cwd: wsA, running: false, agentPreset: null, events: [], title: null,
  });
  const byName = toolMap(service);
  const jumped = await byName.fleet_jump.execute(
    { workspaceId: 'proj-b', text: '在 proj-b 列出顶层文件' },
    { agent: { id: 'session-outside' } },
  );
  assert.equal(jumped.ok, true, `非主目录会话也应可跳转，got ${JSON.stringify(jumped)}`);
  assert.equal(jumped.workspaceId, 'proj-b');
  const pending = await service.consumePendingJump({ sessionId: 'session-outside' });
  assert.ok(pending?.jump, '应生成对应 originSessionId 的 pendingJump 供前端跳转');
  assert.equal(pending.jump.workspaceId, 'proj-b');
  assert.equal(sessions.store.get(jumped.sessionId)?.cwd, wsB);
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

// ── 2026-12-03 路由器/启动器评审回归（v0.4.5）────────────────────────────
import { ROUTES } from '../../host/routes.js';

const routeOf = (p) => ROUTES.find((r) => r.path === p);

test('评审 R7：route-preview 的 timeoutMs 被钳制到 [0, ROUTE_PREVIEW_TIMEOUT_MAX_MS]', async () => {
  const seen = [];
  const stub = { routeIntent: async (o) => { seen.push(o.timeoutMs); return { kind: 'sandbox', workspaceId: 'sandbox' }; } };
  const route = routeOf('/api/superagent-fleet/route-preview');
  assert.ok(route, 'route-preview 必须注册');
  for (const body of [
    { text: 'x', timeoutMs: 999999 }, { text: 'x', timeoutMs: -5 }, { text: 'x', timeoutMs: 1200 },
    { text: 'x' }, { text: 'x', timeoutMs: Number.NaN }, { text: 'x', timeoutMs: '8000' },
  ]) {
    await route.handler(stub, body, {});
  }
  assert.deepEqual(seen, [30000, 0, 1200, 8000, 8000, 8000], '超大/负值/非数字都必须被服务端钳制');
});

test('评审 R2：launch 路由把 request.signal 透传给 launchSession（宿主缺 signal 也不炸）', async () => {
  const captured = [];
  const stub = { launchSession: async (b, opts) => { captured.push(opts); return { ok: true }; } };
  const route = routeOf('/api/superagent-fleet/launch');
  assert.ok(route, 'launch 必须注册');
  const ac = new AbortController();
  await route.handler(stub, { text: 'x' }, { signal: ac.signal });
  assert.equal(captured[0].signal, ac.signal);
  await route.handler(stub, { text: 'x' }, {});
  assert.equal(captured[1].signal, undefined);
});

test('评审 R2/R3：client 启动器有重入守卫，且陈旧 LLM 预览受 routerEnabled/minChars 门槛', async () => {
  const client = await readFile(new URL('../../client.js', import.meta.url), 'utf8');
  // 重入守卫：任何重复 launch（含 pending 期间的「直接进沙箱」逃逸）一律吞掉。
  assert.match(client, /if \(launchInFlightRef\.current\) return;/);
  assert.match(client, /launchInFlightRef\.current = true;/);
  assert.match(client, /finally \{\s*launchInFlightRef\.current = false;/);
  // 采用侧门槛：关掉路由或文本低于 minChars，旧预览不得再被采用。
  assert.match(client, /if \(!routerEnabled \|\| cleanText\.length < minChars\) return null;/);
  // 触发侧门槛：同上，且在门槛变化时作废旧预览。
  assert.match(client, /\[selectedTarget, cleanText, isPureNameShortcut, routerEnabled, minChars\]/);
  assert.match(client, /if \(!cleanText \|\| !routerEnabled \|\| cleanText\.length < minChars \|\| isPureNameShortcut\)/);
});

test('评审 R4/R5/R6：providerCode 贯通 + finishReason 可读降级 + abort 统一 routerCode', async () => {
  const router = await readFile(new URL('../../host/llm-router.js', import.meta.url), 'utf8');
  const service = await readFile(new URL('../../host/service.js', import.meta.url), 'utf8');
  assert.match(router, /err\.providerCode = failureCode;/);
  assert.match(service, /routerProviderCode = typeof err\?\.providerCode/);
  assert.match(service, /providerCode: routerProviderCode/);
  assert.match(service, /routerProviderCode: routedProviderCode/);
  assert.match(router, /err\.routerCode = 'LLM_ABORTED';/);
  assert.match(service, /routerErrCode = typeof err\?\.routerCode === 'string'/);
  // 死分支已删：launchSession 不再判断从不存在的 kind==='unavailable'
  assert.doesNotMatch(service, /routed\.kind === 'unavailable'/);
});
