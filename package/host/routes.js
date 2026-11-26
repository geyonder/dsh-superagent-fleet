// /api/superagent-fleet/* HTTP JSON 路由（阶段 2/4）。
// 契约来源：docs/MVP实现设计.md 第 2 节第 1 条、第 4 节阶段 2；
// docs/MVP开发蓝图.md 第 6.2 节（不使用 /fleet-api 斜杠命令模拟接口）。
// 路由层只做 HTTP 形状与错误映射；全部业务校验在 service.js。
// 约束（实测 dsh-client-connection assertFetchRoute）：精确路由段只允许
// [A-Za-z0-9_$.-]，不支持 :param —— 任务级操作一律扁平路径 + query/body 传 taskId。

const NO_STORE = { 'cache-control': 'no-store' };

function queryTask(request) {
  const url = new URL(request.url);
  return url.searchParams.get('taskId') ?? undefined;
}

export const ROUTES = [
  { method: 'GET', path: '/api/superagent-fleet/status', handler: (s) => s.status() },
  { method: 'GET', path: '/api/superagent-fleet/overview', handler: (s) => s.listOverview() },
  { method: 'GET', path: '/api/superagent-fleet/workspaces', handler: (s) => s.listWorkspaces() },
  { method: 'POST', path: '/api/superagent-fleet/init', handler: (s, b) => s.initialize(b) },
  { method: 'GET', path: '/api/superagent-fleet/task', handler: (s, b, r) => s.getTaskDetail(queryTask(r)) },
  { method: 'GET', path: '/api/superagent-fleet/task/plan', handler: (s, b, r) => s.getPlan(queryTask(r)) },
  { method: 'POST', path: '/api/superagent-fleet/task/plan', handler: (s, b) => s.updatePlan(b) },
  { method: 'POST', path: '/api/superagent-fleet/task/bind', handler: (s, b) => s.bindSession(b) },
  { method: 'POST', path: '/api/superagent-fleet/task/session', handler: (s, b) => s.createSessionForTask(b) },
  { method: 'POST', path: '/api/superagent-fleet/task/block', handler: (s, b) => s.blockTask(b) },
  { method: 'POST', path: '/api/superagent-fleet/task/complete', handler: (s, b) => s.completeTask(b) },
  { method: 'POST', path: '/api/superagent-fleet/task/reopen', handler: (s, b) => s.reopenTask(b) },
  { method: 'POST', path: '/api/superagent-fleet/task/cancel', handler: (s, b) => s.cancelTask(b) },
  { method: 'POST', path: '/api/superagent-fleet/task/handoff-prepare', handler: (s, b) => s.handoffPrepare(b) },
  { method: 'POST', path: '/api/superagent-fleet/task/handoff-freeze', handler: (s, b) => s.handoffFreeze(b) },
  { method: 'POST', path: '/api/superagent-fleet/task/handoff-commit', handler: (s, b) => s.handoffCommit(b) },
  { method: 'POST', path: '/api/superagent-fleet/task/handoff-resume', handler: (s, b) => s.handoffResume(b) },
  { method: 'POST', path: '/api/superagent-fleet/task/handoff-cancel', handler: (s, b) => s.handoffCancel(b) },
  { method: 'POST', path: '/api/superagent-fleet/task/auto-handoff', handler: (s, b) => s.autoHandoff(b) },
  { method: 'POST', path: '/api/superagent-fleet/task/archive', handler: (s, b) => s.archiveTask(b) },
  { method: 'GET', path: '/api/superagent-fleet/task/flight-log', handler: (s, b, r) => s.getFlightLog({ taskId: queryTask(r) }) },
  { method: 'POST', path: '/api/superagent-fleet/task/flight-log', handler: (s, b) => s.rebuildFlightLog(b) },
  { method: 'GET', path: '/api/superagent-fleet/bots', handler: (s) => s.listBots() },
  { method: 'POST', path: '/api/superagent-fleet/task/model-tier', handler: (s, b) => s.setModelTier(b) },
  { method: 'POST', path: '/api/superagent-fleet/rebuild', handler: (s) => s.rebuild() },
  { method: 'POST', path: '/api/superagent-fleet/timezone', handler: (s, b) => s.setTimezone(b) },

  // ---- 重设计第一阶段：统一入口与对象（bootstrap / 发现 / 接管 / 设置 / Fleet Bot）----
  { method: 'GET', path: '/api/superagent-fleet/bootstrap/preview', handler: (s) => s.bootstrapPreview() },
  { method: 'POST', path: '/api/superagent-fleet/bootstrap/confirm', handler: (s, b) => s.confirmBootstrap(b) },
  { method: 'POST', path: '/api/superagent-fleet/bootstrap', handler: (s) => s.bootstrap() },
  { method: 'GET', path: '/api/superagent-fleet/discovered', handler: (s) => s.listDiscoveredWorkspaces() },
  { method: 'POST', path: '/api/superagent-fleet/workspaces/adopt-preview', handler: (s, b) => s.previewAdoptWorkspace(b) },
  { method: 'POST', path: '/api/superagent-fleet/workspaces/adopt', handler: (s, b) => s.adoptWorkspace(b) },
  { method: 'POST', path: '/api/superagent-fleet/workspaces/unadopt', handler: (s, b) => s.unadoptWorkspace(b) },
  { method: 'POST', path: '/api/superagent-fleet/workspaces/memory-preview', handler: (s, b) => s.previewInitWorkspaceMemory(b) },
  { method: 'POST', path: '/api/superagent-fleet/workspaces/memory-init', handler: (s, b) => s.initWorkspaceMemory(b) },
  { method: 'POST', path: '/api/superagent-fleet/workspaces/profile-refresh', handler: (s, b) => s.refreshWorkspaceProfile(b) },
  { method: 'POST', path: '/api/superagent-fleet/workspace/dream', handler: (s, b) => s.dreamWorkspace(b) },
  { method: 'GET', path: '/api/superagent-fleet/settings', handler: (s) => s.getSettings() },
  { method: 'POST', path: '/api/superagent-fleet/settings', handler: (s, b) => s.updateSettings(b) },
  { method: 'GET', path: '/api/superagent-fleet/fleet-bots', handler: (s) => s.listFleetBots() },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bots/create', handler: (s, b) => s.createFleetBot(b) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/update', handler: (s, b) => s.updateFleetBot(b) },
  { method: 'GET', path: '/api/superagent-fleet/fleet-bot/memory', handler: (s, b, r) => s.getFleetBotMemory({ botId: new URL(r.url).searchParams.get('botId') }) },
  // Bot 渲染上下文（2026-11-22 UX 模块二）：@ 序列化与面板预览按需取完整上下文。
  { method: 'GET', path: '/api/superagent-fleet/fleet-bot/context', handler: (s, b, r) => s.getFleetBotContext({ botId: new URL(r.url).searchParams.get('botId'), maxChars: Number(new URL(r.url).searchParams.get('maxChars') ?? 4096) }) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/memory/add', handler: (s, b) => s.addFleetMemory(b) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/memory/revoke', handler: (s, b) => s.revokeFleetMemory(b) },
  // 恢复与编辑（2026-11-22 UX 模块五）：撤回可恢复、条目可编辑。
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/memory/unrevoke', handler: (s, b) => s.unrevokeFleetMemory(b) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/memory/update', handler: (s, b) => s.updateFleetMemory(b) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/memory/delete', handler: (s, b) => s.deleteFleetMemory(b) },

  // ---- 第三阶段：记忆提案管道与做梦（P3-2/P3-3，D-031）----
  { method: 'GET', path: '/api/superagent-fleet/fleet-bot/memory-patches', handler: (s, b, r) => s.listFleetMemoryPatches({ botId: new URL(r.url).searchParams.get('botId'), status: new URL(r.url).searchParams.get('status') ?? 'pending' }) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/memory-patch/apply', handler: (s, b) => s.applyFleetMemoryPatch(b) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/memory-patch/reject', handler: (s, b) => s.rejectFleetMemoryPatch(b) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/dream', handler: (s, b) => (b && (b.upserts || b.archiveDocs || b.timelineNote || b.episode) ? s.dreamExpertBot(b) : s.dreamFleetBot(b)) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/ingest', handler: (s, b) => s.ingestBotDoc(b) },

  // ---- 第三阶段：Bot 直接对话与一句话建 Bot（P3-6/P3-7，D-037）----
  { method: 'GET', path: '/api/superagent-fleet/fleet-bot/chat', handler: (s, b, r) => s.getBotChatStatus({ botId: new URL(r.url).searchParams.get('botId') }) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/chat/ensure', handler: (s, b) => s.ensureBotChatSession(b) },
  { method: 'GET', path: '/api/superagent-fleet/fleet-bot/create-proposals', handler: (s) => s.listBotCreationProposals() },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/create/confirm', handler: (s, b) => s.confirmBotCreation(b) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/create/reject', handler: (s, b) => s.rejectBotCreation(b) },

  // ---- 第四阶段：迁移工具（P4-5，先干跑后执行）----
  { method: 'POST', path: '/api/superagent-fleet/migrate/legacy', handler: (s, b) => s.migrateLegacyCapsules(b) },

  // ---- 重设计第二阶段：主工作区就是入口（2026-11-19 主会话登记废除：GET /router 只报主工作区视图）----
  { method: 'GET', path: '/api/superagent-fleet/router', handler: (s) => s.routerStatus() },
  // 面板首页一次拿齐：主工作区状态 + 三状态计数 + 一句话进展 + Bot 数（P2-7）。
  { method: 'GET', path: '/api/superagent-fleet/home', handler: (s) => s.panelHome() },
  { method: 'GET', path: '/api/superagent-fleet/task/progress', handler: (s, b, r) => s.readProgress({ taskId: queryTask(r) }) },

  // ---- 主动化 v1 A1：待决策收件箱（2026-11-21）----
  // 设计文档写的是 GET /api/inbox；实现落在插件命名空间 /api/superagent-fleet/inbox，
  // 避免在宿主全局 API 顶层占用无命名空间路径（决策记录 D-040 起见 docs/决策记录.md）。
  { method: 'GET', path: '/api/superagent-fleet/inbox', handler: (s) => s.listDecisionInbox() },
  { method: 'GET', path: '/api/superagent-fleet/pending-interactions', handler: (s) => ({ ok: true, interactions: s.listPendingInteractions() }) },
  { method: 'POST', path: '/api/superagent-fleet/pending-interactions/resolve', handler: (s, b) => s.resolvePendingInteraction(b) },
  // 收件箱「重试清理」入口：与 cancelReminder 同一实现（远端定时器删除 + 状态持久化）。
  { method: 'POST', path: '/api/superagent-fleet/task/reminder-cleanup', handler: (s, b) => s.cancelReminder(b) },

  // ---- 主动化 v1 B1：项目事实采集——手动实验（2026-11-21）----
  // 设计写 POST /api/pulse/refresh、GET /api/pulse；实现落插件命名空间（同收件箱
  // 路由决策）。refresh 手动触发采集并写快照；pulse 只读返回最近一次结果。
  { method: 'POST', path: '/api/superagent-fleet/pulse/refresh', handler: (s) => s.pulseRefresh() },
  { method: 'GET', path: '/api/superagent-fleet/pulse', handler: (s) => s.pulseSnapshot() }
];

