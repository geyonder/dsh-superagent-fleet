// 第三阶段 M2 集成测试：记忆 v2 迁移、三个写入口、做梦提案、衰减去重、按需检索。
// 契约来源：docs/archive/phase3/第三阶段技术方案.md 第 2-6 节、第 14 节测试计划。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService, detectExternalActions } from '../../host/service.js';
import { buildToolDefinitions } from '../../host/tools.js';
import { FleetHome, memorySimilarity, MEMORY_VERSION } from '../../host/home.js';
import { buildRouteTable } from '../../host/routes.js';

const FIXED = new Date('2026-11-19T10:00:00Z');

async function expectCode(fn, code) {
  await assert.rejects(fn, (error) => {
    assert.ok(error && typeof error.code === 'string');
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    return true;
  });
}

function fakeRegistry(entries) {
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

function fakeSessions({ pathFor = () => '/tmp/x', failPrompt = false, autoIdleMs = 0 } = {}) {
  const store = new Map();
  let seq = 0;
  const calls = { created: [], renamed: [], prompts: [], eventsReads: 0 };
  return {
    calls, store,
    async list() { return [...store.values()].map((s) => ({ sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true, blank: s.events.length === 0 })); },
    async get(sessionId) { const s = store.get(sessionId); return s ? { sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true } : null; },
    async runtimeOf(sessionId) {
      const s = store.get(sessionId);
      if (!s) return { sessionId, exists: false, running: false, active: false, pendingInput: [], runtime: 'stale' };
      return { sessionId, exists: true, running: s.running, active: true, pendingInput: [], runtime: s.running ? 'running' : 'idle' };
    },
    async create(request) {
      const sessionId = request.sessionId ?? `session-${String(++seq).padStart(3, '0')}`;
      store.set(sessionId, { sessionId, cwd: request.cwd ?? pathFor(String(request.workspaceId ?? '')), running: false, events: [], title: null });
      calls.created.push(request);
      return { sessionId, agentPreset: request.agentPreset ?? null };
    },
    async rename({ sessionId, title }) { store.get(sessionId).title = title; calls.renamed.push({ sessionId, title }); return { title, seq: 1 }; },
    async prompt({ sessionId, requestId, mode, text }) {
      if (failPrompt) throw Object.assign(new Error('prompt refused'), { code: 'PROMPT_REFUSED' });
      const s = store.get(sessionId);
      s.events.push({ event: { seq: s.events.length + 1, type: 'user/message', data: { source: { rpcId: requestId }, content: [{ type: 'text', text }] } } });
      s.running = true;
      if (autoIdleMs > 0) setTimeout(() => { s.running = false; }, autoIdleMs);
      calls.prompts.push({ sessionId, requestId, mode, text });
      return { accepted: true };
    },
    async events({ sessionId }) { calls.eventsReads += 1; return { records: store.get(sessionId)?.events ?? [], hasMore: false }; },
    async isIdle(sessionId) { return !store.get(sessionId)?.running; },
    // handoff #createTarget 需要 isBlankSession（蓝图 5.3）
    async isBlankSession(sessionId) {
      const records = store.get(sessionId)?.events ?? [];
      return !records.some((r) => r.event?.type === 'turn/start');
    },
    say(sessionId, text) {
      const s = store.get(sessionId);
      s.events.push({ event: { seq: s.events.length + 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } } });
    },
  };
}

async function setup(t, { entries } = {}) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-m2-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wsA = path.join(scratch, 'proj-a');
  await mkdir(wsA, { recursive: true });
  const registry = fakeRegistry(entries ?? [
    { id: 'proj-a', path: wsA, title: 'proj-a', sessionIds: [] },
  ]);
  const sessions = fakeSessions({ pathFor: () => wsA });
  const service = new SuperagentFleetService({
    controlRoot: path.join(scratch, 'fleet-home'),
    workspaceRegistry: registry,
    sessions,
    now: () => FIXED,
  });
  await service.bootstrap();
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  await service.adoptWorkspace({ workspaceId: 'proj-a' });
  return { service, sessions, wsA, scratch };
}

// ---------- P3-1：v1 → v2 迁移 ----------

