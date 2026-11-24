// 单元测试：registry.json 提交协议（锁/去重/CAS/原子写/恢复/STATUS 重建）。
// 对照 docs/MVP开发蓝图.md §5.2。运行：node --test 'package/test/unit/*.test.mjs'
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { FleetRegistryStore, FleetRegistryError } from '../../host/registry.js';

const FIXED = new Date('2026-11-16T10:00:00Z');

async function setup(t, opts = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fleet-reg-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new FleetRegistryStore({ root, now: () => FIXED, ...opts });
  await store.initialize();
  return { root, store };
}

// 登记一个真实存在的工作区目录（阶段 B 起 plan.md 写入 <工作区>/docs/active/）。
async function registerWorkspaceDir(t, store, workspaceId, prefix = 'fleet-ws-') {
  const wsPath = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(wsPath, { recursive: true, force: true }));
  await store.commit({
    requestId: `reg-${workspaceId}`,
    op: 'registerWorkspace',
    input: { workspaceId, path: wsPath },
  });
  return wsPath;
}

async function expectCode(fn, code) {
  await assert.rejects(fn, (err) => {
    assert.ok(err && typeof err.code === 'string', `expected error with code, got ${err}`);
    assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
    return true;
  });
}

function createReq(requestId, over = {}) {
  return {
    requestId,
    op: 'createTask',
    input: { workspaceId: 'ws-1', title: '第一个任务', writeScopes: ['src/'], ...over },
  };
}

test('initialize：建档骨架与种子文件；重复初始化/非法时区被拒', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fleet-reg-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new FleetRegistryStore({ root, now: () => FIXED });
  await expectCode(() => store.initialize({ timezone: 'Mars/Olympus' }), 'INVALID_TIMEZONE');
  const res = await store.initialize();
  assert.deepEqual(res, { initialized: true, controlDir: root, timezone: 'Asia/Shanghai' });
  const registry = JSON.parse(await readFile(path.join(root, 'registry.json'), 'utf8'));
  assert.equal(registry.formatVersion, 1);
  assert.equal(registry.commitSeq, 0);
  assert.equal(registry.config.timezone, 'Asia/Shanghai');
  assert.deepEqual(registry.tasks, []);
  for (const rel of ['AGENTS.md', 'STATUS.md', '.fleet/redaction-rules.json', '.fleet/quarantine', '.fleet/operations', '.fleet/audit', 'tasks', 'docs/archive']) {
    assert.ok(existsSync(path.join(root, rel)), `missing ${rel}`);
  }
  const redaction = JSON.parse(await readFile(path.join(root, '.fleet/redaction-rules.json'), 'utf8'));
  assert.equal(redaction.version, 1);
  assert.ok(redaction.rules.length >= 4);
  await expectCode(() => store.initialize(), 'REGISTRY_EXISTS');
});

test('initializeConfirm：回执存在且 commitSeq 不增长', async (t) => {
  const { store } = await setup(t);
  const r = await store.commit({ requestId: 'ic-1', op: 'initializeConfirm' });
  assert.equal(r.status, 'applied');
  assert.equal(r.commitSeq, 0);
  const registry = await store.readRegistry();
  assert.equal(registry.commitSeq, 0);
  assert.equal(registry.receipts.length, 1);
});

