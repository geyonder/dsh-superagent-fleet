// v0.16.0 DSH 0.4.0 原生换底座与大瘦身全链路集成测试：
// 1. dsh-adapter 多目录 Environment 解析与幂等挂载（保留用户附加目录）
// 2. fleet_recall 瘦身：历史会话直走 ctx.sessionSearch、自有 SQLite 零 sess:* 搬运并清理旧残留
// 3. routerModelMode='auxiliary' 实时借力 ctx.auxiliaryModel + 老用户手选 routerModel 平滑迁 custom
// 4. global-memory 归位：从业务列表隐藏、不建 project Bot、.gitignore 防脏、pulseRefresh 与 fleet_panorama.personalMemoryRepo 真实 Git 盘点
// 5. 只读跨项目委托 0.4.0 加固（多目录目标 + EXEC_HOST_CWD_UNSUPPORTED 诚实降级）
// 6. 设置页硬遗忘安全阀后端接口（GET /assistant/memory/forgotten + POST /assistant/memory/unforget）

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { SuperagentFleetService } from '../../host/service.js';
import { SessionAdapter } from '../../host/sessions.js';
import { normalizeModelRouting } from '../../host/home.js';
import { buildRouteTable } from '../../host/routes.js';
import {
  ensureWorkspaceExtraDirs,
  resolveWorkspaceEnvironment,
} from '../../host/dsh-adapter.js';
import {
  createFakeAuxiliaryModel,
  createFakeSessionSearch,
  createFakeWorkspaceRegistry,
} from '../helpers/dsh040-fakes.mjs';

const execFileAsync = promisify(execFile);

async function runGit(cwd, args) {
  return execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      LC_ALL: 'C',
      GIT_AUTHOR_NAME: 'Test User',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test User',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
}

function makeSimpleCtx({ catalog, sessions = [] } = {}) {
  const cat = catalog ?? {
    default: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
    groups: [
      {
        id: 'deepseek-account',
        name: 'DeepSeek Account',
        models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }],
      },
      {
        id: 'anthropic',
        name: 'Anthropic',
        models: [{ id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }],
      },
    ],
  };
  return {
    reflect: {
      get(name) {
        if (name === 'modelController') {
          return { async catalog() { return cat; } };
        }
        return null;
      },
    },
    sessionController: {
      async list() { return sessions; },
      async state() { return { running: false, active: true, cursor: 0, pendingInput: [], queue: [] }; },
      async events() { return { records: [], hasMore: false }; },
      async create({ workspaceId }) { return { sessionId: `sess-${Date.now()}`, workspaceId }; },
      async rename({ title }) { return { title, seq: 1 }; },
      async prompt() { return { accepted: true }; },
    },
  };
}

test('v0.16.0 dsh-adapter: 多目录 Environment 解析与个人助理幂等挂载 globalMemoryRoot（保留用户附加目录）', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-v0160-env-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const controlRoot = path.join(root, 'control');
  const globalMemoryRoot = path.join(controlRoot, 'global-memory');
  const assistantDir = path.join(globalMemoryRoot, 'assistant');
  const userExtraDir = path.join(root, 'user-notes');
  await mkdir(assistantDir, { recursive: true });
  await mkdir(userExtraDir, { recursive: true });

  const registry = createFakeWorkspaceRegistry([
    { id: 'ws-asst', path: assistantDir, extraDirs: [userExtraDir], title: 'fleet-assistant' },
  ]);

  let setCalls = 0;
  const origSet = registry.environments.setResources.bind(registry.environments);
  registry.environments.setResources = async (id, res) => {
    setCalls += 1;
    return origSet(id, res);
  };

  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: registry,
    sessions: new SessionAdapter(makeSimpleCtx()),
  });

  // 第一次 ensureAssistantWorkspace：保留原主目录 + userExtraDir，并追加 globalMemoryRoot
  const ws = await service.ensureAssistantWorkspace();
  assert.equal(ws.id, 'ws-asst');
  assert.equal(setCalls, 1);

  const env = resolveWorkspaceEnvironment(registry, registry.get('ws-asst'));
  const realAssistant = await realpath(assistantDir);
  const realUserExtra = await realpath(userExtraDir);
  const realGlobalMem = await realpath(globalMemoryRoot);
  assert.equal(env.mainDir, path.resolve(assistantDir));
  assert.equal(env.allDirs.length, 3);
  assert.ok(env.extraDirs.map((d) => path.resolve(d)).includes(path.resolve(userExtraDir))
    || env.extraDirs.includes(realUserExtra));
  assert.ok(env.extraDirs.includes(realGlobalMem));

  // 第二次调用幂等，不触发重复 setResources 写盘
  const res2 = await ensureWorkspaceExtraDirs(registry, registry.get('ws-asst'), [globalMemoryRoot]);
  assert.equal(res2.updated, false);
  assert.equal(setCalls, 1);
  assert.ok(realAssistant);
});

