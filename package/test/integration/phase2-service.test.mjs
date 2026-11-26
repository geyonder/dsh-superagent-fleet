// 阶段 2 集成测试：真实 SessionController（synthetic Agent）+ 临时控制目录。
// 运行：node --test 'package/test/integration/*.test.mjs'
// 对照 docs/MVP实现设计.md 第 4 节阶段 2 验证方式：accepted ≠ 完成；
// 面板查询不污染对话日志；全部守卫与错误映射可复现。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createRuntime } from '../../../spikes/session/runtime.mjs';
import { SuperagentFleetService } from '../../host/service.js';
import { SessionAdapter } from '../../host/sessions.js';
import { buildRouteTable, registerRoutes, mapError } from '../../host/routes.js';
import { buildCommandDefinitions } from '../../host/commands.js';
import { buildToolDefinitions } from '../../host/tools.js';

const FIXED = new Date('2026-11-16T10:00:00Z');

async function expectCode(fn, code) {
  await assert.rejects(fn, (error) => {
    assert.ok(error && typeof error.code === 'string', `expected coded error, got ${error}`);
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    return true;
  });
}


// A3 §5.5 起结单要求等待队列清空：把 synthetic agent 里未消费的 queue 消息排空
//（模拟 worker 真正跑完派发内容后回到空闲）。
function drainQueue(runtime, sessionId) {
  const agent = runtime.liveAgents.get(sessionId);
  if (!agent) return;
  for (;;) {
    try { agent.drain('queue'); } catch { break; }
  }
}

// 一次性现场：隔离 DSH 运行时 + 临时控制目录 + 已初始化的服务 + 登记好的工作区。
async function setup(t) {
  const runtime = await createRuntime(t);
  const root = await mkdtemp(path.join(os.tmpdir(), 'fleet-svc-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = new SuperagentFleetService({
    controlRoot: root,
    sessions: new SessionAdapter(runtime.ctx),
    now: () => FIXED,
  });
  await service.initialize({ timezone: 'Asia/Shanghai' });
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）

  const wsPath = runtime.cwdFor('proj-a');
  await mkdir(wsPath, { recursive: true });
  await service.registerWorkspace({ workspaceId: 'proj-a', workspacePath: wsPath });
  await runtime.controller.create({ sessionId: 'session-alpha', cwd: wsPath });

  return { runtime, root, service, wsPath };
}

// 草稿 + 绑定（draft → planned），返回创建回执。
async function plannedTask(service) {
  const create = await service.createTask({ workspaceId: 'proj-a', title: '接入新的搜索 Provider', writeScopes: ['src/'] });
  await service.bindSession({ taskId: create.taskId, sessionId: 'session-alpha' });
  return create;
}

// 阶段 B 门禁占位文本（planSkeleton）与填好后的记录。
const EVIDENCE_PLACEHOLDER = '- [ ] `（验证命令）`｜退出状态：（待填）｜输出摘要：（待填）';
const EVIDENCE_FILLED = '- [x] `npm test`｜退出状态：0｜输出摘要：64/64 通过';
const SPECS_PLACEHOLDER = '- [ ] 本次无架构或接口变更';
const SPECS_FILLED = '- [x] 本次无架构或接口变更';

// 把 plan 的验证证据与 specs 同步声明填好（走 updatePlan CAS）。
async function checkEvidence(service, taskId) {
  const plan = await service.getPlan(taskId);
  const detail = await service.getTaskDetail(taskId);
  let edited = plan.text.replace(EVIDENCE_PLACEHOLDER, EVIDENCE_FILLED);
  edited = edited.replace(SPECS_PLACEHOLDER, SPECS_FILLED);
  assert.notEqual(edited, plan.text, 'plan skeleton must contain the evidence/specs placeholders');
  return service.updatePlan({
    taskId,
    text: edited,
    expectedRevision: detail.revision,
    expectedPlanHash: plan.planHash,
  });
}

async function previewAndCommit(service, taskId, body = '请按 plan 实现。') {
  const preview = await service.routePreview({ taskId, mode: 'queue', body });
  return service.routeCommit({ taskId, previewId: preview.previewId, userConfirmed: true });
}

// 活跃任务（draft → planned → active），返回 taskId。
async function activeTaskIn(service) {
  const { taskId } = await plannedTask(service);
  await previewAndCommit(service, taskId);
  return taskId;
}

