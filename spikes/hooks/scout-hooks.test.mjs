import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveDshRoot } from '../shared/dsh-root.mjs';

const DSH_ROOT = resolveDshRoot();
const req = createRequire(join(DSH_ROOT, 'package.json'));

async function load(name) {
  return import(pathToFileURL(req.resolve(name)).href);
}

const [{ Context }, { ToolsService }, nativeExecMod, { emitAgentEvent }, systemPromptMod] = await Promise.all([
  load('@deepseek-ai/cordis'),
  load('@deepseek-ai/dsh-tools'),
  load('@deepseek-ai/dsh-tool-executor-native'),
  load('@deepseek-ai/dsh-agent'),
  load('@deepseek-ai/dsh-system-prompt'),
]);

function makeSimpleTool(name, onExecute) {
  return {
    name,
    description: `spike tool ${name}`,
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        text: { type: 'string' },
      },
      additionalProperties: true,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      return onExecute(args, exec);
    },
  };
}

async function createToolsHarness(t) {
  const ctx = new Context();
  const f0 = ctx.plugin(systemPromptMod.default ?? systemPromptMod.SystemPromptService ?? systemPromptMod);
  const f1 = ctx.plugin(ToolsService);
  const f2 = ctx.plugin(nativeExecMod);
  await f0.await();
  await f1.await();
  await f2.await();
  t.after(async () => {
    await ctx.fiber.dispose();
  });
  return ctx;
}

test('tools/pre-execute (prepend: true) 在审批监听器之前拦截 Scout 禁调工具，并精确放行只读与 str_replace_editor(view)', async (t) => {
  const ctx = await createToolsHarness(t);
  const scoutSessions = new Set(['sess-scout-1']);
  const approvalReached = [];
  const executed = [];

  // 模拟宿主默认审批监听器（普通优先级）
  ctx.on('tools/pre-execute', async (exec, next) => {
    approvalReached.push(`${exec.agent?.id}:${exec.name}`);
    return next();
  });

  // 模拟 Fleet Scout 只读守卫（prepend: true，抢在审批前拦截）
  const allowedReadOnly = new Set(['read', 'glob', 'grep']);
  ctx.on('tools/pre-execute', async (exec, next) => {
    const sid = exec.agent?.id;
    if (!sid || !scoutSessions.has(sid)) return next();
    if (allowedReadOnly.has(exec.name)) return next();
    if (exec.name === 'str_replace_editor' && exec.arguments?.command === 'view') return next();
    return {
      kind: 'deny',
      reason: exec.name === 'ask_user_question'
        ? 'SCOUT_NO_ASK_USER: 请拆出备选方案并调用 fleet_scout_report'
        : `SCOUT_READ_ONLY_DENIED: ${exec.name}`,
      info: { name: 'FleetScoutReadOnlyError', code: 'SCOUT_READ_ONLY_DENIED' },
    };
  }, { prepend: true });

  for (const name of ['read', 'bash', 'ask_user_question', 'str_replace_editor']) {
    ctx.tools.register(makeSimpleTool(name, (args) => {
      executed.push(`${name}:${args?.command ?? ''}`);
      return { ok: true, name };
    }));
  }

  const scoutAgent = { id: 'sess-scout-1' };
  const normalAgent = { id: 'sess-normal-1' };
  const ac = new AbortController();

  const batch = await ctx.tools.execute({
    agent: scoutAgent,
    signal: ac.signal,
    calls: [
      { id: 'c1', name: 'read', arguments: '{}' },
      { id: 'c2', name: 'str_replace_editor', arguments: JSON.stringify({ command: 'view' }) },
      { id: 'c3', name: 'str_replace_editor', arguments: JSON.stringify({ command: 'str_replace' }) },
      { id: 'c4', name: 'bash', arguments: JSON.stringify({ command: 'rm -rf /' }) },
      { id: 'c5', name: 'ask_user_question', arguments: JSON.stringify({ text: '选哪个?' }) },
    ],
  });

  assert.equal(batch.results.length, 5);
  assert.equal(batch.results[0].result.isError, false, 'read 应放行');
  assert.equal(batch.results[1].result.isError, false, 'str_replace_editor(view) 应放行');
  assert.equal(batch.results[2].result.isError, true, 'str_replace_editor(str_replace) 应拒绝');
  assert.equal(batch.results[3].result.isError, true, 'bash 应拒绝');
  assert.equal(batch.results[4].result.isError, true, 'ask_user_question 应拒绝');
  assert.match(batch.results[4].result.error.message, /SCOUT_NO_ASK_USER/);
  assert.deepEqual(executed, ['read:', 'str_replace_editor:view']);
  // 被 prepend 拒绝的调用不应到达审批监听器
  assert.deepEqual(approvalReached, ['sess-scout-1:read', 'sess-scout-1:str_replace_editor']);

  // 非 Scout 会话不受拦截
  const normalBatch = await ctx.tools.execute({
    agent: normalAgent,
    signal: ac.signal,
    calls: [{ id: 'n1', name: 'bash', arguments: JSON.stringify({ command: 'echo ok' }) }],
  });
  assert.equal(normalBatch.results[0].result.isError, false);
  assert.ok(executed.includes('bash:echo ok'));
});

