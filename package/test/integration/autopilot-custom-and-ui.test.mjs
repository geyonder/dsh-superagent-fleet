import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';

import { SuperagentFleetService } from '../../host/service.js';
import { SessionAdapter } from '../../host/sessions.js';
import { buildRouteTable } from '../../host/routes.js';
import { STANDARD_DREAM_SYSTEM_PROMPT } from '../../host/assistant-dreamer.js';
import { createFakeWorkspaceRegistry } from '../helpers/dsh040-fakes.mjs';

function localDate(year, month, day, hour, minute = 0) {
  return new Date(year, month - 1, day, hour, minute, 0);
}

function createMockRuntime({ initialSessions = [], failLaunch = false } = {}) {
  const launchedPrompts = [];
  const renamedTitles = [];
  const seenSystemPrompts = [];
  let seq = 1;

  const sessionQueryService = {
    async listSessions() {
      return initialSessions.map((s) => ({
        header: { id: s.sessionId, cwd: s.cwd, title: s.title, createdAt: s.updatedAtMs, updatedAt: s.updatedAtMs },
        live: true,
        persisted: true,
      }));
    },
    async filterSessions() {
      return [];
    },
    async readTitleSnapshots(ids) {
      return ids.map((id) => ({ status: 'fulfilled', sessionId: id, value: { session: { id } } }));
    },
    async readSurface(sessionId) {
      const hit = initialSessions.find((s) => s.sessionId === sessionId);
      return {
        session: { id: sessionId, cwd: hit?.cwd ?? null, title: hit?.title ?? null },
        events: hit?.events ?? [],
      };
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
                default: { provider: 'mock', model: 'mock-default' },
                groups: [{ id: 'mock', name: 'Mock', models: [{ id: 'mock-default', name: 'Mock Default' }] }],
              };
            },
          };
        }
        return null;
      },
    },
    sessionController: {
      async list() { return initialSessions; },
      async runtimeOf() { return { runtime: 'idle' }; },
      async create({ cwd, workspaceId }) {
        if (failLaunch) throw new Error('MOCK_LAUNCH_BOOM');
        const id = `sess-custom-${seq++}`;
        return { sessionId: id, cwd, workspaceId };
      },
      async prompt(payload) {
        const text = payload?.content?.[0]?.text ?? '';
        launchedPrompts.push({ sessionId: payload?.sessionId ?? null, text });
        return { ok: true };
      },
      async rename({ sessionId, title }) {
        renamedTitles.push({ sessionId, title });
        return { ok: true, title };
      },
    },
  };

  const llm = {
    async prepareCall(cfg) {
      return {
        config: cfg,
        async *stream(options) {
          seenSystemPrompts.push(String(options.system ?? ''));
          yield {
            type: 'text-delta',
            text: JSON.stringify({
              activeUpdates: [{ op: 'upsert', title: '确认年度续费清单', status: 'active', due: '2027-01-15' }],
              knowledgeUpdates: [],
              evidenceNotes: ['已按自定义偏好记录续费事项'],
              blindspotCandidates: [],
              staleMemoryNotes: [],
              nudge: { shouldNudge: false, severity: 'low', title: '', summary: '', reason: '' },
            }),
          };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  };

  return { ctx, llm, launchedPrompts, renamedTitles, seenSystemPrompts };
}

test('HTTP /assistant/dream-prompts：只读标准 Prompt、保存双文件、密钥拦截、长度校验与清空删除', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-dream-prompts-'));
  try {
    const controlRoot = path.join(root, 'control');
    const globalMemoryRoot = path.join(root, 'global-memory');
    const assistantDir = path.join(globalMemoryRoot, 'assistant');
    await mkdir(assistantDir, { recursive: true });

    const { ctx, llm } = createMockRuntime();
    const reg = createFakeWorkspaceRegistry([]);
    const service = new SuperagentFleetService({
      controlRoot,
      workspaceRegistry: reg,
      sessions: new SessionAdapter(ctx),
      getLlm: () => llm,
      now: () => localDate(2026, 12, 31, 10, 0),
    });
    await service.confirmBootstrap({ controlRoot, globalMemoryRoot, userConfirmed: true });

    const routes = buildRouteTable(service);
    const getRoute = routes.find((r) => r.method === 'GET' && r.path === '/api/superagent-fleet/assistant/dream-prompts');
    const postRoute = routes.find((r) => r.method === 'POST' && r.path === '/api/superagent-fleet/assistant/dream-prompts');
    assert.ok(getRoute && postRoute);

    // 1. 初始读取返回内置标准 Prompt 且自定义内容为空
    const r0 = await (await getRoute.run({}, {}, { url: 'http://localhost/api/superagent-fleet/assistant/dream-prompts' })).json();
    assert.equal(r0.ok, true);
    assert.equal(r0.data.standardSystemPrompt, STANDARD_DREAM_SYSTEM_PROMPT);
    assert.equal(r0.data.customMemoryPrompt, '');
    assert.equal(r0.data.customAgentTaskPrompt, '');

    // 2. 含密钥的内容必须被拦截并返回 400 SECRET_DETECTED
    const secretResp = await postRoute.run({
      customMemoryPrompt: '请记录我的 key: sk-1234567890abcdefghijklmnop',
    }, {}, { url: 'http://localhost/api/superagent-fleet/assistant/dream-prompts' });
    assert.equal(secretResp.status, 400);
    const secretJson = await secretResp.json();
    assert.equal(secretJson.code, 'SECRET_DETECTED');
    assert.equal(existsSync(path.join(assistantDir, '.memory', 'dream-custom.md')), false);

    // 3. 超长内容被拦截并返回 400 INVALID_INPUT
    const tooLongResp = await postRoute.run({
      customMemoryPrompt: '超'.repeat(4001),
    }, {}, { url: 'http://localhost/api/superagent-fleet/assistant/dream-prompts' });
    assert.equal(tooLongResp.status, 400);
    assert.equal((await tooLongResp.json()).code, 'INVALID_INPUT');

    // 4. 正常保存写入 assistant/.memory/dream-custom.md 与 dream-agent-task.md
    const saveJson = await (await postRoute.run({
      customMemoryPrompt: '重点跟踪续费与域名到期日。',
      customAgentTaskPrompt: '请运行 node scripts/collect-my-edits.mjs 并汇报今天的新增记录。',
    }, {}, { url: 'http://localhost/api/superagent-fleet/assistant/dream-prompts' })).json();
    assert.equal(saveJson.ok, true);
    assert.match(await readFile(path.join(assistantDir, '.memory', 'dream-custom.md'), 'utf8'), /重点跟踪续费/);
    assert.match(await readFile(path.join(assistantDir, '.memory', 'dream-agent-task.md'), 'utf8'), /collect-my-edits\.mjs/);

    // 5. 清空内容会删除对应文件，不留空文件噪音
    const clearJson = await (await postRoute.run({
      customMemoryPrompt: '   ',
    }, {}, { url: 'http://localhost/api/superagent-fleet/assistant/dream-prompts' })).json();
    assert.equal(clearJson.ok, true);
    assert.equal(existsSync(path.join(assistantDir, '.memory', 'dream-custom.md')), false);
    assert.equal(existsSync(path.join(assistantDir, '.memory', 'dream-agent-task.md')), true);

    await service.closeRecallIndex();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('双层自定义闭环：dream-custom.md 拼接生效 + dream-agent-task.md 0 消耗护栏、no_delta 夜间放行、防重与异常隔离', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-dream-custom-e2e-'));
  try {
    const controlRoot = path.join(root, 'control');
    const globalMemoryRoot = path.join(root, 'global-memory');
    const assistantDir = path.join(globalMemoryRoot, 'assistant');
    await mkdir(path.join(assistantDir, '.memory'), { recursive: true });

    let fakeNow = localDate(2026, 12, 31, 2, 10); // 夜间窗口 02:10
    const runtime = createMockRuntime();
    const reg = createFakeWorkspaceRegistry([]);
    const service = new SuperagentFleetService({
      controlRoot,
      workspaceRegistry: reg,
      sessions: new SessionAdapter(runtime.ctx),
      getLlm: () => runtime.llm,
      now: () => fakeNow,
    });
    await service.confirmBootstrap({ controlRoot, globalMemoryRoot, userConfirmed: true });
    await service.updateSettings({
      memoryAutomation: {
        enabled: true,
        schedule: {
          daytimeIdleEnabled: true,
          idleMinutes: 25,
          cooldownMinutes: 180,
          nightlyEnabled: true,
          nightlyTriggerMode: 'scheduled',
          nightlyTime: '02:00',
          catchUpOnWake: true,
          quietHours: '23:00-08:00',
        },
        budget: { skipIfNoDelta: true },
        customAgentTask: { schedule: 'nightly_only' },
      },
    });

    // 场景 A：dream-agent-task.md 仅含注释/空白 -> 0 消耗跳过，不创建会话
    await writeFile(path.join(assistantDir, '.memory', 'dream-agent-task.md'), '<!-- 暂不启用 -->\n   \n', 'utf8');
    const skipEmpty = await service.runAssistantDream({ force: false, trigger: 'auto' });
    assert.equal(skipEmpty.ok, true);
    assert.equal(skipEmpty.skipped, true);
    assert.equal(skipEmpty.reason, 'no_delta');
    assert.equal(runtime.launchedPrompts.length, 0);

    // 场景 B：有任务但 schedule === 'off' -> 0 消耗跳过
    await writeFile(path.join(assistantDir, '.memory', 'dream-agent-task.md'), '运行 collect-my-edits.mjs 并顺手提交。', 'utf8');
    await service.updateSettings({
      memoryAutomation: {
        enabled: true,
        budget: { skipIfNoDelta: true },
        customAgentTask: { schedule: 'off' },
      },
    });
    const skipOff = await service.runAssistantDream({ force: false, trigger: 'auto' });
    assert.equal(skipOff.skipped, true);
    assert.equal(runtime.launchedPrompts.length, 0);

    // 场景 C：schedule === 'nightly_only'，虽无对话增量（no_delta），夜间窗口仍拉起一次个人助理会话
    await service.updateSettings({
      memoryAutomation: {
        enabled: true,
        schedule: {
          nightlyEnabled: true,
          nightlyTriggerMode: 'scheduled',
          nightlyTime: '02:00',
          quietHours: '23:00-08:00',
        },
        budget: { skipIfNoDelta: true },
        customAgentTask: { schedule: 'nightly_only' },
      },
    });
    const nightlyRes = await service.runAssistantDream({ force: false, trigger: 'auto' });
    assert.equal(nightlyRes.ok, true);
    assert.equal(nightlyRes.skipped, false);
    assert.equal(nightlyRes.customAgentTask?.dispatched, true);
    assert.ok(nightlyRes.customAgentTask?.sessionId);
    assert.equal(runtime.launchedPrompts.length, 1);
    assert.match(runtime.launchedPrompts[0].text, /collect-my-edits\.mjs/);
    assert.equal(runtime.renamedTitles.at(-1)?.title, '🌙 自定义例行任务（2026-12-31）');

    const stAfterNight = await service.home.readAssistantState();
    assert.equal(stAfterNight.lastCustomAgentTaskDate, '2026-12-31');
    assert.equal(stAfterNight.recentDreams[0]?.customAgentTask?.dispatched, true);
    assert.equal(stAfterNight.recentDreams[0]?.customAgentTask?.sessionId, nightlyRes.customAgentTask.sessionId);

    // 场景 D：同一晚再次触发，不再重复拉起自定义任务
    fakeNow = localDate(2026, 12, 31, 2, 30);
    const sameNightAgain = await service.runAssistantDream({ force: false, trigger: 'auto' });
    assert.equal(sameNightAgain.skipped, true);
    assert.equal(runtime.launchedPrompts.length, 1);

    // 场景 E：层 1 dream-custom.md 拼接到实际 systemPrompt + 层 2 抛错绝不阻塞标准记忆整理
    await service.saveAssistantDreamPrompts({
      customMemoryPrompt: '财务续费事项务必保留精确到期日。',
      customAgentTaskPrompt: '运行 collect-my-edits.mjs 并汇报。',
    });
    const failingRuntime = createMockRuntime({ failLaunch: true });
    const failingService = new SuperagentFleetService({
      controlRoot,
      workspaceRegistry: reg,
      sessions: new SessionAdapter(failingRuntime.ctx),
      getLlm: () => failingRuntime.llm,
      now: () => localDate(2026, 12, 31, 14, 0),
    });
    const manualRes = await failingService.runAssistantDream({ force: true, ignoreDelta: true, trigger: 'manual' });
    assert.equal(manualRes.ok, true);
    assert.equal(manualRes.skipped, false);
    assert.equal(manualRes.activeUpdatedCount, 1);
    assert.equal(failingRuntime.seenSystemPrompts.length, 1);
    assert.match(failingRuntime.seenSystemPrompts[0], /## 用户自定义整理偏好/);
    assert.match(failingRuntime.seenSystemPrompts[0], /财务续费事项务必保留精确到期日/);
    // 自定义任务虽抛出 MOCK_LAUNCH_BOOM，但已被隔离记录且未阻塞记忆写入
    assert.equal(manualRes.customAgentTask?.dispatched, false);
    assert.match(String(manualRes.customAgentTask?.error ?? ''), /MOCK_LAUNCH_BOOM/);
    const activeMd = await readFile(path.join(assistantDir, '.memory', 'active.md'), 'utf8');
    assert.match(activeMd, /确认年度续费清单/);

    await service.closeRecallIndex();
    await failingService.closeRecallIndex();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('前端 UI 契约：更名文案、个人定制区、底部吸底保存条与 iPhone 移动端溢出防线', async () => {
  const repoRoot = path.resolve(import.meta.dirname, '../../..');
  const zh = JSON.parse(await readFile(path.join(repoRoot, 'package/locale/zh.json'), 'utf8'));
  const en = JSON.parse(await readFile(path.join(repoRoot, 'package/locale/en.json'), 'utf8'));
  const clientSrc = await readFile(path.join(repoRoot, 'package/client.js'), 'utf8');

  // 1. 板块更名与文案统一
  assert.equal(zh.assistantProactivityLabel, '🌙 后台值守与例行任务');
  assert.equal(en.assistantProactivityLabel, '🌙 Background Autopilot & Routines');
  assert.equal(zh.assistantProactivityDreamNowBtn, '立即运行一轮');
  assert.equal(en.assistantProactivityDreamNowBtn, 'Run now');

  // 2. 个人定制区与只读标准 Prompt 弹窗
  for (const tid of [
    'fleet-dream-custom-section',
    'fleet-dream-view-standard-btn',
    'fleet-dream-standard-prompt-modal',
    'fleet-dream-custom-memory-toggle',
    'fleet-dream-custom-memory-input',
    'fleet-dream-custom-task-toggle',
    'fleet-dream-custom-task-input',
    'fleet-dream-custom-task-schedule-',
    'fleet-dream-history-custom-task-open',
  ]) {
    assert.ok(clientSrc.includes(tid), `missing data-testid: ${tid}`);
  }
  assert.match(clientSrc, /assistant\/dream-prompts/);

  // 3. 移除两处分散小保存按钮，改为底部悬浮未保存条
  assert.doesNotMatch(clientSrc, /testid:\s*['"]fleet-routing-save['"]/);
  assert.doesNotMatch(clientSrc, /testid:\s*['"]fleet-setting-save['"]/);
  assert.match(clientSrc, /fleet-settings-unsaved-bar/);
  assert.match(clientSrc, /fleet-settings-discard-btn/);
  assert.match(clientSrc, /fleet-settings-save-all-btn/);
  assert.match(clientSrc, /\.fleet-sticky-save-bar\s*\{[\s\S]*?position:\s*sticky;/);

  // 4. iPhone 移动端容器锁死（overflow-x: clip 兼容 sticky）+ 模型选择条截断修复
  assert.match(clientSrc, /\.fleet-page\s*\{[\s\S]*?overflow-x:\s*clip;[\s\S]*?overscroll-behavior-x:\s*contain;/);
  assert.match(clientSrc, /\.fleet-inner\s*\{[\s\S]*?width:\s*100%;[\s\S]*?min-width:\s*0;/);
  assert.match(clientSrc, /\.fleet-routing-box\s*\{[\s\S]*?min-width:\s*0;[\s\S]*?max-width:\s*100%;[\s\S]*?overflow:\s*hidden;/);
  assert.match(clientSrc, /\.fleet-model-picker-btn\s*\{[\s\S]*?min-width:\s*0;[\s\S]*?max-width:\s*100%;[\s\S]*?overflow:\s*hidden;/);
  assert.doesNotMatch(clientSrc, /^\s*width:\s*(?:280|340)px;/m);

  // UnifiedModelPickerTrigger 内层 summary .fleet-row 必须带 flex: 1 与 minWidth: 0
  const umpStart = clientSrc.indexOf('function UnifiedModelPickerTrigger');
  const umpEnd = clientSrc.indexOf('function ProfileEditorModal', umpStart);
  assert.ok(umpStart > 0 && umpEnd > umpStart);
  const umpSrc = clientSrc.slice(umpStart, umpEnd);
  assert.match(umpSrc, /flex:\s*1,\s*minWidth:\s*0,\s*maxWidth:\s*'100%'/);
});
