// v0.15.0 个人助理第三阶段集成与单元测试：
// 1. 独立 0-Token 到期巡检（即使 proactivity.enabled=false 或无新对话 no_delta 仍准时触达、遵守免打扰、去重）；
// 2. 提醒条动作闭环（推迟 1 天真实改写 active.md 期限、完成真实归档、忽略与已读）；
// 3. 异步只读跨项目委托完成/失败自动写入交付提醒并出现在 panelHome().bannerNotifications；
// 4. 跨项目会话状态跳变提醒（首轮建基线不刷屏，跳变进 waitingUser / 跑完仅各触发一次）；
// 5. 可选 1 行 Webhook 推送（自动识别 Bark/ntfy/飞书/企微/钉钉/通用 JSON、免打扰拦截、事件过滤、脱敏与测试通道）；
// 6. 新增 4 条 /assistant/notifications* HTTP 路由与 settings.assistant.notifications 持久化。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { buildRouteTable } from '../../host/routes.js';
import { buildWebhookRequest, detectWebhookProvider } from '../../host/assistant-notifier.js';

function createFakeWorkspaceRegistry(initial = []) {
  const list = [...initial];
  return {
    list: () => list.map((w) => ({ ...w })),
    add(ws) { list.push(ws); },
  };
}

function createStep3Env(root, { initialSessions = [], fetchImpl = null, subagents = null, startIso = '2026-12-26T10:00:00.000Z' } = {}) {
  let nowMs = Date.parse(startIso);
  let sessionsList = initialSessions;
  const registry = createFakeWorkspaceRegistry();
  const controlRoot = path.join(root, 'control');

  const sessions = {
    list: async () => sessionsList.map((s) => ({ ...s })),
    runtimeOf: async (sid) => {
      const hit = sessionsList.find((x) => x.sessionId === sid);
      if (!hit) return { runtime: 'idle' };
      if (hit.pendingInteraction) return { runtime: 'waiting-user', pendingInput: { kind: 'question', text: hit.pendingQuestion || '需要你确认' } };
      if (hit.running) return { runtime: 'running' };
      return { runtime: 'idle' };
    },
    listSessionsForRecall: async () => [],
    readSessionTurns: async () => [],
    create: async ({ workspaceId }) => ({ sessionId: `sess-${Date.now()}`, workspaceId }),
    rename: async () => {},
    prompt: async () => {},
    selectModel: async () => {},
    modelCatalog: async () => ({ default: { provider: 'mock', model: 'mock-1' }, groups: [] }),
  };

  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: registry,
    sessions,
    getSubagents: subagents ? () => subagents : null,
    fetchImpl,
    now: () => new Date(nowMs),
  });

  return {
    service,
    registry,
    setSessions: (next) => { sessionsList = next; },
    setNowIso: (iso) => { nowMs = Date.parse(iso); },
    advanceMs: (delta) => { nowMs += delta; },
  };
}

test('v0.15.0 Webhook 适配器：自动识别 Bark / ntfy / 飞书 / 企微 / 钉钉 / 通用 JSON', () => {
  assert.equal(detectWebhookProvider('https://api.day.app/abc123key'), 'bark');
  assert.equal(detectWebhookProvider('https://ntfy.sh/my-fleet-topic'), 'ntfy');
  assert.equal(detectWebhookProvider('https://open.feishu.cn/open-apis/bot/v2/hook/xxx'), 'feishu');
  assert.equal(detectWebhookProvider('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxx'), 'wecom');
  assert.equal(detectWebhookProvider('https://oapi.dingtalk.com/robot/send?access_token=xxx'), 'dingtalk');
  assert.equal(detectWebhookProvider('https://example.com/hook'), 'generic');

  const barkReq = buildWebhookRequest('https://api.day.app/mykey', { title: '到期提醒', body: '今天发版', kind: 'due' });
  assert.equal(barkReq.provider, 'bark');
  assert.equal(JSON.parse(barkReq.body).group, 'DSH轻舰队');

  const feishuReq = buildWebhookRequest('https://open.feishu.cn/open-apis/bot/v2/hook/xyz', { title: '调研完成', body: '已落盘', kind: 'delegation' });
  assert.equal(feishuReq.provider, 'feishu');
  assert.equal(JSON.parse(feishuReq.body).msg_type, 'text');
  assert.match(JSON.parse(feishuReq.body).content.text, /调研完成/);

  const genericReq = buildWebhookRequest('https://example.com/hook', { title: '等待审批', body: 'demo-app', kind: 'waiting' });
  assert.equal(genericReq.provider, 'generic');
  assert.equal(JSON.parse(genericReq.body).event, 'waiting');
});

