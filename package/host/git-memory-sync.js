// 安全记忆 Git 自动同步引擎（零运行时依赖）。
// 支持三档模式：
// - off: 仅写文件，不碰 Git
// - commit: 精准暂存受控记忆文件并本地独立提交（支持业务脏仓 --only 隔离提交）
// - sync: fetch + ff-only / 无冲突自动 rebase（冲突立刻 --abort）-> 写入 -> 精准 commit --only -> push
// 所有命令强制非交互（GIT_TERMINAL_PROMPT=0 / BatchMode=yes）与超时护栏，绝不 --force，绝不制造合并冲突。

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const DEFAULT_GIT_TIMEOUT_MS = 25_000;

export function defaultGitSyncRunner(cwd, args, { timeoutMs = DEFAULT_GIT_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    execFile('git', args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      env: {
        ...process.env,
        LC_ALL: 'C',
        GIT_TERMINAL_PROMPT: '0',
        GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes -o ConnectTimeout=10',
      },
    }, (error, stdout, stderr) => {
      if (error) {
        resolve({
          code: typeof error.code === 'number' ? error.code : 1,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? error.message ?? ''),
          timedOut: Boolean(error.killed && error.signal === 'SIGTERM'),
        });
        return;
      }
      resolve({
        code: 0,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
        timedOut: false,
      });
    });
  });
}

function normalizeRelPath(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/^"+|"+$/g, '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '');
}

function isMemoryRelPath(rel) {
  const norm = normalizeRelPath(rel);
  return norm === 'AGENTS.md'
    || norm.startsWith('.memory/')
    || norm.startsWith('assistant/.memory/')
    || norm.startsWith('assistant/artifacts/')
    || norm.startsWith('experts/');
}

function isEpisodeRelPath(rel) {
  const norm = normalizeRelPath(rel);
  return norm === '.memory/episodes'
    || norm.startsWith('.memory/episodes/')
    || norm.includes('/.memory/episodes/');
}

function detectInProgressGitOp(gitDir) {
  if (!gitDir) return null;
  if (existsSync(path.join(gitDir, 'MERGE_HEAD'))) return 'merge';
  // Git 自身（wt-status.c / git-prompt.sh）仅以 rebase-merge / rebase-apply 目录判定变基进行中；
  // REBASE_HEAD 在部分 Git 版本完成变基后可能残留为陈旧文件，不能单独作为变基中依据。
  if (existsSync(path.join(gitDir, 'rebase-merge'))
    || existsSync(path.join(gitDir, 'rebase-apply'))) {
    return 'rebase';
  }
  if (existsSync(path.join(gitDir, 'CHERRY_PICK_HEAD'))) return 'cherry_pick';
  if (existsSync(path.join(gitDir, 'BISECT_LOG'))) return 'bisect';
  return null;
}

function parsePorcelainStatus(stdout) {
  const dirtyPaths = [];
  const dirtyMemoryPaths = [];
  const dirtyNonMemoryPaths = [];
  const stagedPaths = [];
  const stagedMemoryPaths = [];
  const stagedNonMemoryPaths = [];
  const seen = new Set();
  const seenStaged = new Set();

  for (const rawLine of String(stdout ?? '').split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue;
    const indexStatus = rawLine[0];
    const isStaged = indexStatus !== ' ' && indexStatus !== '?';
    const pathPart = rawLine.slice(3).trim();
    if (!pathPart) continue;
    // 重命名格式 "old -> new"
    const arrowIdx = pathPart.indexOf(' -> ');
    const candidates = arrowIdx >= 0
      ? [pathPart.slice(0, arrowIdx), pathPart.slice(arrowIdx + 4)]
      : [pathPart];
    for (const c of candidates) {
      const rel = normalizeRelPath(c);
      if (!rel) continue;
      if (!seen.has(rel)) {
        seen.add(rel);
        dirtyPaths.push(rel);
        if (isMemoryRelPath(rel)) {
          dirtyMemoryPaths.push(rel);
        } else {
          dirtyNonMemoryPaths.push(rel);
        }
      }
      if (isStaged && !seenStaged.has(rel)) {
        seenStaged.add(rel);
        stagedPaths.push(rel);
        if (isMemoryRelPath(rel)) {
          stagedMemoryPaths.push(rel);
        } else {
          stagedNonMemoryPaths.push(rel);
        }
      }
    }
  }
  return {
    dirtyCount: dirtyPaths.length,
    isClean: dirtyPaths.length === 0,
    dirtyPaths,
    dirtyMemoryPaths,
    dirtyNonMemoryPaths,
    stagedPaths,
    stagedMemoryPaths,
    stagedNonMemoryPaths,
  };
}

