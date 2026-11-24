// TaskRecord payload 校验（阶段 1）。
// 契约来源：docs/MVP开发蓝图.md 第 5 节字段表 + 第 5.1 节不变量。
// 校验失败抛 TypeError；调用方（RegistryStore）把它归类为 INVALID_INPUT。

import { LIFECYCLES } from './state-machine.js';

const TASK_ID_RE = /^T-\d{8}-\d{2,}$/;
const PLAN_HASH_RE = /^sha256:[0-9a-f]{64}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const SESSION_ROLES = ['pending', 'active', 'superseded', 'source'];
const BOT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
// Fleet Bot id 即 bots/ 目录名（home.botDirName 只保留字母数字与 _-）。
const FLEET_BOT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MODEL_TIERS = [1, 2, 3];
// 任务类型（2026-11-19 P0-3 kind 分流）：execute=动手改文件（默认，产 plan.md 并走结单门禁）；
// query=只读查询（不产 plan.md，免证据门禁，完成后自动归档）；reminder=提醒事项（不产 plan.md）。
const TASK_KINDS = ['execute', 'query', 'reminder'];

export class TaskSchemaError extends TypeError {
  constructor(message) {
    super(message);
    this.name = 'TaskSchemaError';
  }
}

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function checkRelativeScope(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TaskSchemaError(`${label} must be a non-empty string`);
  }
  if (value.startsWith('/') || value.includes('..')) {
    throw new TaskSchemaError(`${label} must be a relative path without '..': ${value}`);
  }
}

