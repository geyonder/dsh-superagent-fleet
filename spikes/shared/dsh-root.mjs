// 解析 DSH 宿主安装根目录（即包含 @deepseek-ai/dsh/package.json 的目录）。
// 查找顺序（先找到先返回）：
//   1. 环境变量 DSH_ROOT（显式覆盖，优先级最高）。
//   2. 仓库及其父目录的 node_modules（本地开发安装时可用）。
//   3. npm 全局安装目录（npm root -g，覆盖 Mac nvm 与 mypc ~/.local/node 两类装法）。
// 三者都找不到时抛错，并提示设置 DSH_ROOT。任何机器上零配置即可跑绿。
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

function isDshRoot(candidate) {
  return existsSync(join(candidate, 'package.json'));
}

function fromRepoNodeModules() {
  let dir = here;
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(dir, 'node_modules', '@deepseek-ai', 'dsh');
    if (isDshRoot(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function fromNpmGlobalRoot() {
  let root = '';
  try {
    root = (process.platform === 'win32'
      ? execFileSync('cmd.exe', ['/c', 'npm', 'root', '-g'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      : execFileSync('npm', ['root', '-g'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    ).trim();
  } catch {
    return null; // npm 不可用时静默跳过，交给最终报错提示。
  }
  if (!root) return null;
  const candidate = join(root, '@deepseek-ai', 'dsh');
  return isDshRoot(candidate) ? candidate : null;
}

export function resolveDshRoot() {
  const fromEnv = process.env.DSH_ROOT;
  if (fromEnv) return fromEnv;
  const found = fromRepoNodeModules() ?? fromNpmGlobalRoot();
  if (found) return found;
  throw new Error(
    '找不到 @deepseek-ai/dsh 安装目录。请设置环境变量 DSH_ROOT 指向 DSH 安装根目录（该目录下有 package.json）。',
  );
}
