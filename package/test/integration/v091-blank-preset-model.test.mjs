// v0.9.1 线 A：空白会话 / 带草稿进框预设默认与工作区模型集成测试。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { SessionAdapter } from '../../host/sessions.js';
import { buildRouteTable } from '../../host/routes.js';
import { apply } from '../../index.js';

function createFakeAgent({
  id = 'sess-1',
  cwd = null,
  origin = 'user',
  isSeeded = false,
  events = [],
  recordedSelection = null,
  failOnSelect = false,
} = {}) {
  const selectCalls = [];
  const log = events.map((e) => ({ ...e }));
  const agent = {
    id,
    session: {
      id,
      header: {
        id,
        ...(cwd !== null ? { cwd } : {}),
        ...(origin !== null ? { origin } : {}),
        ...(isSeeded ? { isSeeded: true } : {}),
      },
      snapshotEvents: () => log,
    },
    model: {
      recordedSelection: () => recordedSelection,
      select(sel) {
        if (failOnSelect) throw new Error('AGENT_SELECT_ERROR');
        selectCalls.push(sel);
        log.push({ type: 'model/selection', data: sel });
      },
    },
  };
  return { agent, selectCalls, log };
}

function createFakeRuntime({ workspaces = [], defaultModel = { provider: 'deepseek', model: 'deepseek-chat' }, failResolve = false } = {}) {
  const liveAgents = new Map();
  const selectModelCalls = [];
  const resolveConfigCalls = [];
  const promptCalls = [];
  let createdSeq = 0;

  const ctx = {
    reflect: {
      get(name) {
        if (name === 'agents') {
          return {
            get: (id) => liveAgents.get(id),
            turnBoundaryOf: (session) => {
              const evs = session.snapshotEvents();
              const hasTurn = evs.some((e) => e.type === 'turn/start');
              return { openTurnStartSeq: null, lastTurn: hasTurn ? 1 : 0 };
            },
          };
        }
        if (name === 'llm') {
          return {
            async resolveCallConfig(sel) {
              resolveConfigCalls.push(sel);
              if (failResolve) throw new Error('RESOLVE_CONFIG_FAILED');
              return sel;
            },
          };
        }
        return null;
      },
    },
    sessionController: {
      async list() { return []; },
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
                { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', reasoning: { efforts: [{ id: 'medium', name: 'Medium' }] } },
                { id: 'claude-opus-4', name: 'Claude Opus 4', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
              ],
            },
          ],
        };
      },
      async create({ workspaceId }) {
        createdSeq += 1;
        const sessionId = `created-sess-${createdSeq}`;
        return { sessionId, workspaceId };
      },
      async rename() { return { title: 't', seq: 1 }; },
      async selectModel(req) {
        selectModelCalls.push(req);
        return { selected: { provider: req.provider, model: req.model, ...(req.reasoningEffort ? { reasoningEffort: req.reasoningEffort } : {}) } };
      },
      async prompt(req) {
        promptCalls.push(req);
        return { accepted: true };
      },
    },
  };

  const sessions = new SessionAdapter(ctx);
  const origSelectModel = sessions.selectModel.bind(sessions);
  sessions.selectModel = async (req) => {
    selectModelCalls.push(req);
    return origSelectModel(req);
  };

  const workspaceRegistry = {
    list: () => workspaces,
    get: (id) => workspaces.find((w) => w.id === id),
    async create(dir, title) {
      const existing = workspaces.find((w) => w.path === dir);
      if (existing) return existing;
      const ws = { id: `ws-${workspaces.length + 1}`, path: dir, title, sessionIds: [] };
      workspaces.push(ws);
      return ws;
    },
  };

  return { ctx, sessions, workspaceRegistry, liveAgents, selectModelCalls, resolveConfigCalls, promptCalls };
}

