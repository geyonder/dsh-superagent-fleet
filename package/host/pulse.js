// B1 项目事实采集（主动化 v1 §8，2026-11-21）——独立实验。
// 只验证一件事：少量项目事实是否准确、稳定、低成本（§8.1）。不是自动接管，
// 不判断项目是否停滞；第一版只有手动触发的采集接口和测试，不新增定时任务。
// 边界（§8.2）：默认只采集已接管工作区；未接管工作区不进入采集列表。
// 字段（§8.3）：workspaceId/collectedAt/采集状态/最后提交时间/未提交改动数/
// 活跃会话数/最近会话活动时间。不采集提交标题、哈希、24 小时文件数——当前没有
// 消费方，且提交标题可能把敏感内容或恶意指令带进模型上下文。
// 本模块是纯逻辑：git 调用经 runner 注入（测试假件）；不直接访问文件系统与 DSH。
// 目录缺失/无权限的预检由调用方（Service）完成——runner 无法区分 cwd 缺失与 git 缺失。

import path from 'node:path';

// 时钟统一：所有事实内时间戳（collectedAt）与 runPulseCollection 的
// startedAt/finishedAt 同源——都取注入的 now()，默认真实时间。
// 不在模块内直接 new Date()，否则固定时钟测试下快照时间戳互相不一致。
const defaultNow = () => new Date();

// 采集状态（§8.5/§8.6）：失败状态也属于事实，不得把失败显示成「没有活动」。
// degraded：git 环境异常，或主工作区自观察无法可靠排除快照写入时明确降级（§8.6）。
export const PULSE_STATUSES = Object.freeze([
  'ok', 'not_git', 'missing', 'permission_denied', 'timeout', 'empty_repo', 'degraded',
]);

// 采集节奏（§8.4）：并发 2、单工作区 2 秒、总 10 秒。实测后再调整。
export const PULSE_PER_WORKSPACE_TIMEOUT_MS = 2000;
export const PULSE_TOTAL_TIMEOUT_MS = 10_000;
export const PULSE_CONCURRENCY = 2;

