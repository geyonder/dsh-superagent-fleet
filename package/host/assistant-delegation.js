// 个人助理只读跨项目委托与结果回收引擎（v0.14.0，零运行时依赖）：
// - 仅允许向已接管项目工作区发起只读调研/排查子任务，严禁访问未接管目录或敏感凭据；
// - 通过 DSH 0.3.0 ctx.subagents.startActivation({ provider: 'spawn', cwd, childId, maxDepth: 1, delivery: 'caller' })
//   配合 ctx.tools.guard（单调拒绝写/命令工具，第一版禁用 bash/终端）与 approval/policy='never' 守住硬边界；
// - 支持 sync（当前对话直接拿结论）与 async（后台完成后自动落盘成品、更新 active.md 事项并记入第 4 层证据）。

import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { FleetServiceError } from './service-shared.js';

export const READONLY_DELEGATION_ALLOWLIST = Object.freeze(new Set([
  'read',
  'read_image',
  'glob',
  'grep',
  'fleet_workspace_memory_read',
  'fleet_panorama',
  'fleet_recall',
  'fleet_assistant_memory_read',
  'fleet_workspaces',
  'fleet_bots',
  'fleet_bot_read',
  'fleet_pulse',
]));

const MAX_CONCURRENT_DELEGATIONS = 2;
const DEFAULT_TIMEOUT_MS = 120_000;
const MIN_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_TOOL_CALLS = 28;
const MAX_DENIED_TOOL_CALLS = 4;
const MAX_REPORT_CHARS = 16_000;
const MAX_GUARDED_SESSIONS = 64;

const FORBIDDEN_PATH_PATTERNS = [
  /(?:^|[/\\])\.env(?:\.[^/\\]+)?$/i,
  /(?:^|[/\\])\.ssh(?:[/\\]|$)/i,
  /(?:^|[/\\])id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?$/i,
  /(?:^|[/\\])\.fleet(?:[/\\]|$)/i,
  /(?:^|[/\\])(?:secrets?|credentials?)\.(?:json|ya?ml|toml|env|txt)$/i,
  /\.pem$|\.key$|\.p12$|\.pfx$/i,
];

function shortHex(bytes = 4) {
  return randomBytes(bytes).toString('hex');
}

function slugifyTask(workspaceName, task) {
  const base = `${workspaceName || 'project'}-${task || 'audit'}`
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || `delegation-${shortHex(2)}`;
}

function extractTextFromBlocks(blocks) {
  if (!Array.isArray(blocks)) return '';
  const parts = [];
  for (const b of blocks) {
    if (typeof b === 'string') {
      parts.push(b);
    } else if (b && typeof b === 'object' && typeof b.text === 'string') {
      parts.push(b.text);
    }
  }
  return parts.join('\n').trim();
}