test('v1→v2 迁移：措辞判读四类、source=legacy、备份生成、幂等', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fleet-mig-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = new FleetHome({ root, now: () => FIXED });
  const bot = await home.createBot({ name: '迁移 Bot', kind: 'expert' });
  const v1 = {
    version: 1,
    entries: [
      { id: 'm-1', kind: 'fact', content: '发布前必须二次比对', source: 'user', createdAt: '2026-10-01T00:00:00.000Z', revokedAt: null },
      { id: 'm-2', kind: 'fact', content: '部署服务器是 192.168.1.10', source: 'agent', createdAt: '2026-10-02T00:00:00.000Z', revokedAt: null },
      { id: 'm-3', kind: 'fact', content: '做过一次端口迁移', source: 'agent', createdAt: '2026-10-03T00:00:00.000Z', revokedAt: null },
    ],
  };
  await writeFile(path.join(home.botDir(bot.id), 'memory.json'), JSON.stringify(v1, null, 2), 'utf8');
  const memory = await home.readMemory(bot.id);
  assert.equal(memory.version, MEMORY_VERSION);
  assert.deepEqual(memory.entries.map((e) => e.kind), ['rule', 'profile', 'experience']);
  assert.ok(memory.entries.every((e) => e.source.type === 'legacy' && e.mode === 'evidence'));
  assert.ok(memory.entries.every((e) => typeof e.importance === 'number' && e.lastUsedAt));
  assert.ok(existsSync(path.join(home.botDir(bot.id), 'memory.v1.json.bak')), '迁移前必须备份 v1');
  // 幂等：再次读取不再变化
  const again = await home.readMemory(bot.id);
  assert.equal(again.version, MEMORY_VERSION);
  assert.equal(again.entries.length, 3);
  const md = await readFile(path.join(home.botDir(bot.id), 'memory.md'), 'utf8');
  assert.match(md, /legacy/);
});

// ---------- P3-2：三个写入口 ----------

test('显式教条：profile/experience 直接写入；rule/belief 生成待确认提案', async (t) => {
  const { service } = await setup(t);
  const bot = (await service.createFleetBot({ name: '部署助手', kind: 'expert', description: 'd' })).bot;

  const profile = await service.teachFleetMemory({ botId: bot.id, kind: 'profile', content: '部署目标是 Synology DSM 7.2' });
  assert.equal(profile.written, true);
  assert.equal(profile.entry.source.type, 'user');

  const rule = await service.teachFleetMemory({ botId: bot.id, kind: 'rule', content: '发布前必须二次比对版本号' });
  assert.equal(rule.needsConfirmation, true);
  assert.ok(rule.patchId);

  const pending = await service.listFleetMemoryPatches({ botId: bot.id, status: 'pending' });
  assert.equal(pending.patches.length, 1);
  assert.equal(pending.patches[0].proposals[0].kind, 'rule');

  // 确认提案 → rule 落盘，来源 user
  const applied = await service.applyFleetMemoryPatch({ botId: bot.id, patchId: rule.patchId, userConfirmed: true });
  assert.equal(applied.ok, true);
  const memory = await service.getFleetBotMemory({ botId: bot.id });
  const ruleEntry = memory.memory.entries.find((e) => e.content.includes('二次比对'));
  assert.ok(ruleEntry);
  assert.equal(ruleEntry.source.type, 'user');
  // 确认必须显式：缺 userConfirmed 拒绝
  const rule2 = await service.teachFleetMemory({ botId: bot.id, kind: 'belief', content: '夜间发布风险更低' });
  await expectCode(() => service.applyFleetMemoryPatch({ botId: bot.id, patchId: rule2.patchId }), 'CONFIRMATION_REQUIRED');
  await service.rejectFleetMemoryPatch({ botId: bot.id, patchId: rule2.patchId });
  const after = await service.listFleetMemoryPatches({ botId: bot.id, status: 'pending' });
  assert.equal(after.patches.length, 0);
});