test('初始化与状态：未初始化引导、初始化后 status 返回计数', async (t) => {
  const { root, service } = await setup(t);
  const fresh = new SuperagentFleetService({
    controlRoot: path.join(os.tmpdir(), `fleet-missing-${Date.now()}`),
    sessions: null,
    now: () => FIXED,
  });
  assert.equal((await fresh.status()).initialized, false);
  await expectCode(() => fresh.listOverview(), 'REGISTRY_MISSING');
  await expectCode(() => fresh.registerWorkspace({ workspaceId: 'x', workspacePath: root }), 'REGISTRY_MISSING');

  const status = await service.status();
  assert.equal(status.initialized, true);
  assert.equal(status.timezone, 'Asia/Shanghai');
  assert.deepEqual(status.counts, { workspaces: 1, tasks: 0, pending: 0, active: 0, done: 0 });
});

test('初始化 root 覆盖：引导页自定义绝对路径', async (t) => {
  const { service } = await setup(t);
  const altRoot = await mkdtemp(path.join(os.tmpdir(), 'fleet-init-root-'));
  t.after(() => rm(altRoot, { recursive: true, force: true }));
  const fresh = new SuperagentFleetService({
    controlRoot: path.join(os.tmpdir(), `fleet-default-${Date.now()}`),
    sessions: null,
    now: () => FIXED,
  });
  const result = await fresh.initialize({ timezone: 'Asia/Tokyo', root: altRoot });
  assert.equal(result.controlDir, altRoot);
  assert.equal((await fresh.status()).controlRoot, altRoot);
  assert.equal((await fresh.status()).timezone, 'Asia/Tokyo');
  // 非法 root 拒绝
  await expectCode(() => fresh.initialize({ root: 'relative/path' }), 'INVALID_INPUT');
});

test('工作区登记：路径校验与重复拒绝', async (t) => {
  const { runtime, service } = await setup(t);
  await expectCode(() => service.registerWorkspace({ workspaceId: 'ghost', workspacePath: runtime.cwdFor('ghost') }), 'WORKSPACE_PATH_MISSING');
  await expectCode(() => service.registerWorkspace({ workspaceId: 'bad id!', workspacePath: runtime.cwdFor('proj-a') }), 'INVALID_INPUT');
  await expectCode(() => service.registerWorkspace({ workspaceId: 'proj-a', workspacePath: runtime.cwdFor('proj-a') }), 'WORKSPACE_EXISTS');
  await expectCode(() => service.registerWorkspace({ workspaceId: 'proj-b', workspacePath: runtime.cwdFor('proj-a') }), 'WORKSPACE_PATH_TAKEN');
  const list = await service.listWorkspaces();
  assert.equal(list.workspaces.length, 1);
  assert.equal(list.workspaces[0].workspaceId, 'proj-a');
});

test('创建任务与绑定会话：cwd 匹配、draft→planned、换绑降级', async (t) => {
  const { runtime, service, wsPath } = await setup(t);
  const created = await service.createTask({ workspaceId: 'proj-a', title: '接入新的搜索 Provider', writeScopes: ['src/'] });
  assert.equal(created.status, 'applied');
  assert.match(created.taskId, /^T-\d{8}-\d{2}$/);

  const detail = await service.getTaskDetail(created.taskId);
  assert.equal(detail.status, 'draft');
  assert.equal(detail.runtime, null);
  assert.equal(detail.docsBase, 'workspace');
  assert.equal(detail.planPath, `docs/active/${created.taskId}/plan.md`);
  assert.ok(detail.plan.text.includes('## 目标'));
  assert.ok(detail.plan.text.includes('## 验证证据'));
  assert.ok(detail.plan.text.includes('## 架构与规范变更同步（docs/specs/）'));
  // D-016：plan.md 落在业务仓库内，执行会话沙箱可直接读写。
  const planOnDisk = await readFile(path.join(wsPath, detail.planPath), 'utf8');
  assert.ok(planOnDisk.includes(`# 任务 Spec：${created.taskId}`));

  await expectCode(() => service.bindSession({ taskId: created.taskId, sessionId: 'session-ghost' }), 'SESSION_NOT_FOUND');
  await runtime.controller.create({ sessionId: 'session-elsewhere', cwd: runtime.cwdFor('other-cwd') });
  await expectCode(() => service.bindSession({ taskId: created.taskId, sessionId: 'session-elsewhere' }), 'TRANSITION_REJECTED');

  const bound = await service.bindSession({ taskId: created.taskId, sessionId: 'session-alpha' });
  assert.equal(bound.status, 'applied');
  const planned = await service.getTaskDetail(created.taskId);
  assert.equal(planned.status, 'planned');
  assert.equal(planned.activeSessionId, 'session-alpha');
  assert.equal(planned.runtime.runtime, 'idle');

  await runtime.controller.create({ sessionId: 'session-beta', cwd: runtime.cwdFor('proj-a') });
  await service.bindSession({ taskId: created.taskId, sessionId: 'session-beta' });
  const rebound = await service.getTaskDetail(created.taskId);
  const roles = Object.fromEntries(rebound.sessions.map((s) => [s.sessionId, s.role]));
  assert.equal(rebound.activeSessionId, 'session-beta');
  assert.equal(roles['session-alpha'], 'superseded');
  assert.equal(roles['session-beta'], 'active');
});

