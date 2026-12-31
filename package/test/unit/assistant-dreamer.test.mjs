import test from 'node:test';
import assert from 'node:assert/strict';

import {
  STANDARD_DREAM_SYSTEM_PROMPT,
  DREAM_CUSTOM_MAX_CHARS,
  isWithinQuietHours,
  sliceEpisodeForDream,
  computePulseFingerprint,
  normalizeBlindspotKey,
  parseDreamJsonOutput,
  extractEffectivePromptBody,
  buildDreamSystemPrompt,
  buildCustomAgentTaskPrompt,
  detectHardNudgeSignals,
  filterFreshHardNudgeSignals,
  isCadenceDue,
  parsePendingPrepItems,
  markInboxItemPrepared,
} from '../../host/assistant-dreamer.js';
import { normalizeMemoryAutomation } from '../../host/home.js';

test('isWithinQuietHours: 支持跨午夜与同日区间并拒绝非法值', () => {
  const mkDate = (h, m) => new Date(2026, 11, 16, h, m, 0);
  assert.equal(isWithinQuietHours(mkDate(23, 30), '23:00-08:00'), true);
  assert.equal(isWithinQuietHours(mkDate(3, 15), '23:00-08:00'), true);
  assert.equal(isWithinQuietHours(mkDate(8, 0), '23:00-08:00'), false);
  assert.equal(isWithinQuietHours(mkDate(14, 0), '23:00-08:00'), false);

  assert.equal(isWithinQuietHours(mkDate(13, 0), '12:30-14:00'), true);
  assert.equal(isWithinQuietHours(mkDate(14, 5), '12:30-14:00'), false);

  assert.equal(isWithinQuietHours(mkDate(1, 0), ''), false);
  assert.equal(isWithinQuietHours(mkDate(1, 0), 'invalid'), false);
});

test('sliceEpisodeForDream: 双段式 episode 保留上半段结论与下半段用户原话且 <= 2KB', () => {
  const bigAssistantReply = '外部助手长篇大论实现细节。'.repeat(120);
  const raw = [
    '# Episode：双水位静默做梦方案',
    '',
    '## 一、专题结论与方案骨架',
    '- 结论：采用对内静默做梦 + 对外罕见拍肩架构。',
    '- 被否决方案：每日强制生成早间盘点未读会话（噪音过大）。',
    '',
    '## 二、原始交锋与关键指令记录',
    '### 第 1 轮｜纠偏',
    '> **用户原话**：',
    '> 我感觉你一开始就陷入具体细节了，先想清楚底层目的再动手。',
    '',
    '> **助手核心分析**：',
    `> ${bigAssistantReply}`,
    '',
    '### 第 2 轮｜补充跨 Agent 记忆',
    '> **用户原话**：',
    '> 我经常用 Claude Code 和 Codex 写进 episodes 里面，这部分也要整理。',
    '',
    '> **助手核心分析**：',
    `> ${bigAssistantReply}`,
  ].join('\n');

  const sliced = sliceEpisodeForDream(raw, { maxBytes: 2048 });
  assert.ok(Buffer.byteLength(sliced, 'utf8') <= 2048);
  assert.match(sliced, /采用对内静默做梦/);
  assert.match(sliced, /被否决方案/);
  assert.match(sliced, /陷入具体细节/);
  assert.match(sliced, /Claude Code 和 Codex/);
  assert.doesNotMatch(sliced, /外部助手长篇大论实现细节/);
});

test('computePulseFingerprint: 排序无关且对脏改动与提交时间敏感', () => {
  const a = [
    { id: 'ws-b', pulse: { dirtyCount: 1, lastCommitAt: '2026-12-15T10:00:00Z' }, nowStale: false },
    { id: 'ws-a', pulse: { dirtyCount: 0, lastCommitAt: '2026-12-14T10:00:00Z' }, nowStale: true },
  ];
  const b = [a[1], a[0]];
  assert.equal(computePulseFingerprint(a), computePulseFingerprint(b));

  const c = [
    { id: 'ws-b', pulse: { dirtyCount: 2, lastCommitAt: '2026-12-15T10:00:00Z' }, nowStale: false },
    a[1],
  ];
  assert.notEqual(computePulseFingerprint(a), computePulseFingerprint(c));
});

