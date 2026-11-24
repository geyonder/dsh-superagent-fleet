// 阶段 4 集成测试：两阶段 Handoff、可恢复矩阵、Flight Log、归档。
// 运行：node --test 'package/test/integration/*.test.mjs'
// 对照 docs/MVP开发蓝图.md 第 5.3、7.2、7.3、7.4 节与 9.3 故障注入矩阵。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createRuntime } from '../../../spikes/session/runtime.mjs';
import { SuperagentFleetService } from '../../host/service.js';
import { SessionAdapter } from '../../host/sessions.js';
import { RedactionRules } from '../../host/redaction.js';
import { FlightLogBuilder } from '../../host/audit.js';

const FIXED = new Date('2026-11-16T10:00:00Z');
const SECRET = 'sk-abcdefghijklmnopqrstuvwxyz123456';

async function expectCode(fn, code) {
  await assert.rejects(fn, (error) => {
    assert.ok(error && typeof error.code === 'string', `expected coded error, got ${error}`);
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    return true;
  });
}

async function setup(t) {
  const runtime = await createRuntime(t);
  const root = await mkdtemp(path.join(os.tmpdir(), 'fleet-ho-'));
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

// 活跃任务：createTask → bind → preview/commit（accepted）。

// A3 §5.5 起结单要求等待队列清空：把 synthetic agent 里未消费的 queue 消息排空
//（模拟 worker 真正跑完派发内容后回到空闲）。
function drainQueue(runtime, sessionId) {
  const agent = runtime.liveAgents.get(sessionId);
  if (!agent) return;
  for (;;) {
    try { agent.drain('queue'); } catch { break; }
  }
}

async function activeTask(service) {
  const create = await service.createTask({ workspaceId: 'proj-a', title: '交接目标任务', writeScopes: ['src/'] });
  await service.bindSession({ taskId: create.taskId, sessionId: 'session-alpha' });
  const preview = await service.routePreview({ taskId: create.taskId, mode: 'queue', body: '开始施工' });
  await service.routeCommit({ taskId: create.taskId, previewId: preview.previewId, userConfirmed: true });
  return create.taskId;
}

// 阶段 B 门禁占位与填充（同 planSkeleton）。
const EVIDENCE_PLACEHOLDER = '- [ ] `（验证命令）`｜退出状态：（待填）｜输出摘要：（待填）';
const EVIDENCE_FILLED = '- [x] `npm test`｜退出状态：0｜输出摘要：64/64 通过';
const SPECS_PLACEHOLDER = '- [ ] 本次无架构或接口变更';
const SPECS_FILLED = '- [x] 本次无架构或接口变更';

// 填好验证证据与 specs 声明（走 updatePlan CAS）。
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

test('两阶段交接主链路：prepare → freeze → commit 转移所有权并派发接力包', async (t) => {
  const { runtime, root, service, wsPath } = await setup(t);
  const taskId = await activeTask(service);

  // 1. Prepare：preparing + 固定 ID + 向旧会话请求更新 plan（含业务仓库内 plan 路径）。
  const prepared0 = await service.handoffPrepare({ taskId });
  const operationId = prepared0.operation.operationId;
  const targetId = prepared0.operation.targetSessionId;
  const promptRequestId = prepared0.operation.promptRequestId;
  assert.match(operationId, /^op_[0-9a-f-]{36}$/);
  assert.match(targetId, /^session-[0-9a-f-]{36}$/);
  assert.equal(prepared0.operation.sourceSessionId, 'session-alpha');
  assert.equal(prepared0.promptOutcome, 'accepted');
  const prepareText = runtime.liveAgents.get('session-alpha').inbox.nextTurn.at(-1)?.content?.[0]?.text ?? '';
  assert.ok(prepareText.includes(`docs/active/${taskId}/plan.md`), 'prepare prompt must point at the in-repo plan path');
  // 已有未完成 operation 时不能再次发起（蓝图 5.1 规则 4）。
  await expectCode(() => service.handoffPrepare({ taskId }), 'OPERATION_OPEN');
  // 冻结前旧会话必须空闲：此处空闲，但 phase 是 preparing。
  await expectCode(() => service.handoffCommit({ taskId, userConfirmed: true }), 'PREPARE_INCOMPLETE');

  // 2. 模拟旧会话：drain prepare 指令产生真实事件，并以服务 CAS 更新 plan 代表盘上事实。
  runtime.liveAgents.get('session-alpha').drain('queue');
  const plan = await service.getPlan(taskId);
  await service.updatePlan({ taskId, text: `${plan.text}\n## 交接备注\n- 已完成：主链路。`, expectedPlanHash: plan.planHash });

  // 3. Freeze：冻结快照（preparedSeq/preparedPlanHash/registryRevision）。
  await service.handoffFreeze({ taskId });
  let detail = await service.getTaskDetail(taskId);
  assert.equal(detail.operation.phase, 'prepared');
  assert.equal(detail.operation.prepared.planHash, detail.plan.planHash);
  assert.equal(detail.operation.prepared.registryRevision, detail.revision);

  // 4. Commit：创建空白新会话 → CAS 转移所有权 → dispatching → 接力包受理 → completed。
  const commitReceipt = await service.handoffCommit({ taskId, userConfirmed: true });
  assert.equal(commitReceipt.phase, 'completed');

  detail = await service.getTaskDetail(taskId);
  assert.equal(detail.operation.phase, 'completed');
  assert.equal(detail.operation.createdSessionId, targetId);
  assert.equal(detail.activeSessionId, targetId);
  const roles = Object.fromEntries(detail.sessions.map((s) => [s.sessionId, s.role]));
  assert.equal(roles['session-alpha'], 'superseded');
  assert.equal(roles[targetId], 'active');

  // 接力包已按固定 promptRequestId 受理（受理 ≠ 完成）。
  const admissions = runtime.admissionCalls.filter((c) => c.requestId === promptRequestId);
  assert.equal(admissions.length, 1);
  assert.equal(admissions[0].mode, 'queue');
  assert.equal(admissions[0].sessionId, targetId);

  // 阶段 B 接力包：注入三护栏；AGENTS.md 缺失时回退控制目录规则；plan 路径指向业务仓库。
  const pack = runtime.liveAgents.get(targetId)?.inbox.nextTurn.at(-1)?.content?.[0]?.text ?? '';
  assert.ok(pack.includes('【Fleet 执行护栏】'), 'handoff pack must inject guardrails');
  assert.ok(pack.includes('控制目录 AGENTS.md（工作区未提供 AGENTS.md，回退总控规则）'));
  assert.ok(pack.includes(`docs/active/${taskId}/plan.md`), 'pack must point at the in-repo plan path');
  assert.ok(pack.includes(`docs/active/${taskId}/flight_log.md`), 'pack must point at the in-repo flight log');

  // 新会话 cwd 与工作区一致；旧会话事件保留（审计）。
  const target = await service.sessions.get(targetId);
  assert.equal(target.cwd, wsPath);
  const oldEvents = await runtime.controller.events(
    { address: { kind: 'session', sessionId: 'session-alpha' }, maxMessages: 50 },
    new AbortController().signal,
  );
  assert.ok(oldEvents.records.length > 0, 'old session events preserved');

  // 派发回执独立落盘。
  const opsDir = path.join(root, '.fleet', 'operations');
  assert.ok(existsSync(path.join(opsDir, `dispatch-${prepared0.operation.requestId}.json`)));

  // 5. 完成 operation 后可再次发起下一次交接（handoff 审计保留）。
  const again = await service.handoffPrepare({ taskId });
  assert.notEqual(again.operation.operationId, operationId);
  await service.handoffCancel({ taskId });
});

test('回归：旧会话直接改写 plan.md 后冻结 → payload.planHash 重同步，交接后可完成', async (t) => {
  const { root, runtime, service, wsPath } = await setup(t);
  const taskId = await activeTask(service);

  // prepare 后旧会话按指令用文件工具直接改写磁盘 plan.md（不经 updatePlan，
  // registry 记录的哈希保持旧值——真实交接的默认场景）。
  await service.handoffPrepare({ taskId });
  const before = await service.getTaskDetail(taskId);
  await writeFile(
    path.join(wsPath, before.planPath),
    `${before.plan.text}\n## 交接备注\n- 旧会话直接写盘。\n`,
    'utf8',
  );
  // 冻结前：registry 哈希过期，面板 getPlan 持续告警 inSync=false。
  const stale = await service.getPlan(taskId);
  assert.equal(stale.inSync, false);

  // 冻结：提交时把磁盘最新哈希同步进 payload.planHash。
  await service.handoffFreeze({ taskId });
  const plan = await service.getPlan(taskId);
  assert.equal(plan.inSync, true, 'freeze must re-sync payload.planHash with the on-disk file');
  const detail = await service.getTaskDetail(taskId);
  assert.equal(detail.operation.phase, 'prepared');
  assert.equal(detail.operation.prepared.planHash, plan.planHash);
  assert.equal(detail.plan.planHash, plan.planHash);

  // 交接完成后 completeTask 不再因哈希不一致被拒（冻结已重同步 payload.planHash）。
  const receipt = await service.handoffCommit({ taskId, userConfirmed: true });
  assert.equal(receipt.phase, 'completed');
  // 交接后任务绑定新目标会话，且交接指令已进其等待队列：结单前排空（A3 §5.5）。
  const afterHandoff = await service.getTaskDetail(taskId);
  drainQueue(runtime, afterHandoff.activeSessionId);
  await checkEvidence(service, taskId);
  const done = await service.completeTask({ taskId });
  assert.equal(done.status, 'applied');
});

test('prepare 拒绝：非 active 任务 / 旧会话运行中', async (t) => {
  const { runtime, service } = await setup(t);
  const create = await service.createTask({ workspaceId: 'proj-a', title: '未派发任务' });
  await service.bindSession({ taskId: create.taskId, sessionId: 'session-alpha' });
  await expectCode(() => service.handoffPrepare({ taskId: create.taskId }), 'TRANSITION_REJECTED');

  // 第二个会话 + 任务走完整派发（session-alpha 已被 planned 任务占用）。
  await runtime.controller.create({ sessionId: 'session-beta', cwd: runtime.cwdFor('proj-a') });
  const create2 = await service.createTask({ workspaceId: 'proj-a', title: '目标任务' });
  await service.bindSession({ taskId: create2.taskId, sessionId: 'session-beta' });
  const preview = await service.routePreview({ taskId: create2.taskId, mode: 'queue', body: '开始施工' });
  await service.routeCommit({ taskId: create2.taskId, previewId: preview.previewId, userConfirmed: true });
  const taskId = create2.taskId;

  runtime.liveAgents.get('session-beta').status = 'running';
  await assert.rejects(() => service.handoffPrepare({ taskId }));
  runtime.liveAgents.get('session-beta').status = 'idle';
  const prepared = await service.handoffPrepare({ taskId });
  assert.equal(prepared.operation.phase, 'preparing');
});

test('准备快照过期：freeze 后 plan 被修改 → commit 返回 PREPARED_STALE', async (t) => {
  const { service } = await setup(t);
  const taskId = await activeTask(service);
  await service.handoffPrepare({ taskId });
  await service.handoffFreeze({ taskId });
  const plan = await service.getPlan(taskId);
  await service.updatePlan({ taskId, text: `${plan.text}\n- 追加变更\n`, expectedPlanHash: plan.planHash });
  await expectCode(() => service.handoffCommit({ taskId, userConfirmed: true }), 'PREPARED_STALE');
  // 重新冻结后可继续。
  await service.handoffFreeze({ taskId });
  const receipt = await service.handoffCommit({ taskId, userConfirmed: true });
  assert.equal(receipt.phase, 'completed');
});

test('首次 create 返回其他 ID：不 prompt、不绑定，进入可恢复失败', async (t) => {
  const { runtime, service } = await setup(t);
  const taskId = await activeTask(service);
  const prepared = await service.handoffPrepare({ taskId });
  await service.handoffFreeze({ taskId });
  const targetId = prepared.operation.targetSessionId;
  // 预先占用同名会话并使其不可复用（模拟外部同名 Session）。
  await runtime.controller.create({ sessionId: targetId, cwd: runtime.cwdFor('proj-a') });
  const squatter = runtime.liveAgents.get(targetId);
  await runtime.controller.prompt({ sessionId: targetId, requestId: 'req-squat', mode: 'queue', content: [{ type: 'text', text: 'start' }] }, new AbortController().signal);
  squatter.drain('queue');
  runtime.ctx.workspaceRegistry.archivedSessionIds.push(targetId);

  await assert.rejects(
    () => service.handoffCommit({ taskId, userConfirmed: true }),
    (error) => {
      assert.equal(error.code, 'HANDOFF_FAILED');
      return true;
    },
  );
  const detail = await service.getTaskDetail(taskId);
  assert.equal(detail.operation.phase, 'failed');
  assert.equal(detail.operation.failedFromPhase, 'prepared');
  assert.equal(detail.activeSessionId, 'session-alpha', 'old session keeps Fleet dispatch ownership');
  assert.ok(!detail.sessions.some((s) => s.sessionId === targetId), 'nothing was bound');
  // squatter 会话没有收到接力包。
  assert.equal(runtime.admissionCalls.filter((c) => c.requestId === prepared.operation.promptRequestId).length, 0);
});

test('dispatch 失败 → 恢复：所有权保留在新会话，resume 对账后重发', async (t) => {
  const { runtime, service } = await setup(t);
  const taskId = await activeTask(service);
  const prepared = await service.handoffPrepare({ taskId });
  const targetId = prepared.operation.targetSessionId;
  await service.handoffFreeze({ taskId });

  // 注入：第一次 dispatch prompt 抛错（模拟发送失败）。
  const adapter = service.sessions;
  const originalPrompt = adapter.prompt.bind(adapter);
  let failed = false;
  adapter.prompt = async (args) => {
    if (args.requestId === prepared.operation.promptRequestId && !failed) {
      failed = true;
      throw new Error('simulated dispatch failure');
    }
    return originalPrompt(args);
  };
  await assert.rejects(() => service.handoffCommit({ taskId, userConfirmed: true }), (error) => {
    assert.equal(error.code, 'HANDOFF_FAILED');
    return true;
  });
  adapter.prompt = originalPrompt;

  let detail = await service.getTaskDetail(taskId);
  assert.equal(detail.operation.phase, 'failed');
  assert.equal(detail.operation.failedFromPhase, 'dispatching');
  assert.equal(detail.activeSessionId, targetId, 'new session keeps Fleet dispatch ownership');

  // resume：对账（无受理证据）→ 以同一 promptRequestId 重发 → completed。
  const receipt = await service.handoffResume({ taskId, userConfirmed: true });
  assert.equal(receipt.phase, 'completed');
  detail = await service.getTaskDetail(taskId);
  assert.equal(detail.operation.phase, 'completed');
  const admissions = runtime.admissionCalls.filter((c) => c.requestId === prepared.operation.promptRequestId);
  assert.equal(admissions.length, 1);
});

test('结果不明恢复：prompt 已受理但 registry 未更新 → 按 requestId 对账，不重发', async (t) => {
  const { runtime, service } = await setup(t);
  const taskId = await activeTask(service);
  const prepared = await service.handoffPrepare({ taskId });
  const targetId = prepared.operation.targetSessionId;
  const promptRequestId = prepared.operation.promptRequestId;
  await service.handoffFreeze({ taskId });

  // 模拟"create 成功 + prompt 已受理后崩溃"：手动创建目标会话并直接发接力包受理。
  await runtime.controller.create({ sessionId: targetId, cwd: runtime.cwdFor('proj-a') });
  await runtime.controller.prompt(
    { sessionId: targetId, requestId: promptRequestId, mode: 'queue', content: [{ type: 'text', text: 'handoff pack replay' }] },
    new AbortController().signal,
  );
  // 真实 DSH 在受理时会写 agent/inbox/spliced / user/message 事件；synthetic 适配器
  // 在 drain 时写 user/message——drain 后受理证据可见，构成"结果可对账"。
  runtime.liveAgents.get(targetId).drain('queue');
  // 手动把 operation 推进到 session-created（模拟崩溃点）。
  const store = service.requireStore();
  const entry = await store.getTask(taskId);
  const op = entry.payload.operation;
  await store.commit({
    requestId: `${op.requestId}@session-created`,
    op: 'handoffUpdate',
    taskId,
    input: {
      operation: { ...op, phase: 'session-created', createdSessionId: targetId, createReceipt: { returnedSessionId: targetId, reused: true, blank: true, cwdMatch: true, at: FIXED.toISOString() } },
      sessions: [...entry.payload.sessions, { sessionId: targetId, role: 'pending', joinedAt: FIXED.toISOString() }],
    },
  });

  // commit 从 session-created 恢复：转移所有权 → dispatching → 对账发现已受理 → completed。
  const receipt = await service.handoffCommit({ taskId, userConfirmed: true });
  assert.equal(receipt.phase, 'completed');
  const admissions = runtime.admissionCalls.filter((c) => c.requestId === promptRequestId);
  assert.equal(admissions.length, 1, 'no duplicate dispatch after reconciliation');
  const detail = await service.getTaskDetail(taskId);
  assert.equal(detail.operation.phase, 'completed');
  assert.equal(detail.activeSessionId, targetId);
});

test('取消交接：preparing/prepared 可取消；ownership 后不可借取消回滚', async (t) => {
  const { service } = await setup(t);
  const taskId = await activeTask(service);

  await service.handoffPrepare({ taskId });
  await service.handoffCancel({ taskId });
  let detail = await service.getTaskDetail(taskId);
  assert.equal(detail.operation.phase, 'cancelled');
  assert.equal(detail.activeSessionId, 'session-alpha', 'old session keeps ownership');
  assert.equal(detail.status, 'active');

  // 再次发起并走到 ownership-transferred 之后：取消被拒。
  await service.handoffPrepare({ taskId });
  await service.handoffFreeze({ taskId });
  // 直接调用内部阶段链：commit 会一路到 completed；为停在 ownership 阶段，先取消能力检查用 resume 不可行——
  // 这里用 commit 正常完成后断言无法取消已完成 operation。
  await service.handoffCommit({ taskId, userConfirmed: true });
  detail = await service.getTaskDetail(taskId);
  assert.equal(detail.operation.phase, 'completed');
  await expectCode(() => service.handoffCancel({ taskId }), 'HANDOFF_NOT_CANCELLABLE');
});

test('归档：completed → archived；目录移入业务仓库 docs/archive/YYYY-MM/、崩溃恢复不重复移动', async (t) => {
  const { root, runtime, service, wsPath } = await setup(t);
  const taskId = await activeTask(service);
  // 完成任务（plan 证据 + specs 声明 + 用户确认）。
  drainQueue(runtime, 'session-alpha');
  await checkEvidence(service, taskId);
  await service.completeTask({ taskId });

  await expectCode(() => service.archiveTask({ taskId }), 'CONFIRMATION_REQUIRED');
  const receipt = await service.archiveTask({ taskId, userConfirmed: true });
  assert.equal(receipt.status, 'applied');
  const detail = await service.getTaskDetail(taskId);
  assert.equal(detail.status, 'archived');
  assert.match(detail.planPath, /^docs\/archive\/2026-11\/T-\d{8}-\d{2}\/plan\.md$/);
  assert.ok(!existsSync(path.join(wsPath, 'docs', 'active', taskId)), 'docs/active/<id> moved away');
  assert.ok(existsSync(path.join(wsPath, detail.planPath)), 'archived plan exists in the business repo');

  // 幂等重试：目录已移动且已登记 → 再次归档被状态机拒绝（archived 不可再 archive）。
  await expectCode(() => service.archiveTask({ taskId, userConfirmed: true }), 'TRANSITION_REJECTED');

  // 崩溃恢复场景：另一任务已移动目录但未登记 → 归档重试只补登记。
  const create2 = await service.createTask({ workspaceId: 'proj-a', title: '第二个任务（崩溃恢复）' });
  await service.bindSession({ taskId: create2.taskId, sessionId: 'session-alpha' });
  const p2 = await service.routePreview({ taskId: create2.taskId, mode: 'queue', body: '施工' });
  await service.routeCommit({ taskId: create2.taskId, previewId: p2.previewId, userConfirmed: true });
  drainQueue(runtime, 'session-alpha');
  await checkEvidence(service, create2.taskId);
  await service.completeTask({ taskId: create2.taskId });
  await mkdir(path.join(wsPath, 'docs', 'archive', '2026-11'), { recursive: true });
  await rename(path.join(wsPath, 'docs', 'active', create2.taskId), path.join(wsPath, 'docs', 'archive', '2026-11', create2.taskId));
  const receipt2 = await service.archiveTask({ taskId: create2.taskId, userConfirmed: true });
  assert.equal(receipt2.status, 'applied');
  assert.equal((await service.getTaskDetail(create2.taskId)).status, 'archived');

  // 取消任务也可归档退出热态区（阶段 B）：目录同样移入业务仓库归档区。
  const create3 = await service.createTask({ workspaceId: 'proj-a', title: '取消后归档' });
  await service.cancelTask({ taskId: create3.taskId, userConfirmed: true, reason: '方案变更' });
  const receipt3 = await service.archiveTask({ taskId: create3.taskId, userConfirmed: true });
  assert.equal(receipt3.status, 'applied');
  const detail3 = await service.getTaskDetail(create3.taskId);
  assert.equal(detail3.status, 'archived');
  assert.ok(existsSync(path.join(wsPath, detail3.planPath)));
  void root;
});

test('归档预检：draft 直接归档被拒且热态目录不动（实测教训回归）', async (t) => {
  const { service, wsPath } = await setup(t);
  const create = await service.createTask({ workspaceId: 'proj-a', title: '草稿不可归档' });
  await expectCode(() => service.archiveTask({ taskId: create.taskId, userConfirmed: true }), 'TRANSITION_REJECTED');
  assert.ok(existsSync(path.join(wsPath, 'docs', 'active', create.taskId)), 'hot dir must stay in docs/active');
  assert.equal((await service.getTaskDetail(create.taskId)).planPath, `docs/active/${create.taskId}/plan.md`);
});

test('飞行日志：血缘顺序重建、脱敏、checkpoint 与体积窗口', async (t) => {
  const { runtime, root, service, wsPath } = await setup(t);
  const taskId = await activeTask(service);
  // 派发一条含密钥的指令并 drain 产生真实事件。
  const preview = await service.routePreview({ taskId, mode: 'steer', body: `部署时使用 ${SECRET}` });
  await service.routeCommit({ taskId, previewId: preview.previewId, userConfirmed: true });
  const agent = runtime.liveAgents.get('session-alpha');
  agent.drain('steer'); // steer 消息写入当前步队列；drain 后受理事件落盘

  const rebuilt = await service.rebuildFlightLog({ taskId });
  assert.equal(rebuilt.rebuilt, true);
  assert.match(rebuilt.path, /^docs\/active\/T-\d{8}-\d{2}\/flight_log\.md$/);
  const text = await readFile(path.join(wsPath, rebuilt.path), 'utf8');
  assert.ok(text.includes('## 会话血缘'));
  assert.ok(!text.includes(SECRET), 'secret must be redacted');
  assert.ok(text.includes('[REDACTED:key]'), 'redaction marker present');
  // 面板读取与重建同源（工作区路径）。
  const viaApi = await service.getFlightLog({ taskId });
  assert.equal(viaApi.exists, true);
  assert.ok(viaApi.text.includes('## 会话血缘'));

  // checkpoint 已推进（仍在控制目录 .fleet/audit/）。
  const checkpoint = JSON.parse(await readFile(path.join(root, '.fleet', 'audit', `${taskId}.json`), 'utf8'));
  assert.ok(checkpoint.checkpoints['session-alpha'] >= 0);
});

test('飞行日志双限窗口（D-012）：单元级渲染 200 事件截断', async (t) => {
  // 构造假 SessionAdapter：单会话 260 条事件。
  const events = [];
  for (let i = 0; i < 260; i += 1) {
    events.push({ event: { seq: i, type: 'user/message', data: { text: `event-${i}`, source: { rpcId: `r${i}` } } } });
  }
  const fakeSessions = {
    async events() {
      return { records: events.slice(), hasMore: false };
    },
  };
  const redaction = new RedactionRules([]);
  const builder = new FlightLogBuilder({ controlRoot: os.tmpdir(), sessions: fakeSessions, redaction, now: () => FIXED });
  const record = {
    taskId: 'T-20261116-99',
    title: '窗口测试',
    planPath: 'tasks/T-20261116-99/plan.md',
    sessions: [{ sessionId: 'session-x', role: 'active', joinedAt: FIXED.toISOString() }],
  };
  const { text, omitted } = await builder.render(record);
  assert.equal(omitted, 60);
  assert.ok(text.includes('event-259'), 'latest events kept');
  assert.ok(!text.includes('event-0'), 'oldest events dropped');
  assert.ok(text.includes('省略：早期 60 条'));
});
