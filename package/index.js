// Host 入口：Superagent Fleet v0.3.0（统一发射台、纯净跳转、全局工作记忆与目录型 Bot）。
// 保持零运行时依赖；不导出 Config schema（D-009）。

import { SuperagentFleetService } from './host/service.js';
import { SessionAdapter } from './host/sessions.js';
import { registerRoutes } from './host/routes.js';
import { registerCommands } from './host/commands.js';
import { registerTools } from './host/tools.js';
import { resolveLlm } from './host/llm-router.js';
import { createBotPreStepHandler } from './host/bot-mentions.js';
import { createScoutPreExecuteHandler } from './host/scout.js';
import { createUnifiedAgentStatusHandler } from './host/relay.js';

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

export function apply(ctx, config = {}) {
  const service = new SuperagentFleetService({
    controlRoot: config.controlRoot,
    workspaceRegistry: ctx.workspaceRegistry ?? null,
    sessions: new SessionAdapter(ctx),
    getSchedule: () => resolveScheduleService(ctx),
    getLlm: () => resolveLlm(ctx),
  });

  registerRoutes(ctx, service);
  registerCommands(ctx, service, { timezoneDefault: config.timezoneDefault });
  if (ctx.tools && typeof ctx.tools.register === 'function') {
    registerTools(ctx, service);
  }

  // @Bot 按需召唤拦截器 + Scout Mode 只读守卫与 Post-Turn Auto-Relay 统一监听。
  service.scout.ensureLoaded().catch(() => {});
  service.relay.ensureLoaded().catch(() => {});
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      service.scout.dispose();
      service.relay.dispose();
    });
  }
  if (typeof ctx.on === 'function') {
    ctx.effect(() => ctx.on('agent/pre-step', createBotPreStepHandler(service), { prepend: true }));
    ctx.effect(() => ctx.on('tools/pre-execute', createScoutPreExecuteHandler(service.scout), { prepend: true }));
    ctx.effect(() => ctx.on('agent/status', createUnifiedAgentStatusHandler(service)));
  }

  // 主工作区极简路由名录（仅对主工作区会话注入）+ 主理人活画像 ME.md（全会话按开关注入）。
  if (ctx.systemPrompt && (typeof ctx.systemPrompt.section === 'function' || typeof ctx.systemPrompt.context === 'function')) {
    service.refreshRouterDirectoryCache().catch(() => {});
    service.refreshMePromptCache().catch(() => {});
    const registerDirectory = typeof ctx.systemPrompt.context === 'function'
      ? ctx.systemPrompt.context.bind(ctx.systemPrompt)
      : ctx.systemPrompt.section.bind(ctx.systemPrompt);
    ctx.effect(() => registerDirectory({
      name: 'fleet-router-directory',
      order: 3140,
      text: (context) => service.readRouterDirectorySection(context),
    }));
    if (typeof ctx.systemPrompt.section === 'function') {
      ctx.effect(() => ctx.systemPrompt.section({
        name: 'fleet-commander-me',
        order: 3145,
        text: (context) => service.readCommanderMeSection(context),
      }));
    } else {
      ctx.effect(() => registerDirectory({
        name: 'fleet-commander-me',
        order: 3145,
        text: (context) => service.readCommanderMeSection(context),
      }));
    }
  }
}
