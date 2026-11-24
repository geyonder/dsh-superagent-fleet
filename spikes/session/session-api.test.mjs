import test from "node:test";
import assert from "node:assert/strict";
import {
  DSH_ROOT,
  createRuntime,
  neverAbort,
  promptRequest,
  versions,
} from "./runtime.mjs";

const address = (sessionId) => ({ kind: "session", sessionId });

test("P0-SESSION: real create/rename/prompt admission and page/follow ordering", async (t) => {
  t.diagnostic(`DSH_ROOT=${DSH_ROOT}`);
  t.diagnostic(`versions=${JSON.stringify(versions)}`);
  const runtime = await createRuntime(t);
  const { controller, liveAgents, admissionCalls, forbiddenCalls } = runtime;
  const sessionId = "session-p0-fixed";
  const cwd = runtime.cwdFor("fixed-project");

  // Real SessionController/SessionStore: a fresh caller-selected id is honored.
  assert.deepEqual(await controller.create({ sessionId, cwd }), { sessionId });
  const agent = liveAgents.get(sessionId);
  assert.ok(agent, "synthetic adapter exposes the admitted Agent for inspection");
  assert.equal(agent.session.header.cwd, cwd);
  assert.equal(agent.session.snapshotEvents().length, 0);

  // Real SessionController + SessionTitleService + Session.append.
  const renamed = await controller.rename({ sessionId, title: "P0 synthetic session" });
  assert.equal(renamed.title, "P0 synthetic session");
  assert.equal(renamed.seq, 0);

  const follow = controller.follow({ address: address(sessionId) }, neverAbort);
  try {
    const opening = await follow.next();
    assert.equal(opening.done, false);
    assert.equal(opening.value.type, "snapshot");
    assert.equal(opening.value.header.id, sessionId);
    assert.equal(opening.value.cursor, 0);
    assert.deepEqual(opening.value.records.map((record) => record.event.type), ["session/title"]);

    // Real prompt() reaches synthetic followup(); accepted does not run a model
    // and does not itself persist user/message in this admission-only adapter.
    assert.deepEqual(
      await controller.prompt(promptRequest(sessionId, "req-queue", "queue", "queued prompt"), neverAbort),
      { accepted: true },
    );
    assert.equal(agent.inbox.nextTurn.length, 1);
    assert.equal(agent.inbox.nextStep.length, 0);
    assert.equal(agent.syntheticDrainCount, 0);
    assert.equal(agent.session.snapshotEvents().length, 1);
    assert.deepEqual(admissionCalls, [
      { sessionId, mode: "queue", requestId: "req-queue" },
    ]);

    const acceptedPage = await controller.events({
      address: address(sessionId),
      throughSeq: opening.value.cursor,
      maxMessages: 50,
    }, neverAbort);
    assert.deepEqual(acceptedPage.records.map((record) => record.event.type), ["session/title"]);
    assert.equal(acceptedPage.hasMore, false);

    // Test-only drain writes through the real Session event/publish machinery.
    agent.drain("queue");
    const turnStart = await follow.next();
    const queuedMessage = await follow.next();
    assert.equal(turnStart.value.type, "event");
    assert.equal(turnStart.value.event.type, "turn/start");
    assert.equal(turnStart.value.event.seq, 1);
    assert.equal(queuedMessage.value.type, "event");
    assert.equal(queuedMessage.value.event.type, "user/message");
    assert.equal(queuedMessage.value.event.seq, 2);
    assert.equal(queuedMessage.value.event.data.source.rpcId, "req-queue");

    assert.deepEqual(
      await controller.prompt(promptRequest(sessionId, "req-steer", "steer", "steering prompt"), neverAbort),
      { accepted: true },
    );
    assert.equal(agent.inbox.nextTurn.length, 0);
    assert.equal(agent.inbox.nextStep.length, 1);
    assert.equal(agent.syntheticDrainCount, 1);
    assert.equal(agent.session.snapshotEvents().length, 3);

    agent.drain("steer");
    const steeredMessage = await follow.next();
    assert.equal(steeredMessage.value.type, "event");
    assert.equal(steeredMessage.value.event.type, "user/message");
    assert.equal(steeredMessage.value.event.seq, 3);
    assert.equal(steeredMessage.value.event.data.source.rpcId, "req-steer");

    const page = await controller.events({
      address: address(sessionId),
      throughSeq: 3,
      maxMessages: 50,
    }, neverAbort);
    assert.deepEqual(page.records.map((record) => [record.event.seq, record.event.type]), [
      [0, "session/title"],
      [1, "turn/start"],
      [2, "user/message"],
      [3, "user/message"],
    ]);
    assert.equal(page.hasMore, false);

    // Real hasPromptRequest dedupe: same durable requestId is acknowledged but
    // not admitted to the synthetic Agent a second time.
    assert.deepEqual(
      await controller.prompt(promptRequest(sessionId, "req-queue", "queue", "queued prompt"), neverAbort),
      { accepted: true },
    );
    assert.equal(admissionCalls.length, 2);
    assert.equal(agent.session.snapshotEvents().length, 4);
    assert.deepEqual(forbiddenCalls, []);
    t.diagnostic("PASS real Host API + synthetic admission-only Agent; no model response was produced");
  } finally {
    await follow.return();
  }
});

test("P0-SESSION: fixed id is not a reservation when the named session is non-reusable", async (t) => {
  const runtime = await createRuntime(t);
  const { controller, liveAgents } = runtime;
  const sessionId = "session-p0-collision";
  const cwd = runtime.cwdFor("collision-project");

  assert.deepEqual(await controller.create({ sessionId, cwd }), { sessionId });
  const original = liveAgents.get(sessionId);
  await controller.prompt(promptRequest(sessionId, "req-start", "queue", "start original"), neverAbort);
  original.drain("queue");
  const originalTranscriptCount = original.session.snapshotEvents()
    .filter((event) => event.type === "turn/start" || event.type === "user/message").length;

  // Real create() treats archived ids as non-reusable. This deliberately avoids
  // claiming started-session semantics without the full Agent-loop projections.
  runtime.ctx.workspaceRegistry.archivedSessionIds.push(sessionId);
  const second = await controller.create({ sessionId, cwd });
  assert.notEqual(second.sessionId, sessionId);
  assert.match(second.sessionId, /^session-[0-9a-f-]{36}$/);
  assert.ok(liveAgents.has(second.sessionId));
  assert.equal(liveAgents.get(sessionId), original);
  assert.equal(original.session.snapshotEvents()
    .filter((event) => event.type === "turn/start" || event.type === "user/message").length,
  originalTranscriptCount);
  t.diagnostic(`PASS non-reusable id remapped: ${sessionId} -> ${second.sessionId}`);
});

test("P0-SESSION: a live blank named session is reused without duplication", async (t) => {
  const runtime = await createRuntime(t);
  const { controller, liveAgents } = runtime;
  const sessionId = "session-p0-blank-reuse";
  const cwd = runtime.cwdFor("blank-project");

  assert.deepEqual(await controller.create({ sessionId, cwd }), { sessionId });
  const original = liveAgents.get(sessionId);
  assert.deepEqual(await controller.create({ sessionId, cwd }), { sessionId });
  assert.equal(liveAgents.get(sessionId), original);
  assert.equal(liveAgents.size, 1);
  t.diagnostic("PASS live blank create reused the exact id and Agent");
});
