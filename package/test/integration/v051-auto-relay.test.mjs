import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { buildRouteTable } from '../../host/routes.js';
import { createUnifiedAgentStatusHandler } from '../../host/relay.js';

test('v0.5.1 Post-Turn Auto-Relay 端到端闭环：agent/status 防抖 -> 自动更新 NOW.md -> panelHome 浮出接力卡 -> undo 撤回与开关控制', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-v051-int-'));
  const projDir = path.join(root, 'relay-app');
  const controlRoot = path.join(root, 'control');
  await mkdir(path.join(projDir, '.memory'), { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  const nowPath = path.join(projDir, '.memory', 'NOW.md');
  const initialNow = [
    '# NOW',
    '',
    '> 更新日期：2026-12-01',
    '',
    '## 当前基线',
    '- 初始基线完成',
    '',
  ].join('\n');
  await writeFile(nowPath, initialNow, 'utf8');

  const wsList = [{ id: 'ws-relay', path: projDir, title: 'relay-app', sessionIds: ['s-work'] }];
  const sessionEvents = {
    's-work': [
      { event: { seq: 1, type: 'user/message', data: { message: { content: [{ type: 'text', text: '修复超时问题' }] } } } },
      { event: { seq: 2, type: 'tool/call', data: { name: 'edit', arguments: {} } } },
      { event: { seq: 3, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已修复超时逻辑并补充了回归测试。' }] } } } },
    ],
  };

  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: {
      list: () => wsList,
    },
    sessions: {
      list: async () => ([
        { id: 's-work', cwd: projDir, title: '修复超时', updatedAt: Date.now(), runtime: { state: 'idle' } },
      ]),
      get: async (sid) => (sid === 's-work' ? { id: 's-work', cwd: projDir, title: '修复超时', runtime: { state: 'idle' } } : null),
      events: async ({ sessionId }) => ({ records: sessionEvents[sessionId] ?? [] }),
    },
    relay: { debounceMs: 25 },
  });
  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-relay' });

  // 1. 触发真实 running -> idle 跃迁
  const onStatus = createUnifiedAgentStatusHandler(service);
  onStatus({ agent: { id: 's-work' }, status: 'running' });
  onStatus({ agent: { id: 's-work' }, status: 'idle' });
  await new Promise((r) => setTimeout(r, 80));

  const updatedNow = await readFile(nowPath, 'utf8');
  assert.match(updatedNow, /已修复超时逻辑并补充了回归测试/);

  const home = await service.panelHome();
  assert.equal(home.autoUpdateNowEnabled, true);
  assert.equal(home.relays.length, 1);
  assert.equal(home.relays[0].nowUpdateStatus, 'auto_applied');
  assert.ok(home.relays[0].nextStep?.prompt);

  // 2. 通过 HTTP 路由一键撤回
  const routes = buildRouteTable(service);
  const undoRoute = routes.find((r) => r.method === 'POST' && r.path === '/api/superagent-fleet/relays/undo');
  const undoRes = await (await undoRoute.run({ relayId: home.relays[0].id })).json();
  assert.equal(undoRes.ok, true);
  assert.equal(undoRes.data.relay.nowUpdateStatus, 'reverted');
  assert.equal(await readFile(nowPath, 'utf8'), initialNow);

  // 3. 关闭自动更新开关 -> 新回合生成 pending_confirm 并计入 pendingConfirmations -> 手动 apply-now
  await service.updateSettings({ autoUpdateNowEnabled: false });
  sessionEvents['s-work'].push(
    { event: { seq: 4, type: 'user/message', data: { message: { content: [{ type: 'text', text: '再改一处' }] } } } },
    { event: { seq: 5, type: 'tool/call', data: { name: 'write', arguments: {} } } },
    { event: { seq: 6, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '完成了第二轮配置收口与文档同步。' }] } } } },
  );
  onStatus({ agent: { id: 's-work' }, status: 'running' });
  onStatus({ agent: { id: 's-work' }, status: 'idle' });
  await new Promise((r) => setTimeout(r, 80));

  const home2 = await service.panelHome();
  assert.equal(home2.autoUpdateNowEnabled, false);
  const pendingRelay = home2.relays.find((r) => r.nowUpdateStatus === 'pending_confirm');
  assert.ok(pendingRelay);
  assert.ok(home2.pendingConfirmations >= 1);
  assert.equal(await readFile(nowPath, 'utf8'), initialNow, '关闭自动更新时不应直接落盘');

  const applyRoute = routes.find((r) => r.method === 'POST' && r.path === '/api/superagent-fleet/relays/apply-now');
  const applyRes = await (await applyRoute.run({ relayId: pendingRelay.id })).json();
  assert.equal(applyRes.ok, true);
  assert.equal(applyRes.data.relay.nowUpdateStatus, 'manual_applied');
  assert.match(await readFile(nowPath, 'utf8'), /完成了第二轮配置收口与文档同步/);
});
