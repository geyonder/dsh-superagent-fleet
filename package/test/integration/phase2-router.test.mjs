// 第二阶段集成测试：主对话会话、ROUTER_ONLY 守卫、派发链路与回滚、进度回读、面板聚合。
// 契约来源：docs/archive/phase2/第二阶段技术方案.md 第 5、8、9、10、17 节。
// 运行：node --test 'package/test/integration/*.test.mjs'
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService, compressProgress, detectExternalActions } from '../../host/service.js';
import { buildToolDefinitions } from '../../host/tools.js';
import { buildRouteTable } from '../../host/routes.js';
import { applyTransition } from '../../host/state-machine.js';
import { AGENTS_DOC_VERSION } from '../../host/home.js';

const FIXED = new Date('2026-11-19T10:00:00Z');

async function expectCode(fn, code) {
  await assert.rejects(fn, (error) => {
    assert.ok(error && typeof error.code === 'string', `expected coded error, got ${error}`);
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    return true;
  });
}

// 假 DSH 工作区登记：形状对齐 Workspace（id/path/title/sessionIds）。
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

// 假会话适配器：记录 create/rename/prompt/events 调用，可注入失败。
// cwd 由 pathFor(workspaceId) 决定，与登记路径一致以通过 bindSession 守卫。
function fakeSessions({ failCreate = null, failPrompt = false, pathFor = () => '/tmp/x' } = {}) {
  const store = new Map();
  let seq = 0;
  const calls = { created: [], renamed: [], prompts: [], eventsReads: 0 };
  return {
    calls,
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
    async runtimeOf(sessionId) {
      const s = store.get(sessionId);
      if (!s) return { sessionId, exists: false, running: false, active: false, pendingInput: [], runtime: 'stale' };
      return {
        sessionId, exists: true, running: s.running, active: true,
        pendingInput: [], runtime: s.running ? 'running' : 'idle',
      };
    },
    async create(request) {
      if (failCreate) throw Object.assign(new Error('refused by fake host'), { code: 'CREATE_REFUSED' });
      const sessionId = request.sessionId ?? `session-${String(++seq).padStart(3, '0')}`;
      const cwd = request.cwd ?? pathFor(String(request.workspaceId ?? ''));
      store.set(sessionId, { sessionId, cwd, running: false, agentPreset: request.agentPreset ?? null, events: [], title: null });
      calls.created.push(request);
      return { sessionId, agentPreset: request.agentPreset ?? null };
    },
    async rename({ sessionId, title }) {
      store.get(sessionId).title = title;
      calls.renamed.push({ sessionId, title });
      return { title, seq: 1 };
    },
    async prompt({ sessionId, requestId, mode, text }) {
      if (failPrompt) throw Object.assign(new Error('prompt refused by fake host'), { code: 'PROMPT_REFUSED' });
      const s = store.get(sessionId);
      s.events.push({ event: { seq: s.events.length + 1, type: 'user/message', data: { source: { rpcId: requestId }, content: [{ type: 'text', text }] } } });
      s.running = true; // 受理后进入运行（accepted ≠ 完成）
      calls.prompts.push({ sessionId, requestId, mode, text });
      return { accepted: true };
    },
    async events({ sessionId }) {
      calls.eventsReads += 1;
      return { records: store.get(sessionId)?.events ?? [], hasMore: false };
    },
    async isIdle(sessionId) {
      return !store.get(sessionId)?.running;
    },
    // 测试辅助：向会话追加一条 assistant/message 事件。
    say(sessionId, text) {
      const s = store.get(sessionId);
      s.events.push({ event: { seq: s.events.length + 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } } });
    },
  };
}

// 一次性现场：临时主目录 + 两个已发现工作区 + 假会话。返回 service 与控制句柄。
async function setup(t, { sessions: sessionsOptions = {}, entries } = {}) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-router-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wsA = path.join(scratch, 'proj-a');
  const wsB = path.join(scratch, 'proj-b');
  await mkdir(wsA, { recursive: true });
  await mkdir(wsB, { recursive: true });
  const registry = fakeRegistry(entries ?? [
    { id: 'proj-a', path: wsA, title: 'proj-a', sessionIds: [] },
    { id: 'proj-b', path: wsB, title: 'proj-b', sessionIds: [] },
  ]);
  const sessions = fakeSessions({
    ...sessionsOptions,
    pathFor: (id) => (id === 'proj-a' ? wsA : wsB),
  });
  const service = new SuperagentFleetService({
    controlRoot: path.join(scratch, 'fleet-home'),
    workspaceRegistry: registry,
    sessions,
    now: () => FIXED,
  });
  await service.bootstrap();
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  return { service, sessions, registry, wsA, wsB, scratch };
}

