// DSH 0.4.0+ 单一宿主防腐层（零运行时依赖）：
// 集中隔离 WorkspaceRegistry.environments、ctx.auxiliaryModel 与 ctx.sessionSearch 的契约读取，
// 避免散落在各业务模块中直接访问 DSH 内部结构。

import { realpath } from 'node:fs/promises';
import path from 'node:path';

async function canonicalRealPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
  const resolved = path.resolve(rawPath.trim());
  try {
    return await realpath(resolved);
  } catch {
    return resolved;
  }
}

/**
 * 解析 DSH 0.4+ Workspace 的多目录 Environment：
 * - mainDir: 主目录（environments.mainDirectory(ws.defaultEnvironmentId) 或首项 dir 资源）
 * - extraDirs: 除主目录之外的附加目录列表
 * - allDirs: [mainDir, ...extraDirs]
 */
export function resolveWorkspaceEnvironment(workspaceRegistry, ws) {
  const envId = typeof ws?.defaultEnvironmentId === 'string' && ws.defaultEnvironmentId
    ? ws.defaultEnvironmentId
    : null;
  const envStore = workspaceRegistry?.environments ?? null;

  let env = null;
  if (envId && envStore) {
    if (typeof envStore.get === 'function') {
      try { env = envStore.get(envId) ?? null; } catch { env = null; }
    }
    if (!env && typeof envStore.require === 'function') {
      try { env = envStore.require(envId) ?? null; } catch { env = null; }
    }
  }

  let mainDir = null;
  if (envId && envStore && typeof envStore.mainDirectory === 'function') {
    try {
      const m = envStore.mainDirectory(envId);
      if (typeof m === 'string' && m.trim()) mainDir = m.trim();
    } catch { mainDir = null; }
  }

  const dirResources = Array.isArray(env?.resources)
    ? env.resources
      .filter((r) => r && r.kind === 'dir' && typeof r.path === 'string' && r.path.trim())
      .map((r) => r.path.trim())
    : [];

  if (!mainDir && dirResources.length > 0) {
    mainDir = dirResources[0];
  }

  const allDirs = [];
  const seen = new Set();
  if (mainDir) {
    const key = path.resolve(mainDir);
    seen.add(key);
    allDirs.push(mainDir);
  }
  for (const d of dirResources) {
    const key = path.resolve(d);
    if (seen.has(key)) continue;
    seen.add(key);
    allDirs.push(d);
  }

  return {
    environmentId: envId,
    mainDir,
    extraDirs: allDirs.slice(1),
    allDirs,
  };
}

export function resolveWorkspaceMainDir(workspaceRegistry, ws) {
  return resolveWorkspaceEnvironment(workspaceRegistry, ws).mainDir;
}

/**
 * 幂等确保目标工作区的 Environment 包含指定附加目录：
 * - 始终保持原主目录位于 resources[0]；
 * - 完整保留用户通过 DSH UI 手动添加的其他附加目录；
 * - 使用 fs.realpath 去重，无新增时不触发写盘。
 */
export async function ensureWorkspaceExtraDirs(workspaceRegistry, ws, requiredExtraDirs = []) {
  const current = resolveWorkspaceEnvironment(workspaceRegistry, ws);
  const envStore = workspaceRegistry?.environments ?? null;
  if (!current.environmentId || !current.mainDir || !envStore || typeof envStore.setResources !== 'function') {
    return {
      updated: false,
      environment: null,
      mainDir: current.mainDir,
      extraDirs: current.extraDirs,
    };
  }

  const existingResources = [];
  const seenCanon = new Set();
  for (const dirPath of current.allDirs) {
    const canon = await canonicalRealPath(dirPath);
    if (!canon || seenCanon.has(canon)) continue;
    seenCanon.add(canon);
    existingResources.push({ kind: 'dir', path: dirPath });
  }

  const nextResources = existingResources.slice();
  let added = false;
  for (const rawDir of Array.isArray(requiredExtraDirs) ? requiredExtraDirs : []) {
    const canon = await canonicalRealPath(rawDir);
    if (!canon || seenCanon.has(canon)) continue;
    seenCanon.add(canon);
    nextResources.push({ kind: 'dir', path: canon });
    added = true;
  }

  if (!added) {
    return {
      updated: false,
      environment: null,
      mainDir: current.mainDir,
      extraDirs: current.extraDirs,
    };
  }

  const updatedEnv = await envStore.setResources(current.environmentId, nextResources);
  const refreshed = resolveWorkspaceEnvironment(workspaceRegistry, ws);
  return {
    updated: true,
    environment: updatedEnv ?? null,
    mainDir: refreshed.mainDir ?? current.mainDir,
    extraDirs: refreshed.extraDirs,
  };
}

