// 阶段 D 集成测试：领域胶囊（挂载/注入/补丁确认写回）、三档模型联动、注销工作区。
// 运行：node --test 'package/test/integration/*.test.mjs'
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createRuntime } from '../../../spikes/session/runtime.mjs';
import { SuperagentFleetService } from '../../host/service.js';
import { SessionAdapter } from '../../host/sessions.js';

const FIXED = new Date('2026-11-18T10:00:00Z');

async function expectCode(fn, code) {
  await assert.rejects(fn, (error) => {
    assert.ok(error && typeof error.code === 'string', `expected coded error, got ${error}`);
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    return true;
  });
}

async function setup(t) {
  const runtime = await createRuntime(t);
  const root = await mkdtempSafe('fleet-d5-');
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = new SuperagentFleetService({
    controlRoot: root,
    sessions: new SessionAdapter(runtime.ctx),
    now: () => FIXED,
  });
  await service.initialize({ timezone: 'Asia/Shanghai' });
  await service.updateSettings({ defaultDocsBase: 'workspace' }); // 本文件手工往 docs/active 写提案：显式选回业务仓库（2026-11-22 UX 模块四起默认 auto）
  const wsPath = runtime.cwdFor('proj-a');
  await mkdir(wsPath, { recursive: true });
  await service.registerWorkspace({ workspaceId: 'proj-a', workspacePath: wsPath });
  await runtime.controller.create({ sessionId: 'session-alpha', cwd: wsPath });
  return { runtime, root, service, wsPath };
}

