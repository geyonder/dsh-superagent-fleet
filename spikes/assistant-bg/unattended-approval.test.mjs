import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

import { DSH_ROOT, createRuntime, neverAbort, promptRequest } from "../session/runtime.mjs";

const require = createRequire(join(DSH_ROOT, "package.json"));
const { ApprovalService, setApprovalPolicy } = await import(
  pathToFileURL(require.resolve("@deepseek-ai/dsh-user-approval")).href
);

test("J2.2-APPROVAL: unattended session with approval/policy='never' deterministically rejects without prompting", async (t) => {
  const runtime = await createRuntime(t);
  const { ctx, controller, liveAgents } = runtime;

  await ctx.plugin(ApprovalService).await();
  const approval = ctx.get("approval");
  assert.ok(approval, "ApprovalService mounted on Cordis ctx");

  const sessionId = "session-j22-unattended";
  const cwd = runtime.cwdFor("assistant-bg");
  await controller.create({ sessionId, cwd });
  const agent = liveAgents.get(sessionId);
  assert.ok(agent, "live agent available");

  // Open a turn so approval.request() is enclosed by turn/start
  await controller.prompt(promptRequest(sessionId, "req-1", "queue", "prep"), neverAbort);
  agent.drain("queue");

  // 1. Default 'ask' policy with no answerer fails closed ('unavailable')
  assert.equal(approval.effectivePolicy(agent.session), "ask");
  const askOutcome = await approval.request({
    agent,
    toolName: "bash",
    callId: "call-1",
    reason: "default ask without answerer",
  });
  assert.equal(askOutcome, "unavailable");

  // 2. Switch session policy to 'never'; even with a permissive answerer, request is deterministically rejected
  let answererCalled = 0;
  ctx.on("approval/request", () => {
    answererCalled += 1;
    return "allowed-once";
  });

  setApprovalPolicy(agent.session, "never");
  assert.equal(approval.effectivePolicy(agent.session), "never");
  assert.equal(approval.overrideOf(agent.session), "never");

  const neverOutcome = await approval.request({
    agent,
    toolName: "bash",
    callId: "call-2",
    reason: "unattended background prep",
  });
  assert.equal(neverOutcome, "rejected");
  assert.equal(answererCalled, 0, "answerer waterfall must not be invoked under 'never' policy");

  const events = agent.session.snapshotEvents();
  const types = events.map((e) => e.type);
  assert.ok(types.includes("approval/policy"));
  assert.ok(types.includes("approval/asked"));
  assert.ok(types.includes("approval/decided"));
});
