// 第三阶段 M3 集成测试：一句话建 Bot、Bot 直接对话、多 Bot 负责人、记忆边界。
// 契约来源：docs/archive/phase3/第三阶段技术方案.md 第 7-11 节。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { buildToolDefinitions } from '../../host/tools.js';
import { buildRouteTable } from '../../host/routes.js';
import { detectSecret } from '../../host/home.js';

const FIXED = new Date('2026-11-19T10:00:00Z');

async function expectCode(fn, code) {
  await assert.rejects(fn, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    return true;
  });
}

function fakeRegistry(entries) {
  let seq = 0;
  return {
    async create(p, title) {
      const found = entries.find((e) => e.path === p);
      if (found) return found;
      const ws = { id: `ws-generated-${++seq}`, path: p, title: title ?? '', sessionIds: [] };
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
  const calls = { created: [], renamed: [], prompts: [] };
  return {
    calls, store,
    async list() { return [...store.values()].map((s) => ({ sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true })); },
    async get(sessionId) { const s = store.get(sessionId); return s ? { sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true } : null; },
    async runtimeOf(sessionId) {
      const s = store.get(sessionId);
      if (!s) return { sessionId, exists: false, running: false, active: false, pendingInput: [], runtime: 'stale' };
      return { sessionId, exists: true, running: s.running, active: true, pendingInput: [], runtime: s.running ? 'running' : 'idle' };
    },
    async create(request) {
      const sessionId = request.sessionId ?? `session-${String(++seq).padStart(3, '0')}`;
      store.set(sessionId, { sessionId, cwd: request.cwd ?? pathFor(String(request.workspaceId ?? '')), running: false, events: [], title: null });
      calls.created.push(request);
      return { sessionId, agentPreset: request.agentPreset ?? null };
    },
    async rename({ sessionId, title }) { store.get(sessionId).title = title; calls.renamed.push({ sessionId, title }); return { title, seq: 1 }; },
    async prompt({ sessionId, requestId, mode, text }) {
      const s = store.get(sessionId);
      s.events.push({ event: { seq: s.events.length + 1, type: 'user/message', data: { source: { rpcId: requestId }, content: [{ type: 'text', text }] } } });
      s.running = true;
      calls.prompts.push({ sessionId, requestId, mode, text });
      return { accepted: true };
    },
    async events({ sessionId }) { return { records: store.get(sessionId)?.events ?? [], hasMore: false }; },
    async isIdle(sessionId) { return !store.get(sessionId)?.running; },
    async isBlankSession(sessionId) {
      const records = store.get(sessionId)?.events ?? [];
      return !records.some((r) => r.event?.type === 'turn/start');
    },
  };
}

async function setup(t) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-m3-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wsA = path.join(scratch, 'proj-a');
  await mkdir(wsA, { recursive: true });
  const registry = fakeRegistry([{ id: 'proj-a', path: wsA, title: 'proj-a', sessionIds: [] }]);
  const sessions = fakeSessions({ pathFor: (id) => registry.get(id)?.path ?? wsA });
  const service = new SuperagentFleetService({
    controlRoot: path.join(scratch, 'fleet-home'),
    workspaceRegistry: registry,
    sessions,
    now: () => FIXED,
  });
  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'proj-a' });
  return { service, sessions, wsA, scratch };
}

// ---------- P3-6：一句话建 Bot ----------