test('创建会话并绑定：固定高熵 ID、改名、不派工', async (t) => {
  const { runtime, service } = await setup(t);
  const created = await service.createTask({ workspaceId: 'proj-a', title: '接力前准备' });
  const result = await service.createSessionForTask({ taskId: created.taskId });
  assert.equal(result.status, 'applied');
  assert.notEqual(result.sessionId, 'session-alpha');
  assert.match(result.sessionId, /^session-[0-9a-f-]{36}$/);
  assert.ok(result.title.includes(created.taskId));

  const detail = await service.getTaskDetail(created.taskId);
  assert.equal(detail.status, 'planned');
  assert.equal(detail.activeSessionId, result.sessionId);
  // 不派工：新会话仍是空白（没有 user/message）。
  const page = await runtime.controller.events(
    { address: { kind: 'session', sessionId: result.sessionId }, maxMessages: 10 },
    new AbortController().signal,
  );
  assert.deepEqual(page.records.map((r) => r.event.type).filter((x) => x === 'user/message'), []);
});

test('派发主链路：预览 → 确认提交 → 受理；accepted ≠ 执行完成', async (t) => {
  const { runtime, root, service } = await setup(t);
  const { taskId } = await plannedTask(service);

  const preview = await service.routePreview({ taskId, mode: 'queue', body: '请按 plan 实现 provider 接入。' });
  assert.equal(preview.ok, true);
  assert.equal(preview.revision, 2); // createTask=1, bindSession=2
  assert.equal(preview.sessionId, 'session-alpha');
  assert.equal(preview.sessionRuntime, 'idle');
  assert.ok(new Date(preview.expiresAt).getTime() > Date.now());

  const agent = runtime.liveAgents.get('session-alpha');
  const beforeEvents = agent.session.snapshotEvents().length;

  const commit = await service.routeCommit({ taskId, previewId: preview.previewId, userConfirmed: true });
  assert.equal(commit.ok, true);
  assert.equal(commit.status, 'accepted');
  assert.equal(commit.accepted, true);
  assert.deepEqual(runtime.admissionCalls.filter((c) => c.requestId === commit.requestId), [
    { sessionId: 'session-alpha', mode: 'queue', requestId: commit.requestId },
  ]);

  // 阶段 B：派发指令强制注入三护栏；用户正文保持完整附加其后。
  const dispatched = agent.inbox.nextTurn.at(-1)?.content?.[0]?.text ?? '';
  assert.ok(dispatched.includes('【Fleet 执行护栏】'), 'guardrails preamble missing');
  assert.ok(dispatched.includes('先用一句话说明调用原因'));
  assert.ok(dispatched.includes('维护 plan.md 步骤清单') || dispatched.includes('plan.md'));
  assert.ok(dispatched.includes('「验证证据」小节'));
  assert.ok(dispatched.includes(`docs/active/${taskId}/plan.md`), 'workspace plan path hint missing');
  assert.ok(dispatched.endsWith('请按 plan 实现 provider 接入。'), 'user body must stay intact after the preamble');

  // accepted ≠ 完成：收件箱有消息，会话事件未增加（未 drain）。
  assert.equal(agent.inbox.nextTurn.length, 1);
  assert.equal(agent.session.snapshotEvents().length, beforeEvents);

  const active = await service.getTaskDetail(taskId);
  assert.equal(active.status, 'active');

  const opsDir = path.join(root, '.fleet', 'operations');
  const files = await readdir(opsDir);
  const receiptFile = files.find((f) => f.startsWith(`dispatch-${commit.requestId}`));
  assert.ok(receiptFile, `dispatch receipt missing in ${files}`);
  const receipt = JSON.parse(await readFile(path.join(opsDir, receiptFile), 'utf8'));
  assert.equal(receipt.kind, 'route-dispatch');
  assert.equal(receipt.outcome, 'accepted');

  const statusText = await readFile(path.join(root, 'STATUS.md'), 'utf8');
  assert.ok(statusText.includes(taskId));
});

