// 主动化 v1 批次 4 集成测试（2026-11-21）：B1 项目事实采集——手动实验。
// 对应 docs/主动化v1设计说明-A与B-2026-11-20.md 第 8 节（验收 §8.7）与第 10 节批次 4。
// 运行：node --test package/test/integration/proactive-v1-batch4.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { collectWorkspaceFacts, runPulseCollection, countPorcelainLines, selfObservationPrefix, classifyGitFailure } from '../../host/pulse.js';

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
  function put(sessionId, patch = {}) {
    store.set(sessionId, {
      sessionId, cwd: pathFor(sessionId), running: false, active: true,
      pendingInput: [], queueLength: 0, updatedAt: FIXED.getTime(), ...patch,
    });
  }
  return {
    put,
    async list() { return [...store.values()]; },
    async get(sessionId) {
      const s = store.get(sessionId);
      return s ? { sessionId: s.sessionId, cwd: s.cwd, running: s.running, agentAvailable: true } : null;
    },
    async runtimeOf(sessionId) {
      const s = store.get(sessionId);
      if (!s) return { sessionId, exists: false, running: false, active: false, pendingInput: [], queueLength: 0, runtime: 'stale' };
      const runtime = s.running ? 'running' : (s.queueLength ?? 0) > 0 ? 'idle' : s.active ? 'idle' : 'disconnected';
      return {
        sessionId, exists: true, running: s.running, active: s.active,
        pendingInput: s.pendingInput ?? [], queueLength: s.queueLength ?? 0, runtime,
      };
    },
    async create(request) {
      const sessionId = request.sessionId ?? `session-${String(++seq).padStart(3, '0')}`;
      put(sessionId, { cwd: request.cwd ?? pathFor(String(request.workspaceId ?? '')) });
      return { sessionId, agentPreset: request.agentPreset ?? null };
    },
    async rename() { return { title: 'x', seq: 1 }; },
    async prompt() { return { accepted: true }; },
    async events() { return { records: [], hasMore: false }; },
    async isIdle(sessionId) {
      const s = store.get(sessionId);
      return !s || !s.running;
    },
  };
}

// git 假件：按 args 首段分派；简写 'not_git'/'empty_repo'/'timeout'/'permission'。
function fakeGit(handlers = {}) {
  const calls = [];
  const run = async (args, opts) => {
    calls.push({ args, opts });
    const head = args[0];
    const h = handlers[head] ?? ((a, o) => defaultGitReply(a, o));
    const reply = await h(args, opts);
    if (reply === 'not_git') return { code: 128, stdout: '', stderr: 'fatal: not a git repository (or any of the parent directories): .git' };
    if (reply === 'empty_repo') return { code: 128, stdout: '', stderr: "fatal: your current branch 'main' does not have any commits yet" };
    if (reply === 'timeout') return { code: null, stdout: '', stderr: '', killed: true };
    if (reply === 'permission') return { code: 128, stdout: '', stderr: 'fatal: detected dubious ownership or Permission denied' };
    return reply;
  };
  return { calls, run };
}

function defaultGitReply(args, opts) {
  if (args[0] === 'rev-parse') return { code: 0, stdout: `${opts.cwd}\n`, stderr: '' };
  if (args[0] === 'status') return { code: 0, stdout: ' M a.txt\n?? b.txt\n', stderr: '' };
  if (args[0] === 'log') return { code: 0, stdout: '2026-11-21T09:00:00+08:00\n', stderr: '' };
  return { code: 0, stdout: '', stderr: '' };
}

// ---------- pulse.js 单元面 ----------

