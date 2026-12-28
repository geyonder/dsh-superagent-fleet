import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDshRuntime } from './dsh-runtime.mjs';
import { createFleetProjection } from './projection.mjs';

const header = { version: 4, id: 'synthetic-only', createdAt: 0, isSeeded: false };
const events = [
  { seq: 0, time: 0, type: 'turn/start', data: { turn: 1 } },
  { seq: 1, time: 1, type: 'session/end-seed', data: {} },
  { seq: 2, time: 2, type: 'turn/end', data: { turn: 1, reason: 'success' } },
];

function realDefinition(z, applied) {
  const entry = z.object({
    seq: z.number().int().nonnegative(),
    type: z.string(),
    text: z.string(),
    truncated: z.boolean(),
  });
  const stateSchema = z.object({
    entries: z.array(entry),
    omittedEntries: z.number().int().nonnegative(),
  });
  const unit = createFleetProjection({ stateSchema, viewSchema: stateSchema });
  if (applied) {
    const apply = unit.apply;
    unit.apply = (state, event) => {
      applied.push(event.seq);
      return apply(state, event);
    };
  }
  return unit;
}

function registryFixture(runtime, unit) {
  const context = new runtime.Context();
  const registry = new runtime.SessionProjectionRegistry(context);
  const dispose = registry.register(unit);
  return { registry, dispose };
}

async function createV030Fixture(runtime, unit, t) {
  const context = new runtime.Context();
  await context.plugin(runtime.PersistedSessionDataService).await();
  await context.plugin(runtime.SessionStore).await();
  const registryFiber = context.plugin(runtime.SessionProjectionRegistry);
  await registryFiber.await();
  const registry = context.sessionProjections;
  const handle = await registry.register(unit);
  t.after(async () => {
    await handle.dispose();
    await context.fiber.dispose();
  });
  const data = await context.sessionData.create('synthetic-only', {});
  const session = context.sessions.prepare(data, { mode: 'create' });
  const detach = context.sessions.enter(session);
  t.after(detach);
  context.sessions.announce(session);
  return { context, registry, handle, session };
}

// 版本验收区间：>= 0.2.2-rc.2 且 < 0.4.0。自己实现比较，不引入新的依赖包。
// 规则依据 semver：同主/次/补丁号下，带预发布后缀（如 -rc.2）小于正式版；
// 预发布标识逐段比较，纯数字按数值比，数字段小于字母数字段。
function isPrereleaseAtLeast(pre, floor) {
  const ids = pre.split('.');
  const length = Math.max(ids.length, floor.length);
  for (let index = 0; index < length; index += 1) {
    const a = ids[index];
    const b = floor[index];
    if (a === undefined) return false; // 例：0.2.2-rc 小于 0.2.2-rc.2
    if (b === undefined) return true;  // 超出下限位数，一定不低于下限
    const aNumber = /^\d+$/.test(a) ? Number(a) : null;
    const bNumber = /^\d+$/.test(b) ? Number(b) : null;
    if (aNumber !== null && bNumber !== null) {
      if (aNumber !== bNumber) return aNumber > bNumber;
    } else if (aNumber !== null) {
      return false; // 纯数字段小于字母数字段
    } else if (bNumber !== null) {
      return true;
    } else if (a !== b) {
      return a > b;
    }
  }
  return true; // 与下限完全相等也算通过
}

// 版本验收区间：>= 0.2.2-rc.2 且 < 0.5.0（兼容 DSH 0.2.2-rc.2 至 0.4.x）。
function isAcceptedDshVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*))?$/.exec(version);
  if (!match) return false;
  const [, major, minor, patch, pre] = match;
  const [M, m, p] = [major, minor, patch].map(Number);
  if (M >= 1 || m >= 5) return false; // 上限：必须小于 0.5.0
  if (M === 0 && m === 2 && p === 2) {
    return pre === undefined ? true : isPrereleaseAtLeast(pre, ['rc', '2']);
  }
  return M === 0 && ((m === 2 && p > 2) || m === 3 || m === 4); // 0.2.3+、0.3.x 及 0.4.x
}

