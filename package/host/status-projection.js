// STATUS.md 确定性重建（阶段 1）。
// 契约来源：docs/MVP开发蓝图.md 第 3.1 节（STATUS.md 是投影，不手写业务内容）。
// 输入：registry.json 的任务数组 + 可选运行时状态映射。
// 输出：完整 STATUS.md 文本。同一输入必得同一输出（时间戳由调用方注入）。

const GROUPS = [
  ['待处理', ['draft', 'planned']],
  ['活跃', ['active', 'blocked']],
  ['最近完成', ['completed']],
];

const RUNTIME_VALUES = ['idle', 'running', 'waiting-user', 'disconnected', 'stale', 'unknown'];

export function renderStatus(registry, options = {}) {
  const now = options.now ?? new Date().toISOString();
  const runtime = options.runtime ?? new Map(); // taskId -> {lifecycle, runtime, sessions, updatedAt}
  const timezone = registry.config?.timezone ?? 'unknown';

  const tasks = registry.tasks.map(({ taskId, revision, payload }) => ({
    taskId,
    revision,
    title: payload.title,
    status: payload.status,
    workspaceId: payload.workspaceId,
    updatedAt: payload.updatedAt,
    activeSessionId: payload.activeSessionId,
    archived: payload.status === 'archived' || payload.status === 'cancelled',
  }));

  const lines = [
    '# 当前状态',
    '',
    `- 重建时间：${now}`,
    `- 任务编号日期时区：${timezone}`,
    '- 本文件由插件自动重建；请勿手工编辑业务内容。',
    '',
  ];

  for (const [label, statuses] of GROUPS) {
    const inGroup = tasks
      .filter((t) => statuses.includes(t.status))
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    lines.push(`## ${label}（${inGroup.length}）`, '');
    if (inGroup.length === 0) {
      lines.push('（无）', '');
      continue;
    }
    lines.push('| 任务 | 标题 | 生命周期 | 运行时 | 会话 | 更新 |', '| --- | --- | --- | --- | --- | --- |');
    for (const t of inGroup) {
      const rt = runtime.get?.(t.taskId) ?? runtime[t.taskId] ?? {};
      const runtimeValue = RUNTIME_VALUES.includes(rt.runtime) ? rt.runtime : 'unknown';
      const session = t.activeSessionId ? `\`${t.activeSessionId}\`` : '—';
      lines.push(`| \`${t.taskId}\` | ${escapeCell(t.title)} | ${t.status} | ${runtimeValue} | ${session} | ${t.updatedAt} |`);
    }
    lines.push('');
  }

  const closed = tasks
    .filter((t) => t.archived)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  lines.push(`## 已结束（归档/取消，共 ${closed.length}；明细见 docs/archive/）`, '');
  if (closed.length === 0) {
    lines.push('（无）', '');
  } else {
    lines.push('| 任务 | 标题 | 状态 | 更新 |', '| --- | --- | --- | --- |');
    for (const t of closed.slice(0, 10)) {
      lines.push(`| \`${t.taskId}\` | ${escapeCell(t.title)} | ${t.status} | ${t.updatedAt} |`);
    }
    if (closed.length > 10) lines.push(`| … | 其余 ${closed.length - 10} 条见归档 | | |`);
    lines.push('');
  }
  return lines.join('\n');
}

function escapeCell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}