// 供 registerRoutes 与测试共用的纯表：method/path/匹配器。
export function buildRouteTable(service) {
  return ROUTES.map(({ method, path, handler, deprecated }) => ({
    method,
    path,
    deprecated: deprecated === true,
    match(pathname) {
      return pathname === path ? {} : null;
    },
    async run(body, _params, request) {
      try {
        const data = await handler(service, body ?? {}, request ?? { url: 'http://localhost/' });
        // P4-4 第一步：旧入口响应带 deprecated 标记，客户端显示移除预告。
        return Response.json(deprecated === true ? { ok: true, deprecated: true, data } : { ok: true, data }, { headers: NO_STORE });
      } catch (error) {
        const response = errorResponse(error);
        if (deprecated === true) {
          return Response.json({ ...response, deprecated: true }, { status: response.status, headers: NO_STORE });
        }
        return response;
      }
    },
  }));
}

// 同一路径的多个 method 必须合并注册（实测：同 path 二次注册报 "already registered"）。
export function registerRoutes(ctx, service) {
  const routes = buildRouteTable(service);
  const byPath = new Map();
  for (const route of routes) {
    if (!byPath.has(route.path)) byPath.set(route.path, []);
    byPath.get(route.path).push(route);
  }
  const registered = [];
  for (const [routePath, entries] of byPath) {
    const methods = [...new Set(entries.map((e) => e.method))];
    ctx.effect(() => ctx.connection.fetch.register({
      path: routePath,
      methods,
      requestBody: 'buffered',
      async fetch(request) {
        const route = entries.find((e) => e.method === request.method);
        if (!route) {
          return Response.json({ ok: false, code: 'METHOD_NOT_ALLOWED', message: `${request.method} not allowed on ${routePath}` }, { status: 405, headers: NO_STORE });
        }
        return handleRouteRequest(route, request);
      },
    }));
    registered.push({ path: routePath, methods });
  }
  return registered;
}

