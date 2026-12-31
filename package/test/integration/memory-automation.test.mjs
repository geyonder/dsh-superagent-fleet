import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';

import { SuperagentFleetService } from '../../host/service.js';
import { SessionAdapter } from '../../host/sessions.js';
import { buildRouteTable } from '../../host/routes.js';
import { MEMORY_AUTOMATION_PRESETS, normalizeMemoryAutomation } from '../../host/home.js';
import { computeNightKey, evaluateDreamScheduleGate } from '../../host/assistant-dreamer.js';
import { resolveDreamModelSlot } from '../../host/workspace-dreamer.js';
import { createFakeWorkspaceRegistry } from '../helpers/dsh040-fakes.mjs';

function localDate(year, month, day, hour, minute = 0) {
  return new Date(year, month - 1, day, hour, minute, 0);
}

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      LC_ALL: 'C',
      GIT_AUTHOR_NAME: 'Fleet Test',
      GIT_AUTHOR_EMAIL: 'fleet@example.test',
      GIT_COMMITTER_NAME: 'Fleet Test',
      GIT_COMMITTER_EMAIL: 'fleet@example.test',
    },
  }).trim();
}

test('memoryAutomation 配置归一化、旧 proactivity 无损迁移与快捷预设契约', () => {
  const migrated = normalizeMemoryAutomation(null, {
    enabled: true,
    quietHours: '22:30-07:30',
    idleMinutes: 40,
    cooldownMinutes: 120,
    cadence: 'weekly',
    nudgeEnabled: false,
  }, []);
  assert.equal(migrated.enabled, true);
  assert.equal(migrated.schedule.quietHours, '22:30-07:30');
  assert.equal(migrated.schedule.idleMinutes, 40);
  assert.equal(migrated.schedule.cooldownMinutes, 120);
  assert.equal(migrated.scopes.periodicReview, 'weekly');
  assert.equal(migrated.scopes.nudgeEnabled, false);
  assert.equal(migrated.gitSync.personalMemoryMode, 'commit');
  assert.equal(migrated.gitSync.workspaceDefaultMode, 'commit');

  assert.equal(MEMORY_AUTOMATION_PRESETS.saver.enabled, false);
  assert.equal(MEMORY_AUTOMATION_PRESETS.balanced.enabled, true);
  assert.equal(MEMORY_AUTOMATION_PRESETS.multi_device.gitSync.personalMemoryMode, 'sync');
  assert.equal(MEMORY_AUTOMATION_PRESETS.multi_device.gitSync.workspaceDefaultMode, 'sync');
});