test('B1 采集：ok——脏改动数、最后提交时间；status/log 带 pathspec 限定到工作区', async () => {
  const git = fakeGit();
  const fact = await collectWorkspaceFacts({
    workspaceId: 'proj-a', wsPath: '/tmp/proj-a', controlRoot: '/tmp/fleet-home',
    git: git.run, sessionsInfo: { activeSessions: 1, lastSessionActivityAt: '2026-11-21T09:30:00.000Z' },
    timeoutMs: 2000,
  });
  assert.equal(fact.status, 'ok');
  assert.equal(fact.dirtyCount, 2);
  assert.equal(fact.lastCommitAt, '2026-11-21T09:00:00+08:00');
  assert.equal(fact.activeSessions, 1);
  assert.equal(fact.lastSessionActivityAt, '2026-11-21T09:30:00.000Z');
  const statusCall = git.calls.find((c) => c.args[0] === 'status');
  assert.deepEqual(statusCall.args.slice(0, 4), ['status', '--porcelain', '--', '.'],
    'status 必须 pathspec 限定到工作区（§8.4 子目录规则）');
  const logCall = git.calls.find((c) => c.args[0] === 'log');
  assert.deepEqual(logCall.args.slice(-2), ['--', '.'], '最后提交时间也必须限定到工作区');
});

test('B1 采集：not_git / empty_repo / timeout / permission_denied 各归其位', async () => {
  const common = { controlRoot: '/tmp/fleet-home', sessionsInfo: {}, timeoutMs: 2000 };
  const notGit = await collectWorkspaceFacts({ workspaceId: 'x', wsPath: '/tmp/a', git: fakeGit({ 'rev-parse': () => 'not_git' }).run, ...common });
  assert.equal(notGit.status, 'not_git');

  const empty = await collectWorkspaceFacts({
    workspaceId: 'x', wsPath: '/tmp/b',
    git: fakeGit({ log: () => 'empty_repo' }).run, ...common,
  });
  assert.equal(empty.status, 'empty_repo');
  assert.equal(empty.dirtyCount, 2, '空仓库的未提交改动数仍是事实');
  assert.equal(empty.lastCommitAt, null);

  const timedOut = await collectWorkspaceFacts({ workspaceId: 'x', wsPath: '/tmp/c', git: fakeGit({ status: () => 'timeout' }).run, ...common });
  assert.equal(timedOut.status, 'timeout');

  const denied = await collectWorkspaceFacts({ workspaceId: 'x', wsPath: '/tmp/d', git: fakeGit({ 'rev-parse': () => 'permission' }).run, ...common });
  assert.equal(denied.status, 'permission_denied');
});

test('B1 §8.6：主工作区自观察过滤——快照目录不算新改动；无法排除时降级', () => {
  assert.equal(selfObservationPrefix({ wsPath: '/repo', controlRoot: '/repo/fleet-home' }), 'fleet-home/pulse');
  assert.equal(selfObservationPrefix({ wsPath: '/repo', controlRoot: '/repo' }), 'pulse');
  assert.equal(selfObservationPrefix({ wsPath: '/repo', controlRoot: '/elsewhere' }), null);

  // 普通 + 过滤前缀下的行
  const out = [
    ' M a.txt',
    '?? fleet-home/pulse/2026-11-21T10_00_00Z.json'.replace(/_/g, ':'),
    '?? fleet-home/registry.json',
    '?? docs/notes.md',
  ].join('\n');
  const counted = countPorcelainLines(out, 'fleet-home/pulse');
  assert.equal(counted.count, 3, '快照写入被过滤，其余改动如实计数');
  assert.equal(counted.degraded, false);

  // 前缀含需转义字符且路径带引号：无法可靠排除 → degraded
  const degraded = countPorcelainLines(
    ' M "\u6f22\u5b57 \u76ee\u5f55/file.txt"\n?? "fleet h\u00e4ll/pulse/x.json"\n',
    'fleet h\u00e4ll/pulse',
  );
  assert.equal(degraded.degraded, true);
  assert.equal(degraded.count, 2);
});

test('B1 §8.6：自观察过滤按目录边界匹配——前缀不吞同级同名文件', () => {
  // 控制目录即工作区时前缀是 'pulse'：pulse/ 下的快照被过滤，但同级的
  // pulse.js、pulse-notes.md 是正常业务文件，必须如实计数。
  const counted = countPorcelainLines(' M pulse.js\n?? pulse-notes.md\n?? pulse/x.json\n', 'pulse');
  assert.equal(counted.count, 2);
  assert.equal(counted.degraded, false);
});

