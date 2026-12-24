// v0.3.0 Launchpad & Pure Teleport 集成测试：
// 覆盖纯净跳转、归一化工作区直配、纯跳转空白开框、歧义候选、沙箱兜底、专家 Bot 边界、
// 同工作区并发多会话、jump-poll 一次性消费、.memory/NOW.md 全景与智能参谋、项目 Bot 直聊。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../../host/service.js';
import { buildToolDefinitions } from '../../host/tools.js';
import { buildRouteTable } from '../../host/routes.js';

const FIXED = new Date('2026-11-27T12:00:00Z');

function fakeRegistry(entries) {
  let seq = 0;
  return {
    async create(p, title) {
      const found = entries.find((e) => path.resolve(e.path) === path.resolve(p));
      if (found) return found;
      const ws = { id: `ws-gen-${++seq}`, path: p, title: title ?? path.basename(p), sessionIds: [] };
      entries.push(ws);
      return ws;
    },
    get(id) { return entries.find((e) => e.id === id); },
    list() { return entries.slice(); },
    async resolveByPath(p) { return entries.find((e) => path.resolve(e.path) === path.resolve(p)) ?? undefined; },
  };
}

function fakeSessions(registry) {
  const store = new Map();
  let seq = 0;
  const calls = { created: [], renamed: [], prompts: [], selectModel: [], sequence: [] };
  let catalog = {
    default: { provider: 'ds', model: 'deepseek-chat' },
    routableProviders: ['ds'],
    groups: [
      {
        provider: 'ds',
        name: 'DeepSeek',
        models: [
          { model: 'deepseek-chat', name: 'Chat', efforts: [] },
          { model: 'deepseek-reasoner', name: 'Reasoner', efforts: ['low', 'high'] },
        ],
      },
    ],
    failures: [],
  };
  let selectModelImpl = null;
  return {
    calls,
    store,
    setCatalog(next) { catalog = next; },
    setSelectModelImpl(fn) { selectModelImpl = fn; },
    async modelCatalog() { return catalog; },
    async selectModel(req) {
      calls.sequence.push('selectModel');
      calls.selectModel.push(req);
      if (selectModelImpl) return selectModelImpl(req);
      const s = store.get(req.sessionId);
      if (s) s.model = { provider: req.provider, model: req.model, ...(req.reasoningEffort ? { reasoningEffort: req.reasoningEffort } : {}) };
      return { selected: { provider: req.provider, model: req.model, ...(req.reasoningEffort ? { reasoningEffort: req.reasoningEffort } : {}) }, scope: 'session' };
    },
    async list() {
      return [...store.values()].map((s) => ({
        sessionId: s.sessionId,
        cwd: s.cwd,
        title: s.title,
        running: s.running,
        blank: s.blank,
        updatedAt: s.updatedAt,
        agentAvailable: true,
      }));
    },
    async get(sessionId) {
      const s = store.get(sessionId);
      return s ? { sessionId: s.sessionId, cwd: s.cwd, title: s.title, running: s.running, agentAvailable: true } : null;
    },
    async runtimeOf(sessionId) {
      const s = store.get(sessionId);
      if (!s) return { sessionId, exists: false, running: false, active: false, pendingInput: [], runtime: 'stale' };
      return {
        sessionId,
        exists: true,
        running: s.running,
        active: true,
        pendingInput: s.pendingInput ?? [],
        runtime: s.waitingUser ? 'waiting-user' : (s.running ? 'running' : 'idle'),
      };
    },
    async create(request) {
      const sessionId = request.sessionId ?? `session-${String(++seq).padStart(3, '0')}`;
      const ws = request.workspaceId ? registry.get(request.workspaceId) : null;
      const cwd = request.cwd ?? ws?.path ?? '/tmp/unknown';
      const entry = {
        sessionId,
        cwd,
        title: null,
        running: false,
        waitingUser: false,
        blank: true,
        pendingInput: [],
        events: [],
        updatedAt: FIXED.getTime() + seq * 1000,
      };
      store.set(sessionId, entry);
      if (ws && Array.isArray(ws.sessionIds) && !ws.sessionIds.includes(sessionId)) {
        ws.sessionIds.push(sessionId);
      }
      calls.sequence.push('create');
      calls.created.push(request);
      return { sessionId, agentPreset: request.agentPreset ?? null };
    },
    async rename({ sessionId, title }) {
      const s = store.get(sessionId);
      if (s) s.title = title;
      calls.renamed.push({ sessionId, title });
      return { title, seq: 1 };
    },
    async prompt({ sessionId, requestId, mode, text }) {
      const s = store.get(sessionId);
      s.blank = false;
      s.running = true;
      s.events.push({
        event: {
          seq: s.events.length + 1,
          type: 'user/message',
          data: { source: { rpcId: requestId }, content: [{ type: 'text', text }] },
        },
      });
      calls.sequence.push('prompt');
      calls.prompts.push({ sessionId, requestId, mode, text });
      return { accepted: true };
    },
    async events({ sessionId }) {
      return { records: store.get(sessionId)?.events ?? [], hasMore: false };
    },
    async isIdle(sessionId) {
      return !store.get(sessionId)?.running;
    },
    async isBlankSession(sessionId) {
      return store.get(sessionId)?.blank === true;
    },
  };
}

