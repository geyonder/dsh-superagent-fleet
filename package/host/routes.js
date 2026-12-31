// /api/superagent-fleet/* HTTP JSON 路由（v0.3.0：统一发射台、纯净跳转、全景与记忆管理）。
// 全部业务校验在 service.js 完成；精确路由段只允许 [A-Za-z0-9_$.-]。

const NO_STORE = { 'cache-control': 'no-store' };

// route-preview 的 timeoutMs 钳制上界：服务端 callRouterModel 定时器随其放大，
// 任何内部调用方传超大值都会把 LLM 调用挂住。
const ROUTE_PREVIEW_TIMEOUT_MAX_MS = 30000;

export const ROUTES = [
  { method: 'GET', path: '/api/superagent-fleet/status', handler: (s) => s.status() },
  { method: 'POST', path: '/api/superagent-fleet/init', handler: (s, b) => s.initialize(b) },
  { method: 'GET', path: '/api/superagent-fleet/home', handler: (s) => s.panelHome() },
  { method: 'POST', path: '/api/superagent-fleet/launch', handler: (s, b, r) => s.launchSession(b, { signal: r?.signal }) },
  { method: 'POST', path: '/api/superagent-fleet/sessions/preset-model', handler: (s, b) => s.presetBlankSessionModel(b) },
  {
    method: 'POST',
    path: '/api/superagent-fleet/route-preview',
    handler: (s, b, r) => s.routeIntent({
      text: typeof b?.text === 'string' ? b.text : '',
      timeoutMs: typeof b?.timeoutMs === 'number' && Number.isFinite(b.timeoutMs)
        ? Math.min(Math.max(b.timeoutMs, 0), ROUTE_PREVIEW_TIMEOUT_MAX_MS)
        : 8000,
      lockedWorkspaceId: typeof b?.lockedWorkspaceId === 'string' && b.lockedWorkspaceId.trim()
        ? b.lockedWorkspaceId.trim()
        : null,
      lockedSandbox: b?.lockedSandbox === true,
      lockedAssistant: b?.lockedAssistant === true,
      signal: r?.signal,
    }),
  },
  { method: 'GET', path: '/api/superagent-fleet/model-routing/status', handler: (s) => s.getModelRoutingStatus() },
  {
    method: 'POST',
    path: '/api/superagent-fleet/model-routing/test',
    handler: (s, b, r) => s.testModelRouting({
      text: typeof b?.text === 'string' ? b.text : undefined,
      signal: r?.signal,
    }),
  },
  {
    method: 'GET',
    path: '/api/superagent-fleet/jump-poll',
    handler: (s, _b, r) => s.consumePendingJump({ sessionId: new URL(r.url).searchParams.get('sessionId') }),
  },
  { method: 'POST', path: '/api/superagent-fleet/advisor', handler: (s, b) => s.generateSmartBriefing(b) },
  { method: 'GET', path: '/api/superagent-fleet/router', handler: (s) => s.routerStatus() },

  // 两阶段初始化与工作区接管/记忆/名片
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
  { method: 'POST', path: '/api/superagent-fleet/workspaces/routing', handler: (s, b) => s.updateWorkspaceRouting(b) },
  { method: 'POST', path: '/api/superagent-fleet/workspace/dream', handler: (s, b) => s.dreamWorkspace(b) },

  // 设置
  { method: 'GET', path: '/api/superagent-fleet/settings', handler: (s) => s.getSettings() },
  { method: 'POST', path: '/api/superagent-fleet/settings', handler: (s, b) => s.updateSettings(b) },

  // 目录型 Bot 与记忆管理
  { method: 'GET', path: '/api/superagent-fleet/fleet-bots', handler: (s) => s.listFleetBots() },
  {
    method: 'GET',
    path: '/api/superagent-fleet/fleet-bot/read',
    handler: (s, _b, r) => {
      const sp = new URL(r.url).searchParams;
      return s.readFleetBotDoc({
        botId: sp.get('botId'),
        doc: sp.get('doc'),
        maxChars: sp.get('maxChars') ? Number(sp.get('maxChars')) : 8192,
      });
    },
  },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bots/create', handler: (s, b) => s.createFleetBot(b) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/update', handler: (s, b) => s.updateFleetBot(b) },
  { method: 'GET', path: '/api/superagent-fleet/fleet-bot/memory', handler: (s, _b, r) => s.getFleetBotMemory({ botId: new URL(r.url).searchParams.get('botId') }) },
  { method: 'GET', path: '/api/superagent-fleet/fleet-bot/context', handler: (s, _b, r) => s.getFleetBotContext({ botId: new URL(r.url).searchParams.get('botId'), maxChars: Number(new URL(r.url).searchParams.get('maxChars') ?? 4096) }) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/memory/add', handler: (s, b) => s.addFleetMemory(b) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/memory/revoke', handler: (s, b) => s.revokeFleetMemory(b) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/memory/unrevoke', handler: (s, b) => s.unrevokeFleetMemory(b) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/memory/update', handler: (s, b) => s.updateFleetMemory(b) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/memory/delete', handler: (s, b) => s.deleteFleetMemory(b) },

  // 记忆提案管道、做梦与文档收编
  { method: 'GET', path: '/api/superagent-fleet/fleet-bot/memory-patches', handler: (s, _b, r) => s.listFleetMemoryPatches({ botId: new URL(r.url).searchParams.get('botId'), status: new URL(r.url).searchParams.get('status') ?? 'pending' }) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/memory-patch/apply', handler: (s, b) => s.applyFleetMemoryPatch(b) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/memory-patch/reject', handler: (s, b) => s.rejectFleetMemoryPatch(b) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/dream', handler: (s, b) => (b && (b.upserts || b.archiveDocs || b.timelineNote || b.episode) ? s.dreamExpertBot(b) : s.dreamFleetBot(b)) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/ingest', handler: (s, b) => s.ingestBotDoc(b) },

  // Bot 直接对话与一句话建 Bot
  { method: 'GET', path: '/api/superagent-fleet/fleet-bot/chat', handler: (s, _b, r) => s.getBotChatStatus({ botId: new URL(r.url).searchParams.get('botId') }) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/chat/ensure', handler: (s, b) => s.ensureBotChatSession(b) },
  { method: 'GET', path: '/api/superagent-fleet/fleet-bot/create-proposals', handler: (s) => s.listBotCreationProposals() },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/create/confirm', handler: (s, b) => s.confirmBotCreation(b) },
  { method: 'POST', path: '/api/superagent-fleet/fleet-bot/create/reject', handler: (s, b) => s.rejectBotCreation(b) },

  // 项目事实脉搏与个人助理召回
  { method: 'POST', path: '/api/superagent-fleet/pulse/refresh', handler: (s) => s.pulseRefresh() },
  { method: 'GET', path: '/api/superagent-fleet/pulse', handler: (s) => s.pulseSnapshot() },
  { method: 'GET', path: '/api/superagent-fleet/assistant/status', handler: (s) => s.getAssistantStatus() },
  {
    method: 'GET',
    path: '/api/superagent-fleet/assistant/memory',
    handler: (s, _b, r) => {
      const sp = new URL(r.url).searchParams;
      return s.readAssistantMemory({
        layer: sp.get('layer') || 'overview',
        doc: sp.get('doc') || null,
        includeExpired: sp.get('includeExpired') === 'true',
        maxChars: sp.get('maxChars') ? Number(sp.get('maxChars')) : 8192,
      });
    },
  },
  { method: 'POST', path: '/api/superagent-fleet/assistant/memory/write', handler: (s, b) => s.writeAssistantMemory(b) },
  { method: 'POST', path: '/api/superagent-fleet/assistant/memory/forget', handler: (s, b) => s.forgetAssistantMemory(b) },
  { method: 'GET', path: '/api/superagent-fleet/assistant/memory/forgotten', handler: (s) => s.listForgottenAssistantMemory() },
  { method: 'POST', path: '/api/superagent-fleet/assistant/memory/unforget', handler: (s, b) => s.unforgetAssistantMemory(b) },
  { method: 'POST', path: '/api/superagent-fleet/assistant/recall', handler: (s, b) => s.recallAssistantMemory(b) },
  { method: 'POST', path: '/api/superagent-fleet/assistant/dream', handler: (s, b) => s.runAssistantDream({ force: b?.force !== false, ignoreDelta: b?.ignoreDelta === true, trigger: b?.trigger === 'nightly' ? 'nightly' : 'manual', allowNudge: b?.allowNudge === true }) },
  { method: 'GET', path: '/api/superagent-fleet/assistant/dream-prompts', handler: (s) => s.getAssistantDreamPrompts() },
  { method: 'POST', path: '/api/superagent-fleet/assistant/dream-prompts', handler: (s, b) => s.saveAssistantDreamPrompts(b) },
  { method: 'POST', path: '/api/superagent-fleet/assistant/dream/rollback', handler: (s, b) => s.rollbackMemoryConsolidation(b) },
  { method: 'POST', path: '/api/superagent-fleet/git/smart-sync', handler: (s, b) => s.runSmartGitSync({ force: b?.force !== false }) },
  { method: 'POST', path: '/api/superagent-fleet/assistant/prep', handler: (s, b) => s.runAssistantInboxPrep({ force: b?.force !== false }) },
  { method: 'GET', path: '/api/superagent-fleet/assistant/delegations', handler: (s) => s.listAssistantDelegations() },
  { method: 'POST', path: '/api/superagent-fleet/assistant/delegate', handler: (s, b) => s.delegateReadonlyTask(b) },
  {
    method: 'GET',
    path: '/api/superagent-fleet/assistant/notifications',
    handler: (s, _b, r) => {
      const sp = new URL(r.url).searchParams;
      return s.listAssistantNotifications({
        includeDismissed: sp.get('includeDismissed') === 'true',
        limit: sp.get('limit') ? Number(sp.get('limit')) : 15,
      });
    },
  },
  { method: 'POST', path: '/api/superagent-fleet/assistant/notifications/scan', handler: (s, b) => s.scanAssistantDueReminders({ trigger: 'manual', force: b?.force === true }) },
  { method: 'POST', path: '/api/superagent-fleet/assistant/notifications/action', handler: (s, b) => s.actOnAssistantNotification(b) },
  { method: 'POST', path: '/api/superagent-fleet/assistant/notifications/test', handler: (s, b) => s.sendAssistantTestNotification(b) },
];

export function buildRouteTable(service) {
  return ROUTES.map(({ method, path, handler }) => ({
    method,
    path,
    match(pathname) {
      return pathname === path ? {} : null;
    },
    async run(body, _params, request) {
      try {
        const data = await handler(service, body ?? {}, request ?? { url: 'http://localhost/' });
        return Response.json({ ok: true, data }, { headers: NO_STORE });
      } catch (error) {
        return errorResponse(error);
      }
    },
  }));
}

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

export function mapError(error) {
  const code = error?.code ?? 'INTERNAL';
  const message = String(error?.message ?? error).slice(0, 500);
  switch (code) {
    case 'WORKSPACE_NOT_FOUND':
    case 'SESSION_NOT_FOUND':
    case 'NO_WORKSPACE':
    case 'BOT_NOT_FOUND':
    case 'DOC_NOT_FOUND':
    case 'PATCH_NOT_FOUND':
    case 'MEMORY_NOT_FOUND':
    case 'PROPOSAL_NOT_FOUND':
    case 'NOT_FOUND':
      return { status: 404, code, message };
    case 'INVALID_INPUT':
    case 'INVALID_JSON_BODY':
    case 'CONFIRMATION_REQUIRED':
    case 'BODY_TOO_LARGE':
    case 'PROMPT_TOO_LARGE':
    case 'WORKSPACE_PATH_MISSING':
    case 'SECRET_DETECTED':
      return { status: 400, code, message };
    case 'ROUTER_ONLY':
    case 'CONSERVATIVE_WRITE_REQUIRED':
    case 'WORKSPACE_NOT_ADOPTED':
    case 'CORE_PRINCIPLES_PROTECTED':
      return { status: 403, code, message };
    case 'PATCH_NOT_PENDING':
    case 'MEMORY_FULL':
    case 'PROPOSAL_NOT_PENDING':
    case 'PROPOSAL_EXPIRED':
    case 'CHAT_UNSUPPORTED':
    case 'BOT_EXISTS':
    case 'NO_PROJECT_BOT':
    case 'SANDBOX_UNAVAILABLE':
    case 'ASSISTANT_UNAVAILABLE':
    case 'SESSIONS_UNAVAILABLE':
    case 'PULSE_REFRESH_IN_PROGRESS':
    case 'DELEGATION_BUSY':
    case 'DELEGATION_ABORTED':
      return { status: 409, code, message };
    default:
      return { status: 500, code: 'INTERNAL', message };
  }
}