export function validateTaskPayload(task, options = {}) {
  const allowDraftPlaceholders = options.allowDraftPlaceholders === true;
  if (!isObj(task)) throw new TaskSchemaError('task payload must be an object');

  if (task.schemaVersion !== 1) throw new TaskSchemaError('schemaVersion must be 1');
  if (typeof task.workspaceId !== 'string' || !task.workspaceId) {
    throw new TaskSchemaError('workspaceId must be a non-empty string');
  }
  if (task.taskId !== null) {
    if (typeof task.taskId !== 'string' || !TASK_ID_RE.test(task.taskId)) {
      throw new TaskSchemaError(`taskId must match T-YYYYMMDD-NN: ${String(task.taskId)}`);
    }
  } else if (!allowDraftPlaceholders) {
    throw new TaskSchemaError('taskId must be assigned');
  }
  if (typeof task.title !== 'string' || !task.title.trim() || task.title.length > 200) {
    throw new TaskSchemaError('title must be a non-empty string (max 200 chars)');
  }
  if (!LIFECYCLES.includes(task.status)) {
    throw new TaskSchemaError(`unknown status: ${String(task.status)}`);
  }
  // kind：任务类型。缺省视为 execute（兼容 2026-11-19 之前的存量任务）。
  if (task.kind !== undefined && task.kind !== null && !TASK_KINDS.includes(task.kind)) {
    throw new TaskSchemaError(`kind must be null or one of ${TASK_KINDS.join('/')}: ${String(task.kind)}`);
  }
  // lightweight（2026-11-22 UX 模块四）：单步小修改免 plan.md 与 specs 门禁（缺省 false）。
  // 仅 execute 有意义；与 noPlanKind 一样允许 planPath/planHash 为空。
  if (task.lightweight !== undefined && task.lightweight !== null && typeof task.lightweight !== 'boolean') {
    throw new TaskSchemaError('lightweight must be null or a boolean');
  }
  const noPlanKind = task.kind === 'query' || task.kind === 'reminder' || task.lightweight === true;
  for (const key of ['createdAt', 'updatedAt']) {
    if (typeof task[key] !== 'string' || !ISO_RE.test(task[key])) {
      throw new TaskSchemaError(`${key} must be an ISO-8601 string`);
    }
  }
  if (task.reopenedFrom !== null && typeof task.reopenedFrom !== 'string') {
    throw new TaskSchemaError('reopenedFrom must be null or a taskId string');
  }
  if (task.planPath === null || task.planPath === undefined) {
    if (!allowDraftPlaceholders && !noPlanKind) throw new TaskSchemaError('planPath must be set outside draft creation');
  } else {
    checkRelativeScope(task.planPath, 'planPath');
  }
  if (task.planHash === null || task.planHash === undefined) {
    if (!allowDraftPlaceholders && !noPlanKind) throw new TaskSchemaError('planHash must be set outside draft creation');
  } else if (!PLAN_HASH_RE.test(task.planHash)) {
    throw new TaskSchemaError('planHash must match sha256:<64 hex>');
  }
  if (!Array.isArray(task.writeScopes)) throw new TaskSchemaError('writeScopes must be an array');
  task.writeScopes.forEach((s, i) => checkRelativeScope(s, `writeScopes[${i}]`));

  // docsBase：plan.md 等任务文档的挂载根（阶段 B / D-016）。
  // 'workspace' = 业务仓库（新任务）；null/undefined = 控制目录（遗留任务只读回溯）。
  if (task.docsBase !== null && task.docsBase !== undefined) {
    if (!['workspace', 'control'].includes(task.docsBase)) {
      throw new TaskSchemaError('docsBase must be null, "workspace" or "control"');
    }
  }

  // bots：挂载的领域胶囊列表（阶段 D / D-017）。遗留 payload 无该字段视为空。
  if (task.bots !== undefined && task.bots !== null) {
    if (!Array.isArray(task.bots)) throw new TaskSchemaError('bots must be an array of bot ids');
    task.bots.forEach((b, i) => {
      if (typeof b !== 'string' || !BOT_ID_RE.test(b)) {
        throw new TaskSchemaError(`bots[${i}] must match bot id pattern: ${String(b)}`);
      }
    });
  }
  // fleetBots：挂载的 Fleet Bot 列表（第二阶段）。目录名允许大写；遗留 payload 视为空。
  if (task.fleetBots !== undefined && task.fleetBots !== null) {
    if (!Array.isArray(task.fleetBots)) throw new TaskSchemaError('fleetBots must be an array of bot ids');
    task.fleetBots.forEach((b, i) => {
      if (typeof b !== 'string' || !FLEET_BOT_ID_RE.test(b)) {
        throw new TaskSchemaError(`fleetBots[${i}] must match fleet bot id pattern: ${String(b)}`);
      }
    });
  }
  // ownerBotId：任务负责人 Bot（第三阶段 P3-9）。null = 单 Bot 自动归属或旧任务。
  if (task.ownerBotId !== undefined && task.ownerBotId !== null
      && !FLEET_BOT_ID_RE.test(String(task.ownerBotId))) {
    throw new TaskSchemaError(`ownerBotId must match fleet bot id pattern: ${String(task.ownerBotId)}`);
  }
  // origin：任务来源标记（第二阶段）。'legacy' = P4-5 迁移补记的旧任务。null = 更早的旧任务。
  if (task.origin !== undefined && task.origin !== null
      && !['router', 'inbox', 'panel', 'tool', 'legacy'].includes(task.origin)) {
    throw new TaskSchemaError(`origin must be null or one of router/inbox/panel/tool/legacy: ${String(task.origin)}`);
  }
  // originSessionId（2026-11-22 UX 模块三）：派发发起的主对话会话。回报与通知优先
  // 投递给该会话，防止主工作区多会话时回报串台；修订前的存量 payload 视为 null。
  if (task.originSessionId !== undefined && task.originSessionId !== null
      && typeof task.originSessionId !== 'string') {
    throw new TaskSchemaError('originSessionId must be null or a string');
  }
  // modelTier：用户手动选择的模型档位（阶段 D / D-019）。null/undefined = 未手动选择。
  if (task.modelTier !== undefined && task.modelTier !== null) {
    if (!MODEL_TIERS.includes(task.modelTier)) {
      throw new TaskSchemaError(`modelTier must be null or one of ${MODEL_TIERS.join('/')}`);
    }
  }

  if (task.base !== null) {
    if (!isObj(task.base) || typeof task.base.branch !== 'string' || typeof task.base.commit !== 'string') {
      throw new TaskSchemaError('base must be null or {branch, commit} strings');
    }
  }
  if (task.worktree !== null) throw new TaskSchemaError('worktree must be null in MVP');

  if (task.activeSessionId !== null && typeof task.activeSessionId !== 'string') {
    throw new TaskSchemaError('activeSessionId must be null or a string');
  }
  // A3（2026-11-21）：取消时保存的旧执行会话标识（宿主 Agent 取消与对账用）。
  // 修订前的存量 payload 无该字段视为 null。
  if (task.cancelledSessionId !== undefined && task.cancelledSessionId !== null
      && typeof task.cancelledSessionId !== 'string') {
    throw new TaskSchemaError('cancelledSessionId must be null or a string');
  }
  if (!Array.isArray(task.sessions)) throw new TaskSchemaError('sessions must be an array');
  let activeCount = 0;
  for (const entry of task.sessions) {
    if (!isObj(entry) || typeof entry.sessionId !== 'string' || !SESSION_ROLES.includes(entry.role)) {
      throw new TaskSchemaError('session entries need {sessionId, role in pending|active|superseded|source}');
    }
    if (typeof entry.joinedAt !== 'string' || !ISO_RE.test(entry.joinedAt)) {
      throw new TaskSchemaError('session joinedAt must be an ISO-8601 string');
    }
    if (entry.role === 'active') activeCount += 1;
  }
  if (activeCount > 1) throw new TaskSchemaError('at most one session may have role active');
  if (task.status === 'active') {
    if (task.activeSessionId === null) throw new TaskSchemaError('active task must bind activeSessionId');
    if (activeCount !== 1) throw new TaskSchemaError('active task must have exactly one active session');
  }

  if (task.operation !== null) {
    if (!isObj(task.operation)
      || typeof task.operation.operationId !== 'string'
      || typeof task.operation.kind !== 'string'
      || typeof task.operation.requestId !== 'string'
      || typeof task.operation.phase !== 'string') {
      throw new TaskSchemaError('operation must be null or {operationId, kind, requestId, phase, ...}');
    }
  }
  if (task.archive !== null) {
    if (!isObj(task.archive) || typeof task.archive.archivePath !== 'string'
      || typeof task.archive.archivedAt !== 'string' || !Array.isArray(task.archive.movedPaths)) {
      throw new TaskSchemaError('archive must be null or {archivePath, archivedAt, movedPaths[]}');
    }
  }
  if (task.status === 'archived' && !isObj(task.archive)) {
    // 归档转换在同一份 payload 内写入 archive 记录；缺失说明数据被绕过服务改写。
    throw new TaskSchemaError('archived task must carry a non-null archive record');
  }
  if (task.lastError !== null) {
    if (!isObj(task.lastError) || typeof task.lastError.message !== 'string') {
      throw new TaskSchemaError('lastError must be null or {kind?, message}');
    }
  }
  return task;
}
