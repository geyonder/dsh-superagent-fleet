// v0.9.0 阶段 A：可扩展模型档案、Fleet 全局兜底默认、解耦纯模型路由与可视化前端回归测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_MODEL_PROFILES,
  normalizeModelRouting,
} from '../../host/home.js';
import {
  buildRouterSystemPrompt,
  parseRouterOutput,
} from '../../host/llm-router.js';
import {
  SuperagentFleetService,
  resolveEffectiveSessionModel,
} from '../../host/service.js';

const FIXED = new Date('2026-12-10T10:00:00Z');

function makeFakeRegistry(entries) {
  return {
    async create(p, title) {
      const found = entries.find((e) => e.path === p);
      if (found) return found;
      const ws = { id: `ws-gen-${entries.length + 1}`, path: p, title: title ?? '', sessionIds: [] };
      entries.push(ws);
      return ws;
    },
    get(id) { return entries.find((e) => e.id === id); },
    list() { return entries.slice(); },
    async resolveByPath(p) { return entries.find((e) => e.path === p) ?? undefined; },
  };
}

function makeFakeSessions(pathFor) {
  const calls = { created: [], prompts: [], selectModel: [], sequence: [] };
  let seq = 0;
  return {
    calls,
    async list() { return []; },
    async get() { return null; },
    async create(request) {
      calls.sequence.push('create');
      const sessionId = request.sessionId ?? `session-${String(++seq).padStart(3, '0')}`;
      calls.created.push({ sessionId, ...request, cwd: request.cwd ?? pathFor(request.workspaceId) });
      return { sessionId, agentPreset: null };
    },
    async rename({ title }) { return { title, seq: 1 }; },
    async modelCatalog() {
      return {
        default: { provider: 'dsh-last', model: 'random-last-used-model' },
        routableProviders: ['anthropic', 'google', 'deepseek'],
        groups: [
          {
            provider: 'anthropic',
            name: 'Anthropic',
            models: [
              { model: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', efforts: ['low', 'medium', 'high'] },
              { model: 'claude-opus-4', name: 'Claude Opus 4', efforts: ['medium', 'high'] },
            ],
          },
          {
            provider: 'google',
            name: 'Google',
            models: [
              { model: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', efforts: [] },
              { model: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', efforts: ['low', 'high'] },
            ],
          },
          {
            provider: 'deepseek',
            name: 'DeepSeek',
            models: [
              { model: 'deepseek-chat', name: 'DeepSeek Chat', efforts: [] },
            ],
          },
        ],
        failures: [],
      };
    },
    async selectModel(req) {
      calls.sequence.push('selectModel');
      calls.selectModel.push(req);
      return {
        selected: {
          provider: req.provider,
          model: req.model,
          ...(req.reasoningEffort ? { reasoningEffort: req.reasoningEffort } : {}),
        },
        scope: 'session',
      };
    },
    async prompt(req) {
      calls.sequence.push('prompt');
      calls.prompts.push(req);
      return {};
    },
    async runtimeOf(sessionId) {
      return { sessionId, exists: true, running: false, active: true, pendingInput: [], runtime: 'idle' };
    },
    async events() { return { records: [], hasMore: false }; },
  };
}

function makeFakeLlm(responder) {
  const seenPrompts = [];
  return {
    seenPrompts,
    async prepareCall(req) {
      return {
        config: { provider: req.provider, model: req.model },
        async *stream(opts) {
          const text = opts.messages?.[0]?.content?.[0]?.text ?? '';
          seenPrompts.push({ system: opts.system ?? '', text });
          const out = typeof responder === 'function' ? responder(text, opts.system ?? '') : responder;
          if (out instanceof Error) throw out;
          yield { type: 'text-delta', index: 0, text: typeof out === 'string' ? out : JSON.stringify(out) };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  };
}

test('v0.9.0 normalizeModelRouting：默认 4 核心档案、旧 tiers/workspaceTiers 无损迁移与 fallbacks 预留', () => {
  // 1. 空配置自动生成 4 个默认核心档案（未绑模型）且 defaultModel 为 dsh
  const empty = normalizeModelRouting({});
  assert.equal(empty.profiles.length, DEFAULT_MODEL_PROFILES.length);
  assert.deepEqual(empty.profiles.map((p) => p.id), ['quick', 'standard', 'deep', 'writing']);
  assert.equal(empty.defaultModel.mode, 'dsh');
  assert.equal(empty.tieringEnabled, false);
  for (const p of empty.profiles) {
    assert.deepEqual(p.fallbacks, []);
  }

  // 2. 旧版仅含 tiers + workspaceTiers 的配置无损迁移
  const migrated = normalizeModelRouting({
    tiers: {
      fast: { provider: 'google', model: 'gemini-2.5-flash' },
      standard: { provider: 'anthropic', model: 'claude-sonnet-4-5', reasoningEffort: 'medium' },
      deep: { provider: 'anthropic', model: 'claude-opus-4', reasoningEffort: 'high' },
    },
    workspaceTiers: { 'ws-a': 'deep' },
  });
  assert.equal(migrated.tieringEnabled, true);
  assert.equal(migrated.profiles.find((p) => p.id === 'quick')?.model, 'gemini-2.5-flash');
  assert.equal(migrated.profiles.find((p) => p.id === 'standard')?.reasoningEffort, 'medium');
  assert.equal(migrated.profiles.find((p) => p.id === 'deep')?.model, 'claude-opus-4');
  assert.deepEqual(migrated.workspaceModels['ws-a'], { mode: 'profile', profileId: 'deep' });
  assert.equal(migrated.workspaceTiers['ws-a'], 'deep');

  // 3. 新版 profiles 保留自定义字段与阶段 C fallbacks 预留
  const custom = normalizeModelRouting({
    profiles: [
      {
        id: 'frontend',
        name: '前端与视觉',
        icon: '🎨',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        reasoningEffort: 'low',
        whenToUse: 'UI 与 CSS 布局',
        fallbacks: [{ provider: 'google', model: 'gemini-2.5-pro' }],
      },
    ],
    defaultModel: { mode: 'profile', profileId: 'frontend' },
  });
  assert.equal(custom.profiles.length, 1);
  assert.deepEqual(custom.profiles[0].fallbacks, [{ provider: 'google', model: 'gemini-2.5-pro' }]);
  assert.deepEqual(custom.defaultModel, { mode: 'profile', profileId: 'frontend' });
});

test('v0.9.0 resolveEffectiveSessionModel：四级确定性优先级链与关闭自动选型时兜底仍生效', () => {
  const mr = normalizeModelRouting({
    tieringEnabled: true,
    profiles: [
      { id: 'quick', name: '轻量速答', icon: '⚡', provider: 'google', model: 'gemini-2.5-flash', whenToUse: '快问' },
      { id: 'standard', name: '日常主力', icon: '🛠️', provider: 'anthropic', model: 'claude-sonnet-4-5', reasoningEffort: 'medium', whenToUse: '编码' },
      { id: 'deep', name: '深度攻坚', icon: '🧠', provider: 'anthropic', model: 'claude-opus-4', reasoningEffort: 'high', whenToUse: '架构' },
      { id: 'writing', name: '写作与调研', icon: '📝', provider: 'google', model: 'gemini-2.5-pro', whenToUse: '长文写作' },
    ],
    defaultModel: { mode: 'profile', profileId: 'standard' },
    workspaceModels: {
      'ws-docs': { mode: 'profile', profileId: 'writing' },
      'ws-local': { mode: 'model', model: { provider: 'ollama', model: 'qwen3-coder' } },
    },
  });

  // L1 发射台手选具体模型胜过一切
  const r1 = resolveEffectiveSessionModel({
    modelRouting: mr,
    targetWorkspaceId: 'ws-local',
    explicitModel: { provider: 'deepseek', model: 'deepseek-chat' },
    explicitProfileId: 'deep',
    routedProfileId: 'quick',
  });
  assert.equal(r1.source, 'explicit-model');
  assert.equal(r1.slot.model, 'deepseek-chat');

  // L2 发射台手选档案胜过工作区固定与路由器
  const r2 = resolveEffectiveSessionModel({
    modelRouting: mr,
    targetWorkspaceId: 'ws-docs',
    explicitProfileId: 'deep',
    routedProfileId: 'quick',
  });
  assert.equal(r2.source, 'explicit-profile');
  assert.equal(r2.profileId, 'deep');
  assert.equal(r2.slot.model, 'claude-opus-4');

  // L3 工作区固定具体模型与固定档案胜过路由器
  const r3a = resolveEffectiveSessionModel({ modelRouting: mr, targetWorkspaceId: 'ws-local', routedProfileId: 'quick' });
  assert.equal(r3a.source, 'workspace-model');
  assert.equal(r3a.slot.model, 'qwen3-coder');

  const r3b = resolveEffectiveSessionModel({ modelRouting: mr, targetWorkspaceId: 'ws-docs', routedProfileId: 'quick' });
  assert.equal(r3b.source, 'workspace-profile');
  assert.equal(r3b.profileId, 'writing');
  assert.equal(r3b.slot.model, 'gemini-2.5-pro');

  // L4 路由器智能匹配
  const r4 = resolveEffectiveSessionModel({ modelRouting: mr, targetWorkspaceId: 'ws-other', routedProfileId: 'quick' });
  assert.equal(r4.source, 'router-profile');
  assert.equal(r4.slot.model, 'gemini-2.5-flash');

  // L5 未命中时落入 Fleet 全局兜底默认（绝不回退 DSH 随机上一模型）
  const r5 = resolveEffectiveSessionModel({ modelRouting: mr, targetWorkspaceId: 'ws-other' });
  assert.equal(r5.source, 'fleet-default');
  assert.equal(r5.profileId, 'standard');
  assert.equal(r5.slot.model, 'claude-sonnet-4-5');

  // 关闭 tieringEnabled 时：忽略路由器匹配，但 Fleet 全局兜底、工作区固定具体模型、手选模型依然确定生效
  const mrOff = { ...mr, tieringEnabled: false };
  const rOffDefault = resolveEffectiveSessionModel({ modelRouting: mrOff, targetWorkspaceId: 'ws-other', routedProfileId: 'deep' });
  assert.equal(rOffDefault.source, 'fleet-default');
  assert.equal(rOffDefault.slot.model, 'claude-sonnet-4-5');

  const rOffWsModel = resolveEffectiveSessionModel({ modelRouting: mrOff, targetWorkspaceId: 'ws-local' });
  assert.equal(rOffWsModel.source, 'workspace-model');
  assert.equal(rOffWsModel.slot.model, 'qwen3-coder');
});

test('v0.9.0 buildRouterSystemPrompt & parseRouterOutput：完整档案模式与纯模型锁定模式', () => {
  const dir = [{ id: 'ws-app', title: 'my-app', dirName: 'my-app', routingProfile: '主业务应用' }];
  const profiles = [
    { id: 'quick', name: '轻量速答', whenToUse: '简单问答' },
    { id: 'frontend', name: '前端与视觉', whenToUse: 'UI 与 CSS' },
    { id: 'deep', name: '深度攻坚', whenToUse: '架构设计' },
  ];

  // 完整模式含工作区名录与模型档案清单
  const fullPrompt = buildRouterSystemPrompt({ directory: dir, profiles, includeProfiles: true });
  assert.match(fullPrompt, /\[工作区名录\]/);
  assert.match(fullPrompt, /\[模型档案清单\]/);
  assert.match(fullPrompt, /2 \| 前端与视觉 \| UI 与 CSS/);

  const parsedFull = parseRouterOutput('{"target":1,"profile":2,"isPureNav":false,"confidence":0.92,"reason":"UI改版"}', dir, { profiles });
  assert.equal(parsedFull.workspaceId, 'ws-app');
  assert.equal(parsedFull.profileId, 'frontend');

  // 锁定工作区纯模型模式：不放工作区名录，只选 profile
  const lockedPrompt = buildRouterSystemPrompt({ directory: dir, profiles, includeProfiles: true, workspaceLocked: true });
  assert.doesNotMatch(lockedPrompt, /\[工作区名录\]/);
  assert.match(lockedPrompt, /\[模型档案清单\]/);

  const parsedLockedNum = parseRouterOutput('{"profile":3,"confidence":0.88,"reason":"复杂架构"}', [], { profiles, workspaceLocked: true });
  assert.equal(parsedLockedNum.profileId, 'deep');
  assert.equal(parsedLockedNum.tier, 'deep');

  const parsedLockedName = parseRouterOutput('{"profile":"前端与视觉","confidence":0.9}', [], { profiles, workspaceLocked: true });
  assert.equal(parsedLockedName.profileId, 'frontend');

  assert.equal(parseRouterOutput('{"profile":99}', [], { profiles, workspaceLocked: true }), null);
});

test('v0.9.0 端到端：锁定工作区纯模型路由、工作区固定具体模型、纠偏日志与兜底模型防盲盒', async (t) => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-v090-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wsCode = path.join(scratch, 'app-repo');
  const wsPrivate = path.join(scratch, 'private-notes');
  await mkdir(wsCode, { recursive: true });
  await mkdir(wsPrivate, { recursive: true });

  const entries = [
    { id: 'ws-code', path: wsCode, title: 'app-repo', sessionIds: [] },
    { id: 'ws-private', path: wsPrivate, title: 'private-notes', sessionIds: [] },
  ];
  const registry = makeFakeRegistry(entries);
  const sessions = makeFakeSessions((id) => entries.find((e) => e.id === id)?.path ?? scratch);
  const fakeLlm = makeFakeLlm((text, sys) => {
    if (!sys.includes('[工作区名录]')) {
      // 纯模型路由模式
      if (/架构|并发|死锁/.test(text)) return { profile: 3, confidence: 0.94, reason: '架构排查' };
      if (/写作|博客|文章/.test(text)) return { profile: 4, confidence: 0.91, reason: '写作任务' };
      return { profile: 1, confidence: 0.85, reason: '轻量任务' };
    }
    if (/报错/.test(text)) return new Error('UPSTREAM_503');
    return { target: 1, profile: 4, isPureNav: false, confidence: 0.9, reason: '命中写作' };
  });

  const service = new SuperagentFleetService({
    controlRoot: path.join(scratch, 'fleet-home'),
    workspaceRegistry: registry,
    sessions,
    getLlm: () => fakeLlm,
    now: () => FIXED,
  });
  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-code' });
  await service.adoptWorkspace({ workspaceId: 'ws-private' });

  await service.updateSettings({
    modelRouting: {
      routerEnabled: true,
      routerModel: { provider: 'google', model: 'gemini-2.5-flash' },
      tieringEnabled: true,
      defaultModel: { mode: 'profile', profileId: 'standard' },
      profiles: [
        { id: 'quick', name: '轻量速答', icon: '⚡', provider: 'google', model: 'gemini-2.5-flash', whenToUse: '快问' },
        { id: 'standard', name: '日常主力', icon: '🛠️', provider: 'anthropic', model: 'claude-sonnet-4-5', reasoningEffort: 'medium', whenToUse: '编码' },
        { id: 'deep', name: '深度攻坚', icon: '🧠', provider: 'anthropic', model: 'claude-opus-4', reasoningEffort: 'high', whenToUse: '架构排查' },
        { id: 'writing', name: '写作与调研', icon: '📝', provider: 'google', model: 'gemini-2.5-pro', whenToUse: '写博客文档' },
      ],
    },
  });

  // 1. 工作区直接绑定具体模型（updateWorkspaceRouting 新参数 workspaceModel）
  const wsUpd = await service.updateWorkspaceRouting({
    workspaceId: 'ws-private',
    workspaceModel: { mode: 'model', model: { provider: 'deepseek', model: 'deepseek-chat' } },
  });
  assert.deepEqual(wsUpd.workspaceModel, { mode: 'model', model: { provider: 'deepseek', model: 'deepseek-chat' } });

  // 锁定 ws-private 做预览：0ms 直接返回固定模型，不调 LLM
  const callCountBefore = fakeLlm.seenPrompts.length;
  const fixedPrev = await service.routeIntent({ text: '帮我分析一下架构和并发死锁问题', lockedWorkspaceId: 'ws-private' });
  assert.equal(fakeLlm.seenPrompts.length, callCountBefore, '固定模型工作区不应浪费 LLM 路由调用');
  assert.equal(fixedPrev.modelSource, 'workspace-model');
  assert.equal(fixedPrev.resolvedModel.model, 'deepseek-chat');

  // 2. 锁定 ws-code（未固定模型）发起任务 → 走纯模型路由（Prompt 不带工作区名录），自动选到 deep(Opus high)
  sessions.calls.selectModel.length = 0;
  const lockedLaunch = await service.launchSession({
    workspaceId: 'ws-code',
    text: '帮我排查这个服务的并发死锁和架构问题',
  });
  assert.equal(lockedLaunch.mode, 'session');
  assert.equal(lockedLaunch.profileId, 'deep');
  assert.equal(lockedLaunch.modelSource, 'router-profile');
  assert.deepEqual(lockedLaunch.model, { provider: 'anthropic', model: 'claude-opus-4', reasoningEffort: 'high' });
  assert.equal(sessions.calls.selectModel.length, 1);
  assert.doesNotMatch(fakeLlm.seenPrompts.at(-1).system, /\[工作区名录\]/);

  // 3. 路由器上游故障降级时：仍然 100% 落入 Fleet 兜底默认（claude-sonnet-4-5 medium），绝不继承 DSH 随机上一模型
  sessions.calls.selectModel.length = 0;
  const degradedLaunch = await service.launchSession({ text: '这里触发一个上游报错看兜底' });
  assert.equal(degradedLaunch.routerDegraded, true);
  assert.equal(degradedLaunch.modelSource, 'fleet-default');
  assert.equal(degradedLaunch.profileId, 'standard');
  assert.deepEqual(degradedLaunch.model, { provider: 'anthropic', model: 'claude-sonnet-4-5', reasoningEffort: 'medium' });
  assert.equal(sessions.calls.selectModel.length, 1);

  // 4. 发射台手动把推荐的 writing 改为 quick，记录 profileId 纠偏
  const overrideLaunch = await service.launchSession({
    workspaceId: 'ws-code',
    text: '帮我把这段说明润色写成一篇短文章',
    profileId: 'quick',
    routeSuggestion: { workspaceId: 'ws-code', profileId: 'writing' },
  });
  assert.equal(overrideLaunch.profileId, 'quick');
  assert.equal(overrideLaunch.modelSource, 'explicit-profile');
  assert.equal(overrideLaunch.model.model, 'gemini-2.5-flash');
  const logRaw = await readFile(path.join(service.controlRoot, 'routing', 'route-log.jsonl'), 'utf8');
  assert.match(logRaw, /"profileId":"quick"/);
  assert.match(logRaw, /"corrected":true/);

  // 5. panelHome 暴露 modelCatalog 供发射台可搜索选择器使用
  const home = await service.panelHome();
  assert.ok(home.modelCatalog?.groups?.length >= 3);
  assert.equal(home.modelRouting.profiles.length, 4);
});

test('v0.9.0 前端可视化契约：14 项预填模板、可搜索选择器、档案画廊与发射台明牌浮层齐全', async () => {
  const client = await readFile(new URL('../../client.js', import.meta.url), 'utf8');
  const en = JSON.parse(await readFile(new URL('../../locale/en.json', import.meta.url), 'utf8'));
  const zh = JSON.parse(await readFile(new URL('../../locale/zh.json', import.meta.url), 'utf8'));

  for (const marker of [
    'openModalStack',
    'function ModelPickerModal',
    'function ModelPickerTrigger',
    'function ProfileEditorModal',
    'fleet-model-picker-modal',
    'fleet-profile-gallery',
    'fleet-profile-add',
    'fleet-profile-editor-modal',
    'fleet-setting-default-model',
    'fleet-launcher-model-popover',
    'fleet-launcher-pick-any-model',
  ]) {
    assert.ok(client.includes(marker), `missing UI marker: ${marker}`);
  }

  // 校验全部 14 项预填模板 ID 及双语名称/描述齐全
  const tplIds = [
    'quick', 'standard', 'deep', 'writing',
    'frontend', 'review', 'devops', 'sql-data',
    'long-context', 'translation', 'brainstorm',
    'vision', 'privacy', 'economy',
  ];
  for (const id of tplIds) {
    assert.ok(client.includes(`id: '${id}'`), `missing template id: ${id}`);
  }
  const tplKeyPrefixes = [
    'Quick', 'Standard', 'Deep', 'Writing',
    'Frontend', 'Review', 'Devops', 'Data',
    'LongCtx', 'Translate', 'Brainstorm',
    'Vision', 'Privacy', 'Economy',
  ];
  for (const pfx of tplKeyPrefixes) {
    assert.ok(en[`profileTpl${pfx}Name`] && en[`profileTpl${pfx}Desc`], `missing en template key: ${pfx}`);
    assert.ok(zh[`profileTpl${pfx}Name`] && zh[`profileTpl${pfx}Desc`], `missing zh template key: ${pfx}`);
  }
});

test('v0.9.0 评审回归：长 ID 去重不死循环、解绑档案不复活旧 tiers、preRouted 隔离、fleet_jump profile_id', async (t) => {
  const { normalizeModelProfiles } = await import('../../host/home.js');
  const { buildToolDefinitions } = await import('../../host/tools.js');

  // 1. 超过 28 字符的冲突 ID 去重正常收敛且 <= 32 字符
  const longId = 'very-long-profile-identifier-exceeding-28';
  const deduped = normalizeModelProfiles([
    { id: longId, name: 'A' },
    { id: longId, name: 'B' },
    { id: longId, name: 'C' },
  ]);
  assert.equal(deduped.length, 3);
  assert.equal(new Set(deduped.map((p) => p.id)).size, 3);
  for (const p of deduped) {
    assert.ok(p.id.length <= 32, `id too long: ${p.id}`);
  }

  // 2. 显式传入 profiles 且解绑 quick 模型时，不得从旧 tiers.fast 复活
  const cleared = normalizeModelRouting({
    profiles: [
      { id: 'quick', name: '轻量速答', provider: null, model: null },
      { id: 'standard', name: '日常主力', provider: 'anthropic', model: 'claude-sonnet-4-5' },
    ],
    tiers: {
      fast: { provider: 'google', model: 'gemini-2.5-flash' },
      standard: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
      deep: null,
    },
  });
  assert.equal(cleared.tiers.fast, null);

  // 3. launchSession preRouted 携带非 router-profile 来源时不被当成 router-profile，且 fleet_jump 支持 profile_id
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-v090-fix-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wsApp = path.join(scratch, 'app');
  await mkdir(wsApp, { recursive: true });
  const entries = [{ id: 'ws-app', path: wsApp, title: 'app', sessionIds: [] }];
  const registry = makeFakeRegistry(entries);
  const sessions = makeFakeSessions((id) => entries.find((e) => e.id === id)?.path ?? scratch);
  const service = new SuperagentFleetService({
    controlRoot: path.join(scratch, 'fleet-home'),
    workspaceRegistry: registry,
    sessions,
    now: () => FIXED,
  });
  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-app' });
  await service.updateSettings({
    modelRouting: {
      routerEnabled: true,
      tieringEnabled: true,
      defaultModel: { mode: 'profile', profileId: 'standard' },
      profiles: [
        { id: 'quick', name: '轻量速答', provider: 'google', model: 'gemini-2.5-flash', whenToUse: '快问' },
        { id: 'standard', name: '日常主力', provider: 'anthropic', model: 'claude-sonnet-4-5', whenToUse: '主力' },
      ],
    },
  });

  const nonRouterPre = await service.launchSession({
    workspaceId: 'ws-app',
    text: '普通问题',
    preRouted: { source: 'llm', modelSource: 'fleet-default', profileId: 'standard' },
  });
  assert.equal(nonRouterPre.modelSource, 'fleet-default');

  const jumpTool = buildToolDefinitions(service).find((tool) => tool.name === 'fleet_jump');
  assert.ok(jumpTool.parameters.properties.profile_id, 'fleet_jump should expose profile_id');
  const jumpRes = await jumpTool.execute(
    { workspaceId: 'ws-app', text: '用快模型试一下', profile_id: 'quick' },
    { agent: { id: 'origin-1' } },
  );
  assert.equal(jumpRes.profileId, 'quick');
  assert.equal(jumpRes.modelSource, 'explicit-profile');
});