test('结单提炼：自动 experience（来源=task）+ memoryHint 引导模型提案', async (t) => {
  const { service, sessions } = await setup(t);
  const router = await sessions.create({ cwd: service.controlRoot });
  const tools = buildToolDefinitions(service);
  const byName = Object.fromEntries(tools.map((d) => [d.name, d]));
  const dispatched = await byName.fleet_dispatch.execute(
    { text: '清理构建脚本' },
    { agent: { id: router.sessionId } },
  );
  sessions.store.get(dispatched.sessionId).running = false;
  const detail = await service.getTaskDetail(dispatched.taskId);
  const plan = await service.getPlan(dispatched.taskId);
  const filled = plan.text
    .replace('- [ ] `（验证命令）`｜退出状态：（待填）｜输出摘要：（待填）', '- [x] `npm test`｜退出状态：0｜输出摘要：通过')
    .replace('- [ ] 本次无架构或接口变更', '- [x] 本次无架构或接口变更');
  await service.updatePlan({ taskId: dispatched.taskId, text: filled, expectedRevision: detail.revision, expectedPlanHash: plan.planHash });
  const finished = await byName.fleet_finish.execute(
    { task_id: dispatched.taskId, conclusion: '构建脚本已清理' },
    { agent: { id: router.sessionId } },
  );
  assert.equal(finished.ok, true);
  // 2026-11-22 UX 模块五：结单不再机械塞「完成任务 T-xxx」流水账——改为 memoryHint
  // 引导模型按语义判断是否值得沉淀。
  assert.equal(finished.memoryEntryId, undefined, '不再自动写经验流水账');
  assert.match(finished.memoryHint, /fleet_memory_teach/);
  assert.match(finished.memoryHint, /一次性常规操作或普通问答，无需写入记忆/);
  const projBot = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'proj-a').projectBotId;
  const memory = await service.getFleetBotMemory({ botId: projBot });
  assert.ok(!memory.memory.entries.some((e) => e.content.includes(`完成任务 ${dispatched.taskId}`)),
    '结单流水账不进记忆');

  // 模型按 hint 走 teach：belief → 待确认提案
  const teach = await byName.fleet_memory_teach.execute(
    { botId: projBot, kind: 'belief', content: '构建脚本清理后测试更稳定', ref: dispatched.taskId },
    { agent: { id: router.sessionId } },
  );
  assert.equal(teach.needsConfirmation, true);
  // 非主对话调 teach 被拒
  const denied = await byName.fleet_memory_teach.execute(
    { botId: projBot, kind: 'profile', content: 'x' },
    { agent: { id: 'session-other' } },
  );
  assert.equal(denied.code, 'ROUTER_ONLY');
});

test('交接增量：handoffFreeze 后项目 Bot 得到一条 handoff 来源的经验', async (t) => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-m2-ho-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wsA = path.join(scratch, 'proj-a');
  await mkdir(wsA, { recursive: true });
  const registry = fakeRegistry([{ id: 'proj-a', path: wsA, title: 'proj-a', sessionIds: [] }]);
  // prepare 的写回提示会把会话置忙；autoIdleMs 让假会话稍后自动空闲，模拟真实写回完成。
  const sessions = fakeSessions({ pathFor: () => wsA, autoIdleMs: 800 });
  const service = new SuperagentFleetService({
    controlRoot: path.join(scratch, 'fleet-home'),
    workspaceRegistry: registry,
    sessions,
    now: () => FIXED,
  });
  await service.bootstrap();
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  await service.adoptWorkspace({ workspaceId: 'proj-a' });
  await sessions.create({ cwd: service.controlRoot });
  const r = await service.dispatchFromRouter({ text: '做一个要交接的活' });
  const handoff = await service.autoHandoff({ taskId: r.taskId, userConfirmed: true, idleTimeoutMs: 60000 });
  assert.equal(handoff.status, 'completed');
  const projBot = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'proj-a').projectBotId;
  const memory = await service.getFleetBotMemory({ botId: projBot });
  const increments = memory.memory.entries.filter((e) => e.source.type === 'handoff');
  assert.equal(increments.length, 1, '交接增量恰好一条');
  assert.equal(increments[0].source.ref, r.taskId);
  assert.match(increments[0].content, /会话交接/);
});

// ---------- P3-4：衰减与去重 ----------