test('v0.9.1 handleAgentCreated：按 cwd 识别工作区/沙箱/兜底并守住跳过与不抛错边界', async (t) => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'fleet-v091-created-'));
  t.after(async () => rm(tmp, { recursive: true, force: true }));

  const controlRoot = path.join(tmp, 'control');
  const wsCodeDir = path.join(tmp, 'proj-code');
  const wsCleanDir = path.join(tmp, 'proj-clean');
  const unknownDir = path.join(tmp, 'proj-unknown');
  await Promise.all([mkdir(wsCodeDir, { recursive: true }), mkdir(wsCleanDir, { recursive: true }), mkdir(unknownDir, { recursive: true })]);

  const rt = createFakeRuntime({
    workspaces: [
      { id: 'ws-code', path: wsCodeDir, title: 'CodeRepo', sessionIds: [] },
      { id: 'ws-clean', path: wsCleanDir, title: 'CleanRepo', sessionIds: [] },
    ],
  });
  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: rt.workspaceRegistry,
    sessions: rt.sessions,
  });
  await service.bootstrap();
  const sandboxPath = service.home.effectiveSandboxPath(await service.home.readSettings());

  // 初始未设默认兜底且无工作区绑定 → follow-dsh，不写模型
  const dshFake = createFakeAgent({ id: 's-follow', cwd: wsCleanDir });
  const rFollow = await service.handleAgentCreated({ agent: dshFake.agent, source: 'startup' });
  assert.equal(rFollow.applied, false);
  assert.equal(rFollow.reason, 'follow-dsh');
  assert.equal(dshFake.selectCalls.length, 0);

  // 配置工作区固定模型（ws-code）与 Fleet 兜底默认（standard 档案）
  await service.updateSettings({
    modelRouting: {
      tieringEnabled: true,
      defaultModel: { mode: 'profile', profileId: 'standard' },
      profiles: [
        { id: 'standard', name: '日常主力', provider: 'anthropic', model: 'claude-sonnet-4-5', reasoningEffort: 'medium' },
        { id: 'deep', name: '深度攻坚', provider: 'anthropic', model: 'claude-opus-4', reasoningEffort: 'high' },
      ],
      workspaceModels: {
        'ws-code': { mode: 'model', model: { provider: 'deepseek', model: 'deepseek-reasoner' } },
      },
    },
  });

  // 1. startup：按 cwd 命中 ws-code（此时 workspace.attachSession 尚未执行）→ 绑定 workspace-model
  const codeFake = createFakeAgent({ id: 's-code', cwd: wsCodeDir });
  const rCode = await service.handleAgentCreated({ agent: codeFake.agent, source: 'startup' });
  assert.equal(rCode.applied, true);
  assert.equal(rCode.modelSource, 'workspace-model');
  assert.deepEqual(codeFake.selectCalls, [{ provider: 'deepseek', model: 'deepseek-reasoner' }]);

  // 2. resume：空白的 ws-clean 落入 Fleet defaultModel（profile）
  const cleanFake = createFakeAgent({ id: 's-clean', cwd: wsCleanDir });
  const rClean = await service.handleAgentCreated({ agent: cleanFake.agent, source: 'resume' });
  assert.equal(rClean.applied, true);
  assert.equal(rClean.modelSource, 'fleet-default');
  assert.deepEqual(cleanFake.selectCalls, [{ provider: 'anthropic', model: 'claude-sonnet-4-5', reasoningEffort: 'medium' }]);

  // 3. 沙箱目录与未登记目录均走 Fleet defaultModel（也支持 explicit model）
  await service.updateSettings({
    modelRouting: {
      defaultModel: { mode: 'model', model: { provider: 'deepseek', model: 'deepseek-chat' } },
    },
  });
  const sbxFake = createFakeAgent({ id: 's-sbx', cwd: sandboxPath });
  const rSbx = await service.handleAgentCreated({ agent: sbxFake.agent, source: 'startup' });
  assert.equal(rSbx.applied, true);
  assert.equal(rSbx.modelSource, 'fleet-default');
  assert.deepEqual(sbxFake.selectCalls, [{ provider: 'deepseek', model: 'deepseek-chat' }]);

  const unkFake = createFakeAgent({ id: 's-unk', cwd: unknownDir });
  const rUnk = await service.handleAgentCreated({ agent: unkFake.agent, source: 'startup' });
  assert.equal(rUnk.applied, true);
  assert.deepEqual(unkFake.selectCalls, [{ provider: 'deepseek', model: 'deepseek-chat' }]);

  // 4. 跳过边界：subagent / isSeeded(fork) / 非空白(turn/start) / 已有 model/selection
  const subFake = createFakeAgent({ id: 's-sub', cwd: wsCodeDir, origin: 'subagent' });
  assert.equal((await service.handleAgentCreated({ agent: subFake.agent, source: 'startup' })).applied, false);
  assert.equal(subFake.selectCalls.length, 0);

  const forkFake = createFakeAgent({ id: 's-fork', cwd: wsCodeDir, isSeeded: true });
  assert.equal((await service.handleAgentCreated({ agent: forkFake.agent, source: 'startup' })).applied, false);
  assert.equal(forkFake.selectCalls.length, 0);

  const activeFake = createFakeAgent({
    id: 's-active',
    cwd: wsCodeDir,
    events: [{ type: 'turn/start', data: { turn: 1 } }],
  });
  assert.equal((await service.handleAgentCreated({ agent: activeFake.agent, source: 'resume' })).applied, false);
  assert.equal(activeFake.selectCalls.length, 0);

  const selectedFake = createFakeAgent({
    id: 's-selected',
    cwd: wsCodeDir,
    events: [{ type: 'model/selection', data: { provider: 'anthropic', model: 'claude-opus-4' } }],
  });
  const rSel = await service.handleAgentCreated({ agent: selectedFake.agent, source: 'resume' });
  assert.equal(rSel.applied, false);
  assert.equal(rSel.reason, 'already-selected');
  assert.equal(selectedFake.selectCalls.length, 0);

  // 5. 严禁抛错：resolveCallConfig 或 agent.model.select 失败必须吞掉返回 reason:'error'
  const errRuntime = createFakeRuntime({ workspaces: [{ id: 'ws-code', path: wsCodeDir, title: 'CodeRepo', sessionIds: [] }], failResolve: true });
  const errService = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: errRuntime.workspaceRegistry,
    sessions: errRuntime.sessions,
  });
  const boomFake = createFakeAgent({ id: 's-boom', cwd: wsCodeDir, failOnSelect: true });
  const rErr = await errService.handleAgentCreated({ agent: boomFake.agent, source: 'startup' });
  assert.equal(rErr.applied, false);
  assert.equal(rErr.reason, 'error');
});

