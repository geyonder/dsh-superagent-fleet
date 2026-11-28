import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  formatBotMention,
  parseBotMentions,
  deepFreezeClone,
  SessionBotGrantStore,
} from '../../host/bot-mentions.js';
import { renderBotL0Pointer, readBotDirectoryDoc } from '../../host/workspace-memory.js';

test('formatBotMention & parseBotMentions：解析规范标记、保守纯文本兜底且不误伤邮箱与路径', () => {
  const bots = [
    { id: 'exp-arch', name: '架构顾问', kind: 'expert' },
    { id: 'proj-blog', name: '博客区', kind: 'project' },
    { id: 'user', name: 'user', kind: 'expert' },
  ];

  const tag = formatBotMention(bots[0]);
  assert.equal(tag, '@[架构顾问](fleet-bot:exp-arch)');

  const parsed1 = parseBotMentions(`${tag} 和 @[博客区](fleet-bot:proj-blog) 请一起看下，再问下 @架构顾问`, bots);
  assert.equal(parsed1.cleanText, '@架构顾问 和 @博客区 请一起看下，再问下 @架构顾问');
  assert.deepEqual(parsed1.mentions, [
    { botId: 'exp-arch', label: '架构顾问' },
    { botId: 'proj-blog', label: '博客区' },
  ]);

  // 邮箱、带点文件名、带斜杠路径不应误触发同名 Bot
  const parsed2 = parseBotMentions('联系 admin@user.com 查看 @user.txt 和 @user/guide.md', bots);
  assert.equal(parsed2.mentions.length, 0);
  assert.equal(parsed2.cleanText, '联系 admin@user.com 查看 @user.txt 和 @user/guide.md');

  // 独立 @博客区 可触发
  const parsed3 = parseBotMentions('在调研区问 @博客区，应该发到哪里？', bots);
  assert.deepEqual(parsed3.mentions, [{ botId: 'proj-blog', label: '博客区' }]);
});

test('deepFreezeClone：产出不可变深冻结副本且不污染原对象', () => {
  const original = { id: 'm1', content: [{ type: 'text', text: 'hi' }] };
  const frozen = deepFreezeClone(original);
  assert.equal(Object.isFrozen(frozen), true);
  assert.equal(Object.isFrozen(frozen.content), true);
  assert.equal(Object.isFrozen(frozen.content[0]), true);
  original.content[0].text = 'changed';
  assert.equal(frozen.content[0].text, 'hi');
});

test('SessionBotGrantStore：持久化合并授权且隔离不同会话', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fleet-grants-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const store1 = new SessionBotGrantStore({ controlRoot: dir });
  await store1.grant('sess-1', ['bot-a']);
  await store1.grant('sess-1', ['bot-b', 'bot-a']);
  assert.deepEqual(await store1.list('sess-1'), ['bot-a', 'bot-b']);
  assert.equal(await store1.has('sess-1', 'bot-b'), true);
  assert.equal(await store1.has('sess-2', 'bot-a'), false);

  // 新实例从磁盘恢复
  const store2 = new SessionBotGrantStore({ controlRoot: dir });
  assert.deepEqual(await store2.list('sess-1'), ['bot-a', 'bot-b']);
});

test('renderBotL0Pointer & readBotDirectoryDoc：L0 轻指针不灌正文，按需读含越界与敏感文件保护', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fleet-l0-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'fleet-outside-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  await writeFile(path.join(dir, 'AGENTS.md'), '# 博客区\n\n> 个人技术博客工作区\n\n## 目录地图\n- `content/posts/` 放文章\n');
  await writeFile(path.join(dir, 'publish-guide.md'), '# 发布指南\n\nSECRET_MARKER_ONLY_IN_DOC\n文章必须包含 slug 与 tags。\n');
  await writeFile(path.join(dir, '.env'), 'API_KEY=secret\n');
  await mkdir(path.join(dir, '.memory'), { recursive: true });
  await writeFile(path.join(dir, '.memory', 'NOW.md'), '# NOW\n\n正在更新首页样式\n');
  await writeFile(path.join(outside, 'leak.md'), 'outside content\n');
  await symlink(path.join(outside, 'leak.md'), path.join(dir, 'escape-link.md'));

  const bot = { id: 'proj-blog', name: '博客区', kind: 'project', description: '个人博客仓库与发布规范' };
  const l0 = await renderBotL0Pointer(dir, bot, { maxChars: 1200 });
  assert.match(l0, /@博客区/);
  assert.match(l0, /publish-guide\.md/);
  assert.match(l0, /fleet_bot_read/);
  assert.ok(!l0.includes('SECRET_MARKER_ONLY_IN_DOC'), 'L0 指针不应灌入专题文档正文');

  const doc = await readBotDirectoryDoc(dir, 'publish-guide.md');
  assert.equal(doc.ok, true);
  assert.match(doc.content, /SECRET_MARKER_ONLY_IN_DOC/);

  // 拒绝路径穿越、敏感文件、符号链接逃逸
  await assert.rejects(() => readBotDirectoryDoc(dir, '../outside.md'), (e) => e.code === 'INVALID_INPUT');
  await assert.rejects(() => readBotDirectoryDoc(dir, '.env'), (e) => e.code === 'INVALID_INPUT');
  await assert.rejects(() => readBotDirectoryDoc(dir, 'escape-link.md'), (e) => e.code === 'INVALID_INPUT');
  await assert.rejects(() => readBotDirectoryDoc(dir, 'missing.md'), (e) => e.code === 'DOC_NOT_FOUND');
});
