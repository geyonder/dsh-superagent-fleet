// Host 入口：Superagent Fleet v0.3.0（统一发射台、纯净跳转、全局工作记忆与目录型 Bot）。
// 保持零运行时依赖；不导出 Config schema（D-009）。

import { SuperagentFleetService } from './host/service.js';
import { SessionAdapter } from './host/sessions.js';
import { registerRoutes } from './host/routes.js';
import { registerCommands } from './host/commands.js';
import { registerTools } from './host/tools.js';
import { resolveLlm } from './host/llm-router.js';
import { createBotPreStepHandler } from './host/bot-mentions.js';
import { resolveAuxiliaryModelService, resolveSessionSearchService } from './host/dsh-adapter.js';

export const name = 'dsh-superagent-fleet';
export const inject = ['commands', 'connection', 'tools', 'sessionController', 'workspaceRegistry', 'systemPrompt'];

// 宿主可选服务惰性读取（必须通过 ctx.reflect.get，不得硬加进 inject 或直接读 ctx.<name>）。
export function resolveScheduleService(ctx) {
  let schedule;
  try {
    schedule = typeof ctx.reflect?.get === 'function' ? ctx.reflect.get('schedule') : undefined;
  } catch {
    schedule = undefined;
  }
  return schedule && typeof schedule.create === 'function' ? schedule : null;
}

export function resolveSubagentsService(ctx) {
  let subagents;
  try {
    subagents = typeof ctx.reflect?.get === 'function' ? ctx.reflect.get('subagents') : undefined;
  } catch {
    subagents = undefined;
  }
  return subagents && typeof subagents.startActivation === 'function' ? subagents : null;
}

export function apply(ctx, config = {}) {
  const hasToolsGuard = Boolean(ctx.tools && typeof ctx.tools.guard === 'function');
  const service = new SuperagentFleetService({
    controlRoot: config.controlRoot,
    workspaceRegistry: ctx.workspaceRegistry ?? null,
    sessions: new SessionAdapter(ctx),
    getSchedule: () => resolveScheduleService(ctx),
    getLlm: () => resolveLlm(ctx),
    getSubagents: () => resolveSubagentsService(ctx),
    getAuxiliaryModel: () => resolveAuxiliaryModelService(ctx),
    getSessionSearch: () => resolveSessionSearchService(ctx),
    readonlyGuardInstalled: hasToolsGuard,
  });

  registerRoutes(ctx, service);
  registerCommands(ctx, service, { timezoneDefault: config.timezoneDefault });
  if (ctx.tools && typeof ctx.tools.register === 'function') {
    registerTools(ctx, service);
  }

  // 只读后台任务统一硬边界（跨项目只读委托 + 后台提前调研 + 内部摘要会话）：
  // DSH 0.4.0+ 单调 ctx.tools.guard（不可被审批策略或插件绕过）；未挂载时相关路径自动 fail-closed。
  if (hasToolsGuard) {
    ctx.effect(() => ctx.tools.guard((exec) => service.checkReadonlyDelegationToolCall(exec)));
  }

  // @Bot 按需召唤拦截器与空白会话默认模型预设（agent/created 为 serial 事件，内部已兜底不得抛错）。
  if (typeof ctx.on === 'function') {
    const botPreStep = createBotPreStepHandler(service);
    ctx.effect(() => ctx.on('agent/pre-step', async (payload, ...rest) => {
      service.touchUserActivity();
      return botPreStep(payload, ...rest);
    }, { prepend: true }));
    ctx.effect(() => ctx.on('agent/created', async (payload) => {
      await service.handleAgentCreated(payload);
    }));
  }

  // 主工作区极简路由名录（仅对主工作区会话注入，绝不污染其他工作区或个人助理会话）；
  // 个人助理主场工作区注入专属高密度简报上下文（fleet-assistant-briefing）。
  if (ctx.systemPrompt && (typeof ctx.systemPrompt.section === 'function' || typeof ctx.systemPrompt.context === 'function')) {
    service.refreshRouterDirectoryCache().catch(() => {});
    service.refreshAssistantBriefingCache().catch(() => {});
    const registerDirectory = typeof ctx.systemPrompt.context === 'function'
      ? ctx.systemPrompt.context.bind(ctx.systemPrompt)
      : ctx.systemPrompt.section.bind(ctx.systemPrompt);
    ctx.effect(() => registerDirectory({
      name: 'fleet-router-directory',
      order: 3140,
      text: (context) => service.readRouterDirectorySection(context),
    }));
    ctx.effect(() => registerDirectory({
      name: 'fleet-assistant-briefing',
      order: 3145,
      text: (context) => service.readAssistantBriefingSection(context),
    }));
  }

  // 启动时幂等为已初始化用户的 fleet-assistant 补挂 global-memory 多目录（未初始化用户静默跳过）。
  if (ctx.workspaceRegistry && typeof service.ensureAssistantWorkspaceIfInitialized === 'function') {
    service.ensureAssistantWorkspaceIfInitialized().catch(() => {});
  }

  // 启动个人助理后台静默做梦检查循环（内置 0-Token 闸门与 .unref()，卸载时清理）。
  service.startAssistantBackgroundLoop();
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      service.stopAssistantBackgroundLoop();
      service.disposeReadonlyDelegations().catch(() => {});
    });
  }
}
