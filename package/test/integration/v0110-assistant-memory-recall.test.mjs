// v0.11.0 集成测试：个人助理记忆重塑、统一召回引擎（fleet_recall）、
// 放宽版 fleet_workspace_memory_read、4+1 防盲从人本位记忆与前端契约。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { FleetHome, ASSISTANT_AGENTS_DOC_VERSION } from '../../host/home.js';
import { ASSISTANT_SEED_MARKER, assistantAgentsDoc, assistantMemorySeedDocs } from '../../host/templates.js';
import { SuperagentFleetService } from '../../host/service.js';
import { SessionAdapter } from '../../host/sessions.js';
import { buildToolDefinitions } from '../../host/tools.js';
import { buildRouteTable } from '../../host/routes.js';
import { createFakeSessionSearch, createFakeWorkspaceRegistry } from '../helpers/dsh040-fakes.mjs';

function extractSurfaceText(events = []) {
  const parts = [];
  for (const ev of events) {
    if (ev?.type === 'user/message') {
      for (const blk of ev.data?.content ?? []) {
        if (blk?.type === 'text' && blk.text) parts.push(blk.text);
      }
    } else if (ev?.type === 'assistant/message') {
      for (const blk of ev.data?.message?.content ?? []) {
        if (blk?.type === 'text' && blk.text) parts.push(blk.text);
      }
    }
  }
  return parts.join('\n');
}

function createRecallTestRuntime({ workspaces = [], sessions = [], surfaceById = {}, eventsById = {}, disableNativeSearch = true } = {}) {
  const workspaceRegistry = createFakeWorkspaceRegistry(workspaces);
  const sessionSearch = createFakeSessionSearch({
    sessions: sessions.map((s) => ({
      sessionId: s.sessionId,
      cwd: s.cwd,
      title: s.title,
      origin: s.origin ?? null,
      createdAt: s.createdAtMs ?? s.updatedAtMs ?? 0,
      updatedAtMs: s.updatedAtMs ?? 0,
      text: extractSurfaceText(surfaceById[s.sessionId] ?? eventsById[s.sessionId] ?? []),
    })),
  });

  const sessionQueryService = disableNativeSearch === null ? null : {
    async listSessions() {
      return sessions.map((s) => ({
        header: { id: s.sessionId, cwd: s.cwd, title: s.title, createdAt: s.createdAtMs ?? s.updatedAtMs ?? 0, updatedAt: s.updatedAtMs ?? 0 },
        live: true,
        persisted: true,
      }));
    },
    async filterSessions(filters) {
      const cwdClause = (filters ?? []).find((f) => f.kind === 'cwd');
      const allowed = cwdClause ? new Set(cwdClause.values.map((v) => path.resolve(v))) : null;
      return sessions
        .filter((s) => !allowed || (s.cwd && allowed.has(path.resolve(s.cwd))))
        .map((s) => ({
          header: { id: s.sessionId, cwd: s.cwd, title: s.title, createdAt: s.createdAtMs ?? s.updatedAtMs ?? 0, updatedAt: s.updatedAtMs ?? 0 },
          live: true,
          persisted: true,
        }));
    },
    async readTitleSnapshots(ids) {
      return ids.map((id) => {
        const hit = sessions.find((s) => s.sessionId === id);
        return { status: 'fulfilled', sessionId: id, value: { session: { id }, title: hit?.title ? { text: hit.title } : undefined } };
      });
    },
    async readSurface(sessionId) {
      const hit = sessions.find((s) => s.sessionId === sessionId);
      const events = surfaceById[sessionId] ?? [];
      return { session: { id: sessionId, cwd: hit?.cwd ?? null, title: hit?.title ?? null }, events };
    },
    async searchSessions() {
      if (disableNativeSearch) {
        const err = new Error('session search disabled (openAt: never)');
        err.code = 'SESSION_QUERY_SEARCH_DISABLED';
        throw err;
      }
      return { items: [] };
    },
  };

  const ctx = {
    reflect: {
      get(name) {
        if (name === 'sessionQuery') return sessionQueryService;
        if (name === 'sessionSearch') return sessionSearch;
        if (name === 'modelController') return { async catalog() { return { groups: [], default: null }; } };
        return null;
      },
    },
    sessionController: {
      async list() {
        return sessions.map((s) => ({
          sessionId: s.sessionId,
          cwd: s.cwd,
          title: s.title,
          blank: Boolean(s.blank),
          running: false,
          updatedAt: s.updatedAtMs ?? 0,
        }));
      },
      async runtimeOf() { return { runtime: 'idle' }; },
      async events({ address }) {
        const sid = address?.sessionId;
        const evs = eventsById[sid] ?? surfaceById[sid] ?? [];
        return { records: evs.map((e) => ({ event: e })), hasMore: false };
      },
      async modelCatalog() { return { groups: [], default: null }; },
    },
    workspaceRegistry,
  };

  return { ctx, workspaceRegistry, sessionSearch };
}

