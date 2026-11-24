// /fleet-* 用户斜杠命令（阶段 2）。
// 契约来源：docs/MVP实现设计.md 第 2 节第 6 条、第 4 节阶段 2；
// docs/MVP开发蓝图.md 第 6.2 节（命令只调用同一 Host Service，授权动作仅限用户）。
// 命令运行在聊天上下文（有 agent.session）；handler 收到 { agent, rawInput }。
// 无参数命令不能声明空 input.hint（P0-BUNDLE 实测 normalizeDefinition 拒绝）。

import { initConfirmationText } from './templates.js';
import { FleetServiceError } from './service.js';

export function buildCommandDefinitions(service, { timezoneDefault = 'Asia/Shanghai' } = {}) {
  return [
    {
      definitionId: '@local/superagent-fleet',
      name: 'fleet-init',
      description: '初始化 Fleet 控制目录（用户显式操作；--confirm 执行，--timezone 可改 IANA 时区）',
      input: { hint: '[--confirm] [--timezone Asia/Shanghai]' },
      recordInput: true,
      async handler({ rawInput }) {
        const flags = parseFlags(rawInput);
        if (!flags.confirm) {
          return ok(initConfirmationText({ controlDir: service.controlRoot, timezone: flags.timezone ?? timezoneDefault })
            + '\n\n确认无误后追加 --confirm 执行初始化。');
        }
        if (flags.timezone !== undefined && flags.timezone !== '' && !flags.timezone.includes('/')) {
          return err(`非法 IANA 时区名：${flags.timezone}（示例：Asia/Shanghai）`);
        }
        try {
          const result = await service.initialize({ timezone: flags.timezone });
          return ok([
            '控制目录已创建：',
            `  ${result.controlDir}`,
            `任务编号日期时区已固定为：${result.timezone}`,
            '下一步：在 Fleet 面板登记项目工作区并创建任务。',
          ].join('\n'));
        } catch (error) {
          return err(formatServiceError(error));
        }
      },
    },
    {
      definitionId: '@local/superagent-fleet',
      name: 'fleet-handoff',
      description: '对当前会话绑定的 Fleet 任务发起手动两阶段交接（--freeze 冻结快照，--commit 确认执行）',
      input: { hint: '[--freeze] [--commit]' },
      recordInput: true,
      async handler({ rawInput, agent }) {
        const sessionId = agent?.session?.id ?? agent?.id;
        if (!sessionId) return err('当前上下文没有会话 ID，无法定位绑定的任务。');
        const flags = String(rawInput ?? '').split(/\s+/).filter(Boolean);
        try {
          const taskId = await findTaskBySession(service, sessionId);
          if (!taskId) {
            return err('当前会话未绑定任何进行中的 Fleet 任务。交接由 Fleet 主对话或面板任务页发起；在主对话里说「给这个任务换新会话」即可。');
          }
          if (flags.includes('--freeze')) {
            const receipt = await service.handoffFreeze({ taskId });
            return ok(`任务 ${taskId} 的准备快照已冻结（revision ${receipt.revision}）。\n在 Fleet 面板确认后执行交接 Commit。`);
          }
          if (flags.includes('--commit')) {
            const receipt = await service.handoffCommit({ taskId, userConfirmed: true });
            return ok(`任务 ${taskId} 交接完成（phase=${receipt.phase}）。\n旧会话在 Fleet 中已让位；请在新会话继续施工。`);
          }
          const result = await service.handoffPrepare({ taskId });
          return ok([
            `任务 ${taskId} 交接已发起（phase=${result.operation.phase}，prompt=${result.promptOutcome}）。`,
            '等待本会话更新 plan.md 并空闲后，执行 /fleet-handoff --freeze 冻结快照，',
            '再在 Fleet 面板确认执行 Commit（将创建新会话并转移派工所有权）。',
          ].join('\n'));
        } catch (error) {
          return err(formatServiceError(error));
        }
      },
    },
    {
      definitionId: '@local/superagent-fleet',
      name: 'fleet-status',
      description: '查看 Fleet 概况（只读，不建任务）：进行中/等你验收/待处理的任务与一句话进展',
      recordInput: false,
      async handler() {
        try {
          const overview = await service.listOverview();
          const lines = [];
          const fmt = (task) => `${task.taskId}（${task.title}）`;
          if (overview.groups.active.length > 0) {
            lines.push('进行中：');
            for (const task of overview.groups.active) lines.push(`  ${fmt(task)}`);
          } else {
            lines.push('进行中：无');
          }
          if (overview.groups.done.length > 0) {
            const awaiting = overview.groups.done.filter((task) => task.status === 'completed');
            if (awaiting.length > 0) {
              lines.push('等你验收：');
              for (const task of awaiting) lines.push(`  ${fmt(task)}`);
            }
          }
          if (overview.groups.pending.length > 0) {
            lines.push('待处理（草稿/已规划）：');
            for (const task of overview.groups.pending) lines.push(`  ${fmt(task)}`);
          }
          lines.push('查某件事的进展：直接问我「某某任务怎么样了」（会走 fleet_progress），或打开 Fleet 面板。');
          return ok(lines.join('\n'));
        } catch (error) {
          return err(formatServiceError(error));
        }
      },
    },
    {
      definitionId: '@local/superagent-fleet',
      name: 'fleet-done',
      description: '完成当前会话绑定的 Fleet 任务（要求会话空闲且 plan 含验证证据）',
      recordInput: false,
      async handler({ agent }) {
        const sessionId = agent?.session?.id ?? agent?.id;
        if (!sessionId) return err('当前上下文没有会话 ID，无法定位绑定的任务。');
        try {
          const taskId = await findTaskBySession(service, sessionId);
          if (!taskId) {
            return err('当前会话未绑定进行中的 Fleet 任务。结单请在 Fleet 主工作区的会话里说一声「完成了」，由主对话调用 fleet_finish；或在 Fleet 面板打开该任务操作。');
          }
          const receipt = await service.completeTask({ taskId });
          return ok(`任务 ${taskId} 已完成（revision ${receipt.revision}）。\n归档是单独操作，可在面板中对已完成任务执行。`);
        } catch (error) {
          return err(formatServiceError(error));
        }
      },
    },
  ];
}

