// 先遣只读探路（Scout Mode, v0.5.0）：
// - 后台只读探路 + 精确白名单 tools/pre-execute 拦截（审批前零弹窗）
// - fleet_git_inspect 只读 Git 查询与 fleet_scout_report 结构化呈批卡 + concludeTurn() 停机
// - 批准后在同一 sessionId 原地热缓存转正开干；重启时自动收敛孤儿 scouting 记录

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { atomicWriteAbs, FleetServiceError, newRequestId } from './service-shared.js';

const execFileAsync = promisify(execFile);

export const SCOUT_MAX_STEPS = 12;
export const SCOUT_MAX_CONSECUTIVE_DENIES = 3;
export const SCOUT_TIMEOUT_MS = 180_000;
export const SCOUT_MAX_STORED_RUNS = 40;

// 核验 DSH 0.2.2-rc.5 真实内置工具名后的精确只读白名单
export const SCOUT_ALLOWED_TOOLS = new Set([
  'read',
  'read_image',
  'glob',
  'grep',
  'working_directory',
  'session_search',
  'session_trace',
  'session_event_read',
  'session_event_search',
  'session_event_trace',
  'web_search',
  'web_fetch',
  'skill',
  // Fleet 只读/探路工具
  'fleet_git_inspect',
  'fleet_scout_report',
  'fleet_panorama',
  'fleet_workspaces',
  'fleet_memory',
  'fleet_bot_read',
  'fleet_bots',
  'fleet_pulse',
]);

function trimString(value, max = 4000) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

function normalizeStringList(list, maxItems = 12, maxLen = 400) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const text = trimString(item, maxLen);
    if (text) out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeOptions(options) {
  if (!Array.isArray(options)) return [];
  const out = [];
  for (let i = 0; i < options.length && out.length < 5; i += 1) {
    const raw = options[i];
    if (typeof raw === 'string') {
      const title = trimString(raw, 160);
      if (title) {
        out.push({
          id: `opt-${out.length + 1}`,
          title,
          description: '',
          recommended: out.length === 0,
          prompt: '',
        });
      }
      continue;
    }
    if (!raw || typeof raw !== 'object') continue;
    const title = trimString(raw.title ?? raw.label ?? raw.name, 160);
    if (!title) continue;
    out.push({
      id: trimString(raw.id, 48) || `opt-${out.length + 1}`,
      title,
      description: trimString(raw.description ?? raw.detail, 600),
      recommended: raw.recommended === true,
      prompt: trimString(raw.prompt ?? raw.instruction, 1000),
    });
  }
  return out;
}

export function normalizeScoutReport(input = {}) {
  const summary = trimString(input?.summary, 2000);
  if (!summary) {
    throw new FleetServiceError('INVALID_INPUT', 'summary is required for fleet_scout_report');
  }
  const findings = normalizeStringList(input?.findings, 12, 500);
  const files = normalizeStringList(input?.files, 20, 300);
  const options = normalizeOptions(input?.options);
  const recommendedAction = trimString(input?.recommendedAction ?? input?.recommended_action, 1000);
  const risks = normalizeStringList(input?.risks, 8, 400);
  return {
    summary,
    findings,
    files,
    options,
    recommendedAction,
    risks,
  };
}

export function buildScoutPrompt({ goal, workspaceName = '' } = {}) {
  const cleanGoal = trimString(goal, 4000);
  const targetLabel = trimString(workspaceName, 120);
  return [
    `[Scout Mode｜先遣只读探路]${targetLabel ? ` 目标工作区：${targetLabel}` : ''}`,
    `任务目标：${cleanGoal}`,
    '',
    '执行约束（严格遵守）：',
    '1. 当前处于只读探路阶段，禁止修改任何文件、禁止执行 Shell 命令、禁止调用 ask_user_question 向用户阻塞提问。',
    '2. 请优先使用 read / glob / grep / fleet_git_inspect 等只读工具，在 10 步内快速摸清现状、定位关键文件与潜在风险。',
    '3. 若存在需要用户拍板的分歧，请将其拆为 2–3 个清晰备选方案（options）并标明推荐项。',
    '4. 调研完毕后必须调用 fleet_scout_report 提交结构化呈批卡，调用后本轮将自动停机等待主理人在主控台一键批准；批准后会在本会话热上下文中直接开干。',
  ].join('\n');
}

export function buildScoutApprovalPrompt({ run, option = null, extraInstruction = '' } = {}) {
  const lines = ['[Scout 已批准｜原地转正执行] 只读锁已解除，请基于刚才的探路上下文直接开始实施：'];
  if (option) {
    lines.push(`采纳方案：${option.title}${option.description ? `（${option.description}）` : ''}`);
    if (option.prompt) {
      lines.push(`方案执行指令：${option.prompt}`);
    }
  } else if (run?.report?.recommendedAction) {
    lines.push(`采纳推荐行动：${run.report.recommendedAction}`);
  }
  const extra = trimString(extraInstruction, 2000);
  if (extra) {
    lines.push(`主理人补充要求：${extra}`);
  }
  lines.push('请直接推进实现并验证结果，完成后简要汇报改动与验证情况。');
  return lines.join('\n');
}