test('v0.11.0 上下文隔离与冷启动弹性检测（fleet-assistant-briefing vs router-directory）', async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'fleet-v0110-briefing-'));
  const controlRoot = path.join(scratch, 'control');
  const projA = path.join(scratch, 'proj-a');
  await mkdir(path.join(projA, '.memory'), { recursive: true });
  await writeFile(path.join(projA, '.memory', 'NOW.md'), '# NOW\n- 当前推进支付网关脱敏 sk-proj-secret1234567890abcdef\n', 'utf8');

  const rt = createRecallTestRuntime({ workspaces: [{ id: 'ws-a', path: projA, title: 'AlphaPay' }] });
  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: rt.workspaceRegistry,
    sessions: new SessionAdapter(rt.ctx),
    getSessionSearch: () => rt.sessionSearch,
    now: () => new Date('2026-12-14T20:00:00Z'),
  });
  t.after(async () => {
    await service.closeRecallIndex();
    await rm(scratch, { recursive: true, force: true });
  });

  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-a' });
  await service.launchSession({ useAssistant: true, draftOnly: true, text: 'hi' });

  const asstPath = service.home.effectiveAssistantPath(await service.home.readSettings());
  const asstCtx = { agent: { session: { id: 's-asst', header: { cwd: asstPath } } } };
  const ctrlCtx = { agent: { session: { id: 's-ctrl', header: { cwd: controlRoot } } } };
  const projCtx = { agent: { session: { id: 's-proj', header: { cwd: projA } } } };

  // 1. router-directory 仅注入主工作区，彻底从个人助理移除
  assert.match(service.readRouterDirectorySection(ctrlCtx), /Fleet 路由名录/);
  assert.equal(service.readRouterDirectorySection(asstCtx), '');
  assert.equal(service.readRouterDirectorySection(projCtx), '');

  // 2. 冷启动状态（种子未填）→ 极薄必达底牌仅提示尚未建档与紧凑项目索引，不强灌项目 NOW 正文或 Git 状态
  const coldBrief = service.readAssistantBriefingSection(asstCtx);
  assert.match(coldBrief, /尚未建档/);
  assert.match(coldBrief, /bootstrap_digest/);
  assert.match(coldBrief, /AlphaPay \[ws-a\]/);
  assert.doesNotMatch(coldBrief, /sk-proj-secret/);
  assert.doesNotMatch(coldBrief, /支付网关/);
  assert.equal(coldBrief.length <= 2400, true);
  assert.equal(service.readAssistantBriefingSection(ctrlCtx), '');
  assert.equal(service.readAssistantBriefingSection(projCtx), '');

  // 3. 写入真实活跃事项后退出冷启动并注入第 2 层摘要，总长度 <= 2400
  await writeFile(
    path.join(asstPath, '.memory', 'active.md'),
    `# Active\n${ASSISTANT_SEED_MARKER}\n## 正在推进\n- [act-1] 完成 v0.13.0 个人助理第一步地基改造 [状态:进行中]\n`,
    'utf8',
  );
  await service.refreshAssistantBriefingCache();
  const warmBrief = service.readAssistantBriefingSection(asstCtx);
  assert.doesNotMatch(warmBrief, /尚未建档/);
  assert.match(warmBrief, /此刻挂着的事/);
  assert.match(warmBrief, /完成 v0\.13\.0 个人助理第一步地基改造/);
  assert.equal(warmBrief.length <= 2400, true);
});