test('B1 §8.6：子目录工作区——自观察前缀以仓库根为基准（porcelain 路径相对仓库根）', async () => {
  // wsPath 是父仓库 /parent 的子目录：porcelain v1 输出路径带 sub/ 前缀。
  // 前缀若以 wsPath 为基准只会得到 'fleet-home/pulse'，匹配不到
  // 'sub/fleet-home/pulse/…'，快照写入就会被误计入 dirtyCount。
  const git = fakeGit({
    'rev-parse': () => ({ code: 0, stdout: '/parent\n', stderr: '' }),
    status: () => ({ code: 0, stdout: '?? sub/fleet-home/pulse/2026.json\n?? sub/notes.md\n', stderr: '' }),
  });
  const fact = await collectWorkspaceFacts({
    workspaceId: 'x', wsPath: '/parent/sub', controlRoot: '/parent/sub/fleet-home',
    git: git.run, sessionsInfo: {}, timeoutMs: 2000,
  });
  assert.equal(fact.status, 'ok');
  assert.equal(fact.dirtyCount, 1, '父仓库子目录下的快照写入被过滤，业务改动如实计数');
});

test('B1 §8.7：并发 2 + 总超时——慢仓库不阻塞其他工作区，超时未开工的目标如实记 timeout', async () => {
  // rev-parse 慢（120ms）> 总时限 100ms：并发 2 的前两个能完成，第 3/4 个开工前
  // 总时限已过 → timeout（不阻塞、不丢、不伪装成 ok）。
  const git = fakeGit({
    'rev-parse': async () => {
      await new Promise((r) => setTimeout(r, 120));
      return { code: 0, stdout: '/tmp/x\n', stderr: '' };
    },
  });
  const targets = [1, 2, 3, 4].map((i) => ({
    workspaceId: `ws-${i}`, path: `/tmp/ws-${i}`, controlRoot: '/tmp/fleet-home', sessionIds: [],
  }));
  const result = await runPulseCollection({
    targets, git: git.run, now: () => new Date(), totalTimeoutMs: 100, perWorkspaceTimeoutMs: 500, concurrency: 2,
  });
  const statuses = result.workspaces.map((w) => w.status);
  assert.equal(statuses.filter((s) => s === 'ok').length, 2, '并发 2 的前两个应完成');
  assert.equal(statuses.filter((s) => s === 'timeout').length, 2, '总时限后未开工的目标必须如实记 timeout');
  assert.equal(result.workspaces.length, 4, '不丢任何工作区');
});

test('B1：时钟统一——事实内 collectedAt 与 startedAt/finishedAt 同源（注入 now）', async () => {
  const git = fakeGit();
  const targets = [1, 2].map((i) => ({
    workspaceId: `ws-${i}`, path: `/tmp/ws-${i}`, controlRoot: '/tmp/fleet-home', sessionIds: [],
  }));
  const result = await runPulseCollection({
    targets, git: git.run, now: () => FIXED, totalTimeoutMs: 1000, perWorkspaceTimeoutMs: 500,
  });
  assert.equal(result.startedAt, FIXED.toISOString());
  assert.equal(result.finishedAt, FIXED.toISOString());
  for (const w of result.workspaces) {
    assert.equal(w.collectedAt, FIXED.toISOString(), 'ok 事实的 collectedAt 取注入时钟，不混用 new Date()');
  }
  // 已过总时限：timeout 事实的 collectedAt 同样取注入时钟。
  const expired = await runPulseCollection({
    targets, git: git.run, now: () => FIXED, totalTimeoutMs: 0,
  });
  for (const w of expired.workspaces) {
    assert.equal(w.status, 'timeout');
    assert.equal(w.collectedAt, FIXED.toISOString(), 'timeout 事实的 collectedAt 也取注入时钟');
  }
});