export function registerCommands(ctx, service, options) {
  const definitions = buildCommandDefinitions(service, options);
  for (const definition of definitions) {
    ctx.effect(() => ctx.commands.register(definition));
  }
  return definitions;
}

// ---- 内部 ----

function parseFlags(rawInput) {
  const flags = { confirm: false, timezone: undefined };
  for (const token of String(rawInput ?? '').split(/\s+/)) {
    if (token === '--confirm') flags.confirm = true;
    else if (token === '--timezone=') flags.timezone = '';
    else if (token.startsWith('--timezone=')) flags.timezone = token.slice('--timezone='.length);
    else if (token === '--timezone') flags.timezone = ''; // 值由下一个 token 补充
    else if (flags.timezone === '' && token) flags.timezone = token;
  }
  return flags;
}

async function findTaskBySession(service, sessionId) {
  const overview = await service.listOverview();
  const all = [...overview.groups.pending, ...overview.groups.active, ...overview.groups.done];
  const match = all.find((task) => task.activeSessionId === sessionId && ['active', 'blocked', 'planned'].includes(task.status));
  return match?.taskId ?? null;
}

function formatServiceError(error) {
  if (error instanceof FleetServiceError || error?.code) {
    return `[${error.code}] ${error.message}`;
  }
  return `内部错误：${String(error?.message ?? error).slice(0, 300)}`;
}

function ok(text) {
  return { kind: 'success', text };
}

function err(text) {
  return { kind: 'error', text };
}