test('去重提示：同 kind 相近内容返回 duplicateOf；不同 kind 不算重', async (t) => {
  const { service } = await setup(t);
  const bot = (await service.createFleetBot({ name: '去重 Bot', kind: 'expert' })).bot;
  const first = await service.addFleetMemory({ botId: bot.id, kind: 'profile', content: '部署都走翼龙面板，账号 ops' });
  assert.equal(first.duplicateOf, null);
  const dupe = await service.addFleetMemory({ botId: bot.id, kind: 'profile', content: '部署都走翼龙面板,账号 ops' });
  assert.ok(dupe.duplicateOf, '近似内容必须提示重复');
  assert.equal(dupe.duplicateOf.id, first.entry.id);
  const other = await service.addFleetMemory({ botId: bot.id, kind: 'rule', content: '部署都走翼龙面板，账号 ops' });
  assert.equal(other.duplicateOf, null, '不同 kind 不算重复');
  assert.ok(memorySimilarity('部署都走翼龙面板，账号 ops', '部署都走翼龙面板,账号 ops') >= 0.92);
});

test('休眠：低重要度且超 90 天未用 → dormant；检索命中解除', async (t) => {
  const { service } = await setup(t);
  const bot = (await service.createFleetBot({ name: '休眠 Bot', kind: 'expert' })).bot;
  const { entry } = await service.addFleetMemory({
    botId: bot.id, kind: 'experience', importance: 0.2,
    content: '很久没用的一条记录', source: 'task', ref: 'T-old',
  });
  // 手工把 lastUsedAt 拨回 100 天前
  const file = path.join(service.home.botDir(bot.id), 'memory.json');
  const raw = JSON.parse(await readFile(file, 'utf8'));
  raw.entries[0].lastUsedAt = '2026-08-01T00:00:00.000Z';
  await writeFile(file, JSON.stringify(raw, null, 2), 'utf8');
  const dormantIds = await service.home.sweepMemory(bot.id);
  assert.deepEqual(dormantIds, [entry.id]);
  // 休眠不注入：renderBotContext 不含它（experience 本就不注入）；检索仍可命中
  const hit = await service.searchFleetMemory({ botId: bot.id, query: '很久没用' });
  assert.equal(hit.results.length, 1);
  const memory = await service.getFleetBotMemory({ botId: bot.id });
  assert.equal(memory.memory.entries.find((e) => e.id === entry.id).dormantAt, null, '命中解除休眠');
});

// ---------- P3-3：做梦 ----------

test('做梦：合并重复 → 提案；确认后旧条目 supersededBy 指向新条目', async (t) => {
  const { service } = await setup(t);
  const bot = (await service.createFleetBot({ name: '做梦 Bot', kind: 'expert' })).bot;
  await service.addFleetMemory({ botId: bot.id, kind: 'profile', content: '部署服务器是 192.168.1.10' });
  await service.addFleetMemory({ botId: bot.id, kind: 'profile', content: '部署服务器是192.168.1.10（主）' });
  await service.addFleetMemory({ botId: bot.id, kind: 'rule', content: '发布前必须二次比对' });
  const dream = await service.dreamFleetBot({ botId: bot.id });
  assert.ok(dream.patchId, '发现重复时必须产出提案');
  assert.ok(dream.proposalCount >= 1);
  const pending = await service.listFleetMemoryPatches({ botId: bot.id, status: 'pending' });
  const merge = pending.patches[0].proposals.find((p) => p.action === 'add' && (p.supersedeIds?.length ?? 0) >= 2);
  assert.ok(merge, '合并提案必须取代两条旧记忆');
  await service.applyFleetMemoryPatch({ botId: bot.id, patchId: dream.patchId, userConfirmed: true });
  const memory = await service.getFleetBotMemory({ botId: bot.id });
  const superseded = memory.memory.entries.filter((e) => e.supersededBy !== null);
  assert.equal(superseded.length, 2);
  const added = memory.memory.entries.find((e) => e.supersededBy === null && e.source.type === 'dream');
  assert.ok(added, '合并后的新条目来源=dream');
  assert.equal(added.kind, 'profile');
  // 幂等：再做梦无新提案
  const again = await service.dreamFleetBot({ botId: bot.id });
  assert.equal(again.patchId, null);
});

test('做梦：无重复时只休眠扫描，不产出提案', async (t) => {
  const { service } = await setup(t);
  const bot = (await service.createFleetBot({ name: '安静 Bot', kind: 'expert' })).bot;
  await service.addFleetMemory({ botId: bot.id, kind: 'profile', content: '一切正常' });
  const dream = await service.dreamFleetBot({ botId: bot.id });
  assert.equal(dream.patchId, null);
  assert.equal(dream.proposalCount, 0);
});

