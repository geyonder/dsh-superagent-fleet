// 主动化 v1 批次 1 集成测试（2026-11-21）：统一任务分类 + A1 待决策收件箱。
// 对应 docs/主动化v1设计说明-A与B-2026-11-20.md 第 3.7 节验收清单与第 10 节批次 1。
// 运行：node --test package/test/integration/proactive-v1-batch1.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { classifyTask, deriveFocus, structuredQuestionText } from '../../host/classification.js';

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

// 会话假件：runtime 按 sessionId 可配置（runtime/pendingInput/queueLength），
// 用于驱动共享分类的三类收件箱条件。
function fakeSessions({ pathFor = () => '/tmp/x' } = {}) {
  const store = new Map(); // sessionId -> {cwd, running, active, pendingInput, queueLength, missing}
  let seq = 0;
  const calls = { created: [], prompts: [], removed: [] };
  function setRuntime(sessionId, patch = {}) {
    const cur = store.get(sessionId) ?? { sessionId, cwd: pathFor(sessionId), running: false, active: true, pendingInput: [], queueLength: 0 };
    store.set(sessionId, { ...cur, ...patch });
  }
  return {
    calls,
    setRuntime,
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
  };
}

function fakeSchedule({ removeError } = {}) {
  const calls = { create: [], remove: [] };
  const state = { removeError }; // 可变：测试中途撤掉错误以模拟「重试成功」
  let seq = 0;
  return {
    get removeError() { return state.removeError; },
    set removeError(v) { state.removeError = v; },
    calls,
    async create(request) {
      calls.create.push(request);
      return { id: `sched-${++seq}` };
    },
    async remove(id) {
      calls.remove.push(id);
      if (state.removeError) throw state.removeError;
      return { ok: true };
    },
  };
}

// 全流程脚手架：工作区 + service。
async function setup(t, { schedule, controlRoot } = {}) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-a1-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wsA = path.join(scratch, 'proj-a');
  await mkdir(wsA, { recursive: true });
  const registry = fakeRegistry([{ id: 'proj-a', path: wsA, title: 'proj-a', sessionIds: [] }]);
  const sessions = fakeSessions({ pathFor: (id) => (id === 'proj-a' ? wsA : scratch) });
  const service = new SuperagentFleetService({
    controlRoot: controlRoot ?? path.join(scratch, 'fleet-home'),
    workspaceRegistry: registry,
    sessions,
    now: () => FIXED,
    getSchedule: schedule ? () => schedule : null,
  });
  await service.bootstrap();
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  await service.adoptWorkspace({ workspaceId: 'proj-a' });
  return { service, sessions, wsA, scratch, registry };
}

// ---------- classification.js 单元面 ----------

test('classifyTask：active+waiting-user → waiting-answer；结构化问题原文透传', () => {
  const payload = { status: 'active', kind: 'execute', activeSessionId: 's1' };
  const runtime = { runtime: 'waiting-user', pendingInput: ['需要确认：用方案 A 还是方案 B？'], queueLength: 0 };
  const { focus, inboxCategory, inboxQuestion } = classifyTask(payload, runtime);
  assert.equal(inboxCategory, 'waiting-answer');
  assert.equal(inboxQuestion, '需要确认：用方案 A 还是方案 B？');
  assert.equal(focus.kind, 'waiting-decision');
});

test('classifyTask：阻塞式提问（running+pendingInput）→ waiting-answer（2026-11-22 mypc W3 发现）', () => {
  const payload = { status: 'active', kind: 'execute', activeSessionId: 's1' };
  // mypc 实测：DSH rc.3 提问工具阻塞等待回答期间 runtime 仍是 running，
  // pendingInput 是占位标记——旧判定漏掉，任务在收件箱与三态里都不可见。
  const { focus, inboxCategory, inboxQuestion } = classifyTask(
    payload,
    { runtime: 'running', pendingInput: ['question'], queueLength: 0 },
  );
  assert.equal(inboxCategory, 'waiting-answer', '阻塞式提问必须可见（T-07 类场景）');
  assert.equal(inboxQuestion, null, '占位标记不是问题原文，显示通用文案');
  assert.equal(focus.kind, 'waiting-decision', '面板三态同步落「等你决定」');
  assert.equal(focus.blockerQuestion, '执行会话提问等待你的回答');
});

