// 2026-11-25 试用复盘 P0-P2 修复集成测试：
// - P0.1: defaultDocsBase=workspace 与孤儿工作区目录归档
// - P0.2: approval/request & user-questions/request 瀑布流桥接与原地审批/作答
// - P1:   建 Bot/记忆提案去重与自动核销、结单归档不双连提醒、瞬时 idle 防误报、轻量 steer 护栏修复
// - P2:   专家 Bot 分层记忆目录（globalMemoryRoot/experts/<botDir>/.memory/）与 Dreamer
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService, renderDispatchGuardrails } from '../../host/service.js';
import { buildToolDefinitions } from '../../host/tools.js';
import { buildRouteTable } from '../../host/routes.js';
import { apply as applyHostPlugin } from '../../index.js';

const FIXED = new Date('2026-11-25T10:00:00Z');

function makeRegistry(entries) {
  return {
    async create(p, title) {
      const hit = entries.find((e) => path.resolve(e.path) === path.resolve(p));
      if (hit) return hit;
      const ws = { id: `ws-${entries.length + 1}`, path: p, title: title ?? path.basename(p), sessionIds: [] };
      entries.push(ws);
      return ws;
    },
    get(id) { return entries.find((e) => e.id === id) ?? null; },
    list() { return entries.slice(); },
    async resolveByPath(p) { return entries.find((e) => path.resolve(e.path) === path.resolve(p)) ?? undefined; },
  };
}

function makeSessions({ pathFor = () => '/tmp/x' } = {}) {
  const store = new Map();
  let seq = 0;
  const calls = { created: [], prompts: [] };
  return {
    store,
    calls,
    async list() { return [...store.values()].map((s) => ({ sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true, updatedAt: s.updatedAt ?? 1000 })); },
    async get(sessionId) { const s = store.get(sessionId); return s ? { sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true } : null; },
    async runtimeOf(sessionId) {
      const s = store.get(sessionId);
      if (!s) return { sessionId, exists: false, running: false, active: false, pendingInput: [], queueLength: 0, runtime: 'stale' };
      return {
        sessionId,
        exists: true,
        running: s.running,
        active: true,
        pendingInput: s.pendingInput ?? [],
        queueLength: s.queueLength ?? 0,
        runtime: s.running ? 'running' : 'idle',
      };
    },
    async create(request) {
      const sessionId = request.sessionId ?? `session-${String(++seq).padStart(3, '0')}`;
      store.set(sessionId, {
        sessionId,
        cwd: request.cwd ?? pathFor(String(request.workspaceId ?? '')),
        running: false,
        events: [],
        pendingInput: [],
        updatedAt: Date.now() + seq,
      });
      calls.created.push(request);
      return { sessionId, agentPreset: request.agentPreset ?? null };
    },
    async rename({ sessionId, title }) { const s = store.get(sessionId); if (s) s.title = title; return { title, seq: 1 }; },
    async prompt({ sessionId, requestId, mode, text }) {
      const s = store.get(sessionId);
      if (s) {
        s.events.push({ event: { seq: s.events.length + 1, type: 'user/message', data: { source: { rpcId: requestId }, content: [{ type: 'text', text }] } } });
        s.running = true;
      }
      calls.prompts.push({ sessionId, requestId, mode, text });
      return { accepted: true };
    },
    async events({ sessionId }) { return { records: store.get(sessionId)?.events ?? [], hasMore: false }; },
    async isIdle(sessionId) { return !store.get(sessionId)?.running; },
  };
}