test('parseDreamJsonOutput: 容错提取并强制条数上限', () => {
  const raw = 'Here is the result:\n```json\n' + JSON.stringify({
    journalBullets: ['1', '2', '3', '4', '5', '6'],
    inboxItems: ['a', 'b', 'c', 'd'],
    blindspotCandidates: [
      { key: 'Scope Creep!', pattern: '容易临时加需求', evidence: '会话 s1' },
      { key: 'b2', pattern: 'p2', evidence: 'e2' },
      { key: 'b3', pattern: 'p3', evidence: 'e3' },
      { key: 'b4', pattern: 'p4', evidence: 'e4' },
    ],
    staleMemoryNotes: ['n1', 'n2'],
    nudge: { shouldNudge: true, severity: 'high', title: '偏航提醒', summary: '连续在沙箱折腾', reason: 'drift' },
  }) + '\n```';

  const parsed = parseDreamJsonOutput(raw);
  assert.equal(parsed.journalBullets.length, 5);
  assert.equal(parsed.inboxItems.length, 3);
  assert.equal(parsed.blindspotCandidates.length, 3);
  assert.equal(parsed.blindspotCandidates[0].key, 'scope-creep');
  assert.equal(normalizeBlindspotKey('focus_doc_lags_reality'), normalizeBlindspotKey('focus-doc-lags-reality'));
  assert.equal(parsed.staleMemoryNotes.length, 2);
  assert.equal(parsed.nudge.severity, 'high');
});

test('parseDreamJsonOutput: 兼容模型返回对象形式的 evidenceNotes / staleMemoryNotes，不产生 [object Object]', () => {
  const raw = JSON.stringify({
    evidenceNotes: [
      { project: 'dsh-superagent-fleet', note: '修复自动变基与脏仓隔离提交' },
      { summary: '个人知识库补齐同步' },
      '[object Object]',
    ],
    staleMemoryNotes: [
      { project: 'video_aiflow', reason: '远端有分叉待同步' },
      { title: 'blog_aiflow 待确认' },
    ],
  });
  const parsed = parseDreamJsonOutput(raw);
  assert.deepEqual(parsed.evidenceNotes, [
    'dsh-superagent-fleet：修复自动变基与脏仓隔离提交',
    '个人知识库补齐同步',
  ]);
  assert.deepEqual(parsed.staleMemoryNotes, [
    'video_aiflow：远端有分叉待同步',
    'blog_aiflow 待确认',
  ]);
});

test('detectHardNudgeSignals & filterFreshHardNudgeSignals: 仅检测 active.md 真实到期期限并按指纹 7 天去重', () => {
  const nowMs = new Date(2026, 11, 16, 12, 0, 0).getTime();
  const activeText = [
    '# Active',
    '## 正在推进',
    '- [act-1] 提交季度报告 [状态:进行中 | 期限:2026-12-15]',
    '- [act-2] 明天要交的方案 [状态:进行中 | 期限:2026-12-17]',
    '- [act-3] 下周再做的事 [状态:进行中 | 期限:2026-12-25]',
    '## 明确暂缓',
    '- [act-4] 暂缓项即使有日期也不提醒 [状态:暂缓 | 期限:2026-12-10]',
  ].join('\n');

  const res = detectHardNudgeSignals({ activeText, nowMs });
  assert.equal(res.triggered, true);
  assert.equal(res.signals.length, 2);

  const overdueSig = res.signals.find((s) => s.fingerprint === 'due:act-1:2026-12-15');
  assert.ok(overdueSig);
  assert.match(overdueSig.reason, /已过期限/);
  assert.ok(res.signals.some((s) => s.fingerprint === 'due:act-2:2026-12-17'));

  // 2 天前刚提醒过相同指纹 -> 过滤掉
  const twoDaysLater = nowMs + 2 * 24 * 60 * 60 * 1000;
  const filteredWithin7d = filterFreshHardNudgeSignals([overdueSig], { [overdueSig.fingerprint]: new Date(nowMs).toISOString() }, twoDaysLater);
  assert.equal(filteredWithin7d.length, 0);
  // 8 天后超过指纹冷却 -> 重新放行
  const eightDaysLater = nowMs + 8 * 24 * 60 * 60 * 1000;
  const filteredAfter7d = filterFreshHardNudgeSignals([overdueSig], { [overdueSig.fingerprint]: new Date(nowMs).toISOString() }, eightDaysLater);
  assert.equal(filteredAfter7d.length, 1);

  // 旧机械规则（无到期事项，仅传沙箱连击 / 脏仓库）不再触发
  const noMech = detectHardNudgeSignals({ activeText: '# Active\n- [act-9] 无期限任务 [状态:进行中]\n', nowMs });
  assert.equal(noMech.triggered, false);
  assert.equal(noMech.signals.length, 0);
});

test('isCadenceDue: off/weekly/daily 到期判断正确', () => {
  const now = new Date('2026-12-16T12:00:00Z');
  assert.equal(isCadenceDue({ cadence: 'off', lastCadenceAt: null, nowDate: now }), false);
  assert.equal(isCadenceDue({ cadence: 'weekly', lastCadenceAt: null, nowDate: now }), true);
  assert.equal(isCadenceDue({ cadence: 'weekly', lastCadenceAt: '2026-12-13T12:00:00Z', nowDate: now }), false);
  assert.equal(isCadenceDue({ cadence: 'weekly', lastCadenceAt: '2026-12-09T00:00:00Z', nowDate: now }), true);
  assert.equal(isCadenceDue({ cadence: 'daily', lastCadenceAt: '2026-12-16T00:00:00Z', nowDate: now }), false);
  assert.equal(isCadenceDue({ cadence: 'daily', lastCadenceAt: '2026-12-15T12:00:00Z', nowDate: now }), true);
});