test('派发守卫：未确认/未知预览/revision 漂移/会话标记变更', async (t) => {
  const { runtime, service } = await setup(t);
  const { taskId } = await plannedTask(service);

  const p1 = await service.routePreview({ taskId, mode: 'queue', body: 'x' });
  await expectCode(() => service.routeCommit({ taskId, previewId: p1.previewId }), 'CONFIRMATION_REQUIRED');
  await expectCode(() => service.routeCommit({ taskId, previewId: 'pv-none', userConfirmed: true }), 'PREVIEW_NOT_FOUND');

  // revision 漂移：plan 更新使旧预览失效（block 需要 active，此处用 updatePlan 漂移）。
  await checkEvidence(service, taskId);
  await expectCode(() => service.routeCommit({ taskId, previewId: p1.previewId, userConfirmed: true }), 'STALE_REVISION');

  // planned → active：重新预览后正常派发。
  const p2 = await service.routePreview({ taskId, mode: 'queue', body: '恢复施工' });
  const commit = await service.routeCommit({ taskId, previewId: p2.previewId, userConfirmed: true });
  assert.equal(commit.status, 'accepted');

  // active 不能换绑。
  await runtime.controller.create({ sessionId: 'session-gamma', cwd: runtime.cwdFor('proj-a') });
  await expectCode(() => service.bindSession({ taskId, sessionId: 'session-gamma' }), 'TRANSITION_REJECTED');

  // 防御性检查：预览记录的会话与任务绑定不一致 → SESSION_CHANGED。
  const p3 = await service.routePreview({ taskId, mode: 'steer', body: 'steer' });
  service.previews.get(p3.previewId).sessionId = 'session-gamma';
  await expectCode(() => service.routeCommit({ taskId, previewId: p3.previewId, userConfirmed: true }), 'SESSION_CHANGED');
});

test('同工作区只允许一个 active 任务；占用中的会话不能再绑定', async (t) => {
  const { runtime, service } = await setup(t);
  const first = await plannedTask(service);
  await previewAndCommit(service, first.taskId);

  const second = await service.createTask({ workspaceId: 'proj-a', title: '第二个任务' });
  // session-alpha 已被 active 任务占用：绑定被拒（蓝图 5.1 bindSession guard）。
  await expectCode(() => service.bindSession({ taskId: second.taskId, sessionId: 'session-alpha' }), 'TRANSITION_REJECTED');

  // 同工作区已有 active 任务：绑定任何会话都被拒（阶段 1 状态机守卫）。
  await runtime.controller.create({ sessionId: 'session-delta', cwd: runtime.cwdFor('proj-a') });
  await expectCode(() => service.bindSession({ taskId: second.taskId, sessionId: 'session-delta' }), 'TRANSITION_REJECTED');

  // block 释放工作区 active 位后可以绑定并派发第二个任务。
  await service.blockTask({ taskId: first.taskId, reason: '让位给第二个任务' });
  await service.bindSession({ taskId: second.taskId, sessionId: 'session-delta' });
  await previewAndCommit(service, second.taskId);
  assert.equal((await service.getTaskDetail(second.taskId)).status, 'active');

  // 此时再派发被 block 的第一个任务：routeCommit 防御性冲突检查生效。
  const p1 = await service.routePreview({ taskId: first.taskId, mode: 'queue', body: '恢复第一个任务' });
  await expectCode(() => service.routeCommit({ taskId: first.taskId, previewId: p1.previewId, userConfirmed: true }), 'TRANSITION_REJECTED');
});

test('complete/reopen/cancel 生命周期与证据要求', async (t) => {
  const { runtime, service } = await setup(t);
  const { taskId } = await plannedTask(service);
  await previewAndCommit(service, taskId);

  // block：仅 active 可用；blocked 下重新预览并派发可恢复 active。
  await service.blockTask({ taskId, reason: '等待上游接口' });
  assert.equal((await service.getTaskDetail(taskId)).status, 'blocked');
  const resume = await service.routePreview({ taskId, mode: 'queue', body: '恢复施工' });
  const resumed = await service.routeCommit({ taskId, previewId: resume.previewId, userConfirmed: true });
  assert.equal(resumed.status, 'accepted');
  assert.equal((await service.getTaskDetail(taskId)).status, 'active');

  const agent = runtime.liveAgents.get('session-alpha');
  agent.status = 'running';
  await expectCode(() => service.completeTask({ taskId }), 'TRANSITION_REJECTED');
  agent.status = 'idle';
  drainQueue(runtime, 'session-alpha'); // A3 §5.5：队列非空也拒绝结单，先排空再走门禁

  // plan 无勾选证据不能 complete。
  await expectCode(() => service.completeTask({ taskId }), 'TRANSITION_REJECTED');
  // 用户显式 note 可以豁免验证证据；但 specs 同步门禁不可豁免（阶段 B）。
  await expectCode(() => service.completeTask({ taskId, forceEvidenceNote: true }), 'TRANSITION_REJECTED');
  await checkEvidence(service, taskId);
  const forced = await service.completeTask({ taskId, forceEvidenceNote: true });
  assert.equal(forced.status, 'applied');

  await expectCode(() => service.reopenTask({ taskId }), 'CONFIRMATION_REQUIRED');
  await service.reopenTask({ taskId, userConfirmed: true });
  const planned = await service.getTaskDetail(taskId);
  assert.equal(planned.status, 'planned');
  assert.equal(planned.sessions.find((s) => s.sessionId === 'session-alpha').role, 'source');

  await expectCode(() => service.cancelTask({ taskId }), 'CONFIRMATION_REQUIRED');
  await service.cancelTask({ taskId, userConfirmed: true, reason: '方案变更' });
  assert.equal((await service.getTaskDetail(taskId)).status, 'cancelled');
  await expectCode(() => service.routePreview({ taskId, mode: 'queue', body: 'x' }), 'TRANSITION_REJECTED');
});