test('classifyTask：阻塞式提问带真实问题原文 → 原文透传', () => {
  const { inboxCategory, inboxQuestion } = classifyTask(
    { status: 'active' },
    { runtime: 'running', pendingInput: ['用方案 A 还是方案 B？'], queueLength: 0 },
  );
  assert.equal(inboxCategory, 'waiting-answer');
  assert.equal(inboxQuestion, '用方案 A 还是方案 B？');
});

test('classifyTask：running 无 pendingInput 仍不进收件箱（原判定不变）', () => {
  assert.equal(
    classifyTask({ status: 'active' }, { runtime: 'running', queueLength: 0 }).inboxCategory,
    null,
  );
});

test('classifyTask：无结构化问题时 inboxQuestion=null（通用文案，不伪造问题）', () => {
  const { inboxCategory, inboxQuestion } = classifyTask(
    { status: 'active' },
    { runtime: 'waiting-user', pendingInput: [], queueLength: 0 },
  );
  assert.equal(inboxCategory, 'waiting-answer');
  assert.equal(inboxQuestion, null);
});

test('classifyTask：active+idle+空队列 → awaiting-review；队列非空不进', () => {
  const payload = { status: 'active' };
  assert.equal(classifyTask(payload, { runtime: 'idle', queueLength: 0 }).inboxCategory, 'awaiting-review');
  assert.equal(classifyTask(payload, { runtime: 'idle', queueLength: 2 }).inboxCategory, null);
});

test('classifyTask：断线/失效/运行中不进收件箱两类', () => {
  const payload = { status: 'active' };
  for (const rt of ['running', 'disconnected', 'stale', 'unknown']) {
    assert.equal(classifyTask(payload, { runtime: rt, queueLength: 0 }).inboxCategory, null,
      `runtime=${rt} 不应进入收件箱`);
  }
});

test('classifyTask：blocked 与交接中断留在异常分组，不混进等你回答/等你验收', () => {
  const blocked = classifyTask(
    { status: 'blocked', lastError: { message: '等用户拍板' } },
    { runtime: 'waiting-user', pendingInput: ['问题'], queueLength: 0 },
  );
  assert.equal(blocked.inboxCategory, null); // blocked 不属于收件箱三类
  assert.equal(blocked.focus.kind, 'waiting-decision'); // 面板异常分组仍在

  const opOpen = classifyTask(
    { status: 'active', operation: { kind: 'handoff', phase: 'prepared', operationId: 'op1', requestId: 'r1' } },
    { runtime: 'idle', queueLength: 0 },
  );
  assert.equal(opOpen.inboxCategory, null, '有未完成交接操作时不得进入待验收');
  assert.equal(opOpen.focus.kind, 'needs-attention');
});

test('classifyTask：reminder 清理不明确 → reminder-confirm（覆盖已取消任务）', () => {
  for (const scheduleState of ['unavailable', 'failed', 'unknown']) {
    assert.equal(
      classifyTask({ status: 'cancelled', kind: 'reminder', scheduleState }, null).inboxCategory,
      'reminder-confirm',
      `scheduleState=${scheduleState} 应进收件箱`,
    );
  }
  for (const scheduleState of ['scheduled', 'deleted', 'cancelled', undefined]) {
    assert.equal(
      classifyTask({ status: 'cancelled', kind: 'reminder', scheduleState }, null).inboxCategory,
      null,
      `scheduleState=${String(scheduleState)} 不应进收件箱`,
    );
  }
});

test('classifyTask：定时器仍在排程的提醒不是「等你验收」；未设置定时器的提醒仍可见', () => {
  const idle = { runtime: 'idle', queueLength: 0 };
  assert.equal(
    classifyTask({ status: 'active', kind: 'reminder', scheduleState: 'scheduled' }, idle).inboxCategory,
    null,
    '等触发的提醒不该灌进收件箱',
  );
  assert.equal(
    classifyTask({ status: 'active', kind: 'reminder', scheduleState: undefined }, idle).inboxCategory,
    'awaiting-review',
    '派发了却从没设上定时器的提醒必须暴露给用户',
  );
  // 面板三状态焦点不受收件箱例外影响（保持旧分组行为）。
  assert.equal(
    classifyTask({ status: 'active', kind: 'reminder', scheduleState: 'scheduled' }, idle).focus.kind,
    'awaiting-review',
  );
});

