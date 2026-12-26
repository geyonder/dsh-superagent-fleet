# Changelog

All notable releases of **Superagent Fleet** (`dsh-superagent-fleet`) are documented in this file.

## [0.14.0] - 2026-12-26

### Added
- **Readonly Cross-Project Delegation (`fleet_delegate_readonly`)**: Personal Assistant can now delegate read-only code/architecture inspection into any adopted workspace without interrupting the current conversation (using DSH `0.3.0` `ctx.subagents.startActivation` with `maxDepth: 1`, `delivery: 'caller'`, monotonic `ctx.tools.guard` blocking all write/command/side-effect tools including `bash`, `.env`/credential path blocking, and `approval/policy: 'never'`). Supports both `sync` (return redacted report inline) and `async` (auto-save deliverable into `artifacts/`, update `active.md` status, and record into `evidence/`). Gracefully degrades with `DELEGATION_UNSUPPORTED` on older DSH versions.
- **Deliverables (`artifacts/`) Loop & `save_artifact`**: Added `action: 'save_artifact'` and `replace_body` support to `fleet_assistant_memory_write`, persisting full deliverables under `<assistantDir>/artifacts/YYYY-MM-DD-<slug>.md`, registering index cards in `.memory/artifacts/`, indexing them in `fleet_recall` SQLite FTS5, and cleaning deliverable files during full-pipeline `fleet_assistant_memory_forget`.
- **New HTTP Routes & Spikes**: Added `GET /api/superagent-fleet/assistant/delegations` and `POST /api/superagent-fleet/assistant/delegate` (57 routes / 25 tools total) plus `spikes/assistant-bg/readonly-delegation.test.mjs` (31 spikes total) and `v0140-assistant-step2.test.mjs` (154 tests total).

### Changed
- **Target-Driven Background Silent Organize**: Upgraded `AssistantDreamer` to inspect current `active.md` items and the knowledge map directory, directly apply incremental `activeUpdates` (add, update progress/due date, or archive completed items with clear evidence), `knowledgeUpdates` (`people/`, `topics/`, `artifacts/` with conflict superseding and expiry), and `evidenceNotes` through `AssistantMemoryStore` (`callerRole: 'background'`), while strictly enforcing core principles protection, forgotten tombstone blocking, and secret detection.
- **Settings History Details & Assistant Rules v5**: Updated Settings' 5-run organize history viewer to display active-item updates, refreshed knowledge cards, and progress notes (synced across `client.js` and `locale/{zh,en}.json`); upgraded Personal Assistant `AGENTS.md` to v5 with plain-language guidance for digesting pasted notes, saving deliverables, and choosing readonly delegation vs. `fleet_jump`.

### Fixed
- **Cold-Start Detection with Knowledge/Artifacts**: Fixed `AssistantMemoryStore.isColdStart()` treating assistants that already have `people/`, `topics/`, or `artifacts/` entries as cold-start and hiding the Knowledge Map in the slim briefing.

## [0.13.0] - 2026-12-24

### Added
- **4-Layer Personal Assistant Live Memory**: Introduced `package/host/assistant-memory.js` with `.memory/core.md`, `.memory/active.md`, on-demand `.memory/{people,topics,artifacts}/`, append-only `.memory/evidence/YYYY-MM.md`, and isolated `scratch/` directory. Includes non-destructive migration from legacy `profile/focus/preferences/inbox.md`, protected core principles, conflict superseding, expiry metadata, and full-pipeline forget (`AssistantForgottenStore` tombstone + SQLite FTS5 cleanup + redacted audit entry).
- **New Memory Tools & HTTP API**: Added `fleet_assistant_memory_read`, `fleet_assistant_memory_write`, `fleet_assistant_memory_forget` (24 tools total) and `/api/superagent-fleet/assistant/memory{,/write,/forget}` routes.

### Changed
- **Binary Model (Project Workspace vs. Personal Assistant)**: Removed standalone `fleet-sandbox` from routing, bootstrap UI, and launcher pills; all non-project tasks route to Personal Assistant (with legacy `use_sandbox` / `lockedSandbox` / `sandbox` silently forwarded and historical sandbox sessions still readable).
- **Unlocked Model Profile Auto-Selection & Clean New-Window Continuation**: Personal Assistant in `auto` mode now selects model profiles per task (both smart and locked routing) while background organize prefers a capable thinking model. Opening Personal Assistant starts a clean new window backed by a slimmed `<= 2400`-char briefing (`fleet-assistant-briefing`).
- **Removed Mechanical Nudge Rules & Shortcut Clutter**: Replaced `sandbox-streak`, 3-day dirty Git, and `Not Now` keyword triggers with real `active.md` due-date deadline checks; removed the `🧭 找助理盘点` button from the panorama header and upgraded `AGENTS.md` (v16 / assistant v4) to plain, Agent-native guidance.

### Fixed
- **v0.13.0 Upgrade Compatibility**: Hardened legacy 4-file migration to support plain paragraphs and numbered lists, ignore untouched v0.12.1 `preferences.md` defaults, block empty migrations, prevent superseded legacy files from duplicating in `fleet_recall` or resurrecting completed/forgotten items, route background organize ideas and `[待调研]` / `[待备料]` prep updates directly to `active.md`, and replaced the Settings path card's sandbox row with `assistantWorkspacePathLabel` (plus stray sandbox fallbacks in router/preview).

## [0.12.1] - 2026-12-22

