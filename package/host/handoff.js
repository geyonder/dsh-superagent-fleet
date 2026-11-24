// 手动两阶段 Handoff（阶段 4）。
// 契约来源：docs/MVP开发蓝图.md 第 5.3 节 operation 契约与第 7.2 节流程/恢复表。
// 固定 ID：prepare 一开始即生成并持久化 operationId/requestId/targetSessionId/
// promptRequestId；所有重试保持不变（sessionId 不是预留，见 P0-SESSION 结论）。
// 恢复矩阵按 phase 路由；进入 ownership-transferred 后不允许借"取消"回滚。
// registry 的 lock/commitSeq 只保护 Fleet 元数据，不是 Session 级 fencing。

import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { FleetServiceError, renderDispatchGuardrails } from './service.js';

const MAX_PLAN_CHARS = 64 * 1024;
const MAX_AGENTS_CHARS = 16 * 1024;

export class HandoffManager {
  // service 提供 requireStore/requireSessions/controlRoot/now/writeDispatchReceipt。
  constructor(service) {
    this.service = service;
  }

  // ---- Prepare：发起（preparing）----

  // 校验 task=active、无未完成 operation；记录 startedFrom；
  // 向旧 Session 发送"更新 plan.md"请求（结果只代表受理）。
  // 手动两步走要求旧会话已空闲（SOURCE_BUSY 守卫）；一键编排（D-018）传
  // allowBusySource：写回指令以 queue 排队送进运行中的会话，冻结前再等空闲。
  async prepare({ taskId, note, expectedRevision, allowBusySource } = {}) {
    const service = this.service;
    const store = service.requireStore();
    const sessions = service.requireSessions();
    const entry = await store.getTask(taskId);
    if (!entry) throw new FleetServiceError('TASK_NOT_FOUND', `no such taskId: ${String(taskId)}`);
    if (entry.payload.status !== 'active') {
      throw new FleetServiceError('TRANSITION_REJECTED', `handoff requires an active task, got ${entry.payload.status}`);
    }
    if (!entry.payload.activeSessionId) {
      throw new FleetServiceError('TRANSITION_REJECTED', 'active task must bind an active session before handoff');
    }
    const openOperation = entry.payload.operation;
    if (openOperation && !['completed', 'cancelled', 'failed'].includes(openOperation.phase)) {
      throw new FleetServiceError('OPERATION_OPEN', `task already has an open operation (${openOperation.kind}/${openOperation.phase})`);
    }
    if (allowBusySource !== true && !(await sessions.isIdle(entry.payload.activeSessionId))) {
      throw new FleetServiceError('SOURCE_BUSY', 'source session is still running; handoff requires an idle session');
    }

    const workspace = await requireWorkspace(store, entry.payload.workspaceId);
    const sourceRuntime = await sessions.runtimeOf(entry.payload.activeSessionId);
    const commitRequestId = `req-${randomUUID()}`;
    const operation = {
      operationId: `op_${randomUUID()}`,
      kind: 'handoff',
      requestId: commitRequestId, // 本次 Commit 的幂等键（蓝图 5.3）
      phase: 'preparing',
      failedFromPhase: null,
      sourceSessionId: entry.payload.activeSessionId,
      targetSessionId: `session-${randomUUID()}`,
      createdSessionId: null,
      createReceipt: null,
      promptRequestId: `req-${randomUUID()}`,
      startedFrom: {
        sessionSeq: sourceRuntime.cursor ?? -1,
        planHash: entry.payload.planHash,
        registryRevision: entry.revision,
      },
      prepared: null,
      receipt: null,
      createdAt: service.now().toISOString(),
      updatedAt: service.now().toISOString(),
      lastError: null,
    };
    const receipt = await store.commit({
      requestId: `${commitRequestId}@preparing-${randomUUID().slice(0, 8)}`,
      op: 'handoffUpdate',
      taskId,
      expectedRevision,
      input: { operation },
    });
    // 请求旧会话更新 plan.md（受理 ≠ 已更新；冻结前必须等待再次 idle）。
    let promptOutcome = 'skipped';
    try {
      await sessions.prompt({
        sessionId: operation.sourceSessionId,
        requestId: `${commitRequestId}@prepare-prompt`,
        mode: 'queue',
        text: renderPreparePrompt({ taskId, note, planPath: entry.payload.planPath }),
      });
      promptOutcome = 'accepted';
    } catch (error) {
      promptOutcome = 'error';
    }
    return { ...receipt, operation, promptOutcome, note: '等待旧会话更新 plan.md 并空闲后，调用 freeze 冻结准备快照。' };
  }