test('v0.16.0 fleet_recall 瘦身：历史会话直走 ctx.sessionSearch、自有 SQLite 零 sess:* 搬运并清理旧残留', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-v0160-recall-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const controlRoot = path.join(root, 'control');
  const projMain = path.join(root, 'proj-main');
  const projExtra = path.join(root, 'proj-extra');
  const projUnadopted = path.join(root, 'proj-unadopted');
  await mkdir(path.join(projMain, '.memory'), { recursive: true });
  await mkdir(projExtra, { recursive: true });
  await mkdir(projUnadopted, { recursive: true });
  await writeFile(path.join(projMain, '.memory', 'NOW.md'), '# NOW\n- 星云网关核心指标对齐\n', 'utf8');

  const registry = createFakeWorkspaceRegistry([
    { id: 'ws-main', path: projMain, extraDirs: [projExtra], title: 'Nebula' },
    { id: 'ws-unadopted', path: projUnadopted, title: 'SecretRepo' },
  ]);

  const sessionSearch = createFakeSessionSearch({
    sessions: [
      {
        sessionId: 'sess-main-1',
        cwd: projMain,
        title: '星云网关压测记录',
        text: '主目录排查星云网关超时，附带脱敏测试 sk-testsecret1234567890abcdef',
        updatedAtMs: Date.parse('2026-12-27T10:00:00Z'),
      },
      {
        sessionId: 'sess-extra-1',
        cwd: projExtra,
        title: '附加目录星云配置',
        text: '在附加目录讨论星云网关配置拆分',
        updatedAtMs: Date.parse('2026-12-27T11:00:00Z'),
      },
      {
        sessionId: 'sess-sub-1',
        cwd: projMain,
        origin: 'subagent',
        title: '星云子代理',
        text: '星云网关子代理内部记录',
        updatedAtMs: Date.parse('2026-12-27T12:00:00Z'),
      },
      {
        sessionId: 'sess-unadopted-1',
        cwd: projUnadopted,
        title: '未接管星云讨论',
        text: '未接管项目的星云网关讨论绝不能泄露',
        updatedAtMs: Date.parse('2026-12-27T12:00:00Z'),
      },
    ],
  });

  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: registry,
    sessions: new SessionAdapter(makeSimpleCtx()),
    getSessionSearch: () => sessionSearch,
    now: () => new Date('2026-12-28T00:00:00Z'),
  });
  t.after(() => service.closeRecallIndex());

  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-main' });

  // 预埋一条旧版残留 sess:* 记录，验证首次同步自动清理且不再写入任何 sess:*
  const recallIndex = service.getRecallIndex();
  await recallIndex.syncSources();
  const { DatabaseSync } = await import('node:sqlite');
  const dbCheck = new DatabaseSync(recallIndex.dbPath);
  dbCheck.prepare(`
    INSERT INTO docs_meta (doc_key, source_type, workspace_id, workspace_name, rel_path, title, session_id, updated_at_ms, mtime_ms, content_plain)
    VALUES ('sess:legacy-old', 'sessions', 'ws-main', 'Nebula', NULL, 'legacy', 'legacy-old', 1, 1, 'old')
  `).run();
  dbCheck.close();

  const res = await service.recallAssistantMemory({ query: '星云网关', limit: 10 });
  assert.equal(res.ok, true);
  const keys = res.hits.map((h) => h.docKey);
  assert.ok(keys.includes('ws:ws-main:.memory/NOW.md'), '应命中 Markdown 记忆');
  assert.ok(keys.includes('sess:sess-main-1'), '应经 ctx.sessionSearch 命中主目录会话');
  assert.ok(keys.includes('sess:sess-extra-1'), '应经 ctx.sessionSearch 命中附加目录会话');
  assert.ok(!keys.includes('sess:sess-sub-1'), 'origins:[null] 必须过滤 subagent');
  assert.ok(!keys.includes('sess:sess-unadopted-1'), '白名单必须拦截未接管项目会话');

  const mainHit = res.hits.find((h) => h.docKey === 'sess:sess-main-1');
  assert.doesNotMatch(mainHit.snippet, /sk-testsecret/, '原生会话搜索摘要必须脱敏');

  const dbAfter = new DatabaseSync(recallIndex.dbPath);
  const sessRows = dbAfter.prepare("SELECT doc_key FROM docs_meta WHERE doc_key LIKE 'sess:%'").all();
  dbAfter.close();
  assert.equal(sessRows.length, 0, '自有 SQLite 必须零 sess:* 搬运并已清理旧残留');
});