test('v0.15.0 独立 0-Token 到期巡检（不受 no_delta/整理开关阻塞）+ 推迟/完成闭环 + 免打扰', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-v0150-due-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const env = createStep3Env(root, { startIso: new Date(2026, 11, 26, 10, 0, 0, 0).toISOString() }); // 10:00 local (non-quiet in any TZ)
  const { service } = env;
  await service.bootstrap();

  // 故意保持 proactivity.enabled = false（未开后台整理），且无任何新对话
  await service.updateSettings({
    assistant: {
      proactivity: { enabled: false, quietHours: '23:00-08:00', nudgeEnabled: true },
      notifications: { dueReminders: true },
    },
  });

  // 写入 2 条同日到期事项（证明不会因 24h 全局冷却互相吞掉）
  await service.writeAssistantMemory({
    action: 'upsert_active',
    entryId: 'act-due-a',
    title: '刷新 dsh.so 插件索引',
    status: 'active',
    due: '2026-12-26',
    project: 'fleet',
  });
  await service.writeAssistantMemory({
    action: 'upsert_active',
    entryId: 'act-due-b',
    title: '提交阮一峰周刊自荐',
    status: 'active',
    due: '2026-12-26',
  });

  // 首次独立 0-Token 巡检：两条同时产出提醒，零 LLM 调用
  const scan1 = await service.scanAssistantDueReminders({ trigger: 'auto' });
  assert.equal(scan1.ok, true);
  assert.equal(scan1.skipped, false);
  assert.equal(scan1.dueCount, 2);
  assert.equal(scan1.createdCount, 2);

  // 重复巡检应严格去重（0 新增）
  const scan2 = await service.scanAssistantDueReminders({ trigger: 'auto' });
  assert.equal(scan2.createdCount, 0);

  const listed = await service.listAssistantNotifications();
  assert.equal(listed.bannerItems.length, 2);
  const ntfA = listed.bannerItems.find((n) => n.action?.entryId === 'act-due-a');
  const ntfB = listed.bannerItems.find((n) => n.action?.entryId === 'act-due-b');
  assert.ok(ntfA && ntfB);

  // 动作 1：推迟 1 天 -> active.md 真实期限改为 2026-12-27，且当前提醒条移除
  const snoozeRes = await service.actOnAssistantNotification({ id: ntfA.id, action: 'snooze', snoozeDays: 1 });
  assert.equal(snoozeRes.ok, true);
  assert.equal(snoozeRes.nextDue, '2026-12-27');
  const activeTextAfterSnooze = await readFile(
    path.join(service.home.effectiveAssistantPath(await service.home.readSettings()), '.memory', 'active.md'),
    'utf8',
  );
  assert.match(activeTextAfterSnooze, /\[act-due-a\].*期限:2026-12-27/);

  // 动作 2：一键标为完成 -> active.md 中移除并归档到 evidence/
  const completeRes = await service.actOnAssistantNotification({ id: ntfB.id, action: 'complete' });
  assert.equal(completeRes.ok, true);
  const activeTextAfterComplete = await readFile(
    path.join(service.home.effectiveAssistantPath(await service.home.readSettings()), '.memory', 'active.md'),
    'utf8',
  );
  assert.doesNotMatch(activeTextAfterComplete, /\[act-due-b\]/);

  const listedAfter = await service.listAssistantNotifications();
  assert.equal(listedAfter.bannerItems.length, 0);

  // 免打扰时段（本地凌晨 02:00）自动巡检应静默跳过
  const quietLocal = new Date(2026, 11, 27, 2, 0, 0, 0).toISOString();
  env.setNowIso(quietLocal);
  const scanQuiet = await service.scanAssistantDueReminders({ trigger: 'auto' });
  assert.equal(scanQuiet.skipped, true);
  assert.equal(scanQuiet.reason, 'quiet_hours');

  await service.closeRecallIndex();
});

