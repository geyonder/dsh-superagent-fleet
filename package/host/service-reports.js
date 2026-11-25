// 完成回报环（P0-1）、归档终结事件（P0-C）与完成通知（P4-3）（从 service.js 拆出）。
import path from 'node:path';
import {
  boundedError,
  extractQuestionFromSessionEvents,
  isBlockingPendingInput,
  newRequestId,
  sanitizeNoteInput,
  structuredQuestionText,
  workspaceTitleMap,
} from './service-shared.js';

async function latestMainSession(svc, canonicalControlRoot) {
  const sessions = svc.requireSessions();
  const list = await sessions.list();
  return (Array.isArray(list) ? list : [])
    .filter((s) => typeof s?.cwd === 'string' && path.resolve(s.cwd) === canonicalControlRoot)
    .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))[0] ?? null;
}

async function targetMainSessionForTask(svc, payload, canonicalControlRoot) {
  const originId = payload?.originSessionId;
  if (typeof originId === 'string' && originId.length > 0 && svc.sessions) {
    try {
      const existing = await svc.sessions.get(originId);
      if (existing && typeof existing.cwd === 'string'
        && path.resolve(existing.cwd) === canonicalControlRoot) {
        return { sessionId: originId };
      }
    } catch { /* 会话已删或不可读：回退最近主会话 */ }
  }
  return latestMainSession(svc, canonicalControlRoot);
}

export async function emitTaskArchivedEvent(svc, taskId, conclusion, payload, canonicalControlRoot) {
  const target = await targetMainSessionForTask(svc, payload, canonicalControlRoot);
  if (!target?.sessionId) return;
  const brief = sanitizeNoteInput(conclusion) ?? '';
  const text = `[fleet] 任务 ${taskId} 已归档：本任务结束，丢弃其工作细节，只需记住结论：${brief.slice(0, 40)}。`;
  await svc.requireSessions().prompt({ sessionId: target.sessionId, requestId: `archived-${taskId}`, mode: 'queue', text });
}

export async function reportPendingInteraction(svc, interaction, { canonicalControlRoot } = {}) {
  try {
    if (!svc.sessions || !interaction) return;
    const target = await targetMainSessionForTask(svc, { originSessionId: interaction.originSessionId }, canonicalControlRoot);
    if (!target?.sessionId) return;
    const wsName = interaction.workspaceName ?? interaction.workspaceId ?? '工作区';
    let lines;
    if (interaction.kind === 'approval') {
      lines = [
        `【Fleet 回报】工作区「${wsName}」的任务 ${interaction.taskId}（${interaction.taskTitle}）申请执行权限（工具：${interaction.toolName}）。`,
        `申请理由：${interaction.reason || '（未提供理由）'}`,
        '你可以直接在主对话输入框上方的卡片点击「允许一次」或「拒绝」原地处理，无需切换工作区；若需去原会话核对细节，也可点「跳去回答」。',
      ];
    } else {
      const qs = Array.isArray(interaction.questions) ? interaction.questions : [];
      const summary = qs.map((q) => {
        const opts = Array.isArray(q.options) && q.options.length > 0
          ? `（选项：${q.options.map((o) => o.label).join(' / ')}）`
          : '';
        return `${q.question}${opts}`;
      }).join('；');
      lines = [
        `【Fleet 回报】工作区「${wsName}」的任务 ${interaction.taskId}（${interaction.taskTitle}）弹出提问卡在等你回答。`,
        summary ? `它的问题：${summary}` : '它正在等待你的选择或答复。',
        '你可以直接在主对话输入框上方的卡片选择答案或填写说明后提交，无需切换工作区；若需去原会话讨论，也可点「跳去回答」。',
      ];
    }
    await svc.sessions.prompt({
      sessionId: target.sessionId,
      requestId: newRequestId(),
      mode: 'queue',
      text: lines.join('\n').slice(0, 1000),
    });
    await svc.writeDispatchReceipt(newRequestId(), {
      kind: 'worker-interaction-report',
      interactionId: interaction.interactionId,
      taskId: interaction.taskId,
      interactionKind: interaction.kind,
      targetSessionId: target.sessionId,
      at: svc.now().toISOString(),
    });
  } catch { /* 回报失败静默 */ }
}

