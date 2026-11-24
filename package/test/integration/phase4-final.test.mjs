// 第四阶段集成测试：档位自动选择、写范围与敏感路径、主动通知、迁移工具、deprecated 标记、规模化。
// 契约来源：docs/archive/phase4/第四阶段技术方案.md 第 2-8 节。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { buildRouteTable } from '../../host/routes.js';

const FIXED = new Date('2026-11-19T10:00:00Z');

async function expectCode(fn, code) {
  await assert.rejects(fn, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    return true;
  });
}

function fakeRegistry(entries) {
  return {
    async create(p, title) {
      const found = entries.find((e) => e.path === p);
      if (found) return found;
      const ws = { id: 'ws-generated', path: p, title: title ?? '', sessionIds: [] };
      entries.push(ws);
      return ws;
    },
    get(id) { return entries.find((e) => e.id === id); },
    list() { return entries.slice(); },
    async resolveByPath(p) { return entries.find((e) => e.path === p) ?? undefined; },
  };
}

function fakeSessions({ pathFor = () => '/tmp/x' } = {}) {
  const store = new Map();
  let seq = 0;
  const calls = { created: [], prompts: [] };
  return {
    calls, store,
    async list() { return [...store.values()].map((s) => ({ sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true })); },
    async get(sessionId) { const s = store.get(sessionId); return s ? { sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true } : null; },
    async runtimeOf(sessionId) {
      const s = store.get(sessionId);
      if (!s) return { sessionId, exists: false, running: false, active: false, pendingInput: [], runtime: 'stale' };
      return { sessionId, exists: true, running: s.running, active: true, pendingInput: [], runtime: s.running ? 'running' : 'idle' };
    },
    async create(request) {
      const sessionId = request.sessionId ?? `session-${String(++seq).padStart(3, '0')}`;
      store.set(sessionId, { sessionId, cwd: request.cwd ?? pathFor(String(request.workspaceId ?? '')), running: false, events: [], title: null });
      calls.created.push(request);
      return { sessionId, agentPreset: request.agentPreset ?? null };
    },
    async rename({ sessionId, title }) { store.get(sessionId).title = title; return { title, seq: 1 }; },
    async prompt({ sessionId, requestId, mode, text }) {
      const s = store.get(sessionId);
      s.events.push({ event: { seq: s.events.length + 1, type: 'user/message', data: { source: { rpcId: requestId }, content: [{ type: 'text', text }] } } });
      s.running = true;
      calls.prompts.push({ sessionId, requestId, mode, text });
      return { accepted: true };
    },
    async events({ sessionId }) { return { records: store.get(sessionId)?.events ?? [], hasMore: false }; },
    async isIdle(sessionId) { return !store.get(sessionId)?.running; },
    async isBlankSession(sessionId) {
      const records = store.get(sessionId)?.events ?? [];
      return !records.some((r) => r.event?.type === 'turn/start');
    },
  };
}

async function setup(t, { tierPresets } = {}) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-m4-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wsA = path.join(scratch, 'proj-a');
  await mkdir(wsA, { recursive: true });
  const registry = fakeRegistry([{ id: 'proj-a', path: wsA, title: 'proj-a', sessionIds: [] }]);
  const sessions = fakeSessions({ pathFor: () => wsA });
  const service = new SuperagentFleetService({
    controlRoot: path.join(scratch, 'fleet-home'),
    workspaceRegistry: registry,
    sessions,
    now: () => FIXED,
    tierPresets,
  });
  await service.bootstrap();
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  await service.adoptWorkspace({ workspaceId: 'proj-a' });
  return { service, sessions, wsA, scratch };
}

// ---------- P4-1：档位自动选择 ----------

