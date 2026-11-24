import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RegistryStore } from './registry.mjs';

const START = new Date('2026-01-02T03:04:05.000Z');

function writer(root, instanceId = 'writer-b', options = {}) {
  return new RegistryStore({
    root,
    instanceId,
    pid: instanceId === 'writer-a' ? 1001 : 1002,
    hostname: `${instanceId}.test`,
    now: () => START,
    ...options,
  });
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'p0-registry-spike-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = writer(root, 'writer-a');
  await store.initialize();
  return { root, store };
}

function request(overrides = {}) {
  return {
    requestId: 'req-1',
    taskId: 'task-1',
    expectedCommitSeq: 0,
    expectedRevision: 0,
    payload: { title: 'first' },
    ...overrides,
  };
}

async function assertNoTemporaryFiles(root) {
  const names = await readdir(root);
  assert.deepEqual(names.filter((name) => name.startsWith('.registry.json.') && name.endsWith('.tmp')), []);
}

test('two writers use exclusive atomic lock creation with complete owner metadata', async (t) => {
  const { root, store } = await fixture(t);
  const firstLock = await store.acquireLock();
  const firstText = await readFile(store.paths.lock, 'utf8');
  const metadata = JSON.parse(firstText);
  assert.equal(metadata.lockId, firstLock.lockId);
  assert.equal(metadata.instanceId, 'writer-a');
  assert.equal(metadata.pid, 1001);
  assert.equal(metadata.hostname, 'writer-a.test');
  assert.equal(metadata.startedAt, START.toISOString());
  assert.equal(metadata.heartbeatAt, START.toISOString());

  const second = writer(root);
  await assert.rejects(second.acquireLock(), { code: 'LOCK_HELD' });
  assert.equal(await readFile(store.paths.lock, 'utf8'), firstText);
  assert.equal(await store.releaseLock(firstLock), true);

  const secondLock = await second.acquireLock();
  assert.notEqual(secondLock.lockId, firstLock.lockId);
  assert.equal(await second.releaseLock(secondLock), true);
});

test('an old heartbeat alone never lets another writer steal the lock', async (t) => {
  const { root, store } = await fixture(t);
  const staleOwner = writer(root, 'writer-a', {
    now: () => new Date('2020-01-01T00:00:00.000Z'),
  });
  const lock = await staleOwner.acquireLock();
  const before = await readFile(store.paths.lock, 'utf8');
  const contender = writer(root, 'writer-b', {
    now: () => new Date('2026-01-01T00:00:00.000Z'),
  });

  await assert.rejects(contender.acquireLock(), { code: 'LOCK_HELD' });
  assert.equal(await readFile(store.paths.lock, 'utf8'), before);
  assert.equal(JSON.parse(before).heartbeatAt, '2020-01-01T00:00:00.000Z');
  await staleOwner.releaseLock(lock);
});

test('a second writer with a stale global commitSeq is rejected by CAS', async (t) => {
  const { root, store } = await fixture(t);
  const second = writer(root);
  await store.commit(request({ requestId: 'req-a', payload: { writer: 'a' } }));
  const before = await readFile(store.paths.registry, 'utf8');

  await assert.rejects(second.commit(request({
    requestId: 'req-b', payload: { writer: 'b' },
  })), { code: 'STALE_COMMIT_SEQ' });
  assert.equal(await readFile(store.paths.registry, 'utf8'), before);
  const state = JSON.parse(before);
  assert.equal(state.commitSeq, 1);
  assert.equal(state.tasks.length, 1);
  assert.equal(state.receipts.length, 1);
  await assertNoTemporaryFiles(root);
});

test('same requestId and same payload returns the first receipt without rewriting', async (t) => {
  const { store } = await fixture(t);
  const original = request({ payload: { nested: { b: 2, a: 1 } } });
  const first = await store.commit(original);
  const firstText = await readFile(store.paths.registry, 'utf8');

  const replay = await store.commit(request({ payload: { nested: { a: 1, b: 2 } } }));
  assert.deepEqual(replay, first);
  assert.deepEqual(replay, {
    status: 'applied',
    requestId: 'req-1',
    taskId: 'task-1',
    commitSeq: 1,
    taskRevision: 1,
  });
  assert.equal(await readFile(store.paths.registry, 'utf8'), firstText);
});

test('same requestId with different payload returns conflict and has no side effect', async (t) => {
  const { store } = await fixture(t);
  await store.commit(request());
  const before = await readFile(store.paths.registry, 'utf8');

  assert.deepEqual(await store.commit(request({ payload: { title: 'different' } })), {
    status: 'conflict',
    code: 'REQUEST_ID_CONFLICT',
    requestId: 'req-1',
  });
  assert.equal(await readFile(store.paths.registry, 'utf8'), before);
});

test('stale task revision is rejected without advancing commitSeq', async (t) => {
  const { store } = await fixture(t);
  await store.commit(request());
  const before = await readFile(store.paths.registry, 'utf8');

  await assert.rejects(store.commit(request({
    requestId: 'req-2',
    expectedCommitSeq: 1,
    expectedRevision: 0,
    payload: { title: 'stale' },
  })), { code: 'STALE_REVISION' });
  assert.equal(await readFile(store.paths.registry, 'utf8'), before);
});