test('v0.11.0 fleet_recall 跨库与跨会话全文检索（含 DSH 0.3.0 openAt:never 降级、CJK Bigram、脱敏与取消接管清除）', async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'fleet-v0110-recall-'));
  const controlRoot = path.join(scratch, 'control');
  const adoptedDir = path.join(scratch, 'repo-adopted');
  const unadoptedDir = path.join(scratch, 'repo-unadopted');
  const sandboxDir = path.join(controlRoot, 'sandbox');
  await mkdir(path.join(adoptedDir, '.memory', 'episodes'), { recursive: true });
  await mkdir(path.join(adoptedDir, 'docs'), { recursive: true });
  await mkdir(path.join(unadoptedDir, '.memory'), { recursive: true });
  await mkdir(sandboxDir, { recursive: true });

  await writeFile(path.join(adoptedDir, 'README.md'), '# Adopted App\n支持远程 Cookie 透传与自动配对。\n', 'utf8');
  await writeFile(path.join(adoptedDir, 'docs', 'design.md'), '# 架构\n采用 SQLite FTS5 做本地检索缓存。\n', 'utf8');
  await writeFile(path.join(adoptedDir, '.memory', 'decisions.md'), '# Decisions\n- 决定采用 node:sqlite 避免外部依赖 sk-proj-secret1234567890abcdef\n', 'utf8');
  await writeFile(path.join(adoptedDir, '.memory', 'episodes', '2026-12-10-ep.md'), '# 原片\n讨论了个人助理防盲从机制。\n', 'utf8');
  await writeFile(path.join(unadoptedDir, '.memory', 'NOW.md'), '# Secret Repo\n绝密未接管关键词 unicorntoken99\n', 'utf8');

  const rt = createRecallTestRuntime({
    workspaces: [
      { id: 'ws-adopted', path: adoptedDir, title: 'AdoptedApp' },
      { id: 'ws-unadopted', path: unadoptedDir, title: 'UnadoptedApp' },
    ],
    sessions: [
      { sessionId: 'sess-sandbox-1', cwd: sandboxDir, title: '临时调研 cookie 透传', updatedAtMs: Date.parse('2026-12-13T10:00:00Z') },
      { sessionId: 'sess-unadopted-1', cwd: unadoptedDir, title: '未接管会话', updatedAtMs: Date.parse('2026-12-13T11:00:00Z') },
    ],
    surfaceById: {
      'sess-sandbox-1': [
        { seq: 1, time: 1734084000000, type: 'user/message', data: { content: [{ type: 'text', text: '测试 cookie 透传和远程登录怎么做？' }] } },
        { seq: 2, time: 1734084005000, type: 'tool/call', data: { name: 'read_file', arguments: '{"huge":"json"}' } },
        {
          seq: 3,
          time: 1734084010000,
          type: 'assistant/message',
          data: {
            message: {
              content: [
                { type: 'reasoning', text: 'internal reasoning should be stripped' },
                { type: 'tool-call', name: 'bash', arguments: '{"cmd":"ls"}' },
                { type: 'text', text: '最终结论：使用 credentials: same-origin 配合 303 重定向 cookie，密钥 sk-proj-secret1234567890abcdef 不落盘。' },
              ],
            },
          },
        },
      ],
      'sess-unadopted-1': [
        { seq: 1, time: 1734087600000, type: 'user/message', data: { content: [{ type: 'text', text: '包含 unicorntoken99 的秘密对话' }] } },
      ],
    },
    disableNativeSearch: true,
  });

  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: rt.workspaceRegistry,
    sessions: new SessionAdapter(rt.ctx),
    getSessionSearch: () => rt.sessionSearch,
    now: () => new Date('2026-12-14T20:00:00Z'),
  });
  t.after(async () => {
    await service.closeRecallIndex();
    await rm(scratch, { recursive: true, force: true });
  });

  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-adopted' });

  const tools = Object.fromEntries(buildToolDefinitions(service).map((d) => [d.name, d]));
  assert.ok(tools.fleet_recall, 'fleet_recall tool must be registered');

  // 1. 中文 + 英文混合检索跨记忆、docs、episodes 与沙箱历史会话（无视 openAt: never）
  const r1 = await tools.fleet_recall.execute({ query: 'cookie 透传' });
  assert.equal(r1.ok, true);
  assert.ok(r1.hits.some((h) => h.sourceType === 'sessions' && h.sessionId === 'sess-sandbox-1'));
  assert.ok(r1.hits.some((h) => h.sourceType === 'docs' && h.relPath === 'README.md'));
  assert.ok(r1.hits.every((h) => !h.snippet.includes('sk-proj-secret')));

  const r2 = await tools.fleet_recall.execute({ query: '防盲从' });
  assert.ok(r2.hits.some((h) => h.sourceType === 'episodes'));

  const r3 = await tools.fleet_recall.execute({ query: 'node:sqlite' });
  assert.ok(r3.hits.some((h) => h.sourceType === 'memory' && h.relPath === '.memory/decisions.md'));
  assert.ok(r3.hits.every((h) => !h.snippet.includes('sk-proj-secret')));

  // 2. 严格隔离未接管项目与未接管会话
  const rUnadopted = await tools.fleet_recall.execute({ query: 'unicorntoken99' });
  assert.equal(rUnadopted.hits.length, 0);

  // 3. read_session 精读：剥离工具 JSON / reasoning、保留 toolsUsed 摘要与脱敏；未接管项目报 403
  const readSess = await tools.fleet_recall.execute({ sessionId: 'sess-sandbox-1' });
  assert.equal(readSess.ok, true);
  assert.equal(readSess.mode, 'read_session');
  assert.equal(readSess.turns.length, 2);
  assert.deepEqual(readSess.turns[1].toolsUsed, ['read_file', 'bash']);
  assert.doesNotMatch(readSess.turns[1].text, /internal reasoning/);
  assert.match(readSess.turns[1].text, /\[REDACTED:key\]/);

  await assert.rejects(
    () => tools.fleet_recall.execute({ sessionId: 'sess-unadopted-1' }),
    (err) => err?.code === 'WORKSPACE_NOT_ADOPTED',
  );

  // 4. 取消接管后立即清除该仓库索引
  await service.unadoptWorkspace({ workspaceId: 'ws-adopted' });
  const rAfterUnadopt = await tools.fleet_recall.execute({ query: '防盲从' });
  assert.equal(rAfterUnadopt.hits.some((h) => h.workspaceId === 'ws-adopted'), false);
});

