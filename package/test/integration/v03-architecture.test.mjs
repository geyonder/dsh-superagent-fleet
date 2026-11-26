// v0.3 架构重构集成测试：
// 1. 两阶段知情初始化确认（主工作区 + 全局通用记忆/本地知识库 + 统一沙箱工作区）
// 2. 接管业务项目前扫描预览与确认（不未经确认修改已有 AGENTS.md）
// 3. 项目记忆归位工作区（.memory/ 一等公民）与受控 Dreamer（独立 chore(memory) commit）
// 4. Router 瘦身（systemPrompt 名录注入）与统一可复用沙箱工作区路由
// 5. AGENTS.md v9 防提示注入护栏

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { SuperagentFleetService } from '../../host/service.js';
import { buildRouteTable } from '../../host/routes.js';
import { registerTools } from '../../host/tools.js';

const execFileAsync = promisify(execFile);

function makeFakeWorkspaceRegistry(initial = []) {
  const list = [...initial];
  return {
    list: () => list,
    get: (id) => list.find((w) => w.id === id) ?? null,
    create: async (p, title) => {
      const hit = list.find((w) => path.resolve(w.path) === path.resolve(p));
      if (hit) return hit;
      const ws = { id: `ws-${list.length + 1}`, path: p, title: title || path.basename(p), sessionIds: [] };
      list.push(ws);
      return ws;
    },
  };
}

function makeFakeSessions(controlRoot, workspaceRegistry) {
  const sessions = new Map();
  let seq = 1;
  return {
    list: async () => [...sessions.values()],
    get: async (id) => sessions.get(id) ?? null,
    create: async ({ workspaceId, cwd }) => {
      const id = `sess-${seq++}`;
      const ws = workspaceId ? workspaceRegistry.get(workspaceId) : null;
      const session = { sessionId: id, workspaceId: workspaceId ?? null, cwd: cwd ?? ws?.path ?? controlRoot, title: 'session' };
      sessions.set(id, session);
      return session;
    },
    rename: async ({ sessionId, title }) => {
      const s = sessions.get(sessionId);
      if (s) s.title = title;
      return { ok: true };
    },
    prompt: async () => ({ accepted: true, status: 'queued' }),
    events: async () => [],
    runtimeOf: async () => ({ runtime: 'idle', queueLength: 0 }),
    stopAgent: async () => ({ ok: true, state: 'stopped' }),
  };
}

async function setup(t) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'fleet-v03-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const controlRoot = path.join(tmp, 'control');
  const wsA = path.join(tmp, 'project-a');
  const wsB = path.join(tmp, 'project-b');
  await mkdir(wsA, { recursive: true });
  await mkdir(wsB, { recursive: true });
  // wsB 预先有用户手写的 AGENTS.md
  await writeFile(path.join(wsB, 'AGENTS.md'), '# Project B Rules\n\nDo not touch.\n', 'utf8');

  const workspaceRegistry = makeFakeWorkspaceRegistry([
    { id: 'proj-a', path: wsA, title: 'Project A', sessionIds: [] },
    { id: 'proj-b', path: wsB, title: 'Project B', sessionIds: [] },
  ]);
  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry,
    sessions: makeFakeSessions(controlRoot, workspaceRegistry),
  });
  return { tmp, controlRoot, wsA, wsB, workspaceRegistry, service };
}

test('两阶段知情初始化（阶段 A）：preview 无副作用；confirmBootstrap 必须 userConfirmed:true 并建全局记忆与沙箱', async (t) => {
  const { tmp, controlRoot, service } = await setup(t);
  const customGlobal = path.join(tmp, 'my-knowledge-base');
  const customSandbox = path.join(tmp, 'my-sandbox');

  const preview = await service.bootstrapPreview();
  assert.equal(preview.initializedConfirmed, false);
  assert.equal(preview.current.controlRoot, controlRoot);

  await assert.rejects(
    () => service.confirmBootstrap({ globalMemoryRoot: customGlobal, sandboxWorkspacePath: customSandbox, userConfirmed: false }),
    (err) => err.code === 'CONFIRMATION_REQUIRED',
  );

  const confirmed = await service.confirmBootstrap({
    globalMemoryRoot: customGlobal,
    sandboxWorkspacePath: customSandbox,
    userConfirmed: true,
  });
  assert.equal(confirmed.initializedConfirmed, true);
  assert.equal(confirmed.globalMemoryRoot, customGlobal);
  assert.equal(confirmed.sandboxWorkspacePath, customSandbox);

  const globalNow = await readFile(path.join(customGlobal, '.memory', 'NOW.md'), 'utf8');
  assert.match(globalNow, /Global Memory/);

  const home = await service.panelHome();
  assert.equal(home.initializedConfirmed, true);
  assert.equal(home.globalMemoryRoot, customGlobal);
  assert.equal(home.sandboxWorkspacePath, customSandbox);
});