test('一句话建 Bot：任意会话可提案 → 用户确认后落盘 + 初始规则入库；拒绝不入库', async (t) => {
  const { service, sessions, wsA } = await setup(t);
  const otherSession = await sessions.create({ cwd: wsA });
  const tools = buildToolDefinitions(service);
  const byName = Object.fromEntries(tools.map((d) => [d.name, d]));

  // 非主对话（如项目工作区或沙箱会话）也可发起建 Bot 提案，仍须经确认才生效
  const proposed = await byName.fleet_bot_create.execute(
    {
      name: '部署助手',
      description: '负责 NAS 部署与回滚',
      instructions: '# 部署助手\n先看发布清单，再动 NAS。',
      initialRules: ['发布前必须二次比对版本号', '回滚前先备份'],
      capabilities: ['部署', '回滚'],
    },
    { agent: { id: otherSession.sessionId } },
  );
  assert.equal(proposed.needsConfirmation, true);
  assert.ok(proposed.proposalId);

  // 未确认前 Bot 不存在
  const botsBefore = await service.listFleetBots();
  assert.ok(!botsBefore.bots.some((b) => b.name === '部署助手'));

  // 非主对话在用户确认后调用 fleet_bot_confirm → 落盘 + 规则入库（来源 user，ref=提案 id）
  const confirmed = await byName.fleet_bot_confirm.execute(
    { proposal_id: proposed.proposalId },
    { agent: { id: otherSession.sessionId } },
  );
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.bot.name, '部署助手');
  assert.deepEqual(confirmed.bot.capabilities, ['部署', '回滚']);
  const memory = await service.getFleetBotMemory({ botId: confirmed.bot.id });
  const rules = memory.memory.entries.filter((e) => e.kind === 'rule');
  assert.equal(rules.length, 2);
  assert.equal(rules[0].source.type, 'user');
  assert.equal(rules[0].source.ref, proposed.proposalId);
  // AGENTS.md 投影存在（Bot 会话上下文注入用，D-037）
  assert.ok(existsSync(path.join(service.home.botDir(confirmed.bot.id), 'AGENTS.md')));

  // 拒绝路径（同样允许在非主对话调用 fleet_bot_reject）
  const proposed2 = await byName.fleet_bot_create.execute(
    { name: '访客 Bot' },
    { agent: { id: otherSession.sessionId } },
  );
  const rejected = await byName.fleet_bot_reject.execute(
    { proposal_id: proposed2.proposalId },
    { agent: { id: otherSession.sessionId } },
  );
  assert.equal(rejected.ok, true);
  assert.equal(rejected.rejected, true);
  await expectCode(
    () => service.confirmBotCreation({ proposalId: proposed2.proposalId, userConfirmed: true }),
    'PROPOSAL_NOT_PENDING',
  );
  // 重复确认同一提案 → NOT_PENDING
  await expectCode(
    () => service.confirmBotCreation({ proposalId: proposed.proposalId, userConfirmed: true }),
    'PROPOSAL_NOT_PENDING',
  );
  // 提案列表只剩 pending
  const proposals = await service.listBotCreationProposals();
  assert.equal(proposals.proposals.length, 0);
});

test('一句话建 Bot：密钥进 initialRules 被拒（P3-10）', async (t) => {
  const { service } = await setup(t);
  await expectCode(
    () => service.proposeBotCreation({ name: '坏 Bot', initialRules: ['API key is sk-abcdefghij1234567890'] }),
    'SECRET_DETECTED',
  );
});

// ---------- P3-7：Bot 直接对话 ----------

