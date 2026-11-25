// SuperagentFleetService 内部共享基础原语（供 service.js 与各子模块复用，避免循环依赖与逻辑重复）。
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MAX_BOT_FILE_CHARS = 8 * 1024;

export class FleetServiceError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = 'FleetServiceError';
    this.code = code;
  }
}

export async function atomicWriteAbs(targetPath, contents) {
  await mkdir(path.dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, contents, { flag: 'wx' });
    await rename(tempPath, targetPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

export async function readdirOrEmptyLocal(dir) {
  try {
    return await readdir(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function workspaceTitleMap(svc) {
  const map = new Map();
  try {
    for (const w of await svc.listDiscoveredWorkspaces()) {
      map.set(w.id, w.title || path.basename(w.path));
    }
  } catch { /* workspaceRegistry 不可用 */ }
  try {
    const registry = await svc.requireStore().readRegistry();
    for (const w of registry.workspaces ?? []) {
      if (!map.has(w.workspaceId)) map.set(w.workspaceId, path.basename(w.path));
    }
  } catch { /* registry 未初始化 */ }
  return map;
}

export function newRequestId() {
  return `req-${randomUUID()}`;
}

export function boundedError(error) {
  return {
    code: error?.code ?? 'PROMPT_ERROR',
    message: String(error?.message ?? error).slice(0, 400),
  };
}

export function sanitizeNoteInput(note) {
  if (typeof note !== 'string') return null;
  const cleaned = note
    .replace(/[\r\n]+/g, ' ')
    .replace(/(^|\s)#+\s*/g, '$1')
    .replace(/(^|\s)-\s+/g, '$1')
    .replace(/（待填）|（验证命令）|（待补充/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, 500) : null;
}

const PENDING_INPUT_PLACEHOLDERS = new Set(['question', 'approval', 'other']);

export function isBlockingPendingInput(runtime) {
  return runtime?.runtime === 'running'
    && Array.isArray(runtime?.pendingInput)
    && runtime.pendingInput.length > 0;
}

export function structuredQuestionText(runtime) {
  const pending = runtime?.pendingInput;
  if (!Array.isArray(pending) || pending.length === 0) return null;
  const parts = pending.map((item) => {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (!trimmed || PENDING_INPUT_PLACEHOLDERS.has(trimmed.toLowerCase())) return '';
      return trimmed;
    }
    if (item !== null && typeof item === 'object') {
      for (const key of ['question', 'message', 'text', 'prompt']) {
        if (typeof item?.[key] === 'string' && item[key].trim()) return item[key].trim();
      }
    }
    return '';
  }).filter(Boolean);
  if (parts.length === 0) return null;
  return parts.join('\n').slice(0, 1000);
}

// 从会话尾页事件中提取未结 ask_user_question / ask_user 或 approval/asked 的真实提问/审批文本（不编造，失败返回 null）。
export async function extractQuestionFromSessionEvents(sessions, sessionId) {
  if (!sessions || typeof sessions.events !== 'function' || !sessionId) return null;
  try {
    const res = await sessions.events({ sessionId, maxMessages: 30 });
    const records = Array.isArray(res?.records) ? res.records : [];
    if (records.length === 0) return null;
    const settledIds = new Set();
    const decidedApprovalIds = new Set();
    for (const r of records) {
      const ev = r?.event ?? r;
      if (ev?.type === 'tool/result') {
        const cid = ev.data?.message?.toolCallId ?? ev.data?.toolCallId ?? ev.data?.callId;
        if (typeof cid === 'string' && cid) settledIds.add(cid);
      } else if (ev?.type === 'approval/decided') {
        const aid = ev.data?.id;
        if (typeof aid === 'string' && aid) decidedApprovalIds.add(aid);
      }
    }
    const allHaveSeq = records.every((r) => typeof (r?.event ?? r)?.seq === 'number');
    const scanList = allHaveSeq
      ? records.slice().sort((a, b) => ((b?.event ?? b).seq) - ((a?.event ?? a).seq))
      : records.slice().reverse();
    for (const r of scanList) {
      const ev = r?.event ?? r;
      if (ev?.type === 'approval/asked') {
        const aid = ev.data?.id;
        if (typeof aid === 'string' && aid && decidedApprovalIds.has(aid)) continue;
        const toolName = typeof ev.data?.toolName === 'string' && ev.data.toolName ? ev.data.toolName : 'tool';
        const reason = typeof ev.data?.reason === 'string' ? ev.data.reason.replace(/\s+/g, ' ').trim() : '';
        const text = reason ? `【权限审批】工具 ${toolName}：${reason}` : `【权限审批】工具 ${toolName} 请求授权`;
        return text.length > 240 ? `${text.slice(0, 239)}…` : text;
      }
      if (ev?.type !== 'tool/call') continue;
      const name = ev.data?.name;
      if (name !== 'ask_user_question' && name !== 'ask_user') continue;
      const callId = ev.data?.callId;
      if (typeof callId === 'string' && callId && settledIds.has(callId)) continue;
      let args = ev.data?.arguments;
      if (typeof args === 'string') {
        try { args = JSON.parse(args); } catch { continue; }
      }
      if (!args || typeof args !== 'object') continue;
      const questions = Array.isArray(args.questions) ? args.questions : null;
      const texts = [];
      if (questions) {
        for (const q of questions) {
          if (typeof q?.question === 'string' && q.question.trim()) {
            texts.push(q.question.replace(/\s+/g, ' ').trim());
          }
        }
      } else if (typeof args.question === 'string' && args.question.trim()) {
        texts.push(args.question.replace(/\s+/g, ' ').trim());
      }
      if (texts.length === 0) continue;
      const joined = texts.join('；');
      return joined.length > 240 ? `${joined.slice(0, 239)}…` : joined;
    }
    return null;
  } catch {
    return null;
  }
}
