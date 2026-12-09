import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { buildRouteTable } from '../../host/routes.js';

test('v0.6.0 高增量参谋大脑：零信号静默 + 信号指纹缓存 0-Token 命中 + 无 [fleet-internal] 会话 + 忽略路由', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-v06-int-'));
  const controlRoot = path.join(root, 'control');
  const wsDir = path.join(root, 'proj-alpha');
  await mkdir(path.join(wsDir, '.memory'), { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeFile(path.join(wsDir, '.memory', 'NOW.md'), '# NOW\n> 更新日期：2026-12-09\n- 一切正常\n', 'utf8');

  let createSessionCalled = 0;
  let llmCalls = 0;
  let dirtyCount = 0;
  let lastCommitAt = '2026-12-09T11:00:00Z';

  const service = new SuperagentFleetService({
    controlRoot,
    now: () => new Date('2026-12-09T12:00:00Z'),
    workspaceRegistry: {
      list: () => [{ id: 'ws-alpha', path: wsDir, title: 'proj-alpha', sessionIds: [] }],
    },
    sessions: {
      create: async () => { createSessionCalled += 1; return { sessionId: 'bad' }; },
      list: async () => [],
      modelCatalog: async () => ({ default: { provider: 'mock', model: 'fast-1' } }),
    },
    getLlm: () => ({
      async prepareCall() {
        llmCalls += 1;
        return {
          config: { provider: 'mock', model: 'fast-1' },
          async *stream() {
            yield {
              type: 'text-delta',
              text: JSON.stringify({
                headline: 'proj-alpha 静置超 24h，建议先派 Scout 还原现场',
                items: [
                  {
                    priority: 'high',
                    workspaceId: 'ws-alpha',
                    title: '还原 proj-alpha 静置改动',
                    reason: 'dirty=3 且超过 24h 未动',
                    prompt: '只读检查改动现场',
                  },
                ],
              }),
            };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        };
      },
    }),
    pulseGitRunner: async (args) => {
      if (args[0] === 'status') {
        return { code: 0, stdout: dirtyCount > 0 ? ' M a.js\n M b.js\n M c.js\n' : '', stderr: '' };
      }
      if (args[0] === 'log') {
        return { code: 0, stdout: `${lastCommitAt}\n`, stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    },
  });

  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-alpha' });
  await service.pulseRefresh();

  // 1. 零信号时静默不消耗 LLM Token
  const silentRes = await service.generateSmartBriefing();
  assert.equal(silentRes.silent, true);
  assert.equal(llmCalls, 0);
  assert.equal(createSessionCalled, 0);

  // 2. 制造 >24h 静置脏现场信号 -> 首次调 LLM -> 二次同指纹命中缓存 0 Token
  dirtyCount = 3;
  lastCommitAt = '2026-12-07T00:00:00Z';
  await service.pulseRefresh();

  const routes = buildRouteTable(service);
  const sigRoute = routes.find((r) => r.method === 'GET' && r.path === '/api/superagent-fleet/chief/signals');
  const sigJson = await (await sigRoute.run({})).json();
  assert.equal(sigJson.data.signals.length, 1);
  assert.equal(sigJson.data.signals[0].kind, 'stale_dirty');

  const firstAdv = await service.generateSmartBriefing();
  assert.equal(firstAdv.source, 'llm');
  assert.equal(firstAdv.silent, false);
  assert.equal(llmCalls, 1);
  assert.equal(createSessionCalled, 0);

  const cachedAdv = await service.generateSmartBriefing();
  assert.equal(cachedAdv.cached, true);
  assert.equal(llmCalls, 1, '同指纹应命中 0-Token 缓存');

  // 3. 忽略信号后列表清空
  const dismissRoute = routes.find((r) => r.method === 'POST' && r.path === '/api/superagent-fleet/chief/signals/dismiss');
  const disRes = await (await dismissRoute.run({ signalId: sigJson.data.signals[0].id })).json();
  assert.equal(disRes.ok, true);

  const sigJsonAfter = await (await sigRoute.run({})).json();
  assert.equal(sigJsonAfter.data.signals.length, 0);
});
