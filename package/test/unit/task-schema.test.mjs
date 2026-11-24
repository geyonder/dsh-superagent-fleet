// 单元测试：TaskRecord 载荷校验。对照 docs/MVP开发蓝图.md §5 字段表。
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTaskPayload, TaskSchemaError } from '../../host/task-schema.js';

const NOW = '2026-11-16T10:00:00Z';
const HASH = `sha256:${'0'.repeat(64)}`;

function payload(over = {}) {
  return {
    schemaVersion: 1,
    workspaceId: 'ws-1',
    taskId: 'T-20261116-01',
    title: '示例',
    status: 'planned',
    createdAt: NOW,
    updatedAt: NOW,
    reopenedFrom: null,
    planPath: 'tasks/T-20261116-01/plan.md',
    planHash: HASH,
    writeScopes: ['src/'],
    base: null,
    worktree: null,
    activeSessionId: 's1',
    sessions: [{ sessionId: 's1', role: 'active', joinedAt: NOW }],
    operation: null,
    archive: null,
    lastError: null,
    ...over,
  };
}

function expectFail(fn) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof TaskSchemaError, `expected TaskSchemaError, got ${err}`);
    return true;
  });
}

test('合法载荷通过；draft 占位需显式 allowDraftPlaceholders', () => {
  validateTaskPayload(payload());
  const draft = payload({ status: 'draft', taskId: null, planPath: null, planHash: null, activeSessionId: null, sessions: [] });
  validateTaskPayload(draft, { allowDraftPlaceholders: true });
  expectFail(() => validateTaskPayload(draft));
});

test('planHash / taskId / 时间格式收紧', () => {
  expectFail(() => validateTaskPayload(payload({ planHash: 'abc' })));
  expectFail(() => validateTaskPayload(payload({ planHash: `sha256:${'0'.repeat(63)}` })));
  expectFail(() => validateTaskPayload(payload({ taskId: 'X-20261116-01' })));
  expectFail(() => validateTaskPayload(payload({ createdAt: '2026-11-16 10:00' })));
  expectFail(() => validateTaskPayload(payload({ schemaVersion: 2 })));
  expectFail(() => validateTaskPayload(payload({ title: '长'.repeat(201) })));
});

test('相对路径约束：planPath 与 writeScopes 不允许 .. 或绝对路径', () => {
  expectFail(() => validateTaskPayload(payload({ planPath: '/etc/passwd' })));
  expectFail(() => validateTaskPayload(payload({ planPath: 'tasks/../secret' })));
  expectFail(() => validateTaskPayload(payload({ writeScopes: ['../out'] })));
  expectFail(() => validateTaskPayload(payload({ writeScopes: [''] })));
});

test('MVP 禁止 worktree；会话角色唯一性；active 不变量', () => {
  expectFail(() => validateTaskPayload(payload({ worktree: { path: 'x' } })));
  expectFail(() => validateTaskPayload(payload({
    sessions: [
      { sessionId: 's1', role: 'active', joinedAt: NOW },
      { sessionId: 's2', role: 'active', joinedAt: NOW },
    ],
  })));
  expectFail(() => validateTaskPayload(payload({ status: 'active', activeSessionId: null })));
  expectFail(() => validateTaskPayload(payload({
    status: 'active',
    sessions: [{ sessionId: 's1', role: 'source', joinedAt: NOW }],
  })));
  expectFail(() => validateTaskPayload(payload({ sessions: [{ sessionId: 's1', role: 'owner', joinedAt: NOW }] })));
});

test('operation / archive / lastError 形状', () => {
  validateTaskPayload(payload({ operation: { operationId: 'op-1', kind: 'handoff', requestId: 'r1', phase: 'prepared' } }));
  expectFail(() => validateTaskPayload(payload({ operation: { operationId: 'op-1' } })));
  validateTaskPayload(payload({
    status: 'archived', activeSessionId: null,
    sessions: [{ sessionId: 's1', role: 'source', joinedAt: NOW }],
    archive: { archivePath: 'docs/archive/2026-11/T-20261116-01/', archivedAt: NOW, movedPaths: ['tasks/T-20261116-01/plan.md'] },
    planPath: 'docs/archive/202611/T-20261116-01/plan.md',
  }));
  expectFail(() => validateTaskPayload(payload({ archive: { archivePath: 'x' } })));
  // archived 状态必须携带非空 archive 记录（归档转换在同一份 payload 内写入）。
  expectFail(() => validateTaskPayload(payload({
    status: 'archived', activeSessionId: null,
    sessions: [{ sessionId: 's1', role: 'source', joinedAt: NOW }],
  })));
  expectFail(() => validateTaskPayload(payload({ lastError: 'oops' })));
});