test('parsePendingPrepItems & markInboxItemPrepared: 同时支持 [待调研] 与 [待备料] 并回写会话编号', () => {
  const md = [
    '# Inbox',
    '## 待推进',
    '- 普通待办（不触发）',
    '- [待调研] 调研向量索引并发锁机制',
    '- [已调研 → 见会话 sess-1] 已经跑过的项',
    '* [待备料] 评估飞书长连接方案',
  ].join('\n');

  const items = parsePendingPrepItems(md);
  assert.equal(items.length, 2);
  assert.equal(items[0].cleanTask, '调研向量索引并发锁机制');
  assert.equal(items[1].cleanTask, '评估飞书长连接方案');

  const updated1 = markInboxItemPrepared(md, items[0].rawLine, 'sess-99');
  assert.match(updated1, /\[已调研 → 见会话 sess-99\] 调研向量索引并发锁机制/);
  assert.equal(parsePendingPrepItems(updated1).length, 1);

  const updated2 = markInboxItemPrepared(updated1, items[1].rawLine, 'sess-100');
  assert.match(updated2, /\[已备料 → 见会话 sess-100\] 评估飞书长连接方案/);
  assert.equal(parsePendingPrepItems(updated2).length, 0);

  // 兼容 4 层 active.md 带 [entryId] 前缀与尾部元数据标签
  const activeMd = [
    '# Active',
    '## 正在推进',
    '- [act-20261224-a1b2] [待调研] 评估本地向量检索方案 [状态:进行中 | 更新:2026-12-24]',
    '- [act-20261224-c3d4] 普通任务 [状态:进行中 | 更新:2026-12-24]',
  ].join('\n');
  const activeItems = parsePendingPrepItems(activeMd);
  assert.equal(activeItems.length, 1);
  assert.equal(activeItems[0].cleanTask, '评估本地向量检索方案');
  const activeUpdated = markInboxItemPrepared(activeMd, activeItems[0].rawLine, 'sess-200');
  assert.match(activeUpdated, /\[act-20261224-a1b2\] \[已调研 → 见会话 sess-200\] 评估本地向量检索方案 \[状态:进行中 \| 更新:2026-12-24\]/);
  assert.equal(parsePendingPrepItems(activeUpdated).length, 0);
});

test('extractEffectivePromptBody & buildDreamSystemPrompt: 注释/空白过滤、上限保护与标准 Prompt 一致性', () => {
  assert.equal(extractEffectivePromptBody('   \n<!-- 只是注释 -->\n// 行注释\n   '), '');
  assert.equal(buildDreamSystemPrompt('  <!-- 空 --> '), STANDARD_DREAM_SYSTEM_PROMPT);

  const custom = '<!-- 备注 -->\n优先保留账单续费日期，忽略日常测试脚本。';
  const built = buildDreamSystemPrompt(custom);
  assert.ok(built.startsWith(STANDARD_DREAM_SYSTEM_PROMPT));
  assert.match(built, /## 用户自定义整理偏好（仅作补充，不得破坏上述 JSON 输出格式，绝不可修改用户核心原则底线）/);
  assert.match(built, /优先保留账单续费日期/);
  assert.doesNotMatch(built, /<!-- 备注 -->/);

  const huge = '规'.repeat(DREAM_CUSTOM_MAX_CHARS + 500);
  const clamped = extractEffectivePromptBody(huge, { maxChars: DREAM_CUSTOM_MAX_CHARS });
  assert.equal(clamped.length, DREAM_CUSTOM_MAX_CHARS);

  const taskPrompt = buildCustomAgentTaskPrompt('运行 collect-my-edits.mjs 并汇报新增记录', { dateStr: '2026-12-31' });
  assert.match(taskPrompt, /2026-12-31/);
  assert.match(taskPrompt, /collect-my-edits\.mjs/);
  assert.match(taskPrompt, /严禁提交或泄露任何密钥/);
});

test('normalizeMemoryAutomation: customAgentTask.schedule 默认 nightly_only 且过滤非法值', () => {
  const def = normalizeMemoryAutomation({});
  assert.equal(def.customAgentTask.schedule, 'nightly_only');

  assert.equal(normalizeMemoryAutomation({ customAgentTask: { schedule: 'off' } }).customAgentTask.schedule, 'off');
  assert.equal(normalizeMemoryAutomation({ customAgentTask: { schedule: 'every_dream' } }).customAgentTask.schedule, 'every_dream');
  assert.equal(normalizeMemoryAutomation({ customAgentTask: { schedule: 'invalid_val' } }).customAgentTask.schedule, 'nightly_only');
});