test('complete 前置证据：plan 勾选 + hash 同步', async (t) => {
  const { runtime, service } = await setup(t);
  const { taskId } = await plannedTask(service);
  await previewAndCommit(service, taskId);
  drainQueue(runtime, 'session-alpha');
  await checkEvidence(service, taskId);
  const done = await service.completeTask({ taskId });
  assert.equal(done.status, 'applied');
  assert.equal((await service.getTaskDetail(taskId)).status, 'completed');
});

test('updatePlan 守卫：过期 hash 与外部修改检测', async (t) => {
  const { runtime, service, wsPath } = await setup(t);
  const { taskId } = await plannedTask(service);
  const plan = await service.getPlan(taskId);
  assert.equal(plan.inSync, true);

  await expectCode(() => service.updatePlan({
    taskId, text: '新内容',
    expectedPlanHash: `sha256:${'0'.repeat(64)}`,
  }), 'STALE_PLAN_HASH');
  // 绕过服务直接改盘 → 服务检测到外部修改并拒绝。
  await writeFile(path.join(wsPath, plan.planPath), '# 外部改动\n');
  await expectCode(() => service.updatePlan({ taskId, text: '新内容' }), 'PLAN_CONFLICT_EXTERNAL');
});

test('回归：外部改盘后携带当前磁盘哈希保存 → 重同步 payload.planHash', async (t) => {
  const { service, wsPath } = await setup(t);
  const { taskId } = await plannedTask(service);
  const plan = await service.getPlan(taskId);

  // 模拟会话/编辑器直接改盘（绕过 updatePlan）：registry 哈希过期。
  const externalText = `${plan.text}\n## 外部改动\n- 由会话直接写盘。\n`;
  await writeFile(path.join(wsPath, plan.planPath), externalText, 'utf8');
  const resync = await service.getPlan(taskId);
  assert.equal(resync.inSync, false);
  assert.notEqual(resync.planHash, plan.planHash);

  // 未携带 expectedPlanHash：仍按外部修改拒绝。
  await expectCode(() => service.updatePlan({ taskId, text: '新内容' }), 'PLAN_CONFLICT_EXTERNAL');
  // 携带过期哈希（改动前的旧哈希）：拒绝。
  await expectCode(() => service.updatePlan({
    taskId, text: '新内容', expectedPlanHash: plan.planHash,
  }), 'STALE_PLAN_HASH');
  // 面板行为（savePlan 传编辑器读到的磁盘哈希）：允许保存并重同步。
  await service.updatePlan({
    taskId,
    text: `${externalText}- [x] 验证项 1（命令或人工检查）\n`,
    expectedPlanHash: resync.planHash,
  });
  const after = await service.getPlan(taskId);
  assert.equal(after.inSync, true, 'panel save with the on-disk hash must re-sync');
  const detail = await service.getTaskDetail(taskId);
  assert.equal(detail.plan.planHash, after.planHash);
});

test('rebuild：STATUS 重建与磁盘对账', async (t) => {
  const { root, service } = await setup(t);
  const { taskId } = await plannedTask(service);
  const result = await service.rebuild();
  assert.equal(result.ok, true);
  assert.equal(result.tasks, 1);
  assert.deepEqual(result.orphanDirs, []);
  const statusText = await readFile(path.join(root, 'STATUS.md'), 'utf8');
  assert.ok(statusText.includes(taskId));
});

