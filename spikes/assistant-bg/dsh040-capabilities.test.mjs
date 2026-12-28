// M0 DSH 0.4.0-rc.1 核心能力真实运行时探针：
// 1. WorkspaceRegistry v3 多目录 Environment（[assistantDir, globalMemoryRoot] 父子嵌套）
// 2. ctx.sessionSearch（SqliteSessionSearch）中英文全文检索、工作区白名单与排除列表
// 3. ctx.auxiliaryModel 配置读取（automatic + candidates + previewAutomatic + 固定模型）
// 4. dsh-session-environment usableDirectories 保留包含主目录的父目录

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

import { resolveDshRoot } from '../shared/dsh-root.mjs';

const DSH_ROOT = resolveDshRoot();
const require = createRequire(join(DSH_ROOT, 'package.json'));

async function loadOptional(name) {
  try {
    return await import(pathToFileURL(require.resolve(name)).href);
  } catch {
    return null;
  }
}

const dshPkg = require('./package.json');
const cordisPkg = await loadOptional('@deepseek-ai/cordis');
const storagePkg = await loadOptional('@deepseek-ai/dsh-storage');
const storageJsonPkg = await loadOptional('@deepseek-ai/dsh-storage-json');
const storageDomainPkg = await loadOptional('@deepseek-ai/dsh-storage-domain');
const persistenceJsonlPkg = await loadOptional('@deepseek-ai/dsh-session-persistence-jsonl');
const sessionStorePkg = await loadOptional('@deepseek-ai/dsh-session-store');
const sessionDataPersistedPkg = await loadOptional('@deepseek-ai/dsh-session-data-persisted');
const workspacePkg = await loadOptional('@deepseek-ai/dsh-workspace');
const sessionSearchSqlitePkg = await loadOptional('@deepseek-ai/dsh-session-search-sqlite');
const auxModelPkg = await loadOptional('@deepseek-ai/dsh-auxiliary-model');
const sessionEnvPkg = await loadOptional('@deepseek-ai/dsh-session-environment');

const isDsh040 = /^0\.4\./.test(String(dshPkg.version ?? ''));

test('DSH-040-1: WorkspaceRegistry v3 supports multi-dir Environment [assistantDir, globalMemoryRoot] and mainDirectory()', async (t) => {
  if (!isDsh040 || !workspacePkg?.WorkspaceRegistry || !storagePkg || !storageJsonPkg || !storageDomainPkg || !persistenceJsonlPkg) {
    t.skip(`requires DSH 0.4.x runtime (found ${dshPkg.version})`);
    return;
  }

  const root = await mkdtemp(join(tmpdir(), 'dsh040-ws-spike-'));
  const storagesDir = join(root, 'storages');
  const sessionsDir = join(root, 'sessions');
  const globalMemoryRoot = join(root, 'global-memory');
  const assistantDir = join(globalMemoryRoot, 'assistant');
  const expertsDir = join(globalMemoryRoot, 'experts');
  await mkdir(assistantDir, { recursive: true });
  await mkdir(expertsDir, { recursive: true });

  const ctx = new cordisPkg.Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  });

  await ctx.plugin(storagePkg.Storage).await();
  await ctx.plugin(storageJsonPkg, { root: storagesDir }).await();
  await ctx.plugin(storageDomainPkg, { backend: 'json' }).await();
  await ctx.plugin(persistenceJsonlPkg, { root: sessionsDir }).await();
  await ctx.plugin(workspacePkg.WorkspaceRegistry).await();

  const reg = ctx.workspaceRegistry;
  assert.ok(reg, 'ctx.workspaceRegistry mounted');
  assert.ok(reg.environments, 'ctx.workspaceRegistry.environments exists');

  const ws = await reg.create(assistantDir, 'fleet-assistant');
  assert.equal('path' in ws, false, 'Workspace.path is removed in 0.4.0');
  assert.ok(ws.defaultEnvironmentId, 'Workspace.defaultEnvironmentId exists');

  const realAssistant = await realpath(assistantDir);
  const realGlobalMem = await realpath(globalMemoryRoot);
  assert.equal(reg.environments.mainDirectory(ws.defaultEnvironmentId), realAssistant);

  // Mount parent globalMemoryRoot as secondary directory (nested parent+child explicitly allowed)
  const updatedEnv = await reg.environments.setResources(ws.defaultEnvironmentId, [
    { kind: 'dir', path: assistantDir },
    { kind: 'dir', path: globalMemoryRoot },
  ]);
  assert.equal(updatedEnv.resources.length, 2);
  assert.equal(updatedEnv.resources[0].path, realAssistant);
  assert.equal(updatedEnv.resources[1].path, realGlobalMem);
  assert.equal(reg.environments.mainDirectory(ws.defaultEnvironmentId), realAssistant);

  // Verify usableDirectories retains parent globalMemoryRoot alongside main assistantDir
  if (typeof sessionEnvPkg?.usableDirectories === 'function') {
    const usable = await sessionEnvPkg.usableDirectories(
      async (p) => realpath(p),
      realAssistant,
      [realGlobalMem],
    );
    assert.deepEqual(usable, [realAssistant, realGlobalMem]);
  }
});

