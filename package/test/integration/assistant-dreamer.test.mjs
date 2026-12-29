import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { SessionAdapter } from '../../host/sessions.js';
import { buildRouteTable } from '../../host/routes.js';
import { ASSISTANT_SEED_MARKER, assistantAgentsDoc, assistantMemorySeedDocs } from '../../host/templates.js';
import { createFakeWorkspaceRegistry } from '../helpers/dsh040-fakes.mjs';

function localIso(year, month, day, hour, minute = 0, second = 0) {
  return new Date(year, month - 1, day, hour, minute, second).toISOString();
}

function createDreamTestEnv({
  workspaces = [],
  sessions = [],
  surfaceById = {},
  nowIso = localIso(2026, 12, 16, 14, 0, 0),
  llmHandler = null,
} = {}) {
  let currentNowMs = Date.parse(nowIso);
  const launchedPrompts = [];
  const createdSessions = [];
  const workspaceRegistry = createFakeWorkspaceRegistry(workspaces);

  const sessionQueryService = {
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
      return { session: { id: sessionId, cwd: hit?.cwd ?? null, title: hit?.title ?? null }, events: surfaceById[sessionId] ?? [] };
    },
  };

  const ctx = {
    reflect: {
      get(name) {
        if (name === 'sessionQuery') return sessionQueryService;
        if (name === 'modelController') {
          return {
            async catalog() {
              return {
                default: { provider: 'mock', model: 'mock-deep' },
                groups: [{ id: 'mock', name: 'Mock', models: [{ id: 'mock-deep', name: 'Mock Deep' }] }],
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
        const id = `created-sess-${createdSessions.length + 1}`;
        createdSessions.push({ sessionId: id, workspaceId });
        return { sessionId: id };
      },
      async rename() { return { ok: true }; },
      async selectModel() { return { selected: { provider: 'mock', model: 'mock-deep' } }; },
      async prompt(payload) {
        launchedPrompts.push(payload);
        return { ok: true };
      },
    },
  };

  let llmCallCount = 0;
  const llm = {
    async prepareCall(cfg) {
      return {
        config: cfg,
        async *stream(options) {
          llmCallCount += 1;
          const out = llmHandler
            ? await llmHandler({ callIndex: llmCallCount, options })
            : JSON.stringify({
              journalBullets: ['静默整理了一条结论'],
              inboxItems: ['后续可评估的灵感'],
              blindspotCandidates: [],
              staleMemoryNotes: [],
              nudge: { shouldNudge: false, severity: 'low', title: '', summary: '', reason: '' },
            });
          yield { type: 'text-delta', text: out };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  };

  return {
    workspaceRegistry,
    ctx,
    llm,
    launchedPrompts,
    createdSessions,
    getLlmCallCount: () => llmCallCount,
    now: () => new Date(currentNowMs),
    advanceMs: (ms) => { currentNowMs += ms; },
    setNow: (iso) => { currentNowMs = Date.parse(iso); },
  };
}

test('AssistantDreamer: 0-Token 闸门（开关关闭 / 免打扰 / 冷却期 / 用户活跃 / 无增量）零 LLM 调用', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-dream-gate-'));
  try {
    const controlRoot = path.join(root, 'control');
    const env = createDreamTestEnv();
    const service = new SuperagentFleetService({
      controlRoot,
      workspaceRegistry: env.workspaceRegistry,
      sessions: new SessionAdapter(env.ctx),
      getLlm: () => env.llm,
      now: env.now,
      pulseGitRunner: async () => ({ dirtyCount: 0, lastCommitAt: null, branch: 'main' }),
    });

    // 1. 默认关闭
    const rDisabled = await service.runAssistantDream({ force: false, trigger: 'auto' });
    assert.equal(rDisabled.skipped, true);
    assert.equal(rDisabled.reason, 'disabled');
    assert.equal(env.getLlmCallCount(), 0);

    // 开启 proactivity
    await service.updateSettings({
      assistant: { proactivity: { enabled: true, quietHours: '23:00-08:00', idleMinutes: 25, cooldownMinutes: 180 } },
    });

    // 2. 免打扰时段
    env.setNow(localIso(2026, 12, 16, 23, 30, 0));
    const rQuiet = await service.runAssistantDream({ force: false, trigger: 'auto' });
    assert.equal(rQuiet.skipped, true);
    assert.equal(rQuiet.reason, 'quiet_hours');
    assert.equal(env.getLlmCallCount(), 0);

    // 3. 用户刚活跃（未满 25 分钟）
    env.setNow(localIso(2026, 12, 16, 14, 0, 0));
    service.touchUserActivity();
    const rActive = await service.runAssistantDream({ force: false, trigger: 'idle' });
    assert.equal(rActive.skipped, true);
    assert.equal(rActive.reason, 'user_active');
    assert.equal(env.getLlmCallCount(), 0);

    // 4. 空闲超过 25 分钟但无任何增量
    env.advanceMs(30 * 60 * 1000);
    const rNoDelta = await service.runAssistantDream({ force: false, trigger: 'idle' });
    assert.equal(rNoDelta.skipped, true);
    assert.equal(rNoDelta.reason, 'no_delta');
    assert.equal(env.getLlmCallCount(), 0);

    // 5. 冷却期校验
    await service.home.writeAssistantState({ lastDreamAt: env.now().toISOString() });
    const rCool = await service.runAssistantDream({ force: false, trigger: 'idle' });
    assert.equal(rCool.skipped, true);
    assert.equal(rCool.reason, 'cooldown');
    assert.equal(env.getLlmCallCount(), 0);

    await service.closeRecallIndex();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('AssistantDreamer: 外部 Agent 写 .memory/episodes 触发抽金消化且严格遵守分级写权限', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-dream-ep-'));
  try {
    const controlRoot = path.join(root, 'control');
    const repoDir = path.join(root, 'repo-alpha');
    await mkdir(path.join(repoDir, '.memory', 'episodes'), { recursive: true });
    await writeFile(path.join(repoDir, '.memory', 'NOW.md'), '# NOW\n\n- 推进 Alpha\n', 'utf8');
    await writeFile(
      path.join(repoDir, '.memory', 'episodes', '2026-12-16-arch.md'),
      [
        '# Episode：Alpha 架构决策',
        '',
        '## 一、专题结论',
        '- 结论：采用单写者队列。',
        '- 被否决方案：多进程直写 SQLite。',
        '',
        '## 二、原始交锋记录',
        '> **用户原话**：',
        '> 我不要并发写锁竞争，必须保证顺序一致性。',
        '',
        '> **助手分析**：',
        `> ${'冗长分析'.repeat(300)}`,
      ].join('\n'),
      'utf8',
    );

    let capturedInput = '';
    const env = createDreamTestEnv({
      workspaces: [{ id: 'alpha', path: repoDir, title: 'Alpha' }],
      llmHandler: ({ options }) => {
        capturedInput = options.messages[0].content[0].text;
        return JSON.stringify({
          journalBullets: ['Alpha 拍板采用单写者队列，否决多进程直写 SQLite'],
          inboxItems: ['[待评估] 后续为 Alpha 增加队列背压监控'],
          blindspotCandidates: [],
          staleMemoryNotes: ['Alpha NOW.md 尚未登记队列背压项'],
          nudge: { shouldNudge: false, severity: 'low', title: '', summary: '', reason: '' },
        });
      },
    });

    const service = new SuperagentFleetService({
      controlRoot,
      workspaceRegistry: env.workspaceRegistry,
      sessions: new SessionAdapter(env.ctx),
      getLlm: () => env.llm,
      now: env.now,
      pulseGitRunner: async () => ({ dirtyCount: 0, lastCommitAt: '2026-12-16T10:00:00Z', branch: 'main' }),
    });

    await service.bootstrap();
    await service.adoptWorkspace({ workspaceId: 'alpha' });
    await service.updateSettings({
      assistant: { proactivity: { enabled: true, quietHours: '', idleMinutes: 25, cooldownMinutes: 15 } },
    });
    const asstDir = service.home.effectiveAssistantPath(await service.home.readSettings());
    await service.home.ensureAssistantScaffold({
      agentsText: assistantAgentsDoc({ assistantDir: asstDir, controlDir: controlRoot }),
      seedDocs: assistantMemorySeedDocs(),
    });
    const coreBefore = await readFile(path.join(asstDir, '.memory', 'core.md'), 'utf8');
    const activeBefore = await readFile(path.join(asstDir, '.memory', 'active.md'), 'utf8');
    const repoNowBefore = await readFile(path.join(repoDir, '.memory', 'NOW.md'), 'utf8');

    env.advanceMs(30 * 60 * 1000);
    const res = await service.runAssistantDream({ force: false, trigger: 'idle' });
    assert.equal(res.ok, true);
    assert.equal(res.skipped, false);
    assert.equal(res.episodeDeltaCount, 1);
    assert.equal(res.nudgeSessionId, null);
    assert.equal(env.getLlmCallCount(), 1);

    // 验证 episode 抽金切片已生效（包含用户原话且剥离外部助手冗长分析）
    assert.match(capturedInput, /必须保证顺序一致性/);
    assert.doesNotMatch(capturedInput, /冗长分析冗长分析冗长分析/);

    // 验证允许写的文件已更新，且 [对账] 不再污染 append-only 的月度 journal
    const journalPath = path.join(asstDir, '.memory', 'journal', '2026-12.md');
    assert.equal(existsSync(journalPath), true);
    const journalText = await readFile(journalPath, 'utf8');
    assert.match(journalText, /Alpha 拍板采用单写者队列/);
    assert.doesNotMatch(journalText, /\[对账\]/);

    const activeText = await readFile(path.join(asstDir, '.memory', 'active.md'), 'utf8');
    assert.match(activeText, /## 明确暂缓[\s\S]*\[待评估\] 后续为 Alpha 增加队列背压监控/);
    assert.match(activeText, /\[状态:暂缓 \| 可信:观察 \| 来源:dream/);
    assert.equal(activeText.includes(ASSISTANT_SEED_MARKER), false);

    // 新灵感立即在 4 层 active.md 与极薄必达底牌中可见
    const activeRead = await service.readAssistantMemory({ layer: 'active' });
    assert.ok(activeRead.active.items.some((it) => it.title.includes('后续为 Alpha 增加队列背压监控') && it.status === 'paused'));
    const briefingWithIdea = service.readAssistantBriefingSection({
      agent: { session: { id: 'asst-brief-idea', header: { cwd: asstDir } } },
    });
    assert.match(briefingWithIdea, /后续为 Alpha 增加队列背压监控/);
    assert.ok(briefingWithIdea.length <= 2400);

    // 验证严格分级写权限：core.md 与业务仓 NOW.md 原封不动（active.md 仅追加了暂缓灵感）
    assert.equal(await readFile(path.join(asstDir, '.memory', 'core.md'), 'utf8'), coreBefore);
    assert.notEqual(activeText, activeBefore);
    assert.equal(await readFile(path.join(repoDir, '.memory', 'NOW.md'), 'utf8'), repoNowBefore);

    // 验证 recentDreams / latestStaleNotes 落盘明细与统一术语「项目记忆」
    assert.match(res.summary, /项目记忆/);
    assert.doesNotMatch(res.summary, /项目笔记/);
    const statusAfter = await service.getAssistantStatus();
    assert.equal(statusAfter.state.recentDreams.length, 1);
    assert.deepEqual(statusAfter.state.latestStaleNotes, ['Alpha NOW.md 尚未登记队列背压项']);
    const rec = statusAfter.state.recentDreams[0];
    assert.equal(rec.memoryDocCount, 2);
    assert.deepEqual(rec.workspaces, ['Alpha']);
    assert.deepEqual(rec.journalBullets, ['Alpha 拍板采用单写者队列，否决多进程直写 SQLite']);
    assert.deepEqual(rec.inboxItems, ['[待评估] 后续为 Alpha 增加队列背压监控']);
    assert.deepEqual(rec.staleMemoryNotes, ['Alpha NOW.md 尚未登记队列背压项']);

    // 验证极薄必达底牌（<= 2400 字）：包含新增活跃事项与先前暂缓灵感，不含冗余旧仓库细节
    await service.writeAssistantMemory({
      action: 'upsert_active',
      entryId: 'act-alpha',
      title: 'Alpha 单写者队列',
      status: 'active',
    });
    const briefing = service.readAssistantBriefingSection({
      agent: { session: { id: 'asst-brief-1', header: { cwd: asstDir } } },
    });
    assert.match(briefing, /此刻挂着的事/);
    assert.match(briefing, /Alpha 单写者队列/);
    assert.ok(briefing.length <= 2400);

    // 验证双水位推进后：自动与手动 force=true（默认不绕过 delta）均 0-Token 跳过
    env.advanceMs(4 * 3600 * 1000);
    const second = await service.runAssistantDream({ force: false, trigger: 'idle' });
    assert.equal(second.skipped, true);
    assert.equal(second.reason, 'no_delta');
    const manualNoDelta = await service.runAssistantDream({ force: true, trigger: 'manual', allowNudge: false });
    assert.equal(manualNoDelta.skipped, true);
    assert.equal(manualNoDelta.reason, 'no_delta');
    assert.equal(env.getLlmCallCount(), 1);

    // 验证次轮有增量时，输入 payload 携带 recentJournal / existingInbox / previousStaleNotes 防止复读
    await new Promise((r) => setTimeout(r, 20));
    await writeFile(path.join(repoDir, '.memory', 'NOW.md'), '# NOW\n\n- 推进 Alpha v2\n', 'utf8');
    const third = await service.runAssistantDream({ force: true, trigger: 'manual', allowNudge: false });
    assert.equal(third.skipped, false);
    assert.equal(env.getLlmCallCount(), 2);
    const parsedPayload = JSON.parse(capturedInput);
    assert.ok(parsedPayload.recentJournal.some((l) => l.includes('单写者队列')));
    assert.ok(parsedPayload.existingInbox.some((l) => l.includes('队列背压监控')));
    assert.deepEqual(parsedPayload.previousStaleNotes, ['Alpha NOW.md 尚未登记队列背压项']);

    await service.closeRecallIndex();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('AssistantDreamer: 盲区候选池跨 3 次晋升提醒、高阈值拍肩与 24h 冷却、周节拍与 HTTP 路由', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-dream-nudge-'));
  try {
    const controlRoot = path.join(root, 'control');
    const repoDir = path.join(root, 'repo-beta');
    await mkdir(path.join(repoDir, '.memory'), { recursive: true });
    await writeFile(path.join(repoDir, '.memory', 'NOW.md'), '# NOW\n\n- Beta\n', 'utf8');

    let step = 0;
    const env = createDreamTestEnv({
      workspaces: [{ id: 'beta', path: repoDir, title: 'Beta' }],
      llmHandler: () => {
        step += 1;
        return JSON.stringify({
          journalBullets: [`第 ${step} 次整理`],
          inboxItems: [],
          blindspotCandidates: [
            // 故意混用连字符与下划线，验证归一化合并
            { key: step === 2 ? 'over_engineer' : 'over-engineer', pattern: '核心未稳先叠新概念', evidence: `证据-${step}` },
          ],
          staleMemoryNotes: [],
          nudge: step === 4
            ? { shouldNudge: true, severity: 'high', title: '偏航预警', summary: '连续开新坑', reason: 'drift' }
            : { shouldNudge: false, severity: 'low', title: '', summary: '', reason: '' },
        });
      },
    });

    const service = new SuperagentFleetService({
      controlRoot,
      workspaceRegistry: env.workspaceRegistry,
      sessions: new SessionAdapter(env.ctx),
      getLlm: () => env.llm,
      now: env.now,
      pulseGitRunner: async () => ({ dirtyCount: 0, lastCommitAt: '2026-12-16T10:00:00Z', branch: 'main' }),
    });

    await service.adoptWorkspace({ workspaceId: 'beta' });
    await service.updateSettings({
      assistant: { proactivity: { enabled: true, quietHours: '', idleMinutes: 5, cooldownMinutes: 15, nudgeEnabled: true, cadence: 'off' } },
    });

    // 通过 HTTP 路由连续触发 3 次手动整理（不发拍肩）累计盲区证据
    const routes = buildRouteTable(service);
    const dreamRoute = routes.find((r) => r.path === '/api/superagent-fleet/assistant/dream');
    assert.ok(dreamRoute);

    for (let i = 0; i < 3; i += 1) {
      const resp = await dreamRoute.run({ force: true, ignoreDelta: true, allowNudge: false }, {}, { url: 'http://localhost/api/superagent-fleet/assistant/dream' });
      const body = await resp.json();
      assert.equal(body.ok, true, JSON.stringify(body));
      assert.equal(body.data.nudgeSessionId, null);
    }

    const stateAfter3 = await service.home.readAssistantState();
    assert.equal(stateAfter3.blindspotCandidates.length, 1);
    assert.equal(stateAfter3.blindspotCandidates[0].key, 'over-engineer');
    assert.equal(stateAfter3.blindspotCandidates[0].count, 3);
    assert.equal(stateAfter3.blindspotCandidates[0].pendingPromotion, true);

    // 验证瘦身版首轮底牌不含旧版「多次观察到的习惯提醒」膨胀段落
    const asstDir = service.home.effectiveAssistantPath(await service.home.readSettings());
    const briefing = service.readAssistantBriefingSection({
      agent: { session: { id: 'asst-1', header: { cwd: asstDir } } },
    });
    assert.ok(briefing.length <= 2400);
    assert.doesNotMatch(briefing, /冷轨|热轨|盲区晋升/);

    // 第 4 次：high 级预警触发拍肩创建原生会话
    const r4 = await service.runAssistantDream({ force: true, ignoreDelta: true, trigger: 'manual', allowNudge: true });
    assert.ok(r4.nudgeSessionId);
    assert.equal(env.createdSessions.length, 1);
    assert.equal(env.launchedPrompts.length, 1);

    // 24h 内冷却，不再重复拍肩；但开启 weekly cadence 后首次到期会触发节拍会话
    await service.updateSettings({
      assistant: { proactivity: { enabled: true, quietHours: '', cadence: 'weekly', nudgeEnabled: true } },
    });
    const r5 = await service.runAssistantDream({ force: true, ignoreDelta: true, trigger: 'manual', allowNudge: true });
    assert.ok(r5.nudgeSessionId);
    assert.equal(env.createdSessions.length, 2);
    assert.match(env.launchedPrompts[1].content[0].text, /每周复盘/);

    await service.closeRecallIndex();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('AssistantDreamer: inbox [待备料] 异步跑腿（每次限跑 1 条、注入 approval/policy=never、回写 inbox 与状态）', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-dream-prep-'));
  try {
    const controlRoot = path.join(root, 'control');
    const env = createDreamTestEnv();
    const appendedEvents = [];
    env.ctx.reflect.get = (name) => {
      if (name === 'agents') {
        return {
          get(sessionId) {
            return {
              session: {
                id: sessionId,
                append(type, data) {
                  appendedEvents.push({ sessionId, type, data });
                },
              },
            };
          },
        };
      }
      return null;
    };

    const service = new SuperagentFleetService({
      controlRoot,
      workspaceRegistry: env.workspaceRegistry,
      sessions: new SessionAdapter(env.ctx),
      getLlm: () => env.llm,
      now: env.now,
      pulseGitRunner: async () => ({ dirtyCount: 0, lastCommitAt: null, branch: 'main' }),
    });

    await service.bootstrap();
    const asst = await service.ensureAssistantWorkspace();
    const inboxPath = path.join(asst.path, '.memory', 'inbox.md');

    // 1. 无 [待备料] 条目时 0-Token 跳过
    const emptyRes = await service.runAssistantInboxPrep({ force: true });
    assert.equal(emptyRes.skipped, true);
    assert.equal(emptyRes.reason, 'no_prep_items');
    assert.equal(env.createdSessions.length, 0);

    // 2. 写入 2 条 [待备料]
    await writeFile(
      inboxPath,
      [
        '# Inbox',
        '',
        '## 待推进',
        '- [待备料] 调研 SQLite WAL 跨进程锁表现',
        '- [待备料] 对比 MCP Server 离线缓存方案',
        '',
      ].join('\n'),
      'utf8',
    );

    const statusBefore = await service.getAssistantStatus();
    assert.equal(statusBefore.pendingPrepCount, 2);

    // 3. 通过 HTTP 路由触发 1 次备料，验证仅消耗第 1 条且强制写了 approval/policy='never'
    const routes = buildRouteTable(service);
    const prepRoute = routes.find((r) => r.path === '/api/superagent-fleet/assistant/prep');
    assert.ok(prepRoute);

    const resp = await prepRoute.run({ force: true }, {}, { url: 'http://localhost/api/superagent-fleet/assistant/prep' });
    const body = await resp.json();
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.data.skipped, false);
    assert.equal(body.data.task, '调研 SQLite WAL 跨进程锁表现');
    assert.equal(body.data.remainingCount, 1);

    const sid = body.data.sessionId;
    assert.ok(appendedEvents.some((e) => e.sessionId === sid && e.type === 'sandbox/mode' && e.data?.mode === 'read-only'));
    assert.ok(appendedEvents.some((e) => e.sessionId === sid && e.type === 'approval/policy' && e.data?.policy === 'never'));
    assert.equal(service.isManagedReadonlyDelegationAgent(sid), true, '后台提前调研会话必须纳入只读守卫');
    assert.equal(service.checkReadonlyDelegationToolCall({ agent: { id: sid }, name: 'fleet_recall', args: { query: 'SQLite' } }), undefined);
    assert.equal(service.checkReadonlyDelegationToolCall({ agent: { id: sid }, name: 'read', args: { path: 'README.md' } }), undefined);
    assert.match(service.checkReadonlyDelegationToolCall({ agent: { id: sid }, name: 'bash', args: { command: 'rm -rf .' } }), /严禁调用/);
    assert.match(service.checkReadonlyDelegationToolCall({ agent: { id: sid }, name: 'write', args: { file_path: 'x.txt' } }), /严禁调用/);
    assert.match(service.checkReadonlyDelegationToolCall({ agent: { id: sid }, name: 'fleet_jump', args: { text: 'go' } }), /严禁调用/);
    assert.match(service.checkReadonlyDelegationToolCall({ agent: { id: sid }, name: 'fleet_assistant_memory_write', args: {} }), /严禁调用/);
    assert.match(service.checkReadonlyDelegationToolCall({ agent: { id: sid }, name: 'read', args: { path: '.env' } }), /敏感路径/);
    assert.equal(env.launchedPrompts.length, 1);
    assert.match(env.launchedPrompts[0].content[0].text, /调研 SQLite WAL 跨进程锁表现/);

    // 4. 守卫未挂载（fail-closed）：后台备料不得关闭审批（沿用宿主策略），但仍设 read-only 沙箱
    const unguardedService = new SuperagentFleetService({
      controlRoot,
      workspaceRegistry: env.workspaceRegistry,
      sessions: new SessionAdapter(env.ctx),
      getLlm: () => env.llm,
      now: env.now,
      pulseGitRunner: async () => ({ dirtyCount: 0, lastCommitAt: null, branch: 'main' }),
      readonlyGuardInstalled: false,
    });
    const prepRes2 = await unguardedService.runAssistantInboxPrep({ force: true });
    assert.equal(prepRes2.skipped, false);
    const sid2 = prepRes2.sessionId;
    assert.ok(appendedEvents.some((e) => e.sessionId === sid2 && e.type === 'sandbox/mode' && e.data?.mode === 'read-only'));
    assert.equal(
      appendedEvents.some((e) => e.sessionId === sid2 && e.type === 'approval/policy' && e.data?.policy === 'never'),
      false,
      '缺少 ctx.tools.guard 时不得下调审批策略',
    );
    await unguardedService.closeRecallIndex();

    // 迁移后写入落在 active.md，旧 inbox.md 原封保留不破坏
    const updatedActive = await readFile(path.join(asst.path, '.memory', 'active.md'), 'utf8');
    assert.match(updatedActive, new RegExp(`\\[已备料 → 见会话 ${sid}\\] 调研 SQLite WAL 跨进程锁表现`));
    assert.match(updatedActive, new RegExp(`\\[已备料 → 见会话 ${sid2}\\] 对比 MCP Server 离线缓存方案`));
    const untouchedInbox = await readFile(inboxPath, 'utf8');
    assert.match(untouchedInbox, /\[待备料\] 调研 SQLite WAL 跨进程锁表现/);

    const statusAfter = await service.getAssistantStatus();
    assert.equal(statusAfter.pendingPrepCount, 0);
    assert.equal(statusAfter.state.lastPrepSessionId, sid2);

    await service.closeRecallIndex();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('AssistantDreamer: recentDreams 仅保留最近 5 条记录并按最新优先排列', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-dream-hist-'));
  try {
    const controlRoot = path.join(root, 'control');
    let runNo = 0;
    const env = createDreamTestEnv({
      llmHandler: () => {
        runNo += 1;
        return JSON.stringify({
          journalBullets: [`第 ${runNo} 轮整理结论`],
          inboxItems: [`第 ${runNo} 轮灵感`],
          blindspotCandidates: [],
          staleMemoryNotes: [],
          nudge: { shouldNudge: false, severity: 'low', title: '', summary: '', reason: '' },
        });
      },
    });
    const service = new SuperagentFleetService({
      controlRoot,
      workspaceRegistry: env.workspaceRegistry,
      sessions: new SessionAdapter(env.ctx),
      getLlm: () => env.llm,
      now: env.now,
      pulseGitRunner: async () => ({ dirtyCount: 0, lastCommitAt: null, branch: 'main' }),
    });

    for (let i = 1; i <= 6; i += 1) {
      env.advanceMs(60_000);
      const r = await service.runAssistantDream({ force: true, ignoreDelta: true, allowNudge: false, trigger: 'manual' });
      assert.equal(r.ok, true);
      assert.equal(r.skipped, false);
    }

    const status = await service.getAssistantStatus();
    assert.equal(status.state.recentDreams.length, 5);
    assert.deepEqual(
      status.state.recentDreams.map((x) => x.journalBullets[0]),
      ['第 6 轮整理结论', '第 5 轮整理结论', '第 4 轮整理结论', '第 3 轮整理结论', '第 2 轮整理结论'],
    );
    assert.deepEqual(
      status.state.recentDreams.map((x) => x.inboxItems[0]),
      ['第 6 轮灵感', '第 5 轮灵感', '第 4 轮灵感', '第 3 轮灵感', '第 2 轮灵感'],
    );

    await service.closeRecallIndex();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('AssistantDreamer: active.md 真实期限到期提醒在 7 天内不重复骚扰（且脏仓库不再机械报警）', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-dream-dedup-'));
  try {
    const controlRoot = path.join(root, 'control');
    const repoDir = path.join(root, 'repo-stale');
    await mkdir(path.join(repoDir, '.memory'), { recursive: true });
    await writeFile(path.join(repoDir, '.memory', 'NOW.md'), '# NOW\n\n- Stale repo\n', 'utf8');

    const env = createDreamTestEnv({
      workspaces: [{ id: 'stale', path: repoDir, title: 'StaleRepo' }],
      nowIso: localIso(2026, 12, 16, 14, 0, 0),
    });
    const fakeGit = async (args) => {
      const cmd = args[0];
      if (cmd === 'rev-parse' && args[1] === '--show-toplevel') return { code: 0, stdout: `${repoDir}\n`, stderr: '' };
      if (cmd === 'rev-parse' && args[1] === '--abbrev-ref') return { code: 0, stdout: 'main\n', stderr: '' };
      if (cmd === 'status') return { code: 0, stdout: ' M a.js\n M b.js\n', stderr: '' };
      if (cmd === 'log' && args.includes('-1')) return { code: 0, stdout: '2026-12-01T10:00:00Z\n', stderr: '' };
      return { code: 1, stdout: '', stderr: '' };
    };
    const service = new SuperagentFleetService({
      controlRoot,
      workspaceRegistry: env.workspaceRegistry,
      sessions: new SessionAdapter(env.ctx),
      getLlm: () => env.llm,
      now: env.now,
      pulseGitRunner: fakeGit,
    });

    await service.adoptWorkspace({ workspaceId: 'stale' });
    await service.pulseRefresh();
    await service.updateSettings({
      assistant: { proactivity: { enabled: true, quietHours: '', idleMinutes: 5, cooldownMinutes: 15, nudgeEnabled: true, cadence: 'off' } },
    });

    // 只有脏仓库、无到期事项 -> 不再机械报警
    const rNoDue = await service.runAssistantDream({ force: true, ignoreDelta: true, trigger: 'auto', allowNudge: true });
    assert.equal(rNoDue.nudgeSessionId, null);
    assert.equal(env.createdSessions.length, 0);

    // 写入一条已过期限的 active.md 事项 -> 触发到期提醒并记录指纹
    await service.writeAssistantMemory({
      action: 'upsert_active',
      entryId: 'act-due1',
      title: '完成季度总结',
      status: 'active',
      due: '2026-12-15',
    });
    const r1 = await service.runAssistantDream({ force: true, ignoreDelta: true, trigger: 'auto', allowNudge: true });
    assert.ok(r1.nudgeSessionId);
    assert.equal(env.createdSessions.length, 1);
    const st1 = await service.home.readAssistantState();
    assert.ok(Object.keys(st1.nudgedSignalFingerprints).some((k) => k === 'due:act-due1:2026-12-15'));

    // 25 小时后（已过 24h 全局冷却，但在 7 天指纹去重期内），同一到期事项不再重复打扰
    env.advanceMs(25 * 3600 * 1000);
    const r2 = await service.runAssistantDream({ force: true, ignoreDelta: true, trigger: 'auto', allowNudge: true });
    assert.equal(r2.nudgeSessionId, null);
    assert.equal(env.createdSessions.length, 1);

    await service.closeRecallIndex();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