function makeFakeLlm(handler) {
  return {
    async prepareCall(req) {
      return {
        config: { provider: req.provider, model: req.model },
        async *stream(opts) {
          const text = opts.messages[0].content[0].text;
          const out = typeof handler === 'function' ? handler(text, opts.system) : handler;
          yield { type: 'text-delta', index: 0, text: typeof out === 'string' ? out : JSON.stringify(out) };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  };
}

function defaultFakeLlm() {
  return makeFakeLlm((text) => {
    if (/端午|日期|天气/.test(text)) {
      return { workspace: 'sandbox', isPureNav: false, tier: 'fast', confidence: 0.95, reason: '临时查询' };
    }
    if (/看一下进度/.test(text)) {
      return { workspace: 'ws-research', alternatives: ['ws-gen-2', 'ws-dsh'], isPureNav: false, tier: 'fast', confidence: 0.35, reason: '多候选待确认' };
    }
    if (/arXiv|播客|research|deepresearch/i.test(text)) {
      return { workspace: 'ws-research', isPureNav: false, tier: 'standard', confidence: 0.92, reason: '研究工作区' };
    }
    if (/dsh/i.test(text)) {
      return { workspace: 'ws-dsh', isPureNav: false, tier: 'standard', confidence: 0.9, reason: '框架开发' };
    }
    return { workspace: 'sandbox', isPureNav: false, tier: 'fast', confidence: 0.85, reason: '默认沙箱' };
  });
}

async function setupEnv(t, { getLlm = () => defaultFakeLlm() } = {}) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fleet-v03-tp-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wsResearch = path.join(scratch, 'my-deep-research');
  const wsDsh = path.join(scratch, 'dsh');
  await mkdir(path.join(wsResearch, '.memory'), { recursive: true });
  await mkdir(wsDsh, { recursive: true });
  await writeFile(
    path.join(wsResearch, '.memory', 'NOW.md'),
    '# NOW\n\n> 更新日期：2026-11-27\n\n## 当前主线\n- 完成论文 RSS 抓取去重\n- 收尾每日播客生成脚本\n\n## 下一步待办\n- [ ] 补齐 arXiv API 重试退避\n- [ ] 校验本地 Whisper 模型路径\n',
    'utf8',
  );
  await writeFile(
    path.join(wsDsh, 'README.md'),
    '# DSH\n\nDeepSeek Harness 插件宿主与客户端工作台。\n',
    'utf8',
  );

  const registry = fakeRegistry([
    { id: 'ws-research', path: wsResearch, title: 'my-deep-research', sessionIds: [] },
    { id: 'ws-dsh', path: wsDsh, title: 'dsh', sessionIds: [] },
  ]);
  const sessions = fakeSessions(registry);
  const service = new SuperagentFleetService({
    controlRoot: path.join(scratch, 'fleet-home'),
    workspaceRegistry: registry,
    sessions,
    getLlm,
    now: () => FIXED,
  });
  await service.bootstrap();
  await service.adoptWorkspace({ workspaceId: 'ws-research' });
  await service.adoptWorkspace({ workspaceId: 'ws-dsh' });
  return { scratch, wsResearch, wsDsh, registry, sessions, service };
}

test('零污染纯净跳转：不注入项目 Bot 记忆或护栏，不创建 docs/active 与 plan.md', async (t) => {
  const { service, sessions, wsResearch } = await setupEnv(t);
  const projBot = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'ws-research').projectBotId;
  await service.addFleetMemory({ botId: projBot, kind: 'rule', content: '绝对不该泄漏给目标工作区的私房话' });

  const launched = await service.launchSession({
    text: '我想去 my deepresearch 讨论记忆架构与播客脚本',
  });
  assert.equal(launched.ok, true);
  assert.equal(launched.mode, 'session');
  assert.equal(launched.workspaceId, 'ws-research');
  assert.equal(sessions.calls.prompts.length, 1);
  assert.equal(sessions.calls.prompts[0].text, '我想去 my deepresearch 讨论记忆架构与播客脚本');
  assert.ok(!sessions.calls.prompts[0].text.includes('绝对不该泄漏'));
  assert.ok(!sessions.calls.prompts[0].text.includes('plan.md'));
  assert.equal(existsSync(path.join(wsResearch, 'docs', 'active')), false);
  assert.equal(existsSync(path.join(service.controlRoot, 'registry.json')), false);
});

test('纯导航跳转返回 blank，不发送多余开场消息', async (t) => {
  const { service, sessions } = await setupEnv(t);
  const res = await service.launchSession({ text: '我想去 dsh 改一下' });
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'blank');
  assert.equal(res.workspaceId, 'ws-dsh');
  assert.equal(sessions.calls.prompts.length, 0);
});

