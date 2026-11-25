// 共享任务分类（主动化 v1 A1，2026-11-21）。
// 契约来源：docs/主动化v1设计说明-A与B-2026-11-20.md 第 3.2 节：
// 「先统一分类，再增加入口」——主面板分组、收件箱、A2 计数必须复用同一套规则，
// 禁止再写一套只供收件箱使用的判断条件。
// 本模块是纯逻辑：输入任务 payload 与会话运行态，输出焦点信息与收件箱归类；
// 不访问文件系统、DSH 运行时或注册表。

// 收件箱三个稳定类别（设计 §3.3）。null 表示不属于任何收件箱类别。
export const INBOX_CATEGORIES = Object.freeze(['waiting-answer', 'awaiting-review', 'reminder-confirm']);

// 提醒远端清理结果仍然不明确、需要收件箱介入的状态（设计 §3.5）。
// scheduled/deleted 是明确结果，不进收件箱；'cancelled' 是 2026-11-21 之前的
// 存量标记（当时无法区分远端是否真删），按旧语义视为已处理，不追溯进收件箱。
export const SCHEDULE_STATES_PENDING_CLEANUP = Object.freeze(['unavailable', 'failed', 'unknown']);

// 幕僚长焦点台（D-018）：从既有状态派生"等用户拍板/待验收/需要处理"的焦点信息，
// 不新增模型配合、不改 schema：阻塞原因、waiting-user、交接中断即 blockerQuestion。
export function deriveFocus(payload, runtime) {
  const status = payload?.status;
  const op = payload?.operation;
  const opOpen = op && op.kind === 'handoff' && !['completed', 'cancelled'].includes(op.phase);
  const opFailed = op?.phase === 'failed';
  let kind = null; // 'waiting-decision' | 'needs-attention' | 'awaiting-review' | null
  let blockerQuestion = null;
  let nextActionSummary = null;
  if (status === 'blocked') {
    kind = 'waiting-decision';
    blockerQuestion = payload.lastError?.message ?? null;
    nextActionSummary = blockerQuestion ? `已阻塞：${blockerQuestion}` : '已阻塞，等你处理';
  } else if (status === 'active' && opFailed) {
    kind = 'needs-attention';
    blockerQuestion = op.lastError?.message ?? null;
    nextActionSummary = '交接中断：可恢复继续或取消回退';
  } else if (status === 'active' && opOpen) {
    kind = 'needs-attention';
    nextActionSummary = `交接进行中（${op.phase}）：可继续或取消`;
  } else if (status === 'active' && runtime?.runtime === 'waiting-user') {
    kind = 'waiting-decision';
    blockerQuestion = '会话在等待你的输入';
    nextActionSummary = '等待你在会话中回复拍板';
  } else if (status === 'active' && runtime?.runtime === 'running'
    && Array.isArray(runtime?.pendingInput) && runtime.pendingInput.length > 0) {
    // 阻塞式提问（2026-11-22 mypc 真机走查 W3 发现）：DSH rc.3 的提问工具在等待
    // 回答期间 runtime 仍是 running（问题挂在 pendingInput 上），旧判定只认
    // waiting-user，这类挂起在收件箱与面板三态里都不可见——正是 T-07 类场景。
    // 提问挂着 = 等用户拍板，与 waiting-user 同等对待。
    kind = 'waiting-decision';
    blockerQuestion = '执行会话提问等待你的回答';
    nextActionSummary = '执行会话已提问，等待你在会话中回答';
  } else if (status === 'active' && runtime?.runtime === 'idle' && (runtime?.queueLength ?? 0) === 0) {
    // worker 回合已结束（P0-1 回报环的三态面）：落「等你验收」而不是「正在处理」。
    kind = 'awaiting-review';
    nextActionSummary = '执行会话已空闲，等结果回报或验收';
  } else if (status === 'active' && ['stale', 'disconnected'].includes(runtime?.runtime)) {
    kind = 'needs-attention';
    blockerQuestion = '执行会话已断开';
    nextActionSummary = '执行会话已断开，需要处理';
  } else if (status === 'active') {
    nextActionSummary = runtime?.runtime === 'running'
      ? '模型执行中，稍后回来看结论'
      : '空闲中：可派发下一步或换干净新会话';
  } else if (status === 'completed') {
    kind = 'awaiting-review';
    nextActionSummary = '待验收：确认归档，或重开继续';
  } else if (status === 'planned') {
    nextActionSummary = '已规划：绑定会话后派发';
  } else if (status === 'draft') {
    nextActionSummary = '草稿：完善方案后绑定会话';
  } else if (status === 'archived') {
    nextActionSummary = '已归档';
  } else if (status === 'cancelled') {
    nextActionSummary = '已取消';
  }
  return { kind, blockerQuestion, nextActionSummary };
}

