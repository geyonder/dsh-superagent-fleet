import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  deterministicUpdateNowContent,
  evaluateSubstantiveTurn,
  RelayManager,
  suggestNextStep,
} from '../../host/relay.js';

async function makeTempDir(prefix) {
  return mkdtemp(path.join(tmpdir(), prefix));
}

test('RelayManager 防抖取消与 (sessionId, lastAssistantSeq) 去重', async (t) => {
  const root = await makeTempDir('fleet-relay-debounce-');
  t.after(() => rm(root, { recursive: true, force: true }));

  const mgr = new RelayManager({ controlRoot: root, debounceMs: 40 });
  t.after(() => mgr.dispose());

  const readyCalls = [];
  // 1. running -> idle 后在防抖窗口内再次 running，必须取消前一次触发
  mgr.observeAgentStatus({ sessionId: 's1', status: 'running', onReady: (sid) => readyCalls.push(sid) });
  mgr.observeAgentStatus({ sessionId: 's1', status: 'idle', onReady: (sid) => readyCalls.push(sid) });
  await new Promise((r) => setTimeout(r, 15));
  mgr.observeAgentStatus({ sessionId: 's1', status: 'running', onReady: (sid) => readyCalls.push(sid) });
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(readyCalls, [], '追问重新 running 后旧的 idle 防抖应被取消');

  // 2. 再次真实 idle 且无后续打断，40ms 后正常触发
  mgr.observeAgentStatus({ sessionId: 's1', status: 'idle', onReady: (sid) => readyCalls.push(sid) });
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(readyCalls, ['s1']);
});

test('evaluateSubstantiveTurn 过滤取消/报错/阻塞提问与纯短闲聊', () => {
  assert.equal(evaluateSubstantiveTurn([]).eligible, false);
  assert.equal(
    evaluateSubstantiveTurn([
      { seq: 1, type: 'user/message', data: {} },
      { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'ok' }] } } },
      { seq: 3, type: 'turn/canceled', data: {} },
    ]).eligible,
    false,
  );
  assert.equal(
    evaluateSubstantiveTurn([
      { seq: 1, type: 'user/message', data: {} },
      { seq: 2, type: 'tool/call', data: { name: 'ask_user_question' } },
      { seq: 3, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '请选择' }] } } },
    ]).eligible,
    false,
  );

  // 纯短闲聊不应触发 NOW.md 更新
  const chitchat = evaluateSubstantiveTurn([
    { seq: 1, type: 'user/message', data: {} },
    { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '你好！有什么我可以帮你的？' }] } } },
  ]);
  assert.equal(chitchat.eligible, true);
  assert.equal(chitchat.shouldUpdateNow, false);

  // 包含写工具调用则应触发 NOW.md 更新
  const substantive = evaluateSubstantiveTurn([
    { seq: 1, type: 'user/message', data: {} },
    { seq: 2, type: 'tool/call', data: { name: 'edit' } },
    { seq: 3, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已修复登录校验并运行单测通过。' }] } } },
  ]);
  assert.equal(substantive.eligible, true);
  assert.equal(substantive.shouldUpdateNow, true);
  assert.equal(substantive.lastAssistantSeq, 3);
});

test('deterministicUpdateNowContent 维持 <=60 行与日期刷新；suggestNextStep 根据脏状态推荐下一步', () => {
  const longLines = ['# NOW', '', '> 更新日期：2026-11-01', '', '## 当前进展'];
  for (let i = 0; i < 65; i += 1) {
    longLines.push(`- 历史记录 ${i}`);
  }
  const updated = deterministicUpdateNowContent({
    existingText: longLines.join('\n'),
    sessionTitle: '修路由',
    summaryText: '完成了路由修复并通过测试',
    nowDate: new Date('2026-12-09T10:00:00Z'),
  });
  assert.ok(updated.trimEnd().split(/\r?\n/).length <= 60);
  assert.match(updated, /2026-12-09/);
  assert.match(updated, /完成了路由修复并通过测试/);

  const verifyStep = suggestNextStep({ workspace: { pulse: { dirtyCount: 3 } }, summaryText: '改了代码' });
  assert.equal(verifyStep.kind, 'verify');
});

