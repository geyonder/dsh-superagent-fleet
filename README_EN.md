# Superagent Fleet

**A simple, transparent way to keep track of a dozen projects and their memory on your own machine or server — no vector database, no cloud lock-in, no model lock-in, and portable across AI tools.**

[中文文档](README.md)

[![CI](https://github.com/geyonder/dsh-superagent-fleet/actions/workflows/ci.yml/badge.svg)](https://github.com/geyonder/dsh-superagent-fleet/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/version-v0.15.0-blue)](#quick-start)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](https://github.com/geyonder/dsh-superagent-fleet/blob/main/LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.3.0%20%7C%200.2.2--rc.5%2B-success)](#quick-start)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen)](#quick-start)
[![Cross-Agent Memory](https://img.shields.io/badge/.memory%2F-DSH%20%7C%20Claude%20Code%20%7C%20Codex%20%7C%20Cursor%20%7C%20Antigravity-purple)](docs/guides/workspace-memory.md)

## Quick start

Both options share the same plain-Markdown `.memory/` project memory — take only what you need:

### Option 1: Standalone `.memory/` Skill — `superagent-fleet-memory` (no DSH required)
For **WorkBuddy, TRAE, Claude Code, Codex, Cursor, and Antigravity** users who want to stop re-explaining project context in every new window ([Guide (中文)](docs/guides/workspace-memory.md)):

```bash
git clone https://github.com/geyonder/dsh-superagent-fleet.git
node dsh-superagent-fleet/skills/superagent-fleet-memory/install.mjs --dry-run
node dsh-superagent-fleet/skills/superagent-fleet-memory/install.mjs
```

### Option 2: Full DSH plugin
For [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) on your laptop or always-on server — requires Node.js `24.x` (`>=24.22.3` for DSH `0.3.0`; [Getting Started (中文)](docs/guides/getting-started.md)):

```bash
dsh plugin --profile web add dsh-superagent-fleet
dsh web
```

> Upgrade anytime with `dsh plugin --profile web add dsh-superagent-fleet@latest`.

![Superagent Fleet overview](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/launchpad-overview.png)

## How it differs from common tools

Superagent Fleet is built for **individuals (or tiny teams) juggling many parallel threads of work** — not large-team, heavy-duty engineering workflows.

| Compared to | What they do best | Superagent Fleet's trade-off |
| --- | --- | --- |
| **Cloud personal agents (Muse, Grok Bot)** | Out-of-the-box 24/7 cloud workflows and external web/SaaS actions | Runs on your own computer or server, edits your local repos directly, keeps every note in your own files, and never locks you into one vendor |
| **Multi-agent workspaces (T3 Code, Orca)** | Combine multiple agent subscriptions in one interface, with parallel worktrees and diff/PR workflows | Focuses on long-running continuity across a dozen folders plus a personal assistant watching the big picture (and pairs cleanly alongside them) |
| **Memory plugins (Mem0, OpenMemory, Zep, Letta)** | Vector or graph-based semantic retrieval for large knowledge bases | Zero databases or black boxes — memory lives in short Markdown files you can read, edit, and carry to any AI tool |

## Highlights

1. **Portable `.memory/` project memory** — short, line-capped Markdown files (`NOW.md` under 60 lines, plus architecture, decisions, pitfalls, timeline, and discussion archives) shared across **DSH, Claude Code, Codex, Cursor, and Antigravity**. It creates a `.memory/` folder inside your repo by default (a small, deliberate footprint so memory travels with the project), or you can pick zero-touch adopt-only mode or stealth team mode (`.git/info/exclude`).
2. **One screen for all projects (desktop & mobile)** — surfaces waiting approvals, unread completions, running sessions, and per-project todos in one view. Type one sentence to jump to the right project or your **🧭 Personal Assistant** (including quick one-off tasks, with temporary files isolated in `scratch/`), with per-session Model Profiles that never overwrite DSH's global default.
3. **Quiet Personal Assistant, Real Web Alerts, Readonly Delegation & `@Bot` helpers** — backed by a 4-layer live Markdown memory (`core.md`, `active.md`, on-demand `people/`/`topics/`/`artifacts/` deliverables, and append-only `evidence/`) with full-pipeline forget support; target-driven silent organize updates active progress and knowledge cards while you're idle (**zero unread spam**, 0-token skip when nothing changed, clickable 5-run history log, core principles strictly protected); independent 0-token due-date checks, async research completion alerts, and cross-project approval/completion alerts surface through **native browser desktop notifications**, a compact one-line Launchpad reminder bar (one-click snooze/complete), and an optional zero-dep 1-line Webhook (Bark/ntfy/Feishu/WeCom/DingTalk); delegates read-only code audits into adopted repos without leaving your assistant window (DSH `0.3.0+`), and lets you `@` reusable expert folders or other projects on demand.

![One-line smart routing, auto model profile, and background run demo](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/smart-routing-demo.gif)

**Read-only cross-project delegation (DSH `0.3.0+`)** — inspect another adopted repo from your Personal Assistant without leaving the thread (file writes and shell commands hard-blocked at the tool guard layer):

![Read-only cross-project delegation demo](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/memory-scene-d-delegate.gif)

## Deliberately simple (and open to collaboration)

This project is honestly still in a **"genuinely useful, early"** stage — there is plenty of room to polish, and issues, feedback, and PRs are very welcome. Our one shared boundary is **deliberately avoiding unnecessary engineering and feature complexity**: zero runtime dependencies, plain human-editable Markdown, no rebuilt chat UI, and no daily digest spam.

## Documentation

- [Cross-Tool `.memory/` Project Memory Guide (中文)](docs/guides/workspace-memory.md)
- [DSH Full Edition Getting Started (中文)](docs/guides/getting-started.md)
- [Personal Assistant, Silent Organize & `@Bot` (中文)](docs/guides/assistant-and-bots.md)
- [Design Philosophy & What We Deliberately Don't Build (中文)](docs/guides/philosophy.md)
- [Maintainer Reference & APIs (中文)](docs/guides/reference.md)

## Author & license

- Blog: [舸扬号 (geyonder.com)](https://www.geyonder.com)
- **MIT License** — zero runtime dependencies.
