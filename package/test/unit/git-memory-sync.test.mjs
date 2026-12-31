import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';

import {
  inspectGitRepoHealth,
  prepareGitSyncBeforeWrite,
  finalizeGitSyncAfterWrite,
  rollbackGitMemoryCommit,
  scanWorkspacesGitSyncNeeds,
  buildSmartGitSyncPrompt,
} from '../../host/git-memory-sync.js';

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

async function setupBareAndTwoClones(root) {
  const bareDir = path.join(root, 'remote.git');
  const devA = path.join(root, 'devA');
  const devB = path.join(root, 'devB');
  await mkdir(bareDir, { recursive: true });
  git(bareDir, ['init', '--bare', '-b', 'main']);

  git(root, ['clone', bareDir, devA]);
  git(devA, ['config', 'user.name', 'Fleet Test']);
  git(devA, ['config', 'user.email', 'fleet@example.test']);
  git(devA, ['checkout', '-B', 'main']);
  await mkdir(path.join(devA, '.memory'), { recursive: true });
  await writeFile(path.join(devA, 'README.md'), '# Demo\n', 'utf8');
  await writeFile(path.join(devA, '.memory', 'NOW.md'), '# NOW\n\n- init\n', 'utf8');
  git(devA, ['add', '.']);
  git(devA, ['commit', '-m', 'init']);
  git(devA, ['push', '-u', 'origin', 'main']);

  git(root, ['clone', bareDir, devB]);
  git(devB, ['config', 'user.name', 'Fleet Test']);
  git(devB, ['config', 'user.email', 'fleet@example.test']);
  return { bareDir, devA, devB };
}

