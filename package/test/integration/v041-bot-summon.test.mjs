// v0.4.1 Bot 统一抽象、agent/pre-step 按需召唤与跨会话保守多 Bot 写回集成测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { createBotPreStepHandler } from '../../host/bot-mentions.js';
import { buildToolDefinitions } from '../../host/tools.js';
import { buildRouteTable } from '../../host/routes.js';

function fakeRegistry(entries) {
  let seq = 0;
  return {
    async create(p, title) {
      const found = entries.find((e) => path.resolve(e.path) === path.resolve(p));
      if (found) return found;
      const ws = { id: `ws-gen-${++seq}`, path: p, title: title ?? path.basename(p), sessionIds: [] };
      entries.push(ws);
      return ws;
    },
    get(id) { return entries.find((e) => e.id === id); },
    list() { return entries.slice(); },
    async resolveByPath(p) { return entries.find((e) => path.resolve(e.path) === path.resolve(p)) ?? undefined; },
  };
}

function fakeSessions(registry) {
  const store = new Map();
  let seq = 0;
  const calls = { created: [], prompts: [] };
  return {
    calls,
    store,
    async list() { return [...store.values()]; },
    async get(id) { return store.get(id) ?? null; },
    async runtimeOf(id) {
      const s = store.get(id);
      return s ? { sessionId: id, exists: true, running: false, active: true, pendingInput: [], runtime: 'idle' } : { sessionId: id, exists: false };
    },
    async create(req) {
      const ws = registry.get(req.workspaceId);
      const sessionId = `sess-${++seq}`;
      const cwd = req.cwd ?? ws?.path ?? '/tmp';
      store.set(sessionId, { sessionId, cwd, running: false, updatedAt: Date.now() });
      calls.created.push(req);
      return { sessionId };
    },
    async rename() { return { ok: true }; },
    async prompt(req) { calls.prompts.push(req); return { ok: true }; },
    async events() { return { records: [] }; },
  };
}

async function setup(t) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-v041-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));

  const controlRoot = path.join(scratch, 'fleet-home');
  const globalMemoryRoot = path.join(scratch, 'global-memory');
  const sandboxWorkspacePath = path.join(scratch, 'sandbox');
  const researchDir = path.join(scratch, 'my-deep-research');
  const blogDir = path.join(scratch, 'my-blog');
  await mkdir(controlRoot, { recursive: true });
  await mkdir(researchDir, { recursive: true });
  await mkdir(blogDir, { recursive: true });
  await writeFile(path.join(blogDir, 'README.md'), '# 个人博客\n\n基于 Astro 的中文技术博客，文章放在 `src/content/posts/`。\n');
  await writeFile(path.join(blogDir, 'AGENTS.md'), '# 博客区\n\n所有文章必须带 title / date / tags frontmatter。\n');
  await writeFile(path.join(blogDir, 'posting-checklist.md'), '# 发博检查单\n\nSECRET_BLOG_CHECKLIST_BODY\n1. 图片放 public/images/\n');

  const registry = fakeRegistry([
    { id: 'ws-research', path: researchDir, title: 'my-deep-research', sessionIds: ['sess-research'] },
    { id: 'ws-blog', path: blogDir, title: '博客区', sessionIds: [] },
  ]);
  const sessions = fakeSessions(registry);
  sessions.store.set('sess-research', { sessionId: 'sess-research', cwd: researchDir, running: false, updatedAt: Date.now() });
  sessions.store.set('sess-main', { sessionId: 'sess-main', cwd: controlRoot, running: false, updatedAt: Date.now() });

  const service = new SuperagentFleetService({ controlRoot, workspaceRegistry: registry, sessions });
  await service.confirmBootstrap({ globalMemoryRoot, sandboxWorkspacePath, userConfirmed: true });
  await service.adoptWorkspace({ workspaceId: 'ws-research' });
  await service.adoptWorkspace({ workspaceId: 'ws-blog' });

  const tools = Object.fromEntries(buildToolDefinitions(service).map((d) => [d.name, d]));
  const routes = buildRouteTable(service);
  return { scratch, controlRoot, researchDir, blogDir, registry, sessions, service, tools, routes };
}