export async function reportWorkerTurnEnd(svc, entry, runtime, rt, { canonicalControlRoot, lastAssistantSummary }) {
  try {
    const target = await targetMainSessionForTask(svc, entry.payload, canonicalControlRoot);
    if (!target?.sessionId) return;
    const isWaiting = runtime === 'waiting-user' || runtime === 'waiting-blocking';
    const isBlocking = runtime === 'waiting-blocking';
    const summaryMax = isWaiting ? 800 : 400;
    const raw = await lastAssistantSummary(entry.payload.activeSessionId, { maxChars: summaryMax });
    const summary = raw ? await svc.redactText(raw) : null;
    const title = entry.payload.title;
    let head;
    if (isWaiting) {
      const workspaceNames = await workspaceTitleMap(svc);
      const wsName = workspaceNames.get(entry.payload.workspaceId) ?? entry.payload.workspaceId ?? '工作区';
      let question = structuredQuestionText(rt);
      if (!question && svc.sessions) {
        question = await extractQuestionFromSessionEvents(svc.sessions, entry.payload.activeSessionId);
      }
      const redactedQuestion = question ? await svc.redactText(question) : null;
      const duplicated = redactedQuestion !== null && summary !== null
        && redactedQuestion.includes(summary.slice(0, 80));
      if (isBlocking) {
        const lines = [`【Fleet 回报】工作区「${wsName}」的任务 ${entry.taskId}（${title}）弹出交互卡片在等你回答。`];
        if (redactedQuestion) lines.push(`它的问题：${redactedQuestion}`);
        else if (summary) lines.push(`它最后说：${summary}`);
        else lines.push('它最后说：（无输出）');
        if (redactedQuestion && summary && !duplicated) lines.push(`它最后说：${summary}`);
        lines.push(`这是执行会话内的交互卡片（提问卡/审批卡），无法用 fleet_steer 直接提交；请把问题转告用户，并提示点击输入框上方的「跳去回答」按钮（或 Fleet 面板收件箱「跳去会话」）前往工作区「${wsName}」作答。不要在问题未答时结单。`);
        head = lines.join('\n');
      } else {
        const lines = [`【Fleet 回报】任务 ${entry.taskId}（${title}）的执行会话在等你回答。`];
        if (redactedQuestion) lines.push(`它的问题：${redactedQuestion}`);
        if (summary && !duplicated) lines.push(`它最后说：${summary}`);
        if (!redactedQuestion && !summary) lines.push('它最后说：（无输出）');
        lines.push(`请把问题转告用户；简短答复可用 fleet_steer 传回执行会话，复杂讨论可提示点击「跳去回答」前往工作区「${wsName}」。不要在问题未答时结单。`);
        head = lines.join('\n');
      }
    } else {
      head = [
        `【Fleet 回报】任务 ${entry.taskId}（${title}）的执行会话已结束这一回合。它最后说：${summary ?? '（无输出）'}。`,
        '已是结果：查询类直接 fleet_finish（自动归档）；执行类先转告用户、经确认再 fleet_finish。未完成：转告现状、或用 fleet_steer 继续派发下一步。',
      ].join('\n');
    }
    await svc.sessions.prompt({
      sessionId: target.sessionId,
      requestId: newRequestId(),
      mode: 'queue',
      text: head.slice(0, 1000),
    });
    await svc.writeDispatchReceipt(newRequestId(), {
      kind: 'worker-turn-end-report',
      taskId: entry.taskId,
      runtime,
      targetSessionId: target.sessionId,
      at: svc.now().toISOString(),
    });
  } catch {
    // 回报失败静默：面板三状态（等你验收/等你决定）与 fleet_progress 仍是兜底可见面。
  }
}

