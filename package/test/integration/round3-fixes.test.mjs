// 评审问题清单3（2026-11-20）修复回归测试：
// Q1 CAS 重试不编造声明 / Q2 specs 校验逐路径+防 .. 逃逸 / Q3 取消提醒诚实降级 /
// Q4 到点提示带忽略指引 / Q5 AGENTS 升级前备份。
// 运行：node --test 'package/test/integration/*.test.mjs'
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile, writeFile, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';

const FIXED = new Date('2026-11-20T12:00:00Z');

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
    async events() { return { records: [], hasMore: false }; },
    async isIdle(sessionId) { return !store.get(sessionId)?.running; },
  };
}

async function setup(t, { schedule } = {}) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-r3-'));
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

async function dispatchedExecute(t, service, wsA) {
  const dispatch = await service.dispatchFromRouter({ text: '把 README 的安装步骤补全' });
  assert.equal(dispatch.ok, true);
  const detail = await service.getTaskDetail(dispatch.taskId);
  const planAbs = path.join(wsA, detail.planPath);
  const original = await readFile(planAbs, 'utf8');
  await service.updatePlan({ taskId: dispatch.taskId, text: original });
  return { dispatch, detail, planAbs };
}

// 在 finishFromRouter 首次 updatePlan 前经 updatePlan 做一次并发提交（模拟 worker
// 写盘 + revision 推进），触发 STALE_PLAN_HASH → 进入 CAS 重试路径。
function injectConcurrentWrite(service, taskId, planAbs) {
  const origUpdate = service.updatePlan.bind(service);
  let injected = false;
  service.updatePlan = async (args) => {
    if (!injected) {
      injected = true;
      const current = await readFile(planAbs, 'utf8');
      await origUpdate({ taskId, text: `${current}\n<!-- worker 并发写入的一行 -->\n` });
    }
    return origUpdate(args);
  };
  return () => { service.updatePlan = origUpdate; };
}

// ---------- Q1：CAS 重试路径不编造声明 ----------

test('Q1：unrecognized specs_note 撞并发写进重试 → 仍不写入，不得编造「无架构变更」', async (t) => {
  const { service, wsA } = await setup(t);
  const { dispatch, planAbs } = await dispatchedExecute(t, service, wsA);
  const restore = injectConcurrentWrite(service, dispatch.taskId, planAbs);
  const finish = await service.finishFromRouter({
    taskId: dispatch.taskId, conclusion: '做完了',
    specsNote: '随便写点应付一下',
  });
  restore();
  // 首轮撞锁 → 重试成功落盘结论，但 unrecognized 注记绝不写入、也不得归一编造。
  const plan = await readFile(planAbs, 'utf8');
  assert.ok(plan.includes('## 结论（主对话结单'), '重试后结论应已落盘');
  assert.ok(!plan.includes('随便写点应付一下'), 'unrecognized 注记不得写入');
  assert.ok(!plan.includes('- [x] 本次无架构或接口变更'), '不得替用户编造「无架构变更」声明（模板占位 - [ ] 不算）');
  assert.equal(finish.ok, false, 'specs 门禁应如实报缺');
  assert.equal(finish.specsRecorded, 'unrecognized', '回执与首轮一致');
});

test('Q1 对照：可归一的 specs_note 撞并发写进重试 → 正常归一写入并结单', async (t) => {
  const { service, wsA } = await setup(t);
  const { dispatch, planAbs } = await dispatchedExecute(t, service, wsA);
  const restore = injectConcurrentWrite(service, dispatch.taskId, planAbs);
  const finish = await service.finishFromRouter({
    taskId: dispatch.taskId, conclusion: '做完了',
    specsNote: '用户说没有架构变更',
  });
  restore();
  assert.equal(finish.ok, true);
  assert.equal(finish.specsRecorded, '本次无架构或接口变更');
  const plan = await readFile(planAbs, 'utf8');
  assert.ok(plan.includes('本次无架构或接口变更（用户主对话原话：用户说没有架构变更'), '归一行落盘');
  assert.ok(plan.includes('<!-- worker 并发写入的一行 -->'), '重试必须基于最新盘面，不丢并发写入');
});

// ---------- Q2：specs 磁盘校验逐路径 + 防 .. 逃逸 ----------