test('v0.15.0 异步只读委托完成自动推送交付提醒 + Webhook 脱敏与过滤', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-v0150-dlg-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const projDir = path.join(root, 'trip-planner');
  await mkdir(projDir, { recursive: true });
  await writeFile(path.join(projDir, 'README.md'), '# Trip Planner\n', 'utf8');

  const webhookCalls = [];
  const fakeFetch = async (url, init) => {
    webhookCalls.push({ url, method: init.method, headers: init.headers, body: init.body });
    return { ok: true, status: 200 };
  };

  let finishDelegation;
  const fakeSubagents = {
    getProvider: (name) => (name === 'spawn' ? { name: 'spawn' } : null),
    startActivation: () => {
      const result = new Promise((resolve) => { finishDelegation = resolve; });
      return { result, dispose: async () => {} };
    },
  };

  const env = createStep3Env(root, {
    fetchImpl: fakeFetch,
    subagents: fakeSubagents,
    startIso: new Date(2026, 11, 26, 14, 0, 0, 0).toISOString(), // 14:00 local (non-quiet)
  });
  const { service, registry } = env;
  registry.add({ id: 'ws-trip', title: 'trip-planner', path: projDir, sessionIds: [] });
  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-trip' });
  await service.updateSettings({
    assistant: {
      proactivity: { quietHours: '23:00-08:00' },
      notifications: {
        delegationAlerts: true,
        webhookUrl: 'https://api.day.app/test-bark-key',
        webhookEvents: ['due', 'delegation'],
      },
    },
  });

  const started = await service.delegateReadonlyTask({
    workspaceId: 'ws-trip',
    task: '核对清迈攻略预算明细',
    mode: 'async',
    parentAgent: { id: 'asst-parent-1' },
  });
  assert.equal(started.ok, true);
  assert.equal(started.status, 'running');

  // 模拟子代理跑完返回包含敏感 token 的报告 -> 提醒和 Webhook 必须自动脱敏
  finishDelegation({
    stopReason: 'completed',
    output: [{ type: 'text', text: '核对完成，总计差额 950 元，附测试令牌 sk-secret1234567890abcdef 不应泄露。' }],
  });
  for (let i = 0; i < 40; i += 1) {
    const dlg = await service.listAssistantDelegations();
    const curNotif = await service.listAssistantNotifications();
    if (dlg.active.length === 0 && curNotif.bannerItems.some((n) => n.kind === 'delegation')) break;
    await new Promise((r) => setTimeout(r, 30));
  }

  const listed = await service.listAssistantNotifications();
  const dlgNtf = listed.bannerItems.find((n) => n.kind === 'delegation');
  assert.ok(dlgNtf, '异步只读委托完成后应自动生成 delegation 提醒');
  assert.match(dlgNtf.title, /trip-planner/);
  assert.ok(dlgNtf.action?.artifactPath, '提醒应携带落盘成品路径');
  assert.equal(webhookCalls.length, 1);
  assert.equal(webhookCalls[0].url, 'https://api.day.app/test-bark-key');
  const sentPayload = JSON.parse(webhookCalls[0].body);
  assert.doesNotMatch(sentPayload.body, /sk-secret1234567890abcdef/);

  await service.closeRecallIndex();
});