  // ---- Prepare：冻结（prepared）----
  // 旧会话再次 idle 后重新读取 plan 与 seq，冻结 Commit 比对基线。
  // prepared 后允许重新冻结（快照过期后"回到 Prepare"刷新快照，固定 ID 不变）。
  async freeze({ taskId } = {}) {
    const service = this.service;
    const store = service.requireStore();
    const sessions = service.requireSessions();
    const entry = await store.getTask(taskId);
    if (!entry) throw new FleetServiceError('TASK_NOT_FOUND', `no such taskId: ${String(taskId)}`);
    const operation = entry.payload.operation;
    if (!operation || operation.kind !== 'handoff' || !['preparing', 'prepared'].includes(operation.phase)) {
      throw new FleetServiceError('TRANSITION_REJECTED', `freeze requires a preparing/prepared handoff, got ${operation?.phase ?? 'none'}`);
    }
    const sourceIdle = await sessions.isIdle(operation.sourceSessionId);
    if (!sourceIdle) {
      throw new FleetServiceError('SOURCE_BUSY', 'source session is still running; wait for it to go idle, then freeze');
    }
    const onDiskHash = await readPlanHash(await service.taskDocPath(entry.payload, entry.payload.planPath));
    if (!onDiskHash) {
      throw new FleetServiceError('PLAN_UNREADABLE', `plan.md unreadable: ${entry.payload.planPath}`);
    }
    const sourceRuntime = await sessions.runtimeOf(operation.sourceSessionId);
    const updated = {
      ...operation,
      phase: 'prepared',
      prepared: {
        sessionSeq: sourceRuntime.cursor ?? -1,
        planHash: onDiskHash,
        // 冻结提交本身会使 revision+1；记录提交后的预期值作为 Commit 比对基线。
        registryRevision: entry.revision + 1,
      },
      updatedAt: service.now().toISOString(),
    };
    return store.commit({
      requestId: `${operation.requestId}@prepared-${randomUUID().slice(0, 8)}`,
      op: 'handoffUpdate',
      taskId,
      // 冻结即重同步：旧会话可能已按 prepare 指令直接改写 plan.md，
      // 提交时把磁盘最新哈希一并写入 payload.planHash，避免交接后全部写操作卡死。
      input: { operation: updated, planHash: onDiskHash },
    });
  }

  // ---- Commit / 恢复统一入口 ----
  // 按 phase 路由（蓝图 7.2 恢复表）；prepared 是正常入口，其余为恢复路径。
  async commit({ taskId, userConfirmed } = {}) {
    const entry = await this.#requireHandoffEntry(taskId);
    const operation = entry.payload.operation;
    if (userConfirmed !== true) {
      throw new FleetServiceError('CONFIRMATION_REQUIRED', 'handoff commit requires explicit user confirmation');
    }
    switch (operation.phase) {
      case 'prepared':
        return this.#createTarget(entry, operation);
      case 'session-created':
        return this.#ownershipTransfer(entry, operation);
      case 'ownership-transferred':
        return this.#dispatch(entry, operation);
      case 'dispatching':
        return this.#reconcileDispatch(entry, operation);
      case 'accepted':
        return this.#completePhase(entry, operation);
      case 'preparing':
        throw new FleetServiceError('PREPARE_INCOMPLETE', 'handoff is still preparing; call freeze first');
      case 'failed':
      case 'cancelled':
        throw new FleetServiceError('HANDOFF_NOT_ACTIVE',
          `operation is ${operation.phase} from ${operation.failedFromPhase}; use resume to continue`);
      default:
        throw new FleetServiceError('INVALID_INPUT', `unknown phase ${operation.phase}`);
    }
  }

