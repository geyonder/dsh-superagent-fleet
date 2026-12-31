# Superagent Fleet

**Add a personal assistant, smart routing, and cross-tool memory to DeepSeek Harness — one entry point for all your AI work.**

[中文文档](README.md)

[![CI](https://github.com/geyonder/dsh-superagent-fleet/actions/workflows/ci.yml/badge.svg)](https://github.com/geyonder/dsh-superagent-fleet/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/version-v0.16.2-blue)](#quick-start)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](https://github.com/geyonder/dsh-superagent-fleet/blob/main/LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.4.0%2B-success)](#quick-start)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen)](#quick-start)
[![Cross-Agent Memory](https://img.shields.io/badge/.memory%2F-DSH%20%7C%20Claude%20Code%20%7C%20Codex%20%7C%20Cursor%20%7C%20Antigravity-purple)](docs/guides/workspace-memory.md)

## Quick start

Install the full DSH plugin on your laptop or always-on server, or pick only the standalone Markdown `.memory/` Skill if you don't use DSH:

### Option 1: Full DSH plugin

> [!WARNING]
> **Breaking Upgrade Notice (`v0.16.0` requires DSH `0.4.0+`)**
> - Starting with `v0.16.0`, this plugin targets [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) **`0.4.0+`** (`engines.dsh: >=0.4.0-rc.1 <0.5.0-0`) and removes legacy `0.2.x`/`0.3.x` compatibility branches. **It is not compatible with DSH `0.3.0` or earlier.**
> - **Upgrade DSH to `0.4.0+` first**, then run `dsh plugin --profile web add dsh-superagent-fleet@latest` (existing `.memory/`, personal knowledge vault, and custom `routerModel` settings migrate automatically with no manual steps).
> - **Staying on DSH `0.3.0`?** Pin the last compatible release instead of `@latest`: `dsh plugin --profile web add dsh-superagent-fleet@0.15.1`.

For DSH `0.4.0+` on your laptop or always-on server — requires Node.js `^24.22.3` or `>=26.13.1` ([Getting Started (中文)](docs/guides/getting-started.md)):

```bash
dsh plugin --profile web add dsh-superagent-fleet
dsh web
```

> On DSH `0.4.0+`, upgrade anytime with `dsh plugin --profile web add dsh-superagent-fleet@latest`.

### Option 2: Not using DSH? Standalone `.memory/` Skill — `superagent-fleet-memory`
For **WorkBuddy, TRAE, Claude Code, Codex, Cursor, and Antigravity** users who want to stop re-explaining project context in every new window ([Guide (中文)](docs/guides/workspace-memory.md)):

```bash
git clone https://github.com/geyonder/dsh-superagent-fleet.git
node dsh-superagent-fleet/skills/superagent-fleet-memory/install.mjs --dry-run
node dsh-superagent-fleet/skills/superagent-fleet-memory/install.mjs
```

![Superagent Fleet overview](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/launchpad-overview.png)

## How it differs from common tools

Superagent Fleet is built for **individuals (or tiny teams) juggling many parallel threads of work** — not large-team, heavy-duty engineering workflows.

| Compared to | What they do best | Superagent Fleet's trade-off |
| --- | --- | --- |
| **Cloud personal agents (Muse, Grok Bot)** | Out-of-the-box 24/7 cloud workflows and external web/SaaS actions | Runs on your own computer or server, edits your local repos directly, keeps every note in your own files, and never locks you into one vendor |
| **Multi-agent workspaces (T3 Code, Orca)** | Combine multiple agent subscriptions in one interface, with parallel worktrees and diff/PR workflows | Focuses on long-running continuity across a dozen folders plus a personal assistant watching the big picture (and pairs cleanly alongside them) |
| **Memory plugins (Mem0, OpenMemory, Zep, Letta)** | Vector or graph-based semantic retrieval for large knowledge bases | Zero databases or black boxes — memory lives in short Markdown files you can read, edit, and carry to any AI tool |

## Highlights

1. **Quiet Personal Assistant, Two-Stage Nightly Consolidation, Transparent Rules, Safe Git Sync & Readonly Delegation** — backed by a 4-layer live Markdown memory (`core.md`, `active.md`, on-demand `people/`/`topics/`/`artifacts/` deliverables, and append-only `evidence/`) with full-pipeline forget + Settings hard-forget safety valve; mounts `[assistantDir, globalMemoryRoot]` via DSH `0.4` multi-directory `Environment` and delegates past chat search natively to DSH `ctx.sessionSearch`; decouples quiet hours (under **Reminders & Notifications**) from two-stage nightly consolidation (Stage A project `.memory/` → Stage B personal assistant) with 3 presets, dedicated consolidation model, token budgets, read-only built-in rule inspection + customizable `dream-custom.md` preferences, one-click rollback, and optional safe Git sync (`off`/`commit`/`sync` with secret scanning, `episodes/` push exclusion, and an optional AI smart repo sync toggle — **zero unread spam**, 0-token skip when nothing changed); independent 0-token browser notifications, Launchpad reminder bar, optional 1-line Webhook, and strict read-only cross-project delegation.
2. **Zero-config smart routing (via DSH `auxiliary-model`), unified model picker & one screen for all projects** — routes out of the box using DSH's shared auxiliary model (or a searchable 3-segment Unified Model Picker grouping strategies, Model Profiles, and concrete models), jumping to the right project or your **🧭 Personal Assistant** with per-session Model Profiles that never overwrite DSH's global default; surfaces waiting approvals, unread completions, running sessions, and per-project todos in one view.
3. **Portable `.memory/` plain-Markdown project memory (zero confirmation tax)** — short, line-capped Markdown files (`NOW.md` under 60 lines, plus architecture, decisions, pitfalls, timeline, and auto-archived discussion episodes with a 1-line receipt) shared across **DSH, Claude Code, Codex, Cursor, and Antigravity**. It creates a `.memory/` folder inside your repo by default (a small, deliberate footprint so memory travels with the project), or you can pick zero-touch adopt-only mode or stealth team mode (`.git/info/exclude`).

![One-line smart routing, auto model profile, and background run demo](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/smart-routing-demo.gif)

**Read-only cross-project delegation** — inspect another adopted repo from your Personal Assistant without leaving the thread (file writes and shell commands hard-blocked at the tool guard layer):

![Read-only cross-project delegation demo](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/memory-scene-d-delegate.gif)

## Deliberately simple (and open to collaboration)

This project is honestly still in a **"genuinely useful, early"** stage — there is plenty of room to polish, and issues, feedback, and PRs are very welcome. Our one shared boundary is **deliberately avoiding unnecessary engineering and feature complexity**: zero runtime dependencies, plain human-editable Markdown, no rebuilt chat UI, and no daily digest spam.

## Documentation

- [DSH Full Edition Getting Started (中文)](docs/guides/getting-started.md)
- [Personal Assistant, Silent Organize, Web Alerts & `@Bot` (中文)](docs/guides/assistant-and-bots.md)
- [Cross-Tool `.memory/` Project Memory Guide (中文)](docs/guides/workspace-memory.md)
- [Design Philosophy & What We Deliberately Don't Build (中文)](docs/guides/philosophy.md)
- [Maintainer Reference & APIs (中文)](docs/guides/reference.md)

## Author & license

- Blog: [舸扬号 (geyonder.com)](https://www.geyonder.com)
- **MIT License** — zero runtime dependencies.