test('专家 Bot 校验、未知意图沙箱兜底、歧义返回 candidates', async (t) => {
  const { service, registry, scratch } = await setupEnv(t);
  const projBot = (await service.listDiscoveredWorkspaces()).find((w) => w.id === 'ws-dsh').projectBotId;
  const expert = (await service.createFleetBot({ name: '架构专家', kind: 'expert' })).bot;

  // 显式指定项目 Bot（跨项目借脑）与 expert Bot 均放行，并登记会话授权
  const okProj = await service.launchSession({ workspaceId: 'ws-dsh', text: '对齐博客规范', botIds: [projBot] });
  assert.equal(okProj.mode, 'session');
  assert.equal(await service.isBotSummonedInSession(okProj.sessionId, projBot), true);

  const okExpert = await service.launchSession({ workspaceId: 'ws-dsh', text: '做个架构评审', expertBotIds: [expert.id] });
  assert.equal(okExpert.mode, 'session');
  assert.equal(await service.isBotSummonedInSession(okExpert.sessionId, expert.id), true);

  // 无项目归属提问自动进入个人助理（二元模型）
  const sb = await service.launchSession({ text: '帮我查一下明年端午节是星期几' });
  assert.equal(sb.ok, true);
  assert.equal(sb.mode, 'session');
  assert.equal(sb.isAssistant, true);
  assert.equal(sb.workspaceName, '个人助理');

  // 2. LLM 不可用且双同名关键词触发 candidates 澄清；低置信度则平滑直进个人助理
  const wsResearchV2 = path.join(scratch, 'my-deep-research-v2');
  await mkdir(wsResearchV2, { recursive: true });
  await registry.create(wsResearchV2, 'my-deep-research-v2');
  const ambigLowConf = await service.launchSession({ text: '打开 research 看一下进度' });
  assert.equal(ambigLowConf.ok, true);
  assert.equal(ambigLowConf.mode, 'session');
  assert.equal(ambigLowConf.isAssistant, true, '低置信度不再弹 candidates 拦住用户，直接进个人助理');

  const noLlmColEnv = await setupEnv(t, { getLlm: () => null });
  const wsResearchCol = path.join(noLlmColEnv.scratch, 'my-deep-research-v2');
  await mkdir(wsResearchCol, { recursive: true });
  await noLlmColEnv.registry.create(wsResearchCol, 'my-deep-research-v2');
  const ambig = await noLlmColEnv.service.launchSession({ text: '打开 my-deep-research-v2 看一下进度' });
  assert.equal(ambig.ok, true);
  assert.equal(ambig.mode, 'candidates');
  assert.ok(ambig.candidates.some((c) => c.workspaceId === 'ws-research'));
  assert.ok(ambig.candidates.some((c) => c.workspaceId === 'assistant'));
});

test('同工作区支持多会话并发，不存在 WORKSPACE_BUSY 阻塞', async (t) => {
  const { service } = await setupEnv(t);
  const [a, b] = await Promise.all([
    service.launchSession({ workspaceId: 'ws-dsh', text: '任务一：修前端样式' }),
    service.launchSession({ workspaceId: 'ws-dsh', text: '任务二：跑接口单测' }),
  ]);
  assert.equal(a.mode, 'session');
  assert.equal(b.mode, 'session');
  assert.notEqual(a.sessionId, b.sessionId);
});

test('fleet_jump 工具与 jump-poll 一次性消费闭环', async (t) => {
  const { service, sessions } = await setupEnv(t);
  const router = await sessions.create({ cwd: service.controlRoot });
  const tools = buildToolDefinitions(service);
  const jumpTool = tools.find((x) => x.name === 'fleet_jump');

  const res = await jumpTool.execute(
    { text: '优化 my deepresearch 播客脚本' },
    { agent: { id: router.sessionId } },
  );
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'session');
  assert.equal(res.workspaceId, 'ws-research');

  // jump-poll 路由首次消费拿到跳转目标，第二次为 null
  const routes = buildRouteTable(service);
  const pollRoute = routes.find((r) => r.path === '/api/superagent-fleet/jump-poll');
  const r1 = await (await pollRoute.run({}, {}, { url: `http://localhost/api/superagent-fleet/jump-poll?sessionId=${router.sessionId}` })).json();
  assert.equal(r1.ok, true);
  assert.equal(r1.data.jump.sessionId, res.sessionId);

  const r2 = await (await pollRoute.run({}, {}, { url: `http://localhost/api/superagent-fleet/jump-poll?sessionId=${router.sessionId}` })).json();
  assert.equal(r2.data.jump, null);
});