  // failed/cancelled → 按 failedFromPhase 继续或重试；血缘与审计保留。
  async resume({ taskId, userConfirmed } = {}) {
    const entry = await this.#requireHandoffEntry(taskId);
    const operation = entry.payload.operation;
    if (userConfirmed !== true) {
      throw new FleetServiceError('CONFIRMATION_REQUIRED', 'handoff resume requires explicit user confirmation');
    }
    if (operation.phase !== 'failed') {
      throw new FleetServiceError('TRANSITION_REJECTED', `resume applies to failed operations, got ${operation.phase}`);
    }
    switch (operation.failedFromPhase) {
      case 'prepared':
      case 'session-created':
        return this.commit({ taskId, userConfirmed: true });
      case 'ownership-transferred':
      case 'dispatching':
        return this.#reconcileDispatch(entry, operation);
      case 'accepted':
        return this.#completePhase(entry, operation);
      default:
        throw new FleetServiceError('TRANSITION_REJECTED', `cannot resume from ${operation.failedFromPhase}; re-prepare instead`);
    }
  }

  // 取消：仅限 ownership-transferred 之前（含 pre-ownership 失败态）；旧 Session 保持 Fleet active。
  async cancel({ taskId } = {}) {
    const entry = await this.#requireHandoffEntry(taskId);
    const operation = entry.payload.operation;
    const preOwnership = ['preparing', 'prepared', 'session-created'];
    const cancellable = preOwnership.includes(operation.phase)
      || (operation.phase === 'failed' && preOwnership.includes(operation.failedFromPhase));
    if (!cancellable) {
      throw new FleetServiceError('HANDOFF_NOT_CANCELLABLE',
        `phase ${operation.phase} has already transferred dispatch ownership; only an explicit reverse handoff can change it`);
    }
    const updated = {
      ...operation,
      phase: 'cancelled',
      failedFromPhase: operation.phase === 'failed' ? operation.failedFromPhase : operation.phase,
      lastError: operation.createdSessionId
        ? { kind: 'cancelled', message: `unused pending session ${operation.createdSessionId} left for user review` }
        : null,
      updatedAt: this.service.now().toISOString(),
    };
    return this.service.requireStore().commit({
      requestId: `${operation.requestId}@cancelled-${randomUUID().slice(0, 8)}`,
      op: 'handoffUpdate',
      taskId,
      input: { operation: updated },
    });
  }

  // ---- 内部阶段 ----