test('installed exports execute full and checkpoint-tail restore in an isolated Context', async (t) => {
  const runtime = await loadDshRuntime();
  assert.ok(
    isAcceptedDshVersion(runtime.packageJson.version),
    `DSH runtime 版本不在验收区间（要求 >= 0.2.2-rc.2 且 < 0.5.0）：${runtime.packageJson.version}`,
  );
  assert.deepEqual(runtime.exports.sort(), ['SessionProjectionRegistry', 'default']);
  assert.strictEqual(runtime.defaultExport, runtime.SessionProjectionRegistry);

  const applied = [];
  const unit = realDefinition(runtime.z, applied);
  if (typeof runtime.SessionProjectionRegistry.prototype.restore === 'function') {
    const { registry, dispose } = registryFixture(runtime, unit);
    t.after(dispose);

    const prefix = registry.restore({}, events.slice(0, 2), 0, header, 0);
    assert.equal(prefix.snapshot.asOfSeq, 1);
    const baseSeq = registry.restoreFloor(prefix.checkpoint);
    assert.equal(baseSeq, 1);
    const tail = registry.restore(prefix.checkpoint, events.slice(baseSeq), baseSeq, header, 0);
    const cold = registry.restore({}, events, 0, header, 0);

    assert.deepEqual(applied, [0, 1, 2, 0, 1, 2]);
    assert.equal(tail.snapshot.asOfSeq, 2);
    assert.deepEqual(tail, cold);
    assert.deepEqual(tail.checkpoint[unit.key], {
      ver: 1,
      seq: 2,
      val: {
        entries: [
          { seq: 0, type: 'turn/start', text: 'turn 1 started', truncated: false },
          { seq: 2, type: 'turn/end', text: 'turn 1 ended: success', truncated: false },
        ],
        omittedEntries: 0,
      },
    });
    return;
  }

  // DSH 0.3.0+ 路径：SessionProjectionRegistry 由 ctx.sessionData 驱动。
  assert.ok(runtime.SessionStore && runtime.PersistedSessionDataService, 'DSH 0.3.0+ requires SessionStore and PersistedSessionDataService');
  const { registry, handle, session } = await createV030Fixture(runtime, unit, t);
  session.append('turn/start', { turn: 1 });
  session.append('turn/end', { turn: 1, reason: 'success' });

  const state = handle.stateOf(session);
  assert.deepEqual(applied, [0, 1]);
  assert.deepEqual(state, {
    entries: [
      { seq: 0, type: 'turn/start', text: 'turn 1 started', truncated: false },
      { seq: 1, type: 'turn/end', text: 'turn 1 ended: success', truncated: false },
    ],
    omittedEntries: 0,
  });
  const snap = registry.getProjections(session);
  assert.equal(snap.asOfSeq, 1);
  assert.deepEqual(snap.values[unit.key], state);
});

test('installed runtime rejects bad state and cold-replays an out-of-range checkpoint', async (t) => {
  const runtime = await loadDshRuntime();
  const unit = realDefinition(runtime.z);
  if (typeof runtime.SessionProjectionRegistry.prototype.restore === 'function') {
    const { registry, dispose } = registryFixture(runtime, unit);
    t.after(dispose);
    const good = registry.restore({}, events, 0, header, 0);
    const bad = {
      [unit.key]: { ver: 1, seq: 2, val: { entries: 'broken', omittedEntries: 0 } },
    };
    assert.deepEqual(registry.viewCheckpoint(bad), {});
    assert.throws(() => registry.restore(bad, events, 0, header, 0));

    const rolledBack = {
      [unit.key]: { ...good.checkpoint[unit.key], seq: 99 },
    };
    const rebuilt = registry.restore(rolledBack, events, 0, header, 0);
    assert.deepEqual(rebuilt, good);
    return;
  }

  // DSH 0.3.0+ 路径：apply 抛错时该 key 停在出错前前缀，读取抛出错误但后续 append 不被阻断。
  const boom = new Error('synthetic projection transition error');
  const baseApply = unit.apply;
  unit.apply = (state, event) => {
    if (event.type === 'turn/end') throw boom;
    return baseApply(state, event);
  };
  const { registry, handle, session } = await createV030Fixture(runtime, unit, t);
  session.append('turn/start', { turn: 1 });
  assert.equal(handle.stateOf(session).entries.length, 1);

  session.append('turn/end', { turn: 1, reason: 'success' });
  assert.throws(() => handle.stateOf(session), (err) => err === boom);
  const snap = registry.getProjections(session);
  assert.equal(snap.meta[unit.key]?.error, true);
  assert.equal(snap.meta[unit.key]?.seq, 0);
  assert.equal(snap.error, boom);
  assert.equal(snap.values[unit.key]?.entries?.length, 1);

  // 会话日志自身仍可继续追加事件。
  session.append('turn/start', { turn: 2 });
  assert.equal(session.seq, 3);
});
