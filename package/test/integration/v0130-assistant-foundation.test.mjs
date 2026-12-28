// v0.13.0 第一阶段集成测试：二元模型（具体项目 vs 个人助理）、scratch/ 隔离、
// 模型档案放开自动选型、4 层个人记忆无损迁移与原子读写/取代/归档/全链路遗忘、极薄必达底牌与 UI 契约。

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os, { tmpdir } from 'node:os';
import path from 'node:path';

import { SuperagentFleetService, resolveEffectiveSessionModel } from '../../host/service.js';
import { SessionAdapter } from '../../host/sessions.js';
import { buildToolDefinitions } from '../../host/tools.js';
import { buildRouteTable } from '../../host/routes.js';
import { ASSISTANT_AGENTS_DOC_VERSION, AGENTS_DOC_VERSION } from '../../host/home.js';
import { ASSISTANT_SEED_MARKER } from '../../host/templates.js';
import { ASSISTANT_BRIEFING_MAX_CHARS, migrateLegacyAssistantMemoryIfNeeded } from '../../host/assistant-memory.js';
import { createFakeSessionSearch, createFakeWorkspaceRegistry } from '../helpers/dsh040-fakes.mjs';

function createFakeLlm(responder) {
  const calls = [];
  return {
    calls,
    async prepareCall(req) {
      return {
        config: { provider: req.provider, model: req.model },
        async *stream(opts) {
          const text = opts.messages?.[0]?.content?.[0]?.text ?? '';
          calls.push({ system: opts.system ?? '', text });
          const out = typeof responder === 'function' ? responder(text, opts.system ?? '') : responder;
          yield { type: 'text-delta', index: 0, text: typeof out === 'string' ? out : JSON.stringify(out) };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  };
}

function createRuntime({ workspaces = [], sessions = [], surfaceById = {} } = {}) {
  const selectModelCalls = [];
  const promptCalls = [];
  let seq = 0;

  const workspaceRegistry = createFakeWorkspaceRegistry(workspaces);
  const extractText = (evs = []) => evs.flatMap((ev) => {
    if (ev?.type === 'user/message') return (ev.data?.content ?? []).filter((b) => b?.type === 'text').map((b) => b.text);
    if (ev?.type === 'assistant/message') return (ev.data?.message?.content ?? []).filter((b) => b?.type === 'text').map((b) => b.text);
    return [];
  }).join('\n');
  const sessionSearch = createFakeSessionSearch({
    sessions: sessions.map((s) => ({
      sessionId: s.sessionId,
      cwd: s.cwd,
      title: s.title,
      origin: s.origin ?? null,
      createdAt: s.updatedAtMs ?? 0,
      updatedAtMs: s.updatedAtMs ?? 0,
      text: extractText(surfaceById[s.sessionId] ?? []),
    })),
  });

  const sessionQueryService = {
    async listSessions() {
      return sessions.map((s) => ({
        header: { id: s.sessionId, cwd: s.cwd, title: s.title, createdAt: s.updatedAtMs ?? 0, updatedAt: s.updatedAtMs ?? 0 },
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
          header: { id: s.sessionId, cwd: s.cwd, title: s.title, createdAt: s.updatedAtMs ?? 0, updatedAt: s.updatedAtMs ?? 0 },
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
      return { session: { id: sessionId, cwd: hit?.cwd ?? null, title: hit?.title ?? null }, events: surfaceById[sessionId] ?? [] };
    },
  };

  const ctx = {
    reflect: {
      get(name) {
        if (name === 'sessionQuery') return sessionQueryService;
        if (name === 'sessionSearch') return sessionSearch;
        if (name === 'modelController') {
          return {
            async catalog() {
              return {
                default: { provider: 'mock', model: 'mock-default' },
                groups: [{ id: 'mock', name: 'Mock', models: [{ id: 'mock-quick', name: 'Quick' }, { id: 'mock-deep', name: 'Deep' }] }],
              };
            },
          };
        }
        return null;
      },
    },
    sessionController: {
      async list() {
        return sessions.map((s) => ({
          sessionId: s.sessionId,
          cwd: s.cwd,
          title: s.title,
          blank: false,
          running: false,
          updatedAt: s.updatedAtMs ?? 0,
        }));
      },
      async runtimeOf() { return { runtime: 'idle' }; },
      async create({ workspaceId }) {
        seq += 1;
        const sessionId = `sess-new-${seq}`;
        const ws = workspaceRegistry.get(workspaceId);
        if (ws) ws.sessionIds.push(sessionId);
        const wsPath = ws ? workspaceRegistry.environments.mainDirectory(ws.defaultEnvironmentId) : null;
        sessions.push({ sessionId, cwd: wsPath, title: ws?.title ?? 'Session', updatedAtMs: Date.now() });
        return { sessionId, workspaceId };
      },
      async rename() { return { ok: true }; },
      async selectModel(req) {
        selectModelCalls.push(req);
        return { selected: { provider: req.provider, model: req.model, ...(req.reasoningEffort ? { reasoningEffort: req.reasoningEffort } : {}) } };
      },
      async prompt(req) {
        promptCalls.push(req);
        return { accepted: true };
      },
      async events() { return { records: [] }; },
      async modelCatalog() {
        return {
          default: { provider: 'mock', model: 'mock-default' },
          groups: [{ id: 'mock', name: 'Mock', models: [{ id: 'mock-quick', name: 'Quick' }, { id: 'mock-deep', name: 'Deep' }] }],
        };
      },
    },
  };

  return { ctx, workspaceRegistry, sessionSearch, selectModelCalls, promptCalls, sessions, surfaceById };
}

test('v0.13.0 二元模型转发、scratch/ 隔离与放开个人助理模型档案自动选型', async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'fleet-v0130-bin-'));
  const controlRoot = path.join(scratch, 'control');
  const projDir = path.join(scratch, 'repo-app');
  await mkdir(projDir, { recursive: true });

  const llm = createFakeLlm((text, sys) => {
    if (!sys.includes('[工作区名录]')) {
      return /架构|重构/.test(text)
        ? { profile: 2, confidence: 0.92, reason: '深度任务' }
        : { profile: 1, confidence: 0.9, reason: '轻量问答' };
    }
    return { target: 0, profile: 1, confidence: 0.92, reason: '日常事务' };
  });

  const rt = createRuntime({ workspaces: [{ id: 'ws-app', path: projDir, title: 'AppRepo' }] });
  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: rt.workspaceRegistry,
    sessions: new SessionAdapter(rt.ctx),
    getSessionSearch: () => rt.sessionSearch,
    getLlm: () => llm,
    now: () => new Date('2026-12-24T06:00:00Z'),
  });
  t.after(async () => {
    await service.closeRecallIndex();
    await rm(scratch, { recursive: true, force: true });
  });

  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-app' });
  await service.updateSettings({
    modelRouting: {
      routerEnabled: true,
      routerModel: { provider: 'mock', model: 'mock-quick' },
      tieringEnabled: true,
      defaultModel: { mode: 'model', model: { provider: 'mock', model: 'mock-default' } },
      profiles: [
        { id: 'quick', name: '轻量速答', icon: '⚡', provider: 'mock', model: 'mock-quick', whenToUse: '问答', enabled: true },
        { id: 'deep', name: '深度攻坚', icon: '🧠', provider: 'mock', model: 'mock-deep', whenToUse: '架构重构', enabled: true },
      ],
    },
    assistant: { model: { mode: 'auto' } },
  });

  // 1. 旧 useSandbox / lockedSandbox / workspaceId='sandbox' 全部静默转发个人助理
  const rEmpty = await service.routeIntent({ text: '' });
  assert.equal(rEmpty.kind, 'assistant');
  assert.equal(rEmpty.workspaceId, 'assistant');

  const rLockedSb = await service.routeIntent({ text: '帮我写段介绍文案', lockedSandbox: true });
  assert.equal(rLockedSb.kind, 'assistant');
  assert.equal(rLockedSb.modelSource, 'router-profile');
  assert.equal(rLockedSb.profileId, 'quick');

  const rLockedArch = await service.routeIntent({ text: '帮我设计微服务架构重构', lockedAssistant: true });
  assert.equal(rLockedArch.kind, 'assistant');
  assert.equal(rLockedArch.modelSource, 'router-profile');
  assert.equal(rLockedArch.profileId, 'deep');
  assert.equal(rLockedArch.resolvedModel.model, 'mock-deep');

  const launchedSb = await service.launchSession({ useSandbox: true, text: '临时算个汇率' });
  assert.equal(launchedSb.isAssistant, true);
  assert.equal(launchedSb.isSandbox, false);
  assert.equal(launchedSb.workspaceName, '个人助理');

  // 2. 锁定为具体模型后 0ms 不调路由
  const beforeCalls = llm.calls.length;
  await service.updateSettings({ assistant: { model: { mode: 'model', model: { provider: 'mock', model: 'mock-deep' } } } });
  const rPinned = await service.routeIntent({ text: '简单问一句', lockedAssistant: true });
  assert.equal(llm.calls.length, beforeCalls);
  assert.equal(rPinned.modelSource, 'assistant-model');
  assert.equal(rPinned.resolvedModel.model, 'mock-deep');

  // 3. scratch/ 存在且绝不进入 recall 索引或 readWorkspaceMemoryDoc
  const asstPath = service.home.effectiveAssistantPath(await service.home.readSettings());
  const scratchDir = path.join(asstPath, 'scratch');
  assert.equal(existsSync(scratchDir), true);
  await writeFile(path.join(scratchDir, 'temp-note.md'), '# Scratch\n唯一临时词 scratchonlytoken999\n', 'utf8');

  const tools = Object.fromEntries(buildToolDefinitions(service).map((d) => [d.name, d]));
  const scratchSearch = await tools.fleet_recall.execute({ query: 'scratchonlytoken999' });
  assert.equal(scratchSearch.hits.length, 0);

  await assert.rejects(
    () => tools.fleet_workspace_memory_read.execute({ workspaceId: 'assistant', doc: 'scratch/temp-note.md' }),
    (err) => err?.code === 'INVALID_INPUT',
  );

  // 4. resolveEffectiveSessionModel：显式手选 > 锁定助理 > 路由档案 > 兜底默认
  const rExplicit = resolveEffectiveSessionModel({
    modelRouting: (await service.home.readSettings()).modelRouting,
    isAssistant: true,
    assistantSettings: { model: { mode: 'model', model: { provider: 'mock', model: 'mock-deep' } } },
    explicitModel: { provider: 'mock', model: 'mock-quick' },
  });
  assert.equal(rExplicit.source, 'explicit-model');
  assert.equal(rExplicit.slot.model, 'mock-quick');

  // 5. AGENTS 版本已升级到 v16 / v4
  const st = await service.getAssistantStatus();
  assert.equal(st.agentsVersion, ASSISTANT_AGENTS_DOC_VERSION);
  assert.equal(AGENTS_DOC_VERSION, 16);
});

test('v0.13.0 旧版记忆无损迁移 + 4 层个人记忆原子读写/取代/归档/核心原则保护/全链路遗忘/极薄底牌', async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'fleet-v0130-mem-'));
  const controlRoot = path.join(scratch, 'control');
  const asstDir = path.join(controlRoot, 'global-memory', 'assistant');
  const memDir = path.join(asstDir, '.memory');
  await mkdir(memDir, { recursive: true });

  // 预铺已填写的旧版 4 文件，验证无损迁移
  await writeFile(path.join(memDir, 'profile.md'), '# Profile\n## 角色\n- 独立开发者，长期维护本地工具\n', 'utf8');
  await writeFile(path.join(memDir, 'preferences.md'), '# Preferences\n## 核心原则\n- 先核验再动手\n## 协作习惯\n- 回复精简直给\n', 'utf8');
  await writeFile(path.join(memDir, 'focus.md'), '# Focus\n## 当前 P0/P1\n- 完成 v0.13.0\n## 明确暂缓\n- 暂缓插件市场换皮\n', 'utf8');
  await writeFile(path.join(memDir, 'inbox.md'), '# Inbox\n## 灵感暂存池\n- 评估离线语音转写\n', 'utf8');

  const mig = await migrateLegacyAssistantMemoryIfNeeded(asstDir, { now: new Date('2026-12-24T10:00:00Z') });
  assert.deepEqual(mig.migratedFiles.sort(), ['active.md', 'core.md']);
  // 旧文件完好保留
  assert.equal(existsSync(path.join(memDir, 'profile.md')), true);
  assert.equal(existsSync(path.join(memDir, 'focus.md')), true);

  const rt = createRuntime({
    sessions: [
      {
        sessionId: 'sess-secret-forget',
        cwd: asstDir,
        title: '包含遗忘词 cobaltsecret42 的旧对话',
        updatedAtMs: Date.parse('2026-12-23T12:00:00Z'),
      },
    ],
    surfaceById: {
      'sess-secret-forget': [
        { seq: 1, time: 1734955200000, type: 'user/message', data: { content: [{ type: 'text', text: '请记住临时暗号 cobaltsecret42 不要外传' }] } },
        { seq: 2, time: 1734955205000, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '收到，已记录。' }] } } },
      ],
    },
  });

  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: rt.workspaceRegistry,
    sessions: new SessionAdapter(rt.ctx),
    getSessionSearch: () => rt.sessionSearch,
    now: () => new Date('2026-12-24T10:00:00Z'),
  });
  t.after(async () => {
    await service.closeRecallIndex();
    await rm(scratch, { recursive: true, force: true });
  });
  await service.bootstrap();
  await service.ensureAssistantWorkspace();

  const tools = Object.fromEntries(buildToolDefinitions(service).map((d) => [d.name, d]));
  const routes = buildRouteTable(service);
  assert.ok(tools.fleet_assistant_memory_read);
  assert.ok(tools.fleet_assistant_memory_write);
  assert.ok(tools.fleet_assistant_memory_forget);
  assert.ok(routes.find((r) => r.path === '/api/superagent-fleet/assistant/memory'));
  assert.ok(routes.find((r) => r.path === '/api/superagent-fleet/assistant/memory/write'));
  assert.ok(routes.find((r) => r.path === '/api/superagent-fleet/assistant/memory/forget'));

  // 1. 读总览：包含迁移过来的核心与活跃事项
  const overview = await tools.fleet_assistant_memory_read.execute({ layer: 'overview' });
  assert.ok(overview.core.profile.some((x) => x.includes('独立开发者')));
  assert.ok(overview.core.principles.some((x) => x.includes('先核验再动手')));
  assert.ok(overview.active.items.some((x) => x.title.includes('完成 v0.13.0')));

  // 2. 核心原则受保护：后台禁止修改（403），助理无确认禁止修改（400）
  await assert.rejects(
    () => service.writeAssistantMemory({ action: 'upsert_core', section: 'principles', content: '后台乱改', callerRole: 'background' }),
    (err) => err?.code === 'CORE_PRINCIPLES_PROTECTED',
  );
  await assert.rejects(
    () => tools.fleet_assistant_memory_write.execute({ action: 'upsert_core', section: 'principles', content: '未确认改底线' }),
    (err) => err?.code === 'CONFIRMATION_REQUIRED',
  );
  await assert.rejects(
    () => tools.fleet_assistant_memory_write.execute({ action: 'upsert_core', section: 'profile', content: '泄露 sk-proj-secret1234567890abcdef' }),
    (err) => err?.code === 'SECRET_DETECTED',
  );

  // 3. 第 2 层事项增改与归档移出（complete_active）
  const addAct = await tools.fleet_assistant_memory_write.execute({
    action: 'upsert_active',
    entry_id: 'act-test-1',
    title: '给小林发方案邮件',
    status: 'waiting',
    due: '2026-12-26',
    owner: '小林',
    confidence: 'fact',
    source: '对话',
  });
  assert.equal(addAct.ok, true);
  assert.equal(addAct.entryId, 'act-test-1');

  const doneAct = await tools.fleet_assistant_memory_write.execute({
    action: 'complete_active',
    entry_id: 'act-test-1',
    reason: '已收到确认邮件',
  });
  assert.equal(doneAct.ok, true);
  const afterDone = await tools.fleet_assistant_memory_read.execute({ layer: 'active' });
  assert.equal(afterDone.active.items.some((x) => x.id === 'act-test-1'), false);

  // 4. 第 3 层知识地图：新增人物、带过期时间专题、新旧取代与目录极简展示
  await tools.fleet_assistant_memory_write.execute({
    action: 'upsert_knowledge',
    category: 'people',
    slug: 'lin',
    title: '小林',
    summary: '负责产品与联调沟通',
    content: '偏好周二上午对焦，常用飞书。',
  });
  await tools.fleet_assistant_memory_write.execute({
    action: 'upsert_knowledge',
    category: 'topics',
    slug: 'old-promo',
    title: '旧活动临时笔记',
    summary: '已过期内容',
    expires_at: '2026-12-01',
    content: '过期说明',
  });
  await tools.fleet_assistant_memory_write.execute({
    action: 'supersede',
    doc: 'people/lin.md',
    supersedes_text: '周二上午对焦',
    content: '改为周三下午对焦',
    reason: '排期调整',
  });
  const linDoc = await tools.fleet_assistant_memory_read.execute({ doc: 'people/lin.md' });
  assert.match(linDoc.content, /\[已取代 @ 2026-12-24\]/);
  assert.match(linDoc.content, /改为周三下午对焦/);

  const activeTopics = await tools.fleet_assistant_memory_read.execute({ layer: 'topics', include_expired: false });
  assert.equal(activeTopics.items.length, 0);
  const allTopics = await tools.fleet_assistant_memory_read.execute({ layer: 'topics', include_expired: true });
  assert.equal(allTopics.items.length, 1);

  // 5. 符号链接逃逸拒绝
  await writeFile(path.join(scratch, 'outside.md'), 'secret outside', 'utf8');
  await symlink(path.join(scratch, 'outside.md'), path.join(memDir, 'topics', 'escape.md'));
  await assert.rejects(
    () => tools.fleet_assistant_memory_read.execute({ doc: 'topics/escape.md' }),
    (err) => err?.code === 'INVALID_INPUT',
  );

  // 6. 极薄新窗口必达底牌（<= 2400 字，仅带知识目录不带正文）
  const briefing = await service.refreshAssistantBriefingCache();
  assert.ok(briefing.length <= ASSISTANT_BRIEFING_MAX_CHARS);
  assert.match(briefing, /小林\(负责产品与联调沟通\)/);
  assert.doesNotMatch(briefing, /改为周三下午对焦/);

  // 7. 全链路彻底遗忘（写入 + state + 历史对话召回拦截 + 审计日志不复述）
  await tools.fleet_assistant_memory_write.execute({
    action: 'upsert_knowledge',
    category: 'topics',
    slug: 'cobalt',
    title: '临时暗号专题',
    summary: '含 cobaltsecret42',
    content: '测试记录 cobaltsecret42 应被完全遗忘。',
  });
  await service.home.writeAssistantState({ latestStaleNotes: ['待核对 cobaltsecret42 状态'] });

  const dry = await tools.fleet_assistant_memory_forget.execute({
    query: 'cobaltsecret42',
    session_id: 'sess-secret-forget',
    dry_run: true,
  });
  assert.equal(dry.dryRun, true);
  assert.ok(dry.matchedCount >= 2);
  // 预览后原数据仍在
  assert.match((await tools.fleet_assistant_memory_read.execute({ doc: 'topics/cobalt.md' })).content, /cobaltsecret42/);

  await assert.rejects(
    () => tools.fleet_assistant_memory_forget.execute({ query: 'cobaltsecret42', user_confirmed: false }),
    (err) => err?.code === 'CONFIRMATION_REQUIRED',
  );

  const forgotten = await tools.fleet_assistant_memory_forget.execute({
    query: 'cobaltsecret42',
    session_id: 'sess-secret-forget',
    user_confirmed: true,
  });
  assert.equal(forgotten.ok, true);
  assert.equal(forgotten.blockedRecall, true);

  // 文件/state/证据日志/召回/read_session 全部不再出现 cobaltsecret42
  assert.doesNotMatch((await tools.fleet_assistant_memory_read.execute({ doc: 'topics/cobalt.md' })).content, /cobaltsecret42/);
  const stAfter = await service.home.readAssistantState();
  assert.equal(stAfter.latestStaleNotes.some((n) => n.includes('cobaltsecret42')), false);
  const evText = await readFile(path.join(memDir, forgotten.evidenceFile), 'utf8');
  assert.match(evText, /\[forgotten\]/);
  assert.doesNotMatch(evText, /cobaltsecret42/);

  const recallAfter = await tools.fleet_recall.execute({ query: 'cobaltsecret42' });
  assert.equal(recallAfter.hits.length, 0);
  await assert.rejects(
    () => tools.fleet_recall.execute({ sessionId: 'sess-secret-forget' }),
    (err) => err?.code === 'SESSION_NOT_FOUND',
  );

  // 8. 拒绝删除整个 core.md
  await assert.rejects(
    () => tools.fleet_assistant_memory_forget.execute({ doc: 'core.md', user_confirmed: true }),
    (err) => err?.code === 'INVALID_INPUT',
  );
});