test('档位自动：方案类派发选 plan 意图、执行类选 execute；tierLog 记录 ≤20 条', async (t) => {
  const { service, sessions } = await setup(t, { tierPresets: { 2: 'preset-plan', 3: 'preset-exec' } });
  await sessions.create({ cwd: service.controlRoot });
  const r1 = await service.dispatchFromRouter({ text: '为登录重构写一个方案' });
  assert.equal(sessions.calls.created.at(-1).agentPreset, 'preset-plan', '方案类 → Tier-2');
  // 腾位后测执行类
  sessions.store.get(r1.sessionId).running = false;
  await service.cancelTask({ taskId: r1.taskId, userConfirmed: true, reason: '腾位' });
  await service.archiveTask({ taskId: r1.taskId, userConfirmed: true });
  const r2 = await service.dispatchFromRouter({ text: '修复登录页的样式错位' });
  assert.equal(sessions.calls.created.at(-1).agentPreset, 'preset-exec', '执行类 → Tier-3');
  const settings = await service.getSettings();
  const log = settings.settings.tierLog;
  assert.ok(log.length >= 2);
  assert.equal(log[0].taskId, r2.taskId);
  assert.equal(log[0].source, 'auto');
  assert.ok(log.length <= 20);
});

test('档位手动回退：tierPolicy.auto=false 时沿用 execute 且 source=manual', async (t) => {
  const { service, sessions } = await setup(t, { tierPresets: { 3: 'preset-exec' } });
  await service.updateSettings({ tierPolicy: { auto: false } });
  await sessions.create({ cwd: service.controlRoot });
  await service.dispatchFromRouter({ text: '写一个方案' });
  assert.equal(sessions.calls.created.at(-1).agentPreset, 'preset-exec');
  const settings = await service.getSettings();
  assert.equal(settings.settings.tierLog[0].source, 'manual');
});

// ---------- P4-2：写范围与敏感路径 ----------

test('写范围：确认后的 writeScopes 落任务并写进派发正文；缺省只读声明', async (t) => {
  const { service, sessions } = await setup(t);
  await sessions.create({ cwd: service.controlRoot });
  const r = await service.dispatchFromRouter({
    text: '重构登录页样式',
    writeScopes: ['src/login/**', 'docs/specs/login.md'],
  });
  const detail = await service.getTaskDetail(r.taskId);
  assert.deepEqual(detail.writeScopes, ['src/login/**', 'docs/specs/login.md']);
  const prompt = sessions.calls.prompts[0];
  assert.match(prompt.text, /只允许修改以下路径：src\/login\/\*\*, docs\/specs\/login\.md/);
  // 非法 scope 过滤。第二笔派发先撞上第一笔的活跃任务：P0-2 起在 createTask 之前
  // 结构化快速失败（WORKSPACE_BUSY），不再建任务/会话后由状态机拒绝。
  const r2 = await service.dispatchFromRouter({
    text: '再改一点', writeScopes: ['/abs/path', '../up', 'ok/rel.md'],
  }).catch((e) => e);
  if (r2 instanceof Error) {
    assert.equal(r2.code, 'WORKSPACE_BUSY'); // 工作区占用：前置预检
    assert.ok(r2.details?.blockingTaskId, '结构化阻塞信息必须带回');
    assert.ok(r2.details.blockingTaskId === r.taskId);
  } else {
    assert.deepEqual(r2.writeScopes ?? [], ['ok/rel.md']);
  }
});

test('敏感路径：正文出现 .ssh 等时加触碰确认提醒', async (t) => {
  const { service, sessions } = await setup(t);
  await sessions.create({ cwd: service.controlRoot });
  await service.dispatchFromRouter({ text: '检查 .ssh 目录的权限配置' });
  const prompt = sessions.calls.prompts.at(-1);
  assert.match(prompt.text, /敏感路径/);
  assert.match(prompt.text, /触碰前先向用户确认/);
});

// ---------- P4-3：主动通知 ----------

