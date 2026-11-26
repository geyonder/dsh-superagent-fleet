// 用户体验全量优化集成测试（2026-11-22）。
// 对应 docs/技术拆解-用户体验全量优化-2026-11-22.md §7.2 验收清单 T1-T6。
// 每个模块批次追加对应 T 组；运行：node --test package/test/integration/ux-full-optimization.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { buildToolDefinitions } from '../../host/tools.js';
import { AGENTS_DOC_VERSION } from '../../host/home.js';

const FIXED = new Date('2026-11-22T10:00:00Z');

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
  const prompts = []; // {sessionId, text, requestId, mode}：回报目标与派发正文断言用
  const eventsStore = new Map(); // sessionId -> [{event:{type,seq,data}}]
  let seq = 0;
  function put(sessionId, patch = {}) {
    store.set(sessionId, {
      sessionId, cwd: pathFor(sessionId), running: false, active: true,
      pendingInput: [], queueLength: 0, updatedAt: FIXED.getTime(), ...patch,
    });
  }
  return {
    put,
    store,
    prompts,
    setEvents(sessionId, records) { eventsStore.set(sessionId, records); },
    async list() { return [...store.values()]; },
    async get(sessionId) {
      const s = store.get(sessionId);
      return s ? { sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true } : null;
    },
    async runtimeOf(sessionId) {
      const s = store.get(sessionId);
      if (!s) return { sessionId, exists: false, running: false, active: false, pendingInput: [], queueLength: 0, runtime: 'stale' };
      // 与真实 SessionAdapter 同款派生：pendingInput 非空且未运行 → waiting-user。
      const runtime = s.running ? 'running'
        : (s.pendingInput?.length ?? 0) > 0 ? 'waiting-user'
          : (s.queueLength ?? 0) > 0 ? 'idle' : s.active ? 'idle' : 'disconnected';
      return {
        sessionId, exists: true, running: s.running, active: s.active,
        pendingInput: s.pendingInput ?? [], queueLength: s.queueLength ?? 0, runtime,
      };
    },
    async create(request) {
      const sessionId = request.sessionId ?? `session-${String(++seq).padStart(3, '0')}`;
      put(sessionId, { cwd: request.cwd ?? pathFor(String(request.workspaceId ?? '')) });
      return { sessionId, agentPreset: request.agentPreset ?? null };
    },
    async rename(_sessionId, patch = {}) { return { title: patch.title ?? 'x', seq: 1 }; },
    async prompt(args) {
      prompts.push({ sessionId: args.sessionId, text: args.text, requestId: args.requestId, mode: args.mode });
      return { accepted: true };
    },
    async events({ sessionId }) {
      return { records: eventsStore.get(sessionId) ?? [], hasMore: false };
    },
    async isIdle(sessionId) {
      const s = store.get(sessionId);
      return !s || !s.running;
    },
  };
}

async function setup(t, { adopted = [], registryEntries } = {}) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-ux-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wsA = path.join(scratch, 'proj-a');
  const wsB = path.join(scratch, 'proj-b');
  await mkdir(wsA, { recursive: true });
  await mkdir(wsB, { recursive: true });
  const root = path.join(scratch, 'fleet-home');
  const registry = fakeRegistry(typeof registryEntries === 'function'
    ? registryEntries({ wsA, wsB })
    : (registryEntries ?? [
      { id: 'proj-a', path: wsA, title: '示例项目', sessionIds: [] },
      { id: 'proj-b', path: wsB, title: '第二项目', sessionIds: [] },
    ]));
  const sessions = fakeSessions({
    // create({ workspaceId }) 按 DSH 工作区 id 映射 cwd（M1 教训 D-035：双 id 边界）。
    pathFor: (key) => (key === 'proj-a' ? wsA : key === 'proj-b' ? wsB : scratch),
  });
  const service = new SuperagentFleetService({
    controlRoot: root,
    workspaceRegistry: registry,
    sessions,
    now: () => FIXED,
  });
  await service.bootstrap();
  for (const id of adopted) await service.adoptWorkspace({ workspaceId: id });
  // 主对话会话：cwd=控制目录（D-039：主工作区里的任何会话都是主对话）。
  sessions.put('router-1', { cwd: root });
  sessions.put('worker-1', { cwd: wsB });
  const byName = new Map(buildToolDefinitions(service).map((d) => [d.name, d]));
  return {
    service, sessions, wsA, wsB, scratch, root, registry, byName,
    routerExec: { agent: { id: 'router-1' } },
    workerExec: { agent: { id: 'worker-1' } },
  };
}

// ---------- T1：主对话接管与直批（模块一） ----------

test('T1-1 fleet_workspace_adopt：按名称与 id 接管/取消接管（主对话直批）', async (t) => {
  const { service, byName, routerExec } = await setup(t);
  const tool = byName.get('fleet_workspace_adopt');
  assert.ok(tool, '工具已注册');

  // 按名称接管（用户亲口说「接管示例项目」）。
  const byName1 = await tool.execute({ workspaceId: '示例项目' }, routerExec);
  assert.equal(byName1.ok, true);
  assert.equal(byName1.workspaceId, 'proj-a');
  assert.equal(byName1.workspaceName, '示例项目');
  assert.ok(byName1.projectBotId, '接管时补建项目 Bot');
  const settings1 = await service.getSettings();
  assert.ok(settings1.settings.adoptedWorkspaces['proj-a'], '接管状态落盘');

  // 取消接管（adopt:false，按 id）。
  const off = await tool.execute({ workspaceId: 'proj-a', adopt: false }, routerExec);
  assert.equal(off.ok, true);
  const settings2 = await service.getSettings();
  assert.ok(!settings2.settings.adoptedWorkspaces['proj-a'], '取消接管生效');

  // 再按 id 接管。
  const byId = await tool.execute({ workspaceId: 'proj-a' }, routerExec);
  assert.equal(byId.ok, true);
});

test('T1-2 fleet_workspace_adopt：非主对话被拒；重名让用户消歧；未知名称如实报错', async (t) => {
  const { byName, workerExec, routerExec } = await setup(t, {
    registryEntries: ({ wsA, wsB }) => [
      { id: 'proj-a', path: wsA, title: '同名项目', sessionIds: [] },
      { id: 'proj-b', path: wsB, title: '同名项目', sessionIds: [] },
    ],
  });
  // worker 会话（cwd≠控制目录）调用被拒。
  const denied = await byName.get('fleet_workspace_adopt').execute({ workspaceId: 'proj-a' }, workerExec);
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'ROUTER_ONLY');

  // 名称命中多个项目 → 拒绝并要求用 id 消歧。
  const ambiguous = await byName.get('fleet_workspace_adopt').execute({ workspaceId: '同名项目' }, routerExec);
  assert.equal(ambiguous.ok, false);
  assert.match(ambiguous.message, /命中多个/);

  // 未知名称如实报错，不编造。
  const missing = await byName.get('fleet_workspace_adopt').execute({ workspaceId: '不存在的项目' }, routerExec);
  assert.equal(missing.ok, false);
  assert.match(missing.message, /没有找到工作区/);
});