test('agent/pre-step：还原纯净 @名称 气泡、注入折叠 L0 轻指针并登记会话授权', async (t) => {
  const { researchDir, service, tools } = await setup(t);
  const wsBlog = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'ws-blog');
  const blogBotId = wsBlog.projectBotId;

  const handler = createBotPreStepHandler(service);
  const userMessage = {
    id: 'msg-1',
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text: `@[博客区](fleet-bot:${blogBotId}) 这篇调研要发到博客哪里？` }],
  };

  const out = await handler(
    {
      agent: { id: 'sess-research', session: { id: 'sess-research', header: { cwd: researchDir } } },
      signal: new AbortController().signal,
    },
    async () => ({ kind: 'continue', messages: [userMessage] }),
  );

  assert.equal(out.messages.length, 2);
  // 1. 用户消息还原为干净 @博客区，不含 XML 与专题正文
  assert.equal(out.messages[0].content[0].text, '@博客区 这篇调研要发到博客哪里？');
  assert.ok(!out.messages[0].content[0].text.includes('fleet-bot:'));
  // 2. 紧随其后的折叠 ContextMessageNode 仅含 L0 指针与文档清单，不含专题正文
  const recallMsg = out.messages[1];
  assert.equal(recallMsg.source.kind, 'fleet-bot-recall');
  assert.equal(recallMsg.source.form, 'recall');
  assert.match(recallMsg.content[0].text, /posting-checklist\.md/);
  assert.match(recallMsg.content[0].text, /fleet_bot_read/);
  assert.ok(!recallMsg.content[0].text.includes('SECRET_BLOG_CHECKLIST_BODY'));
  // 3. 自动登记本会话 Bot 授权
  assert.equal(await service.isBotSummonedInSession('sess-research', blogBotId), true);

  // 4. 模型通过 fleet_bot_read 按需读取具体文档
  const l0Res = await tools.fleet_bot_read.execute({ botId: blogBotId }, { agent: { id: 'sess-research' } });
  assert.equal(l0Res.ok, true);
  assert.ok(l0Res.docs.some((d) => d.name === 'posting-checklist.md'));

  const docRes = await tools.fleet_bot_read.execute({ botId: blogBotId, doc: 'posting-checklist.md' }, { agent: { id: 'sess-research' } });
  assert.equal(docRes.ok, true);
  assert.match(docRes.content, /SECRET_BLOG_CHECKLIST_BODY/);
});

