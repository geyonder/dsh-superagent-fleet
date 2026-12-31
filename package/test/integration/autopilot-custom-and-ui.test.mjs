import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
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

function createMockRuntime() {
  const seenSystemPrompts = [];

  const sessionQueryService = {
    async listSessions() { return []; },
    async filterSessions() { return []; },
    async readTitleSnapshots(ids) {
      return ids.map((id) => ({ status: 'fulfilled', sessionId: id, value: { session: { id } } }));
    },
    async readSurface(sessionId) {
      return { session: { id: sessionId, cwd: null, title: null }, events: [] };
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
      async list() { return []; },
      async runtimeOf() { return { runtime: 'idle' }; },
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

  return { ctx, llm, seenSystemPrompts };
}

test('HTTP /assistant/dream-prompts：只读标准 Prompt、保存 dream-custom.md、密钥拦截、长度校验与清空删除', async () => {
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

    // 1. 初始读取返回内置标准 Prompt 且自定义偏好为空
    const r0 = await (await getRoute.run({}, {}, { url: 'http://localhost/api/superagent-fleet/assistant/dream-prompts' })).json();
    assert.equal(r0.ok, true);
    assert.equal(r0.data.standardSystemPrompt, STANDARD_DREAM_SYSTEM_PROMPT);
    assert.equal(r0.data.customMemoryPrompt, '');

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

    // 4. 正常保存写入 assistant/.memory/dream-custom.md
    const saveJson = await (await postRoute.run({
      customMemoryPrompt: '重点跟踪续费与域名到期日。',
    }, {}, { url: 'http://localhost/api/superagent-fleet/assistant/dream-prompts' })).json();
    assert.equal(saveJson.ok, true);
    assert.match(await readFile(path.join(assistantDir, '.memory', 'dream-custom.md'), 'utf8'), /重点跟踪续费/);

    // 5. 清空内容会删除对应文件，不留空文件噪音
    const clearJson = await (await postRoute.run({
      customMemoryPrompt: '   ',
    }, {}, { url: 'http://localhost/api/superagent-fleet/assistant/dream-prompts' })).json();
    assert.equal(clearJson.ok, true);
    assert.equal(existsSync(path.join(assistantDir, '.memory', 'dream-custom.md')), false);

    await service.closeRecallIndex();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('dream-custom.md 整理偏好注入实际 systemPrompt 且不破坏 JSON 输出与记忆落盘', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-dream-custom-e2e-'));
  try {
    const controlRoot = path.join(root, 'control');
    const globalMemoryRoot = path.join(root, 'global-memory');
    const assistantDir = path.join(globalMemoryRoot, 'assistant');
    await mkdir(path.join(assistantDir, '.memory'), { recursive: true });

    const runtime = createMockRuntime();
    const reg = createFakeWorkspaceRegistry([]);
    const service = new SuperagentFleetService({
      controlRoot,
      workspaceRegistry: reg,
      sessions: new SessionAdapter(runtime.ctx),
      getLlm: () => runtime.llm,
      now: () => localDate(2026, 12, 31, 14, 0),
    });
    await service.confirmBootstrap({ controlRoot, globalMemoryRoot, userConfirmed: true });
    await service.saveAssistantDreamPrompts({
      customMemoryPrompt: '财务续费事项务必保留精确到期日。',
    });

    const manualRes = await service.runAssistantDream({ force: true, ignoreDelta: true, trigger: 'manual' });
    assert.equal(manualRes.ok, true);
    assert.equal(manualRes.skipped, false);
    assert.equal(manualRes.activeUpdatedCount, 1);
    assert.equal(runtime.seenSystemPrompts.length, 1);
    assert.match(runtime.seenSystemPrompts[0], /## 用户自定义整理偏好/);
    assert.match(runtime.seenSystemPrompts[0], /财务续费事项务必保留精确到期日/);

    const activeMd = await readFile(path.join(assistantDir, '.memory', 'active.md'), 'utf8');
    assert.match(activeMd, /确认年度续费清单/);

    await service.closeRecallIndex();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('前端 UI 减法重构契约：2 区块解耦、去重去黑话、底部吸底保存条与 iPhone 移动端溢出防线', async () => {
  const repoRoot = path.resolve(import.meta.dirname, '../../..');
  const zh = JSON.parse(await readFile(path.join(repoRoot, 'package/locale/zh.json'), 'utf8'));
  const en = JSON.parse(await readFile(path.join(repoRoot, 'package/locale/en.json'), 'utf8'));
  const clientSrc = await readFile(path.join(repoRoot, 'package/client.js'), 'utf8');

  // 1. 清晰双区块命名与去黑话文案
  assert.equal(zh.assistantProactivityLabel, '🌙 后台记忆整理与同步');
  assert.equal(en.assistantProactivityLabel, '🌙 Background Memory & Sync');
  assert.equal(zh.assistantProactivityDreamNowBtn, '立即整理一次');
  assert.equal(en.assistantProactivityDreamNowBtn, 'Run now');
  assert.equal(zh.notifSectionTitle, '🔔 提醒与通知');
  assert.equal(en.notifSectionTitle, '🔔 Reminders & Notifications');

  // 2. 整理规则与偏好（仅保留只读标准 Prompt + dream-custom.md，不与 DSH 原生定时重造轮子）
  for (const tid of [
    'fleet-mem-auto-schedule',
    'fleet-mem-auto-scopes',
    'fleet-dream-custom-section',
    'fleet-dream-view-standard-btn',
    'fleet-dream-standard-prompt-modal',
    'fleet-dream-custom-memory-toggle',
    'fleet-dream-custom-memory-input',
    'fleet-notif-quiet-hours',
    'fleet-notif-quiet-hours-input',
  ]) {
    assert.ok(clientSrc.includes(tid), `missing data-testid: ${tid}`);
  }
  // 确认已彻底移除：? 问号按钮、自定义定时任务重复表单、重复的到期提醒与定期复盘 UI
  assert.doesNotMatch(clientSrc, /fleet-assistant-proactivity-help-btn/);
  assert.doesNotMatch(clientSrc, /fleet-dream-custom-task-/);
  assert.doesNotMatch(clientSrc, /fleet-dream-history-custom-task-open/);
  assert.doesNotMatch(clientSrc, /t\(['"]assistantProactivityCadenceLabel['"]\)/);
  assert.doesNotMatch(clientSrc, /t\(['"]assistantProactivityNudgeLabel['"]\)/);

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