test('panelHome 全景提取 .memory/NOW.md 与 0-Token 行动建议 + advisor 降级简报 + project Bot 直聊', async (t) => {
  const { service, sessions, wsDsh } = await setupEnv(t);
  // 造一个等待用户回答的会话与一个运行中的会话
  const sWait = await sessions.create({ cwd: wsDsh, workspaceId: 'ws-dsh' });
  const waitEntry = sessions.store.get(sWait.sessionId);
  waitEntry.blank = false;
  waitEntry.waitingUser = true;
  waitEntry.pendingInput = [{ prompt: '确认迁移方案 A 还是 B？' }];

  const sRun = await sessions.create({ cwd: wsDsh, workspaceId: 'ws-dsh' });
  const runEntry = sessions.store.get(sRun.sessionId);
  runEntry.blank = false;
  runEntry.running = true;

  const home = await service.panelHome();
  assert.equal(home.ok, true);
  assert.equal(home.defaultHomeScreen, true);
  assert.equal(home.activeSessions.length, 2);
  assert.equal(home.activeSessions[0].sessionId, sWait.sessionId, '等待拍板的会话排在最前');
  assert.equal(home.activeSessions[0].pendingQuestion, '确认迁移方案 A 还是 B？');

  const researchProj = home.projects.find((p) => p.id === 'ws-research');
  assert.equal(researchProj.nowDigest.updatedDate, '2026-11-27');
  assert.ok(researchProj.nowDigest.summaryItems.some((x) => x.includes('RSS')));
  assert.ok(researchProj.nowDigest.todoItems.some((x) => x.includes('arXiv')));

  assert.ok(home.suggestions.some((s) => s.kind === 'waiting' && s.sessionId === sWait.sessionId));
  assert.ok(home.suggestions.some((s) => s.kind === 'memory-todo' && s.workspaceId === 'ws-research'));

  // 智能参谋生成：假会话未回复时快速安全降级为 deterministic 简报
  const briefing = await service.generateSmartBriefing({ timeoutMs: 100 });
  assert.equal(briefing.ok, true);
  assert.equal(briefing.source, 'deterministic');
  assert.ok(Array.isArray(briefing.items) && briefing.items.length >= 1);

  // 智能参谋 LLM JSON 解析路径验证
  const origPrompt = sessions.prompt;
  sessions.prompt = async (req) => {
    const res = await origPrompt(req);
    const s = sessions.store.get(req.sessionId);
    s.running = false;
    s.events.push({
      event: {
        seq: s.events.length + 1,
        type: 'assistant/message',
        data: {
          message: {
            content: [{
              type: 'text',
              text: JSON.stringify({
                headline: '优先响应 DSH 等待审批的迁移提问，其次推进 my-deep-research',
                items: [
                  {
                    priority: 'high',
                    workspaceId: 'ws-research',
                    title: '补齐 arXiv API 重试退避',
                    reason: '来自 NOW.md 待办',
                    prompt: '推进 arXiv API 重试退避实现',
                  },
                ],
              }),
            }],
          },
        },
      },
    });
    return res;
  };
  const llmBriefing = await service.generateSmartBriefing({ timeoutMs: 1000 });
  sessions.prompt = origPrompt;
  assert.equal(llmBriefing.ok, true);
  assert.equal(llmBriefing.source, 'llm');
  assert.match(llmBriefing.headline, /my-deep-research/);
  assert.equal(llmBriefing.items[0].workspaceId, 'ws-research');

  // project Bot 直聊不再报错 CHAT_UNSUPPORTED
  const projBotId = researchProj.projectBotId;
  const chatStatus = await service.getBotChatStatus({ botId: projBotId });
  assert.equal(chatStatus.supported, true);
  const chatCreated = await service.ensureBotChatSession({ botId: projBotId });
  assert.equal(chatCreated.created, true);
  assert.equal(sessions.store.get(chatCreated.sessionId).cwd, researchProj.path);
});

