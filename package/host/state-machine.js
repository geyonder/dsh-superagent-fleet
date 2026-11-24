// Fleet 任务生命周期状态机（阶段 1，纯逻辑）。
// 契约来源：docs/MVP开发蓝图.md 第 5.1 节（操作级转换表、守卫、非法转换拒绝）。
// 本文件不访问文件系统和 DSH 运行时；调用方传入当前任务、输入和守卫事实，
// 状态机返回新的任务草稿或抛出 FleetTransitionError。

import { validateTaskPayload } from './task-schema.js';

export const LIFECYCLES = Object.freeze([
  'draft', 'planned', 'active', 'blocked', 'completed', 'archived', 'cancelled',
]);

export const OP_NAMES = Object.freeze([
  'createTask', 'bindSession', 'routePreview', 'routeCommit', 'routeRollback', 'block',
  'complete', 'reopen', 'archive', 'cancel',
]);

export class FleetTransitionError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = 'FleetTransitionError';
    this.code = code;
  }
}

function reject(op, task, reason) {
  const status = task ? task.status : '∅';
  throw new FleetTransitionError(
    'TRANSITION_REJECTED',
    `operation ${op} is not allowed from status ${status}: ${reason}`,
  );
}

// 同一 workspace 至多一个 active 任务（蓝图第 5.1 节 MVP 约束）。
// tasks 为全部任务 payload；exceptTaskId 是当前任务自身。
// 2026-11-20 D-041 收窄：约束只存在于「动手改文件」的 execute 任务之间
// （kind 缺省视为 execute，兼容存量）。query/reminder 是只读/无操作任务：
// 既不占用写手术台，也不被执行任务阻塞——否则一个慢执行任务会卡死
// 同工作区的所有快问快答（R2 实测输入）。
export function findWorkspaceActiveConflict(tasks, workspaceId, exceptTaskId, selfKind) {
  const kind = selfKind ?? 'execute';
  if (kind !== 'execute') return null;
  for (const task of tasks) {
    if (task.workspaceId !== workspaceId) continue;
    if (task.taskId === exceptTaskId) continue;
    if (task.status !== 'active') continue;
    if ((task.kind ?? 'execute') !== 'execute') continue;
    return task.taskId;
  }
  return null;
}

// 未完成 operation 阻塞状态转换（蓝图第 5.1 节规则 4）。
export function assertNoOpenOperation(task) {
  if (task.operation !== null && task.operation !== undefined) {
    const phase = task.operation.phase ?? 'unknown';
    if (phase !== 'completed' && phase !== 'cancelled') {
      throw new FleetTransitionError(
        'OPERATION_OPEN',
        `task ${task.taskId} has an open operation (${task.operation.kind}/${phase}); resolve it first`,
      );
    }
  }
}

const NON_TERMINAL = new Set(['draft', 'planned', 'active', 'blocked', 'completed']);

/**
 * 应用一个操作，返回新的任务 payload（不 stamped revision/时间戳；由 RegistryStore 负责）。
 *
 * @param taskOrGap null 表示创建；否则为当前 TaskRecord payload。
 * @param op 操作名（见 OP_NAMES）。
 * @param input 操作输入。
 * @param context 守卫事实：
 *   - createTask: { workspace, workspacePath, now }
 *   - bindSession: { session {sessionId,cwd}, workspacePath, tasks }
 *   - routePreview: { session, workspacePath }
 *   - routeCommit: { session, workspacePath, previewFresh, userConfirmed, now }
 *   - block: { reason }
 *   - complete: { sessionIdle, validationEvidence }
 *   - reopen: { userConfirmed, planHashValid, session, tasks }
 *   - archive: { userConfirmed, archiveDir }
 *   - cancel: { userConfirmed }（A3：不再要求 sessionIdle）
 */
export function applyTransition(taskOrGap, op, input, context) {
  if (!OP_NAMES.includes(op)) {
    throw new FleetTransitionError('UNKNOWN_OPERATION', `unknown operation ${String(op)}`);
  }
  const handler = HANDLERS[op];
  return handler(taskOrGap, input ?? {}, context ?? {});
}

