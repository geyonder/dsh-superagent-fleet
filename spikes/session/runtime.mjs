import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { resolveDshRoot } from "../shared/dsh-root.mjs";

export const DSH_ROOT = resolveDshRoot();

const require = createRequire(join(DSH_ROOT, "package.json"));

async function load(name) {
  return import(pathToFileURL(require.resolve(name)).href);
}

async function loadOptional(name) {
  try {
    return await load(name);
  } catch {
    return null;
  }
}

const [{ Context }, { TypertRegistry }, sessionPkg, sessionStorePkg, sessionDataPersistedPkg,
  { SessionProjectionRegistry }, { SessionTitleService }, { SessionQueryEngine }, { SessionController }] = await Promise.all([
  load("@deepseek-ai/cordis"),
  load("@deepseek-ai/dsh-typert-registry"),
  load("@deepseek-ai/dsh-session"),
  loadOptional("@deepseek-ai/dsh-session-store"),
  loadOptional("@deepseek-ai/dsh-session-data-persisted"),
  load("@deepseek-ai/dsh-session-projection"),
  load("@deepseek-ai/dsh-session-title"),
  load("@deepseek-ai/dsh-session-query"),
  load("@deepseek-ai/dsh-api-session-controller"),
]);

const SessionStore = sessionStorePkg?.SessionStore ?? sessionPkg.SessionStore;
const PersistedSessionDataService = sessionDataPersistedPkg?.PersistedSessionDataService ?? null;
const isV030SessionArchitecture = Boolean(sessionStorePkg && PersistedSessionDataService);

const versionPackageNames = [
  "@deepseek-ai/dsh",
  "@deepseek-ai/cordis",
  "@deepseek-ai/dsh-api-session-controller",
  "@deepseek-ai/dsh-session",
  ...(sessionStorePkg ? ["@deepseek-ai/dsh-session-store"] : []),
  ...(sessionDataPersistedPkg ? ["@deepseek-ai/dsh-session-data-persisted"] : []),
  "@deepseek-ai/dsh-session-query",
  "@deepseek-ai/dsh-session-title",
  "@deepseek-ai/dsh-session-projection",
  "@deepseek-ai/dsh-typert-registry",
];

export const versions = Object.fromEntries(
  versionPackageNames.map((name) => [name, require(`${name}/package.json`).version]),
);

