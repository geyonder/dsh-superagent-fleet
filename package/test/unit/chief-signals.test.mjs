import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  ChiefSignalDismissStore,
  computeChiefFingerprint,
  detectChiefSignals,
} from '../../host/chief-signals.js';

test('detectChiefSignals 准确探测 4 类零 Token 信号并遵守前 40 行截断与忽略过滤', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-chief-unit-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const now = () => new Date('2026-12-09T12:00:00Z');
  const wsA = path.join(root, 'repo-a');
  const wsB = path.join(root, 'repo-b');
  const wsC = path.join(root, 'repo-c');
  await mkdir(path.join(wsA, '.memory', 'episodes'), { recursive: true });
  await mkdir(path.join(wsB, '.memory', 'episodes'), { recursive: true });
  await mkdir(path.join(wsC, '.memory'), { recursive: true });

  // repo-a: 有挂起 >5 天的待办，且有 episodes 关键词 "superagent" / "协议契约"
  const nowFileA = path.join(wsA, '.memory', 'NOW.md');
  await writeFile(nowFileA, '# NOW\n> 更新日期：2026-11-20\n- 待办：补齐 superagent 协议契约\n', 'utf8');
  const oldTime = new Date('2026-11-20T00:00:00Z');
  await utimes(nowFileA, oldTime, oldTime);

  const epLinesA = ['# Episode A', '讨论 superagent 协议契约 与 跨仓联动'];
  for (let i = 0; i < 60; i += 1) epLinesA.push(`第 ${i} 行正文`);
  epLinesA.push('line_after_40_hidden_keyword_xyz');
  await writeFile(path.join(wsA, '.memory', 'episodes', '2026-12-01-protocol.md'), epLinesA.join('\n'), 'utf8');

  // repo-b: 共享 "superagent" / "协议契约"，验证 40 行后关键词不进入联动
  await writeFile(path.join(wsB, '.memory', 'NOW.md'), '# NOW\n> 更新日期：2026-12-09\n- 记录 superagent 协议契约\n', 'utf8');
  const epLinesB = ['# Episode B', '同步 superagent 协议契约'];
  for (let i = 0; i < 50; i += 1) epLinesB.push(`正文 ${i}`);
  epLinesB.push('line_after_40_hidden_keyword_xyz');
  await writeFile(path.join(wsB, '.memory', 'episodes', '2026-12-02-sync.md'), epLinesB.join('\n'), 'utf8');

  await writeFile(path.join(wsC, '.memory', 'NOW.md'), '# NOW\n> 更新日期：2026-12-09\n', 'utf8');

  const projects = [
    {
      id: 'ws-a',
      title: 'repo-a',
      path: wsA,
      adopted: true,
      memoryEnabled: true,
      runningCount: 0,
      lastActivityMs: Date.parse('2026-12-07T00:00:00Z'), // >48h
      pulse: { dirtyCount: 4, lastCommitAt: '2026-12-07T00:00:00Z' },
      nowDigest: {
        updatedAt: '2026-11-20',
        summaryItems: ['superagent 协议契约推进中'],
        todoItems: ['补齐 superagent 协议契约'],
      },
    },
    {
      id: 'ws-b',
      title: 'repo-b',
      path: wsB,
      adopted: true,
      memoryEnabled: true,
      runningCount: 0,
      lastActivityMs: Date.parse('2026-12-09T11:00:00Z'),
      pulse: { dirtyCount: 1, lastCommitAt: '2026-12-09T11:00:00Z' },
      nowDigest: {
        updatedAt: '2026-12-09',
        summaryItems: ['superagent 协议契约文章'],
        todoItems: [],
      },
    },
    {
      id: 'ws-c',
      title: 'repo-c',
      path: wsC,
      adopted: true,
      memoryEnabled: true,
      runningCount: 0,
      lastActivityMs: Date.parse('2026-12-09T11:30:00Z'),
      pulse: { dirtyCount: 2, lastCommitAt: '2026-12-09T11:30:00Z' },
      nowDigest: { updatedAt: '2026-12-09', summaryItems: [], todoItems: [] },
    },
  ];

  const res = await detectChiefSignals({ projects, activeSessions: [], now });
  const kinds = new Set(res.signals.map((s) => s.kind));
  assert.ok(kinds.has('stale_dirty'), '应探测到 >24h 静置脏现场');
  assert.ok(kinds.has('stalled_todo'), '应探测到 >5d 拖延待办');
  assert.ok(kinds.has('cross_repo_link'), '应探测到跨仓共享主题');
  assert.ok(kinds.has('multi_front_entropy'), '应探测到 >=3 仓同时脏改动预警');

  const crossSig = res.signals.find((s) => s.kind === 'cross_repo_link');
  assert.equal(crossSig.title.includes('line_after_40_hidden_keyword_xyz'), false, 'episodes 只读前 40 行');
  assert.equal(res.fingerprint, computeChiefFingerprint(res.signals));

  // 忽略存储生效与持久化
  const store = new ChiefSignalDismissStore({ controlRoot: root, now });
  await store.dismiss('stale_dirty:ws-a');
  const dismissed = await store.activeSet();
  const resAfter = await detectChiefSignals({ projects, activeSessions: [], dismissedIds: dismissed, now });
  assert.equal(resAfter.signals.some((s) => s.id === 'stale_dirty:ws-a'), false);
  assert.notEqual(resAfter.fingerprint, res.fingerprint);
});