test('git-memory-sync: sync 模式实现双向 pull --ff-only -> commit -> push，跨设备无缝同步', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-gitsync-e2e-'));
  try {
    const { devA, devB } = await setupBareAndTwoClones(root);

    // 模拟设备 B 先推送了一个业务提交
    await writeFile(path.join(devB, 'feature.txt'), 'from device B\n', 'utf8');
    git(devB, ['add', 'feature.txt']);
    git(devB, ['commit', '-m', 'feat: add feature on B']);
    git(devB, ['push']);

    // 设备 A 在写入记忆前 prepare -> 自动拉取设备 B 的最新提交
    const prep = await prepareGitSyncBeforeWrite(devA, { mode: 'sync' });
    assert.equal(prep.allowWrite, true);
    assert.equal(prep.allowCommit, true);
    assert.equal(prep.allowPush, true);
    assert.equal(prep.pulled, true);
    assert.equal(await readFile(path.join(devA, 'feature.txt'), 'utf8'), 'from device B\n');

    // 设备 A 更新 .memory/NOW.md 并执行 finalize（自动 commit + push）
    await writeFile(path.join(devA, '.memory', 'NOW.md'), '# NOW\n\n- synced feature from B\n', 'utf8');
    const fin = await finalizeGitSyncAfterWrite(devA, {
      prep,
      pathsToStage: ['.memory/NOW.md'],
      commitMessagePrefix: 'chore(memory):',
      summary: 'nightly sync test',
    });
    assert.equal(fin.ok, true);
    assert.equal(fin.status, 'synced');
    assert.equal(fin.committed, true);
    assert.equal(fin.pushed, true);
    assert.ok(fin.commitHash);

    // 设备 B 拉取后立刻获得最新记忆
    git(devB, ['pull', '--ff-only']);
    const nowOnB = await readFile(path.join(devB, '.memory', 'NOW.md'), 'utf8');
    assert.match(nowOnB, /synced feature from B/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('git-memory-sync: 远端无冲突分叉时自动无损 rebase 并推送，有真实冲突时立刻 abort 安全跳过', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-gitsync-div-'));
  try {
    const { devA, devB } = await setupBareAndTwoClones(root);

    // 1. 无冲突分叉：设备 A 本地自动提交 .memory/NOW.md，设备 B 推送业务文档 b.txt
    await writeFile(path.join(devA, '.memory', 'NOW.md'), '# NOW\n\n- local memory commit\n', 'utf8');
    git(devA, ['add', '.memory/NOW.md']);
    git(devA, ['commit', '-m', 'chore(memory): local memory update']);

    await writeFile(path.join(devB, 'b.txt'), 'B\n', 'utf8');
    git(devB, ['add', 'b.txt']);
    git(devB, ['commit', '-m', 'remote on B']);
    git(devB, ['push']);

    const prepRebase = await prepareGitSyncBeforeWrite(devA, { mode: 'sync' });
    assert.equal(prepRebase.action, 'rebased_ready_sync');
    assert.equal(prepRebase.pulled, true);
    assert.equal(prepRebase.rebased, true);
    assert.equal(prepRebase.allowWrite, true);
    assert.equal(prepRebase.allowCommit, true);
    assert.equal(prepRebase.allowPush, true);
    assert.equal(prepRebase.ahead, 1);
    assert.equal(prepRebase.behind, 0);
    assert.equal(await readFile(path.join(devA, 'b.txt'), 'utf8'), 'B\n');

    const finPush = await finalizeGitSyncAfterWrite(devA, {
      prep: prepRebase,
      pathsToStage: [],
      summary: 'push rebased memory commit',
    });
    assert.equal(finPush.ok, true);
    assert.equal(finPush.status, 'synced');
    assert.equal(finPush.pushed, true);

    git(devB, ['pull', '--ff-only']);
    assert.match(await readFile(path.join(devB, '.memory', 'NOW.md'), 'utf8'), /local memory commit/);

    // 2. 真实冲突分叉：双方修改同一文件同一行 -> 必须 git rebase --abort 并保持工作区干净
    await writeFile(path.join(devA, 'README.md'), '# Conflict from A\n', 'utf8');
    git(devA, ['add', 'README.md']);
    git(devA, ['commit', '-m', 'local conflict on A']);

    await writeFile(path.join(devB, 'README.md'), '# Conflict from B\n', 'utf8');
    git(devB, ['add', 'README.md']);
    git(devB, ['commit', '-m', 'remote conflict on B']);
    git(devB, ['push']);

    const prepConflict = await prepareGitSyncBeforeWrite(devA, { mode: 'sync' });
    assert.equal(prepConflict.action, 'skipped_diverged');
    assert.equal(prepConflict.reason, 'rebase_conflict');
    assert.equal(prepConflict.allowWrite, false);
    assert.equal(prepConflict.allowCommit, false);
    assert.equal(prepConflict.allowPush, false);

    const health = await inspectGitRepoHealth(devA);
    assert.equal(health.isClean, true);
    assert.equal(health.inProgressOp, null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('git-memory-sync: commit_memory 策略在业务脏仓（含已暂存代码）时仅隔离提交推送 .memory/，落后远端时降级本地提交', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-gitsync-dirty-commit-'));
  try {
    const { devA, devB } = await setupBareAndTwoClones(root);

    // 业务改动：README.md 未暂存，staged-biz.txt 已暂存
    await writeFile(path.join(devA, 'README.md'), '# Unstaged WIP\n', 'utf8');
    await writeFile(path.join(devA, 'staged-biz.txt'), 'staged business code\n', 'utf8');
    git(devA, ['add', 'staged-biz.txt']);

    // 1. behind === 0：允许隔离提交 .memory/ 并直接推送，业务文件完全不动
    const prepDirtySync = await prepareGitSyncBeforeWrite(devA, {
      mode: 'sync',
      dirtyRepoPolicy: 'commit_memory',
    });
    assert.equal(prepDirtySync.action, 'dirty_ready_sync');
    assert.equal(prepDirtySync.allowWrite, true);
    assert.equal(prepDirtySync.allowCommit, true);
    assert.equal(prepDirtySync.allowPush, true);

    await writeFile(path.join(devA, '.memory', 'NOW.md'), '# NOW\n\n- isolated memory sync\n', 'utf8');
    const finSync = await finalizeGitSyncAfterWrite(devA, {
      prep: prepDirtySync,
      pathsToStage: ['.memory/NOW.md'],
      summary: 'isolated memory commit',
    });
    assert.equal(finSync.ok, true);
    assert.equal(finSync.status, 'synced');
    assert.equal(finSync.committed, true);
    assert.equal(finSync.pushed, true);
    assert.deepEqual(finSync.stagedPaths, ['.memory/NOW.md']);

    // 验证业务文件依然保持原状（staged-biz.txt 仍在暂存区、未进 commit；README.md 仍未暂存）
    const statusAfter = git(devA, ['status', '--porcelain=v1']);
    assert.match(statusAfter, /M README\.md/);
    assert.match(statusAfter, /A\s+staged-biz\.txt/);
    assert.equal(git(devA, ['diff', '--cached', '--name-only']), 'staged-biz.txt');
    assert.equal(git(devA, ['diff', '--name-only']), 'README.md');
    // 验证远端仅拿到 .memory/NOW.md，没有拿到业务文件
    git(devB, ['pull', '--ff-only']);
    assert.match(await readFile(path.join(devB, '.memory', 'NOW.md'), 'utf8'), /isolated memory sync/);
    await assert.rejects(() => readFile(path.join(devB, 'staged-biz.txt'), 'utf8'));

    // 2. 业务脏仓 + 远端新增提交（behind > 0）：安全降级仅本地提交，绝不强行 rebase 污染脏业务工作区
    await writeFile(path.join(devB, 'remote-biz.txt'), 'from B\n', 'utf8');
    git(devB, ['add', 'remote-biz.txt']);
    git(devB, ['commit', '-m', 'remote biz on B']);
    git(devB, ['push']);

    const prepBehind = await prepareGitSyncBeforeWrite(devA, {
      mode: 'sync',
      dirtyRepoPolicy: 'commit_memory',
    });
    assert.equal(prepBehind.action, 'downgraded_dirty_behind');
    assert.equal(prepBehind.reason, 'dirty_repo_behind_remote');
    assert.equal(prepBehind.allowCommit, true);
    assert.equal(prepBehind.allowPush, false);

    await writeFile(path.join(devA, '.memory', 'NOW.md'), '# NOW\n\n- local only while behind\n', 'utf8');
    const finLocal = await finalizeGitSyncAfterWrite(devA, {
      prep: prepBehind,
      pathsToStage: ['.memory/NOW.md'],
      summary: 'local only while behind',
    });
    assert.equal(finLocal.ok, true);
    assert.equal(finLocal.status, 'committed_local_only');
    assert.equal(finLocal.committed, true);
    assert.equal(finLocal.pushed, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('git-memory-sync: 纯记忆仓（isMemoryOnlyRepo）有历史未提交文件且落后远端时，先提交再无冲突 rebase 并推送', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-gitsync-memonly-'));
  try {
    const { devA, devB } = await setupBareAndTwoClones(root);

    // 远端推入一条专家笔记
    await mkdir(path.join(devB, 'experts'), { recursive: true });
    await writeFile(path.join(devB, 'experts', 'remote-note.md'), '# Remote Expert\n', 'utf8');
    git(devB, ['add', 'experts/remote-note.md']);
    git(devB, ['commit', '-m', 'chore(memory): remote expert note']);
    git(devB, ['push']);

    // 本地已有未提交记忆变动
    await mkdir(path.join(devA, 'assistant', '.memory'), { recursive: true });
    await writeFile(path.join(devA, 'assistant', '.memory', 'active.md'), '# Active\n- local item\n', 'utf8');

    const prep = await prepareGitSyncBeforeWrite(devA, {
      mode: 'sync',
      dirtyRepoPolicy: 'write_no_commit',
      isMemoryOnlyRepo: true,
    });
    assert.equal(prep.allowWrite, true);
    assert.equal(prep.allowCommit, true);
    assert.equal(prep.allowPush, true);
    assert.equal(prep.needsRebaseBeforePush, true);

    const fin = await finalizeGitSyncAfterWrite(devA, {
      prep,
      pathsToStage: ['assistant/.memory/active.md'],
      summary: 'sync personal memory',
    });
    assert.equal(fin.ok, true);
    assert.equal(fin.status, 'synced');
    assert.equal(fin.committed, true);
    assert.equal(fin.rebased, true);
    assert.equal(fin.pushed, true);
    assert.equal(await readFile(path.join(devA, 'experts', 'remote-note.md'), 'utf8'), '# Remote Expert\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('git-memory-sync: 脏仓保护（write_no_commit 护住手改记忆且不提交 / skip 整仓跳过）与排除 episodes 推送', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-gitsync-dirty-'));
  try {
    const { devA, devB } = await setupBareAndTwoClones(root);

    // 1. 脏仓：用户正在改业务代码和 .memory/NOW.md
    await writeFile(path.join(devA, 'README.md'), '# WIP\n', 'utf8');
    await writeFile(path.join(devA, '.memory', 'NOW.md'), '# NOW\n\n- user editing\n', 'utf8');

    const prepWriteOnly = await prepareGitSyncBeforeWrite(devA, { mode: 'sync', dirtyRepoPolicy: 'write_no_commit' });
    assert.equal(prepWriteOnly.action, 'dirty_write_only');
    assert.equal(prepWriteOnly.allowWrite, true);
    assert.equal(prepWriteOnly.allowCommit, false);
    assert.ok(prepWriteOnly.protectedPaths.includes('.memory/NOW.md'));

    const prepSkip = await prepareGitSyncBeforeWrite(devA, { mode: 'sync', dirtyRepoPolicy: 'skip' });
    assert.equal(prepSkip.action, 'skipped_dirty');
    assert.equal(prepSkip.allowWrite, false);

    // 恢复干净仓，测试 excludeEpisodesOnPush=true（先 prepare，再写入文件，最后 finalize）
    git(devA, ['checkout', '--', '.']);
    const prepClean = await prepareGitSyncBeforeWrite(devA, { mode: 'sync' });
    await mkdir(path.join(devA, '.memory', 'episodes'), { recursive: true });
    await writeFile(path.join(devA, '.memory', 'NOW.md'), '# NOW\n\n- public update\n', 'utf8');
    await writeFile(path.join(devA, '.memory', 'episodes', '2026-12-29-private.md'), '# Private\n', 'utf8');

    const fin = await finalizeGitSyncAfterWrite(devA, {
      prep: prepClean,
      pathsToStage: ['.memory/NOW.md', '.memory/episodes/2026-12-29-private.md'],
      excludeEpisodesOnPush: true,
      summary: 'public safe sync',
    });
    assert.equal(fin.status, 'synced');
    assert.deepEqual(fin.excludedEpisodes, ['.memory/episodes/2026-12-29-private.md']);

    git(devB, ['pull', '--ff-only']);
    assert.match(await readFile(path.join(devB, '.memory', 'NOW.md'), 'utf8'), /public update/);
    await assert.rejects(() => readFile(path.join(devB, '.memory', 'episodes', '2026-12-29-private.md'), 'utf8'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('git-memory-sync: rollbackGitMemoryCommit 安全回退记忆提交并拒绝回退普通业务提交', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-gitsync-rb-'));
  try {
    const { devA } = await setupBareAndTwoClones(root);
    const initHash = git(devA, ['rev-parse', '--short', 'HEAD']);

    // 拒绝回退非记忆提交
    const rejectRes = await rollbackGitMemoryCommit(devA, { commitHash: initHash });
    assert.equal(rejectRes.ok, false);
    assert.equal(rejectRes.code, 'NOT_A_MEMORY_COMMIT');

    // 先 prepare，再写入并提交记忆，随后安全回退
    const prep = await prepareGitSyncBeforeWrite(devA, { mode: 'commit' });
    await writeFile(path.join(devA, '.memory', 'NOW.md'), '# NOW\n\n- bad auto note\n', 'utf8');
    const fin = await finalizeGitSyncAfterWrite(devA, {
      prep,
      pathsToStage: ['.memory/NOW.md'],
      summary: 'auto note',
    });
    assert.equal(fin.committed, true);
    assert.equal(fin.pushed, false);

    const rb = await rollbackGitMemoryCommit(devA, { commitHash: fin.commitHash });
    assert.equal(rb.ok, true);
    assert.ok(rb.revertCommit);
    const restoredNow = await readFile(path.join(devA, '.memory', 'NOW.md'), 'utf8');
    assert.doesNotMatch(restoredNow, /bad auto note/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('git-memory-sync: 残留的单独 REBASE_HEAD 不误判为变基中，仅 rebase-merge / rebase-apply 目录才触发跳过', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-gitsync-rebase-'));
  try {
    const { devA } = await setupBareAndTwoClones(root);
    const headSha = git(devA, ['rev-parse', 'HEAD']);
    const gitDir = path.join(devA, '.git');

    // 模拟已结束的 rebase 遗留单独的 REBASE_HEAD 文件（无 rebase-merge / rebase-apply）
    await writeFile(path.join(gitDir, 'REBASE_HEAD'), `${headSha}\n`, 'utf8');
    const staleHealth = await inspectGitRepoHealth(devA);
    assert.equal(staleHealth.inProgressOp, null);
    const stalePrep = await prepareGitSyncBeforeWrite(devA, { mode: 'commit' });
    assert.equal(stalePrep.action, 'ready_commit');
    assert.equal(stalePrep.allowWrite, true);

    // 真正变基中存在 rebase-merge 目录时，必须安全跳过
    await mkdir(path.join(gitDir, 'rebase-merge'), { recursive: true });
    const activeHealth = await inspectGitRepoHealth(devA);
    assert.equal(activeHealth.inProgressOp, 'rebase');
    const activePrep = await prepareGitSyncBeforeWrite(devA, { mode: 'commit' });
    assert.equal(activePrep.action, 'skipped_git_op');
    assert.equal(activePrep.reason, 'git_rebase_in_progress');
    assert.equal(activePrep.allowWrite, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('git-memory-sync: scanWorkspacesGitSyncNeeds 与 buildSmartGitSyncPrompt 精准识别脏仓/分叉并过滤干净仓', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-gitsync-scan-'));
  try {
    const { devA, devB } = await setupBareAndTwoClones(root);

    // 初始均干净 -> 0 条待处理
    const cleanScan = await scanWorkspacesGitSyncNeeds([
      { id: 'ws-a', title: 'RepoA', path: devA },
      { id: 'ws-b', title: 'RepoB', path: devB },
    ]);
    assert.equal(cleanScan.items.length, 0);

    // devA 产生未提交业务改动 + 本地提交，devB 推送远端提交制造分叉
    await writeFile(path.join(devA, 'local.txt'), 'local\n', 'utf8');
    git(devA, ['add', 'local.txt']);
    git(devA, ['commit', '-m', 'local commit']);
    await writeFile(path.join(devA, 'wip.md'), 'wip\n', 'utf8');

    await writeFile(path.join(devB, 'remote.txt'), 'remote\n', 'utf8');
    git(devB, ['add', 'remote.txt']);
    git(devB, ['commit', '-m', 'remote commit']);
    git(devB, ['push']);

    const scan = await scanWorkspacesGitSyncNeeds([
      { id: 'ws-a', title: 'RepoA', path: devA },
      { id: 'ws-b', title: 'RepoB', path: devB },
    ]);
    assert.equal(scan.items.length, 1);
    assert.equal(scan.items[0].name, 'RepoA');
    assert.equal(scan.items[0].ahead, 1);
    assert.equal(scan.items[0].behind, 1);
    assert.equal(scan.items[0].dirtyCount, 1);
    assert.ok(scan.items[0].reasons.includes('diverged'));
    assert.ok(scan.items[0].reasons.includes('dirty_working_tree'));
    assert.ok(scan.fingerprint.includes('RepoA') || scan.fingerprint.length > 0);

    const prompt = buildSmartGitSyncPrompt(scan.items);
    assert.match(prompt, /RepoA/);
    assert.match(prompt, /分叉 ahead 1 \/ behind 1/);
    assert.match(prompt, /wip\.md/);
    assert.match(prompt, /绝不执行 `git push --force`/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