test('接管与记忆解耦：adopt 默认零侵入且自动提取名片；initWorkspaceMemory 极薄指针 + 去空壳 + 备份外置', async (t) => {
  const { controlRoot, wsA, wsB, service } = await setup(t);
  await writeFile(
    path.join(wsB, 'README.md'),
    '# Project B\n\n[![badge](https://img.shields.io/badge/ci-ok-green)](https://example.com)\n\n自动构建与分布式任务编排引擎，支持多节点调度。\n',
    'utf8',
  );
  await service.bootstrap();

  // 1. adoptWorkspace 默认完全零侵入：不修改 AGENTS.md、不创建 .memory/、但提取了 README 路由名片
  const adoptB = await service.adoptWorkspace({ workspaceId: 'proj-b' });
  assert.equal(adoptB.ok, true);
  assert.equal(adoptB.memoryScaffold, null);
  assert.match(adoptB.routingProfile, /自动构建与分布式任务编排引擎/);
  assert.equal(adoptB.profileSource, 'README.md');
  assert.equal(await readFile(path.join(wsB, 'AGENTS.md'), 'utf8'), '# Project B Rules\n\nDo not touch.\n');
  const { existsSync } = await import('node:fs');
  assert.equal(existsSync(path.join(wsB, '.memory')), false, '接管不得擅自创建 .memory/');

  // 2. previewInitWorkspaceMemory：不列 5 个空壳文件，明确提示备份外置
  const preview = await service.previewInitWorkspaceMemory({ workspaceId: 'proj-b' });
  assert.equal(preview.scan.hasAgentsMd, true);
  assert.equal(preview.requiresUserConfirm, true);
  assert.equal(preview.noEmptySkeletons, true);
  assert.equal(preview.plannedActions.find((a) => a.file === 'AGENTS.md')?.action, 'merge');
  assert.equal(preview.plannedActions.find((a) => a.file === '.memory/PROTOCOL.md')?.action, 'create');
  assert.equal(preview.plannedActions.some((a) => a.file === '.memory/NOW.md'), false, '不预建空壳 NOW.md');

  // 3. initWorkspaceMemory（pointer，未传 userConfirmed）：写 PROTOCOL.md，但绝不修改已有 AGENTS.md
  const res1 = await service.initWorkspaceMemory({ workspaceId: 'proj-b', agentsMode: 'pointer', userConfirmed: false });
  assert.equal(res1.pendingAgentsMergeConfirm, true);
  assert.equal(await readFile(path.join(wsB, 'AGENTS.md'), 'utf8'), '# Project B Rules\n\nDo not touch.\n');
  assert.equal(existsSync(path.join(wsB, '.memory', 'PROTOCOL.md')), true);
  assert.equal(existsSync(path.join(wsB, '.memory', 'NOW.md')), false, '不预建空壳文件');

  // 4. initWorkspaceMemory（pointer + userConfirmed:true）：备份外置到 controlRoot/backups/，仓内不留 .bak，末尾追加 2 行指针
  const res2 = await service.initWorkspaceMemory({ workspaceId: 'proj-b', agentsMode: 'pointer', userConfirmed: true, scanProject: true });
  assert.equal(res2.pendingAgentsMergeConfirm, false);
  assert.equal(res2.scanDispatch?.dispatched, true, '开启时勾 scanProject 自动派发轻量盘点');
  const after = await readFile(path.join(wsB, 'AGENTS.md'), 'utf8');
  assert.match(after, /# Project B Rules/);
  assert.match(after, /<!-- memory-protocol: v1 -->/);
  assert.match(after, /\.memory\/PROTOCOL\.md/);
  const { readdirSync } = await import('node:fs');
  assert.equal(readdirSync(wsB).some((n) => n.startsWith('AGENTS.md.bak')), false, '业务仓根目录不留 .bak 脏文件');
  const mergeAction = res2.memoryScaffold.actions.find((a) => a.file === 'AGENTS.md');
  assert.ok(mergeAction.backupPath.startsWith(path.join(controlRoot, 'backups')), '备份必须外置到控制目录 backups/');

  // 5. agentsMode: 'none'：已有或无 AGENTS.md 都不创建/修改 AGENTS.md，仅写 .memory/PROTOCOL.md
  await writeFile(path.join(wsA, 'AGENTS.md'), '# Original A\n', 'utf8');
  const resNone = await service.initWorkspaceMemory({ workspaceId: 'proj-a', agentsMode: 'none' });
  assert.equal(resNone.pendingAgentsMergeConfirm, false);
  assert.equal(await readFile(path.join(wsA, 'AGENTS.md'), 'utf8'), '# Original A\n');
  assert.equal(existsSync(path.join(wsA, '.memory', 'PROTOCOL.md')), true);
});

test('Dreamer：区分 Upsert 与 timeline Append-only，并仅暂存/提交 chore(memory) commit（不碰脏业务代码）', async (t) => {
  const { wsA, service } = await setup(t);
  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'proj-a', userConfirmed: true });

  // 初始化 Git 仓库并制造一个未暂存的业务脏文件
  await execFileAsync('git', ['init'], { cwd: wsA });
  await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: wsA });
  await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: wsA });
  await writeFile(path.join(wsA, 'app.js'), 'console.log(1);\n', 'utf8');
  await execFileAsync('git', ['add', 'app.js'], { cwd: wsA });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: wsA });
  await writeFile(path.join(wsA, 'app.js'), 'console.log(2);\n', 'utf8');

  const res = await service.dreamWorkspace({
    workspaceId: 'proj-a',
    summary: 'update baseline and milestone',
    upserts: { 'NOW.md': '# NOW\n\n> 更新日期：2026-11-23\n\n- 已上线 v0.3\n' },
    timelineNote: '完成 v0.3 记忆迁回工作区验证',
    commitMemory: true,
  });
  assert.equal(res.ok, true);
  assert.equal(res.committed, true);
  assert.equal(res.message, 'chore(memory): update baseline and milestone');

  const log = await execFileAsync('git', ['log', '-1', '--stat'], { cwd: wsA });
  assert.match(log.stdout, /chore\(memory\): update baseline and milestone/);
  assert.doesNotMatch(log.stdout, /app\.js/, '业务脏文件绝不被混入 memory commit');
});