test('HTTP 路由表：读取/错误映射与注册挂载', async (t) => {
  const { runtime, service } = await setup(t);
  const { taskId } = await plannedTask(service);
  const table = buildRouteTable(service);
  assert.ok(table.length >= 18);

  const statusRoute = table.find((r) => r.path === '/api/superagent-fleet/status');
  const statusBody = await (await statusRoute.run({}, statusRoute.match('/api/superagent-fleet/status'))).json();
  assert.equal(statusBody.ok, true);
  assert.equal(statusBody.data.initialized, true);

  const detailRoute = table.find((r) => r.path === '/api/superagent-fleet/task' && r.method === 'GET');
  const detail = await (await detailRoute.run({}, {}, { url: `http://host/api/superagent-fleet/task?taskId=${taskId}` })).json();
  assert.equal(detail.ok, true);
  assert.equal(detail.data.taskId, taskId);

  const missing = await detailRoute.run({}, {}, { url: 'http://host/api/superagent-fleet/task?taskId=T-20990101-99' });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'TASK_NOT_FOUND');

  assert.equal(mapError({ code: 'TRANSITION_REJECTED', message: 'x' }).status, 409);
  assert.equal(mapError({ code: 'INVALID_INPUT', message: 'x' }).status, 400);
  assert.equal(mapError({ code: 'LOCK_HELD', message: 'x' }).status, 429);
  assert.equal(mapError({ code: 'WEIRD', message: 'x' }).status, 500);
});

test('HTTP 路由注册：fetch.register 直接应答', async (t) => {
  const { service } = await setup(t);
  const registered = [];
  const fakeCtx = {
    effect(fn) { fn(); },
    connection: { fetch: { register(def) { registered.push(def); } } },
  };
  registerRoutes(fakeCtx, service);
  // 同路径多 method 合并为一条注册；去重后应等于去重路径数。
  const distinctPaths = new Set(buildRouteTable(service).map((r) => r.path));
  assert.equal(registered.length, distinctPaths.size);
  assert.ok(registered.find((r) => r.path === '/api/superagent-fleet/task/plan' && r.methods.includes('GET') && r.methods.includes('POST')));

  const status = registered.find((r) => r.path === '/api/superagent-fleet/status');
  const response = await status.fetch(new Request('http://host/api/superagent-fleet/status'));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);

  const init = registered.find((r) => r.path === '/api/superagent-fleet/init');
  const bad = await init.fetch(new Request('http://host/api/superagent-fleet/init', { method: 'POST', body: '{not-json' }));
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, 'INVALID_JSON_BODY');
});

test('斜杠命令 /fleet-init：确认流与重复初始化拒绝', async (t) => {
  const { service } = await setup(t);
  const altRoot = await mkdtemp(path.join(os.tmpdir(), 'fleet-cmd-'));
  t.after(() => rm(altRoot, { recursive: true, force: true }));
  const altService = new SuperagentFleetService({ controlRoot: altRoot, sessions: null, now: () => FIXED });
  const fleetInit = buildCommandDefinitions(altService, {}).find((d) => d.name === 'fleet-init');

  const preview = await fleetInit.handler({ rawInput: '--timezone Asia/Tokyo', agent: null });
  assert.equal(preview.kind, 'success');
  assert.ok(preview.text.includes('Asia/Tokyo'));
  assert.ok(preview.text.includes('--confirm'));
  assert.equal(existsSync(path.join(altRoot, 'registry.json')), false);

  const confirmed = await fleetInit.handler({ rawInput: '--confirm --timezone Asia/Tokyo', agent: null });
  assert.equal(confirmed.kind, 'success');
  assert.ok(confirmed.text.includes(altRoot));
  assert.equal((await altService.status()).timezone, 'Asia/Tokyo');

  const twice = await fleetInit.handler({ rawInput: '--confirm', agent: null });
  assert.equal(twice.kind, 'error');
  assert.ok(twice.text.includes('REGISTRY_EXISTS'));
});

test('斜杠命令 /fleet-done：完整成功路径与未绑定报错', async (t) => {
  const { runtime, service } = await setup(t);
  const { taskId } = await plannedTask(service);
  await previewAndCommit(service, taskId);
  drainQueue(runtime, 'session-alpha');
  await checkEvidence(service, taskId);
  const fleetDone = buildCommandDefinitions(service, {}).find((d) => d.name === 'fleet-done');

  const unbound = await fleetDone.handler({ rawInput: undefined, agent: { session: { id: 'session-nowhere' } } });
  assert.equal(unbound.kind, 'error');
  // 2026-11-19 P1-3：错误文案不再泄漏裸 sessionId，指路改为主工作区结单。
  assert.ok(!unbound.text.includes('session-nowhere'));
  assert.ok(unbound.text.includes('主工作区'));

  const result = await fleetDone.handler({ rawInput: undefined, agent: { session: { id: 'session-alpha' } } });
  assert.equal(result.kind, 'success');
  assert.ok(result.text.includes(taskId));
  assert.equal((await service.getTaskDetail(taskId)).status, 'completed');
});