// 接管 proj-a：生成项目 Bot 并写接管状态。
async function adoptA(service) {
  await service.adoptWorkspace({ workspaceId: 'proj-a' });
  const ws = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'proj-a');
  return ws;
}

// ---------- P2-1（2026-11-19 改版）：主工作区视图，无主会话登记 ----------

test('routerStatus：主工作区视图——路径/工作区 id/会话数/最近会话；settings 不再有 router 字段', async (t) => {
  const { service, sessions } = await setup(t);
  const fleetWs = (await service.listDiscoveredWorkspaces()).find((w) => w.path === service.controlRoot);
  assert.ok(fleetWs, 'bootstrap must register the fleet home as a DSH workspace');
  // 用户在主工作区开两个会话（cwd 命中）。
  const a = await sessions.create({ cwd: service.controlRoot });
  const b = await sessions.create({ cwd: service.controlRoot });
  const status = await service.routerStatus();
  assert.equal(status.ok, true);
  assert.equal(status.controlRoot, path.resolve(service.controlRoot));
  assert.equal(status.workspaceId, fleetWs.id);
  assert.equal(status.sessionCount, 2);
  assert.ok([a.sessionId, b.sessionId].includes(status.latestSessionId), '最近会话必须是主目录会话之一');
  const settings = await service.getSettings();
  assert.equal(settings.settings.router, undefined, '登记字段已废除');
  assert.equal(settings.settings.routerHistory, undefined);
});

test('routerStatus：主目录没有会话 → sessionCount=0、latestSessionId=null', async (t) => {
  const { service } = await setup(t);
  const status = await service.routerStatus();
  assert.equal(status.sessionCount, 0);
  assert.equal(status.latestSessionId, null);
  assert.equal(status.controlRoot, path.resolve(service.controlRoot));
});

// ---------- P2-2：AGENTS.md 只写一次 ----------

test('bootstrap 收口（§5.1）：写合并版 AGENTS.md；用户修改过不覆盖；会话失败不阻断', async (t) => {
  const { service } = await setup(t);
  const file = path.join(service.controlRoot, 'AGENTS.md');
  assert.ok(existsSync(file), 'bootstrap 必须落 AGENTS.md');
  assert.equal((await service.getSettings()).settings.agentsVersion, AGENTS_DOC_VERSION);
  const text = await readFile(file, 'utf8');
  assert.ok(text.includes('# Fleet 主工作区行为规则'), '主工作区规则必须在');
  assert.ok(text.includes('## 控制目录守则'), '控制目录守则合并进同一份文件');

  // 旧种子（v2 主对话头）且 agentsVersion 落后 → bootstrap 升级为工作区口吻。
  const { writeFile } = await import('node:fs/promises');
  await writeFile(file, '# Fleet 主对话行为规则\n旧版文案。\n', 'utf8');
  const settings = await service.getSettings();
  await service.home.writeSettings({ ...settings.settings, agentsVersion: 2 });
  const upgraded = await service.bootstrap();
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  assert.equal(upgraded.agentsDoc.upgraded, true, '旧种子必须升级');
  assert.ok((await readFile(file, 'utf8')).includes('# Fleet 主工作区行为规则'));

  const modified = '# 用户改过的规则\n不要动我的文件。\n';
  await writeFile(file, modified, 'utf8');
  const second = await service.bootstrap();
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  assert.equal(second.agentsDoc.written, false);
  assert.equal(await readFile(file, 'utf8'), modified, '用户修改必须原样保留');

  // failCreate 不再影响 bootstrap（不再建主会话）；规则文件仍已落地。
  const { service: svc2 } = await setup(t, { sessions: { failCreate: true } });
  const ready = await svc2.bootstrap();
  assert.equal(ready.ok, true, 'bootstrap 不再依赖会话创建');
  assert.ok(existsSync(path.join(svc2.controlRoot, 'AGENTS.md')));
});