test('createTask：编号按日期时区递增；plan.md 落业务仓库 docs/active/；STATUS 重建', async (t) => {
  const { root, store } = await setup(t);
  const ws1 = await registerWorkspaceDir(t, store, 'ws-1');
  const ws2 = await registerWorkspaceDir(t, store, 'ws-2');
  const r1 = await store.commit(createReq('r-1'));
  assert.equal(r1.status, 'applied');
  assert.equal(r1.taskId, 'T-20261116-01');
  assert.equal(r1.revision, 1);
  const r2 = await store.commit({ ...createReq('r-2'), input: { workspaceId: 'ws-1', title: '第二个任务' } });
  assert.equal(r2.taskId, 'T-20261116-02');
  // 编号为日期内全局递增（跨工作区共享编号序列，防撞号）
  const r3 = await store.commit({ requestId: 'r-3', op: 'createTask', input: { workspaceId: 'ws-2', title: '另一区' } });
  assert.equal(r3.taskId, 'T-20261116-03');

  const entry = await store.getTask('T-20261116-01');
  assert.ok(entry);
  // D-016：plan.md 写入业务仓库 docs/active/<taskId>/，docsBase=workspace。
  assert.equal(entry.payload.docsBase, 'workspace');
  assert.equal(entry.payload.planPath, `docs/active/T-20261116-01/plan.md`);
  const planRaw = await readFile(path.join(ws1, entry.payload.planPath), 'utf8');
  assert.equal(entry.payload.planHash, `sha256:${crypto.createHash('sha256').update(planRaw).digest('hex')}`);
  assert.match(planRaw, /^# 任务 Spec：T-20261116-01 第一个任务$/m);
  for (const h of ['## 目标', '## 依据', '## 影响面', '## 拆解', '## 验证证据', '## 架构与规范变更同步（docs/specs/）', '## 推广']) {
    assert.ok(planRaw.includes(h), `plan.md 缺少 ${h}`);
  }
  assert.ok(!existsSync(path.join(root, 'tasks', entry.taskId)), '控制目录不再保存新任务的 plan 目录');
  const receipt = JSON.parse(await readFile(path.join(root, '.fleet/operations/r-1.json'), 'utf8'));
  assert.equal(receipt.status, 'applied');
  const statusMd = await readFile(path.join(root, 'STATUS.md'), 'utf8');
  assert.ok(statusMd.includes('T-20261116-01'));
  assert.ok(statusMd.includes('待处理'));

  // 未登记的工作区拒绝建任务。
  await expectCode(
    () => store.commit({ requestId: 'r-4', op: 'createTask', input: { workspaceId: 'ghost', title: 'x' } }),
    'WORKSPACE_NOT_FOUND',
  );
});

test('热态目录上限（D-016）：docs/active/ 满 3 个目录后拦截新建', async (t) => {
  const { store } = await setup(t);
  const ws1 = await registerWorkspaceDir(t, store, 'ws-1', 'fleet-hot-');
  for (let i = 1; i <= 3; i += 1) {
    await store.commit(createReq(`hot-${i}`));
  }
  await expectCode(() => store.commit(createReq('hot-4')), 'ACTIVE_DIR_LIMIT');
  // 归档（cancelled 也可归档）腾出热态位后可新建。目录移动由 Service 层完成；
  // registry 单测直接模拟移动后的磁盘事实。
  await store.commit({
    requestId: 'hot-cancel', op: 'cancel', taskId: 'T-20261116-01',
    input: { reason: '让位' }, guards: { userConfirmed: true },
  });
  await store.commit({
    requestId: 'hot-archive', op: 'archive', taskId: 'T-20261116-01',
    guards: { userConfirmed: true, archiveDir: 'docs/archive/2026-11' },
  });
  await mkdir(path.join(ws1, 'docs', 'archive', '2026-11'), { recursive: true });
  await rename(path.join(ws1, 'docs', 'active', 'T-20261116-01'), path.join(ws1, 'docs', 'archive', '2026-11', 'T-20261116-01'));
  const r4 = await store.commit(createReq('hot-4'));
  assert.equal(r4.status, 'applied');
  assert.equal(r4.taskId, 'T-20261116-04');
});

test('createTask 编号：日期内全局递增（跨工作区防撞号）', async (t) => {
  const { store } = await setup(t);
  await registerWorkspaceDir(t, store, 'ws-a');
  await registerWorkspaceDir(t, store, 'ws-b');
  const a1 = await store.commit({ requestId: 'a', op: 'createTask', input: { workspaceId: 'ws-a', title: 'A1' } });
  const b1 = await store.commit({ requestId: 'b', op: 'createTask', input: { workspaceId: 'ws-b', title: 'B1' } });
  const a2 = await store.commit({ requestId: 'c', op: 'createTask', input: { workspaceId: 'ws-a', title: 'A2' } });
  assert.equal(a1.taskId, 'T-20261116-01');
  assert.equal(b1.taskId, 'T-20261116-02');
  assert.equal(a2.taskId, 'T-20261116-03');
});

test('requestId 去重：同载荷 duplicate；不同载荷 REQUEST_ID_CONFLICT', async (t) => {
  const { store } = await setup(t);
  await registerWorkspaceDir(t, store, 'ws-1');
  const req = createReq('dup-1');
  const first = await store.commit(req);
  const again = await store.commit(req);
  assert.equal(again.duplicate, true);
  assert.equal(again.commitSeq, first.commitSeq);
  assert.equal(again.taskId, first.taskId);
  const snap1 = await store.snapshot();
  const conflict = await store.commit({ ...createReq('dup-1'), input: { workspaceId: 'ws-1', title: '改了标题' } });
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.code, 'REQUEST_ID_CONFLICT');
  const snap2 = await store.snapshot();
  assert.equal(snap2.commitSeq, snap1.commitSeq); // 冲突不产生提交
  assert.equal(snap2.tasks.length, snap1.tasks.length);
});