test('panelHome 返回已完成会话与沙箱会话且 launchSession 附带 matchReason', async (t) => {
  const { service, sessions, wsDsh } = await setupEnv(t);

  // launchSession 返回精确的 matchReason
  const rName = await service.launchSession({ text: '去 dsh' });
  assert.equal(rName.mode, 'blank');
  assert.equal(rName.matchReason, 'name');
  const rLlm = await service.launchSession({ text: '推进 arXiv API 重试退避' });
  assert.equal(rLlm.matchReason, 'llm');
  const rSandbox = await service.launchSession({ text: '帮我查一个无关的临时日期' });
  assert.equal(rSandbox.isAssistant, true);
  assert.equal(rSandbox.matchReason, 'assistant');

  // 历史沙箱目录里的旧会话仍可在 panelHome() 中查看
  const oldSandboxPath = service.home.effectiveSandboxPath(await service.home.readSettings());
  const legacySbSess = await sessions.create({ cwd: oldSandboxPath });
  const legacySbEntry = sessions.store.get(legacySbSess.sessionId);
  legacySbEntry.blank = false;
  legacySbEntry.running = false;
  legacySbEntry.events.push({
    event: {
      seq: 1,
      type: 'assistant/message',
      data: { message: { content: [{ type: 'text', text: '历史沙箱回复' }] } },
    },
  });

  // 将上面跑起来的两个会话标记为已跑完（idle）并带出一条回复摘要
  for (const sid of [rLlm.sessionId, rSandbox.sessionId]) {
    const s = sessions.store.get(sid);
    s.running = false;
    s.events.push({
      event: {
        seq: s.events.length + 1,
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text: `已完成处理 ${sid}` }] } },
      },
    });
  }

  // 再造 1 个仍在运行的老会话，验证 running 优先级不被新 idle 挤掉
  const oldRun = await sessions.create({ cwd: wsDsh, workspaceId: 'ws-dsh' });
  const oldEntry = sessions.store.get(oldRun.sessionId);
  oldEntry.blank = false;
  oldEntry.running = true;
  oldEntry.updatedAt = 1000;

  const home = await service.panelHome();
  assert.equal(home.activeSessions[0].sessionId, oldRun.sessionId);
  assert.equal(home.activeSessions[0].running, true);
  const completedIds = home.activeSessions.filter((s) => !s.running && !s.waitingUser).map((s) => s.sessionId);
  assert.ok(completedIds.includes(rLlm.sessionId), '应保留已完成项目会话');
  assert.ok(completedIds.includes(rSandbox.sessionId), '应保留已完成个人助理会话');
  assert.ok(completedIds.includes(legacySbSess.sessionId), '应保留历史沙箱会话供回看');
  const sandboxRow = home.activeSessions.find((s) => s.sessionId === legacySbSess.sessionId);
  assert.equal(sandboxRow.isSandbox, true);
  assert.match(sandboxRow.lastSummary, /历史沙箱回复/);
});