test('Bot 直接对话：cwd=bot 目录创建固定会话并改名；重复 ensure 复用；项目 Bot 走工作区会话（2026-11-22 UX 模块二）', async (t) => {
  const { service, sessions } = await setup(t);
  const bot = (await service.createFleetBot({
    name: '部署助手', kind: 'expert', description: '负责 NAS 部署', instructions: '# 部署助手\n守护 DSM。',
  })).bot;

  const unsupported = await service.getBotChatStatus({ botId: 'temp' })
    .catch(() => null);
  // proj-a 的项目 Bot：不再拒绝——定位/创建所属工作区的普通会话（2026-11-22 UX 模块二）。
  const projBot = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'proj-a').projectBotId;
  const projChat = await service.ensureBotChatSession({ botId: projBot });
  assert.equal(projChat.ok, true);
  assert.equal(projChat.created, true);
  const projRequest = sessions.calls.created.at(-1);
  assert.equal(projRequest.workspaceId, 'proj-a', '项目 Bot 会话建在所属工作区');
  assert.equal(projRequest.cwd, undefined, 'workspaceId 与 cwd 互斥');

  const first = await service.ensureBotChatSession({ botId: bot.id });
  assert.equal(first.created, true);
  assert.equal(first.chatSessionId, first.sessionId, '返回同时携带 chatSessionId 与 sessionId 供前端首次点击即打开');
  assert.equal(first.title, 'Bot · 部署助手');
  const createdRequest = sessions.calls.created.at(-1);
  const expectedDir = await service.resolveBotWorkspacePath(bot);
  assert.ok(first.workspaceId, '专家 Bot 会话应登记 workspaceId 以便 DSH 打开交互输入框');
  assert.equal(createdRequest.workspaceId, first.workspaceId);
  assert.equal(createdRequest.cwd, undefined, 'workspaceId 与 cwd 互斥');
  const registeredWs = await service.workspaceRegistry.resolveByPath(expectedDir);
  assert.equal(registeredWs?.id, first.workspaceId);
  // AGENTS.md 索引在知识目录（dsh-agent-instructions 会读入，且打开原生右侧边栏直接看专题文档）
  const agentsDoc = await readFile(path.join(expectedDir, 'AGENTS.md'), 'utf8');
  assert.match(agentsDoc, /# 部署助手/);
  assert.match(agentsDoc, /守护 DSM/);

  const second = await service.ensureBotChatSession({ botId: bot.id });
  assert.equal(second.created, false);
  assert.equal(second.sessionId, first.sessionId);

  // 会话被删 → 重建
  sessions.store.delete(first.sessionId);
  const third = await service.ensureBotChatSession({ botId: bot.id });
  assert.equal(third.created, true);
  assert.notEqual(third.sessionId, first.sessionId);
  assert.ok(unsupported === null || unsupported !== undefined);
});

// ---------- P3-9：统一 @Bot 召唤与按需授权 ----------