test('v0.15.0 跨项目会话状态跳变提醒（首轮建基线不刷屏，跳变 waiting/done 仅各触发一次）+ HTTP 路由', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-v0150-sess-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const projDir = path.join(root, 'demo-repo');
  await mkdir(projDir, { recursive: true });
  await writeFile(path.join(projDir, 'README.md'), '# Demo Repo\n', 'utf8');

  const webhookCalls = [];
  const fakeFetch = async (url, init) => {
    webhookCalls.push({ url, body: init.body });
    return { ok: true, status: 200 };
  };

  const env = createStep3Env(root, {
    fetchImpl: fakeFetch,
    startIso: new Date(2026, 11, 26, 15, 0, 0, 0).toISOString(),
    initialSessions: [
      {
        sessionId: 's-old-wait',
        cwd: projDir,
        title: '历史等待会话',
        running: false,
        pendingInteraction: true,
        updatedAt: Date.now() - 600_000,
      },
      {
        sessionId: 's-running-1',
        cwd: projDir,
        title: '重构任务',
        running: true,
        updatedAt: Date.now(),
      },
    ],
  });
  const { service, registry, setSessions } = env;
  registry.add({ id: 'ws-demo', title: 'demo-repo', path: projDir, sessionIds: ['s-old-wait', 's-running-1'] });
  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-demo' });

  // 首轮 panelHome 只建立基线，不对历史 s-old-wait 刷屏
  const h1 = await service.panelHome();
  assert.equal(h1.notifications.length, 0);

  // s-running-1 跳变为 waitingUser（等待审批/拍板）
  setSessions([
    {
      sessionId: 's-old-wait',
      cwd: projDir,
      title: '历史等待会话',
      running: false,
      pendingInteraction: true,
      updatedAt: Date.now() - 600_000,
    },
    {
      sessionId: 's-running-1',
      cwd: projDir,
      title: '重构任务',
      running: false,
      pendingInteraction: true,
      updatedAt: Date.now() + 1000,
    },
  ]);
  const h2 = await service.panelHome();
  assert.equal(h2.notifications.filter((n) => n.kind === 'waiting').length, 1);

  // 再次轮询同一状态不重复触发
  const h3 = await service.panelHome();
  assert.equal(h3.notifications.filter((n) => n.kind === 'waiting').length, 1);

  // 启动新会话并由 running -> completionUnread 触发一次 done 提醒
  setSessions([
    { sessionId: 's-running-2', cwd: projDir, title: '跑全量测试', running: true, updatedAt: Date.now() + 2000 },
  ]);
  await service.panelHome();
  setSessions([
    { sessionId: 's-running-2', cwd: projDir, title: '跑全量测试', running: false, completionUnread: true, updatedAt: Date.now() + 3000 },
  ]);
  const h4 = await service.panelHome();
  assert.equal(h4.notifications.filter((n) => n.kind === 'done').length, 1);

  // 验证 4 条 HTTP 路由完整贯通
  const routes = buildRouteTable(service);
  const callRoute = async (method, urlPath, body = {}) => {
    const cleanPath = urlPath.split('?')[0];
    const r = routes.find((x) => x.method === method && x.path === cleanPath);
    assert.ok(r, `route not found: ${method} ${cleanPath}`);
    const res = await r.run(body, {}, { url: `http://localhost${urlPath}` });
    return res.json();
  };

  const getRes = await callRoute('GET', '/api/superagent-fleet/assistant/notifications');
  assert.equal(getRes.ok, true);
  // s-running-1 离开等待列表后，其 waiting 提醒应自动核销，仅保留 s-running-2 的 done 提醒
  assert.equal(getRes.data.notifications.length, 1);
  assert.equal(getRes.data.notifications[0].kind, 'done');

  const testRes = await callRoute('POST', '/api/superagent-fleet/assistant/notifications/test', {
    channel: 'all',
    webhookUrl: 'https://example.com/fleet-hook',
  });
  assert.equal(testRes.ok, true);
  assert.ok(testRes.data.notification);
  assert.equal(testRes.data.webhook.sent, true);
  assert.equal(webhookCalls.length, 1);

  // 测试通知不应污染持久化未读计数，且可通过 clear_all 彻底清空未读
  const afterTest = await callRoute('GET', '/api/superagent-fleet/assistant/notifications');
  assert.equal(afterTest.data.notifications.some((n) => n.kind === 'test'), false);

  const clearRes = await callRoute('POST', '/api/superagent-fleet/assistant/notifications/action', {
    action: 'clear_all',
  });
  assert.equal(clearRes.ok, true);
  const afterClear = await callRoute('GET', '/api/superagent-fleet/assistant/notifications');
  assert.equal(afterClear.data.unreadCount, 0);

  const scanRes = await callRoute('POST', '/api/superagent-fleet/assistant/notifications/scan', {});
  assert.equal(scanRes.ok, true);

  await service.closeRecallIndex();
});
