// v0.10.0 Phase J1 集成测试：独立个人助理主场、思考模型配置、三分法路由、全景滞后信号与跨区记忆只读下钻。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { FleetHome, ASSISTANT_AGENTS_DOC_VERSION, normalizeAssistantSettings } from '../../host/home.js';
import { assistantAgentsDoc, assistantMemorySeedDocs } from '../../host/templates.js';
import { buildRouterSystemPrompt, parseRouterOutput } from '../../host/llm-router.js';
import { SuperagentFleetService, resolveEffectiveSessionModel } from '../../host/service.js';
import { SessionAdapter } from '../../host/sessions.js';
import { buildToolDefinitions } from '../../host/tools.js';
import { buildRouteTable } from '../../host/routes.js';
import { apply } from '../../index.js';

function makeFakeLlm(responseFactory) {
  const calls = [];
  return {
    calls,
    prepareCall: async ({ provider, model, maxTokens }, _signal, adjust) => {
      const resolvedModel = { provider, model, reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } };
      const config = adjust ? adjust({ provider, model, maxTokens }, resolvedModel) : { provider, model, maxTokens };
      return {
        config,
        async *stream(opts) {
          calls.push(opts);
          const text = typeof responseFactory === 'function' ? await responseFactory(opts) : String(responseFactory);
          yield { type: 'text-delta', text };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  };
}

function createFakeRuntime({ workspaces = [], defaultModel = { provider: 'deepseek', model: 'deepseek-chat' } } = {}) {
  const liveAgents = new Map();
  const selectModelCalls = [];
  const promptCalls = [];
  const sessionList = [];
  let createdSeq = 0;

  const registryList = workspaces.map((w) => ({ ...w, sessionIds: [...(w.sessionIds ?? [])] }));
  const workspaceRegistry = {
    list: () => registryList.map((w) => ({ ...w })),
    get: (id) => registryList.find((w) => w.id === id) ?? null,
    async create(dir, title) {
      const existing = registryList.find((w) => path.resolve(w.path) === path.resolve(dir));
      if (existing) return existing;
      const ws = { id: `ws-${registryList.length + 1}`, path: dir, title: title || path.basename(dir), sessionIds: [] };
      registryList.push(ws);
      return ws;
    },
  };

  const ctx = {
    reflect: {
      get(name) {
        if (name === 'agents') {
          return { get: (id) => liveAgents.get(id) };
        }
        if (name === 'llm') {
          return { async resolveCallConfig(sel) { return sel; } };
        }
        return null;
      },
    },
    sessionController: {
      async list() { return sessionList.map((s) => ({ ...s })); },
      async modelCatalog() {
        return {
          default: defaultModel,
          groups: [
            {
              id: 'deepseek',
              name: 'DeepSeek',
              models: [
                { id: 'deepseek-chat', name: 'DeepSeek Chat' },
                { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
              ],
            },
            {
              id: 'anthropic',
              name: 'Anthropic',
              models: [
                { id: 'claude-opus-4', name: 'Claude Opus 4', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
              ],
            },
          ],
        };
      },
      async create({ workspaceId }) {
        createdSeq += 1;
        const sessionId = `sess-${createdSeq}`;
        const ws = registryList.find((w) => w.id === workspaceId);
        if (ws) ws.sessionIds.push(sessionId);
        sessionList.push({
          sessionId,
          cwd: ws?.path ?? null,
          title: ws?.title ?? 'Session',
          blank: false,
          running: false,
          updatedAt: Date.now(),
        });
        return { sessionId, workspaceId };
      },
      async rename({ sessionId, title }) {
        const s = sessionList.find((x) => x.sessionId === sessionId);
        if (s) s.title = title;
        return { title, seq: 1 };
      },
      async selectModel(req) {
        selectModelCalls.push(req);
        return { selected: { provider: req.provider, model: req.model, ...(req.reasoningEffort ? { reasoningEffort: req.reasoningEffort } : {}) } };
      },
      async prompt(req) {
        promptCalls.push(req);
        return { accepted: true };
      },
      async events() { return { records: [] }; },
      async runtimeOf() { return { runtime: 'idle' }; },
      async get(sessionId) { return sessionList.find((x) => x.sessionId === sessionId) ?? null; },
    },
    workspaceRegistry,
  };

  return { ctx, liveAgents, selectModelCalls, promptCalls, sessionList, registryList, workspaceRegistry };
}

test('v0.10.0 FleetHome ensureAssistantScaffold：初始化薄记忆、不覆盖用户修改、升级自动备份', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-asst-home-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const home = new FleetHome({ root, now: () => new Date('2026-12-12T10:00:00.000Z') });
  await home.ensureSkeleton();
  const s0 = await home.readSettings();
  assert.deepEqual(s0.assistant, {
    model: { mode: 'auto' },
    recall: { includeSandbox: true },
    proactivity: {
      enabled: false,
      quietHours: '23:00-08:00',
      idleMinutes: 25,
      cooldownMinutes: 180,
      nudgeEnabled: true,
      cadence: 'off',
    },
    notifications: {
      browserEnabled: true,
      soundEnabled: true,
      dueReminders: true,
      delegationAlerts: true,
      sessionWaitingAlerts: true,
      sessionDoneAlerts: true,
      webhookUrl: '',
      webhookEvents: ['due', 'delegation', 'waiting'],
    },
  });
  assert.equal(s0.assistantAgentsVersion, null);

  const asstDir = home.effectiveAssistantPath(s0);
  const res1 = await home.ensureAssistantScaffold({
    agentsText: assistantAgentsDoc({ assistantDir: asstDir, controlDir: root }),
    seedDocs: assistantMemorySeedDocs(),
    version: ASSISTANT_AGENTS_DOC_VERSION,
  });
  assert.equal(res1.agentsWritten, true);
  assert.deepEqual(res1.createdDocs.sort(), ['active.md', 'core.md']);
  assert.equal(existsSync(path.join(asstDir, 'AGENTS.md')), true);
  assert.equal(existsSync(path.join(asstDir, 'scratch')), true);

  // 修改 active.md 与 AGENTS.md 并再次调用，不应被覆盖
  const activePath = path.join(asstDir, '.memory', 'active.md');
  await writeFile(activePath, '# Active\n- 主线：v0.13.0 发布\n', 'utf8');
  const res2 = await home.ensureAssistantScaffold({
    agentsText: assistantAgentsDoc({ assistantDir: asstDir, controlDir: root }),
    seedDocs: assistantMemorySeedDocs(),
    version: ASSISTANT_AGENTS_DOC_VERSION,
  });
  assert.equal(res2.agentsWritten, false);
  assert.deepEqual(res2.createdDocs, []);
  assert.match(await readFile(activePath, 'utf8'), /主线：v0\.13\.0 发布/);

  // 若保留官方标题且版本号提升，升级前应写 .bak-upgrade-* 备份
  const res3 = await home.ensureAssistantScaffold({
    agentsText: `${assistantAgentsDoc({ assistantDir: asstDir, controlDir: root })}\n<!-- v2 -->\n`,
    seedDocs: assistantMemorySeedDocs(),
    version: ASSISTANT_AGENTS_DOC_VERSION + 1,
  });
  assert.equal(res3.agentsUpgraded, true);
  assert.ok(res3.backupPath && existsSync(res3.backupPath));
  assert.match(await readFile(path.join(asstDir, 'AGENTS.md'), 'utf8'), /<!-- v2 -->/);

  // 用户改掉首行标题后，即使版本号再升级也不覆写
  await writeFile(path.join(asstDir, 'AGENTS.md'), '# 我的自定义助理规则\n', 'utf8');
  const res4 = await home.ensureAssistantScaffold({
    agentsText: '# Fleet 个人助理行为规则\nnew\n',
    seedDocs: assistantMemorySeedDocs(),
    version: ASSISTANT_AGENTS_DOC_VERSION + 2,
  });
  assert.equal(res4.agentsWritten, false);
  assert.match(await readFile(path.join(asstDir, 'AGENTS.md'), 'utf8'), /我的自定义助理规则/);

  // normalizeAssistantSettings 兜底校验
  const defaultPro = { enabled: false, quietHours: '23:00-08:00', idleMinutes: 25, cooldownMinutes: 180, nudgeEnabled: true, cadence: 'off' };
  const defaultNotif = { browserEnabled: true, soundEnabled: true, dueReminders: true, delegationAlerts: true, sessionWaitingAlerts: true, sessionDoneAlerts: true, webhookUrl: '', webhookEvents: ['due', 'delegation', 'waiting'] };
  assert.deepEqual(normalizeAssistantSettings({ model: { mode: 'profile', profileId: 'missing' } }, []), { model: { mode: 'auto' }, recall: { includeSandbox: true }, proactivity: defaultPro, notifications: defaultNotif });
  assert.deepEqual(normalizeAssistantSettings({ model: { mode: 'dsh' } }, []), { model: { mode: 'dsh' }, recall: { includeSandbox: true }, proactivity: defaultPro, notifications: defaultNotif });
});

test('v0.10.0 resolveEffectiveSessionModel：个人助理 4 种模式与发射台显式覆盖', () => {
  const mr = {
    tieringEnabled: false,
    defaultModel: { mode: 'model', model: { provider: 'deepseek', model: 'deepseek-chat' } },
    profiles: [
      { id: 'quick', name: '轻量', icon: '⚡', provider: 'deepseek', model: 'deepseek-chat', enabled: true },
      { id: 'standard', name: '主力', icon: '🛠️', provider: 'anthropic', model: 'claude-sonnet-4-5', enabled: true },
      { id: 'deep', name: '深度', icon: '🧠', provider: 'anthropic', model: 'claude-opus-4', reasoningEffort: 'high', enabled: true },
    ],
  };

  // 1. auto 放开给路由器档案选型（tieringEnabled=true 且传入 routedProfileId 时走 router-profile）
  const mrAutoOn = { ...mr, tieringEnabled: true };
  const rAutoRouted = resolveEffectiveSessionModel({
    modelRouting: mrAutoOn,
    isAssistant: true,
    assistantSettings: { model: { mode: 'auto' } },
    routedProfileId: 'quick',
  });
  assert.equal(rAutoRouted.source, 'router-profile');
  assert.equal(rAutoRouted.profileId, 'quick');

  // 2. auto 且无路由输入时，preferThinkingFallback 优先 deep → standard；默认则先落入 Fleet 兜底
  const rAutoThink = resolveEffectiveSessionModel({
    modelRouting: mr,
    isAssistant: true,
    assistantSettings: { model: { mode: 'auto' } },
    preferThinkingFallback: true,
  });
  assert.equal(rAutoThink.source, 'assistant-profile');
  assert.equal(rAutoThink.profileId, 'deep');
  assert.equal(rAutoThink.slot.model, 'claude-opus-4');

  // deep 未启用时 preferThinkingFallback 退回 standard
  const mrNoDeep = {
    ...mr,
    profiles: mr.profiles.map((p) => (p.id === 'deep' ? { ...p, enabled: false } : p)),
  };
  const rStd = resolveEffectiveSessionModel({
    modelRouting: mrNoDeep,
    isAssistant: true,
    assistantSettings: { model: { mode: 'auto' } },
    preferThinkingFallback: true,
  });
  assert.equal(rStd.profileId, 'standard');

  // 3. profile 绑定指定档案
  const rProf = resolveEffectiveSessionModel({
    modelRouting: mr,
    isAssistant: true,
    assistantSettings: { model: { mode: 'profile', profileId: 'standard' } },
  });
  assert.equal(rProf.source, 'assistant-profile');
  assert.equal(rProf.profileId, 'standard');

  // 4. model 指定具体模型
  const rModel = resolveEffectiveSessionModel({
    modelRouting: mr,
    isAssistant: true,
    assistantSettings: { model: { mode: 'model', model: { provider: 'openai', model: 'gpt-5', reasoningEffort: 'high' } } },
  });
  assert.equal(rModel.source, 'assistant-model');
  assert.deepEqual(rModel.slot, { provider: 'openai', model: 'gpt-5', reasoningEffort: 'high' });

  // 5. dsh 跟随 DSH 默认
  const rDsh = resolveEffectiveSessionModel({
    modelRouting: mr,
    isAssistant: true,
    assistantSettings: { model: { mode: 'dsh' } },
  });
  assert.equal(rDsh.source, 'dsh-default');
  assert.equal(rDsh.slot, null);

  // 6. 发射台显式手选覆盖个人助理配置
  const rExplicit = resolveEffectiveSessionModel({
    modelRouting: mr,
    isAssistant: true,
    assistantSettings: { model: { mode: 'model', model: { provider: 'openai', model: 'gpt-5' } } },
    explicitModel: { provider: 'deepseek', model: 'deepseek-reasoner' },
  });
  assert.equal(rExplicit.source, 'explicit-model');
  assert.equal(rExplicit.slot.model, 'deepseek-reasoner');
});

test('v0.10.0 llm-router：二元模型兼容旧 A/0/个人助理 token 解析', () => {
  const dir = [{ id: 'ws-alpha', title: 'Alpha', dirName: 'alpha', routingProfile: 'Alpha app' }];

  const prompt = buildRouterSystemPrompt({ directory: dir, includeAssistant: true });
  assert.match(prompt, /0 \| 个人助理 \(assistant\)/);
  assert.doesNotMatch(prompt, /A \| 个人助理/);

  const parsedA = parseRouterOutput('{"target":"A","isPureNav":true,"confidence":0.95,"reason":"全局盘点"}', dir, { includeAssistant: true });
  assert.equal(parsedA.workspaceId, 'assistant');
  assert.equal(parsedA.isPureNav, false, '路由器模型输出不再决定 isPureNav，交由确定性规则判定');

  const parsedZero = parseRouterOutput('{"target":0,"confidence":0.9}', dir);
  assert.equal(parsedZero.workspaceId, 'assistant');

  const parsedZh = parseRouterOutput('{"target":"个人助理","isPureNav":false,"confidence":0.9}', dir, { includeAssistant: true });
  assert.equal(parsedZh.workspaceId, 'assistant');
  assert.equal(parsedZh.isPureNav, false);
});

test('v0.10.0 端到端：个人助理会话启动、空白预设、三分法路由、名录注入与首页动态隔离', async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'fleet-v0100-e2e-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));

  const controlRoot = path.join(scratch, 'control');
  const projDir = path.join(scratch, 'proj-alpha');
  await mkdir(projDir, { recursive: true });

  const rt = createFakeRuntime({
    workspaces: [{ id: 'ws-alpha', path: projDir, title: 'Alpha' }],
  });
  const llm = makeFakeLlm(() => '{"target":"0","profile":2,"isPureNav":false,"confidence":0.93,"reason":"跨项目规划"}');

  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: rt.workspaceRegistry,
    sessions: new SessionAdapter(rt.ctx),
    getLlm: () => llm,
    now: () => new Date('2026-12-12T12:00:00.000Z'),
  });
  await service.bootstrap();

  // 配置深度档案 + 轻量档案 + 个人助理 auto 模式（放开自动选型）
  await service.updateSettings({
    modelRouting: {
      routerEnabled: true,
      routerModel: { provider: 'deepseek', model: 'deepseek-chat' },
      tieringEnabled: true,
      defaultModel: { mode: 'model', model: { provider: 'deepseek', model: 'deepseek-chat' } },
      profiles: [
        { id: 'quick', name: '轻量', icon: '⚡', provider: 'deepseek', model: 'deepseek-chat', whenToUse: '简单问答', enabled: true },
        { id: 'deep', name: '深度', icon: '🧠', provider: 'anthropic', model: 'claude-opus-4', reasoningEffort: 'high', whenToUse: '复杂思考', enabled: true },
      ],
    },
    assistant: { model: { mode: 'auto' } },
  });

  // 1. lockedAssistant: true 在 auto 模式下也会走纯模型档案路由
  const lockedRes = await service.routeIntent({ text: '今天该先做什么', lockedAssistant: true });
  assert.equal(lockedRes.kind, 'assistant');
  assert.equal(lockedRes.workspaceId, 'assistant');
  assert.equal(lockedRes.modelSource, 'router-profile');
  assert.equal(lockedRes.resolvedModel.model, 'claude-opus-4');
  assert.equal(llm.calls.length, 1);

  // 2. 自动路由命中 0 → 返回 assistant + 路由器选出的档案
  const autoRouted = await service.routeIntent({ text: '帮我统筹一下这周该推进哪几个项目' });
  assert.equal(autoRouted.kind, 'assistant');
  assert.equal(autoRouted.workspaceId, 'assistant');
  assert.equal(autoRouted.modelSource, 'router-profile');
  assert.equal(autoRouted.resolvedModel.model, 'claude-opus-4');
  assert.equal(llm.calls.length, 2);

  // 3. launchSession({ useAssistant: true }) 注册助理工作区、初始化 4 层记忆、自动选型并发送消息
  const launched = await service.launchSession({
    useAssistant: true,
    text: '请帮我盘点各项目优先级',
  });
  assert.equal(launched.ok, true);
  assert.equal(launched.mode, 'session');
  assert.equal(launched.isAssistant, true);
  assert.equal(launched.modelSource, 'router-profile');
  assert.equal(launched.model.model, 'claude-opus-4');
  assert.equal(rt.selectModelCalls[0].model, 'claude-opus-4');
  assert.equal(rt.promptCalls[0].content[0].text, '请帮我盘点各项目优先级');

  const asstPath = service.home.effectiveAssistantPath(await service.home.readSettings());
  assert.equal(existsSync(path.join(asstPath, '.memory', 'core.md')), true);
  assert.equal(existsSync(path.join(asstPath, '.memory', 'active.md')), true);

  // 4. 主控台路由名录不注入个人助理，改为极薄必达底牌注入
  assert.equal(service.readRouterDirectorySection({ agent: { session: { id: 'any', header: { cwd: asstPath } } } }), '');
  assert.match(service.readAssistantBriefingSection({ agent: { session: { id: 'any', header: { cwd: asstPath } } } }), /Fleet 个人助理必达底牌/);
  assert.equal(service.readRouterDirectorySection({ agent: { session: { id: 'any', header: { cwd: projDir } } } }), '');
  assert.equal(service.readAssistantBriefingSection({ agent: { session: { id: 'any', header: { cwd: projDir } } } }), '');

  // 5. panelHome：assistant 目录不出现在业务 projects 列表，但助理会话正常出现在 activeSessions 并标记 isAssistant
  const home = await service.panelHome();
  assert.equal(home.projects.some((p) => path.resolve(p.path) === path.resolve(asstPath)), false);
  assert.equal(home.assistantWorkspacePath, asstPath);
  assert.ok(home.assistantWorkspaceId);
  const asstSession = home.activeSessions.find((s) => s.sessionId === launched.sessionId);
  assert.ok(asstSession);
  assert.equal(asstSession.isAssistant, true);
  assert.equal(asstSession.workspaceName, '个人助理');

  // 6. 空白会话自动预设（agent/created）与 POST /sessions/preset-model 对助理目录生效
  const blankSelects = [];
  const blankEvents = [];
  const blankAgent = {
    id: 'blank-asst-1',
    session: {
      id: 'blank-asst-1',
      header: { id: 'blank-asst-1', cwd: asstPath, origin: 'user' },
      snapshotEvents: () => blankEvents,
    },
    model: {
      recordedSelection: () => null,
      select(sel) { blankSelects.push(sel); blankEvents.push({ type: 'model/selection', data: sel }); },
    },
  };
  rt.liveAgents.set('blank-asst-1', blankAgent);
  const createdPreset = await service.handleAgentCreated({ agent: blankAgent, source: 'startup' });
  assert.equal(createdPreset.applied, true);
  assert.equal(createdPreset.model.model, 'deepseek-chat');
  assert.equal(blankSelects[0].model, 'deepseek-chat');

  // 通过 HTTP 路由测试 POST /sessions/preset-model?workspaceId=assistant（改绑具体模型 + force）
  const routes = buildRouteTable(service);
  const settingsPost = routes.find((r) => r.path === '/api/superagent-fleet/settings' && r.method === 'POST');
  const sRes = await settingsPost.run({ assistant: { model: { mode: 'model', model: { provider: 'deepseek', model: 'deepseek-reasoner' } } } });
  assert.equal((await sRes.json()).data.settings.assistant.model.model.model, 'deepseek-reasoner');

  const presetRoute = routes.find((r) => r.path === '/api/superagent-fleet/sessions/preset-model');
  const pRes = await presetRoute.run({ sessionId: 'blank-asst-1', workspaceId: 'assistant' });
  const pJson = await pRes.json();
  assert.equal(pJson.data.applied, true);
  assert.equal(pJson.data.model.model, 'deepseek-reasoner');
});