test('evaluateDreamScheduleGate: 免打扰解耦（夜间定时/静默空闲放行、每晚仅 1 次、白天独立关闭与次日补跑）', () => {
  const baseMa = normalizeMemoryAutomation({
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
  });

  // 1. 02:15 处于免打扰时段，但命中夜间定时窗口 -> 放行夜间深度整理
  const gScheduled = evaluateDreamScheduleGate({
    memoryAutomation: baseMa,
    state: { lastNightlyDate: null },
    nowDate: localDate(2026, 12, 30, 2, 15),
    lastUserActivityAtMs: localDate(2026, 12, 30, 2, 15).getTime(),
  });
  assert.equal(gScheduled.shouldRun, true);
  assert.equal(gScheduled.mode, 'nightly');
  assert.equal(gScheduled.isNightly, true);
  assert.equal(gScheduled.inQuietHours, true);
  assert.equal(gScheduled.nightlyDateKey, '2026-12-30');

  // 2. 同晚 02:40 已跑过 -> 不重复跑，返回 quiet_hours
  const gSameNight = evaluateDreamScheduleGate({
    memoryAutomation: baseMa,
    state: { lastNightlyDate: '2026-12-30' },
    nowDate: localDate(2026, 12, 30, 2, 40),
    lastUserActivityAtMs: localDate(2026, 12, 30, 1, 0).getTime(),
  });
  assert.equal(gSameNight.shouldRun, false);
  assert.equal(gSameNight.reason, 'quiet_hours');

  // 3. 23:30 尚未到 02:00 -> quiet_hours
  const gBeforeNight = evaluateDreamScheduleGate({
    memoryAutomation: baseMa,
    state: { lastNightlyDate: null },
    nowDate: localDate(2026, 12, 29, 23, 30),
    lastUserActivityAtMs: localDate(2026, 12, 29, 22, 0).getTime(),
  });
  assert.equal(gBeforeNight.shouldRun, false);
  assert.equal(gBeforeNight.reason, 'quiet_hours');

  // 4. quiet_idle 模式：23:30 与次日 01:00 共享同一 nightKey，跨午夜只跑 1 次
  const nk1 = computeNightKey(localDate(2026, 12, 29, 23, 40), '23:00-08:00');
  const nk2 = computeNightKey(localDate(2026, 12, 30, 1, 10), '23:00-08:00');
  assert.equal(nk1, '2026-12-29');
  assert.equal(nk2, '2026-12-29');

  const quietIdleMa = normalizeMemoryAutomation({
    enabled: true,
    schedule: {
      daytimeIdleEnabled: false,
      idleMinutes: 25,
      nightlyEnabled: true,
      nightlyTriggerMode: 'quiet_idle',
      quietHours: '23:00-08:00',
    },
  });
  const gQiRun = evaluateDreamScheduleGate({
    memoryAutomation: quietIdleMa,
    state: { lastNightlyDate: null },
    nowDate: localDate(2026, 12, 29, 23, 40),
    lastUserActivityAtMs: localDate(2026, 12, 29, 23, 0).getTime(),
  });
  assert.equal(gQiRun.shouldRun, true);
  assert.equal(gQiRun.nightlyDateKey, '2026-12-29');

  // 5. 关闭白天空闲轻整理 -> 白天返回 daytime_disabled
  const gDayDisabled = evaluateDreamScheduleGate({
    memoryAutomation: quietIdleMa,
    state: { lastNightlyDate: '2026-12-29' },
    nowDate: localDate(2026, 12, 30, 14, 0),
    lastUserActivityAtMs: localDate(2026, 12, 30, 13, 0).getTime(),
  });
  assert.equal(gDayDisabled.shouldRun, false);
  assert.equal(gDayDisabled.reason, 'daytime_disabled');

  // 6. 关机错过 02:00，次日 10:00 空闲后触发 1 次唤醒补跑
  const gCatchUp = evaluateDreamScheduleGate({
    memoryAutomation: baseMa,
    state: { lastNightlyDate: '2026-12-29', lastDreamAt: localDate(2026, 12, 29, 18, 0).toISOString() },
    nowDate: localDate(2026, 12, 30, 10, 0),
    lastUserActivityAtMs: localDate(2026, 12, 30, 9, 20).getTime(),
  });
  assert.equal(gCatchUp.shouldRun, true);
  assert.equal(gCatchUp.mode, 'nightly_catchup');
  assert.equal(gCatchUp.nightlyDateKey, '2026-12-30');
});

test('resolveDreamModelSlot: 支持 auxiliary / profile / custom 与夜间强模型覆写', async () => {
  const settings = {
    modelRouting: {
      profiles: [
        { id: 'deep', name: 'Deep', provider: 'p-deep', model: 'm-deep' },
        { id: 'quick', name: 'Quick', provider: 'p-quick', model: 'm-quick' },
      ],
    },
    assistant: { model: { mode: 'profile', profileId: 'deep' } },
    memoryAutomation: normalizeMemoryAutomation({
      enabled: true,
      model: {
        mode: 'auxiliary',
        nightlyOverride: { mode: 'custom', slot: { provider: 'p-night', model: 'm-night-pro' } },
      },
    }),
  };

  const getAux = () => ({
    config: {
      model: { get: () => ({ provider: 'p-aux', model: 'm-aux-mini' }) },
      reasoningEffort: { get: () => 'low' },
    },
  });

  // 白天使用 auxiliary 省流模型
  const dayModel = await resolveDreamModelSlot({ settings, isNightly: false, getAuxiliaryModel: getAux });
  assert.equal(dayModel.slot.provider, 'p-aux');
  assert.equal(dayModel.slot.model, 'm-aux-mini');

  // 夜间使用 nightlyOverride 强模型
  const nightModel = await resolveDreamModelSlot({ settings, isNightly: true, getAuxiliaryModel: getAux });
  assert.equal(nightModel.slot.provider, 'p-night');
  assert.equal(nightModel.slot.model, 'm-night-pro');
});