test('deriveFocus 语义与上移前一致（回归锚点）', () => {
  assert.equal(deriveFocus({ status: 'completed' }, null).kind, 'awaiting-review');
  assert.equal(deriveFocus({ status: 'active' }, { runtime: 'running' }).kind, null);
  assert.equal(deriveFocus({ status: 'active' }, { runtime: 'stale' }).kind, 'needs-attention');
});

test('structuredQuestionText：只认字符串与 {text} 形状，压缩空白，截断到 200', () => {
  assert.equal(structuredQuestionText({ pendingInput: ['  a\n b  '] }), 'a b');
  assert.equal(structuredQuestionText({ pendingInput: [{ text: 'hi' }, 'ignored'] }), 'hi');
  assert.equal(structuredQuestionText({ pendingInput: [{ foo: 1 }] }), null);
  assert.equal(structuredQuestionText({}), null);
  const long = 'x'.repeat(300);
  const got = structuredQuestionText({ pendingInput: [long] });
  assert.equal(got.length, 200);
  assert.ok(got.startsWith('…'));
});

// ---------- 服务层：listDecisionInbox / panelHome 一致性 ----------

test('A1 §3.7：waiting-user 显示结构化问题原文；active+idle+空队列进入待验收', async (t) => {
  const { service, sessions } = await setup(t);
  const d1 = await service.dispatchFromRouter({ text: '补全 README 安装步骤' });
  sessions.setRuntime(d1.sessionId, { pendingInput: ['请确认写入范围：只改 README 吗？'] });
  // 同工作区第二个任务用 query（D-041：query 不占用 execute 互斥）。
  const d2 = await service.dispatchFromRouter({ text: '整理测试目录', kind: 'query' });
  sessions.setRuntime(d2.sessionId, { running: false, pendingInput: [], queueLength: 0 }); // idle 且队列空

  const { inbox, counts } = await service.listDecisionInbox();
  const waiting = inbox.find((i) => i.taskId === d1.taskId);
  const review = inbox.find((i) => i.taskId === d2.taskId);
  assert.equal(waiting?.category, 'waiting-answer');
  assert.equal(waiting?.questionRaw, true);
  assert.equal(waiting?.text, '请确认写入范围：只改 README 吗？');
  assert.equal(waiting?.evidence, 'session-runtime');
  assert.equal(review?.category, 'awaiting-review');
  assert.equal(counts.waitingAnswer, 1);
  assert.equal(counts.awaitingReview, 1);
});

test('A1 §3.4：回报从未发送（回报环失败/缺失）时任务仍进入待验收', async (t) => {
  const { service, sessions } = await setup(t);
  const d = await service.dispatchFromRouter({ text: '做点活' });
  sessions.setRuntime(d.sessionId, { running: false });
  // 无任何回报记录、无 progress 缓存：分类只看任务+会话状态（A1 §3.4）。
  const { inbox } = await service.listDecisionInbox();
  assert.ok(inbox.some((i) => i.taskId === d.taskId && i.category === 'awaiting-review'),
    '没有回报回执的任务必须仍可见');
});

test('A1 §3.7：面板与收件箱对同一任务给出同一分类', async (t) => {
  const { service, sessions } = await setup(t);
  const d = await service.dispatchFromRouter({ text: '补全 README 安装步骤' });
  sessions.setRuntime(d.sessionId, { pendingInput: ['确认一下范围'] });
  const home = await service.panelHome();
  const { inbox } = await service.listDecisionInbox();
  const panelTask = home.inbox.find((i) => i.taskId === d.taskId);
  const apiItem = inbox.find((i) => i.taskId === d.taskId);
  assert.ok(panelTask && apiItem);
  assert.equal(panelTask.category, apiItem.category);
  assert.equal(panelTask.text, apiItem.text);
  // 三状态分组与收件箱互不矛盾：waiting-user 的 active 任务同时是「等待我拍板」。
  assert.ok(home.groups.waitingDecision.some((task) => task.taskId === d.taskId));
  assert.equal(home.inboxCounts.waitingAnswer, 1);
});

