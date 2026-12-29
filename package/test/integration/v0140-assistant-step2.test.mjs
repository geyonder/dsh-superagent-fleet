// v0.14.0 个人助理重构第二步全链路集成测试：
// 1. 目标驱动后台整理：直接推进 active.md（新增/更新/明确证据结项）、刷新 people/topics、追加 evidence；
//    同时受核心原则硬保护、遗忘墓碑防复活与密钥拦截兜底，并在 recentDreams 中可追溯。
// 2. 成品目录闭环：save_artifact 原子落盘 <assistantDir>/artifacts/ + 登记 .memory/artifacts/ + 进 recall 索引；
//    全链路遗忘同步清理成品文件、索引卡与检索缓存；upsert_knowledge 支持刷新 artifactPath 与 replaceBody。
// 3. 只读跨项目委托与结果回收：
//    - 严格拦截未接管工作区、无 subagents 能力诚实降级、并发上限；
//    - checkReadonlyToolCall 单调拒绝写/命令工具（含 bash/write/edit/fleet_jump）与 .env/.ssh 敏感路径；
//    - sync 模式直返脱敏调研报告；async 模式发起时写入 delegated 事项、完成后自动落盘成品并回写 active 事项与 evidence。

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { buildToolDefinitions } from '../../host/tools.js';
import { buildRouteTable } from '../../host/routes.js';
import { parseDreamJsonOutput } from '../../host/assistant-dreamer.js';
import { READONLY_DELEGATION_ALLOWLIST } from '../../host/assistant-delegation.js';
import { createFakeWorkspaceRegistry } from '../helpers/dsh040-fakes.mjs';

