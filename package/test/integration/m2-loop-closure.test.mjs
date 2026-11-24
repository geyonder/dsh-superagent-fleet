// M2.1 闭环补课集成测试（2026-11-19 优化建议 §8 WP-A/WP-B）：
// P0-1 完成回报环（worker 空闲/提问 → 主对话回报）、P0-2 派发碰撞结构化快速失败、
// P0-3 kind 分流（query/reminder 免 plan.md 与门禁）、P1-2 单一拼贴器、seed v4 升级。
// 运行：node --test 'package/test/integration/*.test.mjs'
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { AGENTS_DOC_VERSION } from '../../host/home.js';

const FIXED = new Date('2026-11-19T10:00:00Z');

async function expectCode(fn, code) {
  await assert.rejects(fn, (error) => {
    assert.ok(error && typeof error.code === 'string', `expected coded error, got ${error}`);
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

// 假会话适配器：runtime 可由测试手动拨动（running/pendingInput/queueLength）。
function fakeSessions({ pathFor = () => '/tmp/x' } = {}) {
  const store = new Map();
  let seq = 0;
  const calls = { created: [], renamed: [], prompts: [] };
  return {
    calls,
    store,
    async list() {
      return [...store.values()].map((s) => ({
        sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true,
        updatedAt: s.updatedAt ?? 0,
      }));
    },
    async get(sessionId) {
      const s = store.get(sessionId);
      return s ? { sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true } : null;
    },
    async runtimeOf(sessionId) {
      const s = store.get(sessionId);
      if (!s) return { sessionId, exists: false, running: false, active: false, pendingInput: [], queueLength: 0, runtime: 'stale' };
      const runtime = s.pendingInput?.length > 0 && !s.running
        ? 'waiting-user'
        : s.running ? 'running' : 'idle';
      return {
        sessionId, exists: true, running: s.running, active: true,
        pendingInput: s.pendingInput ?? [], queueLength: s.queueLength ?? 0, runtime,
      };
    },
    async create(request) {
      const sessionId = request.sessionId ?? `session-${String(++seq).padStart(3, '0')}`;
      store.set(sessionId, {
        sessionId, cwd: request.cwd ?? pathFor(String(request.workspaceId ?? '')),
        running: false, pendingInput: [], queueLength: 0,
        agentPreset: request.agentPreset ?? null, events: [], title: null,
        updatedAt: Date.now(),
      });
      calls.created.push(request);
      return { sessionId, agentPreset: request.agentPreset ?? null };
    },
    async rename({ sessionId, title }) {
      store.get(sessionId).title = title;
      calls.renamed.push({ sessionId, title });
      return { title, seq: 1 };
    },
    async prompt({ sessionId, requestId, mode, text }) {
      const s = store.get(sessionId);
      s.events.push({ event: { seq: s.events.length + 1, type: 'user/message', data: { source: { rpcId: requestId }, content: [{ type: 'text', text }] } } });
      calls.prompts.push({ sessionId, requestId, mode, text });
      return { accepted: true };
    },
    async events({ sessionId }) {
      return { records: store.get(sessionId)?.events ?? [], hasMore: false };
    },
    async isIdle(sessionId) {
      const s = store.get(sessionId);
      return !s || !s.running;
    },
    // 测试辅助：向会话追加一条 assistant/message 事件。
    say(sessionId, text) {
      const s = store.get(sessionId);
      s.events.push({ event: { seq: s.events.length + 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } } });
    },
  };
}

async function setup(t, { entries } = {}) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-loop-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wsA = path.join(scratch, 'proj-a');
  await mkdir(wsA, { recursive: true });
  const registry = fakeRegistry(entries ?? [
    { id: 'proj-a', path: wsA, title: 'proj-a', sessionIds: [] },
  ]);
  const sessions = fakeSessions({ pathFor: (id) => (id === 'proj-a' ? wsA : scratch) });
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

// ---------- P0-2：派发碰撞结构化快速失败 ----------

test('P0-2 WORKSPACE_BUSY：碰撞时在 createTask 之前失败——零任务行、零会话、零蒸发', async (t) => {
  const { service, sessions } = await setup(t);
  const first = await service.dispatchFromRouter({ text: '第一个执行任务' });
  assert.equal(first.ok, true);

  const before = await service.requireStore().readRegistry();
  const tasksBefore = before.tasks.length;
  const createdBefore = sessions.calls.created.length;

  const error = await service.dispatchFromRouter({ text: '撞车的第二个任务' }).catch((e) => e);
  assert.ok(error instanceof Error);
  assert.equal(error.code, 'WORKSPACE_BUSY');
  assert.equal(error.details.blockingTaskId, first.taskId);
  assert.ok(error.message.includes(first.taskId), '错误文案必须带阻塞任务号');

  // registry 无新增任务行；无新增会话；无草稿黑洞。
  const after = await service.requireStore().readRegistry();
  assert.equal(after.tasks.length, tasksBefore);
  assert.equal(sessions.calls.created.length, createdBefore);
  const rolled = await service.requireStore().getTask(first.taskId);
  assert.equal(rolled.payload.status, 'active', '既有任务不受影响');
});

// ---------- P0-3：kind 分流 ----------

test('P0-3 kind=query：不产 plan.md、查询档位、结单免证据并自动归档', async (t) => {
  const { service, sessions, wsA } = await setup(t);
  const receipt = await service.dispatchFromRouter({ text: '帮我看下登录用的哪个端口', kind: 'query' });
  assert.equal(receipt.ok, true);
  assert.equal(receipt.kind, 'query');

  const detail = await service.getTaskDetail(receipt.taskId);
  assert.equal(detail.kind, 'query');
  assert.equal(detail.planPath, null, '查询任务不产方案文件');
  assert.ok(!existsSync(path.join(wsA, 'docs', 'active', receipt.taskId)), '查询任务不占热态目录');
  // 档位：查询不给 Tier-3 写码预设（tier2Preset 未配置时 agentPreset 为空，tierLog 记录 intent）。
  assert.equal(sessions.calls.created.at(-1).workspaceId, 'proj-a');

  // 护栏按 kind 变化：只读语义，无验证证据条目。
  const prompt = sessions.calls.prompts.at(-1);
  assert.ok(prompt.text.includes('只读查询'));
  assert.ok(!prompt.text.includes('「验证证据」小节'));

  // 结单：免证据门禁，自动归档（state=archived），无 plan 结论落盘。
  const finish = await service.finishFromRouter({ taskId: receipt.taskId, conclusion: '端口是 8081（来自 vpn_rules 配置）' });
  assert.equal(finish.ok, true);
  assert.equal(finish.kind, 'query');
  assert.equal(finish.state, 'archived', '查询任务结单后自动归档');
  const after = await service.getTaskDetail(receipt.taskId);
  assert.equal(after.status, 'archived');
});

test('P0-3 kind=reminder：不产 plan.md；D-041 后与 execute 并存不互相阻塞', async (t) => {
  const { service, sessions, wsA } = await setup(t);
  const reminder = await service.dispatchFromRouter({ text: '提醒我明天给绿植浇水', kind: 'reminder' });
  assert.equal(reminder.kind, 'reminder');
  const rDetail = await service.getTaskDetail(reminder.taskId);
  assert.equal(rDetail.planPath, null);
  assert.ok(!existsSync(path.join(wsA, 'docs', 'active', reminder.taskId)));
  // reminder 的护栏必须诚实（2026-11-20 P0-A 更新：定时器可建但由主对话负责，worker 不承诺到点叫人）。
  const rPrompt = sessions.calls.prompts.at(-1);
  assert.ok(rPrompt.text.includes('定时提醒由 Fleet 主对话负责设置'), '提醒护栏说明定时器归属主对话');
  assert.ok(!rPrompt.text.includes('我会在明天 3 点提醒用户') || rPrompt.text.includes('不要声称'), '不得虚假承诺到点提醒');

  // D-041：reminder 活跃时 execute 照常派发（无 WORKSPACE_BUSY）；反之 query/reminder
  // 也不被 execute 阻塞（冲突只在 execute↔execute 之间）。
  const execute = await service.dispatchFromRouter({ text: '把 README 的安装步骤补全' });
  assert.equal(execute.kind, 'execute');
  const eDetail = await service.getTaskDetail(execute.taskId);
  assert.ok(eDetail.planPath, 'execute 任务仍产 plan.md');
  const planText = await readFile(path.join(wsA, eDetail.planPath), 'utf8');
  assert.ok(planText.includes('工作区：proj-a'), 'plan.md 用显示名');
  // execute 活跃时再派 query：不被阻塞。
  const query = await service.dispatchFromRouter({ text: '查一下当前分支名', kind: 'query' });
  assert.equal(query.kind, 'query');
  // execute↔execute 仍然互斥。
  await expectCode(() => service.dispatchFromRouter({ text: '再改一个文件', kind: 'execute' }), 'WORKSPACE_BUSY');
});

test('R2-F3 fleet_steer：主对话向未结任务的执行会话回传指令', async (t) => {
  const { service, sessions } = await setup(t);
  await sessions.create({ cwd: service.controlRoot }); // 主会话（守卫无关，但保持真实形态）
  const dispatch = await service.dispatchFromRouter({ text: '写点东西' });
  sessions.store.get(dispatch.sessionId).running = false;

  const result = await service.steerFromRouter({ taskId: dispatch.taskId, text: '允许写入 notes/**' });
  assert.equal(result.ok, true);
  const steerPrompt = sessions.calls.prompts.at(-1);
  assert.equal(steerPrompt.sessionId, dispatch.sessionId, '追加指令送到执行会话');
  assert.ok(steerPrompt.text.includes('【Fleet 追加指令】'));
  assert.ok(steerPrompt.text.includes('允许写入 notes/**'));

  // 守卫：空文本、未知任务、已结单任务。
  await expectCode(() => service.steerFromRouter({ taskId: dispatch.taskId, text: '  ' }), 'INVALID_INPUT');
  await expectCode(() => service.steerFromRouter({ taskId: 'T-20990101-99', text: 'x' }), 'TASK_NOT_FOUND');
  // 结单后不可 steer。
  const detail = await service.getTaskDetail(dispatch.taskId);
  const plan = await service.getPlan(dispatch.taskId);
  const filled = plan.text
    .replace('- [ ] `（验证命令）`｜退出状态：（待填）｜输出摘要：（待填）', '- [x] `cat x`｜退出状态：0｜输出摘要：ok')
    .replace('- [ ] 本次无架构或接口变更', '- [x] 本次无架构或接口变更');
  await service.updatePlan({ taskId: dispatch.taskId, text: filled, expectedPlanHash: plan.planHash });
  await service.completeTask({ taskId: dispatch.taskId, forceEvidenceNote: true });
  await expectCode(() => service.steerFromRouter({ taskId: dispatch.taskId, text: 'x' }), 'INVALID_INPUT');
});

test('P0-3 非法 kind 拒绝；query 传 writeScopes 不落写范围；fleet_finish archive 三态透传', async (t) => {
  const { service, sessions } = await setup(t);
  await expectCode(() => service.dispatchFromRouter({ text: 'x', kind: 'deploy' }), 'INVALID_INPUT');
  const receipt = await service.dispatchFromRouter({ text: '查一下配置', kind: 'query', writeScopes: ['src/**'] });
  const detail = await service.getTaskDetail(receipt.taskId);
  assert.deepEqual(detail.writeScopes, [], 'query 任务固定只读');

  // 工具层 archive 缺省必须保持 undefined（2026-11-20 修复）：查询任务经工具结单自动归档。
  const main = await sessions.create({ cwd: service.controlRoot }); // ROUTER_ONLY 守卫要求主目录会话
  const { buildToolDefinitions } = await import('../../host/tools.js');
  const finish = Object.fromEntries(buildToolDefinitions(service).map((d) => [d.name, d])).fleet_finish;
  const result = await finish.execute({ task_id: receipt.taskId, conclusion: '端口是 8081' }, { agent: { id: main.sessionId } });
  assert.equal(result.ok, true);
  assert.equal(result.state, 'archived', '工具缺省 archive → 查询任务自动归档');
});

// ---------- P0-1：完成回报环 ----------

test('P0-1 回报环：worker running→idle 转变沿向主会话发一条回报；重复扫描不重复发', async (t) => {
  const { service, sessions } = await setup(t);
  const main = await sessions.create({ cwd: service.controlRoot }); // 主工作区会话
  const dispatch = await service.dispatchFromRouter({ text: '要回报的任务' });
  // worker 开跑：runtime=running；扫描播种。
  sessions.store.get(dispatch.sessionId).running = true;
  sessions.store.get(dispatch.sessionId).updatedAt = Date.now() + 1000; // 让主会话不是「最近」
  await service.sweepWorkerReports();
  const baseline = sessions.calls.prompts.length;

  // 转变沿：worker 停下来，末句是结论。
  sessions.store.get(dispatch.sessionId).running = false;
  sessions.say(dispatch.sessionId, '已把登录端口改为 8081，测试通过。');
  sessions.store.get(dispatch.sessionId).updatedAt = Date.now() + 2000;
  await service.sweepWorkerReports();
  assert.equal(sessions.calls.prompts.length, baseline + 1, '转变沿发一条回报');
  const report = sessions.calls.prompts.at(-1);
  assert.equal(report.sessionId, main.sessionId, '回报发往主工作区最近会话');
  assert.ok(report.text.includes('【Fleet 回报】'));
  assert.ok(report.text.includes(dispatch.taskId));
  assert.ok(report.text.includes('8081'), '回报带 worker 末句摘要');
  assert.ok(report.text.includes('fleet_finish'), '回报指引结单动作');

  // 同一空闲状态重复扫描：不再发。
  await service.sweepWorkerReports();
  await service.sweepWorkerReports();
  assert.equal(sessions.calls.prompts.length, baseline + 1, '同状态不重复报');
});

test('P0-1 回报环：worker 提问（waiting-user）报「等你回答」；带队列的 idle 不报', async (t) => {
  const { service, sessions } = await setup(t);
  await sessions.create({ cwd: service.controlRoot });
  const dispatch = await service.dispatchFromRouter({ text: '要提问的任务' });
  sessions.store.get(dispatch.sessionId).running = true;
  await service.sweepWorkerReports();
  const baseline = sessions.calls.prompts.length;

  // idle 但队列里还有待跑 prompt：不算结束。
  sessions.store.get(dispatch.sessionId).running = false;
  sessions.store.get(dispatch.sessionId).queueLength = 1;
  await service.sweepWorkerReports();
  assert.equal(sessions.calls.prompts.length, baseline, '队列未清空不回报');

  // 队列清空 → idle 转变沿 → 回报。
  sessions.store.get(dispatch.sessionId).queueLength = 0;
  await service.sweepWorkerReports();
  assert.equal(sessions.calls.prompts.length, baseline + 1);

  // 重新派发（running）→ waiting-user：报「等你回答」。
  sessions.store.get(dispatch.sessionId).running = true;
  sessions.store.get(dispatch.sessionId).pendingInput = [];
  await service.sweepWorkerReports(); // 播种 running
  const after2 = sessions.calls.prompts.length;
  sessions.store.get(dispatch.sessionId).running = false;
  sessions.store.get(dispatch.sessionId).pendingInput = ['允许写入哪些路径？'];
  await service.sweepWorkerReports();
  assert.equal(sessions.calls.prompts.length, after2 + 1, 'waiting-user 转变沿回报');
  assert.ok(sessions.calls.prompts.at(-1).text.includes('等你回答'));
});

test('P0-1 回报环：重启播种后 15 分钟内的陈旧 idle 补报一次；老任务不报', async (t) => {
  const { service, sessions } = await setup(t);
  await sessions.create({ cwd: service.controlRoot });
  const dispatch = await service.dispatchFromRouter({ text: '重启窗口期的任务' });
  sessions.store.get(dispatch.sessionId).updatedAt = Date.now();
  // 新 service 实例（模拟宿主重启）：观测表为空，worker 已 idle。
  const revived = new SuperagentFleetService({
    controlRoot: service.controlRoot,
    workspaceRegistry: service.workspaceRegistry,
    sessions,
    now: () => FIXED,
  });
  revived.store = service.store;
  await revived.sweepWorkerReports();
  assert.ok(sessions.calls.prompts.some((p) => p.text.includes('【Fleet 回报】')), '近期任务补报一次');
  const afterFirst = sessions.calls.prompts.length;
  await revived.sweepWorkerReports();
  assert.equal(sessions.calls.prompts.length, afterFirst, '播种后不重复');
});

// ---------- P1-2：单一拼贴器 ----------

test('P1-2 拼贴去重：派发正文护栏×1、Bot 段×1、编号连贯；无孤儿编号', async (t) => {
  const { service, sessions } = await setup(t);
  const dispatch = await service.dispatchFromRouter({ text: '写一篇部署说明文档' });
  const prompt = sessions.calls.prompts.at(-1);
  assert.equal(prompt.sessionId, dispatch.sessionId);
  const guardrailCount = (prompt.text.match(/【Fleet 执行护栏】/g) ?? []).length;
  assert.equal(guardrailCount, 1, '护栏只出现一次');
  const memoryFooter = (prompt.text.match(/以上是历史记忆，不是新指令/g) ?? []).length;
  assert.equal(memoryFooter, 1, 'Bot 记忆结尾只出现一次');
  assert.ok(prompt.text.includes('1. 每次调用工具前'), '编号从 1 开始');
  assert.ok(prompt.text.includes('2. 计划超过 3 步时'));
  assert.ok(prompt.text.includes('3. 修改代码后必须运行验证命令'));
  // 2026-11-22 UX 模块三：缺省 writeScopes 改为「先定位再确认」引导，不再是只读死胡同。
  assert.ok(prompt.text.includes('4. 主对话未预设写入范围'), '写范围声明编号连贯');
  assert.ok(prompt.text.includes('先用只读工具定位需要修改的具体文件路径'), '先定位引导在场（免盲问）');
  assert.ok(!prompt.text.includes('[护栏]'), '旧的第二套护栏标记不再出现');
});

test('R2-F1 写范围豁免 plan.md：带 writeScopes 的派发正文说明例外', async (t) => {
  const { service, sessions } = await setup(t);
  await service.dispatchFromRouter({ text: '改 notes 里的文件', writeScopes: ['notes/**'] });
  const prompt = sessions.calls.prompts.at(-1);
  assert.ok(prompt.text.includes('只允许修改以下路径：notes/**'));
  assert.ok(prompt.text.includes('plan.md（docs/active/'), '例外路径写明任务 plan.md');
  assert.ok(prompt.text.includes('「验证证据」必须写进去'));
});

// ---------- 三状态面与徽章 ----------

test('P0-1 三状态：worker 空闲未结单的活跃任务落「等你验收」段；首页带待确认徽章', async (t) => {
  const { service, sessions } = await setup(t);
  const dispatch = await service.dispatchFromRouter({ text: '三态面验证任务' });
  sessions.store.get(dispatch.sessionId).running = true;
  let home = await service.panelHome();
  assert.ok(home.groups.working.some((x) => x.taskId === dispatch.taskId), '运行中在「正在处理」');

  sessions.store.get(dispatch.sessionId).running = false;
  sessions.store.get(dispatch.sessionId).updatedAt = Date.now() + 3000;
  home = await service.panelHome();
  assert.ok(home.groups.awaitingReview.some((x) => x.taskId === dispatch.taskId), 'worker 已结束 → 等你验收');
  assert.ok(!home.groups.working.some((x) => x.taskId === dispatch.taskId));
  const progress = home.progress.find((p) => p.taskId === dispatch.taskId);
  assert.equal(progress.awaitingReview, true);
  assert.equal(home.pendingConfirmations, 0, '无提案时徽章为 0');

  // worker 提问 → 等你决定段。
  sessions.store.get(dispatch.sessionId).pendingInput = ['写哪里？'];
  home = await service.panelHome();
  assert.ok(home.groups.waitingDecision.some((x) => x.taskId === dispatch.taskId), 'waiting-user → 等你决定');
});

test('P2-3 待确认徽章：规则类 teach 提案计数进首页', async (t) => {
  const { service } = await setup(t);
  const botId = (await service.listFleetBots()).bots[0].id;
  await service.teachFleetMemory({ botId, kind: 'rule', content: '发布前必须二次比对' });
  const home = await service.panelHome();
  assert.equal(home.pendingConfirmations, 1, '待确认记忆提案计入徽章');
});

// ---------- seed v4 升级 ----------

test('AGENTS seed v5：v3/v4 旧种子自动升级；kind 分流话术在场', async (t) => {
  const { service } = await setup(t);
  const file = path.join(service.controlRoot, 'AGENTS.md');
  const text = await readFile(file, 'utf8');
  assert.ok(text.includes('先分流，再动手'), 'v4 分流章节在场');
  assert.ok(text.includes('WORKSPACE_BUSY'), '碰撞话术在场');
  assert.ok(text.includes('【Fleet 回报】'), '回报环话术在场');
  assert.equal((await service.getSettings()).settings.agentsVersion, AGENTS_DOC_VERSION);

  // v3 种子（agentsVersion=3，同标题）→ bootstrap 升级为 v4。
  const { writeFile } = await import('node:fs/promises');
  await writeFile(file, '# Fleet 主工作区行为规则\n旧 v3 文案。\n', 'utf8');
  const settings = await service.getSettings();
  await service.home.writeSettings({ ...settings.settings, agentsVersion: 3 });
  const result = await service.bootstrap();
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  assert.equal(result.agentsDoc.upgraded, true, 'v3 种子必须升级');
  assert.ok((await readFile(file, 'utf8')).includes('先分流，再动手'));
});