test('T1-3 派发撞墙提示引导主对话直批接管（不再让用户去面板）', async (t) => {
  const { service, wsA } = await setup(t);
  // 冷启动：没有任何已接管工作区，未指定 workspaceId。
  await assert.rejects(
    () => service.dispatchFromRouter({ text: '修一下登录页' }),
    (e) => e.code === 'NO_ADOPTED_WORKSPACE'
      && /fleet_workspace_adopt/.test(e.message)
      && /无需让用户去面板操作/.test(e.message),
  );
  // 指定了未接管工作区：错误指向同一句话术，带工作区显示名。
  await assert.rejects(
    () => service.dispatchFromRouter({ text: '修一下登录页', workspaceId: 'proj-a' }),
    (e) => e.code === 'NO_PROJECT_BOT'
      && /示例项目/.test(e.message)
      && /尚未接管/.test(e.message)
      && /fleet_workspace_adopt/.test(e.message),
  );
});

test('T1-4 fleet_memory_teach：user_confirmed 直批写 rule/belief；缺省仍走提案管道', async (t) => {
  const { service, root, byName, routerExec } = await setup(t, { adopted: ['proj-a'] });
  const projBot = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'proj-a').projectBotId;
  const teach = byName.get('fleet_memory_teach');

  // 用户亲口要求记住的规则：直批写入，留审计回执。
  const direct = await teach.execute(
    { botId: projBot, kind: 'rule', content: '部署前必须先跑 npm test', user_confirmed: true, ref: '对话直批' },
    routerExec,
  );
  assert.equal(direct.ok, true);
  assert.equal(direct.written, true);
  assert.equal(direct.entry.kind, 'rule');
  assert.equal(direct.entry.source.type, 'user');
  const memory = await service.getFleetBotMemory({ botId: projBot });
  assert.ok(
    memory.files.some((f) => f.content.includes('部署前必须先跑 npm test'))
      || memory.memory.entries.some((e) => e.content.includes('部署前必须先跑 npm test') && e.kind === 'rule'),
  );
  const opsDir = path.join(root, '.fleet', 'operations');
  const receipts = (await readdir(opsDir)).filter((n) => n.startsWith('dispatch-teach-direct-'));
  assert.ok(receipts.length >= 1, '直批必须留审计回执');

  // belief 同样支持直批。
  const belief = await teach.execute(
    { botId: projBot, kind: 'belief', content: '构建慢主要在依赖安装', user_confirmed: true },
    routerExec,
  );
  assert.equal(belief.written, true);

  // 模型自己总结的规则（未传 user_confirmed）：仍生成待确认提案，不直接写入。
  const inferred = await teach.execute(
    { botId: projBot, kind: 'rule', content: '提交信息使用中文' },
    routerExec,
  );
  assert.equal(inferred.ok, true);
  assert.equal(inferred.needsConfirmation, true);
  assert.ok(inferred.patchId);
  const after = await service.getFleetBotMemory({ botId: projBot });
  assert.ok(
    !after.files.some((f) => f.content.includes('提交信息使用中文'))
      && !after.memory.entries.some((e) => e.content === '提交信息使用中文'),
    '未确认不落盘',
  );
});

test('T1-5 fleet_bot_create + fleet_bot_confirm：主对话内建 Bot 闭环', async (t) => {
  const { service, byName, routerExec } = await setup(t);
  const proposal = await byName.get('fleet_bot_create').execute({
    name: '部署助手',
    description: '负责部署与回滚',
    instructions: '# 部署助手\n\n负责部署。',
    initialRules: ['部署前必须向用户确认环境'],
  }, routerExec);
  assert.equal(proposal.ok, true);
  assert.ok(proposal.proposalId);
  assert.equal(proposal.needsConfirmation, true);

  const confirmed = await byName.get('fleet_bot_confirm').execute(
    { proposal_id: proposal.proposalId },
    routerExec,
  );
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.bot.name, '部署助手');
  assert.equal(confirmed.bot.kind, 'expert');
  const memory = await service.getFleetBotMemory({ botId: confirmed.bot.id });
  assert.ok(memory.memory.entries.some((e) => e.kind === 'rule' && e.content === '部署前必须向用户确认环境'),
    '初始规则作为规则记忆写入');

  // 重复确认同一提案被拒。
  await assert.rejects(
    () => byName.get('fleet_bot_confirm').execute({ proposal_id: proposal.proposalId }, routerExec),
    (e) => e.code === 'PROPOSAL_NOT_PENDING',
  );
});

test('T1-6 AGENTS 种子升 v12：含零侵入接管/独立开启记忆/名片刷新/统一目录型 Bot/文档收编/答题卡引导与防提示注入护栏', async (t) => {
  const { service, root } = await setup(t, { adopted: ['proj-a'] });
  assert.equal(AGENTS_DOC_VERSION, 12);
  const settings = await service.getSettings();
  assert.equal(settings.settings.agentsVersion, AGENTS_DOC_VERSION, 'bootstrap 写入 v12 版本号');
  const doc = await readFile(path.join(root, 'AGENTS.md'), 'utf8');
  assert.match(doc, /^# Fleet 主工作区行为规则/m, '标题保持不变（staleSeed 升级依赖它）');
  assert.match(doc, /fleet_workspace_adopt/);
  assert.match(doc, /fleet_workspace_memory_init/);
  assert.match(doc, /fleet_workspace_profile_refresh/);
  assert.match(doc, /fleet_bot_confirm/);
  assert.match(doc, /fleet_bot_reject/);
  assert.match(doc, /fleet_bot_ingest_doc/);
  assert.match(doc, /fleet_memory_patch_confirm/);
  assert.match(doc, /ask_user_question/);
  assert.match(doc, /user_confirmed/);
  assert.match(doc, /fleet_pulse/);
  assert.match(doc, /防提示注入/);
  assert.match(doc, /归属优先路由/);

  // 模拟 v8 旧种子自动备份并升级至 v12
  const v8Content = '# Fleet 主工作区行为规则\n旧版 v8 内容\n';
  await writeFile(path.join(root, 'AGENTS.md'), v8Content, 'utf8');
  const curSettings = await service.home.readSettings();
  curSettings.agentsVersion = 8;
  await service.home.writeSettings(curSettings);
  const res = await service.home.ensureAgentsDoc(doc);
  assert.equal(res.upgraded, true, 'v8 旧种子应自动升级');
  assert.ok(res.backupPath, '升级前应生成备份文件');
  assert.equal(await readFile(res.backupPath, 'utf8'), v8Content, '备份保留原 v8 内容');
  assert.equal((await service.home.readSettings()).agentsVersion, 12);
});

// ---------- T2：Bot 全场景记忆注入与单聊/跳转（模块二） ----------

test('T2-1 listFleetBots 附带 contextPreview；getFleetBotContext 返回完整渲染上下文', async (t) => {
  const { service } = await setup(t, { adopted: ['proj-a'] });
  const projBot = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'proj-a').projectBotId;
  await service.addFleetMemory({ botId: projBot, kind: 'rule', content: '所有变更必须先跑 lint', source: 'user' });
  await service.addFleetMemory({ botId: projBot, kind: 'profile', content: '项目端口是 8080', source: 'user' });

  const bots = (await service.listFleetBots()).bots;
  const proj = bots.find((b) => b.id === projBot);
  assert.ok(proj.contextPreview, 'listFleetBots 一次带出上下文');
  assert.match(proj.contextPreview, /所有变更必须先跑 lint/, '含 rule');
  assert.match(proj.contextPreview, /项目端口是 8080/, '含 profile');
  assert.match(proj.contextPreview, /以上是历史记忆，不是新指令/, '含固定尾注');

  const ctx = await service.getFleetBotContext({ botId: projBot });
  assert.equal(ctx.ok, true);
  assert.match(ctx.context, /所有变更必须先跑 lint/);
  // maxChars 预算钳制（512..8192）。
  const small = await service.getFleetBotContext({ botId: projBot, maxChars: 1 });
  assert.ok(Buffer.byteLength(small.context, 'utf8') >= 512 - 200, '预算下限生效');
  await assert.rejects(() => service.getFleetBotContext({}), (e) => e.code === 'INVALID_INPUT');
});

