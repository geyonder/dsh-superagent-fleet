import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { buildRouteTable } from '../../host/routes.js';
import { buildToolDefinitions } from '../../host/tools.js';

test('v0.7.0 ME.md 活画像全链路：观察提炼 -> panelHome 浮出提案 -> 批准写入 ME.md / 创建专家 Bot -> systemPrompt 注入与关闭开关', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-v07-int-'));
  const controlRoot = path.join(root, 'control');
  const ws1 = path.join(root, 'repo-one');
  const ws2 = path.join(root, 'repo-two');
  await mkdir(path.join(ws1, '.memory', 'episodes'), { recursive: true });
  await mkdir(path.join(ws2, '.memory'), { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeFile(
    path.join(ws1, '.memory', 'episodes', '2026-12-09-style.md'),
    '# 讨论原片\n> 原则：所有外部修改必须先走只读探路再呈批拍板。\n',
    'utf8',
  );
  await writeFile(path.join(ws1, '.memory', 'pitfalls.md'), '# Pitfalls\n- systemd 非交互环境变量坑\n', 'utf8');
  await writeFile(path.join(ws2, '.memory', 'pitfalls.md'), '# Pitfalls\n- systemd 环境变量路径缺失\n', 'utf8');

  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: {
      list: () => [
        { id: 'ws-1', path: ws1, title: 'repo-one', sessionIds: [] },
        { id: 'ws-2', path: ws2, title: 'repo-two', sessionIds: [] },
      ],
    },
    sessions: { list: async () => [] },
  });
  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-1' });
  await service.adoptWorkspace({ workspaceId: 'ws-2' });

  // 1. 初始为空模板，不注入 systemPrompt
  assert.equal(service.readCommanderMeSection({ agent: { session: { id: 's-any' } } }), '');

  // 2. 触发品味观察 -> 路由与 panelHome 浮出提案
  const routes = buildRouteTable(service);
  const obsRoute = routes.find((r) => r.method === 'POST' && r.path === '/api/superagent-fleet/me/observe');
  const obsJson = await (await obsRoute.run({})).json();
  assert.equal(obsJson.ok, true);
  assert.ok(obsJson.data.addedCount >= 2);

  const home = await service.panelHome();
  assert.ok(home.pendingInbox.meProposals.length >= 2);
  const mePatchProp = home.pendingInbox.meProposals.find((p) => p.kind === 'me_patch');
  const botUpgradeProp = home.pendingInbox.meProposals.find((p) => p.kind === 'bot_upgrade');
  assert.ok(mePatchProp && botUpgradeProp);

  // 3. 批准 me_patch -> 写入 ME.md 并刷新 systemPrompt 注入缓存
  const applyRoute = routes.find((r) => r.method === 'POST' && r.path === '/api/superagent-fleet/me/proposals/apply');
  const applyMeRes = await (await applyRoute.run({ proposalId: mePatchProp.id })).json();
  assert.equal(applyMeRes.ok, true);
  const injected = service.readCommanderMeSection({ agent: { session: { id: 's-any' } } });
  assert.match(injected, /必须先走只读探路再呈批拍板/);

  // 4. 批准 bot_upgrade -> 自动生成专家 @Bot
  const applyBotRes = await (await applyRoute.run({ proposalId: botUpgradeProp.id })).json();
  assert.equal(applyBotRes.ok, true);
  assert.equal(applyBotRes.data.bot.kind, 'expert');

  // 5. fleet_me_read 工具与 meProfileInjectEnabled=false 开关生效
  const tools = buildToolDefinitions(service);
  const meTool = tools.find((x) => x.name === 'fleet_me_read');
  const toolRes = await meTool.execute({});
  assert.equal(toolRes.ok, true);
  assert.match(toolRes.content, /必须先走只读探路再呈批拍板/);

  await service.updateMeProfile({ injectEnabled: false });
  assert.equal(service.readCommanderMeSection({ agent: { session: { id: 's-any' } } }), '');
});