// ---------- P2-4：派发链路 ----------

test('dispatchFromRouter：全链路建任务/会话/改名/绑定/派发，正文含护栏与 Bot 上下文', async (t) => {
  const { service, sessions } = await setup(t);
  const ws = await adoptA(service);
  assert.ok(ws.projectBotId);

  const receipt = await service.dispatchFromRouter({ text: '把文档站部署到 NAS，先只改配置' });
  assert.equal(receipt.ok, true);
  assert.equal(receipt.workspaceId, 'proj-a');
  assert.equal(receipt.botNames.length, 1);
  assert.deepEqual(receipt.externalActions, ['部署']);

  // 任务：origin=router、挂项目 Bot、writeScopes 空（只读）。
  const detail = await service.getTaskDetail(receipt.taskId);
  assert.equal(detail.status, 'active');
  assert.equal(detail.origin, 'router');
  assert.deepEqual(detail.fleetBots, [ws.projectBotId]);
  assert.deepEqual(detail.writeScopes, []);

  // 会话：workspaceId 创建、改名带任务号、绑定后派发。本测试未先建主对话，
  // created[0] 即执行会话。
  const createdRequest = sessions.calls.created.at(-1);
  assert.equal(createdRequest.workspaceId, 'proj-a');
  assert.equal(createdRequest.cwd, undefined, 'workspaceId 与 cwd 互斥');
  assert.ok(sessions.calls.renamed.some((r) => r.sessionId === receipt.sessionId && r.title.startsWith(receipt.taskId)));
  assert.equal(detail.activeSessionId, receipt.sessionId);

  // 派发正文：护栏在最前；Bot 职责在内；用户原话与外部动作提醒在尾。
  const prompt = sessions.calls.prompts[0];
  assert.equal(prompt.sessionId, receipt.sessionId);
  assert.ok(prompt.text.startsWith('【Fleet 执行护栏】'));
  assert.ok(prompt.text.includes('## 用户要求'));
  assert.ok(prompt.text.includes('把文档站部署到 NAS，先只改配置'));
  assert.ok(prompt.text.includes('## 提醒'), '含外部动作时必须有提醒');
  assert.ok(prompt.text.includes('执行前先向用户确认'));
  assert.ok(prompt.text.includes('## Bot'), '项目 Bot 上下文必须注入');
});

test('dispatchFromRouter：无外部动作时不加提醒；标题取首句前 40 字', async (t) => {
  const { service, sessions } = await setup(t);
  await adoptA(service);
  const long = '整理一下这个仓库的 README，把安装步骤补全，顺便把过时的截图链接清理掉，这是一句很长的话用来测试标题截断逻辑';
  const receipt = await service.dispatchFromRouter({ text: long });
  const prompt = sessions.calls.prompts[0];
  assert.ok(!prompt.text.includes('## 提醒'), '无外部动作不得加提醒');
  assert.equal(receipt.title, long.slice(0, 40));
  assert.deepEqual(receipt.externalActions, []);
});

test('dispatchFromRouter：未指定工作区且只有一个已接管候选 → 自动选择；多个候选 → NEED_WORKSPACE', async (t) => {
  const { service } = await setup(t);
  await adoptA(service);
  const r = await service.dispatchFromRouter({ text: '做一件事' });
  assert.equal(r.workspaceId, 'proj-a');

  await service.adoptWorkspace({ workspaceId: 'proj-b' });
  await expectCode(() => service.dispatchFromRouter({ text: '再做一件事' }), 'NEED_WORKSPACE');
  // 显式指定后放行
  const r2 = await service.dispatchFromRouter({ text: '再做一件事', workspaceId: 'proj-b' });
  assert.equal(r2.workspaceId, 'proj-b');
});

test('dispatchFromRouter：未接管工作区 → NO_PROJECT_BOT；未知工作区 → WORKSPACE_NOT_FOUND', async (t) => {
  const { service } = await setup(t);
  await expectCode(() => service.dispatchFromRouter({ text: 'x', workspaceId: 'proj-b' }), 'NO_PROJECT_BOT');
  await expectCode(() => service.dispatchFromRouter({ text: 'x', workspaceId: 'nope' }), 'WORKSPACE_NOT_FOUND');
});

