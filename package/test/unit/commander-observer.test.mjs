import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  ME_MAX_LINES,
  MeProposalStore,
  observeCommanderSignals,
  readMeProfile,
  renderMePromptSection,
  writeMeProfile,
} from '../../host/commander-observer.js';

test('ME.md 读写硬约束：60 行上限、8 类密钥拦截、修改前备份与纯模板不注入', async (t) => {
  const root = await makeTempDir('fleet-me-unit-');
  const controlRoot = path.join(root, 'control');
  const globalMemoryRoot = path.join(controlRoot, 'global-memory');
  await mkdir(globalMemoryRoot, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  // 1. 初始纯模板不注入
  const init = await readMeProfile({ globalMemoryRoot });
  assert.equal(init.exists, false);
  assert.equal(init.hasSubstantiveContent, false);
  assert.equal(renderMePromptSection(init.content), '');

  // 2. 超过 60 行拒绝
  const tooLong = Array.from({ length: ME_MAX_LINES + 3 }, (_, i) => `- 规则 ${i}`).join('\n');
  await assert.rejects(
    () => writeMeProfile({ controlRoot, globalMemoryRoot, content: tooLong }),
    /must not exceed 60 lines/,
  );

  // 3. 含密钥拒绝
  await assert.rejects(
    () => writeMeProfile({ controlRoot, globalMemoryRoot, content: '# ME\n- token: sk-1234567890abcdef123456\n' }),
    /secret/i,
  );

  // 4. 正常写入 + 二次修改自动留备份
  const v1 = '# ME\n\n## 1. 品味\n- 默认先只读探路后呈批。\n';
  const r1 = await writeMeProfile({ controlRoot, globalMemoryRoot, content: v1, now: () => new Date('2026-12-09T10:00:00Z') });
  assert.equal(r1.ok, true);
  assert.equal(r1.hasSubstantiveContent, true);
  assert.match(renderMePromptSection(r1.content), /默认先只读探路后呈批/);

  const v2 = '# ME\n\n## 1. 品味\n- 默认先只读探路后呈批。\n- 所有记忆改写走呈批制。\n';
  const r2 = await writeMeProfile({ controlRoot, globalMemoryRoot, content: v2, now: () => new Date('2026-12-09T11:00:00Z') });
  assert.ok(r2.backupPath);
  const backups = await readdir(path.join(controlRoot, 'backups', 'me'));
  assert.equal(backups.length, 1);
});

async function makeTempDir(prefix) {
  return mkdtemp(path.join(tmpdir(), prefix));
}

test('observeCommanderSignals 提炼路由纠偏、近 14 天原片原话（含脱敏）与跨仓踩坑升维 @Bot 提案', async (t) => {
  const root = await makeTempDir('fleet-observer-unit-');
  const controlRoot = path.join(root, 'control');
  const ws1 = path.join(root, 'proj-1');
  const ws2 = path.join(root, 'proj-2');
  await mkdir(path.join(controlRoot, 'routing'), { recursive: true });
  await mkdir(path.join(ws1, '.memory', 'episodes'), { recursive: true });
  await mkdir(path.join(ws2, '.memory', 'episodes'), { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  const now = () => new Date('2026-12-09T12:00:00Z');

  // 路由纠偏日志：同一目标被纠正 >=2 次
  const logLines = [
    JSON.stringify({ corrected: true, text: '梳理文章选题', final: { workspaceId: 'ws-blog' } }),
    JSON.stringify({ corrected: true, text: '修改博客大纲', final: { workspaceId: 'ws-blog' } }),
  ];
  await writeFile(path.join(controlRoot, 'routing', 'route-log.jsonl'), `${logLines.join('\n')}\n`, 'utf8');

  // 近 14 天 episode 原话 + 含 PEM 私钥的原片必须先被拦截（即使 redactText 会把 BEGIN PRIVATE KEY 替换掉）+ 超 14 天旧 episode 应被忽略
  const freshEp = path.join(ws1, '.memory', 'episodes', '2026-12-08-taste.md');
  await writeFile(freshEp, '# 原片\n> 铁律：修改宿主接口前必须先核验真实类型声明。\n', 'utf8');
  const secretEp = path.join(ws1, '.memory', 'episodes', '2026-12-09-pem.md');
  await writeFile(secretEp, '# 原片\n-----BEGIN PRIVATE KEY-----\n> 必须记住这个私钥base64正文\n', 'utf8');
  const oldEp = path.join(ws2, '.memory', 'episodes', '2026-10-01-old.md');
  await writeFile(oldEp, '# 旧原片\n> 原则：不应该读到的旧记录。\n', 'utf8');
  await utimes(oldEp, new Date('2026-10-01T00:00:00Z'), new Date('2026-10-01T00:00:00Z'));

  // 跨 2 仓 pitfalls 重复踩坑主题 "sqlite"
  await writeFile(path.join(ws1, '.memory', 'pitfalls.md'), '# Pitfalls\n- sqlite FTS5 字符串引号必须单引号\n', 'utf8');
  await writeFile(path.join(ws2, '.memory', 'pitfalls.md'), '# Pitfalls\n- sqlite 并发写需要 WAL 模式\n', 'utf8');

  const candidates = await observeCommanderSignals({
    controlRoot,
    workspaces: [
      { id: 'ws-1', title: 'proj-1', path: ws1, adopted: true },
      { id: 'ws-2', title: 'proj-2', path: ws2, adopted: true },
      { id: 'ws-blog', title: 'my-blog', path: path.join(root, 'blog'), adopted: true },
    ],
    scoutRuns: [{ status: 'dismissed' }, { status: 'dismissed' }],
    now,
    redactText: async (s) => s.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----/g, '[REDACTED:pem]'),
  });

  const kinds = candidates.map((c) => c.kind);
  assert.ok(kinds.includes('me_patch'));
  assert.ok(kinds.includes('bot_upgrade'));
  assert.ok(candidates.some((c) => c.dedupKey.startsWith('route-corr:ws-blog')));
  assert.ok(candidates.some((c) => c.proposedRule?.includes('必须先核验真实类型声明')));
  assert.equal(candidates.some((c) => c.proposedRule?.includes('私钥base64正文')), false, 'PEM 原片必须在 redactText 前拦截');
  assert.equal(candidates.some((c) => c.proposedRule?.includes('不应该读到的旧记录')), false);
  assert.ok(candidates.some((c) => c.kind === 'bot_upgrade' && /sqlite/i.test(c.botDraft?.name ?? '')));

  // 去重持久化
  const store = new MeProposalStore({ controlRoot, now });
  const added1 = await store.addMany(candidates);
  const added2 = await store.addMany(candidates);
  assert.ok(added1.length >= 3);
  assert.equal(added2.length, 0, '重复候选不应重复生成提案');
});
