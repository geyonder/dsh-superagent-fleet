# Superagent Fleet

**Inspired by [DeepSeek's official Super Agent](https://github.com/deepseek-ai/dsh-superagent-prototype), [Superagent Fleet](https://github.com/geyonder/dsh-superagent-fleet) turns [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) into a personal command center for all your local projects — just say what you need and approve decisions. No more switching directories, digging through old sessions, or re-explaining project context.**

[中文文档](README.md)

[![Version](https://img.shields.io/badge/version-v0.11.0-blue)](#)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](https://github.com/geyonder/dsh-superagent-fleet/blob/main/LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.2.2--rc.5%20%7C%200.3.0-informational)](#quick-start)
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
2. **Capture stray ideas in one sentence** — drop a quick thought from your phone or desktop on the launchpad; a lightweight model (even a local `gemma4-4bit`) routes it straight into the right workspace with its latest project context. Stray tasks go to a unified sandbox. Extensible **Model Profiles** (4 core profiles + 14 one-click templates with per-model reasoning effort) and a **Fleet fallback default model** automatically pick the right model per new session without changing DSH's global default—even when a workspace is locked. The launcher always shows the active model pill for instant overrides.
3. **Cross-tool `.memory/` project memory (auto-maintained)** — plain-Markdown layered memory (`NOW.md` ≤60 lines, architecture, decisions, pitfalls, append-only timeline). Hooks check the directory and nudge recall on session start, agents refresh hot files before commit, and ask before archiving deep discussions. Writes currently ask for confirmation so you can inspect the diff, with a configurable auto-save toggle planned. Ship a global Skill so **DSH, Claude Code, Codex, Cursor, Antigravity** share the same memory. *(Dogfooding: v0.1 through v0.11.0—127 tests and multiple refactors—were built across fresh sessions for each task, relying on this plugin's auto-managed context.)*
4. **🧭 Personal Assistant (independent thinking model + unified recall + Challenger Protocol)** — decouples the fast tiny router from an isolated Personal Assistant workspace (`global-memory/assistant/`) powered by its own high-reasoning model with full access to DSH web search, local browser, and `0.3.0` connectors. Injects Turn-1 live project pulse & personal context (`fleet-assistant-briefing`), adds unified `fleet_recall` (cold `ctx.sessionQuery` + zero-dep `node:sqlite` FTS5 across `.memory/`, `episodes/`, `README/docs`, expert Bots & authorized historical sessions, plus 30-day one-click evidence profiling), broadens `fleet_workspace_memory_read`, and structures `4+1` anti-sycophancy memory (`profile/focus/preferences/inbox` + `journal`) separating North Star principles, habits/interests (`>=3`-session graduation), and blind-spot mirrors (`Not Now` guardrails + Disagree & Commit) with continuous chat and draft-only review UX.
5. **On-demand `@Bot` recall** — organize reusable domain experience into **expert Bots** and treat adopted projects as **project Bots**. Mention `@Bot` in any chat to inject only a ~100-word index pointer; the model reads specific docs on demand with proposal-gated write-back.

> **Why build this on DSH?** Closed AI apps feel smooth out of the box, yet everything inside—what context gets injected, how tools are called, when memory triggers—is a black box. DeepSeek Harness is a completely open, inspectable harness, letting you tailor local small-model routing, on-demand `@Bot` reads, and `.memory/` workflows to your exact habits.

## Honesty note: intrusiveness

Memory lives as plain Markdown **inside the project directory** (human-editable, git-trackable, tool-agnostic) — that is a deliberate trade-off:

- **Adopt workspace only → zero-touch**: overview, git status, routing; no file changes in the project.
- **Enable `.memory/` → opt-in files**: adds a `.memory/` directory plus a 2-line pointer in `AGENTS.md` (original backed up).
- **Team repos**: choose not to touch `AGENTS.md` and add `.memory/` to local `.git/info/exclude` — invisible to the remote.

## Quick start

Requires DSH `0.2.2-rc.5` or `0.3.0` (`0.3.0-rc.x`) and Node.js `24.x` (`>=24.22.3` for DSH `0.3.0`):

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
| [Reference & architecture (中文)](docs/guides/reference.md) | Commands, 19 model tools, 46 HTTP APIs, source layout |

## Author & license

- Blog: [舸扬号 (geyonder.com)](https://www.geyonder.com) — the full design retrospective: [给 DeepSeek Harness 写了个多工作区主控台…](https://www.geyonder.com/posts/dsh-superagent-fleet-console)
- **MIT License** — zero runtime dependencies.

If you juggle many local directories too, consider a ⭐ Star or share your workflow in [Issues](https://github.com/geyonder/dsh-superagent-fleet/issues)!