test('Router 瘦身与统一可复用沙箱工作区路由 + HTTP 路由集成', async (t) => {
  const { controlRoot, wsA, service } = await setup(t);
  await service.confirmBootstrap({ userConfirmed: true });
  await service.adoptWorkspace({ workspaceId: 'proj-a', userConfirmed: true });

  // 名录节仅对主工作区普通会话注入
  const mainCtx = { agent: { session: { id: 'main-1', header: { cwd: controlRoot } } } };
  const otherCtx = { agent: { session: { id: 'other-1', header: { cwd: wsA } } } };
  const dirText = service.readRouterDirectorySection(mainCtx);
  assert.match(dirText, /Fleet 路由名录/);
  assert.match(dirText, /Project A/);
  assert.match(dirText, /统一沙箱工作区/);
  assert.equal(service.readRouterDirectorySection(otherCtx), '');

  // 无归属重任务落入统一沙箱工作区
  const d1 = await service.dispatchFromRouter({ text: '做个临时性能基准测试', useSandbox: true });
  assert.equal(d1.ok, true);
  assert.equal(d1.workspaceName, 'fleet-sandbox');

  // HTTP 路由 smoke：bootstrap/preview & adopt-preview
  const routes = buildRouteTable(service);
  const bpRoute = routes.find((r) => r.path === '/api/superagent-fleet/bootstrap/preview');
  const apRoute = routes.find((r) => r.path === '/api/superagent-fleet/workspaces/adopt-preview');
  assert.ok(bpRoute && apRoute);
  const bpRes = await (await bpRoute.run({})).json();
  assert.equal(bpRes.ok, true);
  assert.equal(bpRes.data.initializedConfirmed, true);

  // 工具 smoke：registerTools 不抛且包含 fleet_dispatch.use_sandbox 与 fleet_memory_dream.episode
  const tools = registerTools({ tools: { register: () => () => {} }, effect: (fn) => fn() }, service);
  const dispatchTool = tools.find((x) => x.name === 'fleet_dispatch');
  assert.ok(dispatchTool.parameters.properties.use_sandbox);
  const dreamTool = tools.find((x) => x.name === 'fleet_memory_dream');
  assert.ok(dreamTool.parameters.properties.episode);
});