async function mkdtempSafe(prefix) {
  const { mkdtemp } = await import('node:fs/promises');
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

test('领域胶囊：创建/读取/列表；建任务挂载后派发注入只读上下文', async (t) => {
  const { runtime, root, service, wsPath } = await setup(t);

  await expectCode(() => service.createBot({ botId: 'BAD ID!' }), 'INVALID_INPUT');
  const created = await service.createBot({ botId: 'nas-ops' });
  assert.equal(created.ok, true);
  await expectCode(() => service.createBot({ botId: 'nas-ops' }), 'BOT_EXISTS');
  const listed = await service.listBots();
  assert.deepEqual(listed.map((b) => b.botId), ['nas-ops']);
  assert.equal(listed[0].hasRunbook, true);
  const capsule = await service.getBot({ botId: 'nas-ops' });
  assert.ok(capsule.state.includes('# 领域账本：@nas-ops'));

  // 未创建的胶囊拒绝挂载（registry 在锁内核验磁盘事实）。
  await expectCode(
    () => service.createTask({ workspaceId: 'proj-a', title: '挂载不存在的胶囊', bots: ['ghost-bot'] }),
    'BOT_NOT_FOUND',
  );

  const create = await service.createTask({ workspaceId: 'proj-a', title: '挂载胶囊任务', bots: ['nas-ops'], writeScopes: ['docs/**'] });
  const detail = await service.getTaskDetail(create.taskId);
  assert.deepEqual(detail.bots, ['nas-ops']);

  // 派发：正文注入胶囊上下文与写回规则。
  await service.bindSession({ taskId: create.taskId, sessionId: 'session-alpha' });
  const preview = await service.routePreview({ taskId: create.taskId, mode: 'queue', body: '请按 plan 施工。' });
  await service.routeCommit({ taskId: create.taskId, previewId: preview.previewId, userConfirmed: true });
  const agent = runtime.liveAgents.get('session-alpha');
  const dispatched = agent.inbox.nextTurn.at(-1)?.content?.[0]?.text ?? '';
  assert.ok(dispatched.includes('## 领域胶囊 @nas-ops（只读上下文）'), 'capsule context missing');
  assert.ok(dispatched.includes('bot-patch-nas-ops.md'), 'write-back rule missing');
  assert.ok(dispatched.endsWith('请按 plan 施工。'), 'user body must stay intact');

  // 胶囊目录在控制目录 01-bots/ 下；任务目录不持有胶囊本体。
  assert.ok(existsSync(path.join(root, '01-bots', 'nas-ops', 'state.md')));
  void wsPath;
});

test('领域补丁确认写回：提案 → 确认 → 原子写回并留痕；拒绝则删除', async (t) => {
  const { service, wsPath } = await setup(t);
  await service.createBot({ botId: 'nas-ops' });
  const create = await service.createTask({ workspaceId: 'proj-a', title: '补丁写回任务', bots: ['nas-ops'] });
  const taskId = create.taskId;

  // 尚无提案。
  const empty = await service.listBotPatches({ taskId });
  assert.deepEqual(empty.patches, []);

  // 模型（业务仓库沙箱内）写提案文件。
  const proposalDir = path.join(wsPath, 'docs', 'active', taskId);
  const proposal = '# 领域账本：@nas-ops\n\n## 当前状态\n\n- 8086 端口：strata 推理服务（占用）\n';
  await writeFile(path.join(proposalDir, 'bot-patch-nas-ops.md'), proposal, 'utf8');
  const listed = await service.listBotPatches({ taskId });
  assert.equal(listed.patches.length, 1);
  assert.equal(listed.patches[0].botId, 'nas-ops');
  assert.ok(listed.patches[0].content.includes('8086'));

  // 未确认写回被拒。
  await expectCode(() => service.applyBotPatch({ taskId, botId: 'nas-ops' }), 'CONFIRMATION_REQUIRED');
  // 未挂载的胶囊提案拒绝写回。
  await writeFile(path.join(proposalDir, 'bot-patch-rogue.md'), 'x', 'utf8');
  await expectCode(() => service.applyBotPatch({ taskId, botId: 'rogue', userConfirmed: true }), 'BOT_NOT_MOUNTED');

  // 确认写回：state.md 被替换，提案归档留痕，任务目录提案消失。
  const applied = await service.applyBotPatch({ taskId, botId: 'nas-ops', userConfirmed: true });
  assert.equal(applied.ok, true);
  const stateNow = await readFile(path.join(wsPath, 'docs', 'active', taskId, '..', '..', '..', '..', '..', '..', 'state.md'), 'utf8')
    .catch(() => null);
  void stateNow;
  const controlState = await service.getBot({ botId: 'nas-ops' });
  assert.ok(controlState.state.includes('8086 端口'), 'ledger must be updated');
  assert.ok(existsSync(path.join(service.controlRoot, applied.receipt.replace('.fleet/', '.fleet/'))), 'receipt archived');
  assert.equal(existsSync(path.join(proposalDir, 'bot-patch-nas-ops.md')), false, 'proposal removed');

  // 拒绝路径：删除提案，不写回。
  await writeFile(path.join(proposalDir, 'bot-patch-nas-ops.md'), '不该写回的内容', 'utf8');
  const rejected = await service.rejectBotPatch({ taskId, botId: 'nas-ops' });
  assert.equal(rejected.rejected, true);
  assert.equal(existsSync(path.join(proposalDir, 'bot-patch-nas-ops.md')), false);
  const after = await service.getBot({ botId: 'nas-ops' });
  assert.ok(after.state.includes('8086'), 'reject must not touch the ledger');
});

test('三档模型联动：按阶段选档、手动切档覆盖、切档写入 payload', async (t) => {
  const { runtime, service } = await setup(t);
  service.tierPresets = { 1: null, 2: 'preset-plan', 3: 'preset-code' };

  // resolveTierPreset：用途选档（plan→2、execute→3）、手动优先。
  assert.equal(service.resolveTierPreset({}, 'plan'), 'preset-plan');
  assert.equal(service.resolveTierPreset({}, 'execute'), 'preset-code');
  assert.equal(service.resolveTierPreset({ status: 'planned' }, 'plan'), 'preset-plan');
  assert.equal(service.resolveTierPreset({ modelTier: 3 }, 'plan'), 'preset-code');
  assert.equal(service.resolveTierPreset({ modelTier: null }, 'execute'), 'preset-code');
  assert.equal(service.resolveTierPreset({ modelTier: 1 }, 'execute'), undefined);

  // createSessionForTask 把档位传给 SessionAdapter.create。
  const adapter = service.sessions;
  const originalCreate = adapter.create.bind(adapter);
  const captured = [];
  adapter.create = async (args) => {
    captured.push(args);
    return originalCreate(args);
  };
  const create = await service.createTask({ workspaceId: 'proj-a', title: '档位联动任务' });
  const result = await service.createSessionForTask({ taskId: create.taskId });
  assert.equal(captured.at(-1)?.agentPreset, 'preset-plan', 'planned task must request Tier-2 preset');
  assert.equal(result.agentPreset ?? null, null); // synthetic runtime 不回带 agentPreset

  // 手动切档：registry op 写 payload；影响下一次会话创建。
  const receipt = await service.setModelTier({ taskId: create.taskId, modelTier: 3 });
  assert.equal(receipt.op, 'setModelTier');
  const detail = await service.getTaskDetail(create.taskId);
  assert.equal(detail.modelTier, 3);
  const result2 = await service.createSessionForTask({ taskId: create.taskId });
  assert.equal(captured.at(-1)?.agentPreset, 'preset-code', 'manual tier must override');
  await expectCode(() => service.setModelTier({ taskId: create.taskId, modelTier: 9 }), 'INVALID_INPUT');
  void runtime;
});

test('注销工作区：未结任务拒绝；终态后可注销；列表与路由一致', async (t) => {
  const { service } = await setup(t);
  await expectCode(() => service.removeWorkspace({ workspaceId: 'proj-a' }), 'CONFIRMATION_REQUIRED');

  const create = await service.createTask({ workspaceId: 'proj-a', title: '注销前未结任务' });
  await expectCode(
    () => service.removeWorkspace({ workspaceId: 'proj-a', userConfirmed: true }),
    'WORKSPACE_IN_USE',
  );

  await service.cancelTask({ taskId: create.taskId, userConfirmed: true, reason: '释放' });
  const receipt = await service.removeWorkspace({ workspaceId: 'proj-a', userConfirmed: true });
  assert.equal(receipt.op, 'removeWorkspace');
  const list = await service.listWorkspaces();
  assert.equal(list.workspaces.length, 0);
  await expectCode(() => service.removeWorkspace({ workspaceId: 'proj-a', userConfirmed: true }), 'WORKSPACE_NOT_FOUND');
  // 已注销工作区不能再建任务。
  await expectCode(() => service.createTask({ workspaceId: 'proj-a', title: 'x' }), 'WORKSPACE_NOT_FOUND');
});