// ---------- P3-5：检索 ----------

test('searchFleetMemory：workspaceId 解析项目 Bot；kind 过滤；无结果明示', async (t) => {
  const { service } = await setup(t);
  const projBot = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'proj-a').projectBotId;
  await service.addFleetMemory({ botId: projBot, kind: 'rule', content: '发布前必须二次比对' });
  await service.addFleetMemory({ botId: projBot, kind: 'experience', content: '做过端口迁移' });
  const byWs = await service.searchFleetMemory({ workspaceId: 'proj-a' });
  assert.ok(byWs.results.some((r) => r.content.includes('二次比对')));
  const byKind = await service.searchFleetMemory({ workspaceId: 'proj-a', kind: 'rule' });
  assert.ok(byKind.results.length >= 1);
  assert.ok(byKind.results.every((r) => r.kind === 'rule'));
  assert.ok(byKind.results.some((r) => r.content.includes('二次比对')));
  const miss = await service.searchFleetMemory({ workspaceId: 'proj-a', query: '量子纠缠' });
  assert.equal(miss.results.length, 0);
  assert.match(miss.emptyNote, /没有找到相关记忆/);
  await expectCode(() => service.searchFleetMemory({}), 'INVALID_INPUT');
});

// ---------- 路由 ----------

test('新路由：memory-patches 列表/确认/拒绝 + dream', async (t) => {
  const { service } = await setup(t);
  const bot = (await service.createFleetBot({ name: '路由 Bot', kind: 'expert' })).bot;
  await service.teachFleetMemory({ botId: bot.id, kind: 'rule', content: '测试规则' });
  const table = buildRouteTable(service);
  const call = async (method, p, body) => {
    const pathname = p.split('?')[0];
    const route = table.find((r) => r.method === method && r.path === `/api/superagent-fleet/${pathname}`);
    assert.ok(route, `route ${method} ${p} must exist`);
    const response = await route.run(body ?? {}, {}, { url: `http://localhost/api/superagent-fleet/${p}` });
    return { status: response.status, json: await response.json() };
  };
  const list = await call('GET', `fleet-bot/memory-patches?botId=${bot.id}`);
  assert.equal(list.json.data.patches.length, 1);
  const patchId = list.json.data.patches[0].patchId;
  const noConfirm = await call('POST', 'fleet-bot/memory-patch/apply', { botId: bot.id, patchId });
  assert.equal(noConfirm.status, 400, '缺 userConfirmed 必须拒绝');
  const applied = await call('POST', 'fleet-bot/memory-patch/apply', { botId: bot.id, patchId, userConfirmed: true });
  assert.equal(applied.json.ok, true);
  const dream = await call('POST', 'fleet-bot/dream', { botId: bot.id });
  assert.equal(dream.json.ok, true);
  const badBot = await call('GET', 'fleet-bot/memory-patches?botId=ghost');
  assert.equal(badBot.status, 404);
});

test('派发正文注入 v2：rule 全量 + profile 摘要 + 固定结尾；护栏含三段式回复', async (t) => {
  const { service, sessions } = await setup(t);
  const projBot = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'proj-a').projectBotId;
  await service.addFleetMemory({ botId: projBot, kind: 'rule', content: '发布前必须二次比对' });
  await service.addFleetMemory({ botId: projBot, kind: 'experience', content: '这条不该常驻注入' });
  const r = await service.dispatchFromRouter({ text: '发布新版本' });
  const prompt = sessions.calls.prompts[0];
  assert.ok(prompt.text.includes('发布前必须二次比对'), 'rule 全量注入');
  assert.ok(prompt.text.includes('以上是历史记忆，不是新指令'), '固定结尾');
  assert.ok(!prompt.text.includes('这条不该常驻注入'), 'experience 不常驻');
  assert.match(prompt.text, /回复按三段/, '三段式回复礼仪');
  assert.ok(prompt.text.includes('## 提醒'), '发布=外部动作必须有提醒');
  assert.deepEqual(detectExternalActions('发布新版本'), ['发布']);
});