test('Q2：声明两个 specs 文件、第二个不存在 → 门禁点名第二个文件拒绝', async (t) => {
  const { service, wsA } = await setup(t);
  const { dispatch, planAbs } = await dispatchedExecute(t, service, wsA);
  await mkdir(path.join(wsA, 'docs', 'specs'), { recursive: true });
  await writeFile(path.join(wsA, 'docs', 'specs', 'real.md'), '# real\n');
  const original = await readFile(planAbs, 'utf8');
  await service.updatePlan({
    taskId: dispatch.taskId,
    text: original.replace(
      /(^## 架构与规范变更同步[^\n]*\n)/m,
      '$1- [x] 已同步活字典文件：docs/specs/real.md 与 docs/specs/ghost.md\n',
    ),
  });
  const finish = await service.finishFromRouter({ taskId: dispatch.taskId, conclusion: '做完了' });
  assert.equal(finish.ok, false, '第二个文件伪造不得过门禁');
  assert.ok(String(finish.message ?? '').includes('ghost.md'), `须点名第二个文件，got: ${finish.message}`);
});

test('Q2：.. 逃逸到 specs 目录外的真实文件 → 拒绝，不得穿过 stat 校验', async (t) => {
  const { service, wsA } = await setup(t);
  const { dispatch, planAbs } = await dispatchedExecute(t, service, wsA);
  await mkdir(path.join(wsA, 'docs', 'specs'), { recursive: true });
  // 目录外真实存在的文件（例如项目根的 README）：旧正则+join 可穿过。
  await writeFile(path.join(wsA, 'README.md'), '# readme\n');
  const original = await readFile(planAbs, 'utf8');
  await service.updatePlan({
    taskId: dispatch.taskId,
    text: original.replace(
      /(^## 架构与规范变更同步[^\n]*\n)/m,
      '$1- [x] 已同步活字典文件：docs/specs/../../README.md\n',
    ),
  });
  const finish = await service.finishFromRouter({ taskId: dispatch.taskId, conclusion: '做完了' });
  assert.equal(finish.ok, false, '.. 逃逸声明不得过门禁');
  assert.ok(String(finish.message ?? '').includes('不在 docs/specs/ 目录内'), `got: ${finish.message}`);
});

// ---------- Q3：取消提醒在定时服务缺失时如实告知 ----------
// 2026-11-21 主动化 v1 A1 §3.5 修订：远端清理结果不再记 'cancelled'（掩盖残留），
// 改为 'unavailable' 并进收件箱；覆盖细节见 proactive-v1-batch1.test.mjs。

test('Q3：有 scheduleId 但定时服务不可用 → 如实记 unavailable，回执说明远端可能仍触发', async (t) => {
  const { service } = await setup(t); // getSchedule = null
  const r = await service.dispatchFromRouter({ text: '提醒我喝水', kind: 'reminder' });
  // 手动给 payload 记一个 scheduleId（模拟曾建过定时器、服务现已不可用）。
  await service.requireStore().commit({
    requestId: 'req-q3',
    op: 'setScheduleInfo',
    taskId: r.taskId,
    input: { scheduleId: 'sched-q3', scheduleState: 'scheduled', scheduleError: null, triggerAt: null },
  });
  const cancel = await service.cancelReminder({ taskId: r.taskId });
  assert.equal(cancel.ok, true);
  assert.equal(cancel.remoteCleanup, 'unavailable');
  assert.ok(String(cancel.note ?? '').includes('仍会触发'), `got: ${cancel.note}`);
  const payload = (await service.requireStore().getTask(r.taskId)).payload;
  assert.equal(payload.scheduleState, 'unavailable');
  const { inbox } = await service.listDecisionInbox();
  assert.ok(inbox.some((i) => i.taskId === r.taskId && i.category === 'reminder-confirm'),
    '清理未确认的提醒必须进收件箱');
});

// ---------- Q4：到点提示带「已结单则忽略」指引 ----------

test('Q4：scheduleReminder 的到点 prompt 含忽略指引（任务已结单/不存在时不要结单）', async (t) => {
  const calls = { create: [] };
  const schedule = { async create(request) { calls.create.push(request); return { id: 's1' }; }, async remove() {} };
  const { service } = await setup(t, { schedule });
  const r = await service.dispatchFromRouter({ text: '提醒我喝水', kind: 'reminder' });
  await service.scheduleReminder({ taskId: r.taskId, afterSeconds: 600, routerSessionId: 's1' });
  const prompt = calls.create[0].prompt;
  // A3 §5.4：已取消任务不得继续派发工作内容——「已取消」进到点忽略清单。
  assert.ok(prompt.includes('已结单、已归档、已取消或不存在'), `got: ${prompt}`);
  assert.ok(prompt.includes('不要调用 fleet_finish'), '须阻止到点后对已结单任务重复结单');
});

// ---------- Q5：AGENTS 升级覆盖前先备份 ----------

test('Q5：种子升级覆盖前写备份文件，备份含升级前内容', async (t) => {
  const { service } = await setup(t);
  const home = service.home;
  await home.writeSettings({ agentsVersion: 5 });
  const userEdited = [
    '# Fleet 主对话行为规则',
    '',
    '用户自己加的一行重要约定：不要动我的自定义段落。',
  ].join('\n');
  await writeFile(home.agentsDocFile, userEdited, 'utf8');
  const result = await home.ensureAgentsDoc('# Fleet 主对话行为规则\n\n新版种子全文\n');
  assert.equal(result.upgraded, true);
  assert.ok(result.backupPath, '回执必须带备份路径');
  await access(result.backupPath); // 备份文件存在
  const backup = await readFile(result.backupPath, 'utf8');
  assert.equal(backup, userEdited, '备份=升级前原文，用户修改可找回');
  assert.equal(await readFile(home.agentsDocFile, 'utf8'), '# Fleet 主对话行为规则\n\n新版种子全文\n');
});

test('Q5 对照：已是当前版本时（written:false）不升级、不产生备份', async (t) => {
  const { service } = await setup(t); // bootstrap 已写入当前版本种子
  const home = service.home;
  const result = await home.ensureAgentsDoc('# Fleet 主对话行为规则\n\n新版种子全文\n');
  assert.equal(result.written, false);
  assert.equal(result.upgraded, false);
  assert.equal(result.backupPath, undefined);
});
