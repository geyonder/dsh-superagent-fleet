// 主动化 v1 批次 2 集成测试（2026-11-21）：A3 取消逃生门 + A4 按类型放开互斥复验。
// 对应 docs/主动化v1设计说明-A与B-2026-11-20.md 第 5、6 节与第 10 节批次 2。
// 运行：node --test package/test/integration/proactive-v1-batch2.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { SessionAdapter } from '../../host/sessions.js';
import { FleetRegistryError } from '../../host/registry.js';

const FIXED = new Date('2026-11-21T10:00:00Z');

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

// 会话假件：runtime 可配置；stopAgent 行为可配置（默认 stopped），调用留痕。
function fakeSessions({ pathFor = () => '/tmp/x', stopBehavior } = {}) {
  const store = new Map();
  let seq = 0;
  const calls = { created: [], prompts: [], stopped: [] };
  const behavior = { ...stopBehavior };
  function setRuntime(sessionId, patch = {}) {
    const cur = store.get(sessionId) ?? { sessionId, cwd: pathFor(sessionId), running: false, active: true, pendingInput: [], queueLength: 0 };
    store.set(sessionId, { ...cur, ...patch });
  }
  return {
    calls,
    setRuntime,
    behavior,
    async list() { return [...store.values()]; },
    async get(sessionId) {
      const s = store.get(sessionId);
      return s ? { sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true } : null;
    },
    async runtimeOf(sessionId) {
      const s = store.get(sessionId);
      if (!s || s.missing) {
        return { sessionId, exists: false, running: false, active: false, pendingInput: [], queueLength: 0, runtime: 'stale' };
      }
      const runtime = s.running ? 'running'
        : (s.pendingInput?.length ?? 0) > 0 ? 'waiting-user'
          : s.active ? 'idle' : 'disconnected';
      return {
        sessionId, exists: true, running: s.running, active: s.active,
        pendingInput: s.pendingInput ?? [], queueLength: s.queueLength ?? 0, runtime,
      };
    },
    async create(request) {
      const sessionId = request.sessionId ?? `session-${String(++seq).padStart(3, '0')}`;
      store.set(sessionId, { sessionId, cwd: request.cwd ?? pathFor(String(request.workspaceId ?? '')), running: false, active: true, pendingInput: [], queueLength: 0 });
      calls.created.push(request);
      return { sessionId, agentPreset: request.agentPreset ?? null };
    },
    async rename() { return { title: 'x', seq: 1 }; },
    async prompt({ sessionId, requestId, mode, text }) {
      calls.prompts.push({ sessionId, requestId, mode, text });
      return { accepted: true };
    },
    async events() { return { records: [], hasMore: false }; },
    async isIdle(sessionId) {
      const s = store.get(sessionId);
      return !s || !s.running;
    },
    // A3 §5.3：宿主 Agent 取消原语的同形假件。
    async stopAgent(sessionId) {
      calls.stopped.push(sessionId);
      if (behavior.throw) throw behavior.throw;
      if (behavior.result) return behavior.result;
      return { state: 'stopped' };
    },
  };
}

function fakeSchedule() {
  const calls = { create: [], remove: [] };
  let seq = 0;
  return {
    calls,
    async create(request) { calls.create.push(request); return { id: `sched-${++seq}` }; },
    async remove(id) { calls.remove.push(id); return { ok: true }; },
  };
}

async function setup(t, { schedule } = {}) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-a3-'));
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
  return { service, sessions, wsA, scratch, registry, controlRoot: path.join(scratch, 'fleet-home') };
}

// ---------- A3 §5.6：运行态不再阻塞取消；两个结果分别报告 ----------

test('A3：running 会话的 active 任务可取消；sessionStop=stopped；旧会话标识保存、绑定清空', async (t) => {
  const { service, sessions } = await setup(t);
  const d = await service.dispatchFromRouter({ text: '把 README 的安装步骤补全' });
  sessions.setRuntime(d.sessionId, { running: true });

  const result = await service.cancelTask({ taskId: d.taskId, userConfirmed: true });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.sessionStop.state, 'stopped');
  assert.deepEqual(sessions.calls.stopped, [d.sessionId], '必须用取消前的会话标识调用停止');
  assert.match(result.note, /取消跟踪/);
  assert.doesNotMatch(result.note, /未确认/);

  const payload = (await service.requireStore().getTask(d.taskId)).payload;
  assert.equal(payload.status, 'cancelled');
  assert.equal(payload.activeSessionId, null);
  assert.equal(payload.cancelledSessionId, d.sessionId, '旧执行会话标识必须持久化');
  // 迟到观测：观测表清理，任务不再被回报扫描命中（A3 §5.2）。
  const before = sessions.calls.prompts.length;
  await service.sweepWorkerReports();
  assert.equal(sessions.calls.prompts.length, before, '已取消任务不得再收到回报投递');
});

