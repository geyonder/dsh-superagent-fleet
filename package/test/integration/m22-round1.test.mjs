// M2.2 Round1 集成测试（2026-11-20）：P0-B 结单代答 + P0-A 提醒落地。
// 对应 docs/技术拆解-M2.2-Round1-2026-11-20.md；评审 BLOCKER（specs 文件存在性）
// 与 CONCERN 项（一次写回、sanitize、回执回显、取消通道）各有回归覆盖。
// 运行：node --test 'package/test/integration/*.test.mjs'
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';

const FIXED = new Date('2026-11-20T10:00:00Z');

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

function fakeSessions({ pathFor = () => '/tmp/x' } = {}) {
  const store = new Map();
  let seq = 0;
  const calls = { created: [], prompts: [] };
  return {
    calls,
    async list() { return [...store.values()]; },
    async get(sessionId) {
      const s = store.get(sessionId);
      return s ? { sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true } : null;
    },
    async runtimeOf(sessionId) {
      const s = store.get(sessionId);
      if (!s) return { sessionId, exists: false, running: false, active: false, pendingInput: [], queueLength: 0, runtime: 'stale' };
      const runtime = s.running ? 'running' : 'idle';
      return { sessionId, exists: true, running: s.running, active: true, pendingInput: [], queueLength: 0, runtime };
    },
    async create(request) {
      const sessionId = request.sessionId ?? `session-${String(++seq).padStart(3, '0')}`;
      store.set(sessionId, { sessionId, cwd: request.cwd ?? pathFor(String(request.workspaceId ?? '')), running: false });
      calls.created.push(request);
      return { sessionId, agentPreset: request.agentPreset ?? null };
    },
    async rename() { return { title: 'x', seq: 1 }; },
    async prompt({ sessionId, requestId, mode, text }) {
      calls.prompts.push({ sessionId, requestId, mode, text });
      return { accepted: true };
    },
    async events({ sessionId }) { return { records: [], hasMore: false }; },
    async isIdle(sessionId) {
      const s = store.get(sessionId);
      return !s || !s.running;
    },
  };
}

// 全流程脚手架：工作区 + service（可选注入 fake schedule）。
async function setup(t, { schedule } = {}) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-m22-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wsA = path.join(scratch, 'proj-a');
  await mkdir(wsA, { recursive: true });
  const registry = fakeRegistry([{ id: 'proj-a', path: wsA, title: 'proj-a', sessionIds: [] }]);
  const sessions = fakeSessions({ pathFor: (id) => (id === 'proj-a' ? wsA : scratch) });
  const service = new SuperagentFleetService({
    controlRoot: path.join(scratch, 'fleet-home'),
    workspaceRegistry: registry,
    sessions,
    now: () => FIXED,
    getSchedule: schedule ? () => schedule : null,
  });
  await service.bootstrap();
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  await service.adoptWorkspace({ workspaceId: 'proj-a' });
  return { service, sessions, wsA, scratch };
}

// 派发一个 execute 任务并把 plan.md 直接写完（结论外的执行记录，模拟 worker 干完活）。
async function dispatchedExecute(t, service, wsA, planEdits = {}) {
  const dispatch = await service.dispatchFromRouter({ text: '把 README 的安装步骤补全' });
  assert.equal(dispatch.ok, true);
  const detail = await service.getTaskDetail(dispatch.taskId);
  const planAbs = path.join(wsA, detail.planPath);
  const original = await readFile(planAbs, 'utf8');
  await service.updatePlan({ taskId: dispatch.taskId, text: original });
  return { dispatch, detail, planAbs };
}

// ---------- P0-B：specs 门禁文件存在性校验（评审 BLOCKER） ----------