test('v0.10.0 fleet_panorama(include_git_recent) & fleet_workspace_memory_read 安全下钻与脱敏', async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'fleet-v0100-memread-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));

  const controlRoot = path.join(scratch, 'control');
  const adoptedDir = path.join(scratch, 'repo-adopted');
  const unadoptedDir = path.join(scratch, 'repo-unadopted');
  await mkdir(path.join(adoptedDir, '.memory', 'episodes'), { recursive: true });
  await mkdir(path.join(unadoptedDir, '.memory'), { recursive: true });

  await writeFile(path.join(adoptedDir, 'AGENTS.md'), '# Repo Adopted\n\n## 记忆协议\n', 'utf8');
  const nowFile = path.join(adoptedDir, '.memory', 'NOW.md');
  await writeFile(nowFile, '# NOW\n\n## 当前基线\n- 完成基础模块\n\n## 下一步\n- 推进个人助理\n', 'utf8');
  // 把 NOW.md mtime 调回 2026-12-10，比最近提交 2026-12-12 早 2 天 → 触发 nowStaleAfterCommit
  await utimes(nowFile, new Date('2026-12-10T00:00:00Z'), new Date('2026-12-10T00:00:00Z'));

  await writeFile(path.join(adoptedDir, '.memory', 'decisions.md'), '# Decisions\n- 测试泄露拦截 sk-proj-secret1234567890abcdef\n', 'utf8');
  await writeFile(path.join(adoptedDir, '.memory', 'episodes', '2026-12-11-ep.md'), '# Secret Episode\n', 'utf8');
  await writeFile(path.join(adoptedDir, '.env'), 'SECRET=top-secret-env\n', 'utf8');
  await symlink(path.join(adoptedDir, '.env'), path.join(adoptedDir, '.memory', 'leak-link.md'));
  await writeFile(path.join(unadoptedDir, '.memory', 'NOW.md'), '# Unadopted NOW\n', 'utf8');

  const rt = createFakeRuntime({
    workspaces: [
      { id: 'ws-adopted', path: adoptedDir, title: 'AdoptedRepo' },
      { id: 'ws-unadopted', path: unadoptedDir, title: 'UnadoptedRepo' },
    ],
  });

  const fakeGit = async (args) => {
    const cmd = args[0];
    if (cmd === 'rev-parse' && args[1] === '--show-toplevel') return { code: 0, stdout: `${adoptedDir}\n`, stderr: '' };
    if (cmd === 'rev-parse' && args[1] === '--abbrev-ref') return { code: 0, stdout: 'main\n', stderr: '' };
    if (cmd === 'status') return { code: 0, stdout: ' M src/app.js\n', stderr: '' };
    if (cmd === 'log' && args.includes('-1')) return { code: 0, stdout: '2026-12-12T10:00:00Z\n', stderr: '' };
    if (cmd === 'log') {
      return {
        code: 0,
        stdout: 'abc1234\t2026-12-12T10:00:00Z\tfeat: add sk-proj-secret1234567890abcdef test\ndef5678\t2026-12-11T09:00:00Z\tfix: clean up\n',
        stderr: '',
      };
    }
    return { code: 1, stdout: '', stderr: '' };
  };

  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: rt.workspaceRegistry,
    sessions: new SessionAdapter(rt.ctx),
    pulseGitRunner: fakeGit,
    now: () => new Date('2026-12-12T12:00:00.000Z'),
  });
  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-adopted' });
  await service.pulseRefresh();

  const tools = Object.fromEntries(buildToolDefinitions(service).map((d) => [d.name, d]));
  assert.ok(tools.fleet_workspace_memory_read);

  // 1. fleet_panorama(include_git_recent: true) 返回最近提交（含脱敏）与 nowStaleAfterCommit
  const pan = await tools.fleet_panorama.execute({ include_git_recent: true });
  const proj = pan.projects.find((p) => p.id === 'ws-adopted');
  assert.ok(proj);
  assert.equal(proj.nowStaleAfterCommit, true);
  assert.equal(proj.recentCommits.length, 2);
  assert.doesNotMatch(proj.recentCommits[0].subject, /sk-proj-secret/);
  assert.match(proj.recentCommits[0].subject, /\[REDACTED:key\]/);

  // 2. fleet_workspace_memory_read 列举清单（不展开 episodes 正文，仅计数）
  const listRes = await tools.fleet_workspace_memory_read.execute({ workspaceId: 'ws-adopted' });
  assert.equal(listRes.ok, true);
  assert.equal(listRes.doc, null);
  assert.equal(listRes.episodesCount, 1);
  assert.ok(listRes.files.some((f) => f.name === 'NOW.md'));

  // 3. 读取 decisions.md（自动脱敏）、AGENTS.md 与 git-summary
  const decRes = await tools.fleet_workspace_memory_read.execute({ workspaceId: 'ws-adopted', doc: 'decisions.md' });
  assert.match(decRes.content, /\[REDACTED:key\]/);
  assert.doesNotMatch(decRes.content, /sk-proj-secret/);

  const agentsRes = await tools.fleet_workspace_memory_read.execute({ workspaceId: 'ws-adopted', doc: 'AGENTS.md' });
  assert.equal(agentsRes.doc, 'AGENTS.md');
  assert.match(agentsRes.content, /Repo Adopted/);

  const gitRes = await tools.fleet_workspace_memory_read.execute({ workspaceId: 'ws-adopted', doc: 'git-summary' });
  assert.equal(gitRes.summary.branch, 'main');
  assert.deepEqual(gitRes.summary.dirtyFiles, [' M src/app.js']);

  // 4. 读取个人助理自身记忆
  const asstRead = await tools.fleet_workspace_memory_read.execute({ workspaceId: 'assistant', doc: 'active.md' });
  assert.equal(asstRead.workspaceId, 'assistant');
  assert.match(asstRead.content, /Active/);

  // 5. 权限与安全拒绝：未接管项目、路径穿越、符号链接逃逸
  await assert.rejects(
    () => tools.fleet_workspace_memory_read.execute({ workspaceId: 'ws-unadopted', doc: 'NOW.md' }),
    (err) => err?.code === 'WORKSPACE_NOT_ADOPTED',
  );
  await assert.rejects(
    () => tools.fleet_workspace_memory_read.execute({ workspaceId: 'ws-adopted', doc: '../.env' }),
    (err) => err?.code === 'INVALID_INPUT',
  );
  await assert.rejects(
    () => tools.fleet_workspace_memory_read.execute({ workspaceId: 'ws-adopted', doc: 'leak-link.md' }),
    (err) => err?.code === 'INVALID_INPUT',
  );
});

test('v0.10.0 前端契约：client.js 含个人助理胶囊、模型设置与徽标，且已移除找助理盘点按钮', async () => {
  const client = await readFile(path.resolve('client.js'), 'utf8');
  for (const marker of [
    'fleet-launcher-target-assistant',
    'fleet-setting-assistant-model',
    'headerAssistantBadge',
    'landingRoutedAssistant',
  ]) {
    assert.ok(client.includes(marker), `missing client marker: ${marker}`);
  }
  assert.ok(!client.includes('fleet-open-assistant-btn'), 'v0.13.0 已移除找助理盘点快捷按钮');
});