test('v0.16.0 auxiliaryModel 零配置智能路由 + 老用户手选 routerModel 平滑迁移', async (t) => {
  // 1. 归一化迁移规则
  const fresh = normalizeModelRouting({});
  assert.equal(fresh.routerModelMode, 'auxiliary');
  assert.equal(fresh.routerModel, null);

  const legacyCustom = normalizeModelRouting({
    routerModel: { provider: 'ollama', model: 'qwen3:4b' },
  });
  assert.equal(legacyCustom.routerModelMode, 'custom');
  assert.deepEqual(legacyCustom.routerModel, { provider: 'ollama', model: 'qwen3:4b' });

  // 2. 端到端实时跟随 DSH ctx.auxiliaryModel
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-v0160-aux-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const controlRoot = path.join(root, 'control');
  const projDir = path.join(root, 'proj-alpha');
  await mkdir(projDir, { recursive: true });

  const aux = createFakeAuxiliaryModel({ model: 'automatic' });
  const llmCalls = [];
  const fakeLlm = {
    async prepareCall(req) {
      llmCalls.push({ provider: req.provider, model: req.model });
      return {
        config: req,
        async *stream() {
          yield { type: 'text-delta', text: '{"target":1,"isPureNav":false,"confidence":0.95,"reason":"ok"}' };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  };

  const registry = createFakeWorkspaceRegistry([{ id: 'ws-a', path: projDir, title: 'Alpha' }]);
  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: registry,
    sessions: new SessionAdapter(makeSimpleCtx()),
    getLlm: () => fakeLlm,
    getAuxiliaryModel: () => aux,
  });
  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-a' });

  const status1 = await service.getModelRoutingStatus();
  assert.equal(status1.auxiliaryAvailable, true);
  assert.equal(status1.routerModelMode, 'auxiliary');
  assert.equal(status1.routerModelSource, 'dsh-auxiliary');
  assert.deepEqual(status1.resolvedRouterModel, { provider: 'deepseek-account', model: 'deepseek-flash' });

  const routed = await service.routeIntent({ text: '帮我查一下 Alpha 的构建报错', skipCache: true });
  assert.equal(routed.workspaceId, 'ws-a');
  assert.equal(llmCalls[0].provider, 'deepseek-account');
  assert.equal(llmCalls[0].model, 'deepseek-flash');

  // 用户在 DSH 设置里将辅助模型改为固定模型，Fleet 实时跟随
  aux.config.model.set({ provider: 'anthropic', model: 'claude-sonnet-4-5' });
  const status2 = await service.getModelRoutingStatus();
  assert.deepEqual(status2.resolvedRouterModel, { provider: 'anthropic', model: 'claude-sonnet-4-5' });
});

test('v0.16.0 个人知识库（global-memory）归位：业务隐藏、.gitignore 防脏与真实 Git 未提交盘点', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-v0160-vault-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const controlRoot = path.join(root, 'control');
  const globalMemoryRoot = path.join(controlRoot, 'global-memory');
  const projDir = path.join(root, 'biz-app');
  await mkdir(globalMemoryRoot, { recursive: true });
  await mkdir(projDir, { recursive: true });

  // 把 global-memory 初始化为真实 Git 仓库并做一次初始提交，同时保留用户已有 .gitignore 规则
  await writeFile(path.join(globalMemoryRoot, '.gitignore'), '.DS_Store\n', 'utf8');
  await runGit(globalMemoryRoot, ['init']);
  await runGit(globalMemoryRoot, ['add', '.gitignore']);
  await runGit(globalMemoryRoot, ['commit', '-m', 'init vault']);

  // 即使 global-memory 被注册进了 DSH workspaceRegistry，也必须从业务列表隐身且不建 project Bot
  const registry = createFakeWorkspaceRegistry([
    { id: 'ws-global-mem', path: globalMemoryRoot, title: 'global-memory' },
    { id: 'ws-biz', path: projDir, title: 'BizApp' },
  ]);

  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: registry,
    sessions: new SessionAdapter(makeSimpleCtx()),
  });

  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-biz' });
  await service.ensureAssistantWorkspace();

  const bots = await service.home.listBots();
  assert.equal(bots.some((b) => b.workspaceId === 'ws-global-mem'), false, 'bootstrap 绝不能给 global-memory 建 project Bot');

  const home = await service.panelHome();
  assert.equal(home.projects.some((p) => p.id === 'ws-global-mem'), false, 'panelHome.projects 必须隐藏 global-memory');
  assert.equal(home.projects.some((p) => p.id === 'ws-biz'), true);

  // 检查 .gitignore 幂等追加且保留用户原有 .DS_Store
  const ignoreText = await readFile(path.join(globalMemoryRoot, '.gitignore'), 'utf8');
  assert.match(ignoreText, /\.DS_Store/);
  assert.match(ignoreText, /assistant\/scratch\//);
  assert.match(ignoreText, /\*\.bak-upgrade-\*/);

  // 先提交脚手架文件使仓库干净，再在 scratch/ 写临时文件（应被忽略）并在 experts/ 写正式记忆（应计入 dirtyCount）
  await runGit(globalMemoryRoot, ['add', '-A']);
  await runGit(globalMemoryRoot, ['commit', '-m', 'add assistant scaffold']);

  await writeFile(path.join(globalMemoryRoot, 'assistant', 'scratch', 'tmp-exp.py'), 'print(1)\n', 'utf8');
  const cleanPulse = await service.pulseRefresh();
  assert.equal(cleanPulse.snapshot.personalMemoryRepo.status, 'ok');
  assert.equal(cleanPulse.snapshot.personalMemoryRepo.dirtyCount, 0, 'scratch/ 临时文件不应污染个人知识库未提交计数');

  await mkdir(path.join(globalMemoryRoot, 'experts', 'rust-coach'), { recursive: true });
  await writeFile(path.join(globalMemoryRoot, 'experts', 'rust-coach', 'notes.md'), '# Rust Tips\n', 'utf8');
  const dirtyPulse = await service.pulseRefresh();
  assert.equal(dirtyPulse.snapshot.personalMemoryRepo.status, 'ok');
  assert.ok(dirtyPulse.snapshot.personalMemoryRepo.dirtyCount >= 1, '专家记忆未提交改动必须进入 personalMemoryRepo.dirtyCount');

  const panorama = await service.getPanorama();
  assert.equal(panorama.personalMemoryRepo.status, 'ok');
  assert.ok(panorama.personalMemoryRepo.dirtyCount >= 1);
  assert.equal(path.resolve(panorama.personalMemoryRepo.path), path.resolve(globalMemoryRoot));
});