// 宿主结构化提问原文提取（设计 §3.3 第 1 类）：pendingInput 是运行态里唯一可能
// 携带问题原文的字段。只取真实存在的文本；提取不到返回 null，由调用方显示
// 通用文案——不得伪造问题。
const PENDING_INPUT_PLACEHOLDERS = new Set(['question', 'approval', 'other']);

export function structuredQuestionText(runtime) {
  const items = runtime?.pendingInput;
  if (!Array.isArray(items)) return null;
  for (const item of items) {
    // 占位标记防御（2026-11-22 mypc 实测）：rc.3 的阻塞式提问/审批里 pendingInput 是
    // 字面量 'question' / 'approval' / 'other'（类型标记而非原文），直接展示会伪造问题。
    // 跳过它，交由 extractQuestionFromSessionEvents 补全，或显示通用文案。
    if (typeof item === 'string' && PENDING_INPUT_PLACEHOLDERS.has(item.trim().toLowerCase())) continue;
    if (typeof item === 'string' && item.trim()) return truncateQuestion(item);
    // 形状防御：部分宿主版本可能给对象。只认带 text 字符串的形状，不猜其他。
    if (item !== null && typeof item === 'object' && typeof item.text === 'string' && item.text.trim()) {
      return truncateQuestion(item.text);
    }
  }
  return null;
}

function truncateQuestion(text) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  return flat.length > 200 ? `…${flat.slice(-199)}` : flat;
}

// 共享分类：同一份 payload + runtime，面板分组与收件箱都必须从这里拿结论。
// 返回 { focus, inboxCategory, inboxQuestion }：
// - inboxCategory：'waiting-answer' | 'awaiting-review' | 'reminder-confirm' | null
// - inboxQuestion：waiting-answer 时结构化问题原文，可能为 null（显示通用文案）
export function classifyTask(payload, runtime) {
  const focus = deriveFocus(payload, runtime);
  let inboxCategory = null;
  let inboxQuestion = null;
  const status = payload?.status;
  const kind = payload?.kind ?? 'execute';
  // 1. 等你回答：active + waiting-user，或阻塞式提问（running + pendingInput
  //    非空，2026-11-22 真机走查发现，见 deriveFocus 注释）（设计 §3.3 第 1 类）。
  //    blocked/断线/交接中断留在原异常分组，不混进收件箱这两类。
  const blockingAsk = runtime?.runtime === 'running'
    && Array.isArray(runtime?.pendingInput) && runtime.pendingInput.length > 0;
  if (status === 'active' && (runtime?.runtime === 'waiting-user' || blockingAsk)) {
    inboxCategory = 'waiting-answer';
    inboxQuestion = structuredQuestionText(runtime);
  } else if (status === 'active' && focus.kind === 'awaiting-review') {
    // 2. 等你验收：active + 执行会话 idle + 队列空 + 无未完成操作（即 focus 判定）。
    //    不要求 worker 已发送回报——回报只是附加证据（设计 §3.4）。
    //    例外：定时器仍在排程（scheduled）的提醒任务不算待验收——它还在等触发，
    //    没有可验收的结果；不排除的话每个未触发提醒都会灌进收件箱。定时器从未
    //    设置（scheduleState 空）或清理不明确的提醒仍会进入收件箱（后者归第 3 类）。
    if (!(kind === 'reminder' && payload.scheduleState === 'scheduled')) {
      inboxCategory = 'awaiting-review';
    }
  }
  // 3. 提醒待确认：远端定时器清理结果仍不明确（设计 §3.3 第 3 类）。与任务
  //    状态无关（已取消的提醒同样可能有远端残留），且优先级高于前两类。
  if (kind === 'reminder' && SCHEDULE_STATES_PENDING_CLEANUP.includes(payload?.scheduleState)) {
    inboxCategory = 'reminder-confirm';
    inboxQuestion = null;
  }
  return { focus, inboxCategory, inboxQuestion };
}
