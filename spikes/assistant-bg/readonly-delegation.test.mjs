import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

import { DSH_ROOT, createRuntime } from "../session/runtime.mjs";

const require = createRequire(join(DSH_ROOT, "package.json"));

async function loadOptional(name) {
  try {
    return await import(pathToFileURL(require.resolve(name)).href);
  } catch {
    return null;
  }
}

const toolsPkg = await loadOptional("@deepseek-ai/dsh-tools");
const toolsPipelinePkg = await loadOptional("@deepseek-ai/dsh-tools/pipeline");
const subagentPkg = await loadOptional("@deepseek-ai/dsh-subagent");
const spawnPkg = await loadOptional("@deepseek-ai/dsh-subagent-spawn-in-process");

const READONLY_ALLOWLIST = new Set([
  "read",
  "read_image",
  "glob",
  "grep",
  "fleet_workspace_memory_read",
  "fleet_panorama",
  "fleet_recall",
  "fleet_assistant_memory_read",
  "fleet_workspaces",
  "fleet_bots",
  "fleet_bot_read",
  "fleet_pulse",
]);

test("STEP2-SPIKE-1: tools/pre-execute deterministically allows readonly tools and blocks write/command tools", async (t) => {
  if (!toolsPipelinePkg?.ToolExecutionPipeline || !toolsPkg?.ToolsService) {
    t.skip("ToolExecutionPipeline unavailable on this DSH version");
    return;
  }
  const runtime = await createRuntime(t);
  const { ctx } = runtime;
  ctx.provide("systemPrompt", {
    context: () => () => {},
    section: () => () => {},
    tools: () => () => {},
    getContextOrder: () => 100,
  });
  await ctx.plugin(toolsPkg.ToolsService).await();

  const managedAgents = new Set(["child-ro-1"]);
  const executedTools = [];

  const defs = new Map();
  for (const name of ["read", "grep", "bash", "write", "str_replace_editor", "fleet_jump"]) {
    defs.set(name, {
      name,
      description: `stub ${name}`,
      parameters: { type: "object", properties: {}, additionalProperties: true },
      output: {
        schema: { type: "object", additionalProperties: true },
        render: (_args, v) => [{ type: "text", text: JSON.stringify(v) }],
      },
      async execute() {
        executedTools.push(name);
        return { ok: true, tool: name };
      },
    });
  }

  // Register BOTH ctx.tools.guard (monotonic denial, cannot be bypassed by approval) and verify it blocks writes
  const disposeGuard = ctx.tools.guard((exec) => {
    const agentId = exec?.agent?.id ?? null;
    if (agentId && managedAgents.has(agentId)) {
      if (!READONLY_ALLOWLIST.has(exec.name)) {
        return `Readonly delegation blocks tool "${exec.name}"`;
      }
    }
    return undefined;
  });
  t.after(() => disposeGuard?.());

  const pipeline = new toolsPipelinePkg.ToolExecutionPipeline(ctx, {
    get: (name) => defs.get(name),
  });

  const runOne = async (agentId, name, callId) => {
    const signal = new AbortController().signal;
    const batch = await toolsPipelinePkg.executeToolBatch({
      signal,
      agent: { id: agentId, ctx },
      calls: [{
        callId,
        name,
        args: {},
        signal,
      }],
    }, pipeline);
    return batch.results[0];
  };

  // 1. Managed readonly child: read & grep succeed, bash / write / str_replace_editor / fleet_jump denied before body
  const roRead = await runOne("child-ro-1", "read", "c-1");
  const isErr = (entry) => Boolean(entry?.result?.isError ?? entry?.isError ?? entry?.status === "error" ?? entry?.result?.status === "error");
  const extractText = (entry) => ((entry?.result?.content ?? entry?.content) ?? []).map((b) => b.text ?? "").join(" ");

  assert.equal(isErr(roRead), false, `readonly tool 'read' must succeed, got ${JSON.stringify(roRead)}`);
  const roGrep = await runOne("child-ro-1", "grep", "c-2");
  assert.equal(isErr(roGrep), false, `readonly tool 'grep' must succeed, got ${JSON.stringify(roGrep)}`);

  for (const blocked of ["bash", "write", "str_replace_editor", "fleet_jump"]) {
    const res = await runOne("child-ro-1", blocked, `c-${blocked}`);
    assert.equal(isErr(res), true, `blocked tool '${blocked}' must return error, got ${JSON.stringify(res)}`);
    assert.match(extractText(res), /Readonly delegation blocks/i);
  }
  assert.deepEqual(executedTools, ["read", "grep"], "blocked tool bodies must never execute");

  // 2. Unmanaged normal agent: bash is NOT blocked by readonly guard
  const normalBash = await runOne("normal-agent-1", "bash", "c-normal");
  assert.equal(isErr(normalBash), false, `unmanaged agent must not be affected, got ${JSON.stringify(normalBash)}`);
  assert.deepEqual(executedTools, ["read", "grep", "bash"]);
});