  async #requireHandoffEntry(taskId) {
    const entry = await this.service.requireStore().getTask(taskId);
    if (!entry) throw new FleetServiceError('TASK_NOT_FOUND', `no such taskId: ${String(taskId)}`);
    const operation = entry.payload.operation;
    if (!operation || operation.kind !== 'handoff') {
      throw new FleetServiceError('OPERATION_OPEN', 'no handoff operation on this task');
    }
    return entry;
  }

  // prepared → session-created：固定 targetSessionId 创建；严格核对返回 ID 与空白。
  async #createTarget(entry, operation) {
    const service = this.service;
    const store = service.requireStore();
    const sessions = service.requireSessions();
    // 快照仍有效？
    const onDiskHash = await readPlanHash(await service.taskDocPath(entry.payload, entry.payload.planPath));
    if (onDiskHash !== operation.prepared.planHash) {
      throw new FleetServiceError('PREPARED_STALE', 'plan.md changed since freeze; re-prepare');
    }
    if (entry.revision !== operation.prepared.registryRevision) {
      throw new FleetServiceError('PREPARED_STALE', 'registry revision changed since freeze; re-prepare');
    }
    const workspace = await requireWorkspace(store, entry.payload.workspaceId);
    const created = await sessions.create({
      sessionId: operation.targetSessionId,
      cwd: workspace.path,
      agentPreset: service.resolveTierPreset(entry.payload, 'execute'),
    });
    if (created.sessionId !== operation.targetSessionId) {
      // 首次创建返回其他 ID：立即停止，不 prompt、不绑定（蓝图 7.2 第 2 步）。
      return this.#fail(entry, operation, 'prepared', `create returned ${created.sessionId} instead of the fixed target id`);
    }
    const blank = await sessions.isBlankSession(operation.targetSessionId);
    const target = await sessions.get(operation.targetSessionId);
    const cwdMatch = target?.cwd === workspace.path;
    if (!blank || !cwdMatch) {
      // 已开始对话或 cwd 不符：归属不明，停止并交由用户核对。
      return this.#fail(entry, operation, 'prepared',
        `returned session is not a blank unused session (blank=${blank}, cwdMatch=${cwdMatch})`);
    }
    const updated = {
      ...operation,
      phase: 'session-created',
      createdSessionId: operation.targetSessionId,
      createReceipt: { returnedSessionId: created.sessionId, reused: created.reused === true, blank, cwdMatch, at: service.now().toISOString() },
      updatedAt: service.now().toISOString(),
    };
    const sessionsNext = [...entry.payload.sessions, { sessionId: operation.targetSessionId, role: 'pending', joinedAt: service.now().toISOString() }];
    const receipt = await store.commit({
      requestId: `${operation.requestId}@session-created-${randomUUID().slice(0, 8)}`,
      op: 'handoffUpdate',
      taskId: entry.taskId,
      input: { operation: updated, sessions: sessionsNext },
    });
    return this.#ownershipTransfer({ ...entry, revision: receipt.revision, payload: { ...entry.payload, sessions: sessionsNext } }, updated);
  }

  // session-created → ownership-transferred：先转移 Fleet 派工所有权（CAS），再派发。
  async #ownershipTransfer(entry, operation) {
    const store = this.service.requireStore();
    const target = operation.createdSessionId ?? operation.targetSessionId;
    const sessionsNext = entry.payload.sessions.map((s) => {
      if (s.sessionId === operation.sourceSessionId && s.role === 'active') return { ...s, role: 'superseded' };
      if (s.sessionId === target && s.role === 'pending') return { ...s, role: 'active' };
      return s;
    });
    if (!sessionsNext.some((s) => s.sessionId === target && s.role === 'active')) {
      throw new FleetServiceError('INVALID_INPUT', `target session ${target} is not a pending member of this task`);
    }
    const updated = { ...operation, phase: 'ownership-transferred', updatedAt: this.service.now().toISOString() };
    const receipt = await store.commit({
      requestId: `${operation.requestId}@ownership-${randomUUID().slice(0, 8)}`,
      op: 'handoffUpdate',
      taskId: entry.taskId,
      input: { operation: updated, sessions: sessionsNext, activeSessionId: target },
    });
    return this.#dispatch({ ...entry, revision: receipt.revision, payload: { ...entry.payload, sessions: sessionsNext, activeSessionId: target } }, updated);
  }

  // ownership-transferred → dispatching → prompt（固定 promptRequestId）→ accepted → completed。
  async #dispatch(entry, operation) {
    const service = this.service;
    const store = service.requireStore();
    const dispatchingOp = { ...operation, phase: 'dispatching', updatedAt: service.now().toISOString() };
    const receipt1 = await store.commit({
      requestId: `${operation.requestId}@dispatching-${randomUUID().slice(0, 8)}`,
      op: 'handoffUpdate',
      taskId: entry.taskId,
      input: { operation: dispatchingOp },
    });
    return this.#sendPrompt({ ...entry, revision: receipt1.revision }, dispatchingOp);
  }

  // 从 dispatching 阶段发送接力包；结果不明时进入可恢复失败（保留派工所有权）。
  async #sendPrompt(entry, dispatchingOp) {
    const service = this.service;
    const store = service.requireStore();
    const sessions = service.requireSessions();
    const operation = dispatchingOp;
    const target = operation.createdSessionId ?? operation.targetSessionId;
    const pack = await this.#renderHandoffPack(entry, dispatchingOp);
    try {
      const accepted = await sessions.prompt({
        sessionId: target,
        requestId: operation.promptRequestId, // 固定 promptRequestId；DSH 按 requestId 去重
        mode: 'queue',
        text: pack,
      });
      const acceptedOp = {
        ...dispatchingOp,
        phase: 'accepted',
        receipt: { outcome: 'accepted', detail: accepted ?? null, at: service.now().toISOString() },
        updatedAt: service.now().toISOString(),
      };
      const receipt2 = await store.commit({
        requestId: `${operation.requestId}@accepted-${randomUUID().slice(0, 8)}`,
        op: 'handoffUpdate',
        taskId: entry.taskId,
        input: { operation: acceptedOp },
      });
      await service.writeDispatchReceipt(operation.requestId, {
        requestId: operation.requestId, kind: 'handoff-dispatch', taskId: entry.taskId,
        sourceSessionId: operation.sourceSessionId, targetSessionId: target,
        promptRequestId: operation.promptRequestId, outcome: 'accepted', at: service.now().toISOString(),
      });
      return this.#completePhase({ ...entry, revision: receipt2.revision }, acceptedOp);
    } catch (error) {
      // 发送失败/结果不明：保留新 Session 的 Fleet 派工所有权与 failedFromPhase。
      return this.#fail(entry, dispatchingOp, 'dispatching',
        `prompt failed or unresolved: ${String(error?.message ?? error).slice(0, 300)}`);
    }
  }

  // dispatching/failed 恢复：按 promptRequestId 对账；不能证明未执行时先对账再决定。
  async #reconcileDispatch(entry, operation) {
    const service = this.service;
    const sessions = service.requireSessions();
    const target = operation.createdSessionId ?? operation.targetSessionId;
    const found = await sessions.findPromptEvent(target, operation.promptRequestId);
    if (found) {
      const acceptedOp = {
        ...operation,
        phase: 'accepted',
        receipt: { outcome: 'accepted', detail: { reconciled: true, seq: found.event.seq }, at: service.now().toISOString() },
        updatedAt: service.now().toISOString(),
      };
      await service.requireStore().commit({
        requestId: `${operation.requestId}@accepted-${randomUUID().slice(0, 8)}`,
        op: 'handoffUpdate',
        taskId: entry.taskId,
        input: { operation: acceptedOp },
      });
      return this.#completePhase(entry, acceptedOp);
    }
    // 未发现受理证据：以同一 promptRequestId 重发（DSH hasPromptRequest 幂等）；
    // 不重复提交 dispatching 阶段（registry 幂等键避免冲突）。
    return this.#sendPrompt(entry, { ...operation, phase: 'dispatching' });
  }

  // accepted → completed：补齐投影；不再 prompt。
  async #completePhase(entry, operation) {
    const updated = { ...operation, phase: 'completed', updatedAt: this.service.now().toISOString() };
    const receipt = await this.service.requireStore().commit({
      requestId: `${operation.requestId}@completed-${randomUUID().slice(0, 8)}`,
      op: 'handoffUpdate',
      taskId: entry.taskId,
      input: { operation: updated },
    });
    return { ...receipt, taskId: entry.taskId, phase: 'completed' };
  }

  // 可恢复失败：保留双方 ID、固定 requestId 与 failedFromPhase。
  async #fail(entry, operation, failedFromPhase, message) {
    const updated = {
      ...operation,
      phase: 'failed',
      failedFromPhase,
      lastError: { kind: 'handoff', message },
      updatedAt: this.service.now().toISOString(),
    };
    const receipt = await this.service.requireStore().commit({
      requestId: `${operation.requestId}@failed-${failedFromPhase}-${randomUUID().slice(0, 8)}`,
      op: 'handoffUpdate',
      taskId: entry.taskId,
      input: { operation: updated },
    });
    await this.service.writeDispatchReceipt(operation.requestId, {
      requestId: operation.requestId, kind: 'handoff-dispatch', taskId: entry.taskId,
      outcome: 'failed', failedFromPhase, message, at: this.service.now().toISOString(),
    });
    throw new FleetServiceError('HANDOFF_FAILED', `[handoff/${failedFromPhase}] ${message}（operation 保留，可用 resume 继续）`);
  }

  // 接力包：内联 AGENTS.md + plan.md + 最近结论引用（蓝图 7.2 第 4 步 + 阶段 B/C）。
  // AGENTS.md 优先读业务仓库 <工作区>/AGENTS.md；缺失时回退控制目录规则。
  async #renderHandoffPack(entry, operation) {
    const service = this.service;
    const workspace = await requireWorkspace(service.requireStore(), entry.payload.workspaceId);
    const workspaceAgents = await readFile(path.join(workspace.path, 'AGENTS.md'), 'utf8').catch(() => null);
    const agents = workspaceAgents
      ?? await readFile(path.join(service.controlRoot, 'AGENTS.md'), 'utf8').catch(() => '(缺少 AGENTS.md)');
    const agentsTitle = workspaceAgents
      ? `## 工作区 AGENTS.md（${workspace.path}）`
      : '## 控制目录 AGENTS.md（工作区未提供 AGENTS.md，回退总控规则）';
    const planAbs = await service.taskDocPath(entry.payload, entry.payload.planPath);
    const plan = await readFile(planAbs, 'utf8').catch(() => '(缺少 plan.md)');
    const planHint = entry.payload.docsBase === 'workspace'
      ? `${entry.payload.planPath}（业务仓库内，可直接读写）`
      : `${entry.payload.planPath}（控制目录）`;
    const flightLogPath = `${path.posix.dirname(entry.payload.planPath)}/flight_log.md`;
    const recent = await this.#recentConclusions(operation.sourceSessionId);
    const botContext = await service.renderTaskBotContext(entry.payload);
    const lines = [
      `# 接力包：Fleet 任务 ${entry.taskId} ${entry.payload.title}`,
      '',
      renderDispatchGuardrails(entry.payload),
      '',
      botContext ? `${botContext}\n` : '',
      '- 说明：这是 Fleet 交接创建的新会话；旧会话已让位并停止派工，请勿回写旧会话。',
      `- 来源会话：${operation.sourceSessionId}（冻结于 seq ${operation.prepared?.sessionSeq ?? '?'}）`,
      `- 工作区：${entry.payload.workspaceId}（${workspace.path}）`,
      entry.payload.base ? `- 基准：${entry.payload.base.branch}@${entry.payload.base.commit.slice(0, 10)}` : '- 基准：未记录',
      `- 写入范围：${entry.payload.writeScopes.join(', ') || '（未声明）'}`,
      `- 方案与步骤清单：${planHint}`,
      `- 原始 requestId：${operation.requestId}`,
      '',
      '## 最近结论（旧会话最后几轮，脱敏摘要）',
      '',
      recent,
      '',
      agentsTitle,
      '',
      agents.slice(0, MAX_AGENTS_CHARS),
      '',
      `## plan.md（当前内容：${entry.payload.planPath}）`,
      '',
      plan.slice(0, MAX_PLAN_CHARS),
      '',
      '## 过程记录',
      '',
      `- 过程与已脱敏事件见 ${flightLogPath}。`,
      `- 旧会话事件可按 sessionId=${operation.sourceSessionId} 的 Session log 审计（只读）。`,
    ];
    return lines.join('\n');
  }

  // 最近结论（D-018 步骤3）：冷读旧会话最后几轮 assistant 文本，脱敏限长后写入接力包。
  // 提取失败不阻断交接：返回占位说明。
  async #recentConclusions(sessionId, { maxMessages = 3, maxChars = 600 } = {}) {
    try {
      const result = await this.service.requireSessions().events({ sessionId, maxMessages: 120 });
      const records = (result?.records ?? []).filter((r) => r.event?.type === 'assistant/message');
      const picked = records.slice(-maxMessages).map((r) => {
        const content = Array.isArray(r.event.data?.message?.content) ? r.event.data.message.content : [];
        const text = content
          .filter((c) => c?.type === 'text' && typeof c.text === 'string')
          .map((c) => c.text)
          .join(' ')
          .trim();
        return text;
      }).filter(Boolean).map(async (text) => {
        const redacted = await this.service.redactText(text.slice(0, maxChars));
        return `- ${redacted.replace(/\s+/g, ' ')}`;
      });
      const lines = await Promise.all(picked);
      return lines.length > 0
        ? lines.join('\n')
        : '（未提取到文本结论；完整历史见会话日志与飞行日志。）';
    } catch {
      return '（提取失败；完整历史见会话日志与飞行日志。）';
    }
  }
}

async function requireWorkspace(store, workspaceId) {
  const registry = await store.readRegistry();
  const ws = (registry.workspaces ?? []).find((w) => w.workspaceId === workspaceId);
  if (!ws) throw new FleetServiceError('WORKSPACE_NOT_FOUND', `workspace is not registered: ${String(workspaceId)}`);
  return ws;
}

async function readPlanHash(planAbsPath) {
  try {
    const text = await readFile(planAbsPath, 'utf8');
    return `sha256:${createHash('sha256').update(text).digest('hex')}`;
  } catch {
    return null;
  }
}

function renderPreparePrompt({ taskId, note, planPath }) {
  return [
    `Fleet 交接准备（任务 ${taskId}）：`,
    `请把任务现状写回 plan.md（${planPath ?? 'plan.md'}）：目标、已完成、关键决策、验证证据、下一步、未决审批与后台任务。`,
    '完成后请保持空闲，不要开启新工作；Fleet 会随后冻结快照并把任务交给新的会话。',
    note ? `补充说明：${note}` : '',
  ].filter(Boolean).join('\n');
}
