// 单元测试：状态机全部合法与非法转换。对照 docs/MVP开发蓝图.md §5.1 转换表。
// 运行：node --test 'package/test/unit/*.test.mjs'
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyTransition,
  FleetTransitionError,
  OP_NAMES,
  LIFECYCLES,
  findWorkspaceActiveConflict,
} from '../../host/state-machine.js';

const NOW = '2026-11-16T10:00:00Z';
const HASH = `sha256:${'0'.repeat(64)}`;
const SESSION = { sessionId: 's1', cwd: '/ws/one' };

function makeTask(over = {}) {
  return {
    schemaVersion: 1,
    workspaceId: 'ws-1',
    taskId: 'T-20261116-01',
    title: '示例任务',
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

function draftTask(over = {}) {
  return makeTask({ status: 'draft', activeSessionId: null, sessions: [], ...over });
}

function completedTask(over = {}) {
  return makeTask({
    status: 'completed',
    activeSessionId: null,
    sessions: [{ sessionId: 's1', role: 'source', joinedAt: NOW }],
    ...over,
  });
}

function expectReject(fn, code = 'TRANSITION_REJECTED') {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof FleetTransitionError, `expected FleetTransitionError, got ${err}`);
    assert.equal(err.code, code);
    return true;
  });
}

test('createTask：仅空位可用；产出 draft；必填齐全', () => {
  const next = applyTransition(null, 'createTask', {
    taskId: 'T-20261116-01',
    workspaceId: 'ws-1',
    title: '新任务',
    writeScopes: ['src/', 'docs/'],
  }, { now: NOW });
  assert.equal(next.status, 'draft');
  assert.equal(next.workspaceId, 'ws-1');
  assert.deepEqual(next.writeScopes, ['src/', 'docs/']);
  expectReject(() => applyTransition(draftTask(), 'createTask', {
    taskId: 'T-20261116-02', workspaceId: 'ws-1', title: 'x',
  }, { now: NOW }));
  expectReject(() => applyTransition(null, 'createTask', {
    taskId: 'T-20261116-02', workspaceId: 'ws-1', title: 'x', writeScopes: ['../evil'],
  }, { now: NOW }), 'INVALID_INPUT');
});

test('bindSession：draft/planned→planned；同工作区仅一个活跃；旧会话降为 superseded', () => {
  const bound = applyTransition(draftTask(), 'bindSession', {}, {
    session: SESSION, workspacePath: '/ws/one', tasks: [], now: NOW,
  });
  assert.equal(bound.status, 'planned');
  assert.equal(bound.activeSessionId, 's1');
  assert.equal(bound.sessions.at(-1).role, 'active');

  const prev = makeTask({
    sessions: [{ sessionId: 's0', role: 'active', joinedAt: NOW }],
    activeSessionId: 's0',
  });
  const re = applyTransition(prev, 'bindSession', {}, {
    session: SESSION, workspacePath: '/ws/one', tasks: [], now: NOW,
  });
  assert.equal(re.sessions.find((s) => s.sessionId === 's0').role, 'superseded');
  assert.equal(re.sessions.filter((s) => s.role === 'active').length, 1);

  // cwd 不符 → 拒绝
  expectReject(() => applyTransition(draftTask(), 'bindSession', {}, {
    session: { sessionId: 's9', cwd: '/other/path' }, workspacePath: '/ws/one', tasks: [], now: NOW,
  }));
  // 同工作区已有其他活跃任务 → 拒绝
  const otherActive = makeTask({ taskId: 'T-20261116-09', status: 'active' });
  expectReject(() => applyTransition(draftTask(), 'bindSession', {}, {
    session: SESSION, workspacePath: '/ws/one', tasks: [otherActive], now: NOW,
  }));
  // 目标会话已被其他施工中任务占用（即使在不同工作区）→ 拒绝
  const occupant = makeTask({ taskId: 'T-20261116-09', workspaceId: 'ws-2', status: 'active' });
  expectReject(() => applyTransition(draftTask(), 'bindSession', {}, {
    session: SESSION, workspacePath: '/ws/one', tasks: [occupant], now: NOW,
  }));
  // 不同工作区且未占用本会话的活跃任务不阻塞
  const otherWs = makeTask({
    taskId: 'T-20261116-09', workspaceId: 'ws-2', status: 'active',
    activeSessionId: 's-other', sessions: [{ sessionId: 's-other', role: 'active', joinedAt: NOW }],
  });
  const ok = applyTransition(draftTask(), 'bindSession', {}, {
    session: SESSION, workspacePath: '/ws/one', tasks: [otherWs], now: NOW,
  });
  assert.equal(ok.status, 'planned');
  // 其他生命周期不可 bindSession
  for (const status of ['active', 'blocked', 'completed', 'archived', 'cancelled']) {
    expectReject(() => applyTransition(makeTask({ status }), 'bindSession', {}, {
      session: SESSION, workspacePath: '/ws/one', tasks: [], now: NOW,
    }));
  }
});