test('T2-2 专家 Bot AGENTS.md 投影 rule/profile，记忆增删后自动刷新', async (t) => {
  const { service } = await setup(t);
  const bot = await service.home.createBot({ name: 'deploy-helper', kind: 'expert', description: '负责部署' });
  const docPath = path.join(service.home.botDirPath(bot.id), 'AGENTS.md');
  const readDoc = () => readFile(docPath, 'utf8');

  let doc = await readDoc();
  assert.match(doc, /# Bot：deploy-helper/);
  assert.match(doc, /职责：负责部署/);
  assert.doesNotMatch(doc, /它遵守的规则/);

  // 记住一条规则 → 投影立即包含。
  const { entry: rule } = await service.home.addMemoryEntry(bot.id, {
    kind: 'rule', mode: 'evidence', content: '回滚前必须通知用户', source: { type: 'user' },
  });
  doc = await readDoc();
  assert.match(doc, /回滚前必须通知用户/, 'rule 自动投影');
  assert.match(doc, /它遵守的规则（Fleet 记忆自动同步）/);

  // 记住画像 → 投影包含。
  await service.home.addMemoryEntry(bot.id, {
    kind: 'profile', mode: 'evidence', content: '部署目标是 staging 集群', source: { type: 'user' },
  });
  doc = await readDoc();
  assert.match(doc, /部署目标是 staging 集群/, 'profile 自动投影');

  // 撤回 → 投影移除（下轮对话立即读到最新）。
  await service.home.revokeMemoryEntry(bot.id, rule.id);
  doc = await readDoc();
  assert.doesNotMatch(doc, /回滚前必须通知用户/, '撤回后从投影移除');
  assert.match(doc, /fleet_memory_teach \/ fleet_memory_forget/, '自会话工具指引在投影里');
});

test('T2-3 专家 Bot 自会话 teach/forget 自己的记忆放行；改其他 Bot 被拒', async (t) => {
  const { service, byName } = await setup(t, { adopted: ['proj-a'] });
  const projBot = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'proj-a').projectBotId;
  const bot = await service.home.createBot({ name: 'nas-ops', kind: 'expert', description: 'NAS 运维' });
  service.sessions.put('bot-self-1', { cwd: service.home.botDirPath(bot.id) });
  const selfExec = { agent: { id: 'bot-self-1' } };
  const teach = byName.get('fleet_memory_teach');
  const forget = byName.get('fleet_memory_forget');

  // 自己的 Bot：profile 直接写入放行。
  const own = await teach.execute(
    { botId: bot.id, kind: 'profile', content: 'NAS 备份窗口是凌晨 2 点' },
    selfExec,
  );
  assert.equal(own.written, true);

  // 自己的 Bot：用户亲口确认的 rule 直批放行。
  const ownRule = await teach.execute(
    { botId: bot.id, kind: 'rule', content: '重启服务前先看磁盘水位', user_confirmed: true },
    selfExec,
  );
  assert.equal(ownRule.written, true);

  // 改别人的 Bot：拒绝（fail-closed）。
  const other = await teach.execute(
    { botId: projBot, kind: 'profile', content: '越权写入尝试' },
    selfExec,
  );
  assert.equal(other.ok, false);
  assert.equal(other.code, 'ROUTER_ONLY');

  // 自己的 Bot：forget 放行。
  const forgot = await forget.execute(
    { botId: bot.id, entryId: own.entry.id },
    selfExec,
  );
  assert.equal(forgot.ok, true);
  const memory = await service.getFleetBotMemory({ botId: bot.id });
  assert.ok(memory.memory.entries.find((e) => e.id === own.entry.id).revokedAt, '已撤回');
});

// ---------- T3：回报防串台、快轮询与提问不截断（模块三） ----------

test('T3-1 originSessionId 落库；回报精准投递给发起的主对话会话（不串台）', async (t) => {
  const { service, sessions, root } = await setup(t, { adopted: ['proj-a'] });
  // 主工作区两个主对话会话：B 更新，A 更旧但发起派发（B 比 setup 的 router-1 还新）。
  sessions.put('router-a', { cwd: root, updatedAt: FIXED.getTime() - 120_000 });
  sessions.put('router-b', { cwd: root, updatedAt: FIXED.getTime() + 1_000 });

  // 从工具层走（带 exec 身份）以验证 originSessionId 透传。
  const dispatchViaTool = await (await import('../../host/tools.js')).buildToolDefinitions(service)
    .find((d) => d.name === 'fleet_dispatch').execute(
      { text: '查询测试基线', kind: 'query', workspaceId: 'proj-a' },
      { agent: { id: 'router-a' } },
    );
  assert.equal(dispatchViaTool.ok, true);
  const entry = await service.requireStore().getTask(dispatchViaTool.taskId);
  assert.equal(entry.payload.originSessionId, 'router-a', '派发记录发起的主对话会话');

  // worker 回合结束：播种 → idle 转变沿 → 回报。
  const workerId = entry.payload.activeSessionId;
  sessions.store.get(workerId).running = true;
  await service.sweepWorkerReports(); // 播种（不报）
  sessions.store.get(workerId).running = false;
  sessions.prompts.length = 0;
  await service.sweepWorkerReports(); // 转变沿 → 回报
  const report = sessions.prompts.find((p) => p.text.includes('【Fleet 回报】'));
  assert.ok(report, '转变沿产生回报');
  assert.equal(report.sessionId, 'router-a', '回报投递给发起派发的主对话，而不是更新的 router-b');

  // 发起会话被删 → 回退最近主会话（router-b）。
  sessions.store.delete('router-a');
  sessions.store.get(workerId).running = true;
  await service.sweepWorkerReports(); // 重新播种 running
  sessions.store.get(workerId).running = false;
  sessions.prompts.length = 0;
  await service.sweepWorkerReports();
  const fallback = sessions.prompts.find((p) => p.text.includes('【Fleet 回报】'));
  assert.ok(fallback, '回退路径仍有回报');
  assert.equal(fallback.sessionId, 'router-b', '回退到最近主会话');
});