### Fixed
- **Subagent Session Filtering**: Preserved `origin` and `parentSessionId` in `SessionAdapter.list()`, excluded `origin === 'subagent'` sessions from `panelHome()`, Bot direct chat, `routerStatus()`, and `listSessionsForRecall()` fallback, and added client-side guards in `LiveFocusSection` and the header attention badge (`isSubagentLiveSession`) to filter both `origin === 'subagent'` rows and non-catalog retained subagent fallbacks in `SessionListState.byId`.

### Changed
- **Chinese Brand Naming & UI Copy**: Introduced the Chinese display name **DSH轻舰队** alongside **Superagent Fleet** (`dsh-superagent-fleet` package and English names unchanged) and refreshed the plugin's `meta.description`.
- **Cross-Tool Memory Skill (`superagent-fleet-memory`)**: Renamed the standalone `.memory/` skill to `superagent-fleet-memory` (**Fleet 轻记忆**), added a minimal `NOW.md` initialization template aligned with `readWorkspaceNowDigest`, removed dangling `.memory/PROTOCOL.md` references, and expanded installer support for WorkBuddy, TRAE, Cursor, and CodeBuddy.

## [0.12.0] - 2026-12-17

### Added
- **Background Silent Organize**: Reuses the Personal Assistant Thinking Model to quietly distill highlights from recent chats and `.memory/` updates into your assistant journal and idea pool—with zero unread chat clutter, 0-token skip when nothing changed, and a clickable 5-run history log.
- **Reconcile & Review in Chat**: One-click **"🧭 Review with assistant"** prefill draft to reconcile stale notes or triage ideas in the assistant conversation.
- **DSH `0.3.0` Ready**: Verified compatibility with DSH `0.3.0` (while retaining compatibility with DSH `>= 0.2.2-rc.5` on Node.js `24.x`).

### Changed & Fixed
- **Router Reliability**: Removed model-side `isPureNav` guessing in favor of deterministic navigation gating, strengthened sandbox routing priors for general Q&A, fused `README.md` + `.memory/NOW.md` into 140-character workspace routing profiles, and normalized correction samples.
- **Plain-Language UX**: Rewrote UI copy, prompts, and guides into clear, everyday language; moved silent-organize details and token estimates into an expandable `?` popover.

## [0.11.0] - 2026-12-14

### Added
- **Unified Cross-Project Recall (`fleet_recall`)**: Built-in lazy-loaded SQLite FTS5 index with CJK Bigram search over `.memory/` files, docs, expert folders, and past DSH sessions.
- **Personal Assistant Memory & Gentle Brake**: Structured assistant memory (`focus`, `preferences`, `blindspots`, `inbox`, `journal`), first-turn briefing (`fleet-assistant-briefing`), and gentle priority reminders with safe `inbox` parking.

### Changed
- **DSH `0.3.0-rc` Compatibility**: Added `ctx.modelController.catalog()` support alongside `sessionController.modelCatalog()`, updated `sessionController.list()` signatures, and added `@deepseek-ai/dsh-client-ui-slots` to `dsh.client.inject`.

## [0.9.1] - 2026-12-11

### Added
- **Blank & Draft Session Preset Models**: Automatically applies workspace or sandbox default models when creating blank or prefilled DSH sessions via `agent/created` and `POST /api/superagent-fleet/sessions/preset-model`, without overriding explicit manual selections.

## [0.9.0] - 2026-12-10

### Added
- **Customizable Model Profiles**: Visual 2-column Model Profile gallery in Settings with 14 one-click category templates, searchable `ModelPickerModal` (with independent `reasoningEffort` selector), per-workspace model strategies, and a Fleet fallback default model.

## [0.8.1] - 2026-12-09

### Changed
- Restored the clean 3-section Launchpad baseline after `v0.8.0` usability feedback, keeping complex assistant analysis in native DSH sessions rather than oversized dashboard cards.

## [0.8.0] - 2026-12-09

### Added
- Experimental read-only Scout Mode, auto-relay, `ME.md` observer, and `fleet-brain-mcp` prototype (later reverted in `v0.8.1` in favor of native-session assistant workflows).

## [0.4.5] - 2026-12-03

### Fixed
- Fixed 8 smart-routing concurrency and reliability issues: workspace directory snapshotting during in-flight LLM calls, launch re-entrancy guards, stale preview invalidation, `AbortSignal` propagation, `timeoutMs` clamping, and dead branch cleanup.

## [0.4.4] - 2026-12-02

### Changed
- Removed `ROUTER_ONLY` restrictions across all 19 tools in favor of risk-tiered confirmation (direct write in a Bot's own session vs. confirmation proposal from other sessions).

## [0.4.3] - 2026-12-02

### Fixed
- Allowed Bot creation tools (`fleet_bot_create`, `fleet_bot_confirm`, `fleet_bot_reject`) to be invoked from routed project and sandbox sessions while preserving two-step user confirmation.

## [0.4.2] - 2026-11-29

### Added
- Added DSH plugin market assets (`icon-180.png`, `screenshots.json`) and aligned `engines.dsh` to `>=0.2.2-rc.5`.

## [0.4.1] - 2026-11-29

### Added
- **Initial Public Release** on npm (`dsh-superagent-fleet`) and GitHub under the MIT License.
- Unified Launchpad for multi-workspace sessions, smart LLM routing, `@Bot` on-demand knowledge agents, and cross-tool `.memory/` workspace memory.
