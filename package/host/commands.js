// /fleet-* 用户斜杠命令（v0.3.0：精简为初始化与全局概况只读命令）。
// 无参数命令不得声明空 input.hint（P0-BUNDLE 实测 normalizeDefinition 拒绝）。

import { initConfirmationText } from './templates.js';
import { FleetServiceError } from './service.js';

export function buildCommandDefinitions(service) {
  return [
    {
      definitionId: '@local/superagent-fleet',
      name: 'fleet-init',
      description: '初始化 Fleet 主目录（用户显式操作；--confirm 执行）',
      input: { hint: '[--confirm]' },
      recordInput: true,
      async handler({ rawInput }) {
        const flags = parseFlags(rawInput);
        if (!flags.confirm) {
          return ok(initConfirmationText({ controlDir: service.controlRoot })
            + '\n\n确认无误后追加 --confirm 执行初始化。');
        }
        try {
          const result = await service.initialize();
          return ok([
            'Fleet 主目录已就绪：',
            `  ${result.controlDir}`,
            '下一步：打开 Fleet 主界面即可直接发话跳转工作区或管理记忆。',
          ].join('\n'));
        } catch (error) {
          return err(formatServiceError(error));
        }
      },
    },
    {
      definitionId: '@local/superagent-fleet',
      name: 'fleet-status',
      description: '查看 Fleet 全局工作概况（只读）：活跃会话与各项目 .memory/NOW.md 摘要',
      recordInput: false,
      async handler() {
        try {
          const home = await service.panelHome();
          const lines = [];
          const active = home.activeSessions ?? [];
          lines.push(`活跃/近期会话（${active.length}）：`);
          for (const s of active.slice(0, 6)) {
            lines.push(`  - [${s.workspaceName}] ${s.title}（${s.runtime}）`);
          }
          const adopted = (home.projects ?? []).filter((p) => p.adopted);
          lines.push(`已接管工作区（${adopted.length}）：`);
          for (const p of adopted.slice(0, 8)) {
            const dirty = p.pulse?.dirtyCount ? `，${p.pulse.dirtyCount} 未提交` : '';
            const todoCount = p.nowDigest?.todoItems?.length ?? 0;
            const todoHint = todoCount > 0 ? `，${todoCount} 项待办` : '';
            lines.push(`  - ${p.title}${dirty}${todoHint}`);
          }
          return ok(lines.join('\n'));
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

function parseFlags(rawInput) {
  const flags = { confirm: false };
  for (const token of String(rawInput ?? '').split(/\s+/)) {
    if (token === '--confirm') flags.confirm = true;
  }
  return flags;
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