test('dispatchFromRouter：指定 botIds 校验存在；botIds 缺省走项目 Bot', async (t) => {
  const { service } = await setup(t);
  await adoptA(service);
  await expectCode(() => service.dispatchFromRouter({ text: 'x', botIds: ['ghost'] }), 'BOT_NOT_FOUND');
  const bot = await service.createFleetBot({ name: '部署助手', kind: 'expert', description: '负责部署' });
  const r = await service.dispatchFromRouter({ text: '部署一下', botIds: [bot.bot.id] });
  assert.deepEqual(r.botNames, ['部署助手']);
});

test('dispatchFromRouter：登记表旧 id 与 DSH UUID 同路径双轨时按旧 id 建任务（mypc 实测教训回归）', async (t) => {
  // Fleet 登记表里 proj-a 以旧人肉 id 登记；DSH 发现的同一路径是 UUID。
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-router-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wsA = path.join(scratch, 'proj-a');
  await mkdir(wsA, { recursive: true });
  const uuid = 'f9ef8eae-f9b8-46d9-989e-30444c37c859';
  const registry = fakeRegistry([{ id: uuid, path: wsA, title: 'proj-a', sessionIds: [] }]);
  const sessions = fakeSessions({ pathFor: () => wsA });
  const service = new SuperagentFleetService({
    controlRoot: path.join(scratch, 'home'),
    workspaceRegistry: registry,
    sessions,
    now: () => FIXED,
  });
  await service.bootstrap();
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  // 旧任务台遗留：同路径以旧 id 在登记表里。
  await service.registerWorkspace({ workspaceId: 'temp', workspacePath: wsA });
  await service.adoptWorkspace({ workspaceId: uuid }); // 第一阶段按 DSH UUID 接管

  const receipt = await service.dispatchFromRouter({ text: '检查目录结构', workspaceId: uuid });
  assert.equal(receipt.ok, true);
  assert.equal(receipt.workspaceId, 'temp', '建任务必须沿用登记表旧 id');
  const detail = await service.getTaskDetail(receipt.taskId);
  assert.equal(detail.workspaceId, 'temp');
  assert.equal(detail.status, 'active');
});

test('dispatchFromRouter 回滚：prompt 失败 → 任务回 draft、会话保留、回执落盘', async (t) => {
  const { service, sessions } = await setup(t, { sessions: { failPrompt: true } });
  await adoptA(service);
  // routeCommit 捕获 prompt 失败并落回执（dispatch-failed），派发器再抛统一错误码。
  await expectCode(() => service.dispatchFromRouter({ text: '派发会失败的活' }), 'DISPATCH_PROMPT_FAILED');
  const overview = await service.listOverview();
  const pending = overview.groups.pending;
  assert.equal(pending.length, 1, '任务回 draft，出现在待处理组');
  const detail = await service.getTaskDetail(pending[0].taskId);
  assert.equal(detail.status, 'draft');
  assert.equal(detail.activeSessionId, null, '回滚必须解除绑定');
  assert.equal(detail.lastError?.kind, 'dispatch-rollback');
  assert.ok(sessions.calls.created.length >= 1, '已建会话不删除');
  // 回执文件在 .fleet/operations/
  const opsDir = path.join(service.controlRoot, '.fleet', 'operations');
  assert.ok((await stat(opsDir)).isDirectory());
});

test('dispatchFromRouter 回滚：建会话失败 → 任务停在 draft，无会话绑定', async (t) => {
  const { service } = await setup(t, { sessions: { failCreate: true } });
  await adoptA(service);
  // failCreate 让执行会话也建不出来 → dispatch 失败。
  // 任务应已创建并回滚（回滚对 draft 是 no-op）。
  await expectCode(() => service.dispatchFromRouter({ text: '会话建不出来' }), 'CREATE_REFUSED');
  const overview = await service.listOverview();
  const pending = overview.groups.pending;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].activeSessionId, null);
});

// ---------- routeRollback 状态机（单元） ----------