// runner 契约：runner(args, { timeoutMs, cwd, env }) => { code, stdout, stderr, killed?, spawnError? }。
// env 固定带 GIT_OPTIONAL_LOCKS=0（§8.4：避免状态刷新获取可选锁或写索引）与
// LC_ALL=C——git 的 stderr 消息语言必须稳定，否则中文 locale（「不是 Git 仓库」）
// 会被误分类成 degraded（2026-11-22 Linux 远端实测发现）。
// 返回值永不抛错；失败统一转成 { error: <PULSE_STATUSES 之一>, stdout }。
async function gitCall(runner, args, { timeoutMs, cwd }) {
  let res;
  try {
    res = await runner(args, { timeoutMs, cwd, env: { GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' } });
  } catch (error) {
    return { error: 'degraded', stdout: '', raw: { spawnError: error } };
  }
  if (res.spawnError || res.killed || res.code !== 0) {
    return { error: classifyGitFailure(res), stdout: res.stdout ?? '', raw: res };
  }
  return { error: null, stdout: res.stdout ?? '', raw: res };
}

// git 失败分类（§8.5）。英文消息为主（LC_ALL=C 保证）；中文措辞兜底兼容
// LC_ALL 未生效的环境（2026-11-22 Linux 远端实测：zh_CN locale 的 git）。
export function classifyGitFailure({ code, stderr, killed, spawnError } = {}) {
  if (spawnError) return 'degraded'; // git 二进制缺失等环境问题（目录缺失/无权限由 Service 预检）
  if (killed || code === null || code === undefined) return 'timeout';
  const text = String(stderr ?? '');
  if (/not a git repository|不是 ?Git 仓库/i.test(text)) return 'not_git';
  if (/does not have any commits yet|当前分支.*没有任何提交/i.test(text)) return 'empty_repo';
  if (/Permission denied|EACCES|权限/i.test(text)) return 'permission_denied';
  return 'degraded';
}

// 单工作区采集。sessionsInfo = {activeSessions, lastSessionActivityAt}，
// 由 Service 经 DSH Workspace.sessionIds 关联（§8.4：不自造 cwd 前缀归属）。
export async function collectWorkspaceFacts({ workspaceId, wsPath, controlRoot, git, sessionsInfo, timeoutMs, now = defaultNow }) {
  const base = {
    workspaceId,
    collectedAt: now().toISOString(),
    status: 'ok',
    lastCommitAt: null,
    dirtyCount: 0,
    activeSessions: sessionsInfo?.activeSessions ?? 0,
    lastSessionActivityAt: sessionsInfo?.lastSessionActivityAt ?? null,
  };
  // 仓库根查询：not_git / timeout / 其他失败都如实返回（§8.5）。
  const root = await gitCall(git, ['rev-parse', '--show-toplevel'], { timeoutMs, cwd: wsPath });
  if (root.error) return { ...base, status: root.error };

  // 工作区就是仓库根 → 采集整个工作区；是父仓库的子目录 → 提交与状态查询都
  // 限定到该子目录（pathspec '.' 以工作区为 cwd），不把父仓库其他目录算进来（§8.4）。
  const porcelain = await gitCall(git, ['status', '--porcelain', '--', '.'], { timeoutMs, cwd: wsPath });
  if (porcelain.error) return { ...base, status: porcelain.error };

  // 主工作区自观察排除（§8.6）：快照写入不算新改动；无法可靠排除时明确降级。
  // porcelain v1 的路径相对仓库根（--show-toplevel）而非 cwd：工作区是父仓库的
  // 子目录时，前缀必须以仓库根为基准，否则快照写入会计入 dirtyCount。
  const selfPrefix = selfObservationPrefix({ wsPath: root.stdout.trim() || wsPath, controlRoot });
  const dirty = countPorcelainLines(porcelain.stdout, selfPrefix);
  if (dirty.degraded) return { ...base, status: 'degraded', dirtyCount: null };

  // 最后提交时间（限定子目录）；空仓库如实返回 empty_repo——未提交改动数仍是事实。
  const lastCommit = await gitCall(git, ['log', '-1', '--format=%cI', '--', '.'], { timeoutMs, cwd: wsPath });
  if (lastCommit.error === 'empty_repo') {
    return { ...base, status: 'empty_repo', dirtyCount: dirty.count };
  }
  if (lastCommit.error) return { ...base, status: lastCommit.error, dirtyCount: dirty.count };
  const commitAt = lastCommit.stdout.trim();
  return {
    ...base,
    status: 'ok',
    dirtyCount: dirty.count,
    lastCommitAt: /^\d{4}-\d{2}-\d{2}T/.test(commitAt) ? commitAt : null,
  };
}

// 主工作区自观察过滤（§8.6）：controlRoot 在基准目录内时，返回需要过滤的相对
// 前缀；不在范围内返回 null。控制目录就是基准目录时快照直接在 pulse/ 下。
// wsPath 参数是 porcelain 路径的基准（仓库根），不是被采集工作区的 cwd——
// 两者只在「工作区即仓库根」时相同（调用方见 collectWorkspaceFacts）。
export function selfObservationPrefix({ wsPath, controlRoot }) {
  if (!controlRoot) return null;
  const rel = path.relative(path.resolve(wsPath), path.resolve(controlRoot));
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  if (rel === '') return 'pulse';
  return `${rel.replace(/\\/g, '/')}/pulse`;
}

// porcelain v1 计数。路径占 3 字符头（XY+空格）；含空格/非 ASCII 的路径由 git
// 以 C 风格引号包裹（XY 头仍在，路径带引号）。过滤前缀自身无需转义时剥引号
// 比对；前缀需要转义且存在引号路径时无法可靠排除自身写入 → degraded（§8.6）。
export function countPorcelainLines(stdout, selfPrefix) {
  const lines = String(stdout).split('\n').filter((l) => l.length > 0);
  const pathOf = (line) => {
    const raw = line.slice(3);
    return raw.startsWith('"') && raw.endsWith('"')
      ? raw.slice(1, -1).replace(/\\(["\\])/g, '$1')
      : raw;
  };
  if (selfPrefix && /[^A-Za-z0-9._@/-]/.test(selfPrefix)
      && lines.some((l) => l.slice(3).startsWith('"'))) {
    return { count: lines.length, degraded: true };
  }
  let count = 0;
  for (const line of lines) {
    const p = pathOf(line);
    const bare = selfPrefix ? selfPrefix.replace(/\/$/, '') : null;
    // 按目录边界匹配：前缀 'pulse' 不得吞掉同级的 pulse.js / pulse-notes.md。
    if (bare && (p === bare || p.startsWith(`${bare}/`))) continue;
    count += 1;
  }
  return { count, degraded: false };
}

// 并发采集（§8.4）：并发 2、单工作区 2 秒、总 10 秒——大仓库超时不阻塞其他
// 工作区（§8.7）。超过总时限未开工的目标直接返回 timeout（仍是事实）。
export async function runPulseCollection({
  targets, git, buildSessionsInfo, now = defaultNow,
  concurrency = PULSE_CONCURRENCY, totalTimeoutMs = PULSE_TOTAL_TIMEOUT_MS,
  perWorkspaceTimeoutMs = PULSE_PER_WORKSPACE_TIMEOUT_MS,
}) {
  const startedAt = now();
  const deadline = startedAt.getTime() + totalTimeoutMs;
  const results = new Array(targets.length);
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= targets.length) return;
      const target = targets[index];
      // 时钟统一取注入的 now()：测试可注入固定时钟；真实宿主即真实时间。
      // 不混用 Date.now()——否则固定时钟下 remaining 恒为负，全部误判 timeout。
      const remaining = deadline - now().getTime();
      if (remaining <= 0) {
        results[index] = timeoutFact(target.workspaceId, now);
        continue;
      }
      let info = { activeSessions: 0, lastSessionActivityAt: null };
      try {
        info = (await buildSessionsInfo?.(target)) ?? info;
      } catch { /* 会话信息失败不算采集失败：如实置空 */ }
      try {
        results[index] = await collectWorkspaceFacts({
          workspaceId: target.workspaceId, wsPath: target.path,
          controlRoot: target.controlRoot, git, sessionsInfo: info,
          timeoutMs: Math.min(perWorkspaceTimeoutMs, remaining), now,
        });
      } catch (error) {
        // 未分类异常：如实降级，不吞也不伪装成「没有活动」。
        results[index] = {
          ...timeoutFact(target.workspaceId, now),
          status: 'degraded',
          activeSessions: info.activeSessions ?? null,
          lastSessionActivityAt: info.lastSessionActivityAt ?? null,
          error: String(error?.message ?? error).slice(0, 200),
        };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, targets.length)) }, worker));
  return { startedAt: startedAt.toISOString(), finishedAt: now().toISOString(), workspaces: results };
}

function timeoutFact(workspaceId, now = defaultNow) {
  return {
    workspaceId,
    collectedAt: now().toISOString(),
    status: 'timeout',
    lastCommitAt: null,
    dirtyCount: null,
    activeSessions: null,
    lastSessionActivityAt: null,
  };
}