export async function runFleetGitInspect({ cwd, subcommand, target = '', limit = 10 } = {}) {
  if (typeof cwd !== 'string' || !cwd.trim()) {
    throw new FleetServiceError('INVALID_INPUT', 'cwd is required for fleet_git_inspect');
  }
  const sub = typeof subcommand === 'string' ? subcommand.trim().toLowerCase() : '';
  if (!['status', 'log', 'diff'].includes(sub)) {
    throw new FleetServiceError('INVALID_INPUT', 'subcommand must be one of: status, log, diff');
  }
  let gitArgs;
  if (sub === 'status') {
    gitArgs = ['status', '--short', '--branch'];
  } else if (sub === 'log') {
    const n = Number.isFinite(Number(limit)) ? Math.min(Math.max(Math.trunc(Number(limit)), 1), 30) : 10;
    gitArgs = ['log', '-n', String(n), '--oneline', '--decorate'];
  } else {
    const cleanTarget = typeof target === 'string' ? target.trim() : '';
    if (cleanTarget) {
      if (cleanTarget.startsWith('-') || path.isAbsolute(cleanTarget) || cleanTarget.includes('..')) {
        throw new FleetServiceError('INVALID_INPUT', 'diff target must be a safe relative path without leading dash or ..');
      }
      gitArgs = ['diff', '--', cleanTarget];
    } else {
      gitArgs = ['diff', '--stat'];
    }
  }

  try {
    const { stdout, stderr } = await execFileAsync('git', gitArgs, {
      cwd,
      env: { ...process.env, LC_ALL: 'C' },
      timeout: 10_000,
      maxBuffer: 512 * 1024,
      windowsHide: true,
    });
    const text = String(stdout ?? '').slice(0, 12 * 1024);
    const truncated = String(stdout ?? '').length > 12 * 1024;
    return {
      ok: true,
      subcommand: sub,
      cwd,
      output: text,
      truncated,
      ...(stderr && stderr.trim() ? { stderr: stderr.trim().slice(0, 1000) } : {}),
    };
  } catch (err) {
    const msg = String(err?.stderr || err?.message || err).trim().slice(0, 1000);
    return {
      ok: false,
      subcommand: sub,
      cwd,
      error: msg || 'git command failed',
    };
  }
}

export class ScoutManager {
  #filePath;
  #now;
  #maxSteps;
  #maxConsecutiveDenies;
  #timeoutMs;
  #loadPromise = null;
  #runs = [];
  #byId = new Map();
  #bySessionId = new Map();
  #timers = new Map();

  constructor({
    controlRoot,
    now = () => new Date(),
    maxSteps = SCOUT_MAX_STEPS,
    maxConsecutiveDenies = SCOUT_MAX_CONSECUTIVE_DENIES,
    timeoutMs = SCOUT_TIMEOUT_MS,
  }) {
    this.#filePath = path.join(controlRoot, '.fleet', 'scout-runs.json');
    this.#now = now;
    this.#maxSteps = maxSteps;
    this.#maxConsecutiveDenies = maxConsecutiveDenies;
    this.#timeoutMs = timeoutMs;
  }