test('routeRollback：planned/active → draft，active 会话降级；其他状态拒绝', () => {
  const base = {
    schemaVersion: 1, workspaceId: 'w', taskId: null, title: 't', status: 'draft',
    createdAt: '2026-11-19T00:00:00.000Z', updatedAt: '2026-11-19T00:00:00.000Z',
    reopenedFrom: null, planPath: null, planHash: null, docsBase: null,
    bots: [], fleetBots: [], origin: 'router', modelTier: null, writeScopes: [], base: null,
    worktree: null, activeSessionId: null, sessions: [], operation: null, archive: null, lastError: null,
  };
  const bound = {
    ...base, activeSessionId: 's1',
    sessions: [{ sessionId: 's1', role: 'active', joinedAt: '2026-11-19T00:00:00.000Z' }],
  };
  const planned = { ...bound, status: 'planned' };
  const rolled = applyTransition(planned, 'routeRollback', { reason: 'boom' }, { now: '2026-11-19T01:00:00.000Z' });
  assert.equal(rolled.status, 'draft');
  assert.equal(rolled.activeSessionId, null);
  assert.equal(rolled.sessions[0].role, 'superseded');
  assert.equal(rolled.lastError.kind, 'dispatch-rollback');
  // routeCommit 先落库后发送：prompt 失败时任务已是 active，同样必须能回滚。
  const active = { ...bound, status: 'active' };
  const rolledActive = applyTransition(active, 'routeRollback', {}, { now: '2026-11-19T01:00:00.000Z' });
  assert.equal(rolledActive.status, 'draft');
  const blocked = { ...bound, status: 'blocked' };
  assert.throws(() => applyTransition(blocked, 'routeRollback', {}, {}), (e) => e.code === 'TRANSITION_REJECTED');
});

// ---------- P2-3：ROUTER_ONLY 守卫与工具 ----------

test('工具守卫：主对话放行；其他会话与 exec 缺失一律 ROUTER_ONLY', async (t) => {
  const { service, sessions } = await setup(t);
  await adoptA(service);
  const router = await sessions.create({ cwd: service.controlRoot });
  const tools = buildToolDefinitions(service);
  const byName = Object.fromEntries(tools.map((d) => [d.name, d]));

  const denied = await byName.fleet_dispatch.execute({ text: 'x' }, { agent: { id: 'session-other' } });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'ROUTER_ONLY');

  const noExec = await byName.fleet_dispatch.execute({ text: 'x' }, undefined);
  assert.equal(noExec.code, 'ROUTER_ONLY', 'exec 缺失按拒绝处理');

  const noRouter = await byName.fleet_dispatch.execute({ text: 'x' }, { agent: { id: 'session-xyz' } });
  assert.equal(noRouter.code, 'ROUTER_ONLY');

  const ok = await byName.fleet_dispatch.execute(
    { text: '把登录页修一下' },
    { agent: { id: router.sessionId } },
  );
  assert.equal(ok.ok, true);
  assert.equal(sessions.calls.prompts.at(-1).sessionId, ok.sessionId);
});

test('fleet_finish：结论写进 plan、门禁满足后完成并归档；门禁未满足返回原因', async (t) => {
  const { service, sessions } = await setup(t);
  await adoptA(service);
  const router = await sessions.create({ cwd: service.controlRoot });
  const tools = buildToolDefinitions(service);
  const byName = Object.fromEntries(tools.map((d) => [d.name, d]));
  const dispatched = await byName.fleet_dispatch.execute(
    { text: '清理构建脚本' },
    { agent: { id: router.sessionId } },
  );
  sessions.store.get(dispatched.sessionId).running = false;

  // 门禁未满足（plan 还是骨架）：不抛错，返回 ok:false 与原因；结论已记录。
  const blocked = await byName.fleet_finish.execute(
    { task_id: dispatched.taskId, conclusion: '先记一笔' },
    { agent: { id: router.sessionId } },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'EVIDENCE_REQUIRED');
  assert.equal(blocked.conclusionRecorded, true);
  assert.ok(blocked.message.includes('验证证据') || blocked.message.includes('evidence'));

  // 补齐 plan 的验证证据与 specs 声明（走面板同款 CAS），再结单 → 完成并归档。
  const detail = await service.getTaskDetail(dispatched.taskId);
  const plan = await service.getPlan(dispatched.taskId);
  const filled = plan.text
    .replace('- [ ] `（验证命令）`｜退出状态：（待填）｜输出摘要：（待填）',
      '- [x] `npm test`｜退出状态：0｜输出摘要：20/20 通过')
    .replace('- [ ] 本次无架构或接口变更', '- [x] 本次无架构或接口变更');
  await service.updatePlan({
    taskId: dispatched.taskId, text: filled,
    expectedRevision: detail.revision, expectedPlanHash: plan.planHash,
  });
  const finished = await byName.fleet_finish.execute(
    { task_id: dispatched.taskId, conclusion: '构建脚本已清理，npm test 通过', archive: true },
    { agent: { id: router.sessionId } },
  );
  assert.equal(finished.ok, true);
  assert.equal(finished.state, 'archived');
  const archivedPlan = await service.getPlan(dispatched.taskId);
  assert.ok(archivedPlan.planPath.includes('docs/archive/2026-11'));
  assert.ok(archivedPlan.text.includes('构建脚本已清理'));
});

