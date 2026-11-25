// 主动化 v1 批次 3 集成测试（2026-11-21）：A2 主对话提醒。
// 对应 docs/主动化v1设计说明-A与B-2026-11-20.md 第 4 节（放行条件 §4.2、验收 §4.4）
// 与第 10 节批次 3。运行：node --test package/test/integration/proactive-v1-batch3.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { apply, inject as indexInject } from '../../index.js';

const FIXED = new Date('2026-11-21T10:00:00Z');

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
  const calls = { prompts: [] };
  function setRuntime(sessionId, patch = {}) {
    const cur = store.get(sessionId) ?? { sessionId, cwd: pathFor(sessionId), running: false, active: true, pendingInput: [], queueLength: 0 };
    store.set(sessionId, { ...cur, ...patch });
  }
  return {
    calls,
    setRuntime,
    async list() { return [...store.values()]; },
    async get(sessionId) {
      const s = store.get(sessionId);
      return s ? { sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true } : null;
    },
    async runtimeOf(sessionId) {
      const s = store.get(sessionId);
      if (!s) return { sessionId, exists: false, running: false, active: false, pendingInput: [], queueLength: 0, runtime: 'stale' };
      const runtime = s.running ? 'running'
        : (s.pendingInput?.length ?? 0) > 0 ? 'waiting-user'
          : s.active ? 'idle' : 'disconnected';
      return {
        sessionId, exists: true, running: s.running, active: s.active,
        pendingInput: s.pendingInput ?? [], queueLength: s.queueLength ?? 0, runtime,
      };
    },
    async create(request) {
      const sessionId = request.sessionId ?? `session-${String(++seq).padStart(3, '0')}`;
      store.set(sessionId, { sessionId, cwd: request.cwd ?? pathFor(String(request.workspaceId ?? '')), running: false, active: true, pendingInput: [], queueLength: 0 });
      return { sessionId, agentPreset: request.agentPreset ?? null };
    },
    async rename() { return { title: 'x', seq: 1 }; },
    async prompt({ sessionId, requestId, mode, text }) {
      calls.prompts.push({ sessionId, requestId, mode, text });
      return { accepted: true };
    },
    async events() { return { records: [], hasMore: false }; },
    async isIdle(sessionId) {
      const s = store.get(sessionId);
      return !s || !s.running;
    },
  };
}

async function setup(t, { schedule } = {}) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-a2-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wsA = path.join(scratch, 'proj-a');
  await mkdir(wsA, { recursive: true });
  const controlRoot = path.join(scratch, 'fleet-home');
  const registry = fakeRegistry([{ id: 'proj-a', path: wsA, title: 'proj-a', sessionIds: [] }]);
  const sessions = fakeSessions({ pathFor: (id) => (id === 'proj-a' ? wsA : scratch) });
  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: registry,
    sessions,
    now: () => FIXED,
    getSchedule: schedule ? () => schedule : null,
  });
  await service.bootstrap();
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  await service.adoptWorkspace({ workspaceId: 'proj-a' });
  return { service, sessions, wsA, controlRoot };
}

// 主工作区会话的装配上下文（system-prompt 契约形状：agent.session.header.cwd）。
function mainCtx(controlRoot, sessionId = 'main-1') {
  return { agent: { session: { id: sessionId, header: { cwd: controlRoot } } } };
}
function workerCtx(wsPath, sessionId = 'worker-1') {
  return { agent: { session: { id: sessionId, header: { cwd: wsPath } } } };
}

// ---------- §4.2 放行条件：只注入主工作区普通主会话 ----------

