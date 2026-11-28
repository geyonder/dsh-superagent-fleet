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

  // 明显无归属提问自动进 fleet-sandbox
  const sb = await service.launchSession({ text: '帮我查一下明年端午节是星期几' });
  assert.equal(sb.ok, true);
  assert.equal(sb.mode, 'session');
  assert.equal(sb.isSandbox, true);
  assert.equal(sb.workspaceName, 'fleet-sandbox');

  // 双同名关键词触发 candidates 澄清
  const wsResearchV2 = path.join(scratch, 'my-deep-research-v2');
  await mkdir(wsResearchV2, { recursive: true });
  await registry.create(wsResearchV2, 'my-deep-research-v2');
  const ambig = await service.launchSession({ text: '打开 research 看一下进度' });
  assert.equal(ambig.ok, true);
  assert.equal(ambig.mode, 'candidates');
  assert.ok(ambig.candidates.some((c) => c.workspaceId === 'ws-research'));
  assert.ok(ambig.candidates.some((c) => c.workspaceId === 'sandbox'));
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
  assert.equal(rSandbox.isSandbox, true);
  assert.equal(rSandbox.matchReason, 'sandbox');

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
  assert.ok(completedIds.includes(rSandbox.sessionId), '应保留已完成沙箱会话');
  const sandboxRow = home.activeSessions.find((s) => s.sessionId === rSandbox.sessionId);
  assert.equal(sandboxRow.isSandbox, true);
  assert.match(sandboxRow.lastSummary, /已完成处理/);
});

test('LLM 路由器不可用/低置信度降级与模型档位选择优先级（create -> selectModel -> prompt）', async (t) => {
  // 1. 路由不可用时：forceSelect=false 返回候选 + routerError；名称命中退回 fallback；forceSelect=true 进沙箱并标 routerDegraded
  const noLlmEnv = await setupEnv(t, { getLlm: () => null });
  const candRes = await noLlmEnv.service.launchSession({ text: '做点通用分析' });
  assert.equal(candRes.mode, 'candidates');
  assert.equal(candRes.routerError, 'llm_unavailable');

  const fbName = await noLlmEnv.service.launchSession({ text: '帮我修改 dsh 的界面样式' });
  assert.equal(fbName.mode, 'session');
  assert.equal(fbName.workspaceId, 'ws-dsh');
  assert.equal(fbName.matchReason, 'fallback');
  assert.equal(fbName.routerDegraded, true);

  const fbSandbox = await noLlmEnv.service.launchSession({ text: '做点通用分析', forceSelect: true });
  assert.equal(fbSandbox.mode, 'session');
  assert.equal(fbSandbox.isSandbox, true);
  assert.equal(fbSandbox.matchReason, 'fallback');
  assert.equal(fbSandbox.routerDegraded, true);

  // 2. 低置信度 (< 0.5) 返回 candidates（包括 fleet_jump forceSelect=false）
  const lowConfEnv = await setupEnv(t, {
    getLlm: () => makeFakeLlm({ workspace: 'ws-dsh', alternatives: ['ws-research'], tier: 'standard', confidence: 0.35, reason: '不确定' }),
  });
  const lowRes = await lowConfEnv.service.routeIntent({ text: '修一下那个地方' });
  assert.equal(lowRes.kind, 'candidates');
  assert.ok(lowRes.candidates.some((c) => c.workspaceId === 'ws-dsh'));
  assert.ok(lowRes.candidates.some((c) => c.workspaceId === 'ws-research'));

  // 3. tieringEnabled=false 时返回 tier:null 且不调 selectModel；routerModel 独立生效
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

  // 4. 开启 tieringEnabled 后：档位选择顺序、优先级（显式 > workspaceTiers > LLM 建议）与 selectModel 失败不阻断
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

  // 写入了纠正日志
  const logRaw = await (await import('node:fs/promises')).readFile(
    path.join(env.service.controlRoot, 'routing', 'route-log.jsonl'),
    'utf8',
  );
  assert.match(logRaw, /"corrected":true/);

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
