// Shared DSH 0.4.0+ test fakes (WorkspaceRegistry v3 Environments, ctx.sessionSearch, ctx.auxiliaryModel).
import path from 'node:path';

export function createFakeWorkspaceRegistry(initialWorkspaces = []) {
  const workspaces = new Map(); // wsId -> { id, defaultEnvironmentId, title, sessionIds }
  const environments = new Map(); // envId -> { id, resources: [{ kind: 'dir', path }], createdAt, updatedAt }
  let seq = 0;

  const normalizeDir = (p) => path.resolve(String(p));

  const addWorkspace = ({ id, path: mainDir, extraDirs = [], title, sessionIds = [] }) => {
    seq += 1;
    const wsId = id || `ws-gen-${seq}`;
    const envId = `env-${wsId}`;
    const nowIso = new Date().toISOString();
    const resources = [
      { kind: 'dir', path: normalizeDir(mainDir) },
      ...extraDirs.filter(Boolean).map((d) => ({ kind: 'dir', path: normalizeDir(d) })),
    ];
    environments.set(envId, {
      id: envId,
      resources,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const record = {
      id: wsId,
      defaultEnvironmentId: envId,
      title: title || path.basename(normalizeDir(mainDir)),
      sessionIds: Array.isArray(sessionIds) ? sessionIds.slice() : [],
    };
    workspaces.set(wsId, record);
    return record;
  };

  for (const w of initialWorkspaces) {
    addWorkspace(w);
  }

  const envStore = {
    get(envId) {
      return environments.get(envId);
    },
    require(envId) {
      const env = environments.get(envId);
      if (!env) {
        const err = new Error(`Environment unknown: ${envId}`);
        err.code = 'ENVIRONMENT_UNKNOWN';
        throw err;
      }
      return env;
    },
    mainDirectory(envId) {
      const env = envStore.require(envId);
      return env.resources[0].path;
    },
    async setResources(envId, nextResources) {
      const env = envStore.require(envId);
      if (!Array.isArray(nextResources) || nextResources.length === 0) {
        const err = new Error('Environment resources must be non-empty');
        err.code = 'ENVIRONMENT_RESOURCES_INVALID';
        throw err;
      }
      const dedup = [];
      const seen = new Set();
      for (const r of nextResources) {
        if (!r || r.kind !== 'dir' || typeof r.path !== 'string' || !r.path.trim()) {
          const err = new Error('Invalid dir resource');
          err.code = 'ENVIRONMENT_RESOURCES_INVALID';
          throw err;
        }
        const p = normalizeDir(r.path);
        if (seen.has(p)) {
          const err = new Error(`Duplicate directory in environment: ${p}`);
          err.code = 'ENVIRONMENT_RESOURCES_INVALID';
          throw err;
        }
        seen.add(p);
        dedup.push({ kind: 'dir', path: p });
      }
      const updated = {
        ...env,
        resources: dedup,
        updatedAt: new Date().toISOString(),
      };
      environments.set(envId, updated);
      return updated;
    },
  };

  return {
    environments: envStore,
    list() {
      return [...workspaces.values()];
    },
    get(id) {
      return workspaces.get(id) ?? undefined;
    },
    async resolveByPath(dirPath) {
      const target = normalizeDir(dirPath);
      for (const ws of workspaces.values()) {
        const main = envStore.mainDirectory(ws.defaultEnvironmentId);
        if (main === target) return ws;
      }
      return undefined;
    },
    async create(dirPath, title) {
      const target = normalizeDir(dirPath);
      const existing = await this.resolveByPath(target);
      if (existing) return existing;
      return addWorkspace({ path: target, title: title || path.basename(target) });
    },
    add: addWorkspace,
  };
}

export function createFakeSessionSearch({ sessions = [], enabled = true } = {}) {
  return {
    capabilities() {
      return {
        enabled,
        indexedFields: ['title', 'prompt', 'response', 'tool-call'],
        maxLimit: 50,
      };
    },
    async search(request = {}) {
      if (!enabled) {
        const err = new Error('session search disabled');
        err.code = 'SESSION_SEARCH_DISABLED';
        throw err;
      }
      const q = String(request.query ?? '').trim().toLowerCase();
      if (!q) return { items: [], hasMore: false, complete: true };
      const allowedPaths = request.scope?.kind === 'workspace'
        ? new Set((request.scope.paths ?? []).map((p) => path.resolve(p)))
        : null;
      const exclude = new Set(request.excludeSessionIds ?? []);
      const allowedOrigins = Array.isArray(request.origins) ? new Set(request.origins) : null;
      const sinceMs = Number(request.eventTime?.from ?? 0) || 0;
      const limit = Math.min(Math.max(Number(request.limit) || 10, 1), 50);

      const hits = [];
      for (const s of sessions) {
        if (!s?.sessionId || exclude.has(s.sessionId)) continue;
        const origin = s.origin ?? null;
        if (allowedOrigins && !allowedOrigins.has(origin)) continue;
        const cwd = s.cwd ? path.resolve(s.cwd) : null;
        if (allowedPaths && (!cwd || !allowedPaths.has(cwd))) continue;
        const time = Number(s.updatedAtMs ?? s.createdAt ?? 0) || Date.now();
        if (sinceMs > 0 && time < sinceMs) continue;
        const text = String(s.text ?? '');
        const title = String(s.title ?? '');
        const hay = `${title}\n${text}`.toLowerCase();
        if (!hay.includes(q)) continue;
        const snippet = text || title;
        hits.push({
          sessionId: s.sessionId,
          title: title || undefined,
          cwd: cwd || undefined,
          createdAt: Number(s.createdAt ?? time),
          match: {
            field: text.toLowerCase().includes(q) ? 'prompt' : 'title',
            seq: 1,
            time,
            snippet: snippet.slice(0, 260),
            highlights: [],
          },
        });
      }
      return {
        items: hits.slice(0, limit),
        hasMore: hits.length > limit,
        complete: true,
      };
    },
  };
}

export function createFakeAuxiliaryModel({
  model = 'automatic',
  reasoningEffort = undefined,
  candidates = [
    { provider: 'deepseek-account', model: 'deepseek-flash' },
    { provider: 'deepseek-official', model: 'deepseek-flash' },
  ],
} = {}) {
  let currentModel = model;
  let currentEffort = reasoningEffort;
  return {
    config: {
      model: {
        get: () => currentModel,
        set: (v) => { currentModel = v; },
      },
      reasoningEffort: {
        get: () => currentEffort,
        set: (v) => { currentEffort = v; },
      },
      candidates,
    },
    previewAutomatic(catalogMap) {
      for (const c of candidates) {
        const list = catalogMap?.get?.(c.provider);
        if (Array.isArray(list) && list.some((m) => m.id === c.model)) {
          return { provider: c.provider, model: c.model };
        }
      }
      return 'primary';
    },
  };
}