test('CAS：expectedCommitSeq / expectedRevision 不符即拒；非法转换不落盘', async (t) => {
  const { store } = await setup(t);
  await registerWorkspaceDir(t, store, 'ws-1');
  const r1 = await store.commit(createReq('cas-1'));
  await expectCode(() => store.commit({ ...createReq('cas-2'), expectedCommitSeq: 1 }), 'STALE_COMMIT_SEQ');
  await expectCode(() => store.commit({
    requestId: 'cas-3', op: 'complete', taskId: r1.taskId, expectedRevision: 99,
    guards: { sessionIdle: true, validationEvidence: true },
  }), 'STALE_REVISION');
  await expectCode(() => store.commit({
    requestId: 'cas-4', op: 'complete', taskId: r1.taskId,
    guards: { sessionIdle: true, validationEvidence: true },
  }), 'TRANSITION_REJECTED'); // draft 不能直接 complete
  const entry = await store.getTask(r1.taskId);
  assert.equal(entry.revision, 1);
  assert.equal(entry.payload.status, 'draft');
  const snap = await store.snapshot();
  // registerWorkspace(+1) + createTask(+1) = 2
  assert.equal(snap.commitSeq, 2);
});

test('完整生命周期走 commit()：revision 递增，STATUS.md 分组正确', async (t) => {
  const { root, store } = await setup(t);
  await registerWorkspaceDir(t, store, 'ws-1');
  const c = await store.commit(createReq('life-1'));
  const base = { session: { sessionId: 's1', cwd: '/ws/one' }, workspacePath: '/ws/one' };
  let r = await store.commit({ requestId: 'life-2', op: 'bindSession', taskId: c.taskId, expectedRevision: 1, guards: base });
  assert.equal(r.revision, 2);
  r = await store.commit({ requestId: 'life-3', op: 'routePreview', taskId: c.taskId, input: { requestId: 'life-3', body: '开工' }, guards: base });
  assert.equal(r.revision, 3);
  r = await store.commit({ requestId: 'life-4', op: 'routeCommit', taskId: c.taskId, input: { requestId: 'life-4' }, guards: { ...base, previewFresh: true, userConfirmed: true } });
  assert.equal(r.revision, 4);
  assert.equal((await store.getTask(c.taskId)).payload.status, 'active');
  // 同工作区第二个任务：绑定即冲突拒绝（同 workspace 至多一个 active）
  const c2 = await store.commit(createReq('life-5', { title: '第二个' }));
  await expectCode(() => store.commit({ requestId: 'life-6', op: 'bindSession', taskId: c2.taskId, guards: base }), 'TRANSITION_REJECTED');
  await expectCode(() => store.commit({
    requestId: 'life-7', op: 'routeCommit', taskId: c2.taskId, input: { requestId: 'life-7' },
    guards: { ...base, previewFresh: true, userConfirmed: true },
  }), 'TRANSITION_REJECTED');
  r = await store.commit({ requestId: 'life-8', op: 'block', taskId: c.taskId, input: { reason: '等依赖' } });
  assert.equal(r.revision, 5);
  r = await store.commit({ requestId: 'life-9', op: 'routeCommit', taskId: c.taskId, input: { requestId: 'life-9' }, guards: { ...base, previewFresh: true, userConfirmed: true } });
  r = await store.commit({ requestId: 'life-10', op: 'complete', taskId: c.taskId, guards: { sessionIdle: true, validationEvidence: true } });
  assert.equal(r.status, 'applied');
  const statusMd = await readFile(path.join(root, 'STATUS.md'), 'utf8');
  assert.ok(statusMd.includes('最近完成'));
  assert.ok(statusMd.includes('活跃'));
  const snap = await store.snapshot();
  assert.equal(snap.tasks.find((x) => x.taskId === c.taskId).payload.status, 'completed');
});

test('锁：他机/他店持锁 → LOCK_HELD；同店重入 → LOCK_HELD_BY_CALLER', async (t) => {
  const { root, store } = await setup(t);
  await registerWorkspaceDir(t, store, 'ws-1');
  const other = new FleetRegistryStore({ root, now: () => FIXED, isPidAlive: () => true });
  await other.acquireLock();
  await expectCode(() => store.commit(createReq('lock-1')), 'LOCK_HELD');
  await expectCode(() => store.acquireLock(), 'LOCK_HELD');
  await other.releaseLock();
  const r = await store.commit(createReq('lock-2'));
  assert.equal(r.status, 'applied');
});