test('routePreview：不改状态；仅 planned/blocked/active 且会话匹配', () => {
  const res = applyTransition(makeTask(), 'routePreview', { requestId: 'r1', body: 'q' }, {
    session: SESSION, workspacePath: '/ws/one', tasks: [], now: NOW,
  });
  assert.equal(res.status, 'planned');
  for (const status of ['draft', 'completed', 'archived', 'cancelled']) {
    expectReject(() => applyTransition(makeTask({ status }), 'routePreview', { requestId: 'r1', body: 'q' }, {
      session: SESSION, workspacePath: '/ws/one', tasks: [], now: NOW,
    }));
  }
  expectReject(() => applyTransition(makeTask(), 'routePreview', { requestId: 'r1', body: 'q' }, {
    session: { sessionId: 'other', cwd: '/ws/one' }, workspacePath: '/ws/one', tasks: [], now: NOW,
  }));
  expectReject(() => applyTransition(makeTask(), 'routePreview', {}, {
    session: SESSION, workspacePath: '/ws/one', tasks: [], now: NOW,
  }), 'INVALID_INPUT');
});

test('routeCommit：planned/blocked/active→active；要求预览新鲜+用户确认+会话匹配', () => {
  const guards = {
    session: SESSION, workspacePath: '/ws/one', tasks: [], now: NOW,
    previewFresh: true, userConfirmed: true,
  };
  assert.equal(applyTransition(makeTask(), 'routeCommit', { requestId: 'r2' }, guards).status, 'active');
  assert.equal(applyTransition(makeTask({ status: 'blocked' }), 'routeCommit', { requestId: 'r2' }, guards).status, 'active');
  expectReject(() => applyTransition(makeTask(), 'routeCommit', { requestId: 'r2' }, { ...guards, previewFresh: false }));
  expectReject(() => applyTransition(makeTask(), 'routeCommit', { requestId: 'r2' }, { ...guards, userConfirmed: false }));
  expectReject(() => applyTransition(makeTask(), 'routeCommit', { requestId: 'r2' }, {
    ...guards, session: { sessionId: 'x', cwd: '/ws/one' },
  }));
  const otherActive = makeTask({ taskId: 'T-20261116-09', status: 'active' });
  expectReject(() => applyTransition(makeTask(), 'routeCommit', { requestId: 'r2' }, { ...guards, tasks: [otherActive] }));
  for (const status of ['draft', 'completed', 'archived', 'cancelled']) {
    expectReject(() => applyTransition(makeTask({ status }), 'routeCommit', { requestId: 'r2' }, guards));
  }
});

test('block：仅 active→blocked；reason 必填', () => {
  const res = applyTransition(makeTask({ status: 'active' }), 'block', { reason: '等待依赖' }, { tasks: [], now: NOW });
  assert.equal(res.status, 'blocked');
  assert.equal(res.lastError.message, '等待依赖');
  expectReject(() => applyTransition(makeTask(), 'block', { reason: 'x' }, { tasks: [], now: NOW }));
  expectReject(() => applyTransition(makeTask({ status: 'active' }), 'block', {}, { tasks: [], now: NOW }), 'INVALID_INPUT');
});

test('complete：仅 active→completed；要求空闲+验证证据', () => {
  assert.equal(applyTransition(makeTask({ status: 'active' }), 'complete', {}, {
    sessionIdle: true, validationEvidence: true, tasks: [], now: NOW,
  }).status, 'completed');
  expectReject(() => applyTransition(makeTask({ status: 'active' }), 'complete', {}, {
    sessionIdle: false, validationEvidence: true, tasks: [], now: NOW,
  }));
  expectReject(() => applyTransition(makeTask({ status: 'active' }), 'complete', {}, {
    sessionIdle: true, validationEvidence: false, tasks: [], now: NOW,
  }));
  expectReject(() => applyTransition(makeTask(), 'complete', {}, {
    sessionIdle: true, validationEvidence: true, tasks: [], now: NOW,
  }));
});