  async ensureLoaded() {
    if (!this.#loadPromise) {
      this.#loadPromise = (async () => {
        try {
          const raw = await readFile(this.#filePath, 'utf8');
          const parsed = JSON.parse(raw);
          const list = Array.isArray(parsed?.runs) ? parsed.runs : [];
          let mutated = false;
          const nowIso = this.#now().toISOString();
          for (const item of list) {
            if (!item || typeof item !== 'object' || !item.id || !item.sessionId) continue;
            const copy = { ...item };
            // 启动时自动清理上次宿主重启遗留的孤儿 scouting 记录，避免永久锁死会话
            if (copy.status === 'scouting') {
              copy.status = 'timeout';
              copy.updatedAt = nowIso;
              copy.completedAt = nowIso;
              copy.errorMessage = copy.errorMessage || 'Host restarted while scouting was in progress';
              mutated = true;
            }
            this.#runs.push(copy);
            this.#byId.set(copy.id, copy);
            this.#bySessionId.set(copy.sessionId, copy);
          }
          if (mutated) {
            await this.#persist();
          }
        } catch {
          // 文件不存在或损坏时从空开始
        }
      })();
    }
    return this.#loadPromise;
  }

  async #persist() {
    if (this.#runs.length > SCOUT_MAX_STORED_RUNS) {
      const removed = this.#runs.splice(SCOUT_MAX_STORED_RUNS);
      for (const item of removed) {
        this.#byId.delete(item.id);
        if (this.#bySessionId.get(item.sessionId)?.id === item.id) {
          this.#bySessionId.delete(item.sessionId);
        }
      }
    }
    await atomicWriteAbs(
      this.#filePath,
      JSON.stringify({ version: 1, updatedAt: this.#now().toISOString(), runs: this.#runs }, null, 2) + '\n',
    );
  }

  #clearTimer(sessionId) {
    const timer = this.#timers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.#timers.delete(sessionId);
    }
  }

  #armTimeout(run) {
    this.#clearTimer(run.sessionId);
    if (!Number.isFinite(this.#timeoutMs) || this.#timeoutMs <= 0) return;
    const timer = setTimeout(() => {
      this.#timers.delete(run.sessionId);
      if (run.status !== 'scouting') return;
      const nowIso = this.#now().toISOString();
      run.status = 'timeout';
      run.updatedAt = nowIso;
      run.completedAt = nowIso;
      run.errorMessage = `Scouting exceeded timeout (${Math.round(this.#timeoutMs / 1000)}s)`;
      this.#persist().catch(() => {});
    }, this.#timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    this.#timers.set(run.sessionId, timer);
  }

  dispose() {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }

  isScouting(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return false;
    const run = this.#bySessionId.get(sessionId);
    return Boolean(run && run.status === 'scouting');
  }

  getBySessionId(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return null;
    const run = this.#bySessionId.get(sessionId);
    return run ? structuredClone(run) : null;
  }

  getById(runId) {
    if (typeof runId !== 'string' || !runId) return null;
    const run = this.#byId.get(runId);
    return run ? structuredClone(run) : null;
  }

  async listRuns({ includeClosed = false } = {}) {
    await this.ensureLoaded();
    const list = includeClosed
      ? this.#runs
      : this.#runs.filter((r) => r.status === 'scouting' || r.status === 'ready' || r.status === 'timeout' || r.status === 'error');
    return list.map((r) => structuredClone(r));
  }

  async startRun({
    sessionId,
    workspaceId,
    workspaceName,
    workspacePath,
    isSandbox = false,
    goal,
  }) {
    await this.ensureLoaded();
    const nowIso = this.#now().toISOString();
    const run = {
      id: `scout_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      sessionId,
      workspaceId,
      workspaceName: trimString(workspaceName, 120) || workspaceId,
      workspacePath: trimString(workspacePath, 1024),
      isSandbox: Boolean(isSandbox),
      goal: trimString(goal, 2000),
      status: 'scouting',
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
      stepCount: 0,
      consecutiveDenies: 0,
      deniedTools: [],
      report: null,
      approvedOptionId: null,
      errorMessage: null,
    };
    this.#runs.unshift(run);
    this.#byId.set(run.id, run);
    this.#bySessionId.set(run.sessionId, run);
    this.#armTimeout(run);
    await this.#persist();
    return structuredClone(run);
  }

  evaluateToolCall(sessionId, toolName, args) {
    if (typeof sessionId !== 'string' || !sessionId) return { kind: 'allow' };
    const run = this.#bySessionId.get(sessionId);
    if (!run || run.status !== 'scouting') return { kind: 'allow' };

    // 呈批工具永远放行，确保探路随时能优雅收尾
    if (toolName === 'fleet_scout_report') {
      return { kind: 'allow' };
    }

    const isAllowed = SCOUT_ALLOWED_TOOLS.has(toolName)
      || (toolName === 'str_replace_editor' && args && typeof args === 'object' && args.command === 'view');

    if (!isAllowed) {
      run.consecutiveDenies += 1;
      run.updatedAt = this.#now().toISOString();
      if (run.deniedTools.length < 20) {
        run.deniedTools.push(toolName);
      }
      const forceWrapUp = run.consecutiveDenies >= this.#maxConsecutiveDenies
        ? ' 已连续多次触发只读拦截，请停止尝试修改或执行命令，立即调用 fleet_scout_report 提交当前探路结果。'
        : '';
      const reason = toolName === 'ask_user_question'
        ? `当前处于先遣只读探路模式（Scout Mode），禁止向用户阻塞提问。请根据已有信息拆分 2–3 个清晰备选方案，直接调用 fleet_scout_report 提交呈批卡。${forceWrapUp}`
        : `当前处于先遣只读探路模式（Scout Mode），禁止调用写盘或执行类工具 "${toolName}"。请仅使用只读工具（read/glob/grep/fleet_git_inspect）完成调研，然后调用 fleet_scout_report 提交呈批卡。${forceWrapUp}`;
      return {
        kind: 'deny',
        reason,
        info: { name: 'FleetScoutReadOnlyError', code: 'SCOUT_READ_ONLY_DENIED' },
      };
    }

    if (run.stepCount >= this.#maxSteps) {
      run.consecutiveDenies += 1;
      run.updatedAt = this.#now().toISOString();
      return {
        kind: 'deny',
        reason: `探路已达到 ${this.#maxSteps} 步只读上限，请立即调用 fleet_scout_report 汇总当前发现与建议方案并结束本轮探路。`,
        info: { name: 'FleetScoutStepLimitError', code: 'SCOUT_STEP_LIMIT_REACHED' },
      };
    }

    run.stepCount += 1;
    run.consecutiveDenies = 0;
    run.updatedAt = this.#now().toISOString();
    return { kind: 'allow' };
  }

  async submitReport({ sessionId, reportInput }) {
    await this.ensureLoaded();
    const run = this.#bySessionId.get(sessionId);
    if (!run) {
      throw new FleetServiceError('SCOUT_NOT_FOUND', `No active scout run for session: ${sessionId}`);
    }
    const report = normalizeScoutReport(reportInput);
    const nowIso = this.#now().toISOString();
    run.report = report;
    run.status = 'ready';
    run.updatedAt = nowIso;
    run.completedAt = nowIso;
    run.errorMessage = null;
    this.#clearTimer(sessionId);
    await this.#persist();
    return structuredClone(run);
  }

  async finalizeOnIdle({ sessionId, fallbackSummary = '' } = {}) {
    await this.ensureLoaded();
    const run = this.#bySessionId.get(sessionId);
    if (!run || run.status !== 'scouting') return null;
    const nowIso = this.#now().toISOString();
    const cleanSummary = trimString(fallbackSummary, 2000);
    if (cleanSummary) {
      run.report = {
        summary: cleanSummary,
        findings: [],
        files: [],
        options: [],
        recommendedAction: '',
        risks: [],
      };
      run.status = 'ready';
      run.errorMessage = null;
    } else {
      run.status = 'error';
      run.errorMessage = 'Scout session went idle without submitting a report';
    }
    run.updatedAt = nowIso;
    run.completedAt = nowIso;
    this.#clearTimer(sessionId);
    await this.#persist();
    return structuredClone(run);
  }

  async markApproved({ runId, optionId = null } = {}) {
    await this.ensureLoaded();
    const run = this.#byId.get(runId);
    if (!run) {
      throw new FleetServiceError('SCOUT_NOT_FOUND', `Scout run not found: ${runId}`);
    }
    if (run.status === 'dismissed') {
      throw new FleetServiceError('SCOUT_ALREADY_CLOSED', 'Scout run was already dismissed');
    }
    if (run.status === 'approved') {
      throw new FleetServiceError('SCOUT_ALREADY_APPROVED', 'Scout run was already approved');
    }
    const nowIso = this.#now().toISOString();
    run.status = 'approved';
    run.approvedOptionId = trimString(optionId, 48) || null;
    run.updatedAt = nowIso;
    if (!run.completedAt) run.completedAt = nowIso;
    this.#clearTimer(run.sessionId);
    await this.#persist();
    return structuredClone(run);
  }

  async dismissRun({ runId } = {}) {
    await this.ensureLoaded();
    const run = this.#byId.get(runId);
    if (!run) {
      throw new FleetServiceError('SCOUT_NOT_FOUND', `Scout run not found: ${runId}`);
    }
    const nowIso = this.#now().toISOString();
    run.status = 'dismissed';
    run.updatedAt = nowIso;
    if (!run.completedAt) run.completedAt = nowIso;
    this.#clearTimer(run.sessionId);
    await this.#persist();
    return structuredClone(run);
  }
}

export function createScoutPreExecuteHandler(scoutManager) {
  return async function scoutPreExecute(exec, next) {
    const sessionId = exec?.agent?.id;
    if (!sessionId || !scoutManager.isScouting(sessionId)) {
      return next();
    }
    const decision = scoutManager.evaluateToolCall(sessionId, exec.name, exec.arguments);
    if (decision.kind === 'deny') {
      return decision;
    }
    return next();
  };
}

export function createScoutAgentStatusHandler(service) {
  const wasRunning = new Set();
  return function onAgentStatus({ agent, status } = {}) {
    const sessionId = agent?.id;
    if (typeof sessionId !== 'string' || !sessionId) return;
    if (status === 'running') {
      wasRunning.add(sessionId);
      return;
    }
    if (status === 'idle' && wasRunning.has(sessionId)) {
      wasRunning.delete(sessionId);
      if (service.isScoutSession(sessionId)) {
        service.finalizeScoutOnIdle(sessionId).catch(() => {});
      }
    }
  };
}

export function buildApprovalRequestId() {
  return newRequestId();
}