/**
 * 惰性读取 DSH 0.4+ ctx.auxiliaryModel（不加入强依赖 inject）。
 */
export function resolveAuxiliaryModelService(ctx) {
  let aux;
  try {
    aux = typeof ctx?.reflect?.get === 'function' ? ctx.reflect.get('auxiliaryModel') : undefined;
  } catch {
    aux = undefined;
  }
  return aux && aux.config ? aux : null;
}

function buildCatalogProviderMap(catalog) {
  const map = new Map();
  const groups = Array.isArray(catalog?.groups) ? catalog.groups : [];
  for (const g of groups) {
    const providerId = typeof g?.provider === 'string' && g.provider
      ? g.provider
      : (typeof g?.id === 'string' && g.id ? g.id : null);
    if (!providerId) continue;
    const models = Array.isArray(g.models)
      ? g.models
        .map((m) => (typeof m?.model === 'string' && m.model ? m.model : (typeof m?.id === 'string' && m.id ? m.id : null)))
        .filter(Boolean)
        .map((id) => ({ id }))
      : [];
    map.set(providerId, models);
  }
  return map;
}

/**
 * 将 DSH 0.4+ ctx.auxiliaryModel 配置解析为可执行模型槽位：
 * - 固定覆盖 { provider, model } 直接使用；
 * - 'automatic' 时优先调用 aux.previewAutomatic(catalogMap) 或依次探测 config.candidates；
 * - 全部不可用时安全回退到 fallbackSlot（通常为 catalog.default）。
 */
export function resolveAuxiliaryModelSlot({ auxiliaryModel, catalog = null, fallbackSlot = null } = {}) {
  const fallback = fallbackSlot?.provider && fallbackSlot?.model
    ? {
      provider: fallbackSlot.provider,
      model: fallbackSlot.model,
      ...(typeof fallbackSlot.reasoningEffort === 'string' && fallbackSlot.reasoningEffort
        ? { reasoningEffort: fallbackSlot.reasoningEffort }
        : {}),
    }
    : null;

  if (!auxiliaryModel || !auxiliaryModel.config) {
    return {
      slot: fallback,
      source: fallback ? 'fallback' : 'none',
      mode: 'unavailable',
    };
  }

  let configuredModel = 'automatic';
  try {
    configuredModel = typeof auxiliaryModel.config.model?.get === 'function'
      ? auxiliaryModel.config.model.get()
      : auxiliaryModel.config.model;
  } catch {
    configuredModel = 'automatic';
  }

  let reasoningEffort;
  try {
    const rawEffort = typeof auxiliaryModel.config.reasoningEffort?.get === 'function'
      ? auxiliaryModel.config.reasoningEffort.get()
      : auxiliaryModel.config.reasoningEffort;
    if (typeof rawEffort === 'string' && rawEffort.trim()) {
      reasoningEffort = rawEffort.trim();
    }
  } catch {
    reasoningEffort = undefined;
  }

  if (configuredModel && typeof configuredModel === 'object'
    && typeof configuredModel.provider === 'string' && configuredModel.provider.trim()
    && typeof configuredModel.model === 'string' && configuredModel.model.trim()) {
    return {
      slot: {
        provider: configuredModel.provider.trim(),
        model: configuredModel.model.trim(),
        ...(reasoningEffort ? { reasoningEffort } : {}),
      },
      source: 'dsh-auxiliary',
      mode: 'fixed',
    };
  }

  const catalogMap = buildCatalogProviderMap(catalog);
  if (catalogMap.size > 0) {
    if (typeof auxiliaryModel.previewAutomatic === 'function') {
      try {
        const picked = auxiliaryModel.previewAutomatic(catalogMap);
        if (picked && typeof picked === 'object' && picked.provider && picked.model) {
          return {
            slot: {
              provider: picked.provider,
              model: picked.model,
              ...(reasoningEffort ? { reasoningEffort } : {}),
            },
            source: 'dsh-auxiliary',
            mode: 'automatic',
          };
        }
      } catch { /* 回退到 candidates 扫描 */ }
    }

    const candidates = Array.isArray(auxiliaryModel.config.candidates) ? auxiliaryModel.config.candidates : [];
    for (const c of candidates) {
      if (!c?.provider || !c?.model) continue;
      const list = catalogMap.get(c.provider);
      if (Array.isArray(list) && list.some((m) => m.id === c.model)) {
        return {
          slot: {
            provider: c.provider,
            model: c.model,
            ...(reasoningEffort ? { reasoningEffort } : {}),
          },
          source: 'dsh-auxiliary',
          mode: 'automatic',
        };
      }
    }
  }

  return {
    slot: fallback,
    source: fallback ? 'fallback' : 'none',
    mode: 'automatic',
  };
}