test('v0.16.0 只读委托 EXEC_HOST_CWD_UNSUPPORTED 诚实降级与硬遗忘解除墓碑全链路', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-v0160-guard-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const controlRoot = path.join(root, 'control');
  const projDir = path.join(root, 'proj-remote');
  await mkdir(projDir, { recursive: true });

  const registry = createFakeWorkspaceRegistry([
    { id: 'ws-remote', path: projDir, title: 'RemoteApp' },
  ]);

  const fakeSubagents = {
    getProvider: (name) => (name === 'spawn' ? { name: 'spawn' } : null),
    async startActivation() {
      const err = new Error('cannot change cwd on remote exec host');
      err.code = 'EXEC_HOST_CWD_UNSUPPORTED';
      throw err;
    },
  };

  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: registry,
    sessions: new SessionAdapter(makeSimpleCtx()),
    getSubagents: () => fakeSubagents,
  });
  t.after(() => service.closeRecallIndex());

  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-remote' });
  await service.ensureAssistantWorkspace();

  // 1. EXEC_HOST_CWD_UNSUPPORTED 降级提示
  const dlgRes = await service.delegateReadonlyTask({
    workspaceId: 'ws-remote',
    task: '排查鉴权逻辑',
    parentAgent: { id: 'asst-parent-1' },
  });
  assert.equal(dlgRes.ok, false);
  assert.equal(dlgRes.code, 'EXEC_HOST_CWD_UNSUPPORTED');
  assert.match(dlgRes.error, /远程执行主机/);

  // 2. 硬遗忘 -> 列表可见墓碑 -> 检索被拦截 -> HTTP 解除墓碑 -> 恢复可检索
  await service.writeAssistantMemory({
    action: 'upsert_knowledge',
    category: 'topics',
    slug: 'phoenix-note',
    title: '凤凰计划备忘',
    summary: '记录凤凰计划核心要点',
    content: '凤凰计划采用零依赖架构。',
    callerRole: 'assistant',
  });
  const beforeForget = await service.recallAssistantMemory({ query: '凤凰计划' });
  assert.ok(beforeForget.hits.length >= 1);

  await service.forgetAssistantMemory({
    query: '凤凰计划',
    blockRecall: true,
    userConfirmed: true,
  });

  const routes = buildRouteTable(service);
  const callRoute = async (method, urlPath, body) => {
    const r = routes.find((x) => x.method === method && x.path === urlPath);
    assert.ok(r, `route ${method} ${urlPath} exists`);
    const resp = await r.run(body ?? {}, {}, { url: `http://localhost${urlPath}` });
    return { status: resp.status, json: await resp.json() };
  };

  const listed = await callRoute('GET', '/api/superagent-fleet/assistant/memory/forgotten');
  assert.equal(listed.status, 200);
  assert.equal(listed.json.data.terms.length, 1);
  const termId = listed.json.data.terms[0].id;
  assert.equal(listed.json.data.terms[0].term, '凤凰计划');

  // 被遗忘墓碑拦截
  const blocked = await service.recallAssistantMemory({ query: '凤凰计划' });
  assert.equal(blocked.hits.length, 0);

  // 未传 userConfirmed 必须拒绝
  const denied = await callRoute('POST', '/api/superagent-fleet/assistant/memory/unforget', { id: termId, kind: 'term' });
  assert.equal(denied.status, 400);
  assert.equal(denied.json.code, 'CONFIRMATION_REQUIRED');

  // 确认解除墓碑
  const unforgot = await callRoute('POST', '/api/superagent-fleet/assistant/memory/unforget', {
    id: termId,
    kind: 'term',
    userConfirmed: true,
  });
  assert.equal(unforgot.status, 200);
  assert.equal(unforgot.json.data.removed, true);
  assert.equal(unforgot.json.data.terms.length, 0);

  // 重新写入后可正常检索（不再被旧墓碑拦截）
  await service.writeAssistantMemory({
    action: 'upsert_knowledge',
    category: 'topics',
    slug: 'phoenix-note-v2',
    title: '凤凰计划重启',
    summary: '凤凰计划重启记录',
    content: '凤凰计划已重新启用。',
    callerRole: 'assistant',
  });
  const afterUnforget = await service.recallAssistantMemory({ query: '凤凰计划' });
  assert.ok(afterUnforget.hits.length >= 1, '解除墓碑后应恢复可检索');
  assert.ok(existsSync(path.join(controlRoot, '.fleet', 'assistant-forgotten.json')));
});