test('v0.9.1 presetBlankSessionModel 与 /sessions/preset-model：复用空白刷新、保护用户手选与 force 覆盖', async (t) => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'fleet-v091-preset-'));
  t.after(async () => rm(tmp, { recursive: true, force: true }));

  const controlRoot = path.join(tmp, 'control');
  const wsDir = path.join(tmp, 'proj-a');
  await mkdir(wsDir, { recursive: true });

  const rt = createFakeRuntime({
    workspaces: [{ id: 'ws-a', path: wsDir, title: 'ProjA', sessionIds: [] }],
  });
  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: rt.workspaceRegistry,
    sessions: rt.sessions,
  });
  await service.bootstrap();
  await service.updateSettings({
    modelRouting: {
      tieringEnabled: true,
      defaultModel: { mode: 'profile', profileId: 'standard' },
      profiles: [
        { id: 'standard', name: '日常主力', provider: 'anthropic', model: 'claude-sonnet-4-5', reasoningEffort: 'medium' },
        { id: 'deep', name: '深度攻坚', provider: 'anthropic', model: 'claude-opus-4', reasoningEffort: 'high' },
      ],
    },
  });

  // 1. 复用无历史选择的空白会话 → 补齐预设模型
  const blankFresh = createFakeAgent({ id: 'blank-fresh', cwd: wsDir });
  rt.liveAgents.set('blank-fresh', blankFresh.agent);
  const route = buildRouteTable(service).find((r) => r.path === '/api/superagent-fleet/sessions/preset-model');
  assert.ok(route, 'ROUTES 应注册 /api/superagent-fleet/sessions/preset-model');
  const httpRes = await route.run({ sessionId: 'blank-fresh', workspaceId: 'ws-a' });
  const httpBody = await httpRes.json();
  assert.equal(httpBody.ok, true);
  assert.equal(httpBody.data.applied, true);
  assert.equal(httpBody.data.model.model, 'claude-sonnet-4-5');

  // 2. 设置改成 ws-a 固定 deep → 因上次也是 Fleet 预设的，再次复用空白时允许无感刷新
  await service.updateWorkspaceRouting({
    workspaceId: 'ws-a',
    workspaceModel: { mode: 'profile', profileId: 'deep' },
  });
  const rRefresh = await service.presetBlankSessionModel({ sessionId: 'blank-fresh', workspaceId: 'ws-a' });
  assert.equal(rRefresh.applied, true);
  assert.equal(rRefresh.model.model, 'claude-opus-4');

  // 3. 用户在空白页手动改选了模型 → force:false 必须保护不覆盖；force:true 可显式覆盖
  const userPicked = createFakeAgent({
    id: 'blank-user',
    cwd: wsDir,
    events: [{ type: 'model/selection', data: { provider: 'deepseek', model: 'deepseek-chat' } }],
  });
  rt.liveAgents.set('blank-user', userPicked.agent);
  const rGuard = await service.presetBlankSessionModel({ sessionId: 'blank-user', workspaceId: 'ws-a' });
  assert.equal(rGuard.applied, false);
  assert.equal(rGuard.reason, 'user-selected');
  assert.equal(userPicked.selectCalls.length, 0);

  const rForced = await service.presetBlankSessionModel({
    sessionId: 'blank-user',
    workspaceId: 'ws-a',
    model: { provider: 'anthropic', model: 'claude-sonnet-4-5', reasoningEffort: 'medium' },
    force: true,
  });
  assert.equal(rForced.applied, true);
  assert.equal(rForced.model.model, 'claude-sonnet-4-5');

  // 4. 非空白会话（已有 turn/start）绝不改模型
  const active = createFakeAgent({
    id: 'active-1',
    cwd: wsDir,
    events: [{ type: 'turn/start', data: { turn: 1 } }],
  });
  rt.liveAgents.set('active-1', active.agent);
  const rActive = await service.presetBlankSessionModel({ sessionId: 'active-1', workspaceId: 'ws-a', force: true });
  assert.equal(rActive.applied, false);
  assert.equal(rActive.reason, 'not-blank');
});

