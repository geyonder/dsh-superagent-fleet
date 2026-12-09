import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  ScoutManager,
  createScoutPreExecuteHandler,
  runFleetGitInspect,
} from '../../host/scout.js';

async function makeTempDir(prefix) {
  return mkdtemp(path.join(tmpdir(), prefix));
}

test('ScoutManager 精确白名单拦截：放行只读与 str_replace_editor(view)，拦截写/Shell/ask_user_question，并支持步数与连拒兜底', async (t) => {
  const root = await makeTempDir('fleet-scout-unit-');
  t.after(() => rm(root, { recursive: true, force: true }));

  const mgr = new ScoutManager({ controlRoot: root, maxSteps: 3, maxConsecutiveDenies: 2, timeoutMs: 0 });
  t.after(() => mgr.dispose());

  await mgr.startRun({
    sessionId: 's-scout',
    workspaceId: 'ws-1',
    workspaceName: 'demo',
    workspacePath: root,
    goal: '排查路由慢的原因',
  });
  assert.equal(mgr.isScouting('s-scout'), true);
  assert.equal(mgr.isScouting('s-normal'), false);

  const handler = createScoutPreExecuteHandler(mgr);
  const allowNext = async () => ({ kind: 'allow' });

  // 1. 只读工具放行（步数 1、2、3）
  assert.deepEqual(await handler({ name: 'read', arguments: {}, agent: { id: 's-scout' } }, allowNext), { kind: 'allow' });
  assert.deepEqual(
    await handler({ name: 'str_replace_editor', arguments: { command: 'view' }, agent: { id: 's-scout' } }, allowNext),
    { kind: 'allow' },
  );
  assert.deepEqual(await handler({ name: 'fleet_git_inspect', arguments: { subcommand: 'status' }, agent: { id: 's-scout' } }, allowNext), { kind: 'allow' });

  // 2. 禁调工具直接拒绝
  const denyEdit = await handler({ name: 'str_replace_editor', arguments: { command: 'str_replace' }, agent: { id: 's-scout' } }, allowNext);
  assert.equal(denyEdit.kind, 'deny');
  assert.equal(denyEdit.info?.code, 'SCOUT_READ_ONLY_DENIED');

  const denyAsk = await handler({ name: 'ask_user_question', arguments: { text: '选哪个?' }, agent: { id: 's-scout' } }, allowNext);
  assert.equal(denyAsk.kind, 'deny');
  assert.match(denyAsk.reason, /禁止向用户阻塞提问/);
  assert.match(denyAsk.reason, /已连续多次触发只读拦截/);

  // 3. 达到 maxSteps=3 后连 read 也被拒绝并引导收尾，但 fleet_scout_report 永远放行
  const denyStep = await handler({ name: 'read', arguments: {}, agent: { id: 's-scout' } }, allowNext);
  assert.equal(denyStep.kind, 'deny');
  assert.equal(denyStep.info?.code, 'SCOUT_STEP_LIMIT_REACHED');

  assert.deepEqual(await handler({ name: 'fleet_scout_report', arguments: {}, agent: { id: 's-scout' } }, allowNext), { kind: 'allow' });

  // 4. 非 Scout 会话完全不受拦截
  assert.deepEqual(await handler({ name: 'bash', arguments: { command: 'echo ok' }, agent: { id: 's-normal' } }, allowNext), { kind: 'allow' });
});

test('ScoutManager 重启孤儿清理与超时兜底收敛', async (t) => {
  const root = await makeTempDir('fleet-scout-orphan-');
  t.after(() => rm(root, { recursive: true, force: true }));

  const mgr1 = new ScoutManager({ controlRoot: root, timeoutMs: 0 });
  const run = await mgr1.startRun({
    sessionId: 's-orphan',
    workspaceId: 'ws-1',
    workspaceName: 'demo',
    workspacePath: root,
    goal: '未完成的探路',
  });
  mgr1.dispose();

  // 模拟进程重启：新实例加载磁盘文件，自动将遗留 scouting 收敛为 timeout
  const mgr2 = new ScoutManager({ controlRoot: root, timeoutMs: 0 });
  t.after(() => mgr2.dispose());
  const list = await mgr2.listRuns({ includeClosed: true });
  const loaded = list.find((r) => r.id === run.id);
  assert.equal(loaded.status, 'timeout');
  assert.match(loaded.errorMessage, /Host restarted/);
  assert.equal(mgr2.isScouting('s-orphan'), false);

  // 超时定时器兜底
  const mgr3 = new ScoutManager({ controlRoot: root, timeoutMs: 30 });
  t.after(() => mgr3.dispose());
  const run2 = await mgr3.startRun({
    sessionId: 's-timeout',
    workspaceId: 'ws-1',
    workspaceName: 'demo',
    workspacePath: root,
    goal: '慢探路',
  });
  assert.equal(mgr3.isScouting('s-timeout'), true);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(mgr3.isScouting('s-timeout'), false);
  assert.equal(mgr3.getById(run2.id)?.status, 'timeout');
});

test('runFleetGitInspect：真实仓库只读 status/log/diff 与参数注入防护', async (t) => {
  const repo = await makeTempDir('fleet-git-inspect-');
  t.after(() => rm(repo, { recursive: true, force: true }));

  execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'ignore' });
  await writeFile(path.join(repo, 'a.txt'), 'hello\n', 'utf8');
  execFileSync('git', ['add', 'a.txt'], { cwd: repo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init commit'], { cwd: repo, stdio: 'ignore' });
  await writeFile(path.join(repo, 'a.txt'), 'hello\nworld\n', 'utf8');

  const st = await runFleetGitInspect({ cwd: repo, subcommand: 'status' });
  assert.equal(st.ok, true);
  assert.match(st.output, /a\.txt/);

  const lg = await runFleetGitInspect({ cwd: repo, subcommand: 'log', limit: 5 });
  assert.equal(lg.ok, true);
  assert.match(lg.output, /init commit/);

  const df = await runFleetGitInspect({ cwd: repo, subcommand: 'diff', target: 'a.txt' });
  assert.equal(df.ok, true);
  assert.match(df.output, /\+world/);

  await assert.rejects(() => runFleetGitInspect({ cwd: repo, subcommand: 'push' }), /subcommand must be one of/);
  await assert.rejects(() => runFleetGitInspect({ cwd: repo, subcommand: 'diff', target: '../etc/passwd' }), /safe relative path/);
  await assert.rejects(() => runFleetGitInspect({ cwd: repo, subcommand: 'diff', target: '--exec=evil' }), /safe relative path/);
});