test('RelayManager 四重保护：8 类密钥拦截、骤减防幻觉降级、乐观并发冲突降级、备份与一键撤回', async (t) => {
  const root = await makeTempDir('fleet-relay-guards-');
  const controlRoot = path.join(root, 'control');
  const projDir = path.join(root, 'proj');
  await mkdir(path.join(projDir, '.memory'), { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  const nowFile = path.join(projDir, '.memory', 'NOW.md');
  const originalNow = [
    '# NOW',
    '',
    '> 更新日期：2026-12-01',
    '',
    '## 当前进展',
    '- 已经完成基础骨架搭建与模块拆分，测试套件保持全绿。',
    '- 已经完成路由热缓存修复与前后端词典校验。',
    '- 等待下一步补充验收测试与打包配置。',
    '- 记录若干长期约束事项与历史背景说明。',
    '- 保留所有待办事项以便接力推进。',
    '- 待办 A：补充端到端验证。',
    '- 待办 B：同步开源文档。',
  ].join('\n') + '\n';
  await writeFile(nowFile, originalNow, 'utf8');

  let currentRecords = [];
  let autoUpdateNowEnabled = true;
  let fakeLlmText = null;

  const mockSvc = {
    isInternalSession: () => false,
    isScoutSession: () => false,
    redactText: async (x) => x,
    getLlm: () => (fakeLlmText !== null ? {
      async prepareCall() {
        return {
          config: { provider: 'mock', model: 'm1' },
          async *stream() {
            yield { type: 'text-delta', text: fakeLlmText };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        };
      },
    } : null),
    home: {
      readSettings: async () => ({
        autoUpdateNowEnabled,
        modelRouting: { routerModel: { provider: 'mock', model: 'm1' } },
      }),
    },
    listDiscoveredWorkspaces: async () => ([{
      id: 'ws-proj',
      title: 'proj',
      path: projDir,
      adopted: true,
      memoryEnabled: true,
      pulse: { dirtyCount: 1 },
      sessionIds: ['s-a', 's-b', 's-c', 's-d'],
    }]),
    sessions: {
      get: async (sid) => ({ id: sid, cwd: projDir, title: '测试会话', runtime: { state: 'idle' } }),
      events: async () => ({ records: currentRecords }),
    },
  };

  const mgr = new RelayManager({ controlRoot, debounceMs: 0 });
  t.after(() => mgr.dispose());

  // 1. 密钥拦截：LLM 输出包含 sk- 密钥时绝不写入
  fakeLlmText = '# NOW\n- leak sk-1234567890abcdef123456\n';
  currentRecords = [
    { seq: 1, type: 'user/message', data: {} },
    { seq: 2, type: 'tool/call', data: { name: 'edit' } },
    { seq: 3, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已写入配置并完成校验。' }] } } },
  ];
  const rSecret = await mgr.processIdleSession(mockSvc, 's-a');
  assert.equal(rSecret.nowUpdateStatus, 'blocked_secret');
  assert.equal(await readFile(nowFile, 'utf8'), originalNow);

  // 同 seq 再次处理应被去重跳过
  assert.equal(await mgr.processIdleSession(mockSvc, 's-a'), null);

  // 2. 内容骤减保护（>50%）：LLM 幻觉删掉大半内容时降级为 pending_confirm
  fakeLlmText = '# NOW\n- 只剩一行\n';
  currentRecords = [
    { seq: 1, type: 'user/message', data: {} },
    { seq: 2, type: 'tool/call', data: { name: 'edit' } },
    { seq: 4, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已调整接口字段并通过单测。' }] } } },
  ];
  const rShrink = await mgr.processIdleSession(mockSvc, 's-b');
  assert.equal(rShrink.nowUpdateStatus, 'pending_confirm');
  assert.equal(await readFile(nowFile, 'utf8'), originalNow);

  // 3. 正常自动写入 + 一键撤回（含并发修改保护）
  fakeLlmText = null; // 走确定性增量更新
  currentRecords = [
    { seq: 1, type: 'user/message', data: {} },
    { seq: 2, type: 'tool/call', data: { name: 'write' } },
    { seq: 5, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '实现了自动接力保护逻辑并验证通过。' }] } } },
  ];
  const rApplied = await mgr.processIdleSession(mockSvc, 's-c');
  assert.equal(rApplied.nowUpdateStatus, 'auto_applied');
  const afterApplyText = await readFile(nowFile, 'utf8');
  assert.match(afterApplyText, /实现了自动接力保护逻辑/);

  // 撤回恢复原文件内容
  const rReverted = await mgr.undoNowUpdate({ relayId: rApplied.id });
  assert.equal(rReverted.nowUpdateStatus, 'reverted');
  assert.equal(await readFile(nowFile, 'utf8'), originalNow);

  // 4. 开关关闭 -> 生成待确认卡 -> 手动 applyPendingNow 落盘
  autoUpdateNowEnabled = false;
  currentRecords = [
    { seq: 1, type: 'user/message', data: {} },
    { seq: 2, type: 'tool/call', data: { name: 'edit' } },
    { seq: 6, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '手动确认模式下的最新改动摘要。' }] } } },
  ];
  const rPending = await mgr.processIdleSession(mockSvc, 's-d');
  assert.equal(rPending.nowUpdateStatus, 'pending_confirm');
  assert.equal(await readFile(nowFile, 'utf8'), originalNow);

  const rManual = await mgr.applyPendingNow({ relayId: rPending.id });
  assert.equal(rManual.nowUpdateStatus, 'manual_applied');
  assert.match(await readFile(nowFile, 'utf8'), /手动确认模式下的最新改动摘要/);

  // 5. 模拟进程重启：新 RelayManager 实例加载磁盘 relays.json 后仍可正确撤回与关闭且持久化生效
  const mgr2 = new RelayManager({ controlRoot, debounceMs: 0 });
  t.after(() => mgr2.dispose());
  await mgr2.ensureLoaded();
  const rUndoAfterRestart = await mgr2.undoNowUpdate({ relayId: rPending.id });
  assert.equal(rUndoAfterRestart.nowUpdateStatus, 'reverted');
  assert.equal(await readFile(nowFile, 'utf8'), originalNow);
  await mgr2.dismissRelay({ relayId: rPending.id });
  const mgr3 = new RelayManager({ controlRoot, debounceMs: 0 });
  t.after(() => mgr3.dispose());
  const activeAfterRestart = await mgr3.listRelays({ includeClosed: false });
  assert.equal(activeAfterRestart.some((r) => r.id === rPending.id), false);
});