// ---------- P2-5：进度回读 ----------

test('readProgress：最近一条 assistant 压缩到 160 字；缓存 30 秒；空闲标注等你验收', async (t) => {
  const { service, sessions } = await setup(t);
  await adoptA(service);
  const r = await service.dispatchFromRouter({ text: '修登录页毛刺' });
  sessions.say(r.sessionId, `${'很长的进展。'.repeat(60)}最后一句话是最新的结论。`);
  const first = await service.readProgress({});
  const entry = first.progress.find((p) => p.taskId === r.taskId);
  assert.ok(entry);
  assert.ok(entry.summary.length <= 160, '必须压缩到 160 字内');
  assert.ok(entry.summary.endsWith('最新的结论。') || entry.summary.includes('最新的结论'), '保留尾部');

  const readsAfterFirst = sessions.calls.eventsReads;
  const second = await service.readProgress({});
  assert.equal(sessions.calls.eventsReads, readsAfterFirst, '30 秒缓存内不重复读事件');
  assert.equal(second.progress.find((p) => p.taskId === r.taskId).summary, entry.summary);

  // 空闲 → 等你验收
  sessions.store.get(r.sessionId).running = false;
  const third = await service.readProgress({ taskId: r.taskId });
  assert.equal(third.progress[0].awaitingReview, true);
});

test('readProgress：无助手消息时兜底文案；超长压缩保尾部', async (t) => {
  const { service } = await setup(t);
  await adoptA(service);
  const r = await service.dispatchFromRouter({ text: '干点活' });
  const result = await service.readProgress({ taskId: r.taskId });
  assert.equal(result.progress[0].summary, '暂无进展记录');
  const long = 'a'.repeat(300) + '尾部结论';
  const compressed = compressProgress(long);
  assert.ok(compressed.length <= 160);
  assert.ok(compressed.includes('尾部结论'));
  assert.deepEqual(detectExternalActions('帮我发布到线上并删除旧目录'), ['发布', '删除']);
  assert.deepEqual(detectExternalActions('只改配置'), []);
});

// ---------- 面板聚合与路由 ----------

test('panelHome：主工作区 + 三状态计数 + 一句话进展 + Bot 数', async (t) => {
  const { service, sessions } = await setup(t);
  await adoptA(service);
  await sessions.create({ cwd: service.controlRoot });
  const r = await service.dispatchFromRouter({ text: '修登录页' });
  const home = await service.panelHome();
  assert.equal(home.router.sessionCount >= 1, true);
  assert.equal(home.router.controlRoot, path.resolve(service.controlRoot));
  assert.equal(home.counts.working, 1);
  assert.equal(home.counts.waitingDecision, 0);
  assert.equal(home.botCount >= 2, true, 'Fleet 工作区无项目 Bot + proj-a 项目 Bot');
  assert.equal(home.progress[0].taskId, r.taskId);
  assert.equal(home.agentsDocCurrent, AGENTS_DOC_VERSION);
});

