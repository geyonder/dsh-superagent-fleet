// 托管执行会话的交互桥接（approval/request 与 user-questions/request 瀑布流拦截）：
// 让主对话区可以直接原地审批或回答子工作区弹出的交互卡片，无需强制跳转会话；
// 也支持随时委托（delegate）回原执行会话处理。
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { FleetServiceError, workspaceTitleMap } from './service-shared.js';

function sanitizeQuestions(questions) {
  if (!Array.isArray(questions)) return [];
  return questions.map((q, idx) => ({
    id: typeof q?.id === 'string' && q.id ? q.id : `q-${idx + 1}`,
    question: typeof q?.question === 'string' ? q.question : '',
    detail: typeof q?.detail === 'string' ? q.detail : null,
    header: typeof q?.header === 'string' ? q.header : null,
    multiSelect: q?.multiSelect === true,
    intent: q?.intent && typeof q.intent === 'object' ? {
      kind: typeof q.intent.kind === 'string' ? q.intent.kind : null,
      approve: typeof q.intent.approve === 'string' ? q.intent.approve : null,
      reject: typeof q.intent.reject === 'string' ? q.intent.reject : null,
      always: typeof q.intent.always === 'string' ? q.intent.always : null,
    } : null,
    options: Array.isArray(q?.options)
      ? q.options
        .filter((o) => o && typeof o.label === 'string' && o.label)
        .map((o) => ({
          label: o.label,
          description: typeof o.description === 'string' ? o.description : null,
        }))
      : [],
  }));
}

async function redactSafe(svc, text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  if (typeof svc.redactText !== 'function') return text.trim();
  try {
    return await svc.redactText(text.trim());
  } catch {
    return text.trim();
  }
}

function makeAbortError(reason) {
  if (reason instanceof Error) return reason;
  const err = new Error('ask_user_question was aborted before the user answered');
  err.name = 'UserQuestionError';
  err.code = 'ASK_ABORTED';
  return err;
}

export class InteractionBridge {
  constructor(svc) {
    this.svc = svc;
    this.pending = new Map();
  }