test('v0.11.0 建档证据聚合、水位游标推进与 0.2.2 回退兼容', async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'fleet-v0110-cursor-'));
  const controlRoot = path.join(scratch, 'control');
  const projDir = path.join(scratch, 'proj-b');
  await mkdir(path.join(projDir, '.memory'), { recursive: true });
  await writeFile(path.join(projDir, '.memory', 'NOW.md'), '# NOW\n- 完成核心测试\n', 'utf8');
  await writeFile(path.join(projDir, '.memory', 'decisions.md'), '# Decisions\n- 铁律：先核验再动手\n', 'utf8');

  const t1 = Date.parse('2026-12-12T10:00:00Z');
  const t2 = Date.parse('2026-12-14T10:00:00Z');
  const sessions = [
    { sessionId: 's-old', cwd: projDir, title: '旧讨论', updatedAtMs: t1 },
  ];
  const eventsById = {
    's-old': [
      { seq: 1, time: t1, type: 'user/message', data: { content: [{ type: 'text', text: '先核验源码再设计架构' }] } },
      { seq: 2, time: t1 + 1000, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已完成源码核验。' }] } } },
    ],
    's-new': [
      { seq: 1, time: t2, type: 'user/message', data: { content: [{ type: 'text', text: '我最近对 Rust 和本地 SQLite FTS 很感兴趣' }] } },
      { seq: 2, time: t2 + 1000, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '可以对比评测一下。' }] } } },
    ],
  };

  // disableNativeSearch: null 模拟 DSH 0.2.2 无 ctx.sessionQuery 的回退路径
  const rt = createRecallTestRuntime({
    workspaces: [{ id: 'ws-b', path: projDir, title: 'ProjB' }],
    sessions,
    eventsById,
    disableNativeSearch: null,
  });

  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: rt.workspaceRegistry,
    sessions: new SessionAdapter(rt.ctx),
    getSessionSearch: () => rt.sessionSearch,
    now: () => new Date('2026-12-14T20:00:00Z'),
  });
  t.after(async () => {
    await service.closeRecallIndex();
    await rm(scratch, { recursive: true, force: true });
  });

  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-b' });

  const digest = await service.recallAssistantMemory({ mode: 'bootstrap_digest', days: 30, advanceCursor: true });
  assert.equal(digest.ok, true);
  assert.equal(digest.truncated, false);
  assert.equal(digest.truncationNotice, null);
  assert.equal(digest.totalAdoptedWorkspaces, 1);
  assert.equal(digest.totalRecentSessions, 1);
  assert.equal(digest.workspaces.length, 1);
  assert.ok(digest.workspaces[0].decisionHighlights.some((l) => l.includes('先核验再动手')));
  assert.equal(digest.recentSessions.length, 1);

  const st1 = await service.home.readAssistantState();
  assert.equal(st1.lastProcessedSessionAt, t1);
  assert.ok(st1.lastBootstrapAt);

  // 追加新会话后，user_signals_since_cursor 仅提取游标之后的增量信号并推进游标
  sessions.push({ sessionId: 's-new', cwd: projDir, title: '新兴趣探讨', updatedAtMs: t2 });
  const sig = await service.recallAssistantMemory({ mode: 'user_signals_since_cursor', advanceCursor: true });
  assert.equal(sig.newSessionCount, 1);
  assert.equal(sig.signals[0].sessionId, 's-new');
  assert.match(sig.signals[0].userPrompts[0], /SQLite FTS/);

  const st2 = await service.home.readAssistantState();
  assert.equal(st2.lastProcessedSessionAt, t2);
});