test('多专家会诊保守写回（形态 1）：同会话 @专家甲 @专家乙 强制走提案确认各自落盘，未召唤会话拒绝', async (t) => {
  const { researchDir, service, tools, routes } = await setup(t);
  const expA = (await service.createFleetBot({ name: '架构顾问', kind: 'expert', description: '架构评审' })).bot;
  const expB = (await service.createFleetBot({ name: '安全顾问', kind: 'expert', description: '安全审校' })).bot;

  const handler = createBotPreStepHandler(service);
  await handler(
    {
      agent: { id: 'sess-research', session: { id: 'sess-research', header: { cwd: researchDir } } },
      signal: new AbortController().signal,
    },
    async () => ({
      kind: 'continue',
      messages: [{
        id: 'msg-2',
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: `@[架构顾问](fleet-bot:${expA.id}) @[安全顾问](fleet-bot:${expB.id}) 评审并分别记下结论` }],
      }],
    }),
  );

  // 1. 跨会话被 @ 召唤时，即便传 experience 或 user_confirmed: true 也强制生成待确认提案（保守写回）
  const teachA = await tools.fleet_memory_teach.execute(
    { botId: expA.id, kind: 'experience', content: '接口网关层统一做限流与幂等键校验', user_confirmed: true },
    { agent: { id: 'sess-research' } },
  );
  assert.equal(teachA.ok, true);
  assert.equal(teachA.needsConfirmation, true);
  assert.ok(teachA.patchId);

  const teachB = await tools.fleet_memory_teach.execute(
    { botId: expB.id, kind: 'rule', content: '所有跨目录读工具必须校验 realpath 防逃逸', user_confirmed: true },
    { agent: { id: 'sess-research' } },
  );
  assert.equal(teachB.ok, true);
  assert.equal(teachB.needsConfirmation, true);
  assert.ok(teachB.patchId);

  // 2. 跨会话 fleet_memory_dream 禁止直接 upserts 改盘，允许 proposals 提案
  const dreamBlocked = await tools.fleet_memory_dream.execute(
    { botId: expA.id, upserts: { 'notes.md': '# bypassed' } },
    { agent: { id: 'sess-research' } },
  );
  assert.equal(dreamBlocked.ok, false);
  assert.equal(dreamBlocked.code, 'CONSERVATIVE_WRITE_REQUIRED');

  const dreamProposal = await tools.fleet_memory_dream.execute(
    { botId: expA.id, proposals: [{ action: 'add', kind: 'belief', content: '优先保持单文件无构建前端' }] },
    { agent: { id: 'sess-research' } },
  );
  assert.equal(dreamProposal.ok, true);
  assert.equal(dreamProposal.stage, 'proposed');

  // 3. 在同一已召唤会话中经用户确认后可调用 fleet_memory_patch_confirm 分别生效
  const confirmA = await tools.fleet_memory_patch_confirm.execute(
    { botId: expA.id, patch_id: teachA.patchId },
    { agent: { id: 'sess-research' } },
  );
  assert.equal(confirmA.ok, true);
  const confirmB = await tools.fleet_memory_patch_confirm.execute(
    { botId: expB.id, patch_id: teachB.patchId },
    { agent: { id: 'sess-research' } },
  );
  assert.equal(confirmB.ok, true);

  const expADir = await service.resolveBotWorkspacePath(expA);
  const expBDir = await service.resolveBotWorkspacePath(expB);
  const expANotes = await readFile(path.join(expADir, 'notes.md'), 'utf8');
  const expBNotes = await readFile(path.join(expBDir, 'notes.md'), 'utf8');
  assert.match(expANotes, /接口网关层统一做限流与幂等键校验/);
  assert.match(expBNotes, /所有跨目录读工具必须校验 realpath 防逃逸/);

  // 4. 未召唤这两个 Bot 的其他工作区会话也不再报 ROUTER_ONLY，而是强制走保守提案（未确认不落盘）；直接 upserts 仍被拒
  const crossProposal = await tools.fleet_memory_teach.execute(
    { botId: expA.id, kind: 'experience', content: '未召唤会话也走保守提案不直接落盘', user_confirmed: true },
    { agent: { id: 'sess-ungranted' } },
  );
  assert.equal(crossProposal.ok, true);
  assert.equal(crossProposal.needsConfirmation, true);
  assert.ok(crossProposal.patchId);
  const expANotesStill = await readFile(path.join(expADir, 'notes.md'), 'utf8');
  assert.ok(!expANotesStill.includes('未召唤会话也走保守提案不直接落盘'));

  const crossDreamBlocked = await tools.fleet_memory_dream.execute(
    { botId: expA.id, upserts: { 'notes.md': '# bypassed from ungranted' } },
    { agent: { id: 'sess-ungranted' } },
  );
  assert.equal(crossDreamBlocked.ok, false);
  assert.equal(crossDreamBlocked.code, 'CONSERVATIVE_WRITE_REQUIRED');

  // 5. HTTP 路由 GET /api/superagent-fleet/fleet-bot/read 可用
  const readRoute = routes.find((r) => r.method === 'GET' && r.path === '/api/superagent-fleet/fleet-bot/read');
  assert.ok(readRoute);
  const httpRes = await readRoute.run({}, {}, { url: `http://localhost/api/superagent-fleet/fleet-bot/read?botId=${expB.id}` });
  const httpJson = await httpRes.json();
  assert.equal(httpJson.ok, true);
  assert.equal(httpJson.data.botId, expB.id);
});