async function setup(t, { now = () => FIXED } = {}) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'fleet-p0p2-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const wsA = path.join(tmp, 'proj-a');
  await mkdir(wsA, { recursive: true });
  const controlRoot = path.join(tmp, 'fleet-home');
  const registry = makeRegistry([{ id: 'proj-a', path: wsA, title: 'proj-a', sessionIds: [] }]);
  const sessions = makeSessions({ pathFor: (id) => registry.get(id)?.path ?? tmp });
  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: registry,
    sessions,
    now,
  });
  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'proj-a', userConfirmed: true });
  const router = await sessions.create({ cwd: controlRoot });
  const byName = Object.fromEntries(buildToolDefinitions(service).map((d) => [d.name, d]));
  const routes = buildRouteTable(service);
  const callRoute = async (method, p, body) => {
    const pathname = p.split('?')[0];
    const route = routes.find((r) => r.method === method && r.path === `/api/superagent-fleet/${pathname}`);
    assert.ok(route, `missing route ${method} ${pathname}`);
    const res = await route.run(body ?? {}, {}, { url: `http://localhost/api/superagent-fleet/${p}` });
    return { status: res.status, json: await res.json() };
  };
  return { tmp, controlRoot, wsA, service, sessions, router, byName, callRoute };
}

test('P0.2：Waterfall 桥接托管 worker 审批与提问卡，主对话/非托管会话直接放行 next()', async (t) => {
  const { service, sessions, router, callRoute } = await setup(t);
  const dispatch = await service.dispatchFromRouter({
    text: '修改配置并跑测试',
    workspaceId: 'proj-a',
    originSessionId: router.sessionId,
  });

  // 1. 非托管会话（如主对话本身）直接调用 next()，不进 pendingInteractions
  let nextCalled = 0;
  const passthrough = await service.handleApprovalRequest(
    { agent: { id: router.sessionId }, toolName: 'bash', reason: '主对话自查' },
    async () => { nextCalled += 1; return 'allowed-once'; },
  );
  assert.equal(passthrough, 'allowed-once');
  assert.equal(nextCalled, 1);
  assert.equal(service.listPendingInteractions().length, 0);

  // 2. 托管 worker 的 approval/request 被拦截并进入 inbox + pending-interactions，向主对话发精确回报
  const promptsBefore = sessions.calls.prompts.length;
  let workerApprovalSettled = false;
  const approvalPromise = service.handleApprovalRequest(
    { agent: { id: dispatch.sessionId }, toolName: 'write', reason: '写入 docs/active 计划文件，token sk-1234567890abcdef1234' },
    async () => 'unavailable',
  ).then((out) => {
    workerApprovalSettled = true;
    return out;
  });

  // 等待微任务让 redactText + notifyPendingInteraction 完成
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(workerApprovalSettled, false);
  const listed = await callRoute('GET', 'pending-interactions');
  assert.equal(listed.json.data.interactions.length, 1);
  const inter = listed.json.data.interactions[0];
  assert.equal(inter.kind, 'approval');
  assert.equal(inter.toolName, 'write');
  assert.match(inter.reason, /\[REDACTED:key\]/, '审批理由必须经过脱敏');

  const inboxRes = await callRoute('GET', 'inbox');
  assert.equal(inboxRes.json.data.routerSessionId, router.sessionId);
  assert.ok(inboxRes.json.data.activeWorkerSessionIds.includes(dispatch.sessionId));
  const inboxItem = inboxRes.json.data.inbox.find((i) => i.taskId === dispatch.taskId);
  assert.equal(inboxItem.category, 'waiting-answer');
  assert.equal(inboxItem.interaction.interactionId, inter.interactionId);

  const reportPrompt = sessions.calls.prompts.slice(promptsBefore).find((p) => p.sessionId === router.sessionId);
  assert.ok(reportPrompt, '拦截后向主对话发精确汇报');
  assert.match(reportPrompt.text, /工具：write/);
  assert.match(reportPrompt.text, /无需切换工作区/);

  // 原地批准
  const resolved = await callRoute('POST', 'pending-interactions/resolve', {
    interactionId: inter.interactionId,
    decision: 'allowed-once',
  });
  assert.equal(resolved.status, 200);
  assert.equal(await approvalPromise, 'allowed-once');
  assert.equal(service.listPendingInteractions().length, 0);

  // 3. 托管 worker 的 user-questions/request 拦截 + 原地作答 + delegate 回退
  const qPromise = service.handleQuestionRequest(
    {
      agent: { id: dispatch.sessionId },
      questions: [{ id: 'mode', question: '选择构建模式？', options: [{ label: '生产构建' }, { label: '开发构建' }] }],
    },
    async () => ({ answers: [{ id: 'mode', selected: ['fallback'] }] }),
  );
  await new Promise((r) => setTimeout(r, 20));
  const qInter = service.listPendingInteractions()[0];
  assert.equal(qInter.kind, 'question');
  const qResolved = await callRoute('POST', 'pending-interactions/resolve', {
    interactionId: qInter.interactionId,
    answers: [{ id: 'mode', selected: ['生产构建'] }],
  });
  assert.equal(qResolved.status, 200);
  assert.deepEqual(await qPromise, { answers: [{ id: 'mode', selected: ['生产构建'] }] });

  // 4. delegate: true 委托回 next()
  const dPromise = service.handleApprovalRequest(
    { agent: { id: dispatch.sessionId }, toolName: 'bash', reason: '委托原会话' },
    async () => 'rejected',
  );
  await new Promise((r) => setTimeout(r, 20));
  const dInter = service.listPendingInteractions()[0];
  const dRes = await callRoute('POST', 'pending-interactions/resolve', {
    interactionId: dInter.interactionId,
    delegate: true,
  });
  assert.equal(dRes.json.data.status, 'delegated');
  assert.equal(await dPromise, 'rejected');

  // 5. 未注册桥接的 approval/asked 事件兜底解析
  sessions.store.get(dispatch.sessionId).events.push({
    event: { seq: 99, type: 'approval/asked', data: { id: 'appr-1', toolName: 'edit', reason: '编辑配置文件' } },
  });
  sessions.store.get(dispatch.sessionId).running = true;
  sessions.store.get(dispatch.sessionId).pendingInput = ['approval'];
  const fallbackInbox = await callRoute('GET', 'inbox');
  const fbItem = fallbackInbox.json.data.inbox.find((i) => i.taskId === dispatch.taskId);
  assert.match(fbItem.text, /【权限审批】工具 edit：编辑配置文件/);
});

