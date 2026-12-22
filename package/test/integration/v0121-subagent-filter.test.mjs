// v0.12.1 首页子 Agent 会话泄露双端护栏回归测试：
// 1. SessionAdapter.list() 透传 origin / parentSessionId，且 listSessionsForRecall 兜底过滤 subagent；
// 2. panelHome()、getBotChatStatus() 与 routerStatus() 均不混入 origin === 'subagent' 会话，同时保留普通会话与 side/rewind 分叉；
// 3. client.js 的 LiveFocusSection 与顶栏 attentionCount 同时拦截 origin === 'subagent' 与仅存于 byId（不在 ids）的 retained subagent 兜底行。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { SessionAdapter } from '../../host/sessions.js';
import { SuperagentFleetService } from '../../host/service.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..', '..');

test('SessionAdapter.list() 透传 origin 与 parentSessionId，且 listSessionsForRecall 兜底过滤 subagent', async () => {
  const controller = {
    async list() {
      return [
        { sessionId: 's-main', cwd: '/tmp/proj', running: true, agentAvailable: true, blank: false, updatedAt: 2000 },
        { sessionId: 's-sub', cwd: '/tmp/proj', running: true, agentAvailable: true, blank: false, origin: 'subagent', parentSessionId: 's-main', updatedAt: 3000 },
        { sessionId: 's-side', cwd: '/tmp/proj', running: false, agentAvailable: true, blank: false, origin: 'side', parentSessionId: 's-main', updatedAt: 2500 },
      ];
    },
  };
  const adapter = new SessionAdapter({ sessionController: controller });
  const list = await adapter.list();
  assert.equal(list.length, 3);
  assert.equal(list.find((x) => x.sessionId === 's-main').origin, null);
  assert.equal(list.find((x) => x.sessionId === 's-sub').origin, 'subagent');
  assert.equal(list.find((x) => x.sessionId === 's-sub').parentSessionId, 's-main');
  assert.equal(list.find((x) => x.sessionId === 's-side').origin, 'side');

  // 无 sessionQuery 时走 this.list() 兜底，必须剔除 subagent
  const recalled = await adapter.listSessionsForRecall({ allowedCwds: ['/tmp/proj'] });
  const ids = recalled.map((x) => x.sessionId);
  assert.ok(ids.includes('s-main'));
  assert.ok(ids.includes('s-side'));
  assert.ok(!ids.includes('s-sub'), 'listSessionsForRecall 兜底分支必须过滤 origin === subagent');
});