function summarizeReport(text, maxLen = 220) {
  const cleaned = String(text ?? '')
    .replace(/^#+\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

function inspectForbiddenPaths(args) {
  if (!args || typeof args !== 'object') return null;
  const candidateKeys = ['path', 'file_path', 'filePath', 'target', 'dir', 'directory', 'pattern', 'glob', 'doc'];
  for (const key of candidateKeys) {
    const val = args[key];
    if (typeof val !== 'string' || !val.trim()) continue;
    const trimmed = val.trim();
    for (const pat of FORBIDDEN_PATH_PATTERNS) {
      if (pat.test(trimmed)) return trimmed;
    }
  }
  return null;
}

export class AssistantDelegationManager {
  #service;
  #activeRuns = new Map(); // childId -> run state
  #guardedSessions = new Map(); // background readonly sessionId -> guard state

  constructor(service) {
    this.#service = service;
  }

  isManagedReadonlyAgent(agentId) {
    return Boolean(agentId && (this.#activeRuns.has(agentId) || this.#guardedSessions.has(agentId)));
  }

  registerReadonlySession(sessionId, {
    kind = 'background-readonly',
    allowlist = READONLY_DELEGATION_ALLOWLIST,
    maxToolCalls = DEFAULT_MAX_TOOL_CALLS,
  } = {}) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) return false;
    const id = sessionId.trim();
    if (!this.#guardedSessions.has(id) && this.#guardedSessions.size >= MAX_GUARDED_SESSIONS) {
      const oldestKey = this.#guardedSessions.keys().next().value;
      if (oldestKey !== undefined) this.#guardedSessions.delete(oldestKey);
    }
    const normalizedAllowlist = allowlist instanceof Set ? allowlist : new Set(allowlist ?? []);
    this.#guardedSessions.set(id, {
      sessionId: id,
      kind,
      allowlist: normalizedAllowlist,
      maxToolCalls: Math.max(0, Number(maxToolCalls) || 0),
      toolCallCount: 0,
      deniedCount: 0,
      abortReason: null,
      abortController: null,
    });
    return true;
  }

  unregisterReadonlySession(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) return false;
    return this.#guardedSessions.delete(sessionId.trim());
  }

  getActiveCount() {
    return this.#activeRuns.size;
  }

  listActive() {
    return [...this.#activeRuns.values()].map((r) => ({
      id: r.id,
      childId: r.childId,
      workspaceId: r.workspaceId,
      workspaceName: r.workspaceName,
      task: r.task,
      mode: r.mode,
      status: r.status,
      startedAt: r.startedAt,
      activeEntryId: r.activeEntryId,
      toolCallCount: r.toolCallCount,
      deniedCount: r.deniedCount,
    }));
  }

  /**
   * 供 ctx.tools.guard 调用的只读硬边界校验（统一覆盖跨项目只读委托与无值守后台只读会话）。
   * 返回 undefined 表示放行；返回字符串表示明确拒绝原因。
   */
  checkReadonlyToolCall(exec) {
    const agentId = exec?.agent?.id ?? null;
    if (!agentId) return undefined;
    const run = this.#activeRuns.get(agentId) ?? this.#guardedSessions.get(agentId);
    if (!run) return undefined;

    const toolName = String(exec?.name ?? '');
    const allowlist = run.allowlist ?? READONLY_DELEGATION_ALLOWLIST;
    if (!allowlist.has(toolName)) {
      run.deniedCount += 1;
      if (run.deniedCount >= MAX_DENIED_TOOL_CALLS) {
        run.abortReason = 'DENIED_TOOL_LIMIT';
        if (run.abortController) {
          run.abortController.abort(new Error('too many blocked tool attempts in readonly delegation'));
        } else {
          try { this.#service.sessions?.stop?.(agentId); } catch { /* ignore */ }
        }
      }
      if (allowlist.size === 0) {
        return `内部只读摘要会话严禁调用 "${toolName}"（仅允许直接输出文本结果）。`;
      }
      return `只读后台任务严禁调用 "${toolName}"（仅允许纯只读文件检索与 Fleet 记忆读取，禁止修改文件或执行终端命令）。`;
    }

    const forbiddenPath = inspectForbiddenPaths(exec?.args);
    if (forbiddenPath) {
      run.deniedCount += 1;
      if (run.deniedCount >= MAX_DENIED_TOOL_CALLS) {
        run.abortReason = 'DENIED_TOOL_LIMIT';
        if (run.abortController) {
          run.abortController.abort(new Error('too many forbidden path attempts in readonly delegation'));
        } else {
          try { this.#service.sessions?.stop?.(agentId); } catch { /* ignore */ }
        }
      }
      return `只读后台任务禁止访问敏感路径或控制目录：${forbiddenPath}`;
    }

    run.toolCallCount += 1;
    if (run.toolCallCount > run.maxToolCalls) {
      run.abortReason = 'TOOL_CALL_LIMIT';
      if (run.abortController) {
        run.abortController.abort(new Error('readonly delegation tool call limit reached'));
      } else {
        try { this.#service.sessions?.stop?.(agentId); } catch { /* ignore */ }
      }
      return '只读后台任务已达到单次调用上限，请基于已有发现直接输出结论。';
    }

    return undefined;
  }

  async #upsertDelegationRecord(record) {
    try {
      const state = await this.#service.home.readAssistantState();
      const prev = Array.isArray(state.recentDelegations) ? state.recentDelegations : [];
      const filtered = prev.filter((item) => item.id !== record.id);
      const next = [record, ...filtered].slice(0, 8);
      await this.#service.home.writeAssistantState({ recentDelegations: next });
    } catch {
      // 状态记录失败不影响主流程返回
    }
  }

  async #resolveAdoptedWorkspace(workspaceRef) {
    const ref = String(workspaceRef ?? '').trim();
    if (!ref) {
      throw new FleetServiceError('INVALID_INPUT', 'workspaceId is required for readonly delegation');
    }
    const discovered = await this.#service.listDiscoveredWorkspaces();
    const refLower = ref.toLowerCase();
    const match = discovered.find((w) => w.id === ref)
      ?? discovered.find((w) => String(w.title ?? '').trim().toLowerCase() === refLower)
      ?? discovered.find((w) => path.basename(w.path || '').toLowerCase() === refLower);
    if (!match) {
      throw new FleetServiceError('WORKSPACE_NOT_FOUND', `workspace not found: ${ref}`);
    }
    if (!match.adopted) {
      throw new FleetServiceError('WORKSPACE_NOT_ADOPTED', `拒绝委托：项目「${match.title || match.id}」尚未接管，请先在工作区页接管后再委托只读调研。`);
    }
    if (!match.path || !existsSync(match.path)) {
      throw new FleetServiceError('WORKSPACE_NOT_FOUND', `workspace directory does not exist: ${match.path || match.id}`);
    }
    const settings = await this.#service.home.readSettings();
    const controlCanon = path.resolve(this.#service.controlRoot);
    const assistantCanon = path.resolve(this.#service.home.effectiveAssistantPath(settings));
    const targetCanon = path.resolve(match.path);
    if (targetCanon === controlCanon || targetCanon === assistantCanon) {
      throw new FleetServiceError('INVALID_INPUT', '跨项目委托目标必须是具体已接管业务项目，不能是控制目录或个人助理目录');
    }
    return {
      id: match.id,
      title: match.title || path.basename(targetCanon),
      path: targetCanon,
      extraDirs: Array.isArray(match.extraDirs) ? match.extraDirs.map((d) => path.resolve(d)) : [],
    };
  }

  #buildReadonlyPrompt({ workspaceName, task }) {
    return [
      `[只读跨项目调研委托 · 目标项目：${workspaceName}]`,
      '',
      '调研目标：',
      task,
      '',
      '硬性约束（由系统只读守卫强制执行）：',
      '1. 你只能使用只读文件读取、搜索与 Fleet 记忆工具，严禁修改任何文件、严禁执行命令或发起跳转；',
      '2. 严禁读取或回显任何 .env、密钥、令牌或凭据内容；',
      '3. 控制检索范围，拿到关键事实与文件路径/符号证据后尽快收尾，输出一份结构清晰的中文调研结论（核心发现、关键文件与证据、风险或建议的下一步）。',
    ].join('\n');
  }

  async #finalizeRun(run, outcome) {
    const completedAt = this.#service.now().toISOString();
    if (run.timer) {
      clearTimeout(run.timer);
      run.timer = null;
    }

    let status = 'completed';
    let rawReport = '';
    let errorMsg = null;
    let errorCode = null;
    if (outcome?.error) {
      status = run.timedOut ? 'timeout' : 'failed';
      errorMsg = String(outcome.error?.message ?? outcome.error).slice(0, 240);
      if (typeof outcome.error?.code === 'string' && outcome.error.code) {
        errorCode = outcome.error.code;
      }
    } else {
      const res = outcome?.result ?? {};
      rawReport = extractTextFromBlocks(res.output);
      if (res.stopReason && res.stopReason !== 'completed' && !rawReport) {
        status = run.timedOut ? 'timeout' : 'failed';
        errorMsg = res.diagnostic || `委托结束状态：${res.stopReason}`;
      } else if (run.timedOut) {
        status = 'timeout';
        errorMsg = '只读委托超时（已保留部分结论）';
      }
    }

    const redactedReport = rawReport
      ? await this.#service.redactText(rawReport, { maxChars: MAX_REPORT_CHARS })
      : '';
    const summary = redactedReport
      ? summarizeReport(redactedReport, 220)
      : (errorMsg || '未产生有效调研输出');

    let artifact = null;
    if (run.saveArtifact && redactedReport && this.#service.assistantMemory) {
      try {
        artifact = await this.#service.assistantMemory.saveArtifact({
          slug: slugifyTask(run.workspaceName, run.task),
          title: `${run.workspaceName} 调研：${run.task.slice(0, 48)}`,
          summary: `${run.workspaceName} 只读调研完成：${summary.slice(0, 120)}`,
          content: redactedReport,
          project: run.workspaceName,
          linkedActiveId: run.activeEntryId,
          source: `delegation:${run.workspaceName}`,
          confidence: 'fact',
          callerRole: 'assistant',
        });
      } catch {
        artifact = null;
      }
    }

    // 异步模式或关联了活跃事项时，自动回收状态回第 2 层 active.md 与第 4 层证据
    if ((run.mode === 'async' || run.activeEntryId) && this.#service.assistantMemory) {
      try {
        if (status === 'completed' || (redactedReport && status === 'timeout')) {
          const suffix = artifact?.artifactPath ? `（已完成调研，成品见 ${artifact.artifactPath}）` : '（已完成只读调研）';
          await this.#service.assistantMemory.write({
            action: 'upsert_active',
            entryId: run.activeEntryId,
            title: `${run.task.slice(0, 140)} ${suffix}`.trim(),
            status: 'active',
            project: run.workspaceName,
            confidence: 'fact',
            source: `delegation:${run.workspaceName}`,
            callerRole: 'assistant',
          });
        } else {
          await this.#service.assistantMemory.write({
            action: 'append_evidence',
            content: `只读委托「${run.workspaceName}：${run.task.slice(0, 80)}」未完成（${errorMsg || status}）`,
            confidence: 'fact',
            source: `delegation:${run.workspaceName}`,
            callerRole: 'assistant',
          });
        }
      } catch {
        // 回收失败不吞掉主结果
      }
    }

    const record = {
      id: run.id,
      workspaceId: run.workspaceId,
      workspaceName: run.workspaceName,
      task: run.task,
      mode: run.mode,
      status,
      startedAt: run.startedAt,
      completedAt,
      activeEntryId: run.activeEntryId,
      artifactDoc: artifact?.doc ?? null,
      artifactPath: artifact?.artifactPath ?? null,
      summary,
      error: errorMsg,
    };
    await this.#upsertDelegationRecord(record);
    if (run.mode === 'async' && this.#service.assistantNotifier) {
      await this.#service.assistantNotifier.recordDelegationResult(record).catch(() => {});
    }

    try {
      await run.activation?.dispose?.();
    } catch { /* ignore dispose errors */ }
    this.#activeRuns.delete(run.childId);

    return {
      ok: status === 'completed' || Boolean(redactedReport),
      delegationId: run.id,
      mode: run.mode,
      status,
      workspaceId: run.workspaceId,
      workspaceName: run.workspaceName,
      activeEntryId: run.activeEntryId,
      report: redactedReport,
      summary,
      artifact: artifact ? { doc: artifact.doc, artifactPath: artifact.artifactPath, slug: artifact.slug } : null,
      ...(errorCode ? { code: errorCode } : {}),
      ...(errorMsg ? { error: errorMsg } : {}),
    };
  }

  /**
   * 向已接管项目发起只读跨项目调研委托。
   */
  async delegate({
    workspaceId,
    task,
    mode = 'sync',
    activeEntryId = null,
    saveArtifact = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    parentAgent = null,
    callerSignal = null,
  } = {}) {
    const cleanTask = String(task ?? '').replace(/\s+/g, ' ').trim();
    if (!cleanTask) {
      throw new FleetServiceError('INVALID_INPUT', 'task is required for readonly delegation');
    }
    const normMode = mode === 'async' ? 'async' : 'sync';
    const shouldSaveArtifact = saveArtifact !== null && saveArtifact !== undefined
      ? Boolean(saveArtifact)
      : normMode === 'async';

    const target = await this.#resolveAdoptedWorkspace(workspaceId);

    if (this.#activeRuns.size >= MAX_CONCURRENT_DELEGATIONS) {
      throw new FleetServiceError('DELEGATION_BUSY', `当前已有 ${this.#activeRuns.size} 个只读跨项目委托在运行，请稍候再发起新委托。`);
    }

    if (typeof this.#service.isReadonlyGuardInstalled === 'function' && !this.#service.isReadonlyGuardInstalled()) {
      return {
        ok: false,
        code: 'DELEGATION_UNSUPPORTED',
        message: '当前 DSH 宿主未挂载 ctx.tools.guard 只读守卫，为确保安全已拒绝启动只读跨项目委托；可改用 fleet_workspace_memory_read 或 fleet_recall。',
      };
    }

    const subagents = typeof this.#service.getSubagents === 'function' ? this.#service.getSubagents() : null;
    const provider = subagents && typeof subagents.getProvider === 'function'
      ? (subagents.getProvider('spawn') ?? null)
      : null;

    if (!subagents || typeof subagents.startActivation !== 'function' || !provider) {
      return {
        ok: false,
        code: 'DELEGATION_UNSUPPORTED',
        message: '当前 DSH 宿主未提供可用的只读子代理能力（需启用 spawn 提供方）；可改用 fleet_workspace_memory_read 或 fleet_recall 读取该项目记忆与文档。',
      };
    }

    if (!parentAgent || !parentAgent.id) {
      return {
        ok: false,
        code: 'LIVE_PARENT_REQUIRED',
        message: '只读跨项目委托需要在活跃的个人助理对话会话中发起。',
      };
    }

    const delegationId = `dlg-${shortHex(4)}`;
    const childId = `fleet-ro-${shortHex(6)}`;
    const startedAt = this.#service.now().toISOString();
    const clampedTimeout = Math.min(Math.max(Number(timeoutMs) || DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);

    let linkedEntryId = typeof activeEntryId === 'string' && activeEntryId.trim() ? activeEntryId.trim().slice(0, 48) : null;
    if (normMode === 'async' && this.#service.assistantMemory) {
      try {
        const up = await this.#service.assistantMemory.write({
          action: 'upsert_active',
          entryId: linkedEntryId,
          title: `委托 ${target.title} 调研：${cleanTask.slice(0, 120)}`,
          status: 'delegated',
          project: target.title,
          owner: target.title,
          confidence: 'fact',
          source: `delegation:${target.title}`,
          callerRole: 'assistant',
        });
        if (up?.entryId) linkedEntryId = up.entryId;
      } catch {
        // 不因事项写入阻塞委托执行
      }
    }

    const ac = new AbortController();
    const run = {
      id: delegationId,
      childId,
      workspaceId: target.id,
      workspaceName: target.title,
      task: cleanTask.slice(0, 400),
      mode: normMode,
      status: 'running',
      startedAt,
      activeEntryId: linkedEntryId,
      saveArtifact: shouldSaveArtifact,
      maxToolCalls: DEFAULT_MAX_TOOL_CALLS,
      toolCallCount: 0,
      deniedCount: 0,
      timedOut: false,
      abortReason: null,
      abortController: ac,
      activation: null,
      timer: null,
    };

    // 先登记受管 childId，再启动子任务，保证 Step 1 前只读守卫与 approval/policy='never' 即已武装
    this.#activeRuns.set(childId, run);

    const onCallerAbort = () => {
      if (normMode === 'sync') {
        ac.abort(new Error('caller cancelled readonly delegation'));
      }
    };
    if (callerSignal && normMode === 'sync') {
      if (callerSignal.aborted) {
        this.#activeRuns.delete(childId);
        throw new FleetServiceError('DELEGATION_ABORTED', 'readonly delegation cancelled before start');
      }
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }

    run.timer = setTimeout(() => {
      run.timedOut = true;
      ac.abort(new Error(`readonly delegation timed out after ${clampedTimeout}ms`));
    }, clampedTimeout);
    run.timer.unref?.();

    await this.#upsertDelegationRecord({
      id: delegationId,
      workspaceId: target.id,
      workspaceName: target.title,
      task: run.task,
      mode: normMode,
      status: 'running',
      startedAt,
      completedAt: null,
      activeEntryId: linkedEntryId,
      artifactDoc: null,
      artifactPath: null,
      summary: null,
      error: null,
    });

    let activation;
    try {
      activation = await subagents.startActivation({
        provider: provider.name || 'spawn',
        label: `readonly:${target.title}`.slice(0, 64),
        childId,
        cwd: target.path,
        parent: parentAgent,
        maxDepth: 1,
        delivery: 'caller',
        signal: ac.signal,
        prompt: [{ type: 'text', text: this.#buildReadonlyPrompt({ workspaceName: target.title, task: cleanTask }) }],
      });
      run.activation = activation;
    } catch (err) {
      if (callerSignal && normMode === 'sync') callerSignal.removeEventListener('abort', onCallerAbort);
      const errCode = String(err?.code ?? '');
      if (errCode === 'EXEC_HOST_CWD_UNSUPPORTED' || errCode === 'EXEC_HOSTS_UNAVAILABLE') {
        const friendly = new Error('当前会话运行在远程执行主机环境，不支持跨目录只读子代理委托；请改用 fleet_workspace_memory_read 或 fleet_recall 读取该项目记忆与文档。');
        friendly.code = errCode;
        return this.#finalizeRun(run, { error: friendly });
      }
      return this.#finalizeRun(run, { error: err });
    }

    const settlement = Promise.resolve(activation.result)
      .then((result) => this.#finalizeRun(run, { result }))
      .catch((error) => this.#finalizeRun(run, { error }))
      .finally(() => {
        if (callerSignal && normMode === 'sync') {
          callerSignal.removeEventListener('abort', onCallerAbort);
        }
      });

    if (normMode === 'async') {
      run.settlement = settlement;
      return {
        ok: true,
        delegationId,
        mode: 'async',
        status: 'running',
        workspaceId: target.id,
        workspaceName: target.title,
        activeEntryId: linkedEntryId,
        message: `已向「${target.title}」发起后台只读调研委托（${delegationId}），完成后将自动沉淀成品并更新当前事项。`,
      };
    }

    return settlement;
  }

  async listDelegations() {
    const state = await this.#service.home.readAssistantState();
    return {
      ok: true,
      active: this.listActive(),
      recent: Array.isArray(state.recentDelegations) ? state.recentDelegations : [],
    };
  }

  async waitForIdle() {
    const pending = [...this.#activeRuns.values()].map((r) => r.settlement).filter(Boolean);
    if (pending.length > 0) {
      await Promise.allSettled(pending);
    }
  }

  async disposeAll() {
    const runs = [...this.#activeRuns.values()];
    for (const run of runs) {
      if (run.timer) {
        clearTimeout(run.timer);
        run.timer = null;
      }
      try { run.abortController.abort(new Error('plugin unloaded')); } catch { /* ignore */ }
      try { await run.activation?.dispose?.(); } catch { /* ignore */ }
      this.#activeRuns.delete(run.childId);
    }
    this.#guardedSessions.clear();
  }
}