test('LLM 路由器平滑沙箱兜底、数字编号识别、工作区路由配置与诊断', async (t) => {
  // 1. 路由不可用时：无名称命中不再拦路弹 candidates，直接进个人助理并标 routerDegraded；名称命中退回 fallback
  const noLlmEnv = await setupEnv(t, { getLlm: () => null });
  const sbDirect = await noLlmEnv.service.launchSession({ text: '做点通用分析' });
  assert.equal(sbDirect.mode, 'session');
  assert.equal(sbDirect.isAssistant, true);
  assert.equal(sbDirect.routerDegraded, true);
  assert.equal(sbDirect.routerError, 'llm_unavailable');

  const fbName = await noLlmEnv.service.launchSession({ text: '帮我修改 dsh 的界面样式' });
  assert.equal(fbName.mode, 'session');
  assert.equal(fbName.workspaceId, 'ws-dsh');
  assert.equal(fbName.matchReason, 'fallback');
  assert.equal(fbName.routerDegraded, true);

  // 关闭 AI 路由开关 → 正常走个人助理，不算降级异常
  await noLlmEnv.service.updateSettings({ modelRouting: { routerEnabled: false } });
  const disabledRoute = await noLlmEnv.service.routeIntent({ text: '做点通用分析' });
  assert.equal(disabledRoute.kind, 'assistant');
  assert.equal(disabledRoute.source, 'disabled');
  assert.equal(Boolean(disabledRoute.routerDegraded), false);

  // 2. 低置信度 (< 0.5) 平滑进个人助理并记录 lowConfidence
  const lowConfEnv = await setupEnv(t, {
    getLlm: () => makeFakeLlm({ target: 1, tier: 'standard', confidence: 0.35, reason: '不确定' }),
  });
  const lowRes = await lowConfEnv.service.routeIntent({ text: '修一下那个地方' });
  assert.equal(lowRes.kind, 'assistant');
  assert.equal(lowRes.lowConfidence, true);

  // 3. 工作区路由配置（名片 + 别名 + 话题 + 档位）+ 密钥拦截 + 数字编号路由 + 诊断
  const numEnv = await setupEnv(t, {
    getLlm: () => makeFakeLlm((_text, sys) => {
      if (/车队|路由重构/.test(_text) && /2 \| dsh/.test(sys) && /别名: 车队/.test(sys)) {
        return { target: 2, isPureNav: false, confidence: 0.94, reason: '命中工作区别名与话题' };
      }
      return { target: 0, isPureNav: false, confidence: 0.85, reason: '沙箱' };
    }),
  });
  await assert.rejects(
    () => numEnv.service.updateWorkspaceRouting({ workspaceId: 'ws-dsh', aliases: ['sk-1234567890abcdef1234'] }),
    (e) => e.code === 'SECRET_DETECTED',
  );
  const updRt = await numEnv.service.updateWorkspaceRouting({
    workspaceId: 'ws-dsh',
    routingProfile: 'DSH 车队插件主仓',
    aliases: '车队, fleet',
    topics: '路由重构, 发射台',
    tier: 'deep',
  });
  assert.equal(updRt.ok, true);
  assert.deepEqual(updRt.aliases, ['车队', 'fleet']);
  assert.deepEqual(updRt.topics, ['路由重构', '发射台']);
  assert.equal(updRt.tier, 'deep');

  // 别名纯导航 0ms 直达
  const aliasPureNav = await numEnv.service.routeIntent({ text: '去车队' });
  assert.equal(aliasPureNav.kind, 'workspace');
  assert.equal(aliasPureNav.workspaceId, 'ws-dsh');
  assert.equal(aliasPureNav.isPureNav, true);
  assert.equal(aliasPureNav.source, 'name');

  // 数字编号 target: 2 正确解析为 ws-dsh
  const numHit = await numEnv.service.routeIntent({ text: '优化一下路由重构逻辑' });
  assert.equal(numHit.kind, 'workspace');
  assert.equal(numHit.workspaceId, 'ws-dsh');
  assert.equal(numHit.source, 'llm');

  // testModelRouting 自定义文本与人话诊断
  const testOk = await numEnv.service.testModelRouting({ text: '优化一下路由重构逻辑' });
  assert.equal(testOk.ok, true);
  assert.equal(testOk.result.workspaceId, 'ws-dsh');
  assert.equal(testOk.diagnosis, null);

  // 4. route-preview 路由透传 AbortSignal 中断上游 LLM 调用
  let sawAbort = false;
  const abortEnv = await setupEnv(t, {
    getLlm: () => ({
      async prepareCall(req) {
        return {
          config: { provider: req.provider, model: req.model },
          async *stream(opts) {
            await new Promise((resolve) => {
              if (opts.signal.aborted) { sawAbort = true; resolve(); return; }
              opts.signal.addEventListener('abort', () => { sawAbort = true; resolve(); }, { once: true });
            });
          },
        };
      },
    }),
  });
  const abortRoutes = buildRouteTable(abortEnv.service);
  const previewRoute = abortRoutes.find((r) => r.path === '/api/superagent-fleet/route-preview');
  const ac = new AbortController();
  const reqPromise = previewRoute.run({ text: '长句子需要取消掉' }, {}, { url: 'http://localhost/api/superagent-fleet/route-preview', signal: ac.signal });
  setTimeout(() => ac.abort(new Error('client cancelled')), 20);
  const abortedResp = await (await reqPromise).json();
  assert.equal(sawAbort, true, 'route-preview 应把 request.signal 透传到底层 LLM');
  assert.equal(abortedResp.ok, false);

  // 5. tieringEnabled=false 时返回 tier:null 且不调 selectModel；routerModel 独立生效
  const env = await setupEnv(t, {
    getLlm: () => makeFakeLlm({ workspace: 'ws-research', isPureNav: false, tier: 'fast', confidence: 0.95, reason: '快问' }),
  });
  await env.service.updateSettings({
    modelRouting: {
      routerEnabled: true,
      routerModel: { provider: 'ds', model: 'deepseek-chat' },
      tieringEnabled: false,
      tiers: {
        fast: { provider: 'ds', model: 'deepseek-chat' },
        standard: { provider: 'ds', model: 'deepseek-reasoner', reasoningEffort: 'low' },
        deep: { provider: 'ds', model: 'deepseek-reasoner', reasoningEffort: 'high' },
      },
      workspaceTiers: { 'ws-research': 'deep' },
    },
  });
  const previewNoTier = await env.service.routeIntent({ text: '继续整理研究笔记' });
  assert.equal(previewNoTier.kind, 'workspace');
  assert.equal(previewNoTier.tier, null, '关闭按难度切模型时不返回档位');
  env.sessions.calls.sequence.length = 0;
  const rNoTier = await env.service.launchSession({ text: '继续整理研究笔记', tier: 'deep' });
  assert.equal(rNoTier.tier, null);
  assert.equal(rNoTier.model, null);
  assert.deepEqual(env.sessions.calls.sequence, ['create', 'prompt']);
  assert.ok((await env.service.panelHome()).modelRouting, 'panelHome 应暴露 modelRouting 供前端控制档位展示');

  // 6. 开启 tieringEnabled 后：档位选择顺序、优先级（显式 > workspaceTiers > LLM 建议）与 selectModel 失败不阻断
  await env.service.updateSettings({
    routingRules: ['灵感类话题 → my-deep-research'],
    modelRouting: {
      routerEnabled: true,
      routerModel: { provider: 'ds', model: 'deepseek-chat' },
      tieringEnabled: true,
      tiers: {
        fast: { provider: 'ds', model: 'deepseek-chat' }, // 与 catalog.default 相同 → 跳过 selectModel
        standard: { provider: 'ds', model: 'deepseek-reasoner', reasoningEffort: 'low' },
        deep: { provider: 'ds', model: 'deepseek-reasoner', reasoningEffort: 'high' },
      },
      workspaceTiers: { 'ws-research': 'standard' },
    },
  });

  // LLM 建议 fast，但 workspaceTiers 固定 standard；且显式传 deep 时应胜过 workspaceTiers
  env.sessions.calls.sequence.length = 0;
  const rDeep = await env.service.launchSession({
    text: '深度重构研究流程',
    tier: 'deep',
    routeSuggestion: { workspaceId: 'ws-dsh', tier: 'fast' },
  });
  assert.equal(rDeep.tier, 'deep');
  assert.deepEqual(rDeep.model, { provider: 'ds', model: 'deepseek-reasoner', reasoningEffort: 'high' });
  assert.deepEqual(env.sessions.calls.sequence, ['create', 'selectModel', 'prompt']);
  assert.equal((await env.sessions.modelCatalog()).default.model, 'deepseek-chat');

  // 写入了纠正日志（含字数与来源遥测）
  const logRaw = await (await import('node:fs/promises')).readFile(
    path.join(env.service.controlRoot, 'routing', 'route-log.jsonl'),
    'utf8',
  );
  assert.match(logRaw, /"corrected":true/);
  assert.match(logRaw, /"textLen":/);

  // 未传显式 tier → 采用 workspaceTiers['ws-research'] = standard（覆盖 LLM 建议 fast）
  const rWsTier = await env.service.launchSession({ text: '继续研究' });
  assert.equal(rWsTier.tier, 'standard');
  assert.deepEqual(rWsTier.model, { provider: 'ds', model: 'deepseek-reasoner', reasoningEffort: 'low' });

  // selectModel 失败不阻断 prompt
  env.sessions.setSelectModelImpl(async () => { throw new Error('MODEL_BUSY'); });
  const rErr = await env.service.launchSession({ workspaceId: 'ws-dsh', text: '继续重构', tier: 'deep' });
  assert.equal(rErr.mode, 'session');
  assert.match(rErr.modelSelectError, /MODEL_BUSY/);
  assert.equal(env.sessions.calls.prompts.at(-1).text, '继续重构');
});