test('A3：waiting-user 会话可取消（旧 sessionIdle 守卫已移除）', async (t) => {
  const { service, sessions } = await setup(t);
  const d = await service.dispatchFromRouter({ text: '跑一个长任务' });
  sessions.setRuntime(d.sessionId, { pendingInput: ['需要你确认目录名'] });
  const result = await service.cancelTask({ taskId: d.taskId, userConfirmed: true });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.sessionStop.state, 'stopped');
});

test('A3 §5.2：存在未完成交接操作时取消成功，操作在同一份 payload 内作废', async (t) => {
  const { service, sessions } = await setup(t);
  const d = await service.dispatchFromRouter({ text: '整理文档' });
  // 手动构造一个未完成 handoff operation（模拟交接中断的中间态）。
  await service.requireStore().commit({
    requestId: 'req-op-open', op: 'handoffUpdate', taskId: d.taskId,
    input: {
      operation: { operationId: 'op-h1', kind: 'handoff', requestId: 'req-h1', phase: 'prepared' },
      activeSessionId: d.sessionId,
    },
  });
  const result = await service.cancelTask({ taskId: d.taskId, userConfirmed: true });
  assert.equal(result.ok, true);
  const payload = (await service.requireStore().getTask(d.taskId)).payload;
  assert.equal(payload.status, 'cancelled');
  assert.equal(payload.operation.phase, 'cancelled', '未完成操作必须作废，不得残留 open 状态');
});

test('A3 §5.3：Agent 停止 unavailable/failed 时取消仍然有效，note 如实说明未确认', async (t) => {
  for (const behavior of [
    { result: { state: 'unavailable', error: { code: 'AGENT_NOT_FOUND', message: 'no live agent handle' } } },
    { result: { state: 'failed', error: { code: 'X', message: 'boom' } } },
  ]) {
    const { service, sessions } = await setup(t);
    const d = await service.dispatchFromRouter({ text: '跑一个任务' });
    sessions.behavior.result = behavior.result;
    const result = await service.cancelTask({ taskId: d.taskId, userConfirmed: true });
    assert.equal(result.ok, true, '停止失败不得影响取消结果');
    assert.equal(result.sessionStop.state, behavior.result.state);
    assert.match(result.note, /停止未确认/, `state=${behavior.result.state} 时必须如实提示`);
    const payload = (await service.requireStore().getTask(d.taskId)).payload;
    assert.equal(payload.status, 'cancelled');
  }
});

test('A3 §5.2：取消后迟到的完成声明与追加派发被拒绝', async (t) => {
  const { service, sessions } = await setup(t);
  const d = await service.dispatchFromRouter({ text: '做活' });
  await service.cancelTask({ taskId: d.taskId, userConfirmed: true });
  await expectCode(() => service.completeTask({ taskId: d.taskId }), 'TRANSITION_REJECTED');
  await expectCode(
    () => service.steerFromRouter({ taskId: d.taskId, text: '再补一刀' }),
    'INVALID_INPUT',
  );
});

test('A3 §5.2：带版本号的原子更新——并发改动触发 STALE_REVISION 时重读重试', async (t) => {
  const { service } = await setup(t);
  const d = await service.dispatchFromRouter({ text: '做活' });
  const store = service.requireStore();
  const originalCommit = store.commit.bind(store);
  let injected = false;
  store.commit = async (request) => {
    if (request.op === 'cancel' && !injected) {
      injected = true;
      throw new FleetRegistryError('STALE_REVISION', 'simulated concurrent change');
    }
    return originalCommit(request);
  };
  const result = await service.cancelTask({ taskId: d.taskId, userConfirmed: true });
  assert.equal(result.ok, true, '重读后应重试成功');
  const payload = (await store.getTask(d.taskId)).payload;
  assert.equal(payload.status, 'cancelled');
});