test('classifyGitFailure：分类规则覆盖', () => {
  assert.equal(classifyGitFailure({ spawnError: { code: 'ENOENT' } }), 'degraded');
  assert.equal(classifyGitFailure({ killed: true }), 'timeout');
  assert.equal(classifyGitFailure({ code: 128, stderr: 'fatal: not a git repository' }), 'not_git');
  assert.equal(classifyGitFailure({ code: 128, stderr: "fatal: your current branch 'main' does not have any commits yet" }), 'empty_repo');
  assert.equal(classifyGitFailure({ code: 128, stderr: 'Permission denied' }), 'permission_denied');
  assert.equal(classifyGitFailure({ code: 1, stderr: 'weird' }), 'degraded');
  // 2026-11-22 mypc 实测发现：zh_CN locale 的 git 报错原文是中文，必须归对类。
  assert.equal(classifyGitFailure({ code: 128, stderr: 'fatal: 不是 Git 仓库（或者任何父目录）：.git' }), 'not_git');
  assert.equal(classifyGitFailure({ code: 128, stderr: "fatal: 当前分支 'main' 还没有任何提交" }), 'empty_repo');
});

// ---------- Service 层：已接管边界、快照、自观察稳定性 ----------

async function setup(t, { pulseGitRunner, adopted = ['proj-a', 'proj-b'], controlRoot } = {}) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-b1-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wsA = path.join(scratch, 'proj-a');
  const wsB = path.join(scratch, 'proj-b');
  await mkdir(wsA, { recursive: true });
  await mkdir(wsB, { recursive: true });
  const root = controlRoot ?? path.join(scratch, 'fleet-home');
  const registry = fakeRegistry([
    { id: 'proj-a', path: wsA, title: 'proj-a', sessionIds: ['w1', 'w2'] },
    { id: 'proj-b', path: wsB, title: 'proj-b', sessionIds: [] },
    { id: 'proj-c', path: path.join(scratch, 'proj-c'), title: 'proj-c', sessionIds: [] },
  ]);
  const sessions = fakeSessions({ pathFor: () => scratch });
  sessions.put('w1', { running: true, cwd: wsA });
  sessions.put('w2', { running: false, cwd: wsA });
  const service = new SuperagentFleetService({
    controlRoot: root,
    workspaceRegistry: registry,
    sessions,
    now: () => FIXED,
    pulseGitRunner,
  });
  await service.bootstrap();
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  for (const id of adopted) await service.adoptWorkspace({ workspaceId: id });
  return { service, sessions, wsA, wsB, scratch, root, registry };
}

test('B1 §8.7：只有已接管工作区进入采集列表；未接管工作区不被读取', async (t) => {
  const git = fakeGit();
  const { service } = await setup(t, { pulseGitRunner: git.run });
  const { snapshot } = await service.pulseRefresh();
  const ids = snapshot.workspaces.map((w) => w.workspaceId).sort();
  assert.deepEqual(ids, ['proj-a', 'proj-b'], '未接管的 proj-c 不进列表');
  const readPaths = git.calls.map((c) => c.opts.cwd);
  assert.ok(!readPaths.some((p) => p?.includes('proj-c')), '未接管工作区没有被 git 读取');
  assert.equal(snapshot.workspaces.find((w) => w.workspaceId === 'proj-a').activeSessions, 1,
    '活跃会话数与 DSH Workspace.sessionIds 关联一致（w1 运行中）');
  assert.equal(snapshot.workspaces.find((w) => w.workspaceId === 'proj-b').activeSessions, 0);
});

test('B1 §8.7：快照写入 controlRoot/pulse；GET /pulse 返回最近一次；无快照返回 null', async (t) => {
  const git = fakeGit();
  const { service, root } = await setup(t, { pulseGitRunner: git.run });
  const none = await service.pulseSnapshot();
  assert.equal(none.snapshot, null, '空快照如实返回 null，不保留假数据');
  await service.pulseRefresh();
  const { snapshot } = await service.pulseSnapshot();
  assert.ok(snapshot);
  assert.equal(snapshot.workspaces.length, 2);
  const files = await readdir(path.join(root, 'pulse'));
  assert.equal(files.length, 1);
  assert.match(files[0], /\.json$/);
  assert.match(files[0], /^2026-11-21T/, '快照文件名是 ISO 时间');
});