test('v0.11.0 放宽版 fleet_workspace_memory_read：无 .memory/ 项目可读 README/docs/package 摘要，严格拒敏感/穿越', async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'fleet-v0110-memread-'));
  const controlRoot = path.join(scratch, 'control');
  const repoNoMem = path.join(scratch, 'repo-nomem');
  await mkdir(path.join(repoNoMem, 'docs'), { recursive: true });
  await writeFile(path.join(repoNoMem, 'README.md'), '# RepoNoMem\n项目简介包含脱敏 sk-proj-secret1234567890abcdef\n', 'utf8');
  await writeFile(path.join(repoNoMem, 'CLAUDE.md'), '# Claude Rules\nAlways test.\n', 'utf8');
  await writeFile(path.join(repoNoMem, 'docs', 'guide.md'), '# Guide\nStep 1\n', 'utf8');
  await writeFile(path.join(repoNoMem, 'package.json'), JSON.stringify({
    name: 'demo-app',
    version: '1.2.3',
    description: 'Demo',
    scripts: { test: 'node --test' },
    dependencies: { foo: '1.0.0' },
    privateSecretField: 'should-not-leak',
  }), 'utf8');
  await writeFile(path.join(repoNoMem, '.env'), 'TOP=secret\n', 'utf8');
  await symlink(path.join(repoNoMem, '.env'), path.join(repoNoMem, 'docs', 'leak.md'));

  const rt = createRecallTestRuntime({ workspaces: [{ id: 'ws-nm', path: repoNoMem, title: 'NoMemRepo' }] });
  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: rt.workspaceRegistry,
    sessions: new SessionAdapter(rt.ctx),
    getSessionSearch: () => rt.sessionSearch,
  });
  t.after(async () => {
    await service.closeRecallIndex();
    await rm(scratch, { recursive: true, force: true });
  });

  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-nm' });

  const manifest = await service.readWorkspaceMemoryDoc({ workspaceId: 'ws-nm' });
  assert.equal(manifest.hasMemory, false);
  assert.equal(manifest.hasReadme, true);
  assert.match(manifest.readmeDigest, /\[REDACTED:key\]/);
  assert.equal(manifest.packageSummary.name, 'demo-app');
  assert.deepEqual(manifest.docsFiles, ['docs/guide.md']);

  const readmeDoc = await service.readWorkspaceMemoryDoc({ workspaceId: 'ws-nm', doc: 'README.md' });
  assert.match(readmeDoc.content, /\[REDACTED:key\]/);
  const claudeDoc = await service.readWorkspaceMemoryDoc({ workspaceId: 'ws-nm', doc: 'CLAUDE.md' });
  assert.match(claudeDoc.content, /Always test/);
  const guideDoc = await service.readWorkspaceMemoryDoc({ workspaceId: 'ws-nm', doc: 'docs/guide.md' });
  assert.match(guideDoc.content, /Step 1/);
  const pkgDoc = await service.readWorkspaceMemoryDoc({ workspaceId: 'ws-nm', doc: 'package.json' });
  assert.doesNotMatch(pkgDoc.content, /should-not-leak/);
  assert.match(pkgDoc.content, /demo-app/);

  await assert.rejects(
    () => service.readWorkspaceMemoryDoc({ workspaceId: 'ws-nm', doc: 'docs/leak.md' }),
    (err) => err?.code === 'INVALID_INPUT',
  );
  await assert.rejects(
    () => service.readWorkspaceMemoryDoc({ workspaceId: 'ws-nm', doc: '../.env' }),
    (err) => err?.code === 'INVALID_INPUT',
  );
});