const HANDLERS = {
  createTask(gap, input, context) {
    if (gap !== null && gap !== undefined) {
      reject('createTask', gap, 'taskId already exists; use an update operation');
    }
    const { workspaceId, title, writeScopes } = input;
    const now = required(context, 'now');
    const candidate = {
      schemaVersion: 1,
      workspaceId: required(input, 'workspaceId'),
      taskId: null, // 任务编号由 RegistryStore 在同一把锁内分配
      title: required(input, 'title'),
      status: 'draft',
      createdAt: now,
      updatedAt: now,
      reopenedFrom: input.reopenedFrom ?? null,
      planPath: null, // 由调用方在创建 plan.md 后通过 context.planPath 提供
      planHash: null,
      docsBase: null, // 由 RegistryStore 落盘 plan 后设置为 'workspace'（D-016）
      bots: normalizeBots(input.bots ?? []), // 挂载的领域胶囊（D-017）
      fleetBots: normalizeFleetBots(input.fleetBots ?? []), // 挂载的 Fleet Bot（第二阶段，记忆注入走 home.renderBotContext）
      ownerBotId: input.ownerBotId ?? null, // 负责人 Bot（第三阶段 P3-9）：多 Bot 任务必须有一个
      origin: input.origin ?? null, // 任务来源：null | router | inbox | panel | tool（第二阶段）
      originSessionId: input.originSessionId ?? null, // 派发发起的主对话会话（2026-11-22 UX 模块三：回报防串台）
      kind: input.kind ?? 'execute', // 任务类型（2026-11-19 P0-3）：execute | query | reminder
      lightweight: input.lightweight === true, // 轻量梯度（2026-11-22 UX 模块四）：单步小修改免 plan.md 与门禁
      modelTier: null, // 用户手动模型档位（D-019）；null = 按阶段自动选择
      writeScopes: normalizeScopes(writeScopes ?? []),
      base: input.base ?? null,
      worktree: null,
      activeSessionId: null,
      sessions: [],
      operation: null,
      archive: null,
      lastError: null,
    };
    if (candidate.planPath === null && context.planPath) {
      candidate.planPath = context.planPath;
      candidate.planHash = required(context, 'planHash');
    }
    validateTaskPayload(candidate, { allowDraftPlaceholders: true });
    return candidate;
  },

  bindSession(task, input, context) {
    assertNoOpenOperation(task);
    requireStatus(task, 'bindSession', ['draft', 'planned']);
    const session = required(context, 'session');
    const workspacePath = required(context, 'workspacePath');
    if (!session || typeof session.sessionId !== 'string') {
      reject('bindSession', task, 'target session not found');
    }
    if (session.cwd !== workspacePath) {
      reject('bindSession', task, `session cwd ${session.cwd} does not match workspace ${workspacePath}`);
    }
    // 蓝图 5.1 bindSession guard：目标 Session 未被其他施工中任务占用。
    const occupant = required(context, 'tasks').find((other) => other.taskId !== task.taskId
      && other.activeSessionId === session.sessionId
      && ['planned', 'active', 'blocked'].includes(other.status));
    if (occupant) {
      reject('bindSession', task, `session is already bound to task ${occupant.taskId}`);
    }
    const conflict = findWorkspaceActiveConflict(required(context, 'tasks'), task.workspaceId, task.taskId, task.kind);
    if (conflict) {
      reject('bindSession', task, `workspace already has active task ${conflict}`);
    }
    const next = cloneTask(task);
    demoteActiveSession(next, session.sessionId, context.now);
    next.sessions.push({ sessionId: session.sessionId, role: 'active', joinedAt: context.now ?? nowIso() });
    next.activeSessionId = session.sessionId;
    next.status = 'planned';
    return next;
  },

  routePreview(task, input, context) {
    assertNoOpenOperation(task);
    requireStatus(task, 'routePreview', ['planned', 'blocked', 'active']);
    required(input, 'requestId');
    required(input, 'body');
    // 预览不落 registry 状态；仅验证任务与会话仍然匹配。
    assertSessionMatch(task, context);
    return cloneTask(task);
  },

  routeCommit(task, input, context) {
    assertNoOpenOperation(task);
    requireStatus(task, 'routeCommit', ['planned', 'blocked', 'active']);
    required(input, 'requestId');
    if (context.previewFresh !== true) {
      reject('routeCommit', task, 'route preview is missing, stale, or invalid');
    }
    if (context.userConfirmed !== true) {
      reject('routeCommit', task, 'explicit user confirmation is required');
    }
    assertSessionMatch(task, context);
    const conflict = findWorkspaceActiveConflict(required(context, 'tasks'), task.workspaceId, task.taskId, task.kind);
    if (conflict) {
      reject('routeCommit', task, `workspace already has active task ${conflict}`);
    }
    const next = cloneTask(task);
    next.status = 'active';
    next.lastError = null;
    return next;
  },

  // 主对话派发失败回滚（第二阶段 P2-4）：planned/active → draft，解除会话绑定。
  // routeCommit 先落库后发送：prompt 失败时任务已是 active，同样要能回滚。
  // 已建会话不删除（用户可能想手动用），回执由 Service 落盘说明。
  routeRollback(task, input, context) {
    assertNoOpenOperation(task);
    requireStatus(task, 'routeRollback', ['planned', 'active']);
    const next = cloneTask(task);
    next.status = 'draft';
    next.activeSessionId = null;
    demoteActiveSession(next, null, context.now);
    next.lastError = {
      kind: 'dispatch-rollback',
      message: String(input.reason ?? 'dispatch failed before prompt; session unbound'),
    };
    return next;
  },

  block(task, input, context) {
    assertNoOpenOperation(task);
    requireStatus(task, 'block', ['active']);
    const reason = required(input, 'reason');
    const next = cloneTask(task);
    next.status = 'blocked';
    next.lastError = { kind: 'blocked', message: reason };
    return next;
  },

  complete(task, input, context) {
    assertNoOpenOperation(task);
    requireStatus(task, 'complete', ['active']);
    if (context.sessionIdle !== true) {
      reject('complete', task, 'session must be idle before completion');
    }
    if (context.validationEvidence !== true) {
      reject('complete', task, 'plan validation evidence (checked items or user note) is required');
    }
    const next = cloneTask(task);
    next.status = 'completed';
    // 完成即解除驱动绑定：sessions 历史保留，activeSessionId 清空（reopen 守卫依赖空绑定）。
    next.activeSessionId = null;
    return next;
  },

  reopen(task, input, context) {
    assertNoOpenOperation(task);
    requireStatus(task, 'reopen', ['completed']);
    if (context.userConfirmed !== true) {
      reject('reopen', task, 'explicit user confirmation is required');
    }
    if (context.planHashValid !== true) {
      reject('reopen', task, 'plan.md hash does not match registry planHash');
    }
    if (task.activeSessionId !== null) {
      reject('reopen', task, 'task still binds an active session; close or hand it off first');
    }
    const next = cloneTask(task);
    next.status = 'planned';
    for (const entry of next.sessions) {
      if (entry.role === 'active') entry.role = 'source';
    }
    next.lastError = null;
    return next;
  },

  archive(task, input, context) {
    assertNoOpenOperation(task);
    // cancelled 也可归档：取消任务的目录仍占用业务仓库热态 docs/active/ 上限
    //（D-016 最多 3 个），必须允许退出热态区，否则上限会被取消任务死锁。
    requireStatus(task, 'archive', ['completed', 'cancelled']);
    if (context.userConfirmed !== true) {
      reject('archive', task, 'explicit user confirmation is required');
    }
    const archiveDir = required(context, 'archiveDir'); // 例如 docs/archive/2026-11
    const next = cloneTask(task);
    next.status = 'archived';
    next.archive = {
      archivePath: `${archiveDir}/${task.taskId}/`,
      archivedAt: context.now ?? nowIso(),
      // query/reminder（P0-3 kind 分流）没有 plan 文件：movedPaths 为空。
      movedPaths: task.planPath ? [task.planPath] : [],
    };
    // 无 plan 的任务归档后仍无 plan：不虚构一个不存在的文件路径。
    if (task.planPath) next.planPath = `${archiveDir}/${task.taskId}/plan.md`;
    return next;
  },

  cancel(task, input, context) {
    requireStatus(task, 'cancel', ['draft', 'planned', 'active', 'blocked']);
    if (context.userConfirmed !== true) {
      reject('cancel', task, 'explicit user confirmation is required');
    }
    // A3 取消逃生门（2026-11-21，主动化 v1 §5.2）：取消是「退出 Fleet 跟踪」，
    // 不再要求执行会话空闲、不再要求无未完成操作——否则用户无法及时退出跑飞的任务。
    // 未完成操作在同一份 payload 内作废（phase→cancelled）；旧执行会话标识保存进
    // cancelledSessionId（宿主 Agent 取消与后续对账用）；迟到完成/派发因状态被拒。
    const next = cloneTask(task);
    next.cancelledSessionId = task.activeSessionId ?? null;
    if (task.operation && !['completed', 'cancelled'].includes(task.operation.phase)) {
      next.operation = { ...structuredClone(task.operation), phase: 'cancelled' };
    }
    next.status = 'cancelled';
    // 终态无驱动会话：解除绑定，sessions 历史保留。
    next.activeSessionId = null;
    return next;
  },
};