test('A3：已取消任务重复取消=幂等无操作；completed 任务拒绝取消', async (t) => {
  const { service, wsA } = await setup(t);
  const d = await service.dispatchFromRouter({ text: '补全 README 安装步骤' });
  await service.cancelTask({ taskId: d.taskId, userConfirmed: true });
  const again = await service.cancelTask({ taskId: d.taskId, userConfirmed: true });
  assert.equal(again.ok, true);
  assert.equal(again.alreadyCancelled, true);

  const planAbs = path.join(wsA, (await service.getTaskDetail(d.taskId)).planPath);
  await stat(planAbs); // plan 文件仍在
  // completed 拒绝：造一个走完结单门禁的任务再试取消。
  const d2 = await service.dispatchFromRouter({ text: '再补一句安装说明' });
  const detail2 = await service.getTaskDetail(d2.taskId);
  const plan2 = await readFile(path.join(wsA, detail2.planPath), 'utf8');
  const filled2 = plan2.replace(
    /(^## 架构与规范变更同步[^\n]*\n)/m,
    '$1- [x] 本次无架构或接口变更\n',
  );
  await service.updatePlan({ taskId: d2.taskId, text: filled2 });
  const finish = await service.finishFromRouter({ taskId: d2.taskId, conclusion: '做完了' });
  assert.equal(finish.ok, true, `结单应成功: ${JSON.stringify(finish)}`);
  await expectCode(() => service.cancelTask({ taskId: d2.taskId, userConfirmed: true }), 'TRANSITION_REJECTED');
});

test('A3 §5.6：取消不回滚已写入产物（plan.md 原样保留）', async (t) => {
  const { service, wsA } = await setup(t);
  const d = await service.dispatchFromRouter({ text: '补全 README 安装步骤' });
  const detail = await service.getTaskDetail(d.taskId);
  const planAbs = path.join(wsA, detail.planPath);
  const original = await readFile(planAbs, 'utf8');
  await service.updatePlan({ taskId: d.taskId, text: `${original}\n## 验证证据\n\n- [x] 退出状态：0｜输出摘要：ok（2026-11-21T10:00:00Z）\n` });
  await service.cancelTask({ taskId: d.taskId, userConfirmed: true });
  const after = await readFile(planAbs, 'utf8');
  assert.ok(after.includes('验证证据'), '取消不得回滚已写入的任务文件');
});

test('A3：无 userConfirmed 拒绝（确认语义保留）', async (t) => {
  const { service } = await setup(t);
  const d = await service.dispatchFromRouter({ text: '做活' });
  await expectCode(() => service.cancelTask({ taskId: d.taskId }), 'CONFIRMATION_REQUIRED');
});

// ---------- A3 §5.4：提醒任务的取消联动远端清理 ----------

test('A3 §5.4：取消提醒任务先原子取消，再删远端定时器并持久化 deleted', async (t) => {
  const schedule = fakeSchedule();
  const { service } = await setup(t, { schedule });
  const r = await service.dispatchFromRouter({ text: '提醒我喝水', kind: 'reminder' });
  await service.scheduleReminder({ taskId: r.taskId, afterSeconds: 600, routerSessionId: 'main-1' });

  const result = await service.cancelTask({ taskId: r.taskId, userConfirmed: true });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.reminderCleanup.state, 'deleted');
  assert.deepEqual(schedule.calls.remove, ['sched-1']);
  const payload = (await service.requireStore().getTask(r.taskId)).payload;
  assert.equal(payload.scheduleState, 'deleted');
});

test('A3 §5.4：定时服务不可用时提醒取消仍成功，远端残留如实记 unavailable', async (t) => {
  let scheduleSvc = fakeSchedule();
  const { service } = await setup(t);
  // 临时给 service 换一个可摘除的 schedule thunk。
  service.getSchedule = () => scheduleSvc;
  const r = await service.dispatchFromRouter({ text: '提醒我散步', kind: 'reminder' });
  await service.scheduleReminder({ taskId: r.taskId, afterSeconds: 600, routerSessionId: 'main-1' });
  scheduleSvc = null;
  const result = await service.cancelTask({ taskId: r.taskId, userConfirmed: true });
  assert.equal(result.ok, true, '远端清理失败不得影响取消');
  assert.equal(result.reminderCleanup.state, 'unavailable');
  const payload = (await service.requireStore().getTask(r.taskId)).payload;
  assert.equal(payload.scheduleState, 'unavailable');
  const { inbox } = await service.listDecisionInbox();
  assert.ok(inbox.some((i) => i.taskId === r.taskId && i.category === 'reminder-confirm'),
    '取消任务后的远端残留仍要进收件箱（可重试）');
});

// ---------- A3 §5.5：complete 守卫补齐队列判断 ----------