async function handleRouteRequest(route, request) {
  try {
    const url = new URL(request.url);
    if (route.match(url.pathname) === null) {
      return Response.json({ ok: false, code: 'ROUTE_MISMATCH', message: `path does not match ${route.path}` }, { status: 404, headers: NO_STORE });
    }
    let body = {};
    if (request.method === 'POST') {
      const raw = await request.text();
      if (raw.length > 1024 * 1024) {
        return Response.json({ ok: false, code: 'BODY_TOO_LARGE', message: 'request body exceeds 1 MiB' }, { status: 413, headers: NO_STORE });
      }
      if (raw.trim().length > 0) {
        try {
          body = JSON.parse(raw);
        } catch {
          return Response.json({ ok: false, code: 'INVALID_JSON_BODY', message: 'request body is not valid JSON' }, { status: 400, headers: NO_STORE });
        }
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          return Response.json({ ok: false, code: 'INVALID_JSON_BODY', message: 'request body must be a JSON object' }, { status: 400, headers: NO_STORE });
        }
      }
    }
    return await route.run(body, {}, request);
  } catch (error) {
    return errorResponse(error);
  }
}

export function errorResponse(error) {
  const { status, code, message } = mapError(error);
  return Response.json({ ok: false, code, message }, { status, headers: NO_STORE });
}