test('端到端两阶段夜间整理：阶段 A 自动更新项目 .memory/+episodes+自动 push -> 阶段 B 更新并推送 global-memory -> 单仓覆写与一键回滚', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-2stage-e2e-'));
  try {
    const controlRoot = path.join(root, 'control');
    const projRemote = path.join(root, 'proj-remote.git');
    const projDir = path.join(root, 'proj-alpha');
    const projPeer = path.join(root, 'proj-peer');
    const personalRemote = path.join(root, 'personal-remote.git');
    const globalMemRoot = path.join(controlRoot, 'global-memory');
    const skippedDir = path.join(root, 'proj-skipped');

    // 初始化项目 bare remote + 本地仓
    await mkdir(projRemote, { recursive: true });
    git(projRemote, ['init', '--bare', '-b', 'main']);
    git(root, ['clone', projRemote, projDir]);
    git(projDir, ['config', 'user.name', 'Fleet Test']);
    git(projDir, ['config', 'user.email', 'fleet@example.test']);
    git(projDir, ['checkout', '-B', 'main']);
    await mkdir(path.join(projDir, '.memory'), { recursive: true });
    await writeFile(path.join(projDir, '.memory', 'NOW.md'), '# NOW（Alpha）\n\n> 更新日期：2026-12-28\n\n## 当前基线\n- 初始版本\n', 'utf8');
    await writeFile(path.join(projDir, '.memory', 'timeline.md'), '# Timeline\n\n- [2026-12-28] 初始化\n', 'utf8');
    await writeFile(path.join(projDir, 'app.js'), 'export const v = 1;\n', 'utf8');
    git(projDir, ['add', '.']);
    git(projDir, ['commit', '-m', 'init alpha']);
    git(projDir, ['push', '-u', 'origin', 'main']);

    // 业务推进：提交一条新代码 commit
    await writeFile(path.join(projDir, 'app.js'), 'export const v = 2;\n', 'utf8');
    git(projDir, ['add', 'app.js']);
    git(projDir, ['commit', '-m', 'feat: upgrade engine to v2']);
    git(projDir, ['push']);

    // 第二个项目（非 Git，将被单仓策略禁用）
    await mkdir(path.join(skippedDir, '.memory'), { recursive: true });
    await writeFile(path.join(skippedDir, '.memory', 'NOW.md'), '# NOW（Skipped）\n', 'utf8');

    // 初始化个人知识库 bare remote + global-memory Git 仓
    await mkdir(personalRemote, { recursive: true });
    git(personalRemote, ['init', '--bare', '-b', 'main']);
    await mkdir(controlRoot, { recursive: true });
    git(controlRoot, ['clone', personalRemote, globalMemRoot]);
    git(globalMemRoot, ['config', 'user.name', 'Fleet Test']);
    git(globalMemRoot, ['config', 'user.email', 'fleet@example.test']);
    git(globalMemRoot, ['checkout', '-B', 'main']);
    await writeFile(path.join(globalMemRoot, 'README.md'), '# Personal Vault\n', 'utf8');
    git(globalMemRoot, ['add', '.']);
    git(globalMemRoot, ['commit', '-m', 'init vault']);
    git(globalMemRoot, ['push', '-u', 'origin', 'main']);

    const nowTime = localDate(2026, 12, 30, 2, 10);
    const sessUpdatedMs = nowTime.getTime() - 60 * 60 * 1000;
    const workspaces = [
      { id: 'alpha', path: projDir, title: 'Alpha' },
      { id: 'skipped', path: skippedDir, title: 'Skipped' },
    ];
    const workspaceRegistry = createFakeWorkspaceRegistry(workspaces);

    const sessionsList = [
      { sessionId: 's-alpha-1', cwd: projDir, title: 'Alpha v2 架构拍板', updatedAtMs: sessUpdatedMs },
    ];
    const surfaceById = {
      's-alpha-1': [
        { type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: '我们对比下队列方案和直写方案' }] } },
        { type: 'assistant/message', seq: 2, data: { message: { content: [{ type: 'text', text: '队列方案更稳，避免并发锁冲突' }] } } },
        { type: 'user/message', seq: 3, data: { content: [{ type: 'text', text: '好，就拍板队列方案，淘汰直写方案' }] } },
        { type: 'assistant/message', seq: 4, data: { message: { content: [{ type: 'text', text: '已确认采用队列方案' }] } } },
        { type: 'user/message', seq: 5, data: { content: [{ type: 'text', text: '顺便把 v2 引擎上线' }] } },
      ],
    };

    const sessionQueryService = {
      async listSessions() {
        return sessionsList.map((s) => ({
          header: { id: s.sessionId, cwd: s.cwd, title: s.title, createdAt: s.updatedAtMs, updatedAt: s.updatedAtMs },
          live: true,
          persisted: true,
        }));
      },
      async filterSessions(filters) {
        const cwdClause = (filters ?? []).find((f) => f.kind === 'cwd');
        const allowed = cwdClause ? new Set(cwdClause.values.map((v) => path.resolve(v))) : null;
        return sessionsList
          .filter((s) => !allowed || allowed.has(path.resolve(s.cwd)))
          .map((s) => ({
            header: { id: s.sessionId, cwd: s.cwd, title: s.title, createdAt: s.updatedAtMs, updatedAt: s.updatedAtMs },
            live: true,
            persisted: true,
          }));
      },
      async readTitleSnapshots(ids) {
        return ids.map((id) => {
          const hit = sessionsList.find((s) => s.sessionId === id);
          return { status: 'fulfilled', sessionId: id, value: { session: { id }, title: hit?.title ? { text: hit.title } : undefined } };
        });
      },
      async readSurface(sessionId) {
        const hit = sessionsList.find((s) => s.sessionId === sessionId);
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
                  default: { provider: 'mock', model: 'mock-default' },
                  groups: [{ id: 'mock', name: 'Mock', models: [{ id: 'mock-night', name: 'Mock Night' }] }],
                };
              },
            };
          }
          return null;
        },
      },
      sessionController: {
        async list() { return sessionsList; },
        async runtimeOf() { return { runtime: 'idle' }; },
      },
    };

    const seenModels = [];
    const llm = {
      async prepareCall(cfg) {
        seenModels.push(`${cfg.provider}/${cfg.model}`);
        return {
          config: cfg,
          async *stream(options) {
            const sysText = String(options.system ?? '');
            if (sysText.includes('项目记忆后台自动整理助手')) {
              yield {
                type: 'text-delta',
                text: JSON.stringify({
                  changed: true,
                  summary: '升级 v2 引擎并拍板队列方案',
                  nowContent: '# NOW（Alpha）\n\n> 更新日期：2026-12-30\n\n## 当前基线\n- 已升级引擎至 v2 并拍板队列方案\n',
                  timelineNotes: ['升级引擎至 v2 并拍板队列架构'],
                  pitfallNotes: ['避免多进程直写锁冲突'],
                  decisionAppends: [],
                  episode: {
                    shouldArchive: true,
                    title: 'Alpha v2 队列架构拍板',
                    slug: 'alpha-v2-queue-arch',
                    summary: '拍板采用单队列方案替代直写方案，并完成 v2 引擎升级。',
                    rejectedAlternatives: ['多进程直写方案'],
                    userQuotes: ['好，就拍板队列方案，淘汰直写方案'],
                  },
                }),
              };
            } else {
              yield {
                type: 'text-delta',
                text: JSON.stringify({
                  activeUpdates: [{ op: 'upsert', title: '跟进 Alpha v2 引擎线上观测', status: 'active', project: 'Alpha' }],
                  knowledgeUpdates: [],
                  evidenceNotes: ['Alpha 已完成 v2 升级并自动同步项目记忆'],
                  blindspotCandidates: [],
                  staleMemoryNotes: [],
                  nudge: { shouldNudge: false, severity: 'low', title: '', summary: '', reason: '' },
                }),
              };
            }
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        };
      },
    };

    const service = new SuperagentFleetService({
      controlRoot,
      workspaceRegistry,
      sessions: new SessionAdapter(ctx),
      getLlm: () => llm,
      now: () => nowTime,
      pulseGitRunner: async () => ({ dirtyCount: 0, lastCommitAt: '2026-12-29T20:00:00Z', branch: 'main' }),
    });

    await service.adoptWorkspace({ workspaceId: 'alpha' });
    await service.adoptWorkspace({ workspaceId: 'skipped' });

    // 先初始化个人助理骨架并把初始文件提交到 global-memory，保持仓库干净以便测试 sync
    await service.ensureAssistantWorkspace();
    git(globalMemRoot, ['add', '.']);
    git(globalMemRoot, ['commit', '-m', 'init assistant scaffold']);
    git(globalMemRoot, ['push']);

    // 配置多设备全自动同步 + 独立自定义整理模型 + 单仓禁用 skipped
    await service.updateSettings({
      memoryAutomation: {
        enabled: true,
        model: { mode: 'custom', slot: { provider: 'mock', model: 'mock-night' } },
        schedule: {
          daytimeIdleEnabled: true,
          nightlyEnabled: true,
          nightlyTriggerMode: 'scheduled',
          nightlyTime: '02:00',
          quietHours: '23:00-08:00',
        },
        scopes: {
          assistantMemory: true,
          workspaceMemory: true,
          autoArchiveEpisodes: true,
          allowDecisionsAppend: false,
        },
        gitSync: {
          personalMemoryMode: 'sync',
          workspaceDefaultMode: 'sync',
          dirtyRepoPolicy: 'write_no_commit',
        },
      },
    });
    await service.updateWorkspaceRouting({
      workspaceId: 'skipped',
      memoryPolicy: { automation: 'disabled', gitSyncMode: 'off' },
    });

    // 凌晨 02:10（处于免打扰时段内）自动触发：应放行夜间深度整理并走完阶段 A -> 阶段 B
    const res = await service.runAssistantDream({ force: false, trigger: 'auto' });
    assert.equal(res.ok, true);
    assert.equal(res.skipped, false);
    assert.equal(res.mode, 'nightly');
    assert.equal(res.modelUsed, 'mock/mock-night');
    assert.equal(res.workspaceUpdatedCount, 1);
    assert.deepEqual(seenModels, ['mock/mock-night', 'mock/mock-night']);

    // 验证阶段 A 结果：项目记忆与 episode 落盘并已 push 到远端
    const alphaRes = res.workspaceResults.find((w) => w.workspaceId === 'alpha');
    assert.ok(alphaRes);
    assert.equal(alphaRes.status, 'updated');
    assert.equal(alphaRes.gitStatus, 'synced');
    assert.equal(alphaRes.pushed, true);
    assert.ok(alphaRes.commitHash);
    assert.ok(alphaRes.episodeFile && alphaRes.episodeFile.includes('alpha-v2-queue-arch'));
    assert.equal(existsSync(path.join(projDir, alphaRes.episodeFile)), true);

    // 验证另一台设备克隆 projRemote 立刻拿到自动推送的最新 NOW.md 与 episode
    git(root, ['clone', projRemote, projPeer]);
    assert.match(await readFile(path.join(projPeer, '.memory', 'NOW.md'), 'utf8'), /已升级引擎至 v2/);
    assert.equal(existsSync(path.join(projPeer, alphaRes.episodeFile)), true);

    // 验证阶段 B 结果：个人助理记忆更新且 global-memory 已自动 commit + push
    assert.equal(res.personalGitSync.status, 'synced');
    assert.equal(res.personalGitSync.pushed, true);
    assert.ok(res.personalGitSync.commitHash);

    // 验证 HTTP 一键回滚接口可安全回滚 Alpha 的自动记忆提交
    const routes = buildRouteTable(service);
    const rbRoute = routes.find((r) => r.path === '/api/superagent-fleet/assistant/dream/rollback');
    assert.ok(rbRoute);
    const rbResp = await rbRoute.run({
      target: 'workspace',
      workspaceId: 'alpha',
      commitHash: alphaRes.commitHash,
    }, {}, { url: 'http://localhost/api/superagent-fleet/assistant/dream/rollback' });
    const rbJson = await rbResp.json();
    assert.equal(rbJson.ok, true, JSON.stringify(rbJson));
    assert.equal(rbJson.data.method, 'git_revert');
    assert.doesNotMatch(await readFile(path.join(projDir, '.memory', 'NOW.md'), 'utf8'), /已升级引擎至 v2/);

    await service.closeRecallIndex();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('协议去询问化与前端产品级设置契约验证', async () => {
  const repoRoot = path.resolve(import.meta.dirname, '../../..');
  const requiredFiles = [
    path.join(repoRoot, 'skills/superagent-fleet-memory/SKILL.md'),
    path.join(repoRoot, 'package/host/workspace-memory.js'),
  ];
  const optionalPrivateFiles = [
    path.join(repoRoot, 'AGENTS.md'),
    path.join(repoRoot, '.agents/skills/memory-archive/SKILL.md'),
  ];
  for (const f of requiredFiles) {
    const content = await readFile(f, 'utf8');
    assert.doesNotMatch(content, /要顺手归档进|是否归档/, `${path.basename(f)} 不应保留事前询问归档文案`);
  }
  for (const f of optionalPrivateFiles) {
    if (!existsSync(f)) continue;
    const content = await readFile(f, 'utf8');
    assert.doesNotMatch(content, /要顺手归档进|是否归档/, `${path.basename(f)} 不应保留事前询问归档文案`);
  }

  const clientSrc = await readFile(path.join(repoRoot, 'package/client.js'), 'utf8');
  assert.match(clientSrc, /fleet-mem-auto-presets/);
  assert.match(clientSrc, /fleet-mem-auto-model/);
  assert.match(clientSrc, /fleet-mem-auto-gitsync/);
  assert.match(clientSrc, /fleet-mem-git-smart-sync/);
  assert.match(clientSrc, /fleet-git-smart-sync-now-btn/);
  assert.match(clientSrc, /fleet-ws-routing-memory-policy/);
  assert.match(clientSrc, /assistant\/dream\/rollback/);
  assert.match(clientSrc, /git\/smart-sync/);
  // 统一模型选择器契约：全部 6 处模型配置收口至 UnifiedModelPickerTrigger，不再残留档案原生下拉框
  assert.match(clientSrc, /function UnifiedModelPickerModal/);
  assert.match(clientSrc, /function UnifiedModelPickerTrigger/);
  assert.match(clientSrc, /fleet-unified-model-picker-modal/);
  assert.doesNotMatch(clientSrc, /fleet-default-profile-select|fleet-assistant-profile-select|fleet-ws-routing-tier/);
});
