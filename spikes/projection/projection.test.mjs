import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createFleetProjection,
  parseFleetState,
  parseFleetView,
  projectTask,
} from './projection.mjs';

const definition = (limits = {}) => createFleetProjection({
  stateSchema: { parse: parseFleetState },
  viewSchema: { parse: parseFleetView },
  ...limits,
});
const header = (id) => ({ version: 4, id, createdAt: 0, isSeeded: false });
const event = (seq, type, data, time = seq) => ({ seq, time, type, data });
const turn = (seq, value = seq + 1, time = seq) => event(seq, 'turn/start', { turn: value }, time);
const noise = (seq, time = seq) => event(seq, 'session/end-seed', {}, time);
const user = (seq, text) => event(seq, 'user/message', {
  content: [{ type: 'text', text }],
});
const session = (id, events) => ({ header: header(id), events });
const comparable = ({ state, checkpoint, view }) => ({ state, checkpoint, view });

test('init/apply/view are synchronous plain JSON; unrelated events keep state reference', () => {
  const unit = definition();
  const initial = unit.init(header('s-a'), 0);
  assert.strictEqual(unit.apply(initial, noise(0)), initial);
  const next = unit.apply(initial, turn(0));
  assert.notStrictEqual(next, initial);
  assert.equal(next instanceof Promise, false);
  assert.deepEqual(initial, { entries: [], omittedEntries: 0 });
  const view = unit.wire.view(next);
  assert.equal(view instanceof Promise, false);
  assert.deepEqual(JSON.parse(JSON.stringify(next)), next);
  assert.deepEqual(JSON.parse(JSON.stringify(view)), view);
  assert.deepEqual(view.entries[0], {
    seq: 0,
    type: 'turn/start',
    text: 'turn 1 started',
    truncated: false,
  });
});

test('multi-session checkpoint tails and appended lineage match a cold replay', () => {
  const unit = definition({ maxEntries: 10 });
  const original = [
    session('s-a', [turn(0, 1), noise(1)]),
    session('s-b', [turn(0, 2), turn(1, 3)]),
  ];
  const cold = projectTask({ definition: unit, lineage: original });
  assert.deepEqual(cold.checkpoint, { 's-a': 1, 's-b': 1 });
  const before = JSON.stringify(comparable(cold));

  const extended = [
    session('s-a', [...original[0].events, noise(2)]),
    session('s-b', [...original[1].events, turn(2, 4)]),
    session('s-c', [turn(0, 5)]),
  ];
  const incremental = projectTask({ definition: unit, lineage: extended, previous: cold });
  assert.equal(incremental.recovery.mode, 'incremental');
  assert.equal(incremental.stats.appliedEvents, 3);
  assert.deepEqual(incremental.checkpoint, { 's-a': 2, 's-b': 2, 's-c': 0 });
  assert.equal(JSON.stringify(comparable(cold)), before);

  const rebuilt = projectTask({ definition: unit, lineage: extended });
  assert.deepEqual(comparable(incremental), comparable(rebuilt));
});

test('merge order is lineage order then eventSeq, independent of input order and timestamps', () => {
  const unit = definition();
  const ordered = [
    session('s-a', [turn(0, 1, 100), noise(1, 101), turn(2, 2, 102)]),
    session('s-b', [turn(0, 3, 1), turn(1, 4, 2)]),
  ];
  const shuffled = [
    session('s-a', [ordered[0].events[2], ordered[0].events[0], ordered[0].events[1]]),
    session('s-b', [ordered[1].events[1], ordered[1].events[0]]),
  ];
  const left = projectTask({ definition: unit, lineage: ordered });
  const right = projectTask({ definition: unit, lineage: shuffled });
  assert.deepEqual(comparable(left), comparable(right));
  assert.deepEqual(left.view.sessions.map((entry) => entry.sessionId), ['s-a', 's-b']);
  assert.deepEqual(left.view.sessions[0].entries.map((entry) => entry.seq), [0, 2]);
});

test('checkpoint ahead of the log is quarantined for a full seq-rollback rebuild', () => {
  const unit = definition();
  const lineage = [session('s-a', [turn(0), noise(1)])];
  const cold = projectTask({ definition: unit, lineage });
  const previous = {
    state: structuredClone(cold.state),
    checkpoint: { 's-a': 99 },
  };
  const recovered = projectTask({ definition: unit, lineage, previous });
  assert.deepEqual(recovered.recovery, {
    mode: 'full',
    reason: 'seq-rollback',
    quarantine: ['projection-view', 'projection-checkpoint'],
  });
  assert.deepEqual(comparable(recovered), comparable(cold));
});

test('missing/malformed checkpoint, bad state, and corrupt view select full rebuild', async (t) => {
  const unit = definition();
  const lineage = [session('s-a', [turn(0), turn(1)])];
  const cold = projectTask({ definition: unit, lineage });
  const cases = [
    ['checkpoint-missing', (previous) => { delete previous.checkpoint['s-a']; }, false],
    ['checkpoint-corrupt', (previous) => { previous.checkpoint['s-a'] = '1'; }, false],
    ['state-corrupt', (previous) => { previous.state.sessions['s-a'].entries = 'broken'; }, false],
    ['view-corrupt', () => {}, true],
  ];
  for (const [reason, mutate, viewCorrupted] of cases) {
    await t.test(reason, () => {
      const previous = {
        state: structuredClone(cold.state),
        checkpoint: structuredClone(cold.checkpoint),
      };
      mutate(previous);
      const recovered = projectTask({ definition: unit, lineage, previous, viewCorrupted });
      assert.equal(recovered.recovery.mode, 'full');
      assert.equal(recovered.recovery.reason, reason);
      assert.deepEqual(recovered.recovery.quarantine, ['projection-view', 'projection-checkpoint']);
      assert.deepEqual(comparable(recovered), comparable(cold));
    });
  }
});

test('event output is bounded and records omitted/truncated content', () => {
  const unit = definition({ maxEntries: 3, maxTextChars: 12 });
  const lineage = [session('s-a', Array.from({ length: 7 }, (_, seq) => (
    user(seq, `message-${seq}-${'x'.repeat(100)}`)
  )))];
  const result = projectTask({ definition: unit, lineage });
  const view = result.view.sessions[0];
  assert.equal(view.entries.length, 3);
  assert.equal(view.omittedEntries, 4);
  assert.deepEqual(view.entries.map((entry) => entry.seq), [4, 5, 6]);
  for (const entry of view.entries) {
    assert.equal(entry.truncated, true);
    assert.ok(entry.text.length <= 12);
    assert.ok(entry.text.endsWith('…'));
  }
});

test('a missing eventSeq is rejected instead of silently replaying a gap', () => {
  const lineage = [session('s-a', [turn(0), turn(2)])];
  assert.throws(
    () => projectTask({ definition: definition(), lineage }),
    /non-contiguous eventSeq at offset 1/,
  );
});
