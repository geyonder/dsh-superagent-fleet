# Superagent Fleet

**Inspired by [DeepSeek's official Super Agent](https://github.com/deepseek-ai/dsh-superagent-prototype), [Superagent Fleet](https://github.com/geyonder/dsh-superagent-fleet) turns [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) into a personal command center for all your local projects — just say what you need and approve decisions. No more switching directories, digging through old sessions, or re-explaining project context.**

[中文文档](README.md)

[![Version](https://img.shields.io/badge/version-v0.8.0-blue)](#)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](https://github.com/geyonder/dsh-superagent-fleet/blob/main/LICENSE)
[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.5-informational)](#quick-start)
[![Runtime Dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen)](#)
[![Cross-Agent Memory](https://img.shields.io/badge/.memory%2F-DSH%20%7C%20Claude%20Code%20%7C%20Codex%20%7C%20Cursor%20%7C%20Antigravity-purple)](docs/guides/memory-system.md)

![Superagent Fleet launchpad overview](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/launchpad-overview.png)

## What is it?

The official Super Agent prototype keeps a background agent for a **single repo** quiet and only surfaces decisions that need a human. **Superagent Fleet** applies that philosophy to a **personal multi-workspace daily routine** (code repos, blogs, ops docs, research notes). It does not rebuild the chat box or change DSH's native experience — it adds a **global command center** on top (desktop and mobile friendly):

| Before (many local projects + DSH) | After installing Superagent Fleet |
| --- | --- |
| Switch directories → dig old sessions → re-explain project context | Type one line on the launchpad — it routes straight into the right workspace |
| Hard to see which project finished, which is stuck waiting for your approval (even harder on mobile) | Waiting / unread / running sessions across all workspaces in one screen |
| Project knowledge scattered in chat logs; switching to Claude Code / Cursor loses it all | `@other-projects` or `@expert-Bots` in any chat; plain-Markdown `.memory/` works across tools |

## Core features

1. **One console for all workspaces & sessions** — surfaces sessions waiting on your approval, unread completions, running jobs, and per-project todos / dirty git state; `[🏠 Fleet]` header button returns you to the launchpad anytime.
2. **Capture stray ideas in one sentence** — drop a quick thought from your phone or desktop on the launchpad; a lightweight model (even a local `gemma4-4bit`) routes it straight into the right workspace with its latest project context. Stray tasks go to a unified sandbox. Optional per-session model tiers (`fast` / `standard` / `deep`) without touching your global default.
3. **Cross-tool `.memory/` project memory & Post-Turn Auto-Relay** — plain-Markdown layered memory (`NOW.md` ≤60 lines, architecture, decisions, pitfalls, append-only timeline). Hooks nudge recall on session start; after turns settle (20s debounce), Auto-Relay can refresh `NOW.md` automatically (with secret guard, 60-line cap, optimistic concurrency lock, and 1-click undo) or surface a diff approval card when `autoUpdateNowEnabled` is off. Ship a global Skill so **DSH, Claude Code, Codex, Cursor, Antigravity** share the same memory. *(Dogfooding: v0.1 through v0.8—117 tests and multiple refactors—were built across fresh sessions relying on this plugin's own `.memory/` context.)*
4. **On-demand `@Bot` recall** — organize reusable domain experience into **expert Bots** and treat adopted projects as **project Bots**. Mention `@Bot` in any chat to inject only a ~100-word index pointer; the model reads specific docs on demand with proposal-gated write-back.
5. **Chief of Staff & Read-only Scout Mode (`v0.5–v0.8`)** — dispatch `[🛸 Scout first]` to investigate safely in the background (strict read-only `tools/pre-execute` guard blocking writes/shell/`ask_user_question`), review a structured brief with options in the unified Approval Inbox, and approve to resume execution in the same warm session. Zero-token Chief Signals detect stale dirty repos (>24h), stalled TODOs (>5d), cross-repo links, and multi-front entropy; `ME.md` (≤60 lines) distills your personal taste across sessions; and the zero-dependency `fleet-brain-mcp` stdio server + SQLite FTS5 index (optional `qmd`) shares `ME.md`, `.memory/`, and `@Bots` with Claude Code, Antigravity, and Cursor.

> **Why build this on DSH?** Closed AI apps feel smooth out of the box, yet everything inside—what context gets injected, how tools are called, when memory triggers—is a black box. DeepSeek Harness is a completely open, inspectable harness, letting you tailor local small-model routing, on-demand `@Bot` reads, and `.memory/` workflows to your exact habits.

## Honesty note: intrusiveness

Memory lives as plain Markdown **inside the project directory** (human-editable, git-trackable, tool-agnostic) — that is a deliberate trade-off:

- **Adopt workspace only → zero-touch**: overview, git status, routing; no file changes in the project.
- **Enable `.memory/` → opt-in files**: adds a `.memory/` directory plus a 2-line pointer in `AGENTS.md` (original backed up).
- **Team repos**: choose not to touch `AGENTS.md` and add `.memory/` to local `.git/info/exclude` — invisible to the remote.

## Quick start

Requires DSH `>= 0.2.2-rc.5` and Node.js `24.x`:

```bash
dsh plugin --profile web add dsh-superagent-fleet
dsh web
```

**Not a DSH user?** The `.memory/` memory protocol is tool-agnostic on its own:

```bash
git clone https://github.com/geyonder/dsh-superagent-fleet.git
node dsh-superagent-fleet/skills/workspace-memory/install.mjs --dry-run   # preview
node dsh-superagent-fleet/skills/workspace-memory/install.mjs             # install global skill
```

## Documentation

| Doc | What's inside |
| --- | --- |
| [Getting started (中文)](docs/guides/getting-started.md) | Install, directory setup, adopting workspaces, daily workflow |
| [Philosophy & landscape (中文)](docs/guides/landscape-and-philosophy.md) | Design axioms, comparison with Mem0/Letta etc., trade-offs |
| [Routing & Bots (中文)](docs/guides/routing-and-bots.md) | Router model config, model tiers, `@Bot` usage |
| [Memory system (中文)](docs/guides/memory-system.md) | `.memory/` layering, stealth mode, cross-tool skill install |
| [Reference & architecture (中文)](docs/guides/reference.md) | Commands, 22 model tools, 63 HTTP APIs, MCP & source layout |

## Author & license

- Blog: [舸扬号 (geyonder.com)](https://www.geyonder.com) — the full design retrospective: [给 DeepSeek Harness 写了个多工作区主控台…](https://www.geyonder.com/posts/dsh-superagent-fleet-console)
- **MIT License** — zero runtime dependencies.

If you juggle many local directories too, consider a ⭐ Star or share your workflow in [Issues](https://github.com/geyonder/dsh-superagent-fleet/issues)!