function requireStatus(task, op, allowed) {
  if (task === null || task === undefined) {
    reject(op, null, 'taskId does not exist');
  }
  if (!allowed.includes(task.status)) {
    reject(op, task, `allowed from: ${allowed.join(', ')}`);
  }
}

function assertSessionMatch(task, context) {
  const session = required(context, 'session');
  const workspacePath = required(context, 'workspacePath');
  if (!task.activeSessionId) {
    reject('route', task, 'task has no bound session');
  }
  if (!session || session.sessionId !== task.activeSessionId) {
    reject('route', task, 'bound session is missing or changed');
  }
  if (session.cwd !== workspacePath) {
    reject('route', task, `session cwd ${session.cwd} does not match workspace ${workspacePath}`);
  }
}

function demoteActiveSession(task, newSessionId, now) {
  for (const entry of task.sessions) {
    if (entry.role === 'active' && entry.sessionId !== newSessionId) {
      entry.role = 'superseded';
    }
  }
}

function normalizeScopes(scopes) {
  if (!Array.isArray(scopes)) {
    throw new FleetTransitionError('INVALID_INPUT', 'writeScopes must be an array');
  }
  for (const scope of scopes) {
    if (typeof scope !== 'string' || scope.length === 0 || scope.startsWith('/') || scope.includes('..')) {
      throw new FleetTransitionError('INVALID_INPUT', `invalid write scope: ${String(scope)}`);
    }
  }
  return scopes.slice();
}