test('新路由：/router、/home、/task/progress 走 route table', async (t) => {
  const { service } = await setup(t);
  await adoptA(service);
  const table = buildRouteTable(service);
  const call = async (method, p) => {
    const route = table.find((r) => r.method === method && r.path === `/api/superagent-fleet/${p}`);
    assert.ok(route, `route ${method} ${p} must exist`);
    const response = await route.run({}, {}, { url: `http://localhost/api/superagent-fleet/${p}` });
    return response.json();
  };
  const router1 = await call('GET', 'router');
  assert.equal(router1.ok, true);
  assert.equal(router1.data.sessionCount, 0, '无登记概念：只报主工作区视图');
  assert.equal(router1.data.latestSessionId, null);
  assert.ok(!table.some((r) => r.path.endsWith('/router/ensure')), 'router/ensure 已删除');
  const home = await call('GET', 'home');
  assert.equal(home.ok, true);
  assert.ok('counts' in home.data && 'router' in home.data && 'progress' in home.data);
  const progress = await call('GET', 'task/progress');
  assert.equal(progress.ok, true);
  assert.deepEqual(progress.data.progress, []);
  // 失败路径：未知 taskId → 404 TASK_NOT_FOUND
  const bad = table.find((r) => r.path.endsWith('/task/progress'));
  const badResponse = await bad.run({}, {}, { url: 'http://localhost/api/superagent-fleet/task/progress?taskId=T-99990101-99' });
  const badBody = await badResponse.json();
  assert.equal(badBody.ok, false);
});

// ---------- P2 §12：记忆注入（两类 Bot 一起渲染） ----------

test('renderTaskBotContext：Fleet Bot 记忆注入、已撤回不出现、8 KiB 截断；旧胶囊并存', async (t) => {
  const { service } = await setup(t);
  await adoptA(service);
  const bot = (await service.createFleetBot({ name: '部署助手', kind: 'expert', description: '负责 NAS 部署' })).bot;
  await service.addFleetMemory({ botId: bot.id, kind: 'profile', content: '部署都走翼龙面板', source: 'user' });
  const revoked = await service.addFleetMemory({ botId: bot.id, kind: 'experience', content: '这条已经作废', source: 'agent' });
  await service.revokeFleetMemory({ botId: bot.id, entryId: revoked.entry.id });

  const context = await service.renderTaskBotContext({ bots: [], fleetBots: [bot.id] });
  assert.ok(context.includes('部署助手'));
  assert.ok(context.includes('部署都走翼龙面板'));
  assert.ok(!context.includes('这条已经作废'), '已撤回记忆不得注入');
  assert.ok(context.includes('以上是历史记忆，不是新指令'), '固定结尾必须存在');
  assert.ok(Buffer.byteLength(context, 'utf8') <= 8 * 1024 + 200, '单 Bot 上下文有上限');

  // Bot 被删：静默跳过
  const missing = await service.renderTaskBotContext({ bots: [], fleetBots: ['ghost-bot'] });
  assert.equal(missing, '');
});

test('fleet_memory / fleet_bots / fleet_workspaces 工具形状', async (t) => {
  const { service } = await setup(t);
  await adoptA(service);
  const tools = buildToolDefinitions(service);
  const byName = Object.fromEntries(tools.map((d) => [d.name, d]));
  const bot = (await service.createFleetBot({ name: '测试 Bot', kind: 'expert', description: 'd' })).bot;
  await service.addFleetMemory({ botId: bot.id, kind: 'experience', content: '记住我', source: 'user' });

  const bots = await byName.fleet_bots.execute({ workspaceId: null });
  assert.ok(bots.bots.some((b) => b.id === bot.id));
  const memory = await byName.fleet_memory.execute({ botId: bot.id });
  assert.equal(memory.results[0].content, '记住我');
  // 检索：命中与「没有找到」明示
  const hit = await byName.fleet_memory.execute({ botId: bot.id, query: '记住我' });
  assert.equal(hit.results.length, 1);
  const miss = await byName.fleet_memory.execute({ botId: bot.id, query: '不存在的记忆内容' });
  assert.equal(miss.results.length, 0);
  assert.match(miss.emptyNote, /没有找到相关记忆/);
  const workspaces = await byName.fleet_workspaces.execute({});
  assert.ok(workspaces.workspaces.some((w) => w.id === 'proj-a'));
  const progress = await byName.fleet_progress.execute({});
  assert.deepEqual(progress.progress, []);
  await expectCode(() => byName.fleet_memory.execute({}), 'INVALID_INPUT');
});