test('reopen：仅 completed→planned；要求确认+hash 有效+无活跃会话', () => {
  const res = applyTransition(completedTask(), 'reopen', {}, {
    userConfirmed: true, planHashValid: true, tasks: [], now: NOW,
  });
  assert.equal(res.status, 'planned');
  assert.ok(res.sessions.every((s) => s.role !== 'active'));
  expectReject(() => applyTransition(completedTask(), 'reopen', {}, {
    userConfirmed: false, planHashValid: true, tasks: [], now: NOW,
  }));
  expectReject(() => applyTransition(completedTask(), 'reopen', {}, {
    userConfirmed: true, planHashValid: false, tasks: [], now: NOW,
  }));
  expectReject(() => applyTransition(completedTask({ activeSessionId: 's1' }), 'reopen', {}, {
    userConfirmed: true, planHashValid: true, tasks: [], now: NOW,
  }));
  expectReject(() => applyTransition(makeTask(), 'reopen', {}, {
    userConfirmed: true, planHashValid: true, tasks: [], now: NOW,
  }));
});

test('archive：仅 completed→archived；写入归档路径', () => {
  const res = applyTransition(completedTask(), 'archive', {}, {
    userConfirmed: true, archiveDir: 'docs/archive/2026-11', tasks: [], now: NOW,
  });
  assert.equal(res.status, 'archived');
  assert.equal(res.archive.archivePath, 'docs/archive/2026-11/T-20261116-01/');
  assert.equal(res.planPath, 'docs/archive/2026-11/T-20261116-01/plan.md');
  expectReject(() => applyTransition(makeTask({ status: 'active' }), 'archive', {}, {
    userConfirmed: true, archiveDir: 'docs/archive/2026-11', tasks: [], now: NOW,
  }));
  expectReject(() => applyTransition(completedTask(), 'archive', {}, {
    userConfirmed: true, tasks: [], now: NOW,
  }), 'INVALID_INPUT');
});

test('cancel：draft/planned/active/blocked→cancelled；A3 起不再要求空闲；一律需确认', () => {
  for (const status of ['draft', 'planned', 'blocked']) {
    const t = status === 'draft' ? draftTask() : makeTask({ status });
    assert.equal(applyTransition(t, 'cancel', {}, { userConfirmed: true, tasks: [], now: NOW }).status, 'cancelled');
  }
  // A3 取消逃生门（2026-11-21）：active 任务不再要求会话空闲——跑飞的任务也要能退出。
  assert.equal(applyTransition(makeTask({ status: 'active' }), 'cancel', {}, {
    userConfirmed: true, tasks: [], now: NOW,
  }).status, 'cancelled');
  expectReject(() => applyTransition(makeTask(), 'cancel', {}, { userConfirmed: false, tasks: [], now: NOW }));
  for (const status of ['completed', 'archived', 'cancelled']) {
    expectReject(() => applyTransition(makeTask({ status }), 'cancel', {}, {
      userConfirmed: true, tasks: [], now: NOW,
    }));
  }
});

test('cancel（A3 §5.2）：保存旧执行会话标识；未完成操作同事务作废；activeSessionId 清空', () => {
  const withOp = makeTask({
    status: 'active',
    activeSessionId: 'session-exec-1',
    operation: { operationId: 'op-1', kind: 'handoff', requestId: 'req-1', phase: 'prepared' },
  });
  const next = applyTransition(withOp, 'cancel', {}, { userConfirmed: true, tasks: [], now: NOW });
  assert.equal(next.status, 'cancelled');
  assert.equal(next.cancelledSessionId, 'session-exec-1', '旧执行会话标识必须保存（宿主 Agent 取消与对账用）');
  assert.equal(next.activeSessionId, null);
  assert.equal(next.operation.phase, 'cancelled', '未完成操作必须在同一份 payload 内作废');
  // 已完结操作保持原样；无会话的取消记 null。
  const doneOp = applyTransition(makeTask({
    status: 'active',
    activeSessionId: 's2',
    operation: { operationId: 'op-2', kind: 'handoff', requestId: 'req-2', phase: 'completed' },
  }), 'cancel', {}, { userConfirmed: true, tasks: [], now: NOW });
  assert.equal(doneOp.operation.phase, 'completed');
  assert.equal(applyTransition(makeTask({ status: 'planned', activeSessionId: null }), 'cancel', {}, {
    userConfirmed: true, tasks: [], now: NOW,
  }).cancelledSessionId, null);
});