test('Dreamer Episodes：双段式冷原片归档、timeline 自动挂链、默认不加载与秘钥拦截', async (t) => {
  const { wsA, service } = await setup(t);
  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'proj-a' });
  await service.initWorkspaceMemory({ workspaceId: 'proj-a', userConfirmed: true });

  // 验证生成的 AGENTS.md 含极薄指针，且 .memory/PROTOCOL.md 含 episodes 冷层与触发协议
  const agentsMd = await readFile(path.join(wsA, 'AGENTS.md'), 'utf8');
  assert.match(agentsMd, /<!-- memory-protocol: v1 -->/);
  assert.match(agentsMd, /\.memory\/PROTOCOL\.md/);
  const protocolMd = await readFile(path.join(wsA, '.memory', 'PROTOCOL.md'), 'utf8');
  assert.match(protocolMd, /\.memory\/episodes\//);
  assert.match(protocolMd, /双段式原片/);

  await execFileAsync('git', ['init'], { cwd: wsA });
  await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: wsA });
  await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: wsA });
  await writeFile(path.join(wsA, 'app.js'), 'console.log(1);\n', 'utf8');
  await execFileAsync('git', ['add', 'app.js'], { cwd: wsA });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: wsA });
  await writeFile(path.join(wsA, 'app.js'), 'console.log(2);\n', 'utf8');

  // 1. 归档双段式 episode 并自动挂链到 timeline.md
  const res = await service.dreamWorkspace({
    workspaceId: 'proj-a',
    summary: 'archive dual repo episode',
    timelineNote: '确立双仓与开源快照机制',
    episode: {
      slug: 'dual-repo-snapshot',
      title: '双仓隔离方案',
      content: '# Episode\n\n## 一、专题结论\n- 单向导出\n\n## 二、原始交锋\n> 用户原话测试\n',
    },
    commitMemory: true,
  });
  assert.equal(res.ok, true);
  assert.equal(res.committed, true);
  assert.match(res.episodeFile, /^\.memory\/episodes\/\d{4}-\d{2}-\d{2}-dual-repo-snapshot\.md$/);

  const timelineText = await readFile(path.join(wsA, '.memory', 'timeline.md'), 'utf8');
  assert.match(timelineText, new RegExp(`确立双仓与开源快照机制 → \\[详见原片\\]\\(${res.episodeFile.replace(/\./g, '\\.')}\\)`));

  const log = await execFileAsync('git', ['log', '-1', '--stat'], { cwd: wsA });
  assert.match(log.stdout, /dual-repo-snapshot\.md/);
  assert.doesNotMatch(log.stdout, /app\.js/);

  // 2. readWorkspaceMemory 默认不加载冷原片，显式 includeEpisodes: true 才按需召回
  const { readWorkspaceMemory } = await import('../../host/workspace-memory.js');
  const hotOnly = await readWorkspaceMemory(wsA);
  assert.equal(hotOnly.episodes.length, 0);
  assert.ok(!hotOnly.files.some((f) => f.name.includes('episodes/')));

  const recalled = await readWorkspaceMemory(wsA, { includeEpisodes: true, query: '用户原话测试' });
  assert.equal(recalled.episodes.length, 1);
  assert.match(recalled.episodes[0].content, /用户原话测试/);

  // 3. 秘钥拦截
  await assert.rejects(
    () => service.dreamWorkspace({
      workspaceId: 'proj-a',
      episode: {
        slug: 'leak-test',
        content: '用户误贴了 sk-1234567890abcdef1234567890abcdef',
      },
    }),
    (err) => err.code === 'SECRET_DETECTED',
  );
});