test('v0.11.0 模板升级 v1→v2（含诤友协议）、panelHome 助理字段、HTTP 路由与前端词典契约', async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'fleet-v0110-ui-'));
  const controlRoot = path.join(scratch, 'control');
  const home = new FleetHome({ root: controlRoot, now: () => new Date('2026-12-14T20:00:00Z') });
  await home.ensureSkeleton();
  const asstDir = home.effectiveAssistantPath(await home.readSettings());
  await mkdir(path.join(asstDir, '.memory'), { recursive: true });
  await writeFile(path.join(asstDir, 'AGENTS.md'), '# Fleet 个人助理行为规则\n旧版 v1 内容\n', 'utf8');
  await home.writeSettings({ ...(await home.readSettings()), assistantAgentsVersion: 1 });

  const upg = await home.ensureAssistantScaffold({
    agentsText: assistantAgentsDoc({ assistantDir: asstDir, controlDir: controlRoot }),
    seedDocs: assistantMemorySeedDocs(),
    version: ASSISTANT_AGENTS_DOC_VERSION,
  });
  assert.equal(upg.agentsUpgraded, true);
  assert.ok(upg.backupPath && existsSync(upg.backupPath));
  assert.equal(existsSync(path.join(asstDir, '.memory', 'journal')), true);
  const newAgents = await readFile(path.join(asstDir, 'AGENTS.md'), 'utf8');
  assert.match(newAgents, /对用户永远说人话/);
  assert.match(newAgents, /4 层个人记忆/);
  assert.match(newAgents, /scratch\//);

  const rt = createRecallTestRuntime({
    sessions: [{ sessionId: 'asst-s1', cwd: asstDir, title: '早间盘点', updatedAtMs: Date.parse('2026-12-14T09:00:00Z') }],
  });
  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: rt.workspaceRegistry,
    sessions: new SessionAdapter(rt.ctx),
    getSessionSearch: () => rt.sessionSearch,
  });
  t.after(async () => {
    await service.closeRecallIndex();
    await rm(scratch, { recursive: true, force: true });
  });
  await service.bootstrap();

  const homeData = await service.panelHome();
  assert.equal(homeData.assistantLatestSessionId, 'asst-s1');
  assert.equal(homeData.assistantColdStart, true);

  const routes = buildRouteTable(service);
  const statusRes = await routes.find((r) => r.path === '/api/superagent-fleet/assistant/status').run({});
  const statusJson = await statusRes.json();
  assert.equal(statusJson.ok, true);
  assert.equal(statusJson.data.isColdStart, true);
  assert.equal(statusJson.data.agentsDocCurrent, ASSISTANT_AGENTS_DOC_VERSION);

  const recallRes = await routes.find((r) => r.path === '/api/superagent-fleet/assistant/recall').run({ mode: 'bootstrap_digest' });
  assert.equal((await recallRes.json()).ok, true);

  const client = await readFile(path.resolve('client.js'), 'utf8');
  const zh = JSON.parse(await readFile(path.resolve('locale/zh.json'), 'utf8'));
  const en = JSON.parse(await readFile(path.resolve('locale/en.json'), 'utf8'));
  for (const key of [
    'launcherResumeAssistant',
    'launcherBootstrapAssistant',
    'assistantBootstrapBtn',
    'assistantBootstrapDraftPrompt',
    'liveFailedBadge',
  ]) {
    assert.ok(client.includes(key), `client.js missing key ${key}`);
    assert.ok(typeof zh[key] === 'string' && zh[key].length > 0, `zh.json missing ${key}`);
    assert.ok(typeof en[key] === 'string' && en[key].length > 0, `en.json missing ${key}`);
  }
  assert.match(client, /\(!hideWorkspaceBadge \|\| cached\?\.isAssistant\) && wsLabel/);
});