test('panelHome、Bot 直聊与 routerStatus 均过滤 origin === subagent 且保留普通与 side 会话', async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'fleet-v0121-subagent-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));

  const controlRoot = path.join(tmp, 'fleet-home');
  const projPath = path.join(tmp, 'proj-alpha');
  await mkdir(projPath, { recursive: true });

  const entries = [{ id: 'ws-alpha', path: projPath, title: 'proj-alpha', sessionIds: ['s-main', 's-sub'] }];
  const registry = {
    async create(p, title) {
      const found = entries.find((e) => path.resolve(e.path) === path.resolve(p));
      if (found) return found;
      const ws = { id: `ws-gen-${entries.length + 1}`, path: p, title: title ?? path.basename(p), sessionIds: [] };
      entries.push(ws);
      return ws;
    },
    get(id) { return entries.find((e) => e.id === id); },
    list() { return entries.slice(); },
    async resolveByPath(p) { return entries.find((e) => path.resolve(e.path) === path.resolve(p)) ?? undefined; },
  };

  const assistantPath = path.join(controlRoot, 'global-memory', 'assistant');
  const rawSessions = [
    { sessionId: 's-main', cwd: projPath, running: false, blank: false, origin: null, updatedAt: 1000, title: '正常主对话' },
    { sessionId: 's-sub', cwd: projPath, running: true, blank: false, origin: 'subagent', parentSessionId: 's-main', updatedAt: 9000, title: '后台子代理' },
    { sessionId: 's-side', cwd: projPath, running: false, blank: false, origin: 'side', parentSessionId: 's-main', updatedAt: 2000, title: '侧边分叉对话' },
    { sessionId: 's-asst-main', cwd: assistantPath, running: false, blank: false, origin: null, updatedAt: 1500, title: '助理主对话' },
    { sessionId: 's-asst-sub', cwd: assistantPath, running: true, blank: false, origin: 'subagent', parentSessionId: 's-asst-main', updatedAt: 9500, title: '助理子代理' },
    { sessionId: 's-ctrl-main', cwd: controlRoot, running: false, blank: false, origin: null, updatedAt: 1200, title: '主控对话' },
    { sessionId: 's-ctrl-sub', cwd: controlRoot, running: true, blank: false, origin: 'subagent', parentSessionId: 's-ctrl-main', updatedAt: 9900, title: '主控子代理' },
  ];

  const controller = {
    async list() { return rawSessions; },
    async state({ sessionId }) {
      const hit = rawSessions.find((x) => x.sessionId === sessionId);
      return { running: hit?.running === true, active: true, cursor: 1, pendingInput: [], queue: [] };
    },
    async events() { return { records: [] }; },
  };
  const sessions = new SessionAdapter({ sessionController: controller });

  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: registry,
    sessions,
    now: () => new Date('2026-12-22T03:00:00Z'),
  });
  await service.bootstrap({ controlRoot, confirmed: true });
  await service.adoptWorkspace({ workspaceId: 'ws-alpha', userConfirmed: true });

  const home = await service.panelHome();
  const activeIds = home.activeSessions.map((x) => x.sessionId);
  assert.ok(activeIds.includes('s-main'), '应保留普通项目会话');
  assert.ok(activeIds.includes('s-side'), '应保留 side 分叉会话');
  assert.ok(activeIds.includes('s-asst-main'), '应保留个人助理主会话');
  assert.ok(!activeIds.includes('s-sub'), 'panelHome.activeSessions 绝不能包含项目子 Agent 会话');
  assert.ok(!activeIds.includes('s-asst-sub'), 'panelHome.activeSessions 绝不能包含助理子 Agent 会话');
  assert.ok(!activeIds.includes('s-ctrl-sub'), 'panelHome.activeSessions 绝不能包含控制目录子 Agent 会话');

  const projRow = home.projects.find((p) => p.id === 'ws-alpha');
  assert.equal(projRow.runningCount, 0, '子 Agent 运行态不应计入项目 runningCount');
  assert.equal(projRow.latestSessionId, 's-side', '项目最新会话应跳过 subagent 取正常最新会话');
  assert.equal(home.assistantLatestSessionId, 's-asst-main', '个人助理最新会话应跳过 subagent');

  const router = await service.routerStatus();
  assert.equal(router.sessionCount, 1);
  assert.equal(router.latestSessionId, 's-ctrl-main');

  const bots = await service.home.listBots();
  const projBot = bots.find((b) => b.workspaceId === 'ws-alpha' || b.workspacePath === projPath);
  assert.ok(projBot);
  const chatStatus = await service.getBotChatStatus({ botId: projBot.id });
  assert.equal(chatStatus.chatSessionId, 's-side', '项目 Bot 直聊不应选中 subagent 会话');
});

test('client.js：isSubagentLiveSession 与 LiveFocusSection/顶栏角标双重拦截子 Agent 会话', async () => {
  const src = await readFile(path.join(root, 'package/client.js'), 'utf8');
  const start = src.indexOf('function isSubagentLiveSession');
  const end = src.indexOf('function LiveFocusSection', start);
  assert.ok(start > 0 && end > start, 'client.js 应定义 isSubagentLiveSession');
  const isSubagentLiveSession = vm.runInNewContext(
    `${src.slice(start, end)}\nisSubagentLiveSession;`,
    {},
    { timeout: 2000 },
  );

  const idSet = new Set(['s-normal', 's-side']);
  assert.equal(isSubagentLiveSession('s-sub-origin', { origin: 'subagent', cwd: '/p' }, idSet), true);
  assert.equal(isSubagentLiveSession('s-sub-origin', { origin: 'subagent', cwd: '/p' }, null), true);
  assert.equal(isSubagentLiveSession('s-retained-fallback', { cwd: '/p' }, idSet), true, '不在 ids 主列表中的 retained subagent 兜底行应被拦截');
  assert.equal(isSubagentLiveSession('s-normal', { cwd: '/p' }, idSet), false);
  assert.equal(isSubagentLiveSession('s-side', { origin: 'side', cwd: '/p' }, idSet), false);
  assert.equal(isSubagentLiveSession('s-before-ids-ready', { cwd: '/p' }, null), false, 'ids 尚未就绪时不应误杀普通会话');

  // 契约核验：LiveFocusSection 接收 liveSessionIds，顶栏角标调用 isSubagentLiveSession
  assert.match(src, /liveSessionIds:\s*liveSessionsState\?\.ids\s*\?\?\s*null/);
  const headerStart = src.indexOf('function FleetSessionHeaderUtilities');
  const headerEnd = src.indexOf('function FleetSessionBridgeDock', headerStart);
  assert.ok(headerStart > 0 && headerEnd > headerStart);
  assert.match(src.slice(headerStart, headerEnd), /isSubagentLiveSession\(sid,\s*meta,\s*idSet\)/);
});