test('ToolRegistrationOptions.when 控制仅 Scout 会话可见，且 exec.concludeTurn() 置位 concluded=true', async (t) => {
  const ctx = await createToolsHarness(t);
  const scoutSessions = new Set(['sess-scout-2']);

  ctx.tools.register(
    makeSimpleTool('fleet_scout_report', (args, exec) => {
      exec.concludeTurn();
      return { ok: true, summary: args?.text ?? '' };
    }),
    { when: ({ agent }) => Boolean(agent?.id && scoutSessions.has(agent.id)) },
  );

  const ac = new AbortController();
  const modelSelection = { provider: 'mock', model: 'mock-1' };

  const normalSet = await ctx.tools.resolve({ agent: { id: 'sess-normal-2' }, modelSelection, signal: ac.signal });
  assert.equal(
    ctx.tools.schemas({ id: 'sess-normal-2' }, normalSet).some((s) => s.name === 'fleet_scout_report'),
    false,
    '非 Scout 会话不应看到 fleet_scout_report',
  );
  normalSet.dispose();

  const scoutAgent = { id: 'sess-scout-2' };
  const scoutSet = await ctx.tools.resolve({ agent: scoutAgent, modelSelection, signal: ac.signal });
  assert.equal(
    ctx.tools.schemas(scoutAgent, scoutSet).some((s) => s.name === 'fleet_scout_report'),
    true,
    'Scout 会话应看到 fleet_scout_report',
  );

  const batch = await ctx.tools.execute({
    agent: scoutAgent,
    toolSet: scoutSet,
    signal: ac.signal,
    calls: [{ id: 'r1', name: 'fleet_scout_report', arguments: JSON.stringify({ text: '探路完成' }) }],
  });
  scoutSet.dispose();

  assert.equal(batch.concluded, true, 'exec.concludeTurn() 应置位 batch.concluded');
  assert.equal(batch.results[0].result.isError, false);
  assert.equal(batch.results[0].result.concludesTurn, true);
});

test('agent/status 事件可被全局监听器观测到 running -> idle 跃迁', async (t) => {
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
  });

  const observed = [];
  ctx.on('agent/status', ({ agent, status }) => {
    observed.push(`${agent.id}:${status}`);
  });

  const fakeAgent = { id: 'sess-status-1' };
  emitAgentEvent(ctx, fakeAgent, 'agent/status', { agent: fakeAgent, status: 'running' });
  emitAgentEvent(ctx, fakeAgent, 'agent/status', { agent: fakeAgent, status: 'idle' });

  assert.deepEqual(observed, ['sess-status-1:running', 'sess-status-1:idle']);
});
