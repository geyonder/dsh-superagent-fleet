#!/usr/bin/env node
// 零依赖跨机安装脚本：将「Fleet 轻记忆」（superagent-fleet-memory）Skill 安装到本机全局 Agent 目录（默认优先软链）。
// 用法：node skills/superagent-fleet-memory/install.mjs [--dry-run] [--copy] [--targets dir1,dir2]
import { cpSync, existsSync, lstatSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL_NAME = 'superagent-fleet-memory';
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const opts = { dryRun: false, copy: false, targets: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--copy') opts.copy = true;
    else if (a === '--targets' && argv[i + 1]) {
      opts.targets = argv[i + 1].split(',').map((s) => s.trim()).filter(Boolean);
      i += 1;
    }
  }
  return opts;
}

function detectTargetRoots(explicitTargets) {
  if (explicitTargets && explicitTargets.length > 0) {
    return explicitTargets.map((p) => path.resolve(p));
  }
  const home = os.homedir();
  const candidates = [
    path.join(home, '.agents', 'skills'),
    path.join(home, '.claude', 'skills'),
    path.join(home, '.codex', 'skills'),
    path.join(home, '.cursor', 'skills'),
    path.join(home, '.workbuddy', 'skills'),
    path.join(home, '.codebuddy', 'skills'),
    path.join(home, '.trae', 'skills'),
    path.join(home, '.gemini', 'antigravity', 'skills'),
  ];
  const existing = candidates.filter((dir) => existsSync(path.dirname(dir)));
  return existing.length > 0 ? existing : [candidates[0]];
}

function installToDir(targetSkillsRoot, { dryRun, copy }) {
  const dest = path.join(targetSkillsRoot, SKILL_NAME);
  if (dryRun) {
    return { target: dest, mode: copy ? 'copy' : 'symlink', dryRun: true };
  }
  mkdirSync(targetSkillsRoot, { recursive: true });
  if (existsSync(dest) || lstatSyncSafe(dest)) {
    rmSync(dest, { recursive: true, force: true });
  }
  if (!copy) {
    try {
      symlinkSync(SCRIPT_DIR, dest, 'dir');
      return { target: dest, mode: 'symlink', dryRun: false };
    } catch {
      // Windows 无权限建目录软链时自动回退复制
    }
  }
  cpSync(SCRIPT_DIR, dest, { recursive: true });
  return { target: dest, mode: 'copy', dryRun: false };
}

function lstatSyncSafe(target) {
  try {
    return lstatSync(target);
  } catch {
    return null;
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const roots = detectTargetRoots(opts.targets);
  const results = roots.map((r) => installToDir(r, opts));

  const hookScriptPath = path.join(results[0]?.target ?? SCRIPT_DIR, 'hooks', 'check-memory.mjs');
  const summary = {
    ok: true,
    source: SCRIPT_DIR,
    dryRun: opts.dryRun,
    installed: results,
    hookSnippet: {
      'superagent-fleet-memory-check': {
        SessionStart: [
          {
            type: 'command',
            command: `node "${hookScriptPath}"`,
            timeout: 5,
          },
        ],
      },
    },
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

main();
