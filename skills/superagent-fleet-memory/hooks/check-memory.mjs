#!/usr/bin/env node
// 条件型 SessionStart Hook：1ms 向上探测 cwd 至 Git 根是否存在 .memory/。
// 未启用 .memory/ 的项目输出 {}（零打扰）；启用了则注入轻量协议提醒。
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function findMemoryRoot(startDir) {
  let cur = path.resolve(startDir);
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(path.join(cur, '.memory'))) return cur;
    if (existsSync(path.join(cur, '.git'))) return null;
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return null;
}

async function main() {
  const payload = await readStdin();
  const cwd = payload.cwd || (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) || process.cwd();
  const root = findMemoryRoot(cwd);
  if (!root) {
    process.stdout.write('{}\n');
    return;
  }

  const memoryDir = path.join(root, '.memory');
  const hints = [];

  const episodesDir = path.join(memoryDir, 'episodes');
  if (existsSync(episodesDir)) {
    const files = readdirSync(episodesDir).filter((f) => f.endsWith('.md')).sort();
    if (files.length > 0) {
      hints.push(`本仓已启用 .memory/episodes/ 冷原片归档（当前 ${files.length} 篇）；平时开发请勿读取 episodes/，仅复盘或顺 timeline.md 链接召回。`);
    }
  } else {
    hints.push('本仓已启用 .memory/ 渐进记忆（Fleet 轻记忆）；请先看 NOW.md 再按需读取 1–2 篇相关文件，勿一次全读，收尾记得顺手刷新。');
  }

  const nowPath = path.join(memoryDir, 'NOW.md');
  if (existsSync(nowPath)) {
    const ageHours = (Date.now() - statSync(nowPath).mtimeMs) / 3600_000;
    if (ageHours > 72) {
      hints.push(`.memory/NOW.md 已超过 ${Math.floor(ageHours / 24)} 天未更新，若近期有代码或方案推进，收尾时记得顺手刷新。`);
    }
  }

  if (hints.length === 0) {
    process.stdout.write('{}\n');
    return;
  }

  process.stdout.write(`${JSON.stringify({
    injectSteps: [
      {
        systemMessage: {
          systemMessage: `[记忆协议提醒] ${hints.join(' ')}`,
        },
      },
    ],
  })}\n`);
}

main().catch(() => {
  process.stdout.write('{}\n');
});