test('模型工具：只读查询 + 草稿创建；不开放确认类写操作', async (t) => {
  const { service } = await setup(t);
  const tools = buildToolDefinitions(service);
  const byName = Object.fromEntries(tools.map((d) => [d.name, d]));
  assert.deepEqual(Object.keys(byName), [
    // 第二阶段新增（P2-3）：工作区/Bot/记忆只读三件套 + 仅主对话的 dispatch/finish + 进度。
    'fleet_workspaces',
    'fleet_workspace_adopt', // 2026-11-22 UX 模块一：主对话直批接管/取消接管
    'fleet_workspace_memory_init', // 2026-11-26 独立开启 .memory/
    'fleet_workspace_profile_refresh', // 2026-11-26 刷新项目路由名片
    'fleet_bots',
    'fleet_memory',
    'fleet_memory_teach',
    'fleet_memory_forget',
    'fleet_dispatch',
    'fleet_bot_create',
    'fleet_bot_confirm', // 2026-11-22 UX 模块一：建 Bot 提案主对话内确认
    'fleet_bot_reject', // 2026-11-25 P1：主对话关闭重复/废弃建 Bot 提案
    'fleet_memory_patch_confirm', // 2026-11-25 P1：主对话确认记忆补丁
    'fleet_memory_patch_reject', // 2026-11-25 P1：主对话关闭重复/废弃记忆补丁
    'fleet_memory_dream', // 2026-11-22 UX 模块五：语义化做梦
    'fleet_bot_ingest_doc', // 2026-11-25 晚：目录型 Bot 文档收编
    'fleet_pulse', // 2026-11-22 UX 模块六：项目脉搏
    'fleet_progress',
    'fleet_finish',
    'fleet_remind_cancel', // P0-A（2026-11-20）：提醒取消通道
    'fleet_list',
    'fleet_get',
    'fleet_create_draft_task',
    'fleet_steer',
]);

  const listed = await byName.fleet_list.execute({});
  assert.equal(listed.ok, true);

  const created = await byName.fleet_create_draft_task.execute({
    workspace_id: 'proj-a',
    title: '工具创建的草稿',
    write_scopes: ['src/'],
  });
  assert.equal(created.status, 'draft');
  const detail = await byName.fleet_get.execute({ task_id: created.taskId });
  assert.equal(detail.status, 'draft');
  assert.equal(detail.activeSessionId, null); // 不绑定、不派发

  // R2-F3：死工具 fleet_route_preview 已删除（面板派发入口退役后它只剩误导文案）。
  assert.equal(byName.fleet_route_preview, undefined);
  assert.equal(typeof byName.fleet_steer.execute, 'function');
  await expectCode(() => byName.fleet_get.execute({}), 'INVALID_INPUT');
});

test('幕僚长焦点台：overview 派生焦点字段与置顶排序', async (t) => {
  const { runtime, service } = await setup(t);
  const first = await plannedTask(service);
  await previewAndCommit(service, first.taskId);
  await service.blockTask({ taskId: first.taskId, reason: '等用户拍板接口选型' });

  const overview = await service.listOverview();
  const blocked = overview.groups.active.find((x) => x.taskId === first.taskId);
  assert.equal(blocked.focus.kind, 'waiting-decision');
  assert.equal(blocked.focus.blockerQuestion, '等用户拍板接口选型');
  assert.ok(blocked.focus.nextActionSummary.includes('等用户拍板接口选型'));

  // completed → 待我验收（session-alpha 被 blocked 任务占用，换新会话）
  const second = await service.createTask({ workspaceId: 'proj-a', title: '待验收任务' });
  await runtime.controller.create({ sessionId: 'session-beta', cwd: runtime.cwdFor('proj-a') });
  await service.bindSession({ taskId: second.taskId, sessionId: 'session-beta' });
  await previewAndCommit(service, second.taskId);
  drainQueue(runtime, 'session-beta');
  await checkEvidence(service, second.taskId);
  await service.completeTask({ taskId: second.taskId });
  const overview2 = await service.listOverview();
  const done = overview2.groups.done.find((x) => x.taskId === second.taskId);
  assert.equal(done.focus.kind, 'awaiting-review');

  // 活跃运行中任务的摘要：runtime running（synthetic agent 置 running）
  const third = await service.createTask({ workspaceId: 'proj-a', title: '执行中任务' });
  await runtime.controller.create({ sessionId: 'session-run', cwd: runtime.cwdFor('proj-a') });
  await service.bindSession({ taskId: third.taskId, sessionId: 'session-run' });
  await previewAndCommit(service, third.taskId, '开始施工');
  runtime.liveAgents.get('session-run').status = 'running';
  const overview3 = await service.listOverview();
  const active = overview3.groups.active.find((x) => x.taskId === third.taskId);
  assert.equal(active.focus.kind, null);
  assert.match(active.focus.nextActionSummary, /执行中/);
  runtime.liveAgents.get('session-run').status = 'idle';
});