test('主动通知：notifyOnDone 开启时结单向主对话发一条；同任务只发一次；默认关', async (t) => {
  const { service, sessions } = await setup(t);
  await sessions.create({ cwd: service.controlRoot });
  const projBot = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'proj-a').projectBotId;
  const r = await service.dispatchFromRouter({ text: '要通知的活' });
  sessions.store.get(r.sessionId).running = false;
  const detail = await service.getTaskDetail(r.taskId);
  const plan = await service.getPlan(r.taskId);
  const filled = plan.text
    .replace('- [ ] `（验证命令）`｜退出状态：（待填）｜输出摘要：（待填）', '- [x] `npm test`｜退出状态：0｜输出摘要：通过')
    .replace('- [ ] 本次无架构或接口变更', '- [x] 本次无架构或接口变更');
  await service.updatePlan({ taskId: r.taskId, text: filled, expectedRevision: detail.revision, expectedPlanHash: plan.planHash });
  // 默认关：不发
  const promptsBefore = sessions.calls.prompts.length;
  await service.completeTask({ taskId: r.taskId, forceEvidenceNote: true });
  assert.equal(sessions.calls.prompts.length, promptsBefore, '默认关不通知');
  // 开启后：发一条固定格式
  await service.updateSettings({ notifyOnDone: true });
  const r2 = await service.dispatchFromRouter({ text: '第二个要通知的活' });
  sessions.store.get(r2.sessionId).running = false;
  const detail2 = await service.getTaskDetail(r2.taskId);
  const plan2 = await service.getPlan(r2.taskId);
  const filled2 = plan2.text
    .replace('- [ ] `（验证命令）`｜退出状态：（待填）｜输出摘要：（待填）', '- [x] `npm test`｜退出状态：0｜输出摘要：通过')
    .replace('- [ ] 本次无架构或接口变更', '- [x] 本次无架构或接口变更');
  await service.updatePlan({ taskId: r2.taskId, text: filled2, expectedRevision: detail2.revision, expectedPlanHash: plan2.planHash });
  const before2 = sessions.calls.prompts.length;
  await service.completeTask({ taskId: r2.taskId, forceEvidenceNote: true });
  assert.equal(sessions.calls.prompts.length, before2 + 1, '开启后发一条');
  const notifyPrompt = sessions.calls.prompts.at(-1);
  assert.match(notifyPrompt.text, /【Fleet 验收提醒】/);
  assert.match(notifyPrompt.text, /等你验收/);
  // 幂等：同任务再 complete 不重复发（routeCommit 允许 active→active，这里直接再调）
  await service.completeTask({ taskId: r2.taskId, forceEvidenceNote: true }).catch(() => {});
  const settings = await service.getSettings();
  assert.equal(settings.settings.notifiedTasks.filter((id) => id === r2.taskId).length, 1);
});

// ---------- P4-5：迁移工具 ----------