export async function createRuntime(t) {
  const fixtureRoot = await mkdtemp(join(tmpdir(), "dsh-p0-session-"));
  const ctx = new Context();
  const liveAgents = new Map();
  const admissionCalls = [];
  const forbiddenCalls = [];

  if (isV030SessionArchitecture) {
    await ctx.plugin(TypertRegistry).await();
    await ctx.plugin(PersistedSessionDataService).await();
    await ctx.plugin(SessionStore).await();
    await ctx.plugin(SessionProjectionRegistry).await();
  } else {
    new TypertRegistry(ctx);
    new SessionStore(ctx);
    new SessionProjectionRegistry(ctx);
    new SessionTitleService(ctx, {
      fallbackMaxWords: 8,
      fallbackMaxBytes: 64,
      maxTitleBytes: 256,
    });
    new SessionQueryEngine(ctx);
  }

  // Synthetic Agent adapter: admission only. No agent-loop, model, credentials,
  // persistence plugin, network listener, or real profile is created.
  const agents = {
    get(sessionId) {
      return liveAgents.get(sessionId);
    },
    turnBoundaryOf(session) {
      let lastTurn = 0;
      let openTurnStartSeq = null;
      for (const event of session.snapshotEvents()) {
        if (event.type === "turn/start") {
          lastTurn = Math.max(lastTurn, event.data?.turn ?? 1);
          openTurnStartSeq = event.seq;
        } else if (event.type === "turn/end") {
          openTurnStartSeq = null;
        }
      }
      return { openTurnStartSeq, lastTurn };
    },
    async create(options) {
      let session;
      let detach = () => {};
      if (typeof ctx.sessions.create === "function") {
        session = ctx.sessions.create(options.sessionId, { meta: options.meta });
      } else {
        const data = await ctx.sessionData.create(options.sessionId, options.meta);
        session = ctx.sessions.prepare(data, { mode: "create" });
        detach = ctx.sessions.enter(session);
        ctx.sessions.announce(session);
      }
      const agent = {
        id: options.sessionId,
        ctx,
        session,
        status: "idle",
        inbox: { nextTurn: [], nextStep: [] },
        turnStarted: false,
        syntheticDrainCount: 0,
        followup(message) {
          admissionCalls.push({ sessionId: agent.id, mode: "queue", requestId: message.source.rpcId });
          agent.inbox.nextTurn.push(message);
        },
        steer(message) {
          admissionCalls.push({ sessionId: agent.id, mode: "steer", requestId: message.source.rpcId });
          agent.inbox.nextStep.push(message);
        },
        cancel() {},
        // Explicit test-only execution seam. Real prompt() never calls this.
        drain(mode) {
          const queue = mode === "steer" ? agent.inbox.nextStep : agent.inbox.nextTurn;
          const message = queue.shift();
          if (message === undefined) throw new Error(`no synthetic ${mode} message to drain`);
          if (!agent.turnStarted) {
            session.append("turn/start", { turn: 1 });
            agent.turnStarted = true;
          }
          session.append("user/message", message, { surfaceOp: "append" });
          agent.syntheticDrainCount += 1;
        },
      };
      await options.setup?.(ctx, agent);
      liveAgents.set(agent.id, agent);
      return {
        agent,
        dispose: async () => {
          liveAgents.delete(agent.id);
          detach();
        },
      };
    },
    async resume() {
      throw new Error("synthetic agents.resume is intentionally not implemented");
    },
  };

  ctx.provide("agents", agents);
  ctx.provide("agentDefaultModel", {
    currentSelection: () => ({ provider: "synthetic-provider", model: "synthetic-model" }),
    saveSelection: async () => {
      throw new Error("saveSelection must not be called by this spike");
    },
  });
  ctx.provide("attachments", {
    admitPromptContent: async (content) => content,
    imageLimits: {
      maxImageBytes: 1024,
      maxImagesPerMessage: 1,
      maxMessageImageBytes: 1024,
      maxImagePixels: 1024,
      maxImageDimension: 32,
      mediaTypes: ["image/png"],
    },
  });
  ctx.provide("fileUploads", {
    resolve: () => {
      throw new Error("file upload resolution is outside this text-only spike");
    },
    bindPrompt: () => ({ commit() {}, [Symbol.dispose]() {} }),
    registerAgentResolver: () => () => {},
  });
  ctx.provide("fs", {
    resolve: async (p) => p,
    processPath: (p) => p,
  });
  ctx.provide("llm", {
    resolveModelInfo: async () => {
      forbiddenCalls.push("llm.resolveModelInfo");
      throw new Error("text prompt unexpectedly consulted llm.resolveModelInfo");
    },
  });
  ctx.provide("remoteAccess", { allows: () => true });
  ctx.provide("workspaceRegistry", { archivedSessionIds: [] });
  ctx.provide("fileReferences", {});
  ctx.provide("workingDirectory", {});
  ctx.provide("typertGateway", {
    getPendingRemoteEvents: () => [],
  });
  ctx.provide("connection", {
    fetch: {
      // Registration shape only; this opens no socket and starts no Web server.
      register: () => () => {},
    },
  });

  if (isV030SessionArchitecture) {
    await ctx.plugin(SessionTitleService, {
      fallbackMaxWords: 8,
      fallbackMaxBytes: 64,
      maxTitleBytes: 256,
    }).await();
    await ctx.plugin(SessionQueryEngine).await();
  }

  const controllerFiber = ctx.plugin(SessionController, { listWorkSliceMs: 16 });
  await controllerFiber.await();
  const controller = ctx.sessionController;

  t.after(async () => {
    await ctx.fiber.dispose();
    await rm(fixtureRoot, { recursive: true, force: true });
  });

  return {
    ctx,
    controller,
    fixtureRoot,
    liveAgents,
    admissionCalls,
    forbiddenCalls,
    cwdFor(name) {
      return join(fixtureRoot, name);
    },
  };
}

export function promptRequest(sessionId, requestId, mode, text) {
  return {
    sessionId,
    requestId,
    mode,
    content: [{ type: "text", text }],
  };
}

export const neverAbort = new AbortController().signal;
