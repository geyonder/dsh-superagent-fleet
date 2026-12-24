// v0.13.0 第一阶段集成测试：二元模型（具体项目 vs 个人助理）、scratch/ 隔离、
// 模型档案放开自动选型、4 层活记忆无损迁移与原子读写/取代/归档/全链路遗忘、极薄必达底牌与 UI 契约。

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
import { ASSISTANT_BRIEFING_MAX_CHARS, migrateLegacyAssistantMemoryIfNeeded } from '../../host/assistant-memory.js';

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
  const registryList = workspaces.map((w) => ({ ...w, sessionIds: [...(w.sessionIds ?? [])] }));
  const selectModelCalls = [];
  const promptCalls = [];
  let seq = 0;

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
        const ws = registryList.find((w) => w.id === workspaceId);
        if (ws) ws.sessionIds.push(sessionId);
        sessions.push({ sessionId, cwd: ws?.path ?? null, title: ws?.title ?? 'Session', updatedAtMs: Date.now() });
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

  return { ctx, workspaceRegistry, selectModelCalls, promptCalls, sessions, surfaceById };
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

test('v0.13.0 旧版记忆无损迁移 + 4 层活记忆原子读写/取代/归档/核心原则保护/全链路遗忘/极薄底牌', async (t) => {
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

test('v0.13.0 前端契约：移除临时沙箱胶囊、移除找助理盘点按钮、保留历史沙箱标签', async () => {
  const client = await readFile(path.resolve('client.js'), 'utf8');
  const zh = JSON.parse(await readFile(path.resolve('locale/zh.json'), 'utf8'));
  const en = JSON.parse(await readFile(path.resolve('locale/en.json'), 'utf8'));

  assert.ok(!client.includes('fleet-open-assistant-btn'));
  assert.ok(!client.includes('fleet-init-sandbox-root'));
  assert.ok(!client.includes("t('launcherSandbox')"));
  assert.ok(client.includes('launcherQuickAssistant'));
  assert.ok(client.includes('routePreviewAssistantDefault'));
  assert.equal(zh.headerSandboxLabel, '历史沙箱');
  assert.equal(en.headerSandboxLabel, 'Legacy Sandbox');
  assert.ok(zh.assistantModelModeAuto.includes('自动选档案'));
  assert.ok(en.assistantModelModeAuto.includes('Auto-pick profile'));
});