test("STEP2-SPIKE-2: ctx.subagents startActivation supports cross-workspace cwd, reserved childId, maxDepth=1, and caller delivery", async (t) => {
  const SubagentService = subagentPkg?.default ?? subagentPkg?.SubagentService;
  if (!SubagentService || !spawnPkg?.apply) {
    t.skip("DSH subagent packages unavailable on this DSH version");
    return;
  }

  const runtime = await createRuntime(t);
  const { ctx, liveAgents } = runtime;
  ctx.provide("systemPrompt", {
    context: () => () => {},
    section: () => () => {},
    tools: () => () => {},
    getContextOrder: () => 100,
  });

  const parentCwd = runtime.cwdFor("assistant-home");
  const targetProjectCwd = runtime.cwdFor("project-alpha");

  // Patch workingDirectory & agents.create to observe exact cwd/childId & resolve assistant output
  const recordedWorkingDirs = new Map();
  ctx.workingDirectory.current = (agent) => recordedWorkingDirs.get(agent?.id) ?? agent?.cwd ?? parentCwd;
  ctx.workingDirectory.ensure = async (agent) => recordedWorkingDirs.get(agent?.id) ?? agent?.cwd ?? parentCwd;
  ctx.workingDirectory.resolve = async (_agent, dir) => dir;
  ctx.workingDirectory.set = (agent, dir) => {
    recordedWorkingDirs.set(agent?.id, dir);
    if (agent) agent.cwd = dir;
  };
  ctx.workingDirectory.assert = async () => {};

  const createdChildren = [];
  const origCreate = ctx.agents.create.bind(ctx.agents);
  ctx.agents.create = async (options) => {
    const handle = await origCreate(options);
    handle.agent.cwd = recordedWorkingDirs.get(handle.agent.id) ?? options.cwd ?? parentCwd;
    handle.agent.options = options.options ?? {};
    handle.agent.model = {
      current: () => ({ provider: "synthetic-provider", model: "synthetic-model" }),
      select: () => {},
    };
    let resolveIdle = null;
    let idlePromise = Promise.resolve();
    handle.agent.whenIdle = () => idlePromise;
    handle.agent.runMaintenance = (fn) => fn();
    const origFollowup = handle.agent.followup.bind(handle.agent);
    handle.agent.followup = (message) => {
      origFollowup(message);
      handle.agent.status = "running";
      idlePromise = new Promise((resolve) => { resolveIdle = resolve; });
      // Simulate child draining inbox, finishing a single turn cleanly, and becoming idle
      queueMicrotask(() => {
        handle.agent.inbox.nextTurn.length = 0;
        const s = handle.agent.session;
        s.append("turn/start", { turn: 1 });
        s.append("user/message", message, { surfaceOp: "append" });
        s.append("assistant/message", {
          message: {
            role: "assistant",
            content: [{ type: "text", text: `Readonly report for ${handle.agent.cwd}` }],
          },
          stream: [],
        }, { surfaceOp: "append" });
        s.append("turn/end", { turn: 1 });
        handle.agent.status = "idle";
        ctx.emit("agent/status", { agent: handle.agent, status: "idle" });
        resolveIdle?.();
      });
    };
    createdChildren.push({
      sessionId: options.sessionId,
      cwd: options.cwd,
      meta: options.meta,
    });
    return handle;
  };

  await ctx.plugin(SubagentService).await();
  await ctx.plugin(spawnPkg).await();

  const subagents = ctx.reflect.get("subagents");
  assert.ok(subagents, "ctx.subagents mounted");
  assert.ok(subagents.getProvider("spawn"), "spawn provider registered");

  // Create parent assistant agent
  const parentHandle = await ctx.agents.create({
    sessionId: "assistant-parent-1",
    cwd: parentCwd,
    meta: { cwd: parentCwd },
  });
  const parentAgent = liveAgents.get("assistant-parent-1");
  assert.ok(parentAgent);

  const reservedChildId = "fleet-ro-child-001";
  const ac = new AbortController();
  let activation = null;
  try {
    activation = await subagents.startActivation({
      provider: "spawn",
      label: "readonly-audit-project-alpha",
      childId: reservedChildId,
      cwd: targetProjectCwd,
      parent: parentAgent,
      maxDepth: 1,
      delivery: "caller",
      signal: ac.signal,
      prompt: [{ type: "text", text: "Inspect project-alpha auth flow readonly." }],
    });
  } catch (err) {
    // Print diagnostic if synthetic runtime is missing a hook, so we see exact real contract
    assert.fail(`startActivation failed: ${err?.code || ""} ${err?.message || err}`);
  }

  assert.equal(activation.childId, reservedChildId, "reserved childId must be honored");
  const rec = createdChildren.find((c) => c.sessionId === reservedChildId);
  assert.ok(rec, "child agent created");
  assert.equal(recordedWorkingDirs.get(reservedChildId), targetProjectCwd, "child workingDirectory must target the delegated project");

  const result = await Promise.race([
    activation.result,
    new Promise((_, reject) => setTimeout(() => reject(new Error("activation.result timeout")), 3000)),
  ]);
  assert.equal(result.stopReason, "completed");
  const outText = (result.output ?? []).map((b) => b.text ?? "").join("");
  assert.match(outText, /Readonly report for .*project-alpha/);

  await activation.dispose();
  await parentHandle.dispose();
});
