import { createHash, randomUUID } from 'node:crypto';
import {
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  unlink,
} from 'node:fs/promises';
import { hostname as osHostname } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export class RegistryError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = 'RegistryError';
    this.code = code;
  }
}

function canonicalize(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new RegistryError('INVALID_REQUEST', 'payload must contain JSON values only');
    }
    const result = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) {
        throw new RegistryError('INVALID_REQUEST', 'payload must not contain undefined');
      }
      result[key] = canonicalize(value[key]);
    }
    return result;
  }
  throw new RegistryError('INVALID_REQUEST', 'payload must contain JSON values only');
}

function validateRegistry(state) {
  if (
    !state || typeof state !== 'object' || Array.isArray(state)
    || state.formatVersion !== 1
    || !Number.isInteger(state.commitSeq) || state.commitSeq < 0
    || !Array.isArray(state.tasks) || !Array.isArray(state.receipts)
  ) {
    throw new Error('invalid registry envelope');
  }
  for (const task of state.tasks) {
    if (
      !task || typeof task.taskId !== 'string'
      || !Number.isInteger(task.revision) || task.revision < 1
      || !Object.hasOwn(task, 'payload')
    ) {
      throw new Error('invalid task record');
    }
  }
  for (const entry of state.receipts) {
    if (
      !entry || typeof entry.requestId !== 'string'
      || typeof entry.fingerprint !== 'string'
      || !entry.receipt || entry.receipt.status !== 'applied'
    ) {
      throw new Error('invalid receipt record');
    }
  }
}

function initialRegistry() {
  return { formatVersion: 1, commitSeq: 0, tasks: [], receipts: [] };
}

function defaultIsPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    // EPERM or other errors mean we cannot prove the process exited.
    return true;
  }
}

export class RegistryStore {
  constructor({
    root,
    instanceId = randomUUID(),
    pid = process.pid,
    hostname = osHostname(),
    now = () => new Date(),
    isPidAlive = defaultIsPidAlive,
    renameImpl = rename,
    beforeRename,
    afterRename,
  }) {
    if (!root) throw new TypeError('root is required');
    this.instanceId = instanceId;
    this.pid = pid;
    this.hostname = hostname;
    this.now = now;
    this.isPidAlive = isPidAlive;
    this.renameImpl = renameImpl;
    this.beforeRename = beforeRename;
    this.afterRename = afterRename;
    this.paths = {
      registry: join(resolve(root), 'registry.json'),
      lock: join(resolve(root), 'registry.lock'),
      quarantine: join(resolve(root), 'quarantine'),
    };
  }