test('A3 §5.5：complete 在执行会话运行中或队列非空时拒绝', async (t) => {
  const { service, sessions, wsA } = await setup(t);
  const d = await service.dispatchFromRouter({ text: '补全 README 安装步骤' });
  const detail = await service.getTaskDetail(d.taskId);
  const planAbs = path.join(wsA, detail.planPath);
  const original = await readFile(planAbs, 'utf8');
  const filled = original.replace(
    /(^## 验证证据[^\n]*\n)/m,
    '$1- [x] 退出状态：0｜输出摘要：ok（2026-11-21T10:00:00Z）\n',
  ).replace(
    /(^## 架构与规范变更同步[^\n]*\n)/m,
    '$1- [x] 本次无架构或接口变更\n',
  );
  await service.updatePlan({ taskId: d.taskId, text: filled });

  sessions.setRuntime(d.sessionId, { running: true });
  await expectCode(() => service.completeTask({ taskId: d.taskId }), 'TRANSITION_REJECTED');

  sessions.setRuntime(d.sessionId, { running: false, queueLength: 2 });
  await expectCode(() => service.completeTask({ taskId: d.taskId }), 'TRANSITION_REJECTED');

  sessions.setRuntime(d.sessionId, { running: false, queueLength: 0 });
  const finish = await service.finishFromRouter({ taskId: d.taskId, conclusion: '做完了' });
  assert.equal(finish.ok, true, 'idle 且队列清空后允许结单');
});

// ---------- A4 §6：按类型放开互斥——组合回归 ----------

test('A4：execute×execute 拒绝（快速失败 WORKSPACE_BUSY）', async (t) => {
  const { service } = await setup(t);
  await service.dispatchFromRouter({ text: '第一个执行任务' });
  await expectCode(() => service.dispatchFromRouter({ text: '第二个执行任务' }), 'WORKSPACE_BUSY');
});

test('A4：execute+query 允许；execute+reminder 允许', async (t) => {
  const { service } = await setup(t);
  const e = await service.dispatchFromRouter({ text: '执行任务跑着' });
  assert.equal(e.ok, true);
  const q = await service.dispatchFromRouter({ text: '顺手查一下测试目录结构', kind: 'query' });
  assert.equal(q.ok, true, 'query 不被 execute 阻塞（D-041）');
  const r = await service.dispatchFromRouter({ text: '一小时后提醒我看结果', kind: 'reminder' });
  assert.equal(r.ok, true, 'reminder 不被 execute 阻塞（D-041）');
});

test('A4：query+query 允许；reminder+reminder 允许', async (t) => {
  const { service } = await setup(t);
  const q1 = await service.dispatchFromRouter({ text: '查一下依赖版本', kind: 'query' });
  const q2 = await service.dispatchFromRouter({ text: '再查一下目录结构', kind: 'query' });
  assert.equal(q1.ok, true);
  assert.equal(q2.ok, true, '两个只读查询互不阻塞');
  const r1 = await service.dispatchFromRouter({ text: '提醒我喝水', kind: 'reminder' });
  const r2 = await service.dispatchFromRouter({ text: '提醒我拉伸', kind: 'reminder' });
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true, '两个提醒互不阻塞');
});

// ---------- SessionAdapter.stopAgent 单元面（真实适配器 + 假 ctx） ----------

test('SessionAdapter.stopAgent：ctx.reflect.get("agents") 命中句柄 → cancel({kind:user}) → stopped', () => {
  const cancels = [];
  const agents = { get: (id) => (id === 'session-9' ? { cancel: (cause) => cancels.push({ id, cause }) } : null) };
  const adapter = new SessionAdapter({ reflect: { get: (name) => (name === 'agents' ? agents : undefined) } });
  const result = adapter.stopAgent('session-9');
  assert.deepEqual(result, { state: 'stopped' });
  assert.deepEqual(cancels, [{ id: 'session-9', cause: { kind: 'user' } }]);
});

test('SessionAdapter.stopAgent：服务缺失/句柄不存在/句柄异常 → unavailable；cancel 抛错 → failed', () => {
  const noService = new SessionAdapter({});
  assert.equal(noService.stopAgent('s1').state, 'unavailable');

  const noHandle = new SessionAdapter({ reflect: { get: () => ({ get: () => null }) } });
  const r2 = noHandle.stopAgent('s2');
  assert.equal(r2.state, 'unavailable');
  assert.equal(r2.error.code, 'AGENT_NOT_FOUND');

  const throwsOnGet = new SessionAdapter({ reflect: { get: () => ({ get: () => { throw new Error('registry exploded'); } }) } });
  const r3 = throwsOnGet.stopAgent('s3');
  assert.equal(r3.state, 'unavailable');
  assert.equal(r3.error.code, 'AGENT_LOOKUP_FAILED');

  const cancelThrows = new SessionAdapter({
    reflect: { get: () => ({ get: () => ({ cancel: () => { throw Object.assign(new Error('abort failed'), { code: 'ABORT_FAILED' }); } }) }) },
  });
  const r4 = cancelThrows.stopAgent('s4');
  assert.equal(r4.state, 'failed');
  assert.equal(r4.error.code, 'ABORT_FAILED');
});