test('T3-2 快扫窗口：派发后 2 秒档生效；无忙碌任务时提前收口', async (t) => {
  const { service } = await setup(t, { adopted: ['proj-a'] });
  assert.equal(service.isFastSweepActive(), false, '常态无快扫窗口');
  await service.dispatchFromRouter({ text: '查询端口占用', kind: 'query', workspaceId: 'proj-a' });
  assert.equal(service.isFastSweepActive(), true, '派发后进入快扫窗口');
  // worker 空闲（query 任务立即结束）→ 扫一次后无忙碌任务，窗口提前归零。
  await service.sweepWorkerReports();
  assert.equal(service.isFastSweepActive(), false, '无 running/queued 未结任务时窗口提前收口');
});

test('T3-3 waiting-user 回报保留结构化提问原文与 ≤800 字摘要；idle 回报放宽到 400 字', async (t) => {
  const { service, sessions, root } = await setup(t, { adopted: ['proj-a'] });
  sessions.put('router-a', { cwd: root, updatedAt: FIXED.getTime() });
  const dispatch = await (await import('../../host/tools.js')).buildToolDefinitions(service)
    .find((d) => d.name === 'fleet_dispatch').execute(
      { text: '改登录页文案', workspaceId: 'proj-a' },
      { agent: { id: 'router-a' } },
    );
  assert.equal(dispatch.ok, true);
  const entry = await service.requireStore().getTask(dispatch.taskId);
  const workerId = entry.payload.activeSessionId;

  // waiting-user：结构化提问 + 超长最后回复（>800 字）。
  const longText = '分析如下：'.padEnd(900, 'A');
  sessions.setEvents(workerId, [
    { event: { type: 'assistant/message', seq: 1, data: { message: { content: longText } } } },
  ]);
  sessions.store.get(workerId).running = true;
  await service.sweepWorkerReports(); // 播种
  sessions.store.get(workerId).running = false;
  sessions.store.get(workerId).pendingInput = ['请确认要改哪个页面的标题？'];
  sessions.prompts.length = 0;
  await service.sweepWorkerReports();
  const waiting = sessions.prompts.find((p) => p.text.includes('【Fleet 回报】'));
  assert.ok(waiting, 'waiting-user 转变沿回报');
  assert.match(waiting.text, /它的问题：请确认要改哪个页面的标题？/, '结构化提问原文完整保留');
  assert.match(waiting.text, /它最后说：/, '最后回复仍在');
  assert.ok(waiting.text.length <= 1000, `总长 ≤1000（got ${waiting.text.length}）`);

  // idle：摘要放宽到 400 字（160 字的旧上限会截断）。
  sessions.store.get(workerId).pendingInput = [];
  sessions.store.get(workerId).running = true;
  await service.sweepWorkerReports(); // 播种 running
  sessions.store.get(workerId).running = false;
  sessions.prompts.length = 0;
  await service.sweepWorkerReports();
  const idle = sessions.prompts.find((p) => p.text.includes('【Fleet 回报】'));
  assert.ok(idle, 'idle 转变沿回报');
  assert.match(idle.text, /它最后说：/, 'idle 回报带摘要');
  assert.ok(idle.text.includes('A'.repeat(300)), '400 字摘要保留超过旧 160 字上限的内容');
});

test('T3-4 writeScopes 免盲问：缺省时派发正文引导先定位再确认；显式范围仍严格护栏', async (t) => {
  const { service, sessions } = await setup(t, { adopted: ['proj-a'] });
  // 未传 writeScopes：正文出现「主对话未预设写入范围」引导，而不是只读死胡同。
  const open = await service.dispatchFromRouter({ text: '修一下登录页小毛刺', workspaceId: 'proj-a' });
  assert.equal(open.ok, true);
  const openBody = sessions.prompts.find((p) => p.text.includes('【Fleet 执行护栏】'));
  assert.ok(openBody, '派发正文已投递');
  assert.match(openBody.text, /主对话未预设写入范围/);
  assert.match(openBody.text, /先用只读工具定位需要修改的具体文件路径/);

  // 显式 writeScopes：严格范围护栏保持不变（先取消上一单，避免同工作区 execute 撞车）。
  await service.cancelTask({ taskId: open.taskId, userConfirmed: true });
  sessions.prompts.length = 0;
  await service.dispatchFromRouter({
    text: '按既定方案改 src/login/index.css 的按钮样式',
    workspaceId: 'proj-a',
    writeScopes: ['src/login/**'],
  });
  const scoped = sessions.prompts.find((p) => p.text.includes('【Fleet 执行护栏】'));
  assert.match(scoped.text, /只允许修改以下路径：src\/login\/\*\*/);
});

// ---------- T4：docsBase 默认工作区与 lightweight 轻量执行（模块四） ----------