test('闪念收件箱：规则匹配目标工作区 + 确认后建草稿', async (t) => {
  const { runtime, service } = await setup(t);
  await mkdir(runtime.cwdFor('nas-ops'), { recursive: true });
  await service.registerWorkspace({ workspaceId: 'nas-ops', workspacePath: runtime.cwdFor('nas-ops') });

  // 未确认直接建卡被拒（D-003：用户确认前置）。
  await expectCode(() => service.inboxCreate({ text: 'x', workspaceId: 'proj-a', userConfirmed: false }), 'CONFIRMATION_REQUIRED');
  await expectCode(() => service.inboxPreview({ text: '' }), 'INVALID_INPUT');

  const preview = await service.inboxPreview({ text: 'nas-ops 仓库的端口账本要补一条 8086 记录' });
  assert.equal(preview.best.workspaceId, 'nas-ops');
  assert.ok(preview.best.reason.includes('工作区名'));
  assert.ok(preview.suggestions.length >= 1);
  assert.equal(preview.title, 'nas-ops 仓库的端口账本要补一条 8086 记录');

  const created = await service.inboxCreate({ text: 'nas-ops 仓库的端口账本要补一条 8086 记录', workspaceId: 'nas-ops', userConfirmed: true });
  assert.equal(created.ok, true);
  const detail = await service.getTaskDetail(created.taskId);
  assert.equal(detail.status, 'draft');
  assert.equal(detail.workspaceId, 'nas-ops');
  assert.ok(detail.planPath.startsWith(`docs/active/${created.taskId}/`));

  // 零工作区时给出明确引导错误。
  const fresh = new SuperagentFleetService({
    controlRoot: path.join(os.tmpdir(), `fleet-inbox-empty-${Date.now()}`),
    sessions: null,
    now: () => FIXED,
  });
  await fresh.initialize({ timezone: 'Asia/Shanghai' });
  await expectCode(() => fresh.inboxPreview({ text: 'x' }), 'NO_WORKSPACE');
});

test('一键无感换会话：自动编排五相位完成；超时保留 preparing', async (t) => {
  const { runtime, service } = await setup(t);
  const taskId = await activeTaskIn(service);

  // 未确认拒绝。
  await expectCode(() => service.autoHandoff({ taskId }), 'CONFIRMATION_REQUIRED');

  // 旧会话一直运行 → 超时返回，operation 保留在 preparing（不死等）。
  runtime.liveAgents.get('session-alpha').status = 'running';
  const timeout = await service.autoHandoff({ taskId, userConfirmed: true, idleTimeoutMs: 1200 });
  assert.equal(timeout.status, 'timeout');
  assert.equal((await service.getTaskDetail(taskId)).operation.phase, 'preparing');

  // 空闲后从 preparing 继续：freeze → commit 走完（分步恢复路径复用）。
  runtime.liveAgents.get('session-alpha').status = 'idle';
  await service.handoffFreeze({ taskId });
  const receipt = await service.handoffCommit({ taskId, userConfirmed: true });
  assert.equal(receipt.phase, 'completed');
});

test('一键无感换会话：空闲时一次调用走完全部阶段并刷新飞行日志', async (t) => {
  const { service, wsPath } = await setup(t);
  const taskId = await activeTaskIn(service);
  const result = await service.autoHandoff({ taskId, userConfirmed: true });
  assert.equal(result.status, 'completed');
  assert.notEqual(result.newSessionId, 'session-alpha');
  const detail = await service.getTaskDetail(taskId);
  assert.equal(detail.activeSessionId, result.newSessionId);
  assert.equal(detail.operation.phase, 'completed');
  // 交接前自动刷新了飞行日志（D-018 步骤3）。
  const flight = await service.getFlightLog({ taskId });
  assert.equal(flight.exists, true);
  assert.ok(flight.text.includes('## 会话血缘'));
});