test('DSH-040-2: ctx.sessionSearch (SqliteSessionSearch) searches CJK/English sessions with workspace scope and excludeSessionIds', async (t) => {
  if (
    !isDsh040
    || !sessionSearchSqlitePkg?.SqliteSessionSearch
    || !persistenceJsonlPkg
    || !sessionStorePkg?.SessionStore
    || !sessionDataPersistedPkg?.PersistedSessionDataService
  ) {
    t.skip(`requires DSH 0.4.x runtime (found ${dshPkg.version})`);
    return;
  }

  const root = await mkdtemp(join(tmpdir(), 'dsh040-search-spike-'));
  const sessionsDir = join(root, 'sessions');
  const indexPath = join(root, 'search.sqlite');
  const projectA = join(root, 'proj-alpha');
  const projectB = join(root, 'proj-beta');
  await mkdir(projectA, { recursive: true });
  await mkdir(projectB, { recursive: true });
  const realA = await realpath(projectA);
  const realB = await realpath(projectB);

  const ctx = new cordisPkg.Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  });

  await ctx.plugin(persistenceJsonlPkg, { root: sessionsDir }).await();
  await ctx.plugin(sessionDataPersistedPkg.PersistedSessionDataService).await();
  await ctx.plugin(sessionStorePkg.SessionStore).await();
  await ctx.plugin(sessionSearchSqlitePkg.SqliteSessionSearch, {
    indexPath,
    warmup: false,
    queryWaitMs: 2000,
  }).await();

  // Seed sessions through real SessionStore -> PersistedSessionDataService -> JsonlSessionPersistence
  const seedSession = async (id, cwd, title, promptText, origin = undefined) => {
    const data = await ctx.sessionData.create(id, {
      cwd,
      ...(origin ? { origin } : {}),
    });
    const session = ctx.sessions.prepare(data, { mode: 'create' });
    const detach = ctx.sessions.enter(session);
    t.after(detach);
    ctx.sessions.announce(session);
    session.append('session/title', { title, source: { kind: 'user' }, messageSeqs: [] });
    session.append('turn/start', { turn: 1 });
    session.append('user/message', {
      id: `msg-${id}`,
      source: { kind: 'user', rpcId: `rpc-${id}` },
      content: [{ type: 'text', text: promptText }],
    }, { surfaceOp: 'append' });
    session.append('turn/end', { turn: 1, reason: 'success' });
    await new Promise((r) => setTimeout(r, 40));
  };

  await seedSession('sess-alpha-1', realA, '量子路由改造', '请排查项目中的量子路由超时问题');
  await seedSession('sess-alpha-sub', realA, '量子路由子任务', '子任务排查量子路由超时', 'subagent');
  await seedSession('sess-beta-1', realB, '未接管量子路由', '未接管项目的量子路由讨论');

  const searchSvc = ctx.reflect.get('sessionSearch');
  assert.ok(searchSvc, 'ctx.sessionSearch mounted');
  const caps = searchSvc.capabilities();
  assert.equal(caps.enabled, true);

  const res = await searchSvc.search({
    query: '量子路由',
    scope: { kind: 'workspace', paths: [realA] },
    origins: [null],
    limit: 10,
  }, { preferContentExcerpt: true });

  assert.equal(res.items.length, 1, `expected only top-level session in realA, got ${JSON.stringify(res.items)}`);
  assert.equal(res.items[0].sessionId, 'sess-alpha-1');
  assert.equal(res.items[0].cwd, realA);
  assert.match(res.items[0].match.snippet, /量子路由/);

  // Exclude sess-alpha-1 -> 0 hits
  const excluded = await searchSvc.search({
    query: '量子路由',
    scope: { kind: 'workspace', paths: [realA] },
    origins: [null],
    excludeSessionIds: ['sess-alpha-1'],
    limit: 10,
  });
  assert.equal(excluded.items.length, 0);
});

test('DSH-040-3: ctx.auxiliaryModel exposes automatic candidates, previewAutomatic(), and volatile overrides', async (t) => {
  if (!isDsh040 || !auxModelPkg?.default) {
    t.skip(`requires DSH 0.4.x runtime (found ${dshPkg.version})`);
    return;
  }

  const ctx = new cordisPkg.Context();
  t.after(async () => {
    await ctx.fiber.dispose();
  });

  ctx.provide('llm', {
    listModels: async () => [],
  });

  const AuxiliaryModel = auxModelPkg.default;
  await ctx.plugin(AuxiliaryModel).await();

  const aux = ctx.reflect.get('auxiliaryModel');
  assert.ok(aux, 'ctx.auxiliaryModel mounted');
  assert.equal(aux.config.model.get(), 'automatic');
  assert.ok(Array.isArray(aux.config.candidates) && aux.config.candidates.length >= 1);

  const catalogMap = new Map([
    ['deepseek-official', [{ id: 'deepseek-flash' }, { id: 'deepseek-chat' }]],
  ]);
  const picked = aux.previewAutomatic(catalogMap);
  assert.deepEqual(picked, { provider: 'deepseek-official', model: 'deepseek-flash' });

  const emptyCatalog = new Map([['other', [{ id: 'foo' }]]]);
  assert.equal(aux.previewAutomatic(emptyCatalog), 'primary');
});