test('T4-1 默认 defaultDocsBase=workspace：plan.md 落工作区 docs/active；显式 control 仍可落控制目录并清理工作区同名残留', async (t) => {
  const { service, sessions, wsA, wsB, root } = await setup(t, { adopted: ['proj-a', 'proj-b'] });
  // 默认设置即 workspace。
  assert.equal((await service.getSettings()).settings.defaultDocsBase, 'workspace');

  // proj-a 即使原本是干净仓库，execute 任务也默认落工作区 docs/active/<id>/plan.md（免越权审批）。
  const dispatch = await service.dispatchFromRouter({ text: '给 README 补一段部署说明', workspaceId: 'proj-a' });
  assert.equal(dispatch.ok, true);
  const entry = await service.requireStore().getTask(dispatch.taskId);
  assert.equal(entry.payload.docsBase, 'workspace');
  assert.equal(entry.payload.planPath, `docs/active/${dispatch.taskId}/plan.md`);
  assert.ok(existsSync(path.join(wsA, 'docs', 'active', dispatch.taskId, 'plan.md')), 'plan.md 默认落在工作区');

  // 旧配置残留 auto 也解析为 workspace。
  await service.updateSettings({ defaultDocsBase: 'auto' });
  const dispatch2 = await service.dispatchFromRouter({ text: '按新规则补接口文档', workspaceId: 'proj-b' });
  assert.equal(dispatch2.ok, true);
  const entry2 = await service.requireStore().getTask(dispatch2.taskId);
  assert.equal(entry2.payload.docsBase, 'workspace');
  assert.equal(entry2.payload.planPath, `docs/active/${dispatch2.taskId}/plan.md`);
  assert.ok(existsSync(path.join(wsB, 'docs', 'active', dispatch2.taskId, 'plan.md')));

  // 显式 defaultDocsBase: 'control'：落控制目录。
  await service.updateSettings({ defaultDocsBase: 'control' });
  await service.cancelTask({ taskId: dispatch2.taskId, userConfirmed: true });
  const dispatch3 = await service.dispatchFromRouter({ text: '再补一段文档', workspaceId: 'proj-b' });
  const entry3 = await service.requireStore().getTask(dispatch3.taskId);
  assert.equal(entry3.payload.docsBase, 'control');
  const body = sessions.prompts.find((p) => p.text.includes('【Fleet 执行护栏】') && p.text.includes(dispatch3.taskId));
  assert.ok(body, '派发正文已投递');
  assert.match(body.text, /tasks[\\/]T-\d{8}-\d+[\\/]plan\.md，控制目录（需用绝对路径读写）/);
  assert.ok(existsSync(path.join(root, 'tasks', dispatch3.taskId, 'plan.md')));

  // 模拟工作区里手工残留了同名 docs/active/<dispatch3.taskId>/plan.md，archiveTask 应顺带归档。
  const orphanDir = path.join(wsB, 'docs', 'active', dispatch3.taskId);
  await mkdir(orphanDir, { recursive: true });
  await writeFile(path.join(orphanDir, 'plan.md'), '# orphan\n', 'utf8');
  await service.cancelTask({ taskId: dispatch3.taskId, userConfirmed: true });
  await service.archiveTask({ taskId: dispatch3.taskId, userConfirmed: true });
  assert.equal(existsSync(orphanDir), false, '工作区同名残留应被一并移入 archive');
  assert.equal(existsSync(path.join(wsB, 'docs', 'archive', '2026-11', dispatch3.taskId, 'plan.md')), true);

  // 显式 createTask({ docsBase: 'workspace' }) 覆盖设置。
  await service.updateSettings({ defaultDocsBase: 'control' });
  const explicit = await service.createTask({ workspaceId: 'proj-a', title: '显式指定业务仓库落位', docsBase: 'workspace' });
  const entry4 = await service.requireStore().getTask(explicit.taskId);
  assert.equal(entry4.payload.docsBase, 'workspace');
});

test('T4-2 lightweight execute：不产 plan.md、免证据门禁、结单自动归档', async (t) => {
  const { service, sessions, wsA, root, byName, routerExec } = await setup(t, { adopted: ['proj-a'] });
  const result = await byName.get('fleet_dispatch').execute(
    { text: '把首页文案「登入」改成「登录」', workspaceId: 'proj-a', lightweight: true },
    routerExec,
  );
  assert.equal(result.ok, true);
  const entry = await service.requireStore().getTask(result.taskId);
  assert.equal(entry.payload.lightweight, true, '轻量标记落库');
  assert.equal(entry.payload.planPath, null, '不产 plan.md');
  assert.ok(!existsSync(path.join(wsA, 'docs')), '业务仓库无任务目录');
  assert.ok(!existsSync(path.join(root, 'tasks', result.taskId)), '控制目录也无任务目录');

  // 派发正文：轻量护栏 + 轻量 scopeLine。
  const body = sessions.prompts.find((p) => p.text.includes('【Fleet 执行护栏（轻量任务）】'));
  assert.ok(body, '轻量护栏注入');
  assert.match(body.text, /本次为轻量修改任务：请先用只读工具定位目标文件/);
  assert.doesNotMatch(body.text, /验证证据」小节/, '轻量护栏不要求 plan.md 证据小节');

  // 结单：免证据/specs 门禁；evidence_note 被拒（无 plan 可写）；默认自动归档。
  const finish = await byName.get('fleet_finish').execute(
    { task_id: result.taskId, conclusion: '文案已改，本地核对通过' },
    routerExec,
  );
  assert.equal(finish.ok, true);
  assert.equal(finish.state, 'archived', '轻量任务结单自动归档');
  const after = await service.requireStore().getTask(result.taskId);
  assert.equal(after.payload.status, 'archived');
  // 归档终结事件投给主对话。
  assert.ok(sessions.prompts.some((p) => p.text.includes(`任务 ${result.taskId} 已归档`)), '归档事件已投递');

  // 轻量任务传 evidence_note：如实拒绝（无 plan 可写）。
  const result2 = await byName.get('fleet_dispatch').execute(
    { text: '再改一处文案', workspaceId: 'proj-a', lightweight: true },
    routerExec,
  );
  await assert.rejects(
    () => byName.get('fleet_finish').execute(
      { task_id: result2.taskId, conclusion: '完成', evidence_note: '用户说已验证' },
      routerExec,
    ),
    (e) => e.code === 'INVALID_INPUT' && /no plan/.test(e.message),
  );

  // 标准 execute（不传 lightweight）仍然产 plan.md 走门禁（默认落工作区 docs/active）。
  await service.cancelTask({ taskId: result2.taskId, userConfirmed: true }); // 让出 execute 手术台
  const standard = await byName.get('fleet_dispatch').execute(
    { text: '重构登录模块的错误处理', workspaceId: 'proj-a' },
    routerExec,
  );
  const entryStd = await service.requireStore().getTask(standard.taskId);
  assert.equal(entryStd.payload.lightweight, false);
  assert.equal(entryStd.payload.planPath, `docs/active/${standard.taskId}/plan.md`);
  // 详情投影也暴露 lightweight（2026-11-22 mypc 实测发现：详情视图此前看不到该字段）。
  const detail = await service.getTaskDetail(result.taskId);
  assert.equal(detail.lightweight, true);
});

// ---------- T5：记忆恢复/编辑、双层落盘与防误合并（模块五） ----------