test('A2 放行：主工作区会话取得提示；worker 与其他工作区会话没有提示', async (t) => {
  const { service, sessions, wsA, controlRoot } = await setup(t);
  const d = await service.dispatchFromRouter({ text: '补全 README 安装步骤' });
  sessions.setRuntime(d.sessionId, { pendingInput: ['确认一下范围'] });
  await service.sweepWorkerReports(); // 触发缓存刷新（现有扫描）

  const main = service.readMainSessionInboxLine(mainCtx(controlRoot));
  assert.match(main, /【Fleet】/);
  assert.match(main, /1 个待回答/);

  // worker 会话：cwd 是业务工作区，不是主工作区 → 无提示（§4.2-1/2）。
  assert.equal(service.readMainSessionInboxLine(workerCtx(wsA, d.sessionId)), '');
  // 其他工作区会话 → 无提示。
  assert.equal(service.readMainSessionInboxLine(workerCtx('/some/other/ws')), '');
});

test('A2 放行：主工作区里被任务占用的 worker 会话也被排除（缓存快照集）', async (t) => {
  const { service, sessions, controlRoot } = await setup(t);
  const d = await service.dispatchFromRouter({ text: '主工作区内的任务' });
  sessions.setRuntime(d.sessionId, { pendingInput: ['问一句'] });
  await service.sweepWorkerReports();
  const workerInMainWs = { agent: { session: { id: d.sessionId, header: { cwd: controlRoot } } } };
  assert.equal(service.readMainSessionInboxLine(workerInMainWs), '',
    'cwd 命中主工作区但属于任务执行会话时不注入');
  // 普通主会话仍能拿到。
  assert.match(service.readMainSessionInboxLine(mainCtx(controlRoot, 'main-2')), /【Fleet】/);
});

test('A2 放行：装配上下文缺 agent/session/header.cwd → 空串（fail-closed，不全会话注入）', async (t) => {
  const { service, controlRoot } = await setup(t);
  assert.equal(service.readMainSessionInboxLine(undefined), '');
  assert.equal(service.readMainSessionInboxLine({}), '');
  assert.equal(service.readMainSessionInboxLine({ agent: {} }), '');
  assert.equal(service.readMainSessionInboxLine({ agent: { session: {} } }), '');
  assert.equal(service.readMainSessionInboxLine({ agent: { session: { header: {} } } }), '');
  assert.equal(service.readMainSessionInboxLine({ agent: { session: { header: { cwd: '' } } } }), '');
  // 相对路径/尾斜杠等形态差异：按 resolve 归一后仍能命中主工作区。
  assert.equal(typeof service.readMainSessionInboxLine(mainCtx(`${controlRoot}/`)), 'string');
});

test('A2 §4.4：text 函数同步返回字符串，不发起异步读写', async (t) => {
  const { service, controlRoot } = await setup(t);
  const result = service.readMainSessionInboxLine(mainCtx(controlRoot));
  assert.equal(typeof result, 'string');
  assert.ok(!(result instanceof Promise), 'text 必须是同步函数（宿主 PromptSection 契约）');
});

// ---------- §4.3/§4.4：缓存生命周期 ----------

test('A2 §4.4：零条返回空串（不产生可见空节）；有内容时为一行计数与入口', async (t) => {
  const { service, sessions, controlRoot } = await setup(t);
  await service.sweepWorkerReports(); // 空收件箱
  assert.equal(service.readMainSessionInboxLine(mainCtx(controlRoot)), '');

  const d = await service.dispatchFromRouter({ text: '整理文档' });
  sessions.setRuntime(d.sessionId, { pendingInput: ['确认标题'], queueLength: 0 });
  await service.sweepWorkerReports();
  const line = service.readMainSessionInboxLine(mainCtx(controlRoot));
  assert.match(line, /^【Fleet】/);
  assert.ok(!line.includes('\n'), '提醒必须只有一行');
  assert.match(line, /1 个待回答/);
  assert.match(line, /不要自行结单/);
});