test('injected atomic rename failure preserves the previous complete file', async (t) => {
  const { root, store } = await fixture(t);
  await store.commit(request());
  const before = await readFile(store.paths.registry, 'utf8');
  const failing = writer(root, 'writer-b', {
    renameImpl: async () => {
      const error = new Error('injected rename failure');
      error.code = 'EIO';
      throw error;
    },
  });

  await assert.rejects(failing.commit(request({
    requestId: 'req-2', expectedCommitSeq: 1, expectedRevision: 1,
  })), { code: 'EIO' });
  const after = await readFile(store.paths.registry, 'utf8');
  assert.equal(after, before);
  assert.ok(after.length > 0);
  assert.doesNotThrow(() => JSON.parse(after));
  await assertNoTemporaryFiles(root);
});

test('injected crash before rename preserves the previous complete file', async (t) => {
  const { root, store } = await fixture(t);
  await store.commit(request());
  const before = await readFile(store.paths.registry, 'utf8');
  const crashing = writer(root, 'writer-b', {
    beforeRename: async () => {
      const error = new Error('injected crash before rename');
      error.code = 'CRASH_BEFORE_RENAME';
      throw error;
    },
  });

  await assert.rejects(crashing.commit(request({
    requestId: 'req-2', expectedCommitSeq: 1, expectedRevision: 1,
  })), { code: 'CRASH_BEFORE_RENAME' });
  const after = await readFile(store.paths.registry, 'utf8');
  assert.equal(after, before);
  assert.ok(after.length > 0);
  assert.doesNotThrow(() => JSON.parse(after));
  await assertNoTemporaryFiles(root);
});

test('injected crash after rename exposes a complete new file and persists the receipt', async (t) => {
  const { root, store } = await fixture(t);
  await store.commit(request());
  const crashing = writer(root, 'writer-b', {
    afterRename: async () => {
      const error = new Error('injected crash after rename');
      error.code = 'CRASH_AFTER_RENAME';
      throw error;
    },
  });
  const committedRequest = request({
    requestId: 'req-2', expectedCommitSeq: 1, expectedRevision: 1, payload: { title: 'second' },
  });
  await assert.rejects(crashing.commit(committedRequest), { code: 'CRASH_AFTER_RENAME' });

  const text = await readFile(store.paths.registry, 'utf8');
  const state = JSON.parse(text);
  assert.ok(text.length > 0);
  assert.equal(state.commitSeq, 2);
  assert.equal(state.tasks[0].payload.title, 'second');
  const replayed = await writer(root, 'writer-c').commit(committedRequest);
  assert.deepEqual(replayed, {
    status: 'applied',
    requestId: 'req-2',
    taskId: 'task-1',
    commitSeq: 2,
    taskRevision: 2,
  });
  assert.equal(await readFile(store.paths.registry, 'utf8'), text);
  await assertNoTemporaryFiles(root);
});

test('corrupt registry is quarantined byte-for-byte and never cleared or auto-recreated', async (t) => {
  const { root, store } = await fixture(t);
  await store.commit(request());
  const corrupt = '{"commitSeq":';
  await writeFile(store.paths.registry, corrupt, 'utf8');
  const next = request({ requestId: 'req-2', expectedCommitSeq: 1, expectedRevision: 1 });

  await assert.rejects(store.commit(next), { code: 'CORRUPT_REGISTRY' });
  await assert.rejects(readFile(store.paths.registry, 'utf8'), { code: 'ENOENT' });
  const quarantineNames = await readdir(store.paths.quarantine);
  assert.equal(quarantineNames.length, 1);
  assert.equal(await readFile(join(store.paths.quarantine, quarantineNames[0]), 'utf8'), corrupt);

  await assert.rejects(writer(root).commit(next), { code: 'REGISTRY_MISSING' });
  await assert.rejects(store.initialize(), { code: 'REGISTRY_QUARANTINED' });
  await assert.rejects(readFile(store.paths.registry, 'utf8'), { code: 'ENOENT' });
  await assertNoTemporaryFiles(root);
});

test('same-host dead PID lock is quarantined and recovered cleanly', async (t) => {
  const { root } = await fixture(t);
  const deadHost = 'shared-host.test';
  const deadOwner = writer(root, 'dead-writer', {
    pid: 999991,
    hostname: deadHost,
  });
  const deadLock = await deadOwner.acquireLock();
  const deadLockText = await readFile(deadOwner.paths.lock, 'utf8');

  const liveContender = writer(root, 'live-writer', {
    pid: 2002,
    hostname: deadHost,
    isPidAlive: (pid) => pid !== 999991,
  });
  const recoveredLock = await liveContender.acquireLock();
  assert.notEqual(recoveredLock.lockId, deadLock.lockId);
  assert.equal(recoveredLock.pid, 2002);

  const quarantineNames = await readdir(liveContender.paths.quarantine);
  assert.equal(quarantineNames.length, 1);
  assert.match(quarantineNames[0], /^lock-/);
  assert.equal(await readFile(join(liveContender.paths.quarantine, quarantineNames[0]), 'utf8'), deadLockText);
  assert.equal(await liveContender.releaseLock(recoveredLock), true);
});

test('cross-host lock is never stolen even if local PID check says dead', async (t) => {
  const { root } = await fixture(t);
  const remoteOwner = writer(root, 'remote-writer', {
    pid: 999992,
    hostname: 'host-a.test',
  });
  const remoteLock = await remoteOwner.acquireLock();

  const localContender = writer(root, 'local-writer', {
    pid: 2003,
    hostname: 'host-b.test',
    isPidAlive: () => false,
  });
  await assert.rejects(localContender.acquireLock(), { code: 'LOCK_HELD' });
  assert.equal(await remoteOwner.releaseLock(remoteLock), true);
});