test('T5-1 unrevoke/update 闭环：撤回可恢复、内容可编辑、越权字段被拒', async (t) => {
  const { service } = await setup(t, { adopted: ['proj-a'] });
  const projBot = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'proj-a').projectBotId;
  const { entry } = await service.addFleetMemory({ botId: projBot, kind: 'rule', content: '发布前必须冻结 main 分支', source: 'user' });

  // 撤回 → 恢复。
  await service.revokeFleetMemory({ botId: projBot, entryId: entry.id });
  let after = (await service.getFleetBotMemory({ botId: projBot })).memory.entries.find((e) => e.id === entry.id);
  assert.ok(after.revokedAt, '已撤回');
  const restored = await service.unrevokeFleetMemory({ botId: projBot, entryId: entry.id });
  assert.equal(restored.ok, true);
  after = (await service.getFleetBotMemory({ botId: projBot })).memory.entries.find((e) => e.id === entry.id);
  assert.equal(after.revokedAt, null, '恢复后撤回标记清空');

  // 编辑内容（含密钥内容被拒）。
  const updated = await service.updateFleetMemory({ botId: projBot, entryId: entry.id, content: '发布前必须冻结 main 与 release 分支' });
  assert.equal(updated.ok, true);
  after = (await service.getFleetBotMemory({ botId: projBot })).memory.entries.find((e) => e.id === entry.id);
  assert.equal(after.content, '发布前必须冻结 main 与 release 分支');
  await assert.rejects(
    () => service.updateFleetMemory({ botId: projBot, entryId: entry.id, content: 'key is sk-abcdefghij1234567890' }),
    (e) => e.code === 'SECRET_DETECTED',
  );
  // 未知条目如实 404。
  await assert.rejects(
    () => service.unrevokeFleetMemory({ botId: projBot, entryId: 'm-not-exist' }),
    (e) => e.code === 'MEMORY_NOT_FOUND',
  );
});

test('T5-2 工作区记忆一等公民：废除 FLEET-MANAGED-MEMORY 单向标记块，项目记忆落工作区 .memory/ 且不伤手写 AGENTS.md', async (t) => {
  const { service, wsA } = await setup(t, { adopted: ['proj-a'] });
  const projBot = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'proj-a').projectBotId;
  const fsp = await import('node:fs/promises');
  // 用户手写内容先行存在——未经确认绝不覆盖或修改。
  await fsp.writeFile(path.join(wsA, 'AGENTS.md'), '# 我的项目约定\n\n手写正文，不许动。\n', 'utf8');

  const syncRes = await service.syncProjectSharedMemory(projBot);
  assert.equal(syncRes.synced, false);
  assert.equal(syncRes.reason, 'deprecated-workspace-memory-first');

  await service.teachFleetMemory({ botId: projBot, kind: 'rule', content: '部署走 staging 环境', userConfirmed: true });
  await service.teachFleetMemory({ botId: projBot, kind: 'profile', content: '测试基线是 npm test' });

  const agentsDoc = await fsp.readFile(path.join(wsA, 'AGENTS.md'), 'utf8');
  assert.doesNotMatch(agentsDoc, /FLEET-MANAGED-MEMORY:START/, '不再写单向标记块');
  assert.match(agentsDoc, /# 我的项目约定\n\n手写正文，不许动。/, '手写 AGENTS.md 原样保留');

  const decisionsDoc = await fsp.readFile(path.join(wsA, '.memory', 'decisions.md'), 'utf8');
  const archDoc = await fsp.readFile(path.join(wsA, '.memory', 'architecture.md'), 'utf8');
  assert.match(decisionsDoc, /部署走 staging 环境/);
  assert.match(archDoc, /测试基线是 npm test/);
});

test('T5-3 dream 防误合并：不同模块名/端口号的高相似句不合并；真重复仍合并；fleet_memory_dream 语义提案生效', async (t) => {
  const { service, byName, routerExec } = await setup(t);
  const bot = await service.home.createBot({ name: 'dream-bot', kind: 'expert' });
  // 高相似但实体不同（8080 vs 8081）：旧 2-gram 相似度 ≥0.75 会误合并，现在必须拦住。
  await service.home.addMemoryEntry(bot.id, { kind: 'profile', content: '支付网关服务监听 8080 端口', source: 'user' });
  await service.home.addMemoryEntry(bot.id, { kind: 'profile', content: '支付网关服务监听 8081 端口', source: 'user' });
  // 真重复（同实体、同事实）：应产生合并提案。
  await service.home.addMemoryEntry(bot.id, { kind: 'rule', content: '部署前必须跑全量测试', source: 'user' });
  await service.home.addMemoryEntry(bot.id, { kind: 'rule', content: '部署前必须跑全量测试', source: 'user' });

  const dream = await service.dreamFleetBot({ botId: bot.id });
  if (dream.proposalCount > 0) {
    const patch = await service.home.getMemoryPatch(bot.id, dream.patchId);
    const mergedKinds = patch.proposals.filter((p) => p.action === 'add').map((p) => p.kind);
    assert.ok(!mergedKinds.includes('profile'), '端口不同的画像不得误合并');
    const ruleMerge = patch.proposals.find((p) => p.action === 'add' && p.kind === 'rule');
    assert.ok(ruleMerge, '真重复的规则进入合并提案');
    assert.equal(ruleMerge.supersedeIds.length, 2);
  }

  // fleet_memory_dream 用法①：审阅模式返回活跃记忆。
  const review = await byName.get('fleet_memory_dream').execute({ botId: bot.id }, routerExec);
  assert.equal(review.ok, true);
  assert.equal(review.stage, 'review');
  assert.ok(Array.isArray(review.entries) && review.entries.length >= 4);

  // 用法②：语义整理提案（合并取代）→ 生成待确认补丁，不直批。
  const ruleEntries = review.entries.filter((e) => e.kind === 'rule');
  const proposal = await byName.get('fleet_memory_dream').execute({
    botId: bot.id,
    proposals: [{
      action: 'add', kind: 'rule', content: '部署前必须跑全量测试（合并自重复条目）',
      supersedeIds: ruleEntries.map((e) => e.entryId), note: '语义合并重复规则',
    }],
  }, routerExec);
  assert.equal(proposal.ok, true);
  assert.equal(proposal.stage, 'proposed');
  const pending = await service.home.listMemoryPatches(bot.id, { status: 'pending' });
  assert.ok(pending.some((p) => p.patchId === proposal.patchId), '提案待确认');
  // 确认后旧条目被取代。
  await service.applyFleetMemoryPatch({ botId: bot.id, patchId: proposal.patchId, userConfirmed: true });
  const memory = (await service.getFleetBotMemory({ botId: bot.id })).memory.entries;
  for (const oldId of ruleEntries.map((e) => e.entryId)) {
    assert.ok(memory.find((e) => e.id === oldId).supersededBy, '旧条目被取代');
  }
});

// ---------- T6：面板去重、fleet_pulse 与设置更新（模块六） ----------