test('v0.13.0 升级兼容性：未改旧种子、段落/编号列表迁移、空迁移拦截、召回防重与不复活、整理与调研对齐 active.md', async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'fleet-v0130-compat-'));
  t.after(async () => {
    await rm(scratch, { recursive: true, force: true });
  });

  // 1. 未修改过的 v0.12.1 四文件种子（含默认 preferences 风格行）-> 不触发迁移、保持冷启动
  const untouchedDir = path.join(scratch, 'untouched');
  const untouchedMem = path.join(untouchedDir, '.memory');
  await mkdir(untouchedMem, { recursive: true });
  await writeFile(path.join(untouchedMem, 'profile.md'), `# Profile\n\n${ASSISTANT_SEED_MARKER}\n> 说明\n\n## 角色与主要项目\n\n- （待补充：可让助理扫描）\n`, 'utf8');
  await writeFile(path.join(untouchedMem, 'preferences.md'), [
    '# Preferences',
    '',
    ASSISTANT_SEED_MARKER,
    '> 说明',
    '',
    '## 核心原则（助理须帮我守住）',
    '',
    '- （待补充：例如先核验）',
    '',
    '## 协作习惯与个人风格（助理顺应配合）',
    '',
    '- 直接给结论、优先顺序与可执行下一步，少说空话套话；',
    '- 涉及重要取舍时先点明利弊与冲突红线，再给出推荐项。',
    '',
    '## 容易反复踩的坑与提醒约定',
    '',
    '- （待补充：记录老毛病）',
    '',
  ].join('\n'), 'utf8');
  await writeFile(path.join(untouchedMem, 'focus.md'), `# Focus\n\n${ASSISTANT_SEED_MARKER}\n## 当前 P0/P1 重点\n- （待补充：重点）\n`, 'utf8');
  await writeFile(path.join(untouchedMem, 'inbox.md'), `# Inbox\n\n${ASSISTANT_SEED_MARKER}\n## 待推进\n- （待补充）\n`, 'utf8');

  const untouchedMig = await migrateLegacyAssistantMemoryIfNeeded(untouchedDir, { now: new Date('2026-12-24T12:00:00Z') });
  assert.deepEqual(untouchedMig.migratedFiles, []);
  assert.equal(existsSync(path.join(untouchedMem, 'core.md')), false);
  assert.equal(existsSync(path.join(untouchedMem, 'active.md')), false);

  const untouchedCtrl = path.join(scratch, 'untouched-ctrl');
  const untouchedSvc = new SuperagentFleetService({
    controlRoot: untouchedCtrl,
    workspaceRegistry: createRuntime().workspaceRegistry,
    sessions: new SessionAdapter(createRuntime().ctx),
    now: () => new Date('2026-12-24T12:00:00Z'),
  });
  await untouchedSvc.home.writeSettings({ globalMemoryRoot: path.join(scratch, 'untouched-gm') });
  const untouchedAsst = untouchedSvc.home.effectiveAssistantPath(await untouchedSvc.home.readSettings());
  await mkdir(path.join(untouchedAsst, '.memory'), { recursive: true });
  await writeFile(path.join(untouchedAsst, '.memory', 'preferences.md'), await readFile(path.join(untouchedMem, 'preferences.md'), 'utf8'), 'utf8');
  assert.equal(await untouchedSvc.inspectAssistantColdStart(untouchedAsst), true);
  await untouchedSvc.closeRecallIndex();

  // 2. 只有标题/引用/分隔线/注释/占位符的旧文件 -> 空迁移拦截，不写出空 core.md / active.md
  const emptyNoiseDir = path.join(scratch, 'empty-noise');
  const emptyNoiseMem = path.join(emptyNoiseDir, '.memory');
  await mkdir(emptyNoiseMem, { recursive: true });
  await writeFile(path.join(emptyNoiseMem, 'profile.md'), '# Profile\n> 只有引用\n---\n<!-- 注释 -->\n（暂无）\n- （待补充）\n', 'utf8');
  await writeFile(path.join(emptyNoiseMem, 'focus.md'), '# Focus\n## 当前\n***\n(暂无)\n', 'utf8');
  const emptyMig = await migrateLegacyAssistantMemoryIfNeeded(emptyNoiseDir, { now: new Date('2026-12-24T12:00:00Z') });
  assert.deepEqual(emptyMig.migratedFiles, []);
  assert.equal(existsSync(path.join(emptyNoiseMem, 'core.md')), false);
  assert.equal(existsSync(path.join(emptyNoiseMem, 'active.md')), false);

  // 3. 普通自然段与编号列表（1. / 2、）无损迁移 + 召回不重复 + 完成后不复活
  const paraCtrl = path.join(scratch, 'para-ctrl');
  const paraAsst = path.join(paraCtrl, 'global-memory', 'assistant');
  const paraMem = path.join(paraAsst, '.memory');
  await mkdir(paraMem, { recursive: true });
  await writeFile(path.join(paraMem, 'profile.md'), '# Profile\n## 角色\n我是一名独立工具作者 uniqueprofilepara77\n1. 关注本地优先软件\n2、喜欢极简方案\n', 'utf8');
  await writeFile(path.join(paraMem, 'preferences.md'), '# Preferences\n## 核心原则\n先核验再改代码 uniqueprinciplepara88\n', 'utf8');
  await writeFile(path.join(paraMem, 'focus.md'), '# Focus\n## 当前重点\n唯一待办任务 uniquetaskpara99\n', 'utf8');
  await writeFile(path.join(paraMem, 'inbox.md'), '# Inbox\n## 灵感暂存池\n1. 评估语音速记工具 uniqueideapara11\n', 'utf8');

  const rt = createRuntime();
  const llm = createFakeLlm(() => JSON.stringify({
    journalBullets: ['记录一条新观察'],
    inboxItems: ['后续评估云端同步 uniqueideapara11', '新的暂存灵感 dreamfreshidea55', '含密钥 sk-proj-secret1234567890abcdef 的坏灵感', '被遗忘的 blockeddreamword 灵感'],
    blindspotCandidates: [],
    staleMemoryNotes: [],
    nudge: { shouldNudge: false, severity: 'low', title: '', summary: '', reason: '' },
  }));
  const svc = new SuperagentFleetService({
    controlRoot: paraCtrl,
    workspaceRegistry: rt.workspaceRegistry,
    sessions: new SessionAdapter(rt.ctx),
    getSessionSearch: () => rt.sessionSearch,
    getLlm: () => llm,
    now: () => new Date('2026-12-24T12:00:00Z'),
  });
  t.after(async () => {
    await svc.closeRecallIndex();
  });

  await svc.bootstrap();
  await svc.ensureAssistantWorkspace();
  const tools = Object.fromEntries(buildToolDefinitions(svc).map((d) => [d.name, d]));

  const ov = await tools.fleet_assistant_memory_read.execute({ layer: 'overview' });
  assert.ok(ov.core.profile.some((x) => x.includes('uniqueprofilepara77')));
  assert.ok(ov.core.profile.some((x) => x.includes('关注本地优先软件')));
  assert.ok(ov.core.profile.some((x) => x.includes('喜欢极简方案')));
  assert.ok(ov.core.principles.some((x) => x.includes('uniqueprinciplepara88')));
  assert.ok(ov.active.items.some((x) => x.title.includes('uniquetaskpara99')));
  assert.ok(ov.active.items.some((x) => x.title.includes('uniqueideapara11') && x.status === 'paused'));

  // 召回仅返回 core.md / active.md，不再重复命中旧 profile.md / focus.md
  const recallProfile = await tools.fleet_recall.execute({ query: 'uniqueprofilepara77' });
  assert.equal(recallProfile.hits.length, 1);
  assert.equal(recallProfile.hits[0].relPath, '.memory/core.md');

  const recallTask = await tools.fleet_recall.execute({ query: 'uniquetaskpara99' });
  assert.equal(recallTask.hits.length, 1);
  assert.equal(recallTask.hits[0].relPath, '.memory/active.md');

  // 完成后不会从旧 focus.md 复活
  await tools.fleet_assistant_memory_write.execute({ action: 'complete_active', title: 'uniquetaskpara99', reason: '已完成' });
  await tools.fleet_assistant_memory_write.execute({ action: 'complete_active', title: 'uniqueideapara11', reason: '已放弃' });
  const afterClear = await tools.fleet_assistant_memory_read.execute({ layer: 'active' });
  assert.equal(afterClear.active.items.length, 0);
  const briefAfterClear = await svc.refreshAssistantBriefingCache();
  assert.doesNotMatch(briefAfterClear, /uniquetaskpara99/);
  const recallAfterClear = await tools.fleet_recall.execute({ query: 'uniquetaskpara99' });
  assert.equal(recallAfterClear.hits.some((h) => h.relPath.includes('focus.md')), false);

  // 后台静默整理写入 active.md 暂缓区，且拦截密钥与已遗忘关键词
  await svc.forgetAssistantMemory({ query: 'blockeddreamword', userConfirmed: true });
  const dreamRes = await svc.runAssistantDream({ force: true, ignoreDelta: true, trigger: 'manual', allowNudge: false });
  assert.equal(dreamRes.ok, true);
  assert.equal(dreamRes.inboxAppended, 2);
  const activeAfterDream = await tools.fleet_assistant_memory_read.execute({ layer: 'active' });
  assert.ok(activeAfterDream.active.items.some((x) => x.title.includes('dreamfreshidea55') && x.status === 'paused'));
  assert.equal(activeAfterDream.active.items.some((x) => x.title.includes('sk-proj-secret')), false);
  assert.equal(activeAfterDream.active.items.some((x) => x.title.includes('blockeddreamword')), false);

  // 4. 在未提前运行 ensureAssistantScaffold 时直接触发后台整理，不丢失旧 focus.md 内容
  const directCtrl = path.join(scratch, 'direct-dream-ctrl');
  const directAsst = path.join(directCtrl, 'global-memory', 'assistant');
  await mkdir(path.join(directAsst, '.memory'), { recursive: true });
  await writeFile(path.join(directAsst, '.memory', 'focus.md'), '# Focus\n## 当前重点\n未迁移旧重点 preservelegacyfocus22\n', 'utf8');
  const directLlm = createFakeLlm(() => JSON.stringify({
    journalBullets: [],
    inboxItems: ['新整理出的想法 directidea33'],
    blindspotCandidates: [],
    staleMemoryNotes: [],
    nudge: { shouldNudge: false, severity: 'low', title: '', summary: '', reason: '' },
  }));
  const directSvc = new SuperagentFleetService({
    controlRoot: directCtrl,
    workspaceRegistry: createRuntime().workspaceRegistry,
    sessions: new SessionAdapter(createRuntime().ctx),
    getLlm: () => directLlm,
    now: () => new Date('2026-12-24T12:00:00Z'),
  });
  t.after(async () => {
    await directSvc.closeRecallIndex();
  });
  const directDream = await directSvc.runAssistantDream({ force: true, ignoreDelta: true, trigger: 'manual', allowNudge: false });
  assert.equal(directDream.ok, true);
  const directActive = await directSvc.readAssistantMemory({ layer: 'active' });
  assert.ok(directActive.active.items.some((x) => x.title.includes('preservelegacyfocus22')));
  assert.ok(directActive.active.items.some((x) => x.title.includes('directidea33') && x.status === 'paused'));

  // 5. active.md 中的 [待调研] 端到端兼容 getAssistantStatus 与 runAssistantInboxPrep
  await svc.writeAssistantMemory({
    action: 'upsert_active',
    entryId: 'act-prep-1',
    title: '[待调研] 对比两种本地全文检索方案',
    status: 'active',
  });
  const stBefore = await svc.getAssistantStatus();
  assert.equal(stBefore.pendingPrepCount, 1);
  const prepRes = await svc.runAssistantInboxPrep({ force: true });
  assert.equal(prepRes.ok, true);
  assert.equal(prepRes.skipped, false);
  assert.equal(prepRes.task, '对比两种本地全文检索方案');
  const stAfter = await svc.getAssistantStatus();
  assert.equal(stAfter.pendingPrepCount, 0);
  const activeAfterPrep = await readFile(path.join(paraMem, 'active.md'), 'utf8');
  assert.match(activeAfterPrep, new RegExp(`\\[act-prep-1\\] \\[已调研 → 见会话 ${prepRes.sessionId}\\] 对比两种本地全文检索方案`));
});

test('v0.13.0 前端契约：移除临时沙箱胶囊、移除找助理盘点按钮、保留历史沙箱标签', async () => {
  const client = await readFile(path.resolve('client.js'), 'utf8');
  const zh = JSON.parse(await readFile(path.resolve('locale/zh.json'), 'utf8'));
  const en = JSON.parse(await readFile(path.resolve('locale/en.json'), 'utf8'));

  assert.ok(!client.includes('fleet-open-assistant-btn'));
  assert.ok(!client.includes('fleet-init-sandbox-root'));
  assert.ok(!client.includes("t('launcherSandbox')"));
  assert.ok(!client.includes('initSandboxPathLabel'));
  assert.ok(client.includes('assistantWorkspacePathLabel'));
  assert.ok(client.includes('launcherQuickAssistant'));
  assert.ok(client.includes('routePreviewAssistantDefault'));
  assert.equal(zh.headerSandboxLabel, '历史沙箱');
  assert.equal(en.headerSandboxLabel, 'Legacy Sandbox');
  assert.ok(zh.assistantModelModeAuto.includes('自动选档案'));
  assert.ok(en.assistantModelModeAuto.includes('Auto-pick profile'));
});