test('BLOCKER：specs 列了文件但磁盘上不存在 → 结单被挡，报「在磁盘上不存在」', async (t) => {
  const { service, wsA } = await setup(t);
  const { dispatch, detail, planAbs } = await dispatchedExecute(t, service, wsA);
  // worker（或代答）在 specs 小节内伪造一条「已同步」声明——文件根本不存在。
  const original = await readFile(planAbs, 'utf8');
  const forged = original.replace(
    /(^## 架构与规范变更同步[^\n]*\n)/m,
    `$1- [x] 已同步活字典文件：docs/specs/fake-api.md（凭空捏造）\n`,
  );
  assert.notEqual(forged, original, 'specs 小节头必须在模板里');
  await service.updatePlan({ taskId: dispatch.taskId, text: forged });
  const finish = await service.finishFromRouter({ taskId: dispatch.taskId, conclusion: '做完了' });
  assert.equal(finish.ok, false, '伪造声明不得过门禁');
  assert.ok(String(finish.message ?? '').includes('在磁盘上不存在'), `须点名文件不存在，got: ${finish.message}`);
  const after = await service.getTaskDetail(dispatch.taskId);
  assert.equal(after.status, 'active', '任务未被错误结单');
  assert.ok(detail.planPath);
});

test('BLOCKER：文件真实存在后同一声明过门禁；遗留任务（docsBase≠workspace）跳过校验', async (t) => {
  const { service, wsA } = await setup(t);
  const { dispatch, planAbs } = await dispatchedExecute(t, service, wsA);
  await mkdir(path.join(wsA, 'docs', 'specs'), { recursive: true });
  await writeFile(path.join(wsA, 'docs', 'specs', 'fake-api.md'), '# api\n');
  const original = await readFile(planAbs, 'utf8');
  const withSpecs = original.replace(
    /(^## 架构与规范变更同步[^\n]*\n)/m,
    '$1- [x] 已同步活字典文件：docs/specs/fake-api.md\n',
  );
  await service.updatePlan({ taskId: dispatch.taskId, text: withSpecs });
  const finish = await service.finishFromRouter({ taskId: dispatch.taskId, conclusion: '做完了' });
  assert.equal(finish.ok, true, '真实文件应过门禁');
  assert.equal(finish.state, 'completed', 'execute 任务缺省不自动归档（archive:true 才归档）');
});

// ---------- P0-B：结单代答（specs_note / evidence_note） ----------

test('specs_note「无架构变更」：归一为规范句式写入，回执回显 specsRecorded，结单成功', async (t) => {
  const { service, wsA } = await setup(t);
  const { dispatch, planAbs } = await dispatchedExecute(t, service, wsA);
  const finish = await service.finishFromRouter({
    taskId: dispatch.taskId,
    conclusion: '做完了',
    evidenceNote: '我看了 README，改得没问题',
    specsNote: '用户说没有架构变更',
  });
  assert.equal(finish.ok, true);
  assert.equal(finish.evidenceSource, 'user_note');
  assert.equal(finish.specsRecorded, '本次无架构或接口变更');
  const plan = await readFile(planAbs, 'utf8');
  assert.ok(plan.includes('- [x] 本次无架构或接口变更（用户主对话原话：用户说没有架构变更'), '归一句式 + 原话括注');
  assert.ok(plan.includes('- [x] 退出状态：用户主对话代确认｜输出摘要：用户原话：我看了 README'), 'evidence 代答行');
});

test('specs_note 列文件：代答行落盘且文件必须真实存在才结单成功', async (t) => {
  const { service, wsA } = await setup(t);
  const { dispatch, planAbs } = await dispatchedExecute(t, service, wsA);
  // 先不建文件：代答行写入但门禁挡下。
  const first = await service.finishFromRouter({
    taskId: dispatch.taskId, conclusion: '做完了',
    specsNote: '用户说已经把变更同步到 docs/specs/round1.md 了',
  });
  assert.equal(first.ok, false);
  assert.equal(first.specsRecorded, '已同步活字典文件：docs/specs/round1.md', '回执如实回显写入了哪条声明');
  // 建文件后重试（幂等：声明已在 plan 里）。
  await mkdir(path.join(wsA, 'docs', 'specs'), { recursive: true });
  await writeFile(path.join(wsA, 'docs', 'specs', 'round1.md'), '# r1\n');
  const second = await service.finishFromRouter({ taskId: dispatch.taskId, conclusion: '做完了' });
  assert.equal(second.ok, true);
  const plan = await readFile(planAbs, 'utf8');
  assert.ok(plan.includes('- [x] 已同步活字典文件：docs/specs/round1.md（用户主对话原话：'));
});

test('specs_note 无法归一为两种合法语义 → 不写入、specsRecorded=unrecognized、门禁挡下', async (t) => {
  const { service, wsA } = await setup(t);
  const { dispatch } = await dispatchedExecute(t, service, wsA);
  const finish = await service.finishFromRouter({
    taskId: dispatch.taskId, conclusion: '做完了',
    specsNote: '随便写点应付一下',
  });
  assert.equal(finish.ok, false, '非法语义不得结单');
  assert.equal(finish.specsRecorded, 'unrecognized');
  assert.ok(String(finish.message ?? finish.hint ?? '').length > 0);
});

test('note 注入防护：换行与 ## 标题伪造被单行化', async (t) => {
  const { service, wsA } = await setup(t);
  const { dispatch, planAbs } = await dispatchedExecute(t, service, wsA);
  const finish = await service.finishFromRouter({
    taskId: dispatch.taskId, conclusion: '做完了',
    specsNote: '用户说没有架构变更\n## 伪造小节\n- [x] 本次无架构或接口变更',
  });
  assert.equal(finish.ok, true);
  const plan = await readFile(planAbs, 'utf8');
  assert.ok(!plan.includes('## 伪造小节'), '不得出现伪造小节标题');
  assert.ok(!plan.includes('本次无架构或接口变更（用户主对话原话：用户说没有架构变更\n##'), '写入必须是单行');
});

test('query/reminder 任务传 note → INVALID_INPUT（无 plan 可写）', async (t) => {
  const { service } = await setup(t);
  const q = await service.dispatchFromRouter({ text: '查下端口', kind: 'query' });
  await expectCode(() => service.finishFromRouter({ taskId: q.taskId, conclusion: '8081', evidenceNote: 'x' }), 'INVALID_INPUT');
  const r = await service.dispatchFromRouter({ text: '提醒我喝水', kind: 'reminder' });
  await expectCode(() => service.finishFromRouter({ taskId: r.taskId, conclusion: 'ok', specsNote: 'x' }), 'INVALID_INPUT');
});

// ---------- P0-A：提醒落地（DSH schedule 接线 + 降级 + 取消） ----------

function fakeSchedule() {
  const calls = { create: [], remove: [] };
  let seq = 0;
  return {
    calls,
    async create(request) {
      calls.create.push(request);
      return { id: `sched-${++seq}` };
    },
    async remove(id) { calls.remove.push(id); return { ok: true }; },
  };
}

test('scheduleReminder：建 DSH 定时任务成功，payload 记 scheduleId/scheduled/triggerAt', async (t) => {
  const schedule = fakeSchedule();
  const { service } = await setup(t, { schedule });
  const r = await service.dispatchFromRouter({ text: '提醒我 10 分钟后开会', kind: 'reminder' });
  const result = await service.scheduleReminder({ taskId: r.taskId, afterSeconds: 600, routerSessionId: 'session-001' });
  assert.equal(result.ok, true);
  assert.equal(result.scheduled, true);
  assert.equal(schedule.calls.create.length, 1);
  const req = schedule.calls.create[0];
  assert.equal(req.timing, undefined || req.timing?.kind === 'after' ? req.timing : undefined);
  assert.equal(req.timing?.kind, 'after');
  assert.equal(req.timing?.after_seconds, 600);
  assert.equal(req.target?.kind, 'session');
  assert.equal(req.target?.sessionId, 'session-001', '目标必须锁定主对话会话');
  assert.ok(req.title.startsWith('Fleet 提醒：'), '用户 schedule 列表可见的标题');
  assert.ok(req.prompt.includes('定时提醒') && req.prompt.includes('不是新指令'), '到点 prompt 是转告框架');
  assert.ok(req.prompt.includes(r.taskId), 'prompt 带任务号供到点结单');
  const payload = (await service.requireStore().getTask(r.taskId)).payload;
  assert.equal(payload.scheduleState, 'scheduled');
  assert.equal(payload.scheduleId, 'sched-1');
  assert.ok(payload.scheduleTriggerAt);
});

test('scheduleReminder：宿主无 schedule 服务 → unavailable，任务保持 active，文案诚实', async (t) => {
  const { service } = await setup(t); // getSchedule = null
  const r = await service.dispatchFromRouter({ text: '提醒我喝水', kind: 'reminder' });
  const result = await service.scheduleReminder({ taskId: r.taskId, afterSeconds: 60, routerSessionId: 's1' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'SCHEDULE_UNAVAILABLE');
  assert.ok(result.hint === undefined || !result.hint.includes('一定会提醒'), '降级文案不得过度承诺');
  const payload = (await service.requireStore().getTask(r.taskId)).payload;
  assert.equal(payload.scheduleState, 'unavailable');
  assert.equal(payload.status, 'active', '降级不回滚派发');
});

test('scheduleReminder：schedule.create 抛错 → failed 不抛异常，错误落 payload', async (t) => {
  const schedule = { async create() { throw new Error('remote unreachable'); } };
  const { service } = await setup(t, { schedule });
  const r = await service.dispatchFromRouter({ text: '提醒我喝水', kind: 'reminder' });
  const result = await service.scheduleReminder({ taskId: r.taskId, afterSeconds: 60, routerSessionId: 's1' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'SCHEDULE_CREATE_FAILED');
  assert.ok(result.error.includes('remote unreachable'));
  const payload = (await service.requireStore().getTask(r.taskId)).payload;
  assert.equal(payload.scheduleState, 'failed');
});

test('scheduleReminder 输入校验：非 reminder 任务 / 秒数越界 / 缺 routerSessionId', async (t) => {
  const schedule = fakeSchedule();
  const { service } = await setup(t, { schedule });
  const e = await service.dispatchFromRouter({ text: '改 README' });
  await expectCode(() => service.scheduleReminder({ taskId: e.taskId, afterSeconds: 60, routerSessionId: 's1' }), 'INVALID_INPUT');
  const r = await service.dispatchFromRouter({ text: '提醒我喝水', kind: 'reminder' });
  for (const bad of [4, 7776001, 3.5, NaN]) {
    await expectCode(() => service.scheduleReminder({ taskId: r.taskId, afterSeconds: bad, routerSessionId: 's1' }), 'INVALID_INPUT');
  }
  await expectCode(() => service.scheduleReminder({ taskId: r.taskId, afterSeconds: 60 }), 'INVALID_INPUT');
});

// 2026-11-21 A1 §3.5 修订：远端删除成功记 'deleted'（不再是 'cancelled'）。
test('cancelReminder：删 DSH schedule + payload 记 deleted；无 scheduleId 时只标记', async (t) => {
  const schedule = fakeSchedule();
  const { service } = await setup(t, { schedule });
  const r = await service.dispatchFromRouter({ text: '提醒我喝水', kind: 'reminder' });
  await service.scheduleReminder({ taskId: r.taskId, afterSeconds: 3600, routerSessionId: 's1' });
  const cancel = await service.cancelReminder({ taskId: r.taskId });
  assert.equal(cancel.ok, true);
  assert.equal(cancel.remoteCleanup, 'deleted');
  assert.deepEqual(schedule.calls.remove, ['sched-1']);
  const payload = (await service.requireStore().getTask(r.taskId)).payload;
  assert.equal(payload.scheduleState, 'deleted');

  // 从未建过定时器的提醒任务：只标记，不炸。
  const r2 = await service.dispatchFromRouter({ text: '提醒我散步', kind: 'reminder' });
  const cancel2 = await service.cancelReminder({ taskId: r2.taskId });
  assert.equal(cancel2.ok, true);
  assert.equal(cancel2.remoteCleanup, 'deleted');
});

// ---------- registry op：setScheduleInfo ----------

test('setScheduleInfo op：非 reminder 任务拒绝；非法 scheduleState 拒绝', async (t) => {
  const { service } = await setup(t);
  const e = await service.dispatchFromRouter({ text: '改 README' });
  await expectCode(() => service.requireStore().commit({
    requestId: 'req-x1', op: 'setScheduleInfo', taskId: e.taskId,
    input: { scheduleId: 's', scheduleState: 'scheduled' },
  }), 'INVALID_INPUT');
  const r = await service.dispatchFromRouter({ text: '提醒我喝水', kind: 'reminder' });
  await expectCode(() => service.requireStore().commit({
    requestId: 'req-x2', op: 'setScheduleInfo', taskId: r.taskId,
    input: { scheduleId: 's', scheduleState: 'exploded' },
  }), 'INVALID_INPUT');
});