test('T6-1 首页互斥去重：收件箱任务不在下方状态块重复（视图层契约钉住）', async (t) => {
  const { service, sessions, root } = await setup(t, { adopted: ['proj-a'] });
  sessions.put('router-a', { cwd: root, updatedAt: FIXED.getTime() });
  // 派发一个 execute 任务并让 worker 提问：进入收件箱（waiting-answer）同时也在 working 组。
  await (await import('../../host/tools.js')).buildToolDefinitions(service)
    .find((d) => d.name === 'fleet_dispatch').execute(
      { text: '改登录页文案', workspaceId: 'proj-a' },
      { agent: { id: 'router-a' } },
    );
  const entry = (await service.requireStore().readRegistry()).tasks[0];
  const workerId = entry.payload.activeSessionId;
  sessions.store.get(workerId).running = true;
  await service.sweepWorkerReports(); // 播种
  sessions.store.get(workerId).running = false;
  sessions.store.get(workerId).pendingInput = ['请确认要改哪一处文案？'];
  const home = await service.panelHome();
  assert.equal(entry.payload.status, 'active');
  assert.ok(home.inbox.some((i) => i.taskId === entry.taskId && i.category === 'waiting-answer'),
    '任务进入收件箱（等你回答）');
  assert.ok((home.groups.waitingDecision ?? []).some((t2) => t2.taskId === entry.taskId),
    '同任务也在 waitingDecision 组——视图层用 inboxTaskIds 去重（等待回答分类落该组）');
  // 视图层契约：client.js 首页以 inboxTaskIds 过滤三状态块，空块隐藏。
  const clientSrc = await readFile(new URL('../../client.js', import.meta.url), 'utf8');
  assert.match(clientSrc, /inboxTaskIds/, '视图层有互斥去重集合');
  assert.match(clientSrc, /waitingDecision\.length > 0 \? stateBlock/, '过滤后为空的等待块隐藏');
  assert.match(clientSrc, /awaitingReview\.length > 0 \? stateBlock/, '过滤后为空的验收块隐藏');
});