/**
 * 尝试在干净工作区上将本地未推送线性提交无冲突变基到上游分支；
 * 若存在本地未推送合并提交或变基冲突，立刻 git rebase --abort 恢复现场。
 */
async function trySafeRebaseOntoUpstream(repoPath, gitRunner) {
  const mergeCheck = await gitRunner(repoPath, ['rev-list', '--merges', '@{u}..HEAD']);
  if (mergeCheck.code === 0 && mergeCheck.stdout.trim()) {
    return {
      ok: false,
      reason: 'remote_diverged',
      error: 'Unpushed local merge commits present; refusing to flatten automatically',
    };
  }
  const rebaseRes = await gitRunner(repoPath, ['rebase', '@{u}']);
  if (rebaseRes.code === 0) {
    return { ok: true };
  }
  await gitRunner(repoPath, ['rebase', '--abort']).catch(() => {});
  return {
    ok: false,
    reason: 'rebase_conflict',
    error: (rebaseRes.stderr || rebaseRes.stdout || 'git rebase conflict').trim().slice(0, 220),
  };
}

/**
 * 探测仓库 Git 健康状态（只读无副作用）。
 */
export async function inspectGitRepoHealth(repoPath, { gitRunner = defaultGitSyncRunner } = {}) {
  const root = path.resolve(repoPath);
  if (!existsSync(root)) {
    return {
      isGitRepo: false,
      repoPath: root,
      isClean: true,
      dirtyCount: 0,
      dirtyPaths: [],
      dirtyMemoryPaths: [],
      dirtyNonMemoryPaths: [],
      stagedPaths: [],
      stagedMemoryPaths: [],
      stagedNonMemoryPaths: [],
    };
  }

  const insideRes = await gitRunner(root, ['rev-parse', '--is-inside-work-tree']);
  if (insideRes.code !== 0 || insideRes.stdout.trim() !== 'true') {
    return {
      isGitRepo: false,
      repoPath: root,
      isClean: true,
      dirtyCount: 0,
      dirtyPaths: [],
      dirtyMemoryPaths: [],
      dirtyNonMemoryPaths: [],
      stagedPaths: [],
      stagedMemoryPaths: [],
      stagedNonMemoryPaths: [],
    };
  }

  const gitDirRes = await gitRunner(root, ['rev-parse', '--git-dir']);
  const gitDirRaw = gitDirRes.code === 0 ? gitDirRes.stdout.trim() : '.git';
  const gitDir = path.isAbsolute(gitDirRaw) ? gitDirRaw : path.resolve(root, gitDirRaw);
  const inProgressOp = detectInProgressGitOp(gitDir);

  const branchRes = await gitRunner(root, ['symbolic-ref', '--short', 'HEAD']);
  const detachedHead = branchRes.code !== 0 || !branchRes.stdout.trim();
  const branch = detachedHead ? null : branchRes.stdout.trim();

  const headRes = await gitRunner(root, ['rev-parse', 'HEAD']);
  const headSha = headRes.code === 0 ? headRes.stdout.trim() : null;

  const upstreamRes = await gitRunner(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  const hasUpstream = upstreamRes.code === 0 && Boolean(upstreamRes.stdout.trim());
  const upstream = hasUpstream ? upstreamRes.stdout.trim() : null;

  const statusRes = await gitRunner(root, ['status', '--porcelain=v1', '-uall']);
  const statusInfo = statusRes.code === 0
    ? parsePorcelainStatus(statusRes.stdout)
    : {
      dirtyCount: 1,
      isClean: false,
      dirtyPaths: [],
      dirtyMemoryPaths: [],
      dirtyNonMemoryPaths: [],
      stagedPaths: [],
      stagedMemoryPaths: [],
      stagedNonMemoryPaths: [],
    };

  return {
    isGitRepo: true,
    repoPath: root,
    gitDir,
    branch,
    detachedHead,
    inProgressOp,
    hasUpstream,
    upstream,
    headSha,
    ...statusInfo,
  };
}

/**
 * 写入前 Git 同步准备：
 * - 非 Git 目录：允许写文件
 * - 正在 merge/rebase/cherry-pick：安全跳过
 * - 脏仓：
 *   - skip：整仓跳过
 *   - write_no_commit：仅写未冲突记忆文件，不提交不推送
 *   - commit_memory（默认）或纯记忆仓（isMemoryOnlyRepo）：允许 --only 隔离提交记忆；
 *     若未落后远端（behind=0）可直接 push；若落后远端且业务仓脏则安全降级仅本地提交
 * - 干净仓 + sync：fetch -> 落后则 pull --ff-only；分叉则尝试无冲突 git rebase @{u}（冲突立刻 --abort 回退）
 */
export async function prepareGitSyncBeforeWrite(repoPath, {
  mode = 'commit',
  dirtyRepoPolicy = 'commit_memory',
  isMemoryOnlyRepo = false,
  gitRunner = defaultGitSyncRunner,
} = {}) {
  const effectiveMode = ['off', 'commit', 'sync'].includes(mode) ? mode : 'commit';
  const effectiveDirtyPolicy = ['commit_memory', 'write_no_commit', 'skip'].includes(dirtyRepoPolicy)
    ? dirtyRepoPolicy
    : 'commit_memory';
  const health = await inspectGitRepoHealth(repoPath, { gitRunner });

  if (!health.isGitRepo) {
    return {
      ok: true,
      mode: effectiveMode,
      isGitRepo: false,
      action: 'non_git',
      allowWrite: true,
      allowCommit: false,
      allowPush: false,
      pulled: false,
      rebased: false,
      ahead: 0,
      behind: 0,
      protectedPaths: [],
      headSha: null,
      health,
    };
  }

  if (health.inProgressOp) {
    return {
      ok: true,
      mode: effectiveMode,
      isGitRepo: true,
      action: 'skipped_git_op',
      reason: `git_${health.inProgressOp}_in_progress`,
      allowWrite: false,
      allowCommit: false,
      allowPush: false,
      pulled: false,
      rebased: false,
      ahead: 0,
      behind: 0,
      protectedPaths: health.dirtyMemoryPaths,
      headSha: health.headSha,
      health,
    };
  }

  if (!health.isClean && !isMemoryOnlyRepo) {
    if (effectiveDirtyPolicy === 'skip') {
      return {
        ok: true,
        mode: effectiveMode,
        isGitRepo: true,
        action: 'skipped_dirty',
        reason: 'dirty_repo_skipped',
        allowWrite: false,
        allowCommit: false,
        allowPush: false,
        pulled: false,
        rebased: false,
        ahead: 0,
        behind: 0,
        protectedPaths: health.dirtyMemoryPaths,
        dirtyCount: health.dirtyCount,
        headSha: health.headSha,
        health,
      };
    }
    if (effectiveDirtyPolicy === 'write_no_commit') {
      return {
        ok: true,
        mode: effectiveMode,
        isGitRepo: true,
        action: 'dirty_write_only',
        reason: 'dirty_repo_no_commit',
        allowWrite: true,
        allowCommit: false,
        allowPush: false,
        pulled: false,
        rebased: false,
        ahead: 0,
        behind: 0,
        protectedPaths: health.dirtyMemoryPaths,
        dirtyCount: health.dirtyCount,
        headSha: health.headSha,
        health,
      };
    }
  } else if (!health.isClean && isMemoryOnlyRepo && effectiveDirtyPolicy === 'skip') {
    return {
      ok: true,
      mode: effectiveMode,
      isGitRepo: true,
      action: 'skipped_dirty',
      reason: 'dirty_repo_skipped',
      allowWrite: false,
      allowCommit: false,
      allowPush: false,
      pulled: false,
      rebased: false,
      ahead: 0,
      behind: 0,
      protectedPaths: health.dirtyMemoryPaths,
      dirtyCount: health.dirtyCount,
      headSha: health.headSha,
      health,
    };
  }

  const protectedPaths = isMemoryOnlyRepo ? [] : health.dirtyMemoryPaths;

  if (effectiveMode === 'off') {
    return {
      ok: true,
      mode: effectiveMode,
      isGitRepo: true,
      action: 'write_only',
      allowWrite: true,
      allowCommit: false,
      allowPush: false,
      pulled: false,
      rebased: false,
      ahead: 0,
      behind: 0,
      protectedPaths,
      headSha: health.headSha,
      health,
    };
  }

  if (effectiveMode === 'commit') {
    return {
      ok: true,
      mode: effectiveMode,
      isGitRepo: true,
      action: health.detachedHead
        ? 'detached_write_only'
        : (health.isClean ? 'ready_commit' : 'dirty_ready_commit'),
      ...(health.detachedHead ? { reason: 'detached_head' } : {}),
      allowWrite: true,
      allowCommit: !health.detachedHead,
      allowPush: false,
      pulled: false,
      rebased: false,
      ahead: 0,
      behind: 0,
      protectedPaths,
      dirtyCount: health.dirtyCount,
      headSha: health.headSha,
      health,
    };
  }

  // effectiveMode === 'sync'
  if (health.detachedHead) {
    return {
      ok: true,
      mode: effectiveMode,
      isGitRepo: true,
      action: 'detached_write_only',
      reason: 'detached_head',
      allowWrite: true,
      allowCommit: false,
      allowPush: false,
      pulled: false,
      rebased: false,
      ahead: 0,
      behind: 0,
      protectedPaths,
      headSha: health.headSha,
      health,
    };
  }

  if (!health.hasUpstream) {
    return {
      ok: true,
      mode: effectiveMode,
      isGitRepo: true,
      action: 'downgraded_no_upstream',
      reason: 'no_upstream_remote',
      allowWrite: true,
      allowCommit: true,
      allowPush: false,
      pulled: false,
      rebased: false,
      ahead: 0,
      behind: 0,
      protectedPaths,
      dirtyCount: health.dirtyCount,
      headSha: health.headSha,
      health,
    };
  }

  const fetchRes = await gitRunner(health.repoPath, ['fetch', '--quiet']);
  if (fetchRes.code !== 0) {
    return {
      ok: true,
      mode: effectiveMode,
      isGitRepo: true,
      action: 'downgraded_fetch_failed',
      reason: 'fetch_failed',
      pullError: (fetchRes.stderr || 'git fetch failed').trim().slice(0, 220),
      allowWrite: true,
      allowCommit: true,
      allowPush: false,
      pulled: false,
      rebased: false,
      ahead: 0,
      behind: 0,
      protectedPaths,
      dirtyCount: health.dirtyCount,
      headSha: health.headSha,
      health,
    };
  }

  let ahead = 0;
  let behind = 0;
  const revListRes = await gitRunner(health.repoPath, ['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
  if (revListRes.code === 0) {
    const parts = revListRes.stdout.trim().split(/\s+/);
    ahead = Number.parseInt(parts[0], 10) || 0;
    behind = Number.parseInt(parts[1], 10) || 0;
  }

  // 脏仓（commit_memory 或纯记忆仓）分支处理：不冒险在脏业务工作区上 pull/rebase
  if (!health.isClean) {
    if (behind === 0) {
      return {
        ok: true,
        mode: effectiveMode,
        isGitRepo: true,
        action: 'dirty_ready_sync',
        allowWrite: true,
        allowCommit: true,
        allowPush: true,
        pulled: false,
        rebased: false,
        ahead,
        behind: 0,
        protectedPaths,
        dirtyCount: health.dirtyCount,
        headSha: health.headSha,
        health,
      };
    }
    // 纯记忆仓或仅 .memory/ 脏（无业务文件脏改动）：允许先提交记忆，提交后若仓库变干净再由 finalize 尝试无冲突 rebase + push
    if (isMemoryOnlyRepo || health.dirtyNonMemoryPaths.length === 0) {
      return {
        ok: true,
        mode: effectiveMode,
        isGitRepo: true,
        action: 'dirty_ready_sync',
        allowWrite: true,
        allowCommit: true,
        allowPush: true,
        needsRebaseBeforePush: true,
        pulled: false,
        rebased: false,
        ahead,
        behind,
        protectedPaths,
        dirtyCount: health.dirtyCount,
        headSha: health.headSha,
        health,
      };
    }
    return {
      ok: true,
      mode: effectiveMode,
      isGitRepo: true,
      action: 'downgraded_dirty_behind',
      reason: ahead > 0 ? 'dirty_repo_diverged' : 'dirty_repo_behind_remote',
      allowWrite: true,
      allowCommit: true,
      allowPush: false,
      pulled: false,
      rebased: false,
      ahead,
      behind,
      protectedPaths,
      dirtyCount: health.dirtyCount,
      headSha: health.headSha,
      health,
    };
  }

  // 干净仓：分叉时自动尝试无冲突 git rebase @{u}；发生任何冲突立刻 --abort 恢复并安全跳过
  let pulled = false;
  let rebased = false;
  let nextHeadSha = health.headSha;
  if (ahead > 0 && behind > 0) {
    const rebase = await trySafeRebaseOntoUpstream(health.repoPath, gitRunner);
    if (!rebase.ok) {
      return {
        ok: true,
        mode: effectiveMode,
        isGitRepo: true,
        action: 'skipped_diverged',
        reason: rebase.reason || 'remote_diverged',
        pullError: rebase.error || null,
        allowWrite: false,
        allowCommit: false,
        allowPush: false,
        pulled: false,
        rebased: false,
        ahead,
        behind,
        protectedPaths: [],
        headSha: health.headSha,
        health,
      };
    }
    pulled = true;
    rebased = true;
    behind = 0;
    const postRev = await gitRunner(health.repoPath, ['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
    if (postRev.code === 0) {
      const p = postRev.stdout.trim().split(/\s+/);
      ahead = Number.parseInt(p[0], 10) || 0;
      behind = Number.parseInt(p[1], 10) || 0;
    }
    const postHead = await gitRunner(health.repoPath, ['rev-parse', 'HEAD']);
    if (postHead.code === 0 && postHead.stdout.trim()) {
      nextHeadSha = postHead.stdout.trim();
    }
  } else if (behind > 0) {
    const pullRes = await gitRunner(health.repoPath, ['pull', '--ff-only', '--quiet']);
    if (pullRes.code !== 0) {
      return {
        ok: true,
        mode: effectiveMode,
        isGitRepo: true,
        action: 'skipped_pull_failed',
        reason: 'pull_ff_only_failed',
        pullError: (pullRes.stderr || 'git pull --ff-only failed').trim().slice(0, 220),
        allowWrite: false,
        allowCommit: false,
        allowPush: false,
        pulled: false,
        rebased: false,
        ahead,
        behind,
        protectedPaths: [],
        headSha: health.headSha,
        health,
      };
    }
    pulled = true;
    behind = 0;
    const postHead = await gitRunner(health.repoPath, ['rev-parse', 'HEAD']);
    if (postHead.code === 0 && postHead.stdout.trim()) {
      nextHeadSha = postHead.stdout.trim();
    }
  }

  return {
    ok: true,
    mode: effectiveMode,
    isGitRepo: true,
    action: rebased ? 'rebased_ready_sync' : (pulled ? 'pulled_ready_sync' : 'ready_sync'),
    allowWrite: true,
    allowCommit: true,
    allowPush: true,
    pulled,
    rebased,
    ahead,
    behind,
    protectedPaths: [],
    headSha: nextHeadSha,
    health: { ...health, headSha: nextHeadSha },
  };
}

/**
 * 写入后 Git 同步收尾：
 * - 精准只暂存本次受控记忆路径（按需排除 episodes/）
 * - 独立 commit，绝不碰业务代码
 * - sync 模式下自动 push（绝不 --force），推送失败保留本地提交供下次自动补推
 */
export async function finalizeGitSyncAfterWrite(repoPath, {
  prep,
  pathsToStage = [],
  excludeEpisodesOnPush = false,
  commitMessagePrefix = 'chore(memory):',
  summary = 'nightly auto-consolidate',
  gitRunner = defaultGitSyncRunner,
} = {}) {
  const root = path.resolve(repoPath);
  const effectivePrep = prep ?? await prepareGitSyncBeforeWrite(root, { mode: 'commit', gitRunner });
  const mode = effectivePrep.mode || 'commit';

  if (!effectivePrep.isGitRepo) {
    return {
      ok: true,
      mode,
      status: 'non_git',
      pulled: false,
      committed: false,
      pushed: false,
      commitHash: null,
      stagedPaths: [],
    };
  }

  if (!effectivePrep.allowCommit) {
    return {
      ok: true,
      mode,
      status: effectivePrep.action === 'dirty_write_only'
        ? 'dirty_write_only'
        : (effectivePrep.action || 'write_only'),
      reason: effectivePrep.reason || null,
      pulled: Boolean(effectivePrep.pulled),
      committed: false,
      pushed: false,
      commitHash: null,
      stagedPaths: [],
    };
  }

  const stageCandidates = [];
  const excludedEpisodes = [];
  const seen = new Set();
  for (const raw of Array.isArray(pathsToStage) ? pathsToStage : []) {
    const rel = normalizeRelPath(raw);
    if (!rel || rel.includes('..') || path.isAbsolute(rel) || seen.has(rel)) continue;
    seen.add(rel);
    if (mode === 'sync' && excludeEpisodesOnPush && isEpisodeRelPath(rel)) {
      excludedEpisodes.push(rel);
      continue;
    }
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root + path.sep)) continue;
    if (existsSync(abs)) {
      stageCandidates.push(rel);
    }
  }

  let committed = false;
  let commitHash = null;
  let stagedPaths = [];

  if (stageCandidates.length > 0) {
    const addRes = await gitRunner(root, ['add', '--', ...stageCandidates]);
    if (addRes.code !== 0) {
      return {
        ok: false,
        mode,
        status: 'git_add_failed',
        error: (addRes.stderr || 'git add failed').trim().slice(0, 220),
        pulled: Boolean(effectivePrep.pulled),
        committed: false,
        pushed: false,
        commitHash: null,
        stagedPaths: [],
      };
    }

    const stagedListRes = await gitRunner(root, ['diff', '--cached', '--name-only', '--', ...stageCandidates]);
    const actualStaged = stagedListRes.code === 0
      ? stagedListRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
      : [];
    if (actualStaged.length > 0) {
      const cleanPrefix = String(commitMessagePrefix || 'chore(memory):').replace(/[\r\n]+/g, ' ').trim().slice(0, 48) || 'chore(memory):';
      const cleanSummary = String(summary || 'nightly auto-consolidate').replace(/[\r\n]+/g, ' ').trim().slice(0, 100);
      const message = `${cleanPrefix} ${cleanSummary}`.trim();
      // 使用 --only 仅提交受控记忆路径，完全不触碰用户在暂存区或工作区中的业务代码改动
      const commitRes = await gitRunner(root, ['commit', '--only', '-m', message, '--', ...actualStaged]);
      if (commitRes.code !== 0) {
        return {
          ok: false,
          mode,
          status: 'git_commit_failed',
          error: (commitRes.stderr || 'git commit failed').trim().slice(0, 220),
          pulled: Boolean(effectivePrep.pulled),
          rebased: Boolean(effectivePrep.rebased),
          committed: false,
          pushed: false,
          commitHash: null,
          stagedPaths: [],
        };
      }
      committed = true;
      stagedPaths = actualStaged;
      const hashRes = await gitRunner(root, ['rev-parse', '--short', 'HEAD']);
      if (hashRes.code === 0 && hashRes.stdout.trim()) {
        commitHash = hashRes.stdout.trim();
      }
    }
  }

  let pulled = Boolean(effectivePrep.pulled);
  let rebased = Boolean(effectivePrep.rebased);
  const shouldPush = mode === 'sync' && effectivePrep.allowPush && (committed || (effectivePrep.ahead || 0) > 0 || rebased);
  if (shouldPush) {
    let rebasedBeforePush = false;
    if (effectivePrep.needsRebaseBeforePush) {
      const postHealth = await inspectGitRepoHealth(root, { gitRunner });
      if (!postHealth.isClean || postHealth.inProgressOp) {
        return {
          ok: true,
          mode,
          status: committed ? 'committed_local_only' : 'dirty_write_only',
          reason: 'dirty_repo_behind_remote',
          pulled,
          rebased,
          committed,
          pushed: false,
          commitHash,
          stagedPaths,
          excludedEpisodes,
        };
      }
      await gitRunner(root, ['fetch', '--quiet']);
      const rb = await trySafeRebaseOntoUpstream(root, gitRunner);
      if (!rb.ok) {
        return {
          ok: true,
          mode,
          status: committed ? 'committed_push_failed' : 'push_failed',
          reason: rb.reason,
          pulled,
          rebased,
          committed,
          pushed: false,
          commitHash,
          stagedPaths,
          excludedEpisodes,
          pushError: rb.error || 'git rebase failed before push',
        };
      }
      rebasedBeforePush = true;
      pulled = true;
      rebased = true;
      if (committed) {
        const hashRes = await gitRunner(root, ['rev-parse', '--short', 'HEAD']);
        if (hashRes.code === 0 && hashRes.stdout.trim()) {
          commitHash = hashRes.stdout.trim();
        }
      }
    }

    let pushRes = await gitRunner(root, ['push']);
    // 若在 LLM 执行期间远端恰巧新增提交导致非快进拒推，且当前工作区干净，自动尝试 1 次无冲突 rebase 后重试 push
    if (pushRes.code !== 0 && !rebasedBeforePush) {
      const postHealth = await inspectGitRepoHealth(root, { gitRunner });
      if (postHealth.isClean && !postHealth.inProgressOp) {
        const retryFetch = await gitRunner(root, ['fetch', '--quiet']);
        if (retryFetch.code === 0) {
          const revCheck = await gitRunner(root, ['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
          const behindNow = revCheck.code === 0 ? (Number.parseInt(revCheck.stdout.trim().split(/\s+/)[1], 10) || 0) : 0;
          if (behindNow > 0) {
            const rb = await trySafeRebaseOntoUpstream(root, gitRunner);
            if (rb.ok) {
              pulled = true;
              rebased = true;
              if (committed) {
                const hashRes = await gitRunner(root, ['rev-parse', '--short', 'HEAD']);
                if (hashRes.code === 0 && hashRes.stdout.trim()) {
                  commitHash = hashRes.stdout.trim();
                }
              }
              pushRes = await gitRunner(root, ['push']);
            } else {
              return {
                ok: true,
                mode,
                status: committed ? 'committed_push_failed' : 'push_failed',
                reason: rb.reason,
                pulled,
                rebased,
                committed,
                pushed: false,
                commitHash,
                stagedPaths,
                excludedEpisodes,
                pushError: rb.error || (pushRes.stderr || 'git push failed').trim().slice(0, 240),
              };
            }
          }
        }
      }
    }

    if (pushRes.code === 0) {
      return {
        ok: true,
        mode,
        status: 'synced',
        pulled,
        rebased,
        committed,
        pushed: true,
        commitHash,
        stagedPaths,
        excludedEpisodes,
      };
    }
    return {
      ok: true,
      mode,
      status: committed ? 'committed_push_failed' : 'push_failed',
      pulled,
      rebased,
      committed,
      pushed: false,
      commitHash,
      stagedPaths,
      excludedEpisodes,
      pushError: (pushRes.stderr || 'git push failed').trim().slice(0, 240),
    };
  }

  if (committed) {
    return {
      ok: true,
      mode,
      status: (effectivePrep.action === 'downgraded_fetch_failed'
        || effectivePrep.action === 'downgraded_no_upstream'
        || effectivePrep.action === 'downgraded_dirty_behind')
        ? 'committed_local_only'
        : 'committed',
      reason: effectivePrep.reason || null,
      pulled,
      rebased,
      committed: true,
      pushed: false,
      commitHash,
      stagedPaths,
      excludedEpisodes,
    };
  }

  return {
    ok: true,
    mode,
    status: pulled ? 'pulled_no_changes' : 'no_changes',
    pulled,
    rebased,
    committed: false,
    pushed: false,
    commitHash: null,
    stagedPaths: [],
    excludedEpisodes,
  };
}

/**
 * 安全回滚一次记忆提交（仅允许 revert 提交信息以记忆前缀开头的提交，且要求工作区干净）。
 */
export async function rollbackGitMemoryCommit(repoPath, {
  commitHash,
  allowedPrefix = 'chore(memory):',
  gitRunner = defaultGitSyncRunner,
} = {}) {
  const root = path.resolve(repoPath);
  const hash = String(commitHash ?? '').trim();
  if (!/^[0-9a-f]{6,40}$/i.test(hash)) {
    return { ok: false, code: 'INVALID_COMMIT_HASH', message: 'Invalid git commit hash' };
  }
  const health = await inspectGitRepoHealth(root, { gitRunner });
  if (!health.isGitRepo) {
    return { ok: false, code: 'NOT_A_GIT_REPO', message: 'Target directory is not a git repository' };
  }
  if (!health.isClean || health.inProgressOp) {
    return { ok: false, code: 'REPO_NOT_CLEAN', message: 'Working tree must be clean before rolling back a memory commit' };
  }
  const msgRes = await gitRunner(root, ['log', '-1', '--format=%s', hash]);
  if (msgRes.code !== 0) {
    return { ok: false, code: 'COMMIT_NOT_FOUND', message: 'Commit not found in repository' };
  }
  const subject = msgRes.stdout.trim();
  const prefix = String(allowedPrefix || 'chore(memory):').trim();
  if (!subject.startsWith(prefix) && !subject.startsWith('chore(memory):')) {
    return {
      ok: false,
      code: 'NOT_A_MEMORY_COMMIT',
      message: `Refusing to revert non-memory commit: ${subject.slice(0, 80)}`,
    };
  }
  const revertRes = await gitRunner(root, ['revert', '--no-edit', hash]);
  if (revertRes.code !== 0) {
    await gitRunner(root, ['revert', '--abort']).catch(() => {});
    return {
      ok: false,
      code: 'REVERT_FAILED',
      message: (revertRes.stderr || 'git revert failed').trim().slice(0, 240),
    };
  }
  const newHashRes = await gitRunner(root, ['rev-parse', '--short', 'HEAD']);
  return {
    ok: true,
    revertedCommit: hash,
    revertCommit: newHashRes.code === 0 ? newHashRes.stdout.trim() : null,
  };
}

/**
 * 0-Token 只读扫描多个工作区（及可选个人知识库）的 Git 同步需求：
 * 仅返回存在未提交改动、落后远端、领先未推、分支分叉或 Git 进行中操作的仓库。
 */
export async function scanWorkspacesGitSyncNeeds(workspaces = [], {
  fetchRemote = true,
  gitRunner = defaultGitSyncRunner,
} = {}) {
  const items = [];
  const seenPaths = new Set();

  for (const ws of Array.isArray(workspaces) ? workspaces : []) {
    if (!ws || !ws.path) continue;
    const root = path.resolve(ws.path);
    if (seenPaths.has(root)) continue;
    seenPaths.add(root);

    const health = await inspectGitRepoHealth(root, { gitRunner });
    if (!health.isGitRepo) continue;

    let ahead = 0;
    let behind = 0;
    let fetchError = null;
    if (health.hasUpstream && !health.detachedHead) {
      if (fetchRemote) {
        const fetchRes = await gitRunner(root, ['fetch', '--quiet']);
        if (fetchRes.code !== 0) {
          fetchError = (fetchRes.stderr || 'git fetch failed').trim().slice(0, 160);
        }
      }
      const revListRes = await gitRunner(root, ['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
      if (revListRes.code === 0) {
        const parts = revListRes.stdout.trim().split(/\s+/);
        ahead = Number.parseInt(parts[0], 10) || 0;
        behind = Number.parseInt(parts[1], 10) || 0;
      }
    }

    const reasons = [];
    if (health.inProgressOp) reasons.push(`git_${health.inProgressOp}_in_progress`);
    if (ahead > 0 && behind > 0) reasons.push('diverged');
    else {
      if (behind > 0) reasons.push('behind_remote');
      if (ahead > 0) reasons.push('ahead_unpushed');
    }
    if (health.dirtyCount > 0) reasons.push('dirty_working_tree');

    if (reasons.length === 0) continue;

    items.push({
      workspaceId: ws.id || null,
      name: ws.title || path.basename(root),
      path: root,
      branch: health.branch,
      upstream: health.upstream,
      detachedHead: Boolean(health.detachedHead),
      inProgressOp: health.inProgressOp || null,
      headSha: health.headSha ? health.headSha.slice(0, 10) : null,
      ahead,
      behind,
      dirtyCount: health.dirtyCount,
      dirtyPathsSample: (health.dirtyPaths ?? []).slice(0, 10),
      reasons,
      ...(fetchError ? { fetchError } : {}),
    });
  }

  const fingerprint = items
    .map((it) => `${it.path}:${it.headSha || ''}:${it.ahead}:${it.behind}:${it.dirtyCount}:${it.inProgressOp || ''}`)
    .sort()
    .join('|');

  return { items, fingerprint };
}

/**
 * 生成交给个人助理综合处理多个 Git 仓库（代码 + 文档 + .memory/ 一体化同步）的清晰指令。
 */
export function buildSmartGitSyncPrompt(items = []) {
  const list = Array.isArray(items) ? items : [];
  const lines = [
    '[Git 仓库智能同步] 检测到以下 Git 仓库存在未提交改动、远端新提交或分支分叉，请你逐个查看真实 diff 与提交历史，综合判断并连同 `.memory/` 记忆一起完成安全同步：',
    '',
  ];
  for (const it of list.slice(0, 12)) {
    const flags = [];
    if (it.inProgressOp) flags.push(`正处于 ${it.inProgressOp}`);
    if (it.ahead > 0 && it.behind > 0) flags.push(`分叉 ahead ${it.ahead} / behind ${it.behind}`);
    else {
      if (it.behind > 0) flags.push(`落后远端 ${it.behind} 条`);
      if (it.ahead > 0) flags.push(`本地领先 ${it.ahead} 条未推`);
    }
    if (it.dirtyCount > 0) flags.push(`${it.dirtyCount} 处未提交改动`);
    lines.push(`- **${it.name}**（\`${it.path}\`，分支 \`${it.branch || 'detached'}\`）：${flags.join('，')}`);
    if (Array.isArray(it.dirtyPathsSample) && it.dirtyPathsSample.length > 0) {
      const more = it.dirtyCount > it.dirtyPathsSample.length ? ` 等共 ${it.dirtyCount} 个文件` : '';
      lines.push(`  - 涉及文件：${it.dirtyPathsSample.slice(0, 6).join('、')}${more}`);
    }
  }
  lines.push(
    '',
    '处理原则（安全与判断标准）：',
    '1. **先看再动**：对每个仓库先运行只读 `git status`、`git diff --stat`、`git log --oneline HEAD..@{u}` / `@{u}..HEAD`，弄清改了什么再决定。',
    '2. **一体化综合处理（代码/文档 + `.memory/` 一起判断）**：',
    '   - 仅落后远端且工作区干净 → 直接 `git pull --ff-only`；',
    '   - 改动已完成且清晰 → 如项目启用了 `.memory/` 可顺手补齐必要更新，按合理粒度 `git add` + 清晰中文/规范 commit 信息提交并 `git push`；',
    '   - 仅有 `.DS_Store` 等明显系统垃圾文件 → 提示或清理（不提交进仓库）；',
    '   - 明显未写完的半成品代码、大面积不确定删改或疑似密钥/凭据 → **不要擅自提交或丢弃**，明确列出并问我确认；',
    '   - 分支分叉（`ahead > 0 && behind > 0`）→ 对比两边提交内容；无实质冲突时用 `git pull --rebase`（若遇冲突立刻 `git rebase --abort` 还原）并推送；真冲突则列出双方差异向我说明。',
    '3. **不可违背的红线**：绝不执行 `git push --force`，绝不用 `git reset --hard` / `git checkout --` 丢弃未提交改动，绝不提交任何 `.env`、密钥、密码或 Token。',
    '4. **收尾汇报**：最后用简洁表格逐仓汇报「已同步 / 已拉取 / 需我确认」结果。',
  );
  return lines.join('\n');
}