test('v0.9.1 launchSession 回归：blank 载荷带模型线索，且不被 agent/created 预设与 sameAsDefault 误跳过', async (t) => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'fleet-v091-launch-'));
  t.after(async () => rm(tmp, { recursive: true, force: true }));

  const controlRoot = path.join(tmp, 'control');
  const wsDir = path.join(tmp, 'proj-b');
  await mkdir(wsDir, { recursive: true });

  const rt = createFakeRuntime({
    workspaces: [{ id: 'ws-b', path: wsDir, title: 'ProjB', sessionIds: [] }],
    defaultModel: { provider: 'deepseek', model: 'deepseek-chat' },
  });
  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: rt.workspaceRegistry,
    sessions: rt.sessions,
  });
  await service.bootstrap();
  await service.updateSettings({
    modelRouting: {
      tieringEnabled: true,
      defaultModel: { mode: 'profile', profileId: 'deep' },
      profiles: [
        { id: 'quick', name: '轻量速答', provider: 'deepseek', model: 'deepseek-chat' },
        { id: 'deep', name: '深度攻坚', provider: 'anthropic', model: 'claude-opus-4', reasoningEffort: 'high' },
      ],
    },
  });

  // 1. draftOnly 返回 blank 时附带 model / profileId / modelSource
  const draftRes = await service.launchSession({
    workspaceId: 'ws-b',
    text: '整理一下待办',
    draftOnly: true,
    profileId: 'quick',
  });
  assert.equal(draftRes.mode, 'blank');
  assert.equal(draftRes.profileId, 'quick');
  assert.equal(draftRes.modelSource, 'explicit-profile');
  assert.deepEqual(draftRes.model, { provider: 'deepseek', model: 'deepseek-chat' });

  // 2. 模拟真实 DSH create 时同步触发 agent/created 预设了 deep(claude-opus-4)
  const origCreate = rt.sessions.create.bind(rt.sessions);
  rt.sessions.create = async (req) => {
    const created = await origCreate(req);
    const fake = createFakeAgent({ id: created.sessionId, cwd: wsDir });
    rt.liveAgents.set(created.sessionId, fake.agent);
    await service.handleAgentCreated({ agent: fake.agent, source: 'startup' });
    return created;
  };

  // 2a. launchSession 显式选 quick（恰好等于 catalog.default），因已被预设为 deep，绝不能被 sameAsDefault 跳过
  rt.selectModelCalls.length = 0;
  const rOverrideToDefault = await service.launchSession({
    workspaceId: 'ws-b',
    text: '快问一句',
    profileId: 'quick',
  });
  assert.equal(rOverrideToDefault.mode, 'session');
  assert.equal(rt.selectModelCalls.length, 1);
  assert.equal(rt.selectModelCalls[0].model, 'deepseek-chat');

  // 2b. launchSession 最终也落回 deep（与 agent/created 相同），跳过重复 selectModel
  rt.selectModelCalls.length = 0;
  const rSameAsPreset = await service.launchSession({
    workspaceId: 'ws-b',
    text: '深度重构',
    profileId: 'deep',
  });
  assert.equal(rSameAsPreset.mode, 'session');
  assert.equal(rt.selectModelCalls.length, 0);
  assert.deepEqual(rSameAsPreset.model, { provider: 'anthropic', model: 'claude-opus-4', reasoningEffort: 'high' });
});

test('v0.9.1 入口与前端契约：index.js 监听 agent/created 且 client.js 在空白跳转时同步预设模型', async (t) => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'fleet-v091-wiring-'));
  t.after(async () => rm(tmp, { recursive: true, force: true }));

  const listeners = new Map();
  const fakeCtx = {
    commands: { register: () => () => {} },
    connection: { fetch: { register: () => () => {} } },
    tools: { register: () => () => {} },
    systemPrompt: { context: () => () => {} },
    effect: (fn) => fn(),
    on(name, cb) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(cb);
      return () => {};
    },
  };
  apply(fakeCtx, { controlRoot: path.join(tmp, 'control') });
  assert.equal(listeners.get('agent/created')?.length, 1, 'index.js 应注册 agent/created 监听器');
  const ret = await listeners.get('agent/created')[0]({ agent: null, source: 'startup' });
  assert.equal(ret, undefined, 'serial 监听器应显式返回 undefined 且绝不抛错');

  const clientSrc = await readFile(path.join(import.meta.dirname, '..', '..', 'client.js'), 'utf8');
  assert.match(clientSrc, /ui\.connectWorkspace/);
  assert.match(clientSrc, /sessions\/preset-model/);
  assert.match(clientSrc, /blankModelHintFromResult/);
});