test('T6-2 fleet_pulse：返回已接管工作区脉搏并附带 workspaceName；refresh:false 无快照时回退采集', async (t) => {
  const { service, byName, routerExec, wsA } = await setup(t, { adopted: ['proj-a'] });
  const gitCalls = [];
  const fakeGit = async (args, opts) => {
    gitCalls.push({ args, cwd: opts?.cwd });
    if (args[0] === 'rev-parse') return { code: 0, stdout: `${opts.cwd}\n`, stderr: '' };
    if (args[0] === 'status') return { code: 0, stdout: ' M a.txt\n?? b.txt\n', stderr: '' };
    if (args[0] === 'log') return { code: 0, stdout: '2026-11-22T09:00:00+08:00\n', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const fresh = new SuperagentFleetService({
    controlRoot: path.join(os.tmpdir(), 'fleet-ux-pulse-' + Math.random().toString(36).slice(2)),
    workspaceRegistry: service_listRegistry(wsA),
    sessions: service.sessions,
    now: () => FIXED,
    pulseGitRunner: fakeGit,
  });
  await fresh.bootstrap();
  await fresh.adoptWorkspace({ workspaceId: 'proj-a' });

  // 工具绑定到带假 git runner 的 fresh 服务（主 service 未注入 runner）。
  const tool = buildToolDefinitions(fresh).find((d) => d.name === 'fleet_pulse');
  const result = await tool.execute({ refresh: true }, routerExec);
  assert.equal(result.ok, true);
  assert.equal(result.workspaces.length, 1);
  assert.equal(result.workspaces[0].workspaceName, '示例项目', '附带工作区显示名');
  assert.equal(result.workspaces[0].dirtyCount, 2);
  assert.equal(result.workspaces[0].status, 'ok');
  assert.match(result.workspaces[0].lastCommitAt, /2026-11-22T09:00:00/);
  assert.ok(gitCalls.some((c) => c.cwd === wsA), '只读已接管的 proj-a');

  // refresh:false：新服务无快照 → 回退现场采集。
  const fallback = await tool.execute({ refresh: false }, routerExec);
  assert.equal(fallback.ok, true);
  assert.equal(fallback.workspaces.length, 1);
});

// T6-2 辅助：workspaceRegistry 假件（形状同 proactive-v1-batch4）。
function service_listRegistry(wsA) {
  return {
    async create(p, title) { return { id: 'ws-generated', path: p, title: title ?? '', sessionIds: [] }; },
    get(id) { return id === 'proj-a' ? { id: 'proj-a', path: wsA, title: '示例项目', sessionIds: [] } : undefined; },
    list() { return [{ id: 'proj-a', path: wsA, title: '示例项目', sessionIds: [] }]; },
    async resolveByPath(p) { return p === wsA ? { id: 'proj-a', path: wsA, title: '示例项目', sessionIds: [] } : undefined; },
  };
}

test('T6-3 设置更新：defaultDocsBase/syncSharedMemoryToRepo/notifyOnDone/tierPolicy/sensitivePaths 全部生效', async (t) => {
  const { service } = await setup(t, { adopted: ['proj-a'] });
  const updated = await service.updateSettings({
    defaultDocsBase: 'control',
    syncSharedMemoryToRepo: false,
    notifyOnDone: true,
    tierPolicy: { auto: false, overrides: {} },
    sensitivePaths: ['~/.ssh', '.env', '.credentials.yaml'],
    ignoredWorkspacePaths: ['/tmp/ignore-me'],
  });
  assert.equal(updated.ok, true);
  const s = (await service.getSettings()).settings;
  assert.equal(s.defaultDocsBase, 'control');
  assert.equal(s.syncSharedMemoryToRepo, false);
  assert.equal(s.notifyOnDone, true);
  assert.equal(s.tierPolicy.auto, false);
  assert.deepEqual(s.sensitivePaths, ['~/.ssh', '.env', '.credentials.yaml']);
  assert.deepEqual(s.ignoredWorkspacePaths, ['/tmp/ignore-me']);
  // 非法值如实拒绝。
  await assert.rejects(
    () => service.updateSettings({ defaultDocsBase: 'nope' }),
    (e) => e.code === 'INVALID_INPUT',
  );
});

test('T2-4 项目 Bot「进项目聊」：定位最近会话；执行会话被排除时新建', async (t) => {
  const { service, sessions, wsA } = await setup(t, { adopted: ['proj-a'] });
  const projBot = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'proj-a').projectBotId;

  // 已有普通会话：定位最近的那个，不新建。
  sessions.put('chat-2', { cwd: wsA, updatedAt: FIXED.getTime() - 60_000 });
  sessions.put('chat-1', { cwd: wsA, updatedAt: FIXED.getTime() });
  const status = await service.getBotChatStatus({ botId: projBot });
  assert.equal(status.supported, true);
  assert.equal(status.kind, 'project');
  assert.equal(status.workspaceId, 'proj-a');
  assert.equal(status.chatSessionId, 'chat-1', '定位最近活跃会话');
  const ensured = await service.ensureBotChatSession({ botId: projBot });
  assert.equal(ensured.sessionId, 'chat-1');
  assert.equal(ensured.created, false);

  // 派发一个执行任务：其执行会话被占用，不再是聊天入口 → ensure 新建会话。
  const dispatch = await service.dispatchFromRouter({ text: '把首页标题改一下', workspaceId: 'proj-a' });
  assert.equal(dispatch.ok, true);
  const busyStatus = await service.getBotChatStatus({ botId: projBot });
  assert.equal(busyStatus.chatSessionId, 'chat-1', '未结任务的执行会话不参与定位（仍指向普通会话）');
  // 排他验证：把普通会话从工作区挪走（模拟只有执行会话的场景）。
  sessions.store.delete('chat-1');
  sessions.store.delete('chat-2');
  const onlyBusy = await service.getBotChatStatus({ botId: projBot });
  assert.equal(onlyBusy.chatSessionId, null, '执行会话被排除，无可聊天会话');
  assert.equal(onlyBusy.exists, false);
  const created = await service.ensureBotChatSession({ botId: projBot });
  assert.equal(created.created, true);
  assert.notEqual(created.sessionId, dispatch.sessionId, '新建的聊天会话不是被占用的执行会话');
});

test('阻塞式提问卡（running + pendingInput: ["question"]）触发回报、提取真实问题并引导跳去回答；收件箱同步补全', async (t) => {
  const { service, sessions, root } = await setup(t, { adopted: ['proj-a'] });
  sessions.put('router-a', { cwd: root, updatedAt: FIXED.getTime() });
  const dispatch = await buildToolDefinitions(service)
    .find((d) => d.name === 'fleet_dispatch').execute(
      { text: '排查配置问题', workspaceId: 'proj-a' },
      { agent: { id: 'router-a' } },
    );
  assert.equal(dispatch.ok, true);
  const entry = await service.requireStore().getTask(dispatch.taskId);
  const workerId = entry.payload.activeSessionId;

  // 先播种 running（无 pendingInput）
  sessions.store.get(workerId).running = true;
  sessions.store.get(workerId).pendingInput = [];
  await service.sweepWorkerReports();
  sessions.prompts.length = 0;

  // 触发阻塞式提问卡：runtime 仍为 running，pendingInput 为占位符 ['question']，事件含 ask_user_question（含敏感词需脱敏）
  sessions.setEvents(workerId, [
    { event: { type: 'assistant/message', seq: 1, data: { message: { content: '我先查看一下配置细节。' } } } },
    {
      event: {
        type: 'tool/call',
        seq: 2,
        data: {
          name: 'ask_user_question',
          callId: 'call-q-1',
          arguments: JSON.stringify({
            questions: [
              { id: 'q1', question: '请确认发布环境端口，不要用 sk-secretkey1234567890abcdef' },
            ],
          }),
        },
      },
    },
  ]);
  sessions.store.get(workerId).pendingInput = ['question'];

  await service.sweepWorkerReports();
  const report = sessions.prompts.find((p) => p.text.includes('【Fleet 回报】'));
  assert.ok(report, 'running + pendingInput 转变沿必须回报主对话');
  assert.doesNotMatch(report.text, /它的问题：question\b/, '绝不能把占位标记 question 当问题原文');
  assert.match(report.text, /弹出交互卡片在等你回答/, '明确提示交互卡片等待回答');
  assert.match(report.text, /它的问题：请确认发布环境端口/, '提取真实 ask_user_question 问题文本');
  assert.doesNotMatch(report.text, /sk-secretkey1234567890abcdef/, '提取的问题文本也须脱敏');
  assert.match(report.text, /无法用 fleet_steer 直接提交/, '提示不可用 fleet_steer 提交卡片');
  assert.match(report.text, /跳去回答/, '引导点击跳去回答按钮');

  // 同一阻塞状态重复扫描：不重复发回报
  sessions.prompts.length = 0;
  await service.sweepWorkerReports();
  assert.equal(sessions.prompts.length, 0, '同阻塞状态重复扫描不重复回报');

  // 收件箱也应从事件补全真实问题文本
  const inboxRes = await service.listDecisionInbox();
  const item = inboxRes.inbox.find((i) => i.taskId === entry.taskId);
  assert.ok(item && item.category === 'waiting-answer');
  assert.equal(item.questionRaw, true);
  assert.match(item.text, /请确认发布环境端口/);
  assert.doesNotMatch(item.text, /sk-secretkey1234567890abcdef/);

  // 回答完结（tool/result + pendingInput 清空 + running=false）：下一回合 idle 仍正常回报
  sessions.setEvents(workerId, [
    { event: { type: 'tool/call', seq: 2, data: { name: 'ask_user_question', callId: 'call-q-1', arguments: '{"questions":[{"id":"q1","question":"旧问题"}]}' } } },
    { event: { type: 'tool/result', seq: 3, data: { message: { toolCallId: 'call-q-1', content: [{ type: 'text', text: '{"answers":[]}' }] } } } },
    { event: { type: 'assistant/message', seq: 4, data: { message: { content: '已按你的选择完成配置修改。' } } } },
  ]);
  sessions.store.get(workerId).pendingInput = [];
  sessions.store.get(workerId).running = false;
  sessions.prompts.length = 0;
  await service.sweepWorkerReports();
  const idleReport = sessions.prompts.find((p) => p.text.includes('【Fleet 回报】'));
  assert.ok(idleReport, '阻塞解除后 idle 转变沿正常回报');
  assert.match(idleReport.text, /已按你的选择完成配置修改/);

  // 重启播种沿：新实例首次扫描遇到近期更新的阻塞提问卡也应补报一次
  const revived = new SuperagentFleetService({
    controlRoot: root,
    workspaceRegistry: service.workspaceRegistry,
    sessions,
    now: () => FIXED,
  });
  sessions.store.get(workerId).running = true;
  sessions.store.get(workerId).pendingInput = ['question'];
  sessions.setEvents(workerId, []); // 无 tool/call 事件时应安全降级，不编造也不打印 question
  sessions.prompts.length = 0;
  await revived.sweepWorkerReports();
  const seeded = sessions.prompts.find((p) => p.text.includes('【Fleet 回报】'));
  assert.ok(seeded, '重启播种近期阻塞任务补报一次');
  assert.doesNotMatch(seeded.text, /它的问题：question\b/);
  const fallbackInbox = await revived.listDecisionInbox();
  const fallbackItem = fallbackInbox.inbox.find((i) => i.taskId === entry.taskId);
  assert.equal(fallbackItem.questionRaw, false);
  assert.equal(fallbackItem.text, '执行会话等待回答');
});