export async function notifyTaskDone(svc, taskId, { canonicalControlRoot, readPlanSafe }) {
  try {
    const settings = await svc.home.readSettings();
    if (settings.notifyOnDone !== true) return;
    if ((settings.notifiedTasks ?? []).includes(taskId)) return;
    const entry = await svc.requireStore().getTask(taskId);
    if (!entry || entry.payload.status !== 'completed') return;
    const target = await targetMainSessionForTask(svc, entry.payload, canonicalControlRoot);
    if (!target?.sessionId) return;
    const plan = await readPlanSafe(entry.payload);
    const conclusionMatch = plan?.text != null
      ? /## 结论[^\n]*\n\n?([^\n]+)/.exec(plan.text) : null;
    const text = [
      `【Fleet 验收提醒】任务 ${taskId}（${entry.payload.title}）已完成，等你验收。`,
      conclusionMatch ? `结论：${conclusionMatch[1].trim().slice(0, 120)}` : '结论：见任务 plan.md 的「验证证据」小节。',
      '请在 Fleet 面板核对后归档，或说一声「重开」继续。',
    ].join('\n');
    const requestId = newRequestId();
    await svc.sessions.prompt({ sessionId: target.sessionId, requestId, mode: 'queue', text });
    settings.notifiedTasks = [taskId, ...(settings.notifiedTasks ?? [])].slice(0, 200);
    await svc.home.writeSettings(settings);
  } catch (error) {
    try {
      await svc.writeDispatchReceipt(`notify-${taskId}`, {
        kind: 'notify-done-failed', taskId, error: boundedError(error),
        at: svc.now().toISOString(),
      });
    } catch { /* 留痕也失败则放弃 */ }
  }
}

export async function sweepWorkerReports(svc, {
  workerRuntime,
  canonicalControlRoot,
  lastAssistantSummary,
  clearFastSweep,
  pokeInboxCache,
  isRecentDispatch,
}) {
  if (!svc.sessions) return;
  let openTasks;
  try {
    const registry = await svc.requireStore().readRegistry();
    openTasks = registry.tasks.filter((t) => ['active', 'blocked', 'planned'].includes(t.payload.status)
      && t.payload.activeSessionId);
  } catch {
    return;
  }
  const seen = new Set();
  let anyBusy = false;
  for (const entry of openTasks) {
    seen.add(entry.taskId);
    const sessionId = entry.payload.activeSessionId;
    let rt = null;
    try {
      rt = await svc.sessions.runtimeOf(sessionId);
    } catch { rt = null; }
    const runtime = rt?.runtime ?? 'unknown';
    const queueLength = rt?.queueLength ?? 0;
    const hasHeldInteraction = Boolean(svc.hasPendingInteractionForTask?.(entry.taskId));
    const blockingAsk = hasHeldInteraction || isBlockingPendingInput(rt);
    const observed = blockingAsk
      ? 'waiting-blocking'
      : runtime === 'idle' && queueLength > 0
        ? 'queued'
        : runtime;
    if (observed === 'running' || observed === 'queued') anyBusy = true;
    const prev = workerRuntime.get(entry.taskId);
    workerRuntime.set(entry.taskId, { runtime: observed, at: Date.now() });
    if (hasHeldInteraction) continue;
    if (prev === undefined) {
      const updatedAtMs = Date.parse(entry.payload.updatedAt ?? '');
      const ageMs = Number.isFinite(updatedAtMs) ? (svc.now().getTime() - updatedAtMs) : Infinity;
      const recentlyUpdated = ageMs < 15 * 60_000;
      if (recentlyUpdated && observed === 'idle' && typeof isRecentDispatch === 'function' && isRecentDispatch(entry.taskId)) {
        // 刚派发后数秒内会话可能尚未进入 running（瞬态 idle）；若此时无任何输出，跳过误报。
        const summary = await lastAssistantSummary(sessionId, { maxChars: 80 }).catch(() => null);
        if (!summary) {
          workerRuntime.delete(entry.taskId);
          continue;
        }
      }
      if (recentlyUpdated && (observed === 'idle' || observed === 'waiting-user' || observed === 'waiting-blocking')) {
        await reportWorkerTurnEnd(svc, entry, observed, rt, { canonicalControlRoot, lastAssistantSummary });
      }
      continue;
    }
    const turnedIdle = observed === 'idle' && prev.runtime !== 'idle';
    const turnedWaiting = (observed === 'waiting-user' || observed === 'waiting-blocking')
      && prev.runtime !== 'waiting-user'
      && prev.runtime !== 'waiting-blocking';
    if (turnedIdle || turnedWaiting) {
      await reportWorkerTurnEnd(svc, entry, turnedWaiting ? observed : 'idle', rt, { canonicalControlRoot, lastAssistantSummary });
    }
  }
  for (const taskId of [...workerRuntime.keys()]) {
    if (!seen.has(taskId)) workerRuntime.delete(taskId);
  }
  if (!anyBusy) clearFastSweep();
  await pokeInboxCache();
}