test('路由名片提取/刷新、密钥防护、新工具路由与 skipAgentsIndex 上下文预算优化', async (t) => {
  const { controlRoot, wsA, wsB, service } = await setup(t);
  // 1. YAML frontmatter + 徽章剥离 + 首段摘要提取
  await writeFile(
    path.join(wsA, 'README.md'),
    '---\ntitle: my Deep Research\n---\n# my Deep Research\n\n![status](https://img.shields.io/badge/v-1.0-blue)\n\n> 专注学术论文追踪、RSS 订阅与自动播客摘要生成的深度研究工具。\n',
    'utf8',
  );
  // 2. package.json 回退与密钥拦截
  await writeFile(path.join(wsB, 'package.json'), JSON.stringify({ name: 'proj-b', description: '轻量本地知识库索引服务' }), 'utf8');

  await service.confirmBootstrap({ userConfirmed: true });
  const adoptA = await service.adoptWorkspace({ workspaceId: 'proj-a' });
  assert.match(adoptA.routingProfile, /专注学术论文追踪/);
  assert.equal(adoptA.profileSource, 'README.md');

  const adoptB = await service.adoptWorkspace({ workspaceId: 'proj-b' });
  assert.equal(adoptB.routingProfile, '轻量本地知识库索引服务');
  assert.equal(adoptB.profileSource, 'package.json');

  // 路由名录立即包含项目名片
  const mainCtx = { agent: { session: { id: 'main-1', header: { cwd: controlRoot } } } };
  assert.match(service.readRouterDirectorySection(mainCtx), /Project A（专注学术论文追踪/);

  // 修改 README 后通过 fleet_workspace_profile_refresh 同步到路由名录
  await writeFile(path.join(wsA, 'README.md'), '# my Deep Research\n\n支持跨语言检索与每日播客汇总的科研工作台。\n', 'utf8');
  const tools = registerTools({ tools: { register: () => () => {} }, effect: (fn) => fn() }, service);
  const byName = Object.fromEntries(tools.map((x) => [x.name, x]));
  const routerExec = { agent: { id: 'router-1' } };
  await service.sessions.create({ cwd: controlRoot });
  const mainSessions = await service.sessions.list();
  const mainSid = mainSessions.find((s) => s.cwd === controlRoot).sessionId;
  const refreshed = await byName.fleet_workspace_profile_refresh.execute({ workspaceId: 'proj-a' }, { agent: { id: mainSid } });
  assert.equal(refreshed.updated, true);
  assert.match(refreshed.description, /跨语言检索与每日播客汇总/);
  assert.match(service.readRouterDirectorySection(mainCtx), /跨语言检索与每日播客汇总/);

  // 含疑似密钥的 README 或手动输入被拒
  await writeFile(path.join(wsA, 'README.md'), '# Bad\n\nToken sk-1234567890abcdef1234567890abcdef inside readme\n', 'utf8');
  await assert.rejects(() => service.refreshWorkspaceProfile({ workspaceId: 'proj-a' }), (e) => e.code === 'SECRET_DETECTED');
  await assert.rejects(() => service.refreshWorkspaceProfile({ workspaceId: 'proj-a', description: 'use ghp_1234567890abcdefghij1234567890' }), (e) => e.code === 'SECRET_DETECTED');

  // skipAgentsIndex：工作区派发不重复塞长 AGENTS.md 正文，保留预算给 .memory/NOW.md
  await service.initWorkspaceMemory({ workspaceId: 'proj-a', userConfirmed: true });
  const longRules = `# Project A\n\n<!-- memory-protocol: v1 -->\n` + Array.from({ length: 40 }, (_, i) => `- 规则条目 ${i + 1}: 保持代码整洁`).join('\n');
  await writeFile(path.join(wsA, 'AGENTS.md'), longRules, 'utf8');
  await writeFile(path.join(wsA, '.memory', 'NOW.md'), '# NOW\n\n- 当前正在推进 RSS 解析优化\n', 'utf8');
  const projABot = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'proj-a').projectBotId;
  const botMeta = await service.home.getBot(projABot);
  const dispatchBody = await service.renderRouterDispatchBody('修复 RSS 解析', [botMeta], {
    targetWorkspaceDshId: 'proj-a',
    targetWorkspacePath: wsA,
  });
  assert.doesNotMatch(dispatchBody, /规则条目 40/, '同仓派发不应重复全文注入长 AGENTS.md');
  assert.match(dispatchBody, /宿主已原生加载/);
  assert.match(dispatchBody, /当前正在推进 RSS 解析优化/);

  // 新路由 smoke
  const routes = buildRouteTable(service);
  for (const p of ['/api/superagent-fleet/workspaces/memory-preview', '/api/superagent-fleet/workspaces/memory-init', '/api/superagent-fleet/workspaces/profile-refresh']) {
    assert.ok(routes.find((r) => r.path === p), `missing route ${p}`);
  }
  assert.ok(routerExec);
});