/**
 * 惰性读取 DSH 0.4+ ctx.sessionSearch（不加入强依赖 inject）。
 */
export function resolveSessionSearchService(ctx) {
  let svc;
  try {
    svc = typeof ctx?.reflect?.get === 'function' ? ctx.reflect.get('sessionSearch') : undefined;
  } catch {
    svc = undefined;
  }
  return svc && typeof svc.search === 'function' ? svc : null;
}

/**
 * 通过 DSH 0.4+ 原生 ctx.sessionSearch 执行带工作区白名单、排除列表与时间范围的跨会话全文搜索。
 * 自动传入 origins: [null] 过滤 subagent 内部会话，优先返回正文摘要。
 */
export async function searchHostSessions(sessionSearch, {
  query,
  allowedPaths = [],
  excludeSessionIds = [],
  sinceMs = null,
  limit = 10,
  signal = undefined,
} = {}) {
  const cleanQuery = String(query ?? '').trim();
  if (!sessionSearch || typeof sessionSearch.search !== 'function' || !cleanQuery) {
    return { supported: false, items: [], complete: true, hasMore: false };
  }
  try {
    if (typeof sessionSearch.capabilities === 'function') {
      const caps = sessionSearch.capabilities();
      if (caps && caps.enabled === false) {
        return { supported: false, items: [], complete: true, hasMore: false };
      }
    }
  } catch {
    return { supported: false, items: [], complete: true, hasMore: false };
  }

  const canonicalPaths = [];
  const seenPaths = new Set();
  for (const p of Array.isArray(allowedPaths) ? allowedPaths : []) {
    if (typeof p !== 'string' || !p.trim()) continue;
    const resolved = path.resolve(p.trim());
    if (!seenPaths.has(resolved)) {
      seenPaths.add(resolved);
      canonicalPaths.push(resolved);
    }
    const real = await canonicalRealPath(resolved);
    if (real && !seenPaths.has(real)) {
      seenPaths.add(real);
      canonicalPaths.push(real);
    }
  }
  if (canonicalPaths.length === 0) {
    return { supported: true, items: [], complete: true, hasMore: false };
  }

  const exclude = [...new Set(
    (Array.isArray(excludeSessionIds) ? excludeSessionIds : [])
      .filter((id) => typeof id === 'string' && id.trim())
      .map((id) => id.trim()),
  )];
  const clampedLimit = Math.min(Math.max(Number(limit) || 10, 1), 30);

  const request = {
    query: cleanQuery,
    scope: { kind: 'workspace', paths: canonicalPaths },
    origins: [null],
    limit: clampedLimit,
    ...(exclude.length > 0 ? { excludeSessionIds: exclude } : {}),
    ...(Number.isFinite(Number(sinceMs)) && Number(sinceMs) > 0
      ? { eventTime: { from: Math.floor(Number(sinceMs)) } }
      : {}),
  };

  try {
    const res = await sessionSearch.search(request, {
      ...(signal ? { signal } : {}),
      preferContentExcerpt: true,
    });
    return {
      supported: true,
      items: Array.isArray(res?.items) ? res.items : [],
      complete: res?.complete !== false,
      hasMore: res?.hasMore === true,
    };
  } catch (err) {
    return {
      supported: false,
      error: err?.code ?? String(err?.message ?? err).slice(0, 200),
      items: [],
      complete: true,
      hasMore: false,
    };
  }
}