  async #findManagedTaskForSession(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return null;
    let registry;
    try {
      registry = await this.svc.requireStore().readRegistry();
    } catch {
      return null;
    }
    const entry = (registry.tasks ?? []).find((t) =>
      ['planned', 'active', 'blocked'].includes(t.payload?.status)
      && t.payload?.activeSessionId === sessionId);
    if (!entry) return null;
    const names = await workspaceTitleMap(this.svc);
    return {
      taskId: entry.taskId,
      title: entry.payload.title,
      workspaceId: entry.payload.workspaceId,
      workspaceName: names.get(entry.payload.workspaceId) ?? path.basename(String(entry.payload.workspaceId ?? '')),
      originSessionId: entry.payload.originSessionId ?? null,
    };
  }

  #publicView(record) {
    return {
      interactionId: record.interactionId,
      kind: record.kind,
      sessionId: record.sessionId,
      taskId: record.taskId,
      taskTitle: record.taskTitle,
      workspaceId: record.workspaceId,
      workspaceName: record.workspaceName,
      originSessionId: record.originSessionId,
      toolName: record.toolName ?? null,
      callId: record.callId ?? null,
      reason: record.reason ?? null,
      timed: record.timed === true,
      questions: record.questions ?? null,
      createdAt: record.createdAt,
    };
  }

  list() {
    return [...this.pending.values()]
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .map((r) => this.#publicView(r));
  }

  hasForTask(taskId) {
    for (const r of this.pending.values()) {
      if (r.taskId === taskId) return true;
    }
    return false;
  }

  async handleApprovalRequest(req, next) {
    const sessionId = req?.agent?.id ?? req?.agent?.session?.id ?? null;
    const managed = await this.#findManagedTaskForSession(sessionId);
    if (!managed) return next();

    if (req?.signal?.aborted) return 'cancelled';

    const interactionId = `pi-${randomUUID()}`;
    const rawReason = typeof req?.reason === 'string' ? req.reason : '';
    const reason = await redactSafe(this.svc, rawReason);
    const createdAt = this.svc.now().toISOString();

    return new Promise((resolve) => {
      let settled = false;
      const cleanup = () => {
        this.pending.delete(interactionId);
        if (req?.signal && onAbort) {
          req.signal.removeEventListener('abort', onAbort);
        }
      };
      const settle = (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };
      const delegateToNext = () => {
        if (settled) return;
        settled = true;
        cleanup();
        Promise.resolve().then(() => next()).then(resolve, () => resolve('unavailable'));
      };
      const onAbort = () => settle('cancelled');
      if (req?.signal) {
        req.signal.addEventListener('abort', onAbort, { once: true });
      }

      const record = {
        interactionId,
        kind: 'approval',
        sessionId,
        taskId: managed.taskId,
        taskTitle: managed.title,
        workspaceId: managed.workspaceId,
        workspaceName: managed.workspaceName,
        originSessionId: managed.originSessionId,
        toolName: typeof req?.toolName === 'string' ? req.toolName : 'tool',
        callId: req?.callId ?? null,
        reason,
        createdAt,
        settleApproval: settle,
        delegateToNext,
        cancelOnDispose: delegateToNext,
      };
      this.pending.set(interactionId, record);
      void this.svc.notifyPendingInteraction?.(this.#publicView(record));
    });
  }

  async handleQuestionRequest(req, next) {
    const sessionId = req?.agent?.id ?? req?.agent?.session?.id ?? null;
    const managed = await this.#findManagedTaskForSession(sessionId);
    if (!managed) return next();

    if (req?.signal?.aborted) {
      throw makeAbortError(req.signal.reason);
    }

    const interactionId = `pi-${randomUUID()}`;
    const rawQuestions = sanitizeQuestions(req?.questions);
    const questions = [];
    for (const q of rawQuestions) {
      questions.push({
        ...q,
        question: (await redactSafe(this.svc, q.question)) ?? q.question,
        detail: q.detail ? await redactSafe(this.svc, q.detail) : null,
      });
    }
    const createdAt = this.svc.now().toISOString();

    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        this.pending.delete(interactionId);
        if (req?.signal && onAbort) {
          req.signal.removeEventListener('abort', onAbort);
        }
      };
      const settleResolve = (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };
      const settleReject = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const delegateToNext = () => {
        if (settled) return;
        settled = true;
        cleanup();
        Promise.resolve().then(() => next()).then(resolve, reject);
      };
      const onAbort = () => settleReject(makeAbortError(req.signal?.reason));
      if (req?.signal) {
        req.signal.addEventListener('abort', onAbort, { once: true });
      }

      const record = {
        interactionId,
        kind: 'question',
        sessionId,
        taskId: managed.taskId,
        taskTitle: managed.title,
        workspaceId: managed.workspaceId,
        workspaceName: managed.workspaceName,
        originSessionId: managed.originSessionId,
        callId: req?.wait?.callId ?? null,
        timed: Boolean(req?.wait?.timed),
        questions,
        createdAt,
        settleQuestion: settleResolve,
        delegateToNext,
        cancelOnDispose: delegateToNext,
      };
      this.pending.set(interactionId, record);
      void this.svc.notifyPendingInteraction?.(this.#publicView(record));
    });
  }

  async resolve({ interactionId, decision, answers, delegate } = {}) {
    if (typeof interactionId !== 'string' || !interactionId) {
      throw new FleetServiceError('INVALID_INPUT', 'interactionId is required');
    }
    const record = this.pending.get(interactionId);
    if (!record) {
      throw new FleetServiceError('INTERACTION_NOT_FOUND', `pending interaction not found: ${interactionId}`);
    }
    if (delegate === true) {
      record.delegateToNext();
      await this.svc.onInteractionSettled?.(record.taskId);
      return { ok: true, interactionId, status: 'delegated', taskId: record.taskId };
    }
    if (record.kind === 'approval') {
      if (decision !== 'allowed-once' && decision !== 'rejected') {
        throw new FleetServiceError('INVALID_INPUT', 'approval decision must be allowed-once or rejected');
      }
      record.settleApproval(decision);
      await this.svc.onInteractionSettled?.(record.taskId);
      return { ok: true, interactionId, kind: 'approval', decision, taskId: record.taskId };
    }
    if (record.kind === 'question') {
      if (!Array.isArray(answers) || answers.length === 0) {
        throw new FleetServiceError('INVALID_INPUT', 'question answers array is required');
      }
      const byId = new Map();
      for (const item of answers) {
        if (!item || typeof item.id !== 'string' || !item.id) {
          throw new FleetServiceError('INVALID_INPUT', 'each answer must include question id');
        }
        const selected = Array.isArray(item.selected) ? item.selected.map(String).filter(Boolean) : [];
        const custom = typeof item.custom === 'string' && item.custom.trim() ? item.custom.trim() : undefined;
        if (selected.length === 0 && !custom) {
          throw new FleetServiceError('INVALID_INPUT', `question ${item.id} requires at least one selection or custom text`);
        }
        byId.set(item.id, custom ? { id: item.id, selected, custom } : { id: item.id, selected });
      }
      const normalized = [];
      for (const q of record.questions ?? []) {
        const hit = byId.get(q.id);
        if (!hit) {
          throw new FleetServiceError('INVALID_INPUT', `missing answer for question ${q.id}`);
        }
        normalized.push(hit);
      }
      record.settleQuestion({ answers: normalized });
      await this.svc.onInteractionSettled?.(record.taskId);
      return { ok: true, interactionId, kind: 'question', answers: normalized, taskId: record.taskId };
    }
    throw new FleetServiceError('INTERACTION_SETTLED', 'unsupported interaction kind');
  }

  dispose() {
    for (const record of [...this.pending.values()]) {
      try {
        record.cancelOnDispose?.();
      } catch { /* ignore */ }
    }
    this.pending.clear();
  }
}
