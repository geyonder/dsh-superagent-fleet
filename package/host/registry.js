// Fleet Registry：控制目录中 registry.json 的唯一写者逻辑（阶段 1）。
// 复用 spikes/registry/registry.mjs 已实测的锁/CAS/损坏隔离/原子写原语（见 b76 记录）。
// 契约来源：docs/MVP开发蓝图.md 第 5、5.1、5.2 节 + 决策 D-009（C1 时区）。
// 本文件不依赖 DSH 运行时：可被 Host Service（阶段 2）与 node:test 直接调用。

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { applyTransition, FleetTransitionError } from './state-machine.js';
import { validateTaskPayload, TaskSchemaError } from './task-schema.js';
import { planSkeleton, agentsDoc, redactionRulesSeed, statusSeed, botStateSeed, botRunbookSeed } from './templates.js';
import { renderStatus } from './status-projection.js';

export class FleetRegistryError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = 'FleetRegistryError';
    this.code = code;
  }
}

export function canonicalize(value) {
  // JSON 语义：对象里的 undefined 键被丢弃、数组里的 undefined 变 null；
  // 顶层 undefined 仍然无效（调用方应传对象）。
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const entries = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`);
  return `{${entries.join(',')}}`;
}

function fingerprint(request) {
  return createHash('sha256').update(canonicalize(request)).digest('hex');
}

function validIana(timezone) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

function localDateIn(timezone, date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date).reduce((acc, p) => ((acc[p.type] = p.value), acc), {});
  return `${parts.year}${parts.month}${parts.day}`;
}

function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

const CONFIG_KEYS = ['timezone'];
const WORKSPACE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const TASK_DIR_RE = /^T-\d{8}-\d{2,}$/;
// 业务仓库热态手术台上限（D-016）：docs/active/ 下最多同时保留 3 个未归档任务目录。
const HOT_ACTIVE_DIR_LIMIT = 3;
const OPERATION_PHASES = Object.freeze([
  'preparing', 'prepared', 'session-created', 'ownership-transferred', 'dispatching',
  'accepted', 'completed', 'failed', 'cancelled',
]);
const OPERATION_KINDS = Object.freeze(['handoff']);

export class FleetRegistryStore {
  constructor(options) {
    this.root = path.resolve(options.root);
    this.instanceId = options.instanceId ?? randomUUID();
    this.pid = options.pid ?? process.pid;
    this.hostname = options.hostname ?? os.hostname();
    this.now = options.now ?? (() => new Date());
    this.isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
    this.beforeRename = options.beforeRename;
    this.afterRename = options.afterRename;
    this.paths = {
      registry: path.join(this.root, 'registry.json'),
      lock: path.join(this.root, 'registry.lock'),
      quarantine: path.join(this.root, '.fleet', 'quarantine'),
      operations: path.join(this.root, '.fleet', 'operations'),
      audit: path.join(this.root, '.fleet', 'audit'),
      tasks: path.join(this.root, 'tasks'),
      status: path.join(this.root, 'STATUS.md'),
      agents: path.join(this.root, 'AGENTS.md'),
      redaction: path.join(this.root, '.fleet', 'redaction-rules.json'),
      docsArchive: path.join(this.root, 'docs', 'archive'),
      bots: path.join(this.root, '01-bots'),
    };
    this.lockInfo = null;
  }

  // 首次初始化：创建控制目录骨架；已有 registry.json 时拒绝（不自动创建由 Service 层保证）。
  async initialize({ timezone = 'Asia/Shanghai' } = {}) {
    if (!validIana(timezone)) {
      throw new FleetRegistryError('INVALID_TIMEZONE', `unknown IANA timezone: ${timezone}`);
    }
    if (existsSync(this.paths.registry)) {
      throw new FleetRegistryError('REGISTRY_EXISTS', 'registry.json already exists');
    }
    await mkdir(this.root, { recursive: true });
    for (const dir of [this.paths.tasks, this.paths.docsArchive, this.paths.bots,
      path.join(this.root, '.fleet'), this.paths.quarantine, this.paths.operations, this.paths.audit]) {
      await mkdir(dir, { recursive: true });
    }
    if (existsSync(this.paths.agents) === false) {
      await this.#atomicWrite(this.paths.agents, agentsDoc({ controlDir: this.root, timezone }));
    }
    if (!existsSync(this.paths.redaction)) {
      await this.#atomicWrite(this.paths.redaction, redactionRulesSeed());
    }
    if (!existsSync(this.paths.status)) {
      await this.#atomicWrite(this.paths.status, statusSeed());
    }
    const registry = { formatVersion: 1, commitSeq: 0, config: { timezone }, workspaces: [], tasks: [], receipts: [] };
    await this.#atomicWrite(this.paths.registry, `${canonicalize(registry)}\n`);
    return { initialized: true, controlDir: this.root, timezone };
  }

  async readRegistry() {
    return this.#readRegistry();
  }

  async snapshot() {
    return this.#readRegistry();
  }

  async getTask(taskId) {
    const registry = await this.#readRegistry();
    return registry.tasks.find((t) => t.taskId === taskId) ?? null;
  }

  // 主入口：一次已提交的操作。request 形状（蓝图 5.2）：
  // { requestId, op, taskId?, expectedRevision?, expectedCommitSeq?, input?, guards? }
  // guards 提供状态机需要的运行时事实（session、tasks、previewFresh、userConfirmed…）。
  async commit(request) {
    for (const key of ['requestId', 'op']) {
      if (typeof request?.[key] !== 'string' || !request[key]) {
        throw new FleetRegistryError('INVALID_INPUT', `missing required field: ${key}`);
      }
    }
    const fp = fingerprint(request);
    await this.acquireLock();
    try {
      const registry = await this.#readRegistry();
      const prior = registry.receipts.find((r) => r.requestId === request.requestId);
      if (prior) {
        if (prior.fingerprint !== fp) {
          const conflict = { requestId: request.requestId, op: request.op, status: 'conflict', code: 'REQUEST_ID_CONFLICT', at: this.now().toISOString() };
          await this.#writeReceiptFile(conflict);
          return { ...conflict, duplicate: false };
        }
        return { ...structuredClone(prior.receipt), duplicate: true };
      }
      if (request.expectedCommitSeq !== undefined && request.expectedCommitSeq !== registry.commitSeq) {
        throw new FleetRegistryError('STALE_COMMIT_SEQ', `expectedCommitSeq ${request.expectedCommitSeq} != current ${registry.commitSeq}`);
      }

      const nowIso = this.now().toISOString();
      let receipt;
      if (request.op === 'initializeConfirm') {
        receipt = { requestId: request.requestId, op: request.op, status: 'applied', commitSeq: registry.commitSeq, at: nowIso };
      } else if (request.op === 'configSetTimezone') {
        const timezone = request.input?.timezone;
        if (!validIana(timezone)) throw new FleetRegistryError('INVALID_TIMEZONE', `unknown IANA timezone: ${timezone}`);
        registry.config = { ...registry.config, timezone };
        registry.commitSeq += 1;
        receipt = { requestId: request.requestId, op: request.op, status: 'applied', commitSeq: registry.commitSeq, timezone, at: nowIso };
      } else if (request.op === 'registerWorkspace') {
        receipt = this.#commitRegisterWorkspace(registry, request, nowIso);
      } else if (request.op === 'updatePlan') {
        receipt = this.#commitUpdatePlan(registry, request, nowIso);
      } else if (request.op === 'handoffUpdate') {
        receipt = this.#commitHandoffUpdate(registry, request, nowIso);
      } else if (request.op === 'createTask') {
        receipt = await this.#commitCreateTask(registry, request, fp, nowIso);
      } else if (request.op === 'setModelTier') {
        receipt = this.#commitSetModelTier(registry, request, nowIso);
      } else if (request.op === 'setScheduleInfo') {
        receipt = this.#commitSetScheduleInfo(registry, request, nowIso);
      } else if (request.op === 'removeWorkspace') {
        receipt = await this.#commitRemoveWorkspace(registry, request, nowIso);
      } else {
        receipt = await this.#commitTransition(registry, request, fp, nowIso);
      }

      registry.receipts.push({ requestId: request.requestId, fingerprint: fp, receipt });
      if (registry.receipts.length > 200) {
        registry.receipts.splice(0, registry.receipts.length - 200); // 保留最近 200 条幂等记录
      }
      await this.#atomicWrite(this.paths.registry, `${canonicalize(registry)}\n`);
      await this.#writeReceiptFile(receipt);
      await this.#rebuildStatus(registry);
      return { ...structuredClone(receipt), duplicate: false };
    } finally {
      await this.releaseLock();
    }
  }

  // 阶段 2 新增：登记已有工作区（不改其真实权限；路径校验由 Service 层完成，
  // 这里只保证 ID 唯一与形状合法）。
  #commitRegisterWorkspace(registry, request, nowIso) {
    const { workspaceId, path: workspacePath } = request.input ?? {};
    if (typeof workspaceId !== 'string' || !WORKSPACE_ID_RE.test(workspaceId)) {
      throw new FleetRegistryError('INVALID_INPUT', `workspaceId must match ${WORKSPACE_ID_RE}`);
    }
    if (typeof workspacePath !== 'string' || !path.isAbsolute(workspacePath)
      || workspacePath !== path.resolve(workspacePath) || workspacePath.includes('..')) {
      throw new FleetRegistryError('INVALID_INPUT', `workspace path must be a canonical absolute path: ${String(workspacePath)}`);
    }
    if (registry.workspaces.some((w) => w.workspaceId === workspaceId)) {
      throw new FleetRegistryError('WORKSPACE_EXISTS', `workspace already registered: ${workspaceId}`);
    }
    if (registry.workspaces.some((w) => w.path === workspacePath)) {
      throw new FleetRegistryError('WORKSPACE_PATH_TAKEN', `path already registered as another workspace: ${workspacePath}`);
    }
    registry.workspaces.push({ workspaceId, path: workspacePath, registeredAt: nowIso });
    registry.commitSeq += 1;
    return { requestId: request.requestId, op: 'registerWorkspace', status: 'applied', commitSeq: registry.commitSeq, workspaceId, at: nowIso };
  }

  // 阶段 2 新增：plan.md 人工编辑后同步内容 hash（蓝图第 4 节：读取记录内容
  // hash，写入携带 expected hash/revision）。不是生命周期转换，不改 status。
  #commitUpdatePlan(registry, request, nowIso) {
    const entry = registry.tasks.find((t) => t.taskId === request.taskId);
    if (!entry) throw new FleetRegistryError('TASK_NOT_FOUND', `no such taskId: ${request.taskId}`);
    if (request.expectedRevision !== undefined && request.expectedRevision !== entry.revision) {
      throw new FleetRegistryError('STALE_REVISION', `expectedRevision ${request.expectedRevision} != current ${entry.revision}`);
    }
    const planHash = request.input?.planHash;
    if (typeof planHash !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(planHash)) {
      throw new FleetRegistryError('INVALID_INPUT', 'updatePlan requires input.planHash (sha256:<64 hex>)');
    }
    const expectedPlanHash = request.input?.expectedPlanHash ?? null;
    const resyncExternal = request.input?.resyncExternal === true;
    // 正常 CAS：expectedPlanHash 必须等于当前 payload.planHash。
    // resyncExternal（Service 已核对 expectedPlanHash === 磁盘哈希）：外部改写后
    // payload.planHash 落后于磁盘，允许一次显式重同步；并发的第二次提交会因
    // payload.planHash 已推进而 CAS 失败。
    if (!resyncExternal && (entry.payload.planHash ?? null) !== expectedPlanHash) {
      throw new FleetRegistryError('STALE_PLAN_HASH',
        `expectedPlanHash ${String(expectedPlanHash)} != current ${String(entry.payload.planHash)}`);
    }
    entry.payload.planHash = planHash;
    entry.payload.updatedAt = nowIso;
    entry.revision += 1;
    registry.commitSeq += 1;
    return { requestId: request.requestId, op: 'updatePlan', status: 'applied', commitSeq: registry.commitSeq, taskId: entry.taskId, revision: entry.revision, planHash, at: nowIso };
  }

  // 阶段 4：Handoff operation 推进（蓝图 5.3）。
  // input: { operation?, sessions?, activeSessionId? }
  // - operationId 一旦存在不可变；phase 单调性由 handoff.js 保证，这里做形状校验。
  // - failed/cancelled 必须保留 failedFromPhase 与双方会话 ID。
  #commitHandoffUpdate(registry, request, nowIso) {
    const entry = registry.tasks.find((t) => t.taskId === request.taskId);
    if (!entry) throw new FleetRegistryError('TASK_NOT_FOUND', `no such taskId: ${request.taskId}`);
    if (request.expectedRevision !== undefined && request.expectedRevision !== entry.revision) {
      throw new FleetRegistryError('STALE_REVISION', `expectedRevision ${request.expectedRevision} != current ${entry.revision}`);
    }
    const next = structuredClone(entry.payload);
    const { operation, sessions, activeSessionId, planHash } = request.input ?? {};

    if (operation !== undefined) {
      if (!operation || typeof operation !== 'object') {
        throw new FleetRegistryError('INVALID_INPUT', 'input.operation must be an object');
      }
      for (const key of ['operationId', 'kind', 'requestId', 'phase']) {
        if (typeof operation[key] !== 'string' || !operation[key]) {
          throw new FleetRegistryError('INVALID_INPUT', `operation.${key} must be a non-empty string`);
        }
      }
      if (!OPERATION_KINDS.includes(operation.kind)) {
        throw new FleetRegistryError('INVALID_INPUT', `unknown operation kind: ${operation.kind}`);
      }
      if (!OPERATION_PHASES.includes(operation.phase)) {
        throw new FleetRegistryError('INVALID_INPUT', `unknown operation phase: ${operation.phase}`);
      }
      const prior = next.operation;
      if (prior && prior.operationId !== operation.operationId) {
        if (!['completed', 'cancelled'].includes(prior.phase)) {
          throw new FleetRegistryError('OPERATION_ID_MISMATCH', 'existing open operation cannot be replaced by another operationId');
        }
      }
      if ((operation.phase === 'failed' || operation.phase === 'cancelled')) {
        if (typeof operation.failedFromPhase !== 'string' || !operation.failedFromPhase) {
          throw new FleetRegistryError('INVALID_INPUT', 'failed/cancelled operation requires failedFromPhase');
        }
      }
      next.operation = structuredClone(operation);
    }

    if (sessions !== undefined) {
      if (!Array.isArray(sessions)) throw new FleetRegistryError('INVALID_INPUT', 'input.sessions must be an array');
      next.sessions = structuredClone(sessions);
    }
    if (activeSessionId !== undefined) {
      next.activeSessionId = activeSessionId;
    }
    // 冻结（freeze）时把磁盘最新 plan 哈希同步进 payload：旧会话按交接指令直接
    // 改写 plan.md 后，registry 记录的哈希会过期，必须在冻结提交时一并刷新。
    if (planHash !== undefined) {
      if (typeof planHash !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(planHash)) {
        throw new FleetRegistryError('INVALID_INPUT', 'handoff update input.planHash must be sha256:<64 hex>');
      }
      next.planHash = planHash;
    }

    next.updatedAt = nowIso;
    try {
      validateTaskPayload(next);
    } catch (cause) {
      throw new FleetRegistryError('INVALID_INPUT', `handoff update produced invalid payload: ${cause.message}`, { cause });
    }
    entry.payload = next;
    entry.revision += 1;
    registry.commitSeq += 1;
    return {
      requestId: request.requestId, op: 'handoffUpdate', status: 'applied',
      commitSeq: registry.commitSeq, taskId: entry.taskId, revision: entry.revision, at: nowIso,
    };
  }

  async #commitCreateTask(registry, request, fp, nowIso) {
    const workspaceId = request.input?.workspaceId;
    if (!workspaceId) throw new FleetRegistryError('INVALID_INPUT', 'createTask requires input.workspaceId');
    const workspace = (registry.workspaces ?? []).find((w) => w.workspaceId === workspaceId);
    if (!workspace) {
      throw new FleetRegistryError('WORKSPACE_NOT_FOUND', `workspace is not registered: ${String(workspaceId)}`);
    }
    const timezone = registry.config?.timezone ?? 'Asia/Shanghai';
    const date = localDateIn(timezone, this.now());
    const taskId = this.#allocateTaskId(registry, date);
    const guards = { ...(request.guards ?? {}), now: nowIso };
    const payload = applyTransition(null, 'createTask', { ...request.input, taskId }, guards);
    payload.taskId = taskId;

    // kind 分流（2026-11-19 P0-3）+ 轻量梯度（2026-11-22 UX 模块四）：query/reminder/
    // lightweight execute 不产 plan.md 与任务目录（问答、提醒与单步小修改不需要方案
    // 文件与结单门禁）；标准 execute 落位业务仓库热态手术台（D-016）。
    if (payload.kind === 'query' || payload.kind === 'reminder' || payload.lightweight === true) {
      validateTaskPayload(payload, { allowDraftPlaceholders: true });
      registry.tasks.push({ taskId, revision: 1, payload });
      registry.commitSeq += 1;
      return { requestId: request.requestId, op: 'createTask', status: 'applied', commitSeq: registry.commitSeq, taskId, revision: 1, at: nowIso };
    }

    // 落位（2026-11-22 UX 模块四）：input.docsBase 显式 'control' 时 plan.md 落控制目录
    // tasks/<taskId>/（不侵入业务仓库 git status）；缺省/'workspace' 维持业务仓库
    // docs/active/ 热态手术台。'auto' 的解析在 Service.createTask（读取设置与仓库现状）。
    const resolvedDocsBase = request.input?.docsBase === 'control' ? 'control' : 'workspace';
    const activeDir = resolvedDocsBase === 'control'
      ? this.paths.tasks
      : path.join(workspace.path, 'docs', 'active');
    // 热态上限只约束业务仓库 docs/active/（D-016）；控制目录 tasks/ 沿用旧约定不限。
    if (resolvedDocsBase === 'workspace') {
      const hotDirs = (await readdirOrEmpty(activeDir)).filter((name) => TASK_DIR_RE.test(name));
      if (hotDirs.length >= HOT_ACTIVE_DIR_LIMIT) {
        throw new FleetRegistryError('ACTIVE_DIR_LIMIT',
          `${activeDir} 已有 ${hotDirs.length} 个未归档任务目录（上限 ${HOT_ACTIVE_DIR_LIMIT}）；请先归档旧任务再新建`);
      }
    }
    const taskDir = path.join(activeDir, taskId);
    if (existsSync(taskDir)) {
      throw new FleetRegistryError('TASK_DIR_EXISTS', `task directory already exists: ${taskId}`);
    }
    // 挂载的领域胶囊必须已存在（D-017：胶囊由用户显式创建）。
    for (const botId of payload.bots ?? []) {
      if (!existsSync(path.join(this.paths.bots, botId, 'state.md'))) {
        throw new FleetRegistryError('BOT_NOT_FOUND', `bot capsule does not exist: ${botId}`);
      }
    }
    // fleetBots（Fleet Bot）不做胶囊检查：存在性由 Service 在挂载前核对 home.getBot。
    await mkdir(taskDir, { recursive: true });
    const planPathRel = resolvedDocsBase === 'control'
      ? `tasks/${taskId}/plan.md`
      : `docs/active/${taskId}/plan.md`;
    const planText = planSkeleton({ taskId, title: payload.title, workspaceName: path.basename(workspace.path), writeScopes: payload.writeScopes, createdAt: nowIso });
    const planHash = `sha256:${createHash('sha256').update(planText).digest('hex')}`;
    await this.#atomicWrite(path.join(taskDir, 'plan.md'), planText);
    payload.planPath = planPathRel;
    payload.planHash = planHash;
    payload.docsBase = resolvedDocsBase;
    validateTaskPayload(payload);

    registry.tasks.push({ taskId, revision: 1, payload });
    registry.commitSeq += 1;
    return { requestId: request.requestId, op: 'createTask', status: 'applied', commitSeq: registry.commitSeq, taskId, revision: 1, at: nowIso };
  }

  async #commitTransition(registry, request, fp, nowIso) {
    const entry = registry.tasks.find((t) => t.taskId === request.taskId);
    if (!entry) throw new FleetRegistryError('TASK_NOT_FOUND', `no such taskId: ${request.taskId}`);
    if (request.expectedRevision !== undefined && request.expectedRevision !== entry.revision) {
      throw new FleetRegistryError('STALE_REVISION', `expectedRevision ${request.expectedRevision} != current ${entry.revision}`);
    }
    const guards = { ...(request.guards ?? {}), now: nowIso };
    if (guards.tasks === undefined) guards.tasks = registry.tasks.map((t) => t.payload);
    const next = applyTransition(entry.payload, request.op, request.input ?? {}, guards);
    next.taskId = entry.taskId;
    next.updatedAt = nowIso;
    validateTaskPayload(next);
    entry.payload = next;
    entry.revision += 1;
    registry.commitSeq += 1;
    return { requestId: request.requestId, op: request.op, status: 'applied', commitSeq: registry.commitSeq, taskId: entry.taskId, revision: entry.revision, at: nowIso };
  }

  // 阶段 D（D-019）：用户手动切档。不是生命周期转换；只改 payload.modelTier。
  // 预设在会话创建时锁定，因此切档影响下一次会话创建（换会话/交接）。
  // 提醒调度信息（M2.2 P0-A）：reminder 任务的 scheduleId/状态/错误落 payload。
  // 独立 op 而非搭 routeCommit 车：不动现有 routeCommit 不变量（评审建议 a）。
  #commitSetScheduleInfo(registry, request, nowIso) {
    const entry = registry.tasks.find((t) => t.taskId === request.taskId);
    if (!entry) throw new FleetRegistryError('TASK_NOT_FOUND', `no such taskId: ${request.taskId}`);
    if ((entry.payload.kind ?? 'execute') !== 'reminder') {
      throw new FleetRegistryError('INVALID_INPUT', 'setScheduleInfo only applies to reminder tasks');
    }
    const input = request.input ?? {};
    if (input.scheduleId !== null && input.scheduleId !== undefined && typeof input.scheduleId !== 'string') {
      throw new FleetRegistryError('INVALID_INPUT', 'scheduleId must be a string or null');
    }
    // scheduleState 白名单（主动化 v1 A1 §3.5，2026-11-21 修订）：新增 deleted/
    // unknown 两个远端清理结果；'cancelled' 是修订前的存量标记，保留只为兼容旧数据。
    if (input.scheduleState !== null && input.scheduleState !== undefined
      && !['scheduled', 'unavailable', 'failed', 'unknown', 'deleted', 'cancelled'].includes(input.scheduleState)) {
      throw new FleetRegistryError('INVALID_INPUT', `invalid scheduleState: ${String(input.scheduleState)}`);
    }
    if (input.syncedAt !== null && input.syncedAt !== undefined && typeof input.syncedAt !== 'string') {
      throw new FleetRegistryError('INVALID_INPUT', 'syncedAt must be a string or null');
    }
    if (input.scheduleId) entry.payload.scheduleId = input.scheduleId;
    if (input.scheduleState) entry.payload.scheduleState = input.scheduleState;
    entry.payload.scheduleError = input.scheduleError ?? null;
    if (input.triggerAt) entry.payload.scheduleTriggerAt = input.triggerAt;
    if (input.syncedAt) entry.payload.scheduleSyncedAt = input.syncedAt;
    entry.payload.updatedAt = nowIso;
    entry.revision += 1;
    registry.commitSeq += 1;
    return { requestId: request.requestId, op: 'setScheduleInfo', status: 'applied', commitSeq: registry.commitSeq, taskId: entry.taskId, revision: entry.revision, at: nowIso };
  }

  #commitSetModelTier(registry, request, nowIso) {
    const entry = registry.tasks.find((t) => t.taskId === request.taskId);
    if (!entry) throw new FleetRegistryError('TASK_NOT_FOUND', `no such taskId: ${request.taskId}`);
    if (request.expectedRevision !== undefined && request.expectedRevision !== entry.revision) {
      throw new FleetRegistryError('STALE_REVISION', `expectedRevision ${request.expectedRevision} != current ${entry.revision}`);
    }
    const modelTier = request.input?.modelTier;
    if (modelTier !== null && ![1, 2, 3].includes(modelTier)) {
      throw new FleetRegistryError('INVALID_INPUT', `modelTier must be null or one of 1/2/3, got ${String(modelTier)}`);
    }
    entry.payload.modelTier = modelTier;
    entry.payload.updatedAt = nowIso;
    entry.revision += 1;
    registry.commitSeq += 1;
    return { requestId: request.requestId, op: 'setModelTier', status: 'applied', commitSeq: registry.commitSeq, taskId: entry.taskId, revision: entry.revision, modelTier, at: nowIso };
  }

  // 阶段 D：注销工作区。要求用户确认；仍有未结任务时拒绝（先取消/归档）。
  async #commitRemoveWorkspace(registry, request, nowIso) {
    if (request.guards?.userConfirmed !== true) {
      throw new FleetRegistryError('CONFIRMATION_REQUIRED', 'removeWorkspace requires explicit user confirmation');
    }
    const workspaceId = request.input?.workspaceId;
    const index = (registry.workspaces ?? []).findIndex((w) => w.workspaceId === workspaceId);
    if (index === -1) {
      throw new FleetRegistryError('WORKSPACE_NOT_FOUND', `workspace is not registered: ${String(workspaceId)}`);
    }
    const openTasks = registry.tasks
      .filter((t) => t.payload.workspaceId === workspaceId && ['draft', 'planned', 'active', 'blocked'].includes(t.payload.status))
      .map((t) => t.taskId);
    if (openTasks.length > 0) {
      throw new FleetRegistryError('WORKSPACE_IN_USE',
        `workspace ${workspaceId} still has unfinished tasks: ${openTasks.join(', ')}; cancel or archive them first`);
    }
    registry.workspaces.splice(index, 1);
    registry.commitSeq += 1;
    return { requestId: request.requestId, op: 'removeWorkspace', status: 'applied', commitSeq: registry.commitSeq, workspaceId, removedTasks: openTasks.length, at: nowIso };
  }

  #allocateTaskId(registry, date) {
    // 日期内全局递增：tasks/ 目录与控制目录 STATUS.md 是全fleet共享的，
    // 跨工作区同日各自计数会让两个任务拿到同一编号并撞目录（实测 TASK_DIR_EXISTS）。
    // 全局递增仍满足蓝图「workspace 内唯一 + 与提交同锁生成」。
    const prefix = `T-${date}-`;
    let max = 0;
    for (const t of registry.tasks) {
      if (!t.taskId.startsWith(prefix)) continue;
      const n = Number.parseInt(t.taskId.slice(prefix.length), 10);
      if (Number.isFinite(n) && n > max) max = n;
    }
    return `${prefix}${String(max + 1).padStart(2, '0')}`;
  }

  async acquireLock() {
    if (this.lockInfo) {
      throw new FleetRegistryError('LOCK_HELD_BY_CALLER', 'the same store already holds the lock');
    }
    const lockId = randomUUID();
    const createdAt = this.now().toISOString();
    const record = { lockId, instanceId: this.instanceId, pid: this.pid, hostname: this.hostname, createdAt };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const handle = await open(this.paths.lock, 'wx', 0o600);
        try {
          await handle.writeFile(`${JSON.stringify(record)}\n`);
          await handle.sync();
        } finally {
          await handle.close();
        }
        this.lockInfo = record;
        return { ...record };
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const recovered = await this.#tryRecoverSameHostDeadLock(record);
        if (recovered) continue;
        throw new FleetRegistryError('LOCK_HELD', `registry lock is held by another instance: ${await this.#readLockBestEffort()}`);
      }
    }
    throw new FleetRegistryError('LOCK_HELD', 'could not acquire the registry lock');
  }

  // 蓝图 5.2 第 6 条：心跳过期不抢锁；仅同主机且 PID 不存在时把旧锁 rename 到隔离区。
  async #tryRecoverSameHostDeadLock(candidate) {
    let stale;
    try {
      stale = JSON.parse(await readFile(this.paths.lock, 'utf8'));
    } catch {
      return false;
    }
    const sameHost = stale.hostname !== undefined && stale.hostname === candidate.hostname;
    if (!sameHost || this.isPidAlive(stale.pid)) return false;
    const quarantineName = `lock-${stale.lockId ?? 'unknown'}-${randomUUID()}.json`;
    try {
      await rename(this.paths.lock, path.join(this.paths.quarantine, quarantineName));
      return true;
    } catch (error) {
      return error.code === 'ENOENT';
    }
  }

  async #readLockBestEffort() {
    try {
      return (await readFile(this.paths.lock, 'utf8')).trim();
    } catch {
      return '<unreadable>';
    }
  }

  async releaseLock() {
    if (!this.lockInfo) return;
    const current = await this.#readLockBestEffort();
    let parsed = null;
    try {
      parsed = JSON.parse(current);
    } catch { /* fallthrough */ }
    if (parsed && parsed.lockId !== this.lockInfo.lockId) {
      this.lockInfo = null;
      throw new FleetRegistryError('LOCK_LOST', 'lock file no longer belongs to this instance');
    }
    const trash = path.join(this.paths.quarantine, `released-${this.lockInfo.lockId}.json`);
    try {
      await rename(this.paths.lock, trash);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    this.lockInfo = null;
  }

  async #readRegistry() {
    let text;
    try {
      text = await readFile(this.paths.registry, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw new FleetRegistryError('REGISTRY_MISSING', 'registry.json does not exist; run initialize first');
      }
      throw error;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (cause) {
      throw await this.#quarantineCorrupt('PARSE_ERROR', cause);
    }
    try {
      this.#validateRegistryShape(parsed);
    } catch (cause) {
      throw await this.#quarantineCorrupt('VALIDATION_ERROR', cause);
    }
    if (!Array.isArray(parsed.workspaces)) parsed.workspaces = []; // 旧格式兼容
    return parsed;
  }

  #validateRegistryShape(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('registry must be an object');
    if (value.formatVersion !== 1) throw new Error('unsupported formatVersion');
    if (!Number.isInteger(value.commitSeq) || value.commitSeq < 0) throw new Error('commitSeq must be non-negative integer');
    if (!value.config || typeof value.config !== 'object' || !validIana(value.config.timezone)) {
      throw new Error('config.timezone must be a valid IANA timezone');
    }
    if (!Array.isArray(value.tasks)) throw new Error('tasks must be an array');
    if (value.workspaces !== undefined) {
      if (!Array.isArray(value.workspaces)) throw new Error('workspaces must be an array');
      const wsIds = new Set();
      for (const ws of value.workspaces) {
        if (!ws || typeof ws !== 'object' || typeof ws.workspaceId !== 'string'
          || typeof ws.path !== 'string' || !path.isAbsolute(ws.path)
          || typeof ws.registeredAt !== 'string' || !ISO_RE.test(ws.registeredAt)) {
          throw new Error('workspace entry must be {workspaceId, path, registeredAt}');
        }
        if (wsIds.has(ws.workspaceId)) throw new Error(`duplicate workspaceId ${ws.workspaceId}`);
        wsIds.add(ws.workspaceId);
      }
    }
    const ids = new Set();
    for (const task of value.tasks) {
      if (!task || typeof task !== 'object') throw new Error('task entry must be an object');
      if (typeof task.taskId !== 'string' || !/^T-\d{8}-\d{2,}$/.test(task.taskId)) throw new Error('bad taskId');
      if (ids.has(task.taskId)) throw new Error(`duplicate taskId ${task.taskId}`);
      ids.add(task.taskId);
      if (!Number.isInteger(task.revision) || task.revision < 1) throw new Error('revision must be positive integer');
      validateTaskPayload(task.payload);
    }
    if (!Array.isArray(value.receipts)) throw new Error('receipts must be an array');
    for (const r of value.receipts) {
      if (!r || typeof r !== 'object' || typeof r.requestId !== 'string'
        || typeof r.fingerprint !== 'string' || r.receipt?.status !== 'applied') {
        throw new Error('bad receipt entry');
      }
    }
  }

  async #quarantineCorrupt(code, cause) {
    await mkdir(this.paths.quarantine, { recursive: true });
    const quarantinePath = path.join(this.paths.quarantine, `registry-${randomUUID()}.json`);
    await rename(this.paths.registry, quarantinePath);
    return new FleetRegistryError('CORRUPT_REGISTRY',
      `registry.json failed validation (${code}); moved to ${quarantinePath}`,
      { cause });
  }

  async #writeReceiptFile(receipt) {
    await mkdir(this.paths.operations, { recursive: true });
    const safeId = String(receipt.requestId).replace(/[^A-Za-z0-9._-]/g, '_');
    await this.#atomicWrite(path.join(this.paths.operations, `${safeId}.json`), `${canonicalize(receipt)}\n`);
  }

  async #rebuildStatus(registry) {
    const text = renderStatus(registry, { now: this.now().toISOString() });
    await this.#atomicWrite(this.paths.status, text);
  }

  // 面板/Service 显式触发的 STATUS.md 重建（蓝图：STATUS 可删除后重建）。
  async rebuildStatusProjection(options = {}) {
    const registry = await this.#readRegistry();
    const text = renderStatus(registry, { now: this.now().toISOString(), ...options });
    await this.#atomicWrite(this.paths.status, text);
    return { rebuilt: true, bytes: Buffer.byteLength(text, 'utf8') };
  }

  // 崩溃恢复对账：列出 registry 与磁盘事实，供 Service/面板展示；不自动删有内容的任务目录。
  // 目录扫描覆盖控制目录 tasks/（遗留）与每个工作区 docs/active/（D-016）。
  // 2026-11-19 P0-2 修订：空孤儿目录（目录里没有任何文件）直接清掉并如实报告——
  // 它们只会耗尽 D-016 热态上限（hot-slot 死锁），不承载任何事实；
  // 含 plan.md 等文件的孤儿仍然只列不删，等人工判断。
  async reconcile() {
    const registry = await this.#readRegistry();
    const known = new Set(registry.tasks.map((t) => t.taskId));
    const orphanDirs = [];
    const removedEmptyOrphans = [];
    const scanDir = async (dir) => {
      for (const name of (await readdirOrEmpty(dir)).filter((n) => TASK_DIR_RE.test(n) && !known.has(n))) {
        const full = path.join(dir, name);
        let files = [];
        try {
          files = (await readdir(full)).filter((f) => f !== '.' && f !== '..');
        } catch { /* 目录消失：按孤儿记录 */ }
        if (files.length === 0) {
          try {
            await rm(full, { recursive: true, force: true });
            removedEmptyOrphans.push(full);
          } catch { /* 删除失败按孤儿列出 */ orphanDirs.push(full); }
        } else {
          orphanDirs.push(full);
        }
      }
    };
    await scanDir(this.paths.tasks);
    for (const ws of registry.workspaces ?? []) {
      await scanDir(path.join(ws.path, 'docs', 'active'));
    }
    const missingPlan = [];
    for (const t of registry.tasks) {
      if (!t.payload.planPath) continue;
      // 终态任务（已归档/已取消）随工作区注销后不再追踪 plan 位置；对账聚焦未结任务。
      if (['archived', 'cancelled'].includes(t.payload.status)) continue;
      const base = await this.#docRootFor(registry, t.payload);
      if (!existsSync(path.join(base, t.payload.planPath))) missingPlan.push(t.taskId);
    }
    const pendingReceipts = await readdirOrEmpty(this.paths.operations);
    return { commitSeq: registry.commitSeq, tasks: registry.tasks.length, orphanDirs, removedEmptyOrphans, missingPlan, receiptFiles: pendingReceipts.length };
  }

  // 解析任务文档挂载根：workspace 任务回到业务仓库；遗留任务回到控制目录。
  async #docRootFor(registry, payload) {
    if (payload?.docsBase === 'workspace') {
      const ws = (registry.workspaces ?? []).find((w) => w.workspaceId === payload.workspaceId);
      if (ws) return ws.path;
    }
    return this.root;
  }

  async #atomicWrite(targetPath, contents) {
    await mkdir(path.dirname(targetPath), { recursive: true });
    const tempPath = path.join(path.dirname(targetPath), `.${path.basename(targetPath)}.${this.pid}.${randomUUID()}.tmp`);
    let handle;
    try {
      handle = await open(tempPath, 'wx', 0o600);
      await handle.writeFile(contents);
      await handle.sync();
      if (this.beforeRename) await this.beforeRename({ targetPath, tempPath });
      await rename(tempPath, targetPath);
      if (this.afterRename) await this.afterRename({ targetPath });
    } catch (error) {
      if (handle) {
        await handle.close().catch(() => {});
        handle = undefined;
      }
      await rm(tempPath, { force: true }).catch(() => {});
      throw error;
    } finally {
      if (handle) await handle.close().catch(() => {});
    }
  }
}

async function readdirOrEmpty(dir) {
  try {
    return await readdir(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}