test('P0.2：index.js 在宿主 ctx.on 可用时注册 prepend 瀑布流监听且保持 inject 契约不变', async (t) => {
  const { controlRoot, wsA } = await setup(t);
  const eventsRegistered = [];
  const promptHooks = [];
  const fakeCtx = {
    commands: { register: () => () => {} },
    connection: { fetch: { register: () => () => {} } },
    tools: { register: () => () => {} },
    sessionController: {
      list: async () => [],
      state: async () => ({ running: false, active: false, pendingInput: [] }),
    },
    workspaceRegistry: makeRegistry([{ id: 'proj-a', path: wsA, title: 'proj-a', sessionIds: [] }]),
    systemPrompt: {
      section: (s) => { promptHooks.push({ kind: 'section', ...s }); return () => {}; },
      context: (s) => { promptHooks.push({ kind: 'context', ...s }); return () => {}; },
    },
    reflect: { get: () => undefined },
    effect: (fn) => fn(),
    on: (name, fn, opts) => { eventsRegistered.push({ name, fn, opts }); return () => {}; },
  };
  applyHostPlugin(fakeCtx, { controlRoot });
  assert.ok(eventsRegistered.some((e) => e.name === 'approval/request' && e.opts?.prepend === true));
  assert.ok(eventsRegistered.some((e) => e.name === 'user-questions/request' && e.opts?.prepend === true));
  assert.ok(promptHooks.some((h) => h.name === 'fleet-router-directory' && h.kind === 'context'));
});