  async initialize() {
    await mkdir(dirname(this.paths.registry), { recursive: true });
    return this.#withLock(async () => {
      try {
        return await this.#readRegistry();
      } catch (error) {
        if (error.code !== 'REGISTRY_MISSING') throw error;
      }
      if (await this.#hasQuarantinedFiles()) {
        throw new RegistryError(
          'REGISTRY_QUARANTINED',
          'refusing to initialize while quarantined registry files exist',
        );
      }
      const state = initialRegistry();
      await this.#atomicWrite(state);
      return state;
    });
  }

  async acquireLock() {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const timestamp = this.now().toISOString();
      const lock = {
        lockId: randomUUID(),
        instanceId: this.instanceId,
        pid: this.pid,
        hostname: this.hostname,
        startedAt: timestamp,
        heartbeatAt: timestamp,
      };
      let handle;
      let created = false;
      try {
        handle = await open(this.paths.lock, 'wx', 0o600);
        created = true;
        await handle.writeFile(`${JSON.stringify(lock, null, 2)}\n`, 'utf8');
        await handle.sync();
        return lock;
      } catch (error) {
        if (handle) {
          await handle.close().catch(() => {});
          handle = undefined;
        }
        if (created) await unlink(this.paths.lock).catch(() => {});
        if (error.code === 'EEXIST') {
          if (attempt === 0 && await this.#tryRecoverSameHostDeadLock()) {
            continue;
          }
          throw new RegistryError('LOCK_HELD', 'registry lock is held; TTL alone never steals it', { cause: error });
        }
        throw error;
      } finally {
        if (handle) await handle.close();
      }
    }
    throw new RegistryError('LOCK_HELD', 'registry lock is held; TTL alone never steals it');
  }

  async #tryRecoverSameHostDeadLock() {
    let existing;
    try {
      existing = JSON.parse(await readFile(this.paths.lock, 'utf8'));
    } catch {
      return false;
    }
    if (
      !existing || typeof existing !== 'object'
      || existing.hostname !== this.hostname
      || !Number.isInteger(existing.pid) || existing.pid <= 0
    ) {
      return false;
    }
    if (this.isPidAlive(existing.pid)) {
      return false;
    }
    await mkdir(this.paths.quarantine, { recursive: true });
    const destination = join(this.paths.quarantine, `lock-${existing.lockId ?? randomUUID()}-${randomUUID()}.json`);
    try {
      await rename(this.paths.lock, destination);
      return true;
    } catch (error) {
      // Another writer raced and removed/quarantined the stale lock first.
      if (error.code === 'ENOENT') return true;
      return false;
    }
  }

  async releaseLock(lock) {
    try {
      const current = JSON.parse(await readFile(this.paths.lock, 'utf8'));
      if (current.lockId !== lock.lockId) return false;
      await unlink(this.paths.lock);
      return true;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  }

  async commit(request) {
    const normalized = this.#validateRequest(request);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(normalized))
      .digest('hex');

    return this.#withLock(async (lock) => {
      const state = await this.#readRegistry();
      const prior = state.receipts.find((entry) => entry.requestId === request.requestId);
      if (prior) {
        if (prior.fingerprint !== fingerprint) {
          return {
            status: 'conflict',
            code: 'REQUEST_ID_CONFLICT',
            requestId: request.requestId,
          };
        }
        return structuredClone(prior.receipt);
      }
      if (request.expectedCommitSeq !== state.commitSeq) {
        throw new RegistryError(
          'STALE_COMMIT_SEQ',
          `expected commitSeq ${request.expectedCommitSeq}, found ${state.commitSeq}`,
        );
      }
      const taskIndex = state.tasks.findIndex((task) => task.taskId === request.taskId);
      const currentRevision = taskIndex === -1 ? 0 : state.tasks[taskIndex].revision;
      if (request.expectedRevision !== currentRevision) {
        throw new RegistryError(
          'STALE_REVISION',
          `expected task revision ${request.expectedRevision}, found ${currentRevision}`,
        );
      }

      const next = structuredClone(state);
      next.commitSeq += 1;
      const task = {
        taskId: request.taskId,
        revision: currentRevision + 1,
        payload: normalized.payload,
      };
      if (taskIndex === -1) next.tasks.push(task);
      else next.tasks[taskIndex] = task;
      const receipt = {
        status: 'applied',
        requestId: request.requestId,
        taskId: request.taskId,
        commitSeq: next.commitSeq,
        taskRevision: task.revision,
      };
      next.receipts.push({ requestId: request.requestId, fingerprint, receipt });

      await this.#assertLockOwner(lock);
      await this.#atomicWrite(next);
      return receipt;
    });
  }

  #validateRequest(request) {
    if (
      !request || typeof request.requestId !== 'string' || !request.requestId
      || typeof request.taskId !== 'string' || !request.taskId
      || !Number.isInteger(request.expectedCommitSeq) || request.expectedCommitSeq < 0
      || !Number.isInteger(request.expectedRevision) || request.expectedRevision < 0
    ) {
      throw new RegistryError('INVALID_REQUEST', 'invalid requestId/taskId/expectedCommitSeq/expectedRevision');
    }
    return {
      requestId: request.requestId,
      taskId: request.taskId,
      expectedCommitSeq: request.expectedCommitSeq,
      expectedRevision: request.expectedRevision,
      payload: canonicalize(request.payload),
    };
  }

  async #withLock(operation) {
    const lock = await this.acquireLock();
    try {
      return await operation(lock);
    } finally {
      await this.releaseLock(lock);
    }
  }

  async #assertLockOwner(lock) {
    try {
      const current = JSON.parse(await readFile(this.paths.lock, 'utf8'));
      if (current.lockId !== lock.lockId || current.instanceId !== this.instanceId) {
        throw new Error('lock owner changed');
      }
    } catch (error) {
      throw new RegistryError('LOCK_LOST', 'registry lock ownership was lost before rename', { cause: error });
    }
  }

  async #readRegistry() {
    let source;
    try {
      source = await readFile(this.paths.registry, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw new RegistryError('REGISTRY_MISSING', 'registry is missing; explicit recovery is required', { cause: error });
      }
      throw error;
    }
    try {
      const state = JSON.parse(source);
      validateRegistry(state);
      return state;
    } catch (error) {
      const quarantinePath = await this.#quarantineRegistry();
      const failure = new RegistryError(
        'CORRUPT_REGISTRY',
        `corrupt registry quarantined at ${quarantinePath}`,
        { cause: error },
      );
      failure.quarantinePath = quarantinePath;
      throw failure;
    }
  }

  async #quarantineRegistry() {
    await mkdir(this.paths.quarantine, { recursive: true });
    const destination = join(this.paths.quarantine, `registry-${randomUUID()}.json`);
    await rename(this.paths.registry, destination);
    return destination;
  }

  async #hasQuarantinedFiles() {
    try {
      return (await readdir(this.paths.quarantine)).length > 0;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  }

  async #atomicWrite(state) {
    const target = this.paths.registry;
    const temporary = join(
      dirname(target),
      `.${basename(target)}.${this.pid}.${randomUUID()}.tmp`,
    );
    let handle;
    let renamed = false;
    try {
      handle = await open(temporary, 'wx', 0o600);
      await handle.writeFile(`${JSON.stringify(state, null, 2)}\n`, 'utf8');
      await handle.sync();
      await handle.close();
      handle = undefined;
      await this.beforeRename?.({ temporary, target });
      await this.renameImpl(temporary, target);
      renamed = true;
      await this.afterRename?.({ temporary, target });
    } finally {
      if (handle) await handle.close();
      if (!renamed) {
        await unlink(temporary).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
    }
  }
}