test('v0.16.0 老用户升级：启动幂等补挂与侧边栏直建助理会话自动挂载 global-memory', async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'fleet-v0160-automount-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));

  const controlRoot = path.join(scratch, 'control');
  const globalMemoryRoot = path.join(controlRoot, 'global-memory');
  const assistantDir = path.join(globalMemoryRoot, 'assistant');
  await mkdir(assistantDir, { recursive: true });

  // 1. 未初始化用户：ensureAssistantWorkspaceIfInitialized 必须静默跳过，不提前建工作区
  const uninitRegistry = createFakeWorkspaceRegistry([]);
  const uninitSvc = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: uninitRegistry,
  });
  const skipRes = await uninitSvc.ensureAssistantWorkspaceIfInitialized();
  assert.equal(skipRes.skipped, true);
  assert.equal(skipRes.reason, 'not-initialized');
  assert.equal(uninitRegistry.list().length, 0);

  // 2. 已初始化但只有单目录的旧 fleet-assistant 工作区：启动幂等补挂 global-memory
  const registry = createFakeWorkspaceRegistry([
    { id: 'ws-asst-legacy', title: 'fleet-assistant', path: assistantDir },
  ]);
  await uninitSvc.home.writeSettings({
    ...(await uninitSvc.home.readSettings()),
    initializedConfirmed: true,
    globalMemoryRoot,
  });
  const svc = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: registry,
  });
  const initRes = await svc.ensureAssistantWorkspaceIfInitialized();
  assert.equal(initRes.skipped, false);
  const envAfterStartup = resolveWorkspaceEnvironment(registry, registry.get('ws-asst-legacy'));
  assert.equal(envAfterStartup.allDirs.length, 2);
  assert.equal(path.resolve(envAfterStartup.mainDir), path.resolve(assistantDir));
  assert.equal(path.resolve(envAfterStartup.extraDirs[0]), path.resolve(await realpath(globalMemoryRoot)));

  // 3. 模拟用户在 DSH 侧边栏直接点 + 新建助理会话（不经 Fleet launch）：handleAgentCreated 也能补挂
  const registry2 = createFakeWorkspaceRegistry([
    { id: 'ws-asst-sidebar', title: 'fleet-assistant', path: assistantDir },
  ]);
  const svc2 = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: registry2,
    sessions: {
      inspectBlankAgent: (agent) => ({
        origin: null,
        isSeeded: false,
        isBlank: true,
        recordedSelection: null,
        cwd: agent.cwd,
      }),
      applyModelToAgent: async () => {},
    },
  });
  await svc2.handleAgentCreated({
    source: 'startup',
    agent: {
      id: 'sess-sidebar-asst',
      cwd: assistantDir,
      model: { select: async () => {} },
    },
  });
  const envAfterSidebar = resolveWorkspaceEnvironment(registry2, registry2.get('ws-asst-sidebar'));
  assert.equal(envAfterSidebar.allDirs.length, 2);
  assert.equal(path.resolve(envAfterSidebar.extraDirs[0]), path.resolve(await realpath(globalMemoryRoot)));
});