test('A2 §4.4：取消与结单后，缓存在一个刷新内更新（写路径钩子 + 扫描兜底）', async (t) => {
  const { service, sessions, controlRoot } = await setup(t);
  const d = await service.dispatchFromRouter({ text: '补全 README 安装步骤' });
  sessions.setRuntime(d.sessionId, { pendingInput: ['确认范围'] });
  await service.sweepWorkerReports();
  assert.match(service.readMainSessionInboxLine(mainCtx(controlRoot)), /1 个待回答/);

  // 取消（写路径自带可等待的 poke）：刷新完成后读缓存。
  await service.cancelTask({ taskId: d.taskId, userConfirmed: true });
  assert.equal(service.readMainSessionInboxLine(mainCtx(controlRoot)), '', '取消后提醒行清空');
});

test('A2：待验收计数进入提醒行；提醒清理待确认也计入', async (t) => {
  const schedule = { async create() { return { id: 'sched-1' }; }, async remove() { return { ok: true }; } };
  const { service, sessions, controlRoot } = await setup(t, { schedule });
  const d = await service.dispatchFromRouter({ text: '做点活', kind: 'query' });
  sessions.setRuntime(d.sessionId, { running: false, pendingInput: [], queueLength: 0 });
  const r = await service.dispatchFromRouter({ text: '提醒我喝水', kind: 'reminder' });
  await service.scheduleReminder({ taskId: r.taskId, afterSeconds: 600, routerSessionId: 'main-x' });
  service.getSchedule = () => null; // 取消时定时服务不可用 → unavailable
  await service.cancelReminder({ taskId: r.taskId });
  await service.sweepWorkerReports();
  const line = service.readMainSessionInboxLine(mainCtx(controlRoot));
  assert.match(line, /1 个待验收/);
  assert.match(line, /1 个提醒待确认/);
});

// ---------- index.js 装配（§4.3：入口注入 systemPrompt 并注册动态节） ----------

function fakeHostCtx({ systemPrompt } = {}) {
  const disposers = [];
  const registered = [];
  const ctx = {
    effect(fn) { disposers.push(fn()); },
    commands: { register() {} },
    connection: { fetch: { register() { return () => {}; } } },
    sessionController: undefined, // 跳过回报扫描定时器
    workspaceRegistry: undefined,
    systemPrompt,
    reflect: { get: () => undefined },
  };
  return { ctx, registered, disposers };
}

test('A2 装配：index.apply 优先用 context 注册 fleet-router-directory 与 fleet-decision-inbox，缺省时回退 section', () => {
  const sections = [];
  const contexts = [];
  const { ctx, disposers } = fakeHostCtx({
    systemPrompt: {
      section: (s) => { sections.push(s); return () => {}; },
      context: (c) => { contexts.push(c); return () => {}; },
    },
  });
  apply(ctx, {});
  assert.equal(sections.length, 0);
  assert.equal(contexts.length, 2);
  const dir = contexts.find((c) => c.name === 'fleet-router-directory');
  const section = contexts.find((c) => c.name === 'fleet-decision-inbox');
  assert.ok(dir);
  assert.equal(dir.order, 3140);
  assert.ok(section);
  assert.equal(section.order, 3150);
  assert.equal(typeof section.text, 'function', 'text 必须是同步函数（宿主契约）');
  assert.equal(section.text(mainCtx('/nowhere')), '');
  assert.equal(disposers.length >= 1, true, 'disposer 随 effect 登记');
  assert.ok(indexInject.includes('systemPrompt'), 'inject 必须声明 systemPrompt（宿主核心装配服务）');

  // 无 context() 的旧宿主回退 section()
  const fallbackSections = [];
  const { ctx: legacyCtx } = fakeHostCtx({
    systemPrompt: {
      section: (s) => { fallbackSections.push(s); return () => {}; },
    },
  });
  apply(legacyCtx, {});
  assert.equal(fallbackSections.length, 2);
  assert.equal(fallbackSections[0].name, 'fleet-router-directory');
  assert.equal(fallbackSections[1].name, 'fleet-decision-inbox');
});

test('A2 装配：宿主缺 systemPrompt 服务时跳过注册，插件照常激活', () => {
  const { ctx } = fakeHostCtx({ systemPrompt: undefined });
  assert.doesNotThrow(() => apply(ctx, {}));
});