test('P1：建 Bot 去重、记忆提案去重与直写自动核销、结单归档不双连提醒、瞬时 idle 防误报、轻量 steer 护栏', async (t) => {
  let clockMs = FIXED.getTime();
  const { service, sessions, router, byName } = await setup(t, { now: () => new Date(clockMs) });
  const routerExec = { agent: { id: router.sessionId } };

  // 1. 建 Bot 去重与撤回工具
  const p1 = await byName.fleet_bot_create.execute({ name: '网络专家', description: '管网络' }, routerExec);
  const p2 = await byName.fleet_bot_create.execute({ name: '网络专家', description: '管网络' }, routerExec);
  assert.equal(p2.deduplicated, true);
  assert.equal(p2.proposalId, p1.proposalId);

  const confirmed = await byName.fleet_bot_confirm.execute({ proposal_id: p1.proposalId }, routerExec);
  assert.equal(confirmed.ok, true);
  await assert.rejects(
    () => byName.fleet_bot_create.execute({ name: '网络专家', description: '重复' }, routerExec),
    (e) => e.code === 'BOT_EXISTS',
  );

  // fleet_bot_reject 撤回重复提案
  const p3 = await byName.fleet_bot_create.execute({ name: '临时专家', description: 'd' }, routerExec);
  const rej = await byName.fleet_bot_reject.execute({ proposal_id: p3.proposalId }, routerExec);
  assert.equal(rej.rejected, true);
  assert.equal((await service.listBotCreationProposals()).proposals.length, 0);

  // 2. 记忆提案去重 + user_confirmed 直写自动核销同内容 pending 提案 + patch 工具
  const botId = confirmed.bot.id;
  const mp1 = await byName.fleet_memory_teach.execute(
    { botId, kind: 'rule', content: '路由器 NAT 加速必须永久关闭' },
    routerExec,
  );
  assert.equal(mp1.needsConfirmation, true);
  const mpDup = await byName.fleet_memory_teach.execute(
    { botId, kind: 'rule', content: '路由器 NAT 加速必须永久关闭' },
    routerExec,
  );
  assert.equal(mpDup.deduplicated, true);
  assert.equal(mpDup.patchId, mp1.patchId);

  // 主对话按 user_confirmed: true 直写后，旧 pending 提案必须自动核销关闭
  await byName.fleet_memory_teach.execute(
    { botId, kind: 'rule', content: '路由器 NAT 加速必须永久关闭', user_confirmed: true },
    routerExec,
  );
  assert.equal((await service.listFleetMemoryPatches({ botId, status: 'pending' })).patches.length, 0);

  // fleet_memory_patch_confirm & fleet_memory_patch_reject
  const mp2 = await byName.fleet_memory_teach.execute({ botId, kind: 'belief', content: '2.5G 直连最稳' }, routerExec);
  await byName.fleet_memory_patch_confirm.execute({ botId, patch_id: mp2.patchId }, routerExec);
  assert.equal((await service.listFleetMemoryPatches({ botId, status: 'pending' })).patches.length, 0);
  const mp3 = await byName.fleet_memory_teach.execute({ botId, kind: 'belief', content: '废弃测试想法' }, routerExec);
  await byName.fleet_memory_patch_reject.execute({ botId, patch_id: mp3.patchId }, routerExec);
  assert.equal((await service.listFleetMemoryPatches({ botId, status: 'pending' })).patches.length, 0);

  // 3. 轻量任务派发后瞬时 idle（无输出且 <12s）不误报 + steer 不拼重型护栏 + finish(archive:true) 不发验收提醒
  await service.updateSettings({ notifyOnDone: true });
  const light = await byName.fleet_dispatch.execute(
    { text: '改一个标点符号', workspaceId: 'proj-a', lightweight: true },
    routerExec,
  );
  // fakeSessions.prompt 会把 running 设为 true；模拟刚派发 3s 时宿主尚未进入 running 的瞬态 idle（且无 assistant 输出）
  sessions.store.get(light.sessionId).running = false;
  clockMs += 3_000;
  const promptsBeforeSweep = sessions.calls.prompts.length;
  await service.sweepWorkerReports();
  assert.equal(sessions.calls.prompts.length, promptsBeforeSweep, '派发 3s 内无输出瞬态 idle 不应误报');

  // steer 轻量任务：不得注入重型 plan.md 护栏
  await byName.fleet_steer.execute({ task_id: light.taskId, text: '顺便把空格去掉' }, routerExec);
  const steerPrompt = sessions.calls.prompts.at(-1);
  assert.equal(steerPrompt.sessionId, light.sessionId);
  assert.ok(steerPrompt.text.startsWith('【Fleet 追加指令】'));
  assert.doesNotMatch(steerPrompt.text, /控制目录/);

  // renderDispatchGuardrails 对 lightweight 返回轻量护栏而非 plan.md（plan.md（控制目录））
  const lightGuard = renderDispatchGuardrails({ kind: 'execute', lightweight: true, planPath: null });
  assert.match(lightGuard, /轻量任务/);
  assert.doesNotMatch(lightGuard, /plan\.md/);

  // finish + 自动归档不发「【Fleet 验收提醒】」双连刷屏
  sessions.store.get(light.sessionId).running = false;
  const promptsBeforeFinish = sessions.calls.prompts.length;
  const finished = await byName.fleet_finish.execute(
    { task_id: light.taskId, conclusion: '标点已修正' },
    routerExec,
  );
  assert.equal(finished.state, 'archived');
  const finishPrompts = sessions.calls.prompts.slice(promptsBeforeFinish);
  assert.ok(!finishPrompts.some((p) => p.text.includes('【Fleet 验收提醒】')), '立即归档时不应发请去面板验收提醒');
});