test('同主机死进程锁：改名进隔离区后自动恢复提交', async (t) => {
  const { root, store } = await setup(t);
  await registerWorkspaceDir(t, store, 'ws-1');
  const lockPath = path.join(root, 'registry.lock');
  await writeFile(lockPath, JSON.stringify({
    lockId: 'stale-1', instanceId: 'dead-instance', pid: 4_000_000_000,
    hostname: os.hostname(), createdAt: FIXED.toISOString(),
  }), 'utf8');
  const revive = new FleetRegistryStore({ root, now: () => FIXED, isPidAlive: () => false });
  const r = await revive.commit(createReq('recover-1'));
  assert.equal(r.status, 'applied');
  assert.equal(existsSync(lockPath), false);
  const quarantined = await readdirNames(path.join(root, '.fleet/quarantine'));
  assert.ok(quarantined.some((n) => n.startsWith('lock-stale-1-')), quarantined.join(','));
});

async function readdirNames(dir) {
  const { readdir } = await import('node:fs/promises');
  return readdir(dir);
}

test('损坏 registry.json：隔离保留 + CORRUPT_REGISTRY；再读 REGISTRY_MISSING', async (t) => {
  const { root, store } = await setup(t);
  await writeFile(path.join(root, 'registry.json'), '{ this is not json', 'utf8');
  await expectCode(() => store.commit(createReq('bad-1')), 'CORRUPT_REGISTRY');
  const quarantined = await readdirNames(path.join(root, '.fleet/quarantine'));
  assert.ok(quarantined.some((n) => n.startsWith('registry-')), quarantined.join(','));
  await expectCode(() => store.readRegistry(), 'REGISTRY_MISSING');
});

test('configSetTimezone：应用成功；非法时区抛出且不改状态', async (t) => {
  const { store } = await setup(t);
  const r = await store.commit({ requestId: 'tz-1', op: 'configSetTimezone', input: { timezone: 'America/New_York' } });
  assert.equal(r.status, 'applied');
  assert.equal((await store.snapshot()).config.timezone, 'America/New_York');
  await expectCode(() => store.commit({ requestId: 'tz-2', op: 'configSetTimezone', input: { timezone: 'Not/AZone' } }), 'INVALID_TIMEZONE');
  assert.equal((await store.snapshot()).config.timezone, 'America/New_York');
});

test('reconcile：空孤儿目录清掉并报告；非空孤儿与缺失 plan.md 只列不删（2026-11-19 P0-2）', async (t) => {
  const { root, store } = await setup(t);
  const ws1 = await registerWorkspaceDir(t, store, 'ws-1');
  const c = await store.commit(createReq('rec-1'));
  await mkdir(path.join(root, 'tasks', 'T-20991231-99')); // 控制目录遗留孤儿（空：只耗热态名额）
  const { writeFile } = await import('node:fs/promises');
  await mkdir(path.join(root, 'tasks', 'T-20991231-97'), { recursive: true });
  await writeFile(path.join(root, 'tasks', 'T-20991231-97', 'plan.md'), '# 非空孤儿\n', 'utf8'); // 非空孤儿：人工判断
  await mkdir(path.join(ws1, 'docs', 'active', 'T-20991231-98'), { recursive: true }); // 工作区孤儿（空）
  await rm(path.join(ws1, 'docs', 'active', c.taskId, 'plan.md'));
  const report = await store.reconcile();
  // 空孤儿：清掉并如实报告（它们只会耗尽 D-016 热态上限，不承载事实）。
  assert.ok(report.removedEmptyOrphans.some((x) => String(x).includes('T-20991231-99')), JSON.stringify(report));
  assert.ok(report.removedEmptyOrphans.some((x) => String(x).includes('T-20991231-98')), JSON.stringify(report));
  assert.ok(!existsSync(path.join(root, 'tasks', 'T-20991231-99')));
  assert.ok(!existsSync(path.join(ws1, 'docs', 'active', 'T-20991231-98')));
  // 非空孤儿：仍然只列不删。
  assert.ok(report.orphanDirs.some((x) => String(x).includes('T-20991231-97')), JSON.stringify(report));
  assert.ok(existsSync(path.join(root, 'tasks', 'T-20991231-97')));
  assert.ok(report.missingPlan.some((x) => String(x).includes(c.taskId)), JSON.stringify(report.missingPlan));
  assert.ok(report.receiptFiles >= 1);
});

test('回执上限 200：超出后丢弃最旧，磁盘回执不删除', async (t) => {
  const { store } = await setup(t);
  for (let i = 1; i <= 205; i += 1) {
    await store.commit({ requestId: `cap-${i}`, op: 'initializeConfirm' });
  }
  const snap = await store.snapshot();
  assert.equal(snap.receipts.length, 200);
  assert.equal(snap.receipts[0].requestId, 'cap-6');
  const names = await readdirNames(path.join(rootless(store), '.fleet/operations'));
  assert.ok(names.length >= 205);
});

function rootless(store) {
  return store.root ?? (() => { throw new Error('store.root not exposed'); })();
}
