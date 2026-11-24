import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';

import { SuperagentFleetService } from '../../host/service.js';

// 假 DSH 工作区登记：形状对齐 @deepseek-ai/dsh-workspace 的 Workspace
// （id / path / title / sessionIds），list() 返回稳定登记顺序。
function fakeRegistry(entries) {
  return {
    created: [],
    async create(p, title) {
      const found = entries.find((e) => e.path === p);
      if (found) return found;
      const ws = { id: 'ws-generated', path: p, title: title ?? '', sessionIds: [] };
      entries.push(ws);
      this.created.push(ws);
      return ws;
    },
    get(id) { return entries.find((e) => e.id === id); },
    list() { return entries.slice(); },
    async resolveByPath(p) { return entries.find((e) => e.path === p) ?? undefined; },
  };
}

async function tmpHome(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fleet-svc-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const fs = { mkdtemp: (p) => import('node:fs/promises').then((m) => m.mkdtemp(p)) };

test('bootstrap: migrate legacy home, init registry, register fleet workspace, generate project bots', async (t) => {
  const osHomedir = os.homedir;
  const scratch = await tmpHome(t);
  // 伪造家目录：legacy 目录存在，新目录不存在。用 HOME 环境变量注入（os.homedir 读它？不可靠）。
  // FleetHome/Service 都经 os.homedir() 取默认值，这里直接显式传 controlRoot 验证业务流，
  // 迁移路径单独由 home.test.mjs 的默认目录分支覆盖（需要真 HOME，此处不重复）。
  t.after(() => { os.homedir = osHomedir; });
  const root = path.join(scratch, 'fleet-home');
  await mkdir(root, { recursive: true });
  const registry = fakeRegistry([
    { id: 'ws-a', path: '/Users/demo/proj-a', title: 'proj-a', sessionIds: ['s1', 's2'] },
    { id: 'ws-b', path: '/Users/demo/proj-b', title: 'proj-b', sessionIds: [] },
  ]);
  const service = new SuperagentFleetService({
    controlRoot: root,
    workspaceRegistry: registry,
    sessions: { list: async () => [] },
  });

  const first = await service.bootstrap();
  assert.equal(first.ok, true);
  assert.equal(first.registryInitialized, true);
  assert.equal(first.fleetWorkspace.id, 'ws-a' in registry.created ? '' : 'ws-generated'); // create 新登记
  assert.ok(existsSync(path.join(root, 'registry.json')));
  assert.ok(existsSync(path.join(root, 'settings.json')));
  assert.equal(first.projectBots.length, 2); // 每个 DSH 工作区一个默认项目 Bot
  const projA = first.projectBots.find((b) => b.workspaceId === 'ws-a');
  assert.equal(projA.kind, 'project');

  // 幂等：再次 bootstrap 不重复建 Bot、不重建 registry。
  const second = await service.bootstrap();
  assert.equal(second.registryInitialized, false);
  assert.equal(second.projectBots.length, 2);

  const bots = await service.listFleetBots();
  assert.equal(bots.bots.length, 2);

  // 未接管默认；接管后写状态并回填 projectBotId。
  const discovered1 = (await service.listDiscoveredWorkspaces()).filter((w) => w.id !== 'ws-generated');
  assert.deepEqual(discovered1.map((w) => w.adopted), [false, false]);
  await service.adoptWorkspace({ workspaceId: 'ws-a' });
  const discovered2 = (await service.listDiscoveredWorkspaces()).filter((w) => w.id !== 'ws-generated');
  const wsA = discovered2.find((w) => w.id === 'ws-a');
  assert.equal(wsA.adopted, true);
  assert.equal(wsA.projectBotId, projA.id);
  await service.unadoptWorkspace({ workspaceId: 'ws-a' });
  const discovered3 = (await service.listDiscoveredWorkspaces()).filter((w) => w.id !== 'ws-generated');
  assert.equal(discovered3.find((w) => w.id === 'ws-a').adopted, false);

  // 设置读写闭环。
  await service.updateSettings({ ignoredWorkspacePaths: ['/private/tmp'] });
  const settings = await service.getSettings();
  assert.deepEqual(settings.settings.ignoredWorkspacePaths, ['/private/tmp']);
});

test('bootstrap without workspaceRegistry falls back to legacy registry entries', async (t) => {
  const scratch = await tmpHome(t);
  const root = path.join(scratch, 'fleet-home');
  const service = new SuperagentFleetService({ controlRoot: root });
  const first = await service.bootstrap();
  assert.equal(first.ok, true);
  assert.equal(first.fleetWorkspace, null);
  // 先写一个旧登记表，再读取发现列表回退 legacy 源。
  const registryFile = path.join(root, 'registry.json');
  const raw = JSON.parse(await readFile(registryFile, 'utf8'));
  raw.workspaces.push({ workspaceId: 'ws-old', path: '/Users/demo/old', registeredAt: '2026-01-01T00:00:00.000Z' });
  await writeFile(registryFile, JSON.stringify(raw, null, 2), 'utf8');
  const service2 = new SuperagentFleetService({ controlRoot: root });
  const discovered = await service2.listDiscoveredWorkspaces();
  const legacy = discovered.find((w) => w.id === 'ws-old');
  assert.equal(legacy.source, 'legacy');
  assert.equal(legacy.adopted, false);
});

test('adoptWorkspace rejects unknown workspace', async (t) => {
  const scratch = await tmpHome(t);
  const service = new SuperagentFleetService({ controlRoot: path.join(scratch, 'h') });
  await service.bootstrap();
  await assert.rejects(
    () => service.adoptWorkspace({ workspaceId: 'ws-none' }),
    (e) => e.code === 'WORKSPACE_NOT_FOUND',
  );
});