test('v0.11.1 bootstrap_digest 发生截断时显式返回 truncated 与 truncationNotice', async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'fleet-v0111-trunc-'));
  const controlRoot = path.join(scratch, 'control');
  const workspaces = [];
  const sessions = [];
  const baseMs = Date.parse('2026-12-14T10:00:00Z');

  for (let i = 0; i < 13; i += 1) {
    const dir = path.join(scratch, `proj-${i}`);
    await mkdir(dir, { recursive: true });
    workspaces.push({ id: `ws-${i}`, title: `Proj ${i}`, path: dir, lastActiveAt: baseMs - i * 1000 });
  }
  for (let j = 0; j < 27; j += 1) {
    sessions.push({
      sessionId: `sess-${j}`,
      cwd: workspaces[0].path,
      title: `会话 ${j}`,
      updatedAtMs: baseMs - j * 1000,
    });
  }

  const rt = createRecallTestRuntime({ workspaces, sessions, eventsById: {}, disableNativeSearch: null });
  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: rt.workspaceRegistry,
    sessions: new SessionAdapter(rt.ctx),
    getSessionSearch: () => rt.sessionSearch,
    now: () => new Date('2026-12-14T20:00:00Z'),
  });
  t.after(async () => {
    await service.closeRecallIndex();
    await rm(scratch, { recursive: true, force: true });
  });

  await service.bootstrap();
  for (const ws of workspaces) {
    await service.adoptWorkspace({ workspaceId: ws.id });
  }

  const digest = await service.recallAssistantMemory({ mode: 'bootstrap_digest', days: 30 });
  assert.equal(digest.ok, true);
  assert.equal(digest.truncated, true);
  assert.equal(digest.totalAdoptedWorkspaces, 13);
  assert.equal(digest.workspaces.length, 12);
  assert.equal(digest.totalRecentSessions, 27);
  assert.equal(digest.recentSessions.length, 25);
  assert.match(digest.truncationNotice, /13/);
  assert.match(digest.truncationNotice, /27/);
});