test('B1 §8.7：重复刷新有 in-flight 守卫，不产生无界并发', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let started = 0;
  const slowRunner = async (args) => {
    if (args[0] === 'rev-parse') {
      started += 1;
      await gate;
      return { code: 0, stdout: '/tmp/proj-a\n', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const { service } = await setup(t, { pulseGitRunner: slowRunner });
  const first = service.pulseRefresh();
  await assert.rejects(() => service.pulseRefresh(), (e) => e.code === 'PULSE_REFRESH_IN_PROGRESS');
  release();
  const result = await first;
  assert.equal(result.ok, true);
  assert.equal(started, 2, '两个工作区各一次 rev-parse，没有并发堆积');
});

test('B1 §8.7：快照最多 30 份，超出删最旧', async (t) => {
  const git = fakeGit();
  const { service, root } = await setup(t, { pulseGitRunner: git.run });
  const dir = path.join(root, 'pulse');
  await mkdir(dir, { recursive: true });
  for (let i = 1; i <= 30; i += 1) {
    const stamp = `2026-11-20T10-00-${String(i).padStart(2, '0')}-000Z`;
    await writeFile(path.join(dir, `${stamp}.json`), '{}\n', 'utf8');
  }
  await service.pulseRefresh();
  const files = (await readdir(dir)).sort();
  assert.equal(files.length, 30, '超出 30 份后删最旧');
  assert.ok(!files.includes('2026-11-20T10-00-01-000Z.json'), '最旧被删');
  assert.ok(files.includes('2026-11-21T10-00-00-000Z.json'), '新快照在列');
});

test('B1 §8.7：真实 Git——快照写入不改变下一次脏文件计数；子目录限定只统计工作区', async (t) => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-b1-real-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const run = (args, opts = {}) => new Promise((resolve) => {
    execFile('git', args, { cwd: opts.cwd ?? wsA, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
      (error, stdout, stderr) => resolve(error
        ? { code: typeof error.code === 'number' ? error.code : null, stdout: String(stdout), stderr: String(stderr), killed: error.killed === true }
        : { code: 0, stdout: String(stdout), stderr: String(stderr) }));
  });
  const wsA = path.join(scratch, 'proj-a');
  await mkdir(wsA, { recursive: true });
  // 仓库根就是工作区：所有 git 命令默认 cwd=wsA（run 助手的 opts.cwd 可覆盖）。
  await run(['init'], { cwd: wsA });
  await writeFile(path.join(wsA, 'tracked.txt'), 'v1\n', 'utf8');
  await run(['add', 'tracked.txt'], { cwd: wsA });
  await run(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'add tracked'], { cwd: wsA });
  await writeFile(path.join(wsA, 'dirty.txt'), 'changed\n', 'utf8'); // 一条真实脏改动

  // 控制目录放在仓库内：bootstrap/快照写入都在仓库里，只有 pulse/ 应被排除。
  const controlRoot = path.join(wsA, 'fleet-home');
  const registry = fakeRegistry([{ id: 'proj-a', path: wsA, title: 'proj-a', sessionIds: [] }]);
  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: registry,
    sessions: fakeSessions({ pathFor: () => scratch }),
    now: () => FIXED,
  });
  await service.bootstrap();
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件焦点非 docsBase 落位：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  await service.adoptWorkspace({ workspaceId: 'proj-a' });

  const first = (await service.pulseRefresh()).snapshot.workspaces[0];
  assert.equal(first.status, 'ok');
  // fleet-home（控制目录）整体未跟踪 → porcelain 折叠为一行目录项，与 dirty.txt 一起计数；
  // fleet-home/pulse/ 下的快照写入必须被自观察过滤排除（§8.6/§8.7）。
  assert.ok(first.dirtyCount >= 1, `真实脏改动计入（got ${first.dirtyCount}）`);
  assert.ok(/^\d{4}-\d{2}-\d{2}T/.test(first.lastCommitAt), '真实仓库返回最后提交时间');
  const second = (await service.pulseRefresh()).snapshot.workspaces[0];
  assert.equal(second.dirtyCount, first.dirtyCount, '§8.7：快照写入不改变下一次脏文件计数');
  assert.equal(second.status, 'ok');
});