test('A1 §3.7：空收件箱返回空数组', async (t) => {
  const { service } = await setup(t);
  const { inbox, counts } = await service.listDecisionInbox();
  assert.deepEqual(inbox, []);
  assert.equal(counts.total, 0);
  const home = await service.panelHome();
  assert.deepEqual(home.inbox, []);
  assert.equal(home.inboxCounts.total, 0);
});

// ---------- 提醒远端清理状态持久化（A1 §3.5） ----------

test('A1 §3.5：unavailable 持久化并进收件箱；重启（重建 service）后仍保留', async (t) => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-a1-restart-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const controlRoot = path.join(scratch, 'fleet-home');
  const wsA = path.join(scratch, 'proj-a');
  await mkdir(wsA, { recursive: true });

  // 定时服务可动态摘除：建定时器时可用，取消时不可用（服务重启/缺失）。
  let scheduleSvc = fakeSchedule();
  const buildService = () => new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: fakeRegistry([{ id: 'proj-a', path: wsA, title: 'proj-a', sessionIds: [] }]),
    sessions: fakeSessions({ pathFor: () => wsA }),
    now: () => FIXED,
    getSchedule: () => scheduleSvc,
  });
  const service = buildService();
  await service.bootstrap();
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  await service.adoptWorkspace({ workspaceId: 'proj-a' });
  const r = await service.dispatchFromRouter({ text: '提醒我喝水', kind: 'reminder' });
  await service.scheduleReminder({ taskId: r.taskId, afterSeconds: 600, routerSessionId: 'main-1' });

  scheduleSvc = null; // 取消时定时服务不可用
  const cancel = await service.cancelReminder({ taskId: r.taskId });
  assert.equal(cancel.ok, true);
  assert.equal(cancel.remoteCleanup, 'unavailable');

  // 重启：新建 service 读同一控制目录，状态仍保留（§3.7：unavailable/failed/unknown 重启后仍保留）。
  const revived = buildService();
  const payload = (await revived.requireStore().getTask(r.taskId)).payload;
  assert.equal(payload.scheduleState, 'unavailable');
  assert.ok(payload.scheduleSyncedAt, '观察时间（scheduleSyncedAt）必须持久化');
  const { inbox } = await revived.listDecisionInbox();
  const item = inbox.find((i) => i.taskId === r.taskId);
  assert.equal(item?.category, 'reminder-confirm');
  assert.equal(item?.scheduleState, 'unavailable');
  assert.equal(item?.observedAt, payload.scheduleSyncedAt);
});

test('A1 §3.5：删除明确失败 → failed 进收件箱；重试成功 → deleted，条目消失', async (t) => {
  const boom = Object.assign(new Error('remote 500'), { code: 'REMOTE_ERROR' });
  const schedule = fakeSchedule({ removeError: boom });
  const { service } = await setup(t, { schedule });
  const r = await service.dispatchFromRouter({ text: '提醒我散步', kind: 'reminder' });
  await service.scheduleReminder({ taskId: r.taskId, afterSeconds: 600, routerSessionId: 'main-1' });

  const first = await service.cancelReminder({ taskId: r.taskId });
  assert.equal(first.ok, false);
  assert.equal(first.remoteCleanup, 'failed');
  let payload = (await service.requireStore().getTask(r.taskId)).payload;
  assert.equal(payload.scheduleState, 'failed');
  assert.equal(payload.scheduleError, 'remote 500');

  let { inbox } = await service.listDecisionInbox();
  assert.ok(inbox.some((i) => i.taskId === r.taskId && i.category === 'reminder-confirm'));

  // 重试入口（面板重试走同一实现）：撤掉错误再试 → deleted，提醒条目消失。
  // （任务本体仍是 active：fleet_remind_cancel 语义是「任务本身不受影响」，
  // 任务残留可见是既有生命周期行为，不属于 A1 收件箱范围。）
  schedule.removeError = null;
  const retry = await service.cancelReminder({ taskId: r.taskId });
  assert.equal(retry.ok, true);
  assert.equal(retry.remoteCleanup, 'deleted');
  payload = (await service.requireStore().getTask(r.taskId)).payload;
  assert.equal(payload.scheduleState, 'deleted');
  ({ inbox } = await service.listDecisionInbox());
  assert.ok(!inbox.some((i) => i.taskId === r.taskId && i.category === 'reminder-confirm'),
    '重试成功后提醒条目必须消失');
});