test('未列出的转换一律拒绝（archived/cancelled 是终态；cancelled→archive 除外）', () => {
  for (const status of ['archived', 'cancelled']) {
    for (const op of OP_NAMES) {
      if (op === 'createTask') continue; // createTask 只接受空位，上面已测
      if (op === 'archive' && status === 'cancelled') continue; // 阶段 B：取消任务可归档退出热态区
      expectReject(() => applyTransition(makeTask({ status }), op, {
        requestId: 'rX', reason: 'x', body: 'x',
      }, {
        session: SESSION, workspacePath: '/ws/one', tasks: [], now: NOW,
        previewFresh: true, userConfirmed: true, sessionIdle: true,
        validationEvidence: true, planHashValid: true, archiveDir: 'docs/archive/2026-11',
      }));
    }
  }
  assert.equal(LIFECYCLES.includes('archived'), true);
});

test('未完成的 operation 阻塞其它写入（OPERATION_OPEN）', () => {
  const withOp = makeTask({
    status: 'active',
    operation: { operationId: 'op-1', kind: 'handoff', requestId: 'r-h', phase: 'prepared' },
  });
  const base = { session: SESSION, workspacePath: '/ws/one', tasks: [], now: NOW };
  for (const op of ['bindSession', 'routePreview', 'routeCommit', 'block', 'complete', 'reopen', 'archive']) {
    expectReject(() => applyTransition(withOp, op, { requestId: 'r' }, {
      ...base, previewFresh: true, userConfirmed: true, sessionIdle: true,
      validationEvidence: true, planHashValid: true, archiveDir: 'docs/archive/2026-11',
    }), 'OPERATION_OPEN');
  }
  // phase 为 completed/cancelled 时不再阻塞
  const doneOp = makeTask({ status: 'active', operation: { operationId: 'op-1', kind: 'handoff', requestId: 'r-h', phase: 'completed' } });
  assert.equal(applyTransition(doneOp, 'block', { reason: 'x' }, { tasks: [], now: NOW }).status, 'blocked');
});

test('未知操作名 → UNKNOWN_OPERATION', () => {
  expectReject(() => applyTransition(makeTask(), 'teleport', {}, { tasks: [], now: NOW }), 'UNKNOWN_OPERATION');
  expectReject(() => applyTransition(makeTask(), 'handoff', {}, { tasks: [], now: NOW }), 'UNKNOWN_OPERATION');
});

test('findWorkspaceActiveConflict：同工作区活跃冲突检测', () => {
  const activeA = makeTask({ taskId: 'T-20261116-01', status: 'active' });
  const plannedB = makeTask({ taskId: 'T-20261116-02', status: 'planned' });
  assert.equal(findWorkspaceActiveConflict([activeA, plannedB], 'ws-1', 'T-20261116-02'), 'T-20261116-01');
  assert.equal(findWorkspaceActiveConflict([activeA, plannedB], 'ws-1', 'T-20261116-01'), null);
  assert.equal(findWorkspaceActiveConflict([activeA], 'ws-2', null), null);
});

test('完整正向链路：draft→…→completed→reopen→planned→cancel', () => {
  let t = applyTransition(null, 'createTask', { taskId: 'T-20261116-01', workspaceId: 'ws-1', title: '链路' }, { now: NOW });
  const base = { session: SESSION, workspacePath: '/ws/one', tasks: [], now: NOW };
  t = applyTransition(t, 'bindSession', {}, base);
  t = applyTransition(t, 'routePreview', { requestId: 'p1', body: 'q' }, base);
  t = applyTransition(t, 'routeCommit', { requestId: 'c1' }, { ...base, previewFresh: true, userConfirmed: true });
  assert.equal(t.status, 'active');
  t = applyTransition(t, 'block', { reason: '等依赖' }, base);
  t = applyTransition(t, 'routeCommit', { requestId: 'c2' }, { ...base, previewFresh: true, userConfirmed: true });
  t = applyTransition(t, 'complete', {}, { ...base, sessionIdle: true, validationEvidence: true });
  assert.equal(t.status, 'completed');
  t = applyTransition(t, 'reopen', {}, { ...base, userConfirmed: true, planHashValid: true });
  assert.equal(t.status, 'planned');
  t = applyTransition(t, 'cancel', {}, { ...base, userConfirmed: true });
  assert.equal(t.status, 'cancelled');
});
