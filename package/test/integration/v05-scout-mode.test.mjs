import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { buildToolDefinitions } from '../../host/tools.js';
import { buildRouteTable } from '../../host/routes.js';
import { createScoutAgentStatusHandler, createScoutPreExecuteHandler } from '../../host/scout.js';

function createMockHarness(wsList) {
  const createdSessions = [];
  const prompts = [];
  let seq = 0;

  const workspaceRegistry = {
    list() {
      return wsList.map((w) => ({ ...w, sessionIds: [...(w.sessionIds ?? [])] }));
    },
    create(wsPath, title) {
      const ws = { id: `ws-auto-${wsList.length + 1}`, path: wsPath, title: title ?? path.basename(wsPath), sessionIds: [] };
      wsList.push(ws);
      return ws;
    },
  };

  const sessions = {
    async create({ workspaceId }) {
      seq += 1;
      const sessionId = `sess-${seq}`;
      const ws = wsList.find((w) => w.id === workspaceId);
      if (ws) {
        ws.sessionIds = ws.sessionIds ?? [];
        ws.sessionIds.push(sessionId);
      }
      const meta = { id: sessionId, workspaceId, cwd: ws?.path ?? '', title: '' };
      createdSessions.push(meta);
      return { sessionId };
    },
    async rename({ sessionId, title }) {
      const meta = createdSessions.find((s) => s.id === sessionId);
      if (meta) meta.title = title;
      return { ok: true };
    },
    async prompt({ sessionId, text }) {
      prompts.push({ sessionId, text });
      return { ok: true };
    },
    async list() {
      return {
        sessions: createdSessions.map((s) => ({
          id: s.id,
          cwd: s.cwd,
          title: s.title,
          updatedAt: Date.now(),
          runtime: { state: 'idle' },
        })),
      };
    },
    async get(sessionId) {
      return createdSessions.find((s) => s.id === sessionId) ?? null;
    },
    async events({ sessionId }) {
      return {
        records: [
          {
            event: {
              seq: 2,
              type: 'assistant/message',
              data: { message: { content: [{ type: 'text', text: `兜底调研摘要(${sessionId})` }] } },
            },
          },
        ],
      };
    },
  };

  return { workspaceRegistry, sessions, createdSessions, prompts };
}