function createFakeLlm(respondFn) {
  let callCount = 0;
  return {
    getCallCount: () => callCount,
    prepareCall() {
      return {
        stream: async function* (streamReq) {
          callCount += 1;
          const userContent = streamReq?.messages?.[0]?.content;
          const inputText = Array.isArray(userContent)
            ? userContent.map((b) => b?.text ?? '').join('')
            : String(userContent ?? '');
          const text = typeof respondFn === 'function' ? respondFn({ input: inputText, system: streamReq?.system }, callCount) : respondFn;
          yield { type: 'text-delta', text };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  };
}

// createFakeWorkspaceRegistry imported from ../helpers/dsh040-fakes.mjs

function createFakeSessions(catalog) {
  const policies = new Map();
  const sandboxModes = new Map();
  return {
    policies,
    sandboxModes,
    list: async () => [],
    listSessionsForRecall: async () => [],
    modelCatalog: async () => catalog ?? {
      default: { provider: 'mock', model: 'think-1' },
      groups: [{ id: 'mock', models: [{ id: 'think-1' }] }],
    },
    setApprovalPolicy: (sessionId, policy) => {
      policies.set(sessionId, policy);
    },
    setSandboxMode: (sessionId, mode) => {
      sandboxModes.set(sessionId, mode);
    },
  };
}

test('v0.14.0 parseDreamJsonOutput: 解析目标驱动结构化字段并兼容旧字段与条数上限', () => {
  const raw = '```json\n' + JSON.stringify({
    activeUpdates: [
      { op: 'upsert', entryId: 'act-1', title: '推进认证重构', status: 'active', due: '2026-12-30', project: 'alpha' },
      { op: 'complete', entryId: 'act-2', title: '补发 npm 0.13.0', reason: '已发布上线' },
      { op: 'upsert', title: '事项3' },
      { op: 'upsert', title: '事项4' },
      { op: 'upsert', title: '事项5' },
      { op: 'upsert', title: '事项6超限应截断' },
    ],
    knowledgeUpdates: [
      { category: 'people', slug: 'alice', title: 'Alice', summary: '负责安全评审', content: '偏好先看威胁模型' },
      { category: 'topics', slug: 'homelab', title: 'HomeLab', summary: '测试机集群', content: 'mypc 已升级 Node 24.24' },
      { category: 'invalid-cat', title: '忽略', content: '无效分类' },
    ],
    evidenceNotes: ['拍板第一步先做纯只读文件检索', '禁用 bash 守住绝对边界'],
    journalBullets: ['兼容旧纪要'],
  }) + '\n```';

  const parsed = parseDreamJsonOutput(raw);
  assert.equal(parsed.activeUpdates.length, 5);
  assert.equal(parsed.activeUpdates[0].due, '2026-12-30');
  assert.equal(parsed.activeUpdates[1].op, 'complete');
  assert.equal(parsed.knowledgeUpdates.length, 2);
  assert.equal(parsed.knowledgeUpdates[0].category, 'people');
  assert.equal(parsed.evidenceNotes.length, 2);
  assert.deepEqual(parsed.journalBullets, ['兼容旧纪要']);
});

test('v0.14.0 目标驱动后台整理：自动更新 active.md / 知识地图 / evidence，并守住核心原则与遗忘墓碑', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-v0140-dream-'));
  try {
    const controlRoot = path.join(root, 'control');
    const repoDir = path.join(root, 'repo-alpha');
    await mkdir(path.join(repoDir, '.memory'), { recursive: true });
    await writeFile(path.join(repoDir, '.memory', 'NOW.md'), '# NOW\n\n- 完成登录模块单测并通过发布\n', 'utf8');

    let nowMs = Date.parse('2026-12-26T10:00:00Z');
    let capturedInput = null;
    const llm = createFakeLlm((req) => {
      capturedInput = JSON.parse(req.input);
      const existingAct = capturedInput.activeItems.find((x) => x.title.includes('补发 npm'));
      return JSON.stringify({
        activeUpdates: [
          { op: 'complete', entryId: existingAct?.id, title: '补发 npm 0.13.0', reason: '已完成发布' },
          { op: 'upsert', title: '整理 Q1 产品路线图', status: 'active', due: '2027-01-10', project: 'Alpha' },
          { op: 'upsert', title: '不要复活的绝密项目代号X', status: 'active' },
        ],
        knowledgeUpdates: [
          { category: 'people', slug: 'bob', title: 'Bob', summary: '负责前端架构', content: '周三对齐设计稿', confidence: 'fact' },
          { category: 'topics', slug: 'deploy', title: '发布流程', summary: '预发包验证闭环', content: '先打 tgz 再本地试用' },
          { category: 'topics', slug: 'secret-leak', title: '泄露测试', content: 'token sk-1234567890abcdef1234567890' },
        ],
        evidenceNotes: ['Alpha 登录单测已全绿并通过'],
        staleMemoryNotes: ['Alpha NOW.md 可补充发布日期'],
      });
    });

    const service = new SuperagentFleetService({
      controlRoot,
      workspaceRegistry: createFakeWorkspaceRegistry([{ id: 'ws-alpha', path: repoDir, title: 'Alpha' }]),
      sessions: createFakeSessions(),
      getLlm: () => llm,
      now: () => new Date(nowMs),
      pulseGitRunner: async () => ({ ok: true, dirtyCount: 0, lastCommitAt: '2026-12-26T09:00:00Z' }),
    });
    await service.home.ensureSkeleton();
    await service.adoptWorkspace({ workspaceId: 'ws-alpha', userConfirmed: true });

    // 先写入核心原则、一条待完成事项，并制造一条遗忘墓碑
    await service.writeAssistantMemory({
      action: 'upsert_core',
      section: 'principles',
      content: '绝不牺牲稳定性追热点',
      userConfirmed: true,
    });
    const added = await service.writeAssistantMemory({
      action: 'upsert_active',
      title: '补发 npm 0.13.0',
      status: 'active',
    });
    assert.ok(added.entryId);

    await service.forgetAssistantMemory({
      query: '绝密项目代号X',
      userConfirmed: true,
    });

    // 触发一次后台目标驱动整理
    const res = await service.runAssistantDream({ force: true, ignoreDelta: true, trigger: 'manual', allowNudge: false });
    assert.equal(res.ok, true);
    assert.equal(res.skipped, false);
    assert.equal(res.activeUpdatedCount, 2, 'completed 1 + added 1, forgotten item must be blocked');
    assert.equal(res.knowledgeUpdatedCount, 2, 'people/bob + topics/deploy applied, secret item blocked');
    assert.equal(res.evidenceAppended, 1);

    // 验证输入喂给了模型 activeItems 与 knowledgeMap
    assert.ok(Array.isArray(capturedInput.activeItems));
    assert.ok(capturedInput.activeItems.some((x) => x.id === added.entryId));

    // 验证落盘结果
    const overview = await service.readAssistantMemory({ layer: 'overview' });
    assert.ok(!overview.active.items.some((x) => x.title.includes('补发 npm')), '已完成事项已移出 active.md');
    assert.ok(overview.active.items.some((x) => x.title.includes('整理 Q1 产品路线图') && x.due === '2027-01-10'));
    assert.ok(!overview.active.items.some((x) => x.title.includes('绝密项目代号X')), '已遗忘关键词绝不复活');
    assert.ok(overview.knowledgeMap.people.some((p) => p.slug === 'bob'));
    assert.ok(overview.knowledgeMap.topics.some((t) => t.slug === 'deploy'));
    assert.ok(!overview.knowledgeMap.topics.some((t) => t.slug === 'secret-leak'), '含密钥条目已被拦截');

    // 验证核心原则纹丝未动，且后台角色直接改原则必抛 CORE_PRINCIPLES_PROTECTED
    assert.ok(overview.core.principles.some((p) => p.includes('绝不牺牲稳定性追热点')));
    await assert.rejects(
      () => service.writeAssistantMemory({
        action: 'upsert_core',
        section: 'principles',
        content: '后台偷偷加原则',
        callerRole: 'background',
        userConfirmed: true,
      }),
      (err) => err?.code === 'CORE_PRINCIPLES_PROTECTED',
    );

    // 验证 recentDreams 保留结构化明细
    const status = await service.getAssistantStatus();
    const rec = status.state.recentDreams[0];
    assert.ok(rec.activeUpdates.length >= 2);
    assert.ok(rec.knowledgeUpdates.length >= 2);
    assert.deepEqual(rec.evidenceNotes, ['Alpha 登录单测已全绿并通过']);

    await service.closeRecallIndex();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('v0.14.0 成品沉淀与全链路遗忘：save_artifact 落盘/登记/入索引，forget 同步清理成品文件', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-v0140-artifact-'));
  try {
    const controlRoot = path.join(root, 'control');
    const service = new SuperagentFleetService({
      controlRoot,
      workspaceRegistry: createFakeWorkspaceRegistry([]),
      sessions: createFakeSessions(),
      now: () => new Date('2026-12-26T12:00:00Z'),
    });
    await service.home.ensureSkeleton();

    const saved = await service.writeAssistantMemory({
      action: 'save_artifact',
      slug: 'auth-comparison',
      title: '认证方案对比报告',
      summary: '对比 Cookie 与 Token 两种方案的优劣',
      content: '## 结论\n\n推荐采用持久化 HttpOnly Cookie，包含完整回滚与风险分析。',
      project: 'Alpha',
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.doc, 'artifacts/auth-comparison.md');
    assert.equal(saved.artifactPath, 'artifacts/2026-12-26-auth-comparison.md');
    assert.ok(existsSync(saved.fullPath), '成品文件已落盘到 <assistantDir>/artifacts/');

    // 新窗口必达底牌与 read 工具均可查到成品
    const briefing = await service.refreshAssistantBriefingCache();
    assert.match(briefing, /认证方案对比报告/);
    const readDeliverable = await service.readAssistantMemory({ doc: 'artifacts/2026-12-26-auth-comparison.md' });
    assert.match(readDeliverable.content, /HttpOnly Cookie/);

    // fleet_recall 也能全文命中成品正文
    const recalled = await service.recallAssistantMemory({ mode: 'search', query: 'HttpOnly' });
    assert.ok((recalled.hits ?? []).some((h) => h.relPath === 'artifacts/2026-12-26-auth-comparison.md'));

    // upsert_knowledge 支持刷新 artifactPath 与 replaceBody
    await service.writeAssistantMemory({
      action: 'upsert_knowledge',
      category: 'artifacts',
      slug: 'auth-comparison',
      title: '认证方案对比报告 v2',
      summary: '已更新压测结论',
      content: '补充了并发压测结论',
      artifactPath: 'artifacts/2026-12-26-auth-comparison.md',
      replaceBody: true,
    });
    const updatedCard = await service.readAssistantMemory({ doc: 'artifacts/auth-comparison.md' });
    assert.match(updatedCard.content, /已更新压测结论/);
    assert.match(updatedCard.content, /补充了并发压测结论/);
    assert.doesNotMatch(updatedCard.content, /成品已落盘/);

    // 全链路遗忘按 doc 删除成品卡片时，联动删除 <assistantDir>/artifacts/ 下的成品原文件并清索引
    const dry = await service.forgetAssistantMemory({ doc: 'artifacts/auth-comparison.md', dryRun: true });
    assert.equal(dry.ok, true);
    assert.ok(dry.affectedFiles.some((f) => f.mode === 'delete-deliverable'));

    const forgot = await service.forgetAssistantMemory({ doc: 'artifacts/auth-comparison.md', userConfirmed: true });
    assert.equal(forgot.ok, true);
    assert.equal(existsSync(saved.fullPath), false, '成品原文件应随卡片一起删除');
    const recalledAfter = await service.recallAssistantMemory({ mode: 'search', query: 'HttpOnly' });
    assert.equal((recalledAfter.hits ?? []).length, 0, '遗忘后 recall 索引不得再命中成品');

    await service.closeRecallIndex();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('v0.14.0 只读跨项目委托：硬守卫拦截写与敏感路径、未接管拒绝、sync/async 全链路回收', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-v0140-delegate-'));
  try {
    const controlRoot = path.join(root, 'control');
    const adoptedRepo = path.join(root, 'repo-adopted');
    const unadoptedRepo = path.join(root, 'repo-unadopted');
    await mkdir(adoptedRepo, { recursive: true });
    await mkdir(unadoptedRepo, { recursive: true });

    const startedSpecs = [];
    let nextAsyncResolver = null;
    const fakeSubagents = {
      getProvider: (name) => (name === 'spawn' ? { name: 'spawn', continuable: true } : null),
      startActivation: async (spec) => {
        startedSpecs.push(spec);
        let disposed = false;
        const resultPromise = spec.label.includes('async') || nextAsyncResolver === 'hold'
          ? new Promise((resolve) => { nextAsyncResolver = resolve; })
          : Promise.resolve({
            stopReason: 'completed',
            output: [{ type: 'text', text: `## 调研结论\n已排查 ${spec.cwd}，发现 token 刷新存在 1 处竞态。secret=sk-abcdef1234567890abcdef123456` }],
          });
        return {
          childId: spec.childId,
          name: spec.childId,
          result: resultPromise,
          dispose: async () => { disposed = true; },
          get disposed() { return disposed; },
        };
      },
    };

    const sessions = createFakeSessions();
    const service = new SuperagentFleetService({
      controlRoot,
      workspaceRegistry: createFakeWorkspaceRegistry([
        { id: 'ws-adopted', path: adoptedRepo, title: 'AdoptedApp' },
        { id: 'ws-unadopted', path: unadoptedRepo, title: 'UnadoptedApp' },
      ]),
      sessions,
      getSubagents: () => fakeSubagents,
      now: () => new Date('2026-12-26T15:00:00Z'),
    });
    await service.home.ensureSkeleton();
    await service.adoptWorkspace({ workspaceId: 'ws-adopted', userConfirmed: true });

    const parentAgent = { id: 'assistant-session-live' };

    // 1. 严格拒绝未接管项目
    await assert.rejects(
      () => service.delegateReadonlyTask({ workspaceId: 'ws-unadopted', task: '查源码', parentAgent }),
      (err) => err?.code === 'WORKSPACE_NOT_ADOPTED',
    );

    // 2. sync 模式：返回脱敏调研报告 + 可选落盘成品
    const syncRes = await service.delegateReadonlyTask({
      workspaceId: 'ws-adopted',
      task: '排查 token 刷新逻辑',
      mode: 'sync',
      saveArtifact: true,
      parentAgent,
    });
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.status, 'completed');
    assert.match(syncRes.report, /token 刷新存在 1 处竞态/);
    assert.doesNotMatch(syncRes.report, /sk-abcdef1234567890/, '输出报告必须自动脱敏');
    assert.ok(syncRes.artifact?.artifactPath);
    assert.equal(startedSpecs[0].cwd, path.resolve(adoptedRepo));
    assert.equal(startedSpecs[0].maxDepth, 1);
    assert.equal(startedSpecs[0].delivery, 'caller');

    // 3. async 模式：发起时自动建 delegated 事项 + 守卫在运行期间精确拦截写工具与 .env
    nextAsyncResolver = 'hold';
    const asyncStart = await service.delegateReadonlyTask({
      workspaceId: 'AdoptedApp',
      task: '梳理队列背压风险',
      mode: 'async',
      parentAgent,
    });
    assert.equal(asyncStart.ok, true);
    assert.equal(asyncStart.status, 'running');
    assert.ok(asyncStart.activeEntryId);

    const activeChildId = startedSpecs[1].childId;
    assert.equal(service.isManagedReadonlyDelegationAgent(activeChildId), true);

    // 模拟 agent/created 回调自动设 sandbox/mode = 'read-only' 与 approval/policy = 'never'
    const createdRes = await service.handleAgentCreated({ agent: { id: activeChildId }, source: 'startup' });
    assert.equal(createdRes.reason, 'readonly-delegation');
    assert.equal(sessions.sandboxModes.get(activeChildId), 'read-only');
    assert.equal(sessions.policies.get(activeChildId), 'never');

    // 验证只读守卫放行允许的工具，拒绝 bash/write/str_replace_editor/fleet_jump 及 .env 敏感路径
    assert.equal(READONLY_DELEGATION_ALLOWLIST.has('bash'), false);
    assert.equal(service.checkReadonlyDelegationToolCall({ agent: { id: activeChildId }, name: 'read', args: { path: 'src/index.js' } }), undefined);
    assert.equal(service.checkReadonlyDelegationToolCall({ agent: { id: activeChildId }, name: 'grep', args: { pattern: 'queue' } }), undefined);
    assert.match(service.checkReadonlyDelegationToolCall({ agent: { id: activeChildId }, name: 'bash', args: { command: 'ls' } }), /严禁调用/);
    assert.match(service.checkReadonlyDelegationToolCall({ agent: { id: activeChildId }, name: 'str_replace_editor', args: {} }), /严禁调用/);
    assert.match(service.checkReadonlyDelegationToolCall({ agent: { id: activeChildId }, name: 'read', args: { path: '.env.local' } }), /敏感路径/);
    // 非受管普通会话完全不受影响
    assert.equal(service.checkReadonlyDelegationToolCall({ agent: { id: 'normal-session' }, name: 'bash', args: { command: 'ls' } }), undefined);

    // 模拟异步子任务完成，验证自动落盘成品 + 更新 active.md + 记录 recentDelegations
    nextAsyncResolver({
      stopReason: 'completed',
      output: [{ type: 'text', text: '背压分析完成：建议增加有界队列上限与丢弃告警。' }],
    });
    await service.waitForAssistantDelegations();

    assert.equal(service.isManagedReadonlyDelegationAgent(activeChildId), false, '完成后应释放受管句柄');
    const afterOverview = await service.readAssistantMemory({ layer: 'overview' });
    const recoveredItem = afterOverview.active.items.find((x) => x.id === asyncStart.activeEntryId);
    assert.ok(recoveredItem, '异步委托事项应在 active.md 中回收更新');
    assert.equal(recoveredItem.status, 'active', '完成后状态应由 delegated 切回 active');
    assert.match(recoveredItem.title, /已完成调研/);

    const delegations = await service.listAssistantDelegations();
    assert.equal(delegations.active.length, 0);
    assert.ok(delegations.recent.some((d) => d.id === asyncStart.delegationId && d.status === 'completed' && d.artifactPath));

    // 4. 验证工具定义与 HTTP 路由已正确注册
    const tools = buildToolDefinitions(service);
    assert.ok(tools.some((t) => t.name === 'fleet_delegate_readonly'));
    const routes = buildRouteTable(service);
    const listRoute = routes.find((r) => r.method === 'GET' && r.path === '/api/superagent-fleet/assistant/delegations');
    assert.ok(listRoute);
    const httpRes = await listRoute.run({}, {}, { url: 'http://localhost/api/superagent-fleet/assistant/delegations' });
    const httpJson = await httpRes.json();
    assert.equal(httpJson.ok, true);
    assert.ok(httpJson.data.recent.length >= 2);

    // 5. 无 subagents 宿主能力时诚实降级返回 DELEGATION_UNSUPPORTED
    const legacyService = new SuperagentFleetService({
      controlRoot: path.join(root, 'control-legacy'),
      workspaceRegistry: createFakeWorkspaceRegistry([{ id: 'ws-adopted', path: adoptedRepo, title: 'AdoptedApp' }]),
      sessions: createFakeSessions(),
      getSubagents: () => null,
    });
    await legacyService.home.ensureSkeleton();
    await legacyService.adoptWorkspace({ workspaceId: 'ws-adopted', userConfirmed: true });
    const unsupported = await legacyService.delegateReadonlyTask({ workspaceId: 'ws-adopted', task: '查源码', parentAgent });
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.code, 'DELEGATION_UNSUPPORTED');

    // 6. 缺少 ctx.tools.guard 时 fail-closed 拒绝启动委托，防止无守卫裸奔
    const unguardedService = new SuperagentFleetService({
      controlRoot: path.join(root, 'control-unguarded'),
      workspaceRegistry: createFakeWorkspaceRegistry([{ id: 'ws-adopted', path: adoptedRepo, title: 'AdoptedApp' }]),
      sessions: createFakeSessions(),
      getSubagents: () => subagents,
      readonlyGuardInstalled: false,
    });
    await unguardedService.home.ensureSkeleton();
    await unguardedService.adoptWorkspace({ workspaceId: 'ws-adopted', userConfirmed: true });
    const unguardedRes = await unguardedService.delegateReadonlyTask({ workspaceId: 'ws-adopted', task: '查源码', parentAgent });
    assert.equal(unguardedRes.ok, false);
    assert.equal(unguardedRes.code, 'DELEGATION_UNSUPPORTED');

    // 7. 内部只读摘要会话（空工具白名单）拒绝所有工具调用并在解除注册后恢复
    service.registerReadonlyBackgroundSession('internal-advisor-1', { kind: 'internal-advisor', allowlist: new Set(), maxToolCalls: 0 });
    assert.match(service.checkReadonlyDelegationToolCall({ agent: { id: 'internal-advisor-1' }, name: 'read', args: { path: 'a.js' } }), /严禁调用/);
    assert.match(service.checkReadonlyDelegationToolCall({ agent: { id: 'internal-advisor-1' }, name: 'bash', args: { command: 'ls' } }), /严禁调用/);
    service.unregisterReadonlyBackgroundSession('internal-advisor-1');
    assert.equal(service.checkReadonlyDelegationToolCall({ agent: { id: 'internal-advisor-1' }, name: 'read', args: { path: 'a.js' } }), undefined);

    await service.closeRecallIndex();
    await legacyService.closeRecallIndex();
    await unguardedService.closeRecallIndex();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
