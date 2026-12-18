# Superagent Fleet

**A clean command center for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH): manage all your local projects on one screen, jump to the right workspace in one sentence, pair with a Personal Assistant that quietly organizes your memories in the background, and share plain-Markdown `.memory/` project memory across Claude Code, Codex, and Cursor.**

[中文文档](README.md)

[![CI](https://github.com/geyonder/dsh-superagent-fleet/actions/workflows/ci.yml/badge.svg)](https://github.com/geyonder/dsh-superagent-fleet/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/version-v0.12.0-blue)](#quick-start)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](https://github.com/geyonder/dsh-superagent-fleet/blob/main/LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.3.0%20%7C%200.2.2--rc.5%2B-success)](#quick-start)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen)](#quick-start)
[![Cross-Agent Memory](https://img.shields.io/badge/.memory%2F-DSH%20%7C%20Claude%20Code%20%7C%20Codex%20%7C%20Cursor%20%7C%20Antigravity-purple)](docs/guides/memory-system.md)

> ✅ **v0.12.0 supports DSH `0.3.0`** (also compatible with DSH ≥ `0.2.2-rc.5`, Node.js `24.x`) — upgrade with `dsh plugin --profile web add dsh-superagent-fleet@latest`

![Superagent Fleet overview](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/launchpad-overview.png)

## What problem does it solve?

If you juggle a dozen local folders (code repos, blog, notes, scripts) and bounce between DSH, Claude Code, Codex, and Cursor, you probably run into the same headaches every day:

| Before | With Superagent Fleet |
| --- | --- |
| Hop across directories one by one to see which background run needs your approval (especially annoying on a phone) | Every waiting, unread, and running session across all projects sits on one screen — easy to triage with one hand |
| Pick a folder, switch models, and re-explain context for a quick thought; throwaway scripts clutter real repos | Type one sentence on the launchpad — it opens the right project with the right model, and puts stray tasks in a sandbox |
| Fresh chat windows or switching to Claude Code / Cursor wipes out project context | Plain-Markdown `.memory/` project memory lives inside your folder so every AI tool picks up right where you left off |
| Automated AI assistants either spam daily morning briefs or cheer on every shiny distraction | Quietly organizes recent chats & project memory with **zero unread spam** (with a clickable 5-run history log), and gently brakes when you drift off priority |

## Key features

1. **One screen for all projects (desktop & mobile)** — surfaces sessions waiting on your approval, unread completions, running jobs, and per-project todos / uncommitted changes. Clicking a todo prefills a draft instead of sending without asking, and `[🏠 Fleet]` brings you back anytime.
2. **One-line routing & per-session Model Profiles** — type what you want to do; Fleet sends project tasks to the right repo, big-picture planning to your **🧭 Personal Assistant**, and stray questions to a shared sandbox. Set up reusable Model Profiles (Quick / Standard / Deep / Writing, or your own) so each new chat picks the right model without changing DSH's global default.
3. **🧭 Personal Assistant: recalls everything, pushes back gently, organizes quietly**
   - **Cross-project search**: ask about past decisions across your project memory (`.memory/`), docs, expert folders, and past chats — backed by built-in local search with zero external database to maintain.
   - **Gentle brake, not blind cheerleading**: keep your current priorities and "Not Now" list in plain Markdown. When a late-night side quest clashes with your focus, the assistant reminds you once and parks the idea safely in your inbox. If you still decide to go for it, it immediately backs you up.
   - **Silent background organize with a transparent 5-run log**: reuses your Personal Assistant Thinking Model directly. While you are idle, it checks at 0 token cost whether new chats or `.memory/` project memory changed (skipping cleanly when nothing is new); when needed, it quietly distills highlights into your assistant journal and idea pool — without creating unread chat clutter and without ever editing your core preferences or code repos. Click **"History"** anytime to inspect the past 5 runs, and click **"🧭 Review with assistant"** to prefill a draft for reconciling stale notes or triaging ideas in chat.
4. **Cross-tool `.memory/` project memory (works without DSH)** — short, human-editable Markdown files (`NOW.md` kept under 60 lines, plus architecture, decisions, pitfalls, timeline, and deep discussion archives) shared across **DSH, Claude Code, Codex, Cursor, and Antigravity**.
5. **`@Bot` on-demand help** — turn reusable habits or guidelines into expert folders, and treat any adopted project as a mentionable contact. Type `@` in any chat to pull in only a short index so context stays lean.

![One-line smart routing demo](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/smart-routing-demo.gif)

## Three levels of folder touch (you choose)

- **Adopt only (zero files touched)**: launchpad overview, git status, and one-line routing without modifying a single file in your repo.
- **Enable `.memory/` (default)**: creates `.memory/` and adds a 2-line pointer to `AGENTS.md` (original backed up automatically).
- **Stealth team mode**: leave `AGENTS.md` untouched and hide `.memory/` in local `.git/info/exclude`.

## Quick start

Requires DSH `0.2.2-rc.5` or `0.3.0` and Node.js `24.x` (`>=24.22.3` for DSH `0.3.0`):

```bash
dsh plugin --profile web add dsh-superagent-fleet
dsh web
```

**Want `.memory/` without DSH (for Claude Code / Cursor / Codex / Antigravity)?**

```bash
git clone https://github.com/geyonder/dsh-superagent-fleet.git
node dsh-superagent-fleet/skills/workspace-memory/install.mjs --dry-run
node dsh-superagent-fleet/skills/workspace-memory/install.mjs
```

## Documentation

- [Getting Started & Daily Workflows (中文)](docs/guides/getting-started.md)
- [Project Memory (`.memory/`), Personal Assistant & Silent Organize (中文)](docs/guides/memory-system.md)
- [Smart Routing, Model Profiles & `@Bot` (中文)](docs/guides/routing-and-bots.md)
- [Design Philosophy & Trade-offs (中文)](docs/guides/landscape-and-philosophy.md)
- [Maintainer Reference & APIs (中文)](docs/guides/reference.md)

## Author & license

- Blog: [舸扬号 (geyonder.com)](https://www.geyonder.com)
- **MIT License** — zero runtime dependencies.