test('P2：统一目录型 Bot（knowledge 模板自由文档 + archive/ + 收编与分级密钥放行 + Dreamer 归档）', async (t) => {
  const { tmp, controlRoot, service, byName, router, sessions } = await setup(t);
  const routerExec = { agent: { id: router.sessionId } };
  const customGlobal = path.join(controlRoot, 'global-memory');
  await service.confirmBootstrap({ globalMemoryRoot: customGlobal, userConfirmed: true });

  const longArchitecture = '这是一段超过两百字的详细领域架构说明：' + 'NAS-DX4600Pro(192.168.110.100)->2.5G->BE7000;'.repeat(12);
  const created = await service.createFleetBot({
    name: '架构专家',
    kind: 'expert',
    description: '负责家庭网络与服务架构',
    instructions: longArchitecture,
  });
  const botId = created.bot.id;
  const expDir = path.join(customGlobal, 'experts', botId);
  assert.equal(created.bot.template, 'knowledge');
  assert.equal(created.bot.workspacePath, expDir);
  assert.equal(existsSync(path.join(expDir, 'AGENTS.md')), true);
  assert.equal(existsSync(path.join(expDir, 'archive')), true);
  // knowledge 模板不再强塞工程五件套（NOW.md / architecture.md）
  assert.equal(existsSync(path.join(expDir, '.memory')), false);

  // 1. 专家 Bot 会话登记至 workspaceRegistry 且 cwd 指向知识目录，放行 Bot 自会话工具
  const chat = await service.ensureBotChatSession({ botId });
  assert.ok(chat.workspaceId);
  assert.equal((await service.workspaceRegistry.resolveByPath(expDir))?.id, chat.workspaceId);
  assert.equal(sessions.store.get(chat.sessionId)?.cwd, expDir);
  assert.equal((await service.isBotSelfSession(chat.sessionId, botId)).ok, true);

  // 2. fleet_bot_ingest_doc：收编外部零散文档 + 密钥分级提醒（SECRET_WARNING）与知情放行 + 删源二次确认
  const secretDocPath = path.join(tmp, 'strata-raw.md');
  await writeFile(secretDocPath, '# Strata 内网文档\n- Key: sk-1234567890abcdef1234567890\n', 'utf8');
  const warnRes = await byName.fleet_bot_ingest_doc.execute({
    botId,
    source_path: secretDocPath,
    target_name: 'Strata部署与优化文档.md',
  }, routerExec);
  assert.equal(warnRes.ok, false);
  assert.equal(warnRes.code, 'SECRET_WARNING');
  assert.equal(existsSync(path.join(expDir, 'Strata部署与优化文档.md')), false);

  // 经用户知情放行 allow_secrets: true 后正常写入并保留原文件
  const okIngest = await byName.fleet_bot_ingest_doc.execute({
    botId,
    source_path: secretDocPath,
    target_name: 'Strata部署与优化文档.md',
    allow_secrets: true,
    source_action: 'keep',
  }, routerExec);
  assert.equal(okIngest.ok, true);
  assert.equal(okIngest.secretWarningCleared, true);
  assert.equal(okIngest.sourceDeleted, false);
  assert.equal(existsSync(secretDocPath), true);
  assert.equal(existsSync(path.join(expDir, 'Strata部署与优化文档.md')), true);

  // 删除原文件若无 user_confirmed: true，只复制不删源；确认后再删除
  const disposableDoc = path.join(tmp, 'draft-note.md');
  await writeFile(disposableDoc, '# 临时草稿\n待清理。\n', 'utf8');
  const needConfirmDel = await byName.fleet_bot_ingest_doc.execute({
    botId,
    source_path: disposableDoc,
    target_name: '旧草稿.md',
    source_action: 'delete',
  }, routerExec);
  assert.equal(needConfirmDel.needsSourceConfirm, true);
  assert.equal(existsSync(disposableDoc), true);

  const confirmedDel = await byName.fleet_bot_ingest_doc.execute({
    botId,
    source_path: disposableDoc,
    target_name: '旧草稿.md',
    source_action: 'delete',
    user_confirmed: true,
  }, routerExec);
  assert.equal(confirmedDel.sourceDeleted, true);
  assert.equal(existsSync(disposableDoc), false);

  // 3. AGENTS.md L1 索引依然硬禁止明文密钥
  await assert.rejects(
    () => byName.fleet_memory_dream.execute({
      botId,
      upserts: { 'AGENTS.md': '# Index\nsk-1234567890abcdef1234567890\n' },
      allow_secrets: true,
    }, routerExec),
    (err) => err.code === 'SECRET_DETECTED',
  );

  // 4. 通过 fleet_memory_dream 写入自由文档 + 移入 archive/ + 归档讨论原片
  const dreamRes = await byName.fleet_memory_dream.execute({
    botId,
    summary: 'enrich knowledge docs and archive stale draft',
    upserts: {
      '家庭网络拓扑.md': `# 家庭网络\n\n${longArchitecture}\n`,
    },
    archive_docs: ['旧草稿.md'],
    timelineNote: '沉淀方案 B 完整拓扑',
    episode: {
      slug: 'network-plan-b',
      title: '家庭网络方案 B 讨论',
      content: '## 结论\n采用 BE7000 + SKS1200\n\n## 原话\n用户：我希望 NAS 访问速度更快。',
    },
  }, routerExec);
  assert.equal(dreamRes.ok, true);
  assert.equal(existsSync(path.join(expDir, '旧草稿.md')), false);
  assert.equal(existsSync(path.join(expDir, 'archive', '旧草稿.md')), true);
  assert.equal(existsSync(path.join(expDir, 'archive', '2026-11-25-network-plan-b.md')), true);

  // getFleetBotMemory 返回统一的 directory-memory 与文档/归档清单
  const mem = await service.getFleetBotMemory({ botId });
  assert.equal(mem.source, 'directory-memory');
  assert.equal(mem.template, 'knowledge');
  assert.equal(mem.workspacePath, expDir);
  assert.equal(mem.episodesCount, 2); // 旧草稿.md + 2026-11-25-network-plan-b.md
  assert.ok(mem.docs.some((d) => d.name === '家庭网络拓扑.md' && d.content.includes(longArchitecture)));
  assert.ok(mem.docs.some((d) => d.name === 'Strata部署与优化文档.md'));

  // getFleetBotContext 保留完整画像（不被 200 字单条截断）且不自动塞入 archive 正文
  const ctx = await service.getFleetBotContext({ botId, maxChars: 8192 });
  assert.ok(ctx.context.includes(longArchitecture), '专家上下文不应再被 200 字截断');
  assert.ok(ctx.context.includes('AGENTS.md'));
  assert.ok(!ctx.context.includes('用户：我希望 NAS 访问速度更快'), 'archive 原片不应默认注入上下文');
});