test('编号目录快照：LLM 在飞期间目录被换址，parse 仍用 prompt 对应的同一份数组', async (t) => {
  // 复现 service.js 旧缺陷：prompt 用 this.#routerDirectoryEntries 构建后 await 8–10s，
  // 期间 refreshRouterDirectoryCache()/routeIntent 头部换址会换数组；旧代码 parse 时重读属性
  // → target:2 按新数组解析指向错误工作区。修复后必须用同一份快照。
  let releaseStream;
  let sysSeen = null;
  const env = await setupEnv(t, {
    getLlm: () => ({
      async prepareCall(req) {
        return {
          config: { provider: req.provider, model: req.model },
          async *stream(opts) {
            sysSeen = opts.system;
            await new Promise((resolve) => {
              releaseStream = resolve;
              // 兜底：断言失败也不让流挂死整个测试文件
              if (typeof setTimeout === 'function') setTimeout(resolve, 4000).unref?.();
            });
            yield { type: 'text-delta', index: 0, text: JSON.stringify({ target: 2, confidence: 0.95, reason: '按编号命中' }) };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        };
      },
    }),
  });

  // 首次 routeIntent：prompt 目录为 [1 | my-deep-research, 2 | dsh]，LLM 挂起。
  const p1 = env.service.routeIntent({ text: '优化一下路由重构逻辑' });
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(sysSeen, 'LLM 已被调用');
  assert.match(sysSeen, /1 \| my-deep-research/);
  assert.match(sysSeen, /2 \| dsh/);

  // 在 LLM 挂起窗口内换目录：unadopt ws-research → #routerDirectoryEntries 由
  // [my-deep-research, dsh] 变成 [dsh]（refreshRouterDirectoryCache 换数组 + 清缓存）。
  // 旧缺陷代码在 parse 时重读该属性 → target:2 越界 → ROUTER_PARSE_FAILED → 平滑兜底沙箱。
  await env.service.unadoptWorkspace({ workspaceId: 'ws-research' });

  // 释放首次 LLM：target:2 必须仍按 prompt 当时的目录快照解析为 ws-dsh。
  releaseStream();
  const res = await p1;
  assert.equal(res.workspaceId, 'ws-dsh', '在飞 LLM 的 target:2 必须按 prompt 当时的目录解析，不得错位');
  assert.equal(res.source, 'llm');
});

test('launchSession 透传 AbortSignal：launch 路径的 routeIntent 可被外部中断', async (t) => {
  let sawAbort = false;
  const env = await setupEnv(t, {
    getLlm: () => ({
      async prepareCall(req) {
        return {
          config: { provider: req.provider, model: req.model },
          async *stream(opts) {
            await new Promise((resolve) => {
              if (opts.signal.aborted) { sawAbort = true; resolve(); return; }
              opts.signal.addEventListener('abort', () => { sawAbort = true; resolve(); }, { once: true });
            });
          },
        };
      },
    }),
  });
  const routes = buildRouteTable(env.service);
  const launchRoute = routes.find((r) => r.path === '/api/superagent-fleet/launch');
  const ac = new AbortController();
  const p = launchRoute.run({ text: '需要被取消的长任务' }, {}, { url: 'http://localhost/api/superagent-fleet/launch', signal: ac.signal });
  setTimeout(() => ac.abort(new Error('user closed launcher')), 20);
  const resp = await (await p).json();
  assert.equal(sawAbort, true, 'launch 应把 request.signal 透传到 routeIntent → callRouterModel');
  assert.equal(resp.ok, false);
});

test('single-flight 连坐：preview abort 时 launch 侧收到带 routerCode 的 LLM_ABORTED 而非 LLM_CALL_ERROR', async (t) => {
  // 复现 llm-router.js 旧缺陷：onExternalAbort 用 new Error('LLM_ABORTED')（无 routerCode），
  // 同一 in-flight 的 launch 无 signal 不重抛 → 被误分类 LLM_CALL_ERROR。修复后 err.routerCode='LLM_ABORTED'。
  let sawAbort = false;
  const env = await setupEnv(t, {
    getLlm: () => ({
      async prepareCall(req) {
        return {
          config: { provider: req.provider, model: req.model },
          async *stream(opts) {
            await new Promise((resolve) => {
              if (opts.signal.aborted) { sawAbort = true; resolve(); return; }
              opts.signal.addEventListener('abort', () => { sawAbort = true; resolve(); }, { once: true });
            });
          },
        };
      },
    }),
  });
  // 先起 preview（带 signal，可被 abort），launch 共享同一 in-flight（cleanText 相同）。
  const routes = buildRouteTable(env.service);
  const previewRoute = routes.find((r) => r.path === '/api/superagent-fleet/route-preview');
  const previewAc = new AbortController();
  const previewP = previewRoute.run({ text: '同一个查询文本' }, {}, { url: 'http://localhost/api/superagent-fleet/route-preview', signal: previewAc.signal });
  // launch 直接调 service（不带 signal，走 routeIntent 共享 promise）。
  const launchP = env.service.launchSession({ text: '同一个查询文本' });
  await new Promise((r) => setTimeout(r, 30));
  previewAc.abort(new Error('preview unmounted'));
  const [previewResp, launchRes] = await Promise.all([
    (await previewP).json(),
    launchP,
  ]);
  assert.equal(previewResp.ok, false);
  assert.equal(sawAbort, true);
  // launch 侧 abort 后平滑降级到个人助理，且 routerErrorCode 应是 LLM_ABORTED 而非 LLM_CALL_ERROR。
  assert.equal(launchRes.isAssistant, true);
  const logRaw = await (await import('node:fs/promises')).readFile(
    path.join(env.service.controlRoot, 'routing', 'route-log.jsonl'),
    'utf8',
  );
  assert.match(logRaw, /"routerErrorCode":"LLM_ABORTED"/);
});

test('防丢指令守卫：小路由模型对真实任务误报 isPureNav=true 时，routeIntent 与 launchSession 绝不丢弃用户指令', async (t) => {
  const env = await setupEnv(t, {
    getLlm: () => makeFakeLlm(() => ({
      target: 1,
      profile: 2,
      isPureNav: true, // 模拟 2B 小模型对长指令误报 isPureNav: true
      confidence: 0.95,
      reason: '命中项目',
    })),
  });
  await env.service.updateSettings({
    modelRouting: {
      routerEnabled: true,
      routerModel: { provider: 'mock', model: 'gemma-2b' },
      tieringEnabled: true,
    },
  });

  const task1 = 'fleet 插件有点问题，子代理生成的会话能不能过滤一下呢，不需要显示在主界面的会话与动态。你帮我记录成一条待办。';
  const task2 = '帮我记录一个待办，fleet 里，子代理自动运行的会话不需要显示在主界面的会话与动态里。';

  // 1. routeIntent 必须把误报的 isPureNav 钳制为 false
  const prev1 = await env.service.routeIntent({ text: task1 });
  assert.equal(prev1.kind, 'workspace');
  assert.equal(prev1.isPureNav, false, '有实质任务内容的指令绝不可被小模型误判为纯导航');

  // 2. launchSession 即便收到前端带回的陈旧 preRouted.isPureNav=true，也必须建会话并发送指令
  env.sessions.calls.prompts.length = 0;
  const r1 = await env.service.launchSession({
    workspaceId: prev1.workspaceId,
    text: task1,
    preRouted: { isPureNav: true, matchReason: 'llm', source: 'llm' },
  });
  assert.equal(r1.mode, 'session', '严禁退化成 blank 丢弃指令');
  assert.ok(r1.sessionId);
  assert.equal(env.sessions.calls.prompts.at(-1).text, task1);

  // 3. 走完整 routeIntent + launchSession（无 preRouted）也必须发出去
  const r2 = await env.service.launchSession({ text: task2 });
  assert.equal(r2.mode, 'session');
  assert.equal(env.sessions.calls.prompts.at(-1).text, task2);

  // 4. 真正的极短纯导航（如「打开那个研究项目」）仍正常进入空白会话
  const navRes = await env.service.launchSession({ text: '打开那个研究项目' });
  assert.equal(navRes.mode, 'blank');
  assert.equal(navRes.draftPrompt, '');
});