test('v0.5.0 Scout Mode 全链路：发起只读探路 -> 拦截写工具 -> fleet_scout_report 呈批停机 -> panelHome 浮出提案 -> 原地热缓存转正开干', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-v05-int-'));
  const projDir = path.join(root, 'demo-app');
  const controlRoot = path.join(root, 'control');
  await mkdir(projDir, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  execFileSync('git', ['init', '-b', 'main'], { cwd: projDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: projDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: projDir, stdio: 'ignore' });
  await writeFile(path.join(projDir, 'README.md'), '# Demo App\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: projDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: projDir, stdio: 'ignore' });

  const wsList = [{ id: 'ws-demo', path: projDir, title: 'demo-app', sessionIds: [] }];
  const { workspaceRegistry, sessions, prompts } = createMockHarness(wsList);

  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry,
    sessions,
    scout: { timeoutMs: 0 },
  });
  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-demo' });

  // 制造一条待确认新建 Bot 提案，验证统一呈批台同时浮出提案
  await service.proposeBotCreation({
    name: '安全审计官',
    description: '检查接口权限与注入风险',
    instructions: '重点关注越权和注入',
  });

  // 1. 发射 Scout 只读探路
  const launched = await service.launchSession({
    workspaceId: 'ws-demo',
    text: '先帮我探路排查 demo-app 现状',
    scout: true,
    originSessionId: 'origin-1',
  });
  assert.equal(launched.ok, true);
  assert.equal(launched.mode, 'scout');
  assert.ok(launched.scoutRun?.id);
  assert.equal(launched.scoutRun.status, 'scouting');
  assert.match(launched.title, /^\[探路\]/);
  assert.match(prompts[0].text, /\[Scout Mode｜先遣只读探路\]/);
  // Scout 模式不触发 originSessionId 的自动跳屏（留在主控台等呈批）
  const jumpCheck = await service.consumePendingJump({ sessionId: 'origin-1' });
  assert.equal(jumpCheck.jump, null);

  // 2. tools/pre-execute 拦截写/Shell/ask_user_question，放行 fleet_git_inspect
  const preExec = createScoutPreExecuteHandler(service.scout);
  const allowNext = async () => ({ kind: 'allow' });
  const deniedBash = await preExec({ name: 'bash', arguments: { command: 'rm -rf .' }, agent: { id: launched.sessionId } }, allowNext);
  assert.equal(deniedBash.kind, 'deny');
  const allowedGit = await preExec({ name: 'fleet_git_inspect', arguments: { subcommand: 'status' }, agent: { id: launched.sessionId } }, allowNext);
  assert.equal(allowedGit.kind, 'allow');

  // 3. 工具集校验：fleet_git_inspect 可读真实 git，fleet_scout_report 仅对 Scout 会话可见并调用 concludeTurn()
  const tools = buildToolDefinitions(service);
  const gitTool = tools.find((x) => x.name === 'fleet_git_inspect');
  const reportTool = tools.find((x) => x.name === 'fleet_scout_report');
  assert.ok(gitTool && reportTool);
  assert.equal(reportTool.registrationOptions.when({ agent: { id: launched.sessionId } }), true);
  assert.equal(reportTool.registrationOptions.when({ agent: { id: 'other-sess' } }), false);

  const gitRes = await gitTool.execute({ subcommand: 'log', limit: 3 }, { agent: { id: launched.sessionId } });
  assert.equal(gitRes.ok, true);
  assert.match(gitRes.output, /init/);

  let concluded = false;
  const repRes = await reportTool.execute({
    summary: '已摸清 demo-app 结构，建议先补齐配置校验。',
    findings: ['仓库干净，包含 README.md'],
    files: ['README.md'],
    options: [
      { id: 'opt-a', title: '轻量补齐校验', description: '改动最小', recommended: true, prompt: '按最小改动实现校验' },
      { id: 'opt-b', title: '完整重构配置层', description: '改动较大' },
    ],
    risks: ['需兼容旧配置'],
  }, {
    agent: { id: launched.sessionId },
    concludeTurn() { concluded = true; },
  });
  assert.equal(repRes.ok, true);
  assert.equal(concluded, true);
  assert.equal(service.isScoutSession(launched.sessionId), false, '提交呈批卡后应解除只读锁');

  // 4. panelHome 统一呈批台浮出 Scout 呈批卡与建 Bot 提案
  const home = await service.panelHome();
  assert.equal(home.scoutRuns.length, 1);
  assert.equal(home.scoutRuns[0].status, 'ready');
  assert.equal(home.scoutRuns[0].report.options.length, 2);
  assert.equal(home.pendingInbox.botCreationProposals.length, 1);
  assert.equal(home.pendingConfirmations, 2); // 1 ready scout + 1 bot proposal

  // 5. 通过 HTTP 路由批准开干：在同一个 sessionId 原地热缓存转正
  const routes = buildRouteTable(service);
  const approveRoute = routes.find((r) => r.method === 'POST' && r.path === '/api/superagent-fleet/scouts/approve');
  const listRoute = routes.find((r) => r.method === 'GET' && r.path === '/api/superagent-fleet/scouts');
  assert.ok(approveRoute && listRoute);

  const approveResp = await approveRoute.run({ runId: launched.scoutRun.id, optionId: 'opt-a' });
  const approveJson = await approveResp.json();
  assert.equal(approveJson.ok, true);
  assert.equal(approveJson.data.sessionId, launched.sessionId, '批准后必须复用原热上下文 sessionId');
  assert.equal(prompts.length, 2);
  assert.equal(prompts[1].sessionId, launched.sessionId);
  assert.match(prompts[1].text, /原地转正执行/);
  assert.match(prompts[1].text, /轻量补齐校验/);

  const activeListJson = await (await listRoute.run({}, {}, { url: 'http://localhost/api/superagent-fleet/scouts' })).json();
  assert.equal(activeListJson.data.length, 0, '已批准的探路卡不再留在待拍板列表');

  // 6. agent/status 空闲兜底收敛：模型未调 fleet_scout_report 直接 idle 时自动转为 ready
  const launched2 = await service.launchSession({
    workspaceId: 'ws-demo',
    text: '二次探路测试空闲兜底',
    scout: true,
  });
  const onStatus = createScoutAgentStatusHandler(service);
  onStatus({ agent: { id: launched2.sessionId }, status: 'running' });
  onStatus({ agent: { id: launched2.sessionId }, status: 'idle' });
  await new Promise((r) => setTimeout(r, 30));
  const afterIdle = await service.listScoutRuns();
  const run2 = afterIdle.find((r) => r.id === launched2.scoutRun.id);
  assert.equal(run2?.status, 'ready');
  assert.match(run2?.report?.summary ?? '', /兜底调研摘要/);

  // 驳回关闭
  const dismissRoute = routes.find((r) => r.method === 'POST' && r.path === '/api/superagent-fleet/scouts/dismiss');
  const disJson = await (await dismissRoute.run({ runId: launched2.scoutRun.id })).json();
  assert.equal(disJson.ok, true);
  assert.equal(disJson.data.run.status, 'dismissed');
});