test('跳转挂载 Bot 边界：支持多个专家/项目 Bot 显式召唤（仅发规范标记不倾倒明文），未知 Bot 报 BOT_NOT_FOUND', async (t) => {
  const { service, sessions } = await setup(t);
  const projBot = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'proj-a').projectBotId;
  const expertA = (await service.createFleetBot({ name: '专家甲', kind: 'expert' })).bot;
  const expertB = (await service.createFleetBot({ name: '专家乙', kind: 'expert' })).bot;

  // 允许多个 expert Bot 同时挂载（发规范标记，不灌 4KB 明文墙）
  const r1 = await service.launchSession({
    workspaceId: 'proj-a',
    text: '协作任务',
    expertBotIds: [expertA.id, expertB.id],
  });
  assert.equal(r1.mode, 'session');
  assert.match(sessions.calls.prompts[0].text, /@\[专家甲\]\(fleet-bot:/);
  assert.match(sessions.calls.prompts[0].text, /@\[专家乙\]\(fleet-bot:/);
  assert.ok(!sessions.calls.prompts[0].text.includes('<bot '));
  assert.equal(await service.isBotSummonedInSession(r1.sessionId, expertA.id), true);
  assert.equal(await service.isBotSummonedInSession(r1.sessionId, expertB.id), true);

  // 显式主动召唤项目 Bot 时允许跨区借脑（自动路由绝不主动带入，主动传入才授权）
  const r2 = await service.launchSession({ workspaceId: 'proj-a', text: '协作', botIds: [projBot] });
  assert.equal(r2.mode, 'session');
  assert.match(sessions.calls.prompts[1].text, new RegExp(`fleet-bot:${projBot}`));
  assert.equal(await service.isBotSummonedInSession(r2.sessionId, projBot), true);

  // 不存在的 Bot id → BOT_NOT_FOUND
  await expectCode(
    () => service.launchSession({ workspaceId: 'proj-a', text: 'x', botIds: ['ghost'] }),
    'BOT_NOT_FOUND',
  );
});

// ---------- P3-10：记忆边界 ----------

test('记忆边界：密钥写入拒绝（多模式）', () => {
  assert.equal(detectSecret('正常的部署记录'), null);
  assert.ok(detectSecret('key 是 sk-abcdefghij1234567890abc'));
  assert.ok(detectSecret('-----BEGIN RSA PRIVATE KEY-----'));
  assert.ok(detectSecret('访问 https://user:pass@example.com/api'));
  assert.ok(detectSecret('Authorization: Bearer abc.def'));
  assert.ok(detectSecret('AKIAIOSFODNN7EXAMPLE'));
});

test('记忆边界：容量上限（条目数 / 字节）', async (t) => {
  const { service } = await setup(t);
  const bot = (await service.createFleetBot({ name: '容量 Bot', kind: 'expert' })).bot;
  // 造一个大文件顶到字节上限（直接写 memory.json 模拟已有内容）
  const { writeFile } = await import('node:fs/promises');
  const big = {
    version: 2, entries: Array.from({ length: 499 }, (_, i) => ({
      id: `m-bulk-${i}`, kind: 'experience', mode: 'evidence',
      content: 'x'.repeat(1000), source: { type: 'legacy', ref: null },
      importance: 0.4, lastUsedAt: '2026-11-19T00:00:00.000Z', useCount: 0,
      createdAt: '2026-11-19T00:00:00.000Z', revokedAt: null, dormantAt: null,
      supersededBy: null, conflictsWith: [],
    }))
  };
  await writeFile(path.join(service.home.botDir(bot.id), 'memory.json'), JSON.stringify(big), 'utf8');
  await expectCode(
    () => service.addFleetMemory({ botId: bot.id, kind: 'experience', content: 'y'.repeat(2000) }),
    'MEMORY_FULL',
  );
});

// ---------- 路由 ----------

test('新路由：create-proposals / create confirm-reject / chat ensure', async (t) => {
  const { service } = await setup(t);
  const bot = (await service.createFleetBot({ name: '路由 Bot', kind: 'expert' })).bot;
  const table = buildRouteTable(service);
  const call = async (method, p, body) => {
    const pathname = p.split('?')[0];
    const route = table.find((r) => r.method === method && r.path === `/api/superagent-fleet/${pathname}`);
    assert.ok(route, `route ${method} ${p} must exist`);
    const response = await route.run(body ?? {}, {}, { url: `http://localhost/api/superagent-fleet/${p}` });
    return { status: response.status, json: await response.json() };
  };
  await service.proposeBotCreation({ name: '提案 Bot', description: 'd' });
  const list = await call('GET', 'fleet-bot/create-proposals');
  assert.equal(list.json.data.proposals.length, 1);
  const noConfirm = await call('POST', 'fleet-bot/create/confirm', { proposalId: list.json.data.proposals[0].proposalId });
  assert.equal(noConfirm.status, 400, '缺 userConfirmed 必须拒绝');
  const confirmed = await call('POST', 'fleet-bot/create/confirm', { proposalId: list.json.data.proposals[0].proposalId, userConfirmed: true });
  assert.equal(confirmed.json.ok, true);
  assert.ok(confirmed.json.data.bot.id);
  const chat = await call('GET', `fleet-bot/chat?botId=${bot.id}`);
  assert.equal(chat.json.data.supported, true);
  assert.equal(chat.json.data.exists, false);
  const ensured = await call('POST', 'fleet-bot/chat/ensure', { botId: bot.id });
  assert.equal(ensured.json.data.created, true);
  assert.match(ensured.json.data.title, /Bot · 路由 Bot/);
});

test('跨会话全链路放开：沙箱/项目会话可建 Bot + 收编文档（含删原文件门禁）+ 接管/初始化/刷新名片/整理工作区记忆', async (t) => {
  const { service, sessions, wsA, scratch } = await setup(t);
  const sandboxPath = service.home.effectiveSandboxPath();
  const sandboxSession = await sessions.create({ cwd: sandboxPath });
  const projSession = await sessions.create({ cwd: wsA });
  const tools = buildToolDefinitions(service);
  const byName = Object.fromEntries(tools.map((d) => [d.name, d]));

  // 1. 沙箱会话建专家 Bot 后立即收编文档（默认保留原文件；删原文件未传 user_confirmed 必须拦截）
  const proposed = await byName.fleet_bot_create.execute(
    { name: '归档顾问', description: '收编专题文档' },
    { agent: { id: sandboxSession.sessionId } },
  );
  const confirmed = await byName.fleet_bot_confirm.execute(
    { proposal_id: proposed.proposalId },
    { agent: { id: sandboxSession.sessionId } },
  );
  assert.equal(confirmed.ok, true);

  const srcDoc = path.join(scratch, 'deploy-guide.md');
  await writeFile(srcDoc, '# Deploy Guide\nstep 1\n', 'utf8');

  const ingested = await byName.fleet_bot_ingest_doc.execute(
    { botId: confirmed.bot.id, source_path: srcDoc },
    { agent: { id: sandboxSession.sessionId } },
  );
  assert.equal(ingested.ok, true);
  assert.equal(ingested.ingested, true);
  assert.equal(ingested.sourceDeleted, false);
  assert.equal(existsSync(srcDoc), true, '默认 source_action=keep 保留原文件');
  assert.equal(existsSync(ingested.targetPath), true);

  const deleteNeedConfirm = await byName.fleet_bot_ingest_doc.execute(
    { botId: confirmed.bot.id, source_path: srcDoc, target_name: 'deploy-guide-2.md', source_action: 'delete' },
    { agent: { id: projSession.sessionId } },
  );
  assert.equal(deleteNeedConfirm.ok, true);
  assert.equal(deleteNeedConfirm.needsSourceConfirm, true);
  assert.equal(deleteNeedConfirm.sourceDeleted, false);
  assert.equal(existsSync(srcDoc), true, '缺少 user_confirmed:true 时绝不删除原文件');

  // 2. 项目工作区会话自身可调用 adopt / memory_init / profile_refresh / dream(workspaceId)
  const unadopted = await byName.fleet_workspace_adopt.execute(
    { workspaceId: 'proj-a', adopt: false },
    { agent: { id: projSession.sessionId } },
  );
  assert.equal(unadopted.ok, true);
  const readopted = await byName.fleet_workspace_adopt.execute(
    { workspaceId: 'proj-a', adopt: true },
    { agent: { id: projSession.sessionId } },
  );
  assert.equal(readopted.ok, true);

  const memPreview = await byName.fleet_workspace_memory_init.execute(
    { workspaceId: 'proj-a', preview: true },
    { agent: { id: projSession.sessionId } },
  );
  assert.equal(memPreview.ok, true);
  const memInit = await byName.fleet_workspace_memory_init.execute(
    { workspaceId: 'proj-a', agents_mode: 'none' },
    { agent: { id: projSession.sessionId } },
  );
  assert.equal(memInit.ok, true);

  await writeFile(path.join(wsA, 'README.md'), '# proj-a\n用于项目会话直接测试工作区工具。\n', 'utf8');
  const refreshed = await byName.fleet_workspace_profile_refresh.execute(
    { workspaceId: 'proj-a' },
    { agent: { id: projSession.sessionId } },
  );
  assert.equal(refreshed.ok, true);
  assert.match(refreshed.description, /项目会话直接测试/);

  const dreamed = await byName.fleet_memory_dream.execute(
    { workspaceId: 'proj-a', timelineNote: '- **2026-12-02**：项目会话内自发整理 .memory/' },
    { agent: { id: projSession.sessionId } },
  );
  assert.equal(dreamed.ok, true);
  const timelineText = await readFile(path.join(wsA, '.memory', 'timeline.md'), 'utf8');
  assert.match(timelineText, /项目会话内自发整理/);
});