function normalizeBots(bots) {
  if (!Array.isArray(bots)) {
    throw new FleetTransitionError('INVALID_INPUT', 'bots must be an array of bot ids');
  }
  const seen = new Set();
  for (const botId of bots) {
    if (typeof botId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(botId)) {
      throw new FleetTransitionError('INVALID_INPUT', `invalid bot id: ${String(botId)}`);
    }
    if (seen.has(botId)) {
      throw new FleetTransitionError('INVALID_INPUT', `duplicate bot id: ${botId}`);
    }
    seen.add(botId);
  }
  return bots.slice();
}

// Fleet Bot 目录名（home.botDirName）允许大写字母开头；与 01-bots 胶囊 id 的
// 小写约束不同。挂载 Fleet Bot 的任务走 payload.fleetBots（不经胶囊存在性检查）。
function normalizeFleetBots(fleetBots) {
  if (!Array.isArray(fleetBots)) {
    throw new FleetTransitionError('INVALID_INPUT', 'fleetBots must be an array of bot ids');
  }
  const seen = new Set();
  for (const botId of fleetBots) {
    if (typeof botId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(botId)) {
      throw new FleetTransitionError('INVALID_INPUT', `invalid fleet bot id: ${String(botId)}`);
    }
    if (seen.has(botId)) {
      throw new FleetTransitionError('INVALID_INPUT', `duplicate fleet bot id: ${botId}`);
    }
    seen.add(botId);
  }
  return fleetBots.slice();
}

function required(obj, key) {
  if (!obj || obj[key] === undefined || obj[key] === null) {
    throw new FleetTransitionError('INVALID_INPUT', `missing required field: ${key}`);
  }
  return obj[key];
}

function cloneTask(task) {
  return structuredClone(task);
}

function nowIso() {
  return new Date().toISOString();
}