test('迁移：dryRun 预览 → 执行 → 幂等；报告落盘；旧目录改名不删除', async (t) => {
  const { service, scratch } = await setup(t);
  // 造旧胶囊
  const capsuleDir = path.join(service.controlRoot, '01-bots', 'nas-ops');
  await mkdir(capsuleDir, { recursive: true });
  await writeFile(path.join(capsuleDir, 'state.md'), `# 领域账本：@nas-ops

## 当前状态

DSM 7.2，部署目录 /volume1/apps。

## 端口表

8080 已分配给文档站。
`, 'utf8');
  await writeFile(path.join(capsuleDir, 'runbook.md'), '# 领域规约\n\n部署走群晖套件中心。\n', 'utf8');

  const dry = await service.migrateLegacyCapsules({ dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.plan.capsules.length, 1);
  assert.equal(dry.plan.capsules[0].profileEntries.length >= 2, true);
  assert.ok(existsSync(path.join(service.controlRoot, '01-bots')), '干跑不动目录');

  const applied = await service.migrateLegacyCapsules({ dryRun: false });
  assert.equal(applied.applied.length, 1);
  assert.equal(applied.applied[0].addedProfiles >= 2, true);
  assert.equal(applied.renamed, true);
  assert.ok(existsSync(path.join(service.controlRoot, '01-bots.migrated')), '旧目录改名留档');
  assert.ok(!existsSync(path.join(service.controlRoot, '01-bots')), '原目录已改名');

  const bot = await service.home.getBot('nas-ops');
  assert.ok(bot, '迁移生成同名 Fleet Bot');
  const memory = await service.getFleetBotMemory({ botId: 'nas-ops' });
  const profiles = memory.memory.entries.filter((e) => e.kind === 'profile' && e.source.type === 'legacy');
  assert.ok(profiles.length >= 2);
  assert.ok(profiles.some((e) => e.content.includes('DSM 7.2')));
  const instructions = await readFile(path.join(service.home.botDir('nas-ops'), 'instructions.md'), 'utf8');
  assert.match(instructions, /迁移自 01-bots\/nas-ops\/runbook\.md/);
  assert.match(instructions, /群晖套件中心/);
  const agentsDoc = await readFile(path.join(service.home.botDir('nas-ops'), 'AGENTS.md'), 'utf8');
  assert.match(agentsDoc, /# Bot：nas-ops/, 'AGENTS.md 投影随 instructions 刷新');

  // 幂等：再执行 → 没有可迁移的
  const again = await service.migrateLegacyCapsules({ dryRun: false });
  assert.equal(again.plan.capsules.length, 0, '目录已改名，再跑无目标');

  // 报告留痕
  const opsDir = path.join(service.controlRoot, '.fleet', 'operations');
  const reports = (await readdir(opsDir)).filter((n) => n.startsWith('migrate-legacy-'));
  assert.ok(reports.length >= 1);
});

// ---------- D-038 回归：迁移 origin 合法 + 隔离时不静默重建 ----------

test('回归 D-038a：迁移补的 origin=legacy 必须能通过 schema 校验（registry 不被隔离）', async (t) => {
  const { service, scratch } = await setup(t);
  const capsuleDir = path.join(service.controlRoot, '01-bots', 'legacy-c');
  await mkdir(capsuleDir, { recursive: true });
  await writeFile(path.join(capsuleDir, 'state.md'), '## 状态\n\n迁移验证条目。', 'utf8');
  await service.registerWorkspace({ workspaceId: 'legacy-ws', workspacePath: path.join(scratch, 'legacy-ws') }).catch(async () => {
    await mkdir(path.join(scratch, 'legacy-ws'), { recursive: true });
    await service.registerWorkspace({ workspaceId: 'legacy-ws', workspacePath: path.join(scratch, 'legacy-ws') });
  });
  // 造一个旧任务（origin 为 null 的第一阶段形态）
  await service.createTask({ workspaceId: 'legacy-ws', title: '旧任务' });
  await service.migrateLegacyCapsules({ dryRun: false });
  // 关键：迁移后 registry 必须仍可读（origin=legacy 合法），不进隔离区。
  const registry = await service.requireStore().readRegistry();
  assert.ok(registry.tasks.every((t) => t.payload.origin !== undefined));
  assert.ok(registry.tasks.some((t) => t.payload.origin === 'legacy'));
  assert.equal(existsSync(path.join(service.controlRoot, '.fleet', 'quarantine')), false
    || (await readdir(path.join(service.controlRoot, '.fleet', 'quarantine'))).filter((n) => n.startsWith('registry-')).length === 0,
    'registry 不得被隔离');
});

test('回归 D-038b：registry 缺失且隔离区有副本时，bootstrap 拒绝静默重建', async (t) => {
  const { service } = await setup(t);
  const { rename } = await import('node:fs/promises');
  const quarantineDir = path.join(service.controlRoot, '.fleet', 'quarantine');
  await mkdir(quarantineDir, { recursive: true });
  await rename(path.join(service.controlRoot, 'registry.json'), path.join(quarantineDir, 'registry-test-copy.json'));
  await expectCode(() => service.bootstrap(), 'REGISTRY_QUARANTINED');
  assert.ok(!existsSync(path.join(service.controlRoot, 'registry.json')), 'bootstrap 不得重新初始化');
});

// ---------- P4-4：deprecated 标记 ----------

test('P4-4 第三步：旧入口路由已移除（404），新路由不受影响', async (t) => {
  const { service } = await setup(t);
  const table = buildRouteTable(service);
  const call = async (method, p, body) => {
    const route = table.find((r) => r.method === method && r.path === `/api/superagent-fleet/${p}`);
    return route ? await route.run(body ?? {}, {}, { url: `http://localhost/api/superagent-fleet/${p}` }).then((r) => r.json()) : null;
  };
  // 旧任务表单/收件箱/旧胶囊/routeCommit 预览链路：路由删除（迁移已核对，D-031 §5 第三步）
  for (const [method, p] of [['POST', 'tasks'], ['POST', 'inbox/preview'], ['POST', 'inbox/create'], ['POST', 'bots/create'], ['POST', 'task/commit']]) {
    assert.equal(await call(method, p), null, `legacy route ${method} ${p} must be removed`);
  }
  // 保留：任务详情操作、交接、归档、飞行日志（三状态入口与后台在用）
  assert.ok(table.some((r) => r.path.endsWith('/task/complete')));
  assert.ok(table.some((r) => r.path.endsWith('/task/archive')));
  assert.ok(table.some((r) => r.path.endsWith('/task/auto-handoff')));
  // 新路由不带 deprecated 概念仍可用
  const home = await call('GET', 'home');
  assert.equal(home?.ok, true);
});

// ---------- P4-6：规模化 ----------

test('规模化：100 工作区登记 + 单 Bot 200 条记忆下，panelHome < 500ms、检索 < 200ms', async (t) => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-perf-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const service = new SuperagentFleetService({ controlRoot: path.join(scratch, 'home'), sessions: null, now: () => FIXED });
  await service.bootstrap();
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  // 100 工作区：直接改 registry（合成数据）
  const registryFile = path.join(scratch, 'home', 'registry.json');
  const raw = JSON.parse(await readFile(registryFile, 'utf8'));
  for (let i = 0; i < 100; i += 1) {
    raw.workspaces.push({ workspaceId: `ws-perf-${i}`, path: `/tmp/perf/ws-${i}`, registeredAt: FIXED.toISOString() });
    raw.tasks.push({
      taskId: `T-20261119-${String(i + 1).padStart(2, '0')}`, revision: 1,
      payload: {
        schemaVersion: 1, workspaceId: `ws-perf-${i}`, taskId: `T-20261119-${String(i + 1).padStart(2, '0')}`,
        title: `性能任务 ${i}`, status: 'completed', createdAt: FIXED.toISOString(), updatedAt: FIXED.toISOString(),
        reopenedFrom: null, planPath: `docs/active/T-20261119-${String(i + 1).padStart(2, '0')}/plan.md`,
        planHash: 'sha256:' + 'a'.repeat(64), docsBase: 'workspace', bots: [], fleetBots: [], ownerBotId: null,
        origin: 'router', modelTier: null, writeScopes: [], base: null, worktree: null,
        activeSessionId: null, sessions: [], operation: null, archive: null, lastError: null,
      },
    });
  }
  await writeFile(registryFile, JSON.stringify(raw), 'utf8');

  const bot = (await service.createFleetBot({ name: '性能 Bot', kind: 'expert' })).bot;
  for (let i = 0; i < 200; i += 1) {
    await service.addFleetMemory({ botId: bot.id, kind: 'experience', content: `经验条目 ${i}：部署步骤与验证结论记录`, source: 'task' });
  }

  const t0 = Date.now();
  const home = await service.panelHome();
  const panelMs = Date.now() - t0;
  assert.equal(home.ok, true);
  assert.ok(panelMs < 500, `panelHome ${panelMs}ms < 500ms`);

  const t1 = Date.now();
  const hits = await service.searchFleetMemory({ botId: bot.id, query: '部署步骤' });
  const searchMs = Date.now() - t1;
  assert.ok(hits.results.length >= 100, `检索命中 ${hits.results.length}`);
  assert.ok(searchMs < 200, `检索 ${searchMs}ms < 200ms`);
});
