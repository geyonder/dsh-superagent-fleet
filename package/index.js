// Host 入口（阶段 2 起：正式业务包）。
// 契约来源：docs/MVP开发蓝图.md 第 6 节架构与 6.2 节操作表；
// docs/MVP实现设计.md 第 4 节阶段 2。装配顺序：Service → HTTP 路由 →
// 斜杠命令 → 模型工具。全部业务校验在 SuperagentFleetService 内完成。
// 保持零运行时依赖；不导出 Config schema（P0 决策），控制目录路径经
// config.controlRoot 覆盖，默认 ~/superagent-fleet（旧目录自动迁移）。

import { SuperagentFleetService } from './host/service.js';
import { SessionAdapter } from './host/sessions.js';
import { registerRoutes } from './host/routes.js';
import { registerCommands } from './host/commands.js';
import { registerTools } from './host/tools.js';

export const name = '@local/superagent-fleet';
// workspaceRegistry（DSH 工作区登记）已核验：create/get/list/resolveByPath
// （@deepseek-ai/dsh-workspace lib/types/index.d.ts:162-241）。插件经 cordis inject 拿到同一实例。
// systemPrompt（A2，主动化 v1 §4.3）：宿主核心装配服务，与内置插件 dsh-tool-jobs/
// dsh-tool-workflow 同款 inject 声明；任何能运行 Agent 的宿主必然装配它。
export const inject = ['commands', 'connection', 'tools', 'sessionController', 'workspaceRegistry', 'systemPrompt'];

// 宿主服务的安全读取（mypc 联调 2026-11-20 发现的缺陷，评审问题清单3 Q6）：
// cordis 规定未在 inject 声明的服务，经 ctx.<name> 属性访问直接抛
// "cannot get property ... without inject"（@deepseek-ai/cordis lib/index.js
// ReflectService.handler）；而把 'schedule' 硬加进 inject，宿主缺该服务时整个
// 插件不激活（dsh-doc references/practices.md）。两不可取。正解是
// ctx.reflect.get(name)：无 inject 要求，服务缺失返回 undefined 不抛错
// （同文件 ReflectService.get，"Read a service from the store without the
// inject requirement"）。导出以便回归测试模拟 cordis 代理行为。
export function resolveScheduleService(ctx) {
  let schedule;
  try {
    schedule = typeof ctx.reflect?.get === 'function' ? ctx.reflect.get('schedule') : undefined;
  } catch {
    schedule = undefined; // 极端宿主无 reflect 或读取异常：按「服务不可用」处理
  }
  return schedule && typeof schedule.create === 'function' ? schedule : null;
}

export function apply(ctx, config = {}) {
  const service = new SuperagentFleetService({
    controlRoot: config.controlRoot,
    // DSH 工作区直接读取；测试或旧版宿主缺省时为 null，回退旧登记表。
    workspaceRegistry: ctx.workspaceRegistry ?? null,
    sessions: new SessionAdapter(ctx),
    // 三档模型预设（D-019）：Tier-1 秘书路由 / Tier-2 立项写方案 / Tier-3 工程执行。
    // 留空 = 沿用 DSH 原生模型选择；预设在会话创建时锁定，不自动切换运行中的会话（D-006）。
    tierPresets: { 1: config.tier1Preset, 2: config.tier2Preset, 3: config.tier3Preset },
    // P0-A（2026-11-20）：DSH schedule 服务的惰性 thunk（现取不缓存）；宿主未装配时
    // 返回 null，提醒派发走「unavailable」诚实降级，不影响插件激活。
    getSchedule: () => resolveScheduleService(ctx),
  });

  registerRoutes(ctx, service);
  registerCommands(ctx, service, { timezoneDefault: config.timezoneDefault });
  if (ctx.tools && typeof ctx.tools.register === 'function') {
    registerTools(ctx, service);
  }
  // ctx.tools 不可用时跳过模型工具（面板与命令不受影响），保持 Host 可激活。

  // A2 主对话提醒（主动化 v1 §4.3，2026-11-21）：动态提示节。text 是同步函数
  //（宿主契约：system-prompt 包 PromptSection；0.2.2-rc.2 已核实），内部只读
  // service 的收件箱内存缓存——fail-closed 判定主工作区普通会话，缺身份返回
  // 空串，零条返回空串不产生可见空节。section 返回 disposer，随插件作用域清理。
  if (ctx.systemPrompt && (typeof ctx.systemPrompt.section === 'function' || typeof ctx.systemPrompt.context === 'function')) {
    service.refreshRouterDirectoryCache().catch(() => {});
    const registerDirectory = typeof ctx.systemPrompt.context === 'function'
      ? ctx.systemPrompt.context.bind(ctx.systemPrompt)
      : ctx.systemPrompt.section.bind(ctx.systemPrompt);
    ctx.effect(() => registerDirectory({
      name: 'fleet-router-directory',
      order: 3140,
      text: (context) => service.readRouterDirectorySection(context),
    }));
    // 动态提醒行每轮会变，优先走 systemPrompt.context() 进 runtime-context（rc.3 真机每步重算），
    // 旧宿主无 context() 时回退 section()。
    if (typeof ctx.systemPrompt.context === 'function') {
      ctx.effect(() => ctx.systemPrompt.context({
        name: 'fleet-decision-inbox',
        order: 3150,
        text: (context) => service.readMainSessionInboxLine(context),
      }));
    } else if (typeof ctx.systemPrompt.section === 'function') {
      ctx.effect(() => ctx.systemPrompt.section({
        name: 'fleet-decision-inbox',
        order: 3150,
        text: (context) => service.readMainSessionInboxLine(context),
      }));
    }
  }

  // 主对话原地审批/提问桥接：拦截 Fleet 托管活跃 worker 会话的 approval/request 与
  // user-questions/request 瀑布流，挂起等待主对话一键决策；非托管会话直接 next() 放行。
  if (typeof ctx.on === 'function') {
    ctx.effect(() => ctx.on('approval/request', (req, next) => service.handleApprovalRequest(req, next), { prepend: true }));
    ctx.effect(() => ctx.on('user-questions/request', (req, next) => service.handleQuestionRequest(req, next), { prepend: true }));
    ctx.effect(() => () => service.disposePendingInteractions());
  }

  // 完成回报环（P0-1，2026-11-19）：后台低频扫描 worker 会话 runtime 变化，
  // running→idle / →waiting-user 的转变沿向主工作区最近会话发【Fleet 回报】。
  // 快慢双档调度（2026-11-22 UX 模块三）：定时器保持 2 秒一拍，但只有两种情况下
  // 才真正执行扫描——① 快扫窗口活跃（刚派发/追加指令后 60 秒，query 与短任务
  // 2 秒内就有回报）；② 距上次扫描已满 15 秒（常态零负担低频）。in-flight 互斥
  // 防重入。只在真实宿主（有 sessionController）启用；测试直接调用 sweepWorkerReports。
  if (ctx.sessionController) {
    let sweeping = false;
    let lastSweepAt = 0;
    const sweep = setInterval(() => {
      if (sweeping) return;
      const fastDue = service.isFastSweepActive();
      const slowDue = Date.now() - lastSweepAt >= 15_000;
      if (!fastDue && !slowDue) return;
      sweeping = true;
      lastSweepAt = Date.now();
      service.sweepWorkerReports().catch(() => { /* 回报失败静默 */ }).finally(() => { sweeping = false; });
    }, 2_000);
    sweep.unref?.(); // 不阻止进程退出
    ctx.effect(() => () => clearInterval(sweep));
  }
}