// 状态码契约：400 输入、404 不存在、409 冲突/过期、429 并发锁、500 其他。
export function mapError(error) {
  const code = error?.code ?? 'INTERNAL';
  const message = String(error?.message ?? error).slice(0, 500);
  switch (code) {
    case 'REGISTRY_EXISTS':
    case 'TASK_NOT_FOUND':
    case 'WORKSPACE_NOT_FOUND':
    case 'SESSION_NOT_FOUND':
    case 'NO_WORKSPACE':
    case 'BOT_NOT_FOUND':
    case 'BOT_PATCH_MISSING':
      return { status: 404, code, message };
    case 'INVALID_INPUT':
    case 'INVALID_TIMEZONE':
    case 'INVALID_JSON_BODY':
    case 'CONFIRMATION_REQUIRED':
    case 'BODY_TOO_LARGE':
    case 'PLAN_TOO_LARGE':
    case 'PROMPT_TOO_LARGE':
    case 'WORKSPACE_PATH_MISSING':
      return { status: 400, code, message };
    case 'REGISTRY_MISSING':
    case 'STALE_REVISION':
    case 'STALE_COMMIT_SEQ':
    case 'STALE_PLAN_HASH':
    case 'PREVIEW_EXPIRED':
    case 'PREVIEW_NOT_FOUND':
    case 'SESSION_CHANGED':
    case 'PLAN_CONFLICT_EXTERNAL':
    case 'REQUEST_ID_CONFLICT':
      return { status: 409, code, message };
    case 'PATCH_NOT_FOUND':
    case 'MEMORY_NOT_FOUND':
    case 'PROPOSAL_NOT_FOUND':
    case 'INTERACTION_NOT_FOUND':
      return { status: 404, code, message };
    case 'REGISTRY_QUARANTINED':
      return { status: 500, code, message };
    case 'PATCH_NOT_PENDING':
    case 'MEMORY_FULL':
    case 'PROPOSAL_NOT_PENDING':
    case 'INTERACTION_SETTLED':
    case 'CHAT_UNSUPPORTED':
    case 'NEED_OWNER':
      return { status: 409, code, message };
    case 'SECRET_DETECTED':
      return { status: 400, code, message };
    case 'TRANSITION_REJECTED':
    case 'OPERATION_OPEN':
    case 'OPERATION_ID_MISMATCH':
    case 'SESSION_MISSING':
    case 'SESSION_STATE_UNKNOWN':
    case 'CREATE_ID_MISMATCH':
    case 'CREATE_UNRESOLVED':
    case 'TASK_DIR_EXISTS':
    case 'TASK_DIR_MISSING':
    case 'ACTIVE_DIR_LIMIT':
    case 'WORKSPACE_EXISTS':
    case 'WORKSPACE_PATH_TAKEN':
    case 'PREPARED_STALE':
    case 'PREPARE_INCOMPLETE':
    case 'HANDOFF_FAILED':
    case 'HANDOFF_NOT_ACTIVE':
    case 'HANDOFF_NOT_CANCELLABLE':
    case 'SOURCE_BUSY':
    case 'PLAN_UNREADABLE':
    case 'ARCHIVE_TARGET_EXISTS':
    case 'BOT_EXISTS':
    case 'BOT_NOT_MOUNTED':
    case 'WORKSPACE_IN_USE':
      return { status: 409, code, message };
    case 'LOCK_HELD':
    case 'LOCK_HELD_BY_CALLER':
    case 'LOCK_LOST':
      return { status: 429, code, message };
    // 第二阶段（主对话）：403 守卫拒绝；409 需要用户决策/状态冲突。
    case 'ROUTER_ONLY':
      return { status: 403, code, message };
    case 'NEED_WORKSPACE':
    case 'NO_PROJECT_BOT':
    case 'NO_ADOPTED_WORKSPACE':
    case 'WORKSPACE_BUSY':
    case 'ROUTER_WORKSPACE_MISSING':
    case 'DISPATCH_PROMPT_FAILED':
      return { status: 409, code, message };
    case 'CORRUPT_REGISTRY':
      return { status: 500, code, message };
    case 'PULSE_REFRESH_IN_PROGRESS':
      return { status: 409, code, message };
    default:
      return { status: 500, code: 'INTERNAL', message };
  }
}