test('A1 §3.5：中止/超时类删除错误 → unknown（结果无法确认，不谎称明确失败）', async (t) => {
  const aborted = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
  const schedule = fakeSchedule({ removeError: aborted });
  const { service } = await setup(t, { schedule });
  const r = await service.dispatchFromRouter({ text: '提醒我站会', kind: 'reminder' });
  await service.scheduleReminder({ taskId: r.taskId, afterSeconds: 600, routerSessionId: 'main-1' });
  const result = await service.cancelReminder({ taskId: r.taskId });
  assert.equal(result.remoteCleanup, 'unknown');
  const payload = (await service.requireStore().getTask(r.taskId)).payload;
  assert.equal(payload.scheduleState, 'unknown');
  const { inbox } = await service.listDecisionInbox();
  assert.ok(inbox.some((i) => i.taskId === r.taskId && i.category === 'reminder-confirm'));
});

test('A1 §3.5：scheduled（定时器仍在）不进收件箱；从未建定时器记 deleted，不归第 3 类', async (t) => {
  const schedule = fakeSchedule();
  const { service } = await setup(t, { schedule });
  const r = await service.dispatchFromRouter({ text: '提醒我喝水', kind: 'reminder' });
  await service.scheduleReminder({ taskId: r.taskId, afterSeconds: 600, routerSessionId: 'main-1' });
  const { inbox } = await service.listDecisionInbox();
  assert.ok(!inbox.some((i) => i.taskId === r.taskId), '定时器仍存在时不进收件箱');

  // 从未建过定时器的提醒任务：清理记 deleted（无残留），任务本体仍是 active 的
  // 挂起提醒（定时器从未设上，需要用户处理），但归类是待验收类，不是第 3 类。
  const r2 = await service.dispatchFromRouter({ text: '提醒我拉伸', kind: 'reminder' });
  const cleanup = await service.cancelReminder({ taskId: r2.taskId });
  assert.equal(cleanup.remoteCleanup, 'deleted');
  const payload = (await service.requireStore().getTask(r2.taskId)).payload;
  assert.equal(payload.scheduleState, 'deleted');
  const { inbox: inbox2 } = await service.listDecisionInbox();
  const item = inbox2.find((i) => i.taskId === r2.taskId);
  assert.ok(item, '从没设上定时器的提醒必须暴露给用户');
  assert.notEqual(item.category, 'reminder-confirm');
});

test('cancelReminder 输入校验：非 reminder 任务拒绝；任务不存在拒绝', async (t) => {
  const { service } = await setup(t);
  const e = await service.dispatchFromRouter({ text: '改 README' });
  await expectCode(() => service.cancelReminder({ taskId: e.taskId }), 'INVALID_INPUT');
  await expectCode(() => service.cancelReminder({ taskId: 'T-20990101-99' }), 'TASK_NOT_FOUND');
});

test('setScheduleInfo op：接受 deleted/unknown，仍拒绝未知状态', async (t) => {
  const { service } = await setup(t);
  const r = await service.dispatchFromRouter({ text: '提醒我喝水', kind: 'reminder' });
  for (const state of ['deleted', 'unknown']) {
    await service.requireStore().commit({
      requestId: `req-${state}`, op: 'setScheduleInfo', taskId: r.taskId,
      input: { scheduleState: state, scheduleError: null },
    });
    const payload = (await service.requireStore().getTask(r.taskId)).payload;
    assert.equal(payload.scheduleState, state);
  }
  await expectCode(() => service.requireStore().commit({
    requestId: 'req-bad', op: 'setScheduleInfo', taskId: r.taskId,
    input: { scheduleState: 'exploded' },
  }), 'INVALID_INPUT');
});
