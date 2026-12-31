# Changelog

All notable releases of **Superagent Fleet** (`dsh-superagent-fleet`) are documented in this file.

## [0.16.2] - 2026-12-31

### Added
- **Transparent Memory Consolidation Rules & Custom Preferences (`GET/POST /api/superagent-fleet/assistant/dream-prompts`)**: Extracted `STANDARD_DREAM_SYSTEM_PROMPT` as a shared source of truth so users can inspect the exact built-in consolidation prompt (read-only modal) and optionally customize what to keep or skip in `<globalMemoryRoot>/assistant/.memory/dream-custom.md` (plain-text rules up to 4000 chars, secret-scanned, preserved across plugin upgrades and synced via personal knowledge Git). General scheduled scripts/routines remain delegated to DSH's native scheduler to avoid duplicating host capabilities.
- **Unified Sticky Unsaved Changes Bar**: Replaced the two scattered Save buttons at the bottom of long Settings sections with a single bottom `position: sticky` unsaved bar supporting one-click **Save all changes** and **Discard** across routing, security lists, and custom memory preferences.

### Changed
- **Simplified Settings Architecture (2 Clean, Non-Overlapping Blocks)**: Streamlined the background area into **🌙 Background Memory & Sync** (clean daytime/nightly schedule toggles with plain-language summaries, fine-tuning tucked into Advanced, removed the redundant `?` icon, duplicate due-reminder switch, and legacy periodic-review cadence UI) and **🔔 Reminders & Notifications** (now housing **🔕 Quiet hours** and the single unified due-reminder toggle).

### Fixed
- **iPhone Narrow-Screen Layout & Model Picker Bounds (375px / 390px)**: Locked `.fleet-page` horizontal overflow with `overflow-x: clip; overscroll-behavior-x: contain` (sticky-safe), fixed `UnifiedModelPickerTrigger` / `ModelPickerTrigger` / `.fleet-routing-box` / `.fleet-profile-model-bar` flex truncation (`flex: 1; min-width: 0; overflow: hidden`) so long Chinese policy labels and model IDs never overflow card boundaries, and replaced remaining fixed pixel widths (`280px`/`340px`) with responsive viewport bounds.

## [0.16.1] - 2026-12-31

### Added
- **Autonomous Memory Archiving & Two-Stage Nightly Consolidation (`host/workspace-dreamer.js`, `host/assistant-dreamer.js`)**: Removed the confirmation friction on converged discussions — agents now auto-archive `.memory/` and `episodes/` with a 1-line receipt. Added product-level `memoryAutomation` settings (3 presets: Saver / Balanced / Multi-device, dedicated consolidation model + optional nightly strong-model override, quiet hours decoupled from nightly runs, wake catch-up, token budget guardrails, and per-workspace policy overrides) executing Stage A (project `.memory/`) → Stage B (personal assistant & `global-memory`).
- **Safe Multi-Device Git Memory Sync (`host/git-memory-sync.js`)**: Added `off` / `commit` / `sync` modes with secret scanning, `episodes/` push exclusion for public repos, conflict-free auto-rebase on diverged clean repos (aborting immediately on real conflicts), `commit_memory` isolation via `git commit --only` on dirty business repos, and one-click rollback (`POST /api/superagent-fleet/assistant/dream/rollback`).
- **AI Smart Git Repo Sync Toggle (`POST /api/superagent-fleet/git/smart-sync`)**: Added `memoryAutomation.gitSync.smartRepoSyncEnabled` so a 0-token scan detecting uncommitted changes, upstream commits, or diverged branches can launch an assistant session to inspect real diffs and handle code + `.memory/` together (never force-pushing, keeping secret guards and normal DSH approvals intact).
- **Unified 3-Segment `UnifiedModelPicker`**: Consolidated 6 model and profile selectors across Settings and Launchpad into a single searchable picker grouping strategies, saved Model Profiles, and all concrete models (with full zh/en localization).

### Fixed
- **Stale `.git/REBASE_HEAD` Misdetection**: `detectInProgressGitOp` now checks `.git/rebase-merge` / `.git/rebase-apply` directories instead of stale standalone `REBASE_HEAD` files.
- **Dream JSON Parsing & History UX**: Fixed `[object Object]` rendering and duplicate date prefixes when consolidation models return object items; localized Git sync status codes and clarified review prompts and pending confirmation counts.

## [0.16.0] - 2026-12-28

### Breaking Changes
- **DSH `0.4.0+` Required (Drops DSH `0.2.x` / `0.3.x`)**: Raised `engines.dsh` to `>=0.4.0-rc.1 <0.5.0-0` and removed legacy `0.2`/`0.3` compatibility fallbacks (`sessionController.modelCatalog()`, `tools/pre-execute` fallback, `ctx.sessionQuery.searchSessions`), while updating `dsh.client.inject` to `@deepseek-ai/dsh-client-input-trigger`.
- **Upgrade & Pinning Guide**:
  - **Upgrading from `v0.15.x`**: Upgrade DeepSeek Harness to `0.4.0+` first, then run `dsh plugin --profile web add dsh-superagent-fleet@latest`. Existing `.memory/`, `global-memory/`, custom `routerModel` selections (migrated to `routerModelMode: 'custom'`), and plugin settings migrate automatically; legacy SQLite `sess:*` cache rows are auto-purged in favor of native `ctx.sessionSearch`.
  - **Staying on DSH `0.3.0`**: Pin the last compatible release instead of `@latest`: `dsh plugin --profile web add dsh-superagent-fleet@0.15.1`.

### Changed
- **Native DSH `0.4.0` Architecture & Single Anti-Corruption Layer (`host/dsh-adapter.js`)**: Migrated natively to `@deepseek-ai/dsh >=0.4.0-rc.1 <0.5.0-0` (DSH `0.3.0` users continue to be served by `dsh-superagent-fleet@0.15.1`). Centralized `WorkspaceRegistry.environments` (multi-directory `defaultEnvironmentId`), `ctx.auxiliaryModel`, and `ctx.sessionSearch` in `host/dsh-adapter.js`; updated `dsh.client.inject` to `@deepseek-ai/dsh-client-input-trigger`; removed legacy `0.2`/`0.3` compatibility branches (`sessionController.modelCatalog()`, `tools/pre-execute` fallback, `ctx.sessionQuery.searchSessions`).
- **Native `ctx.sessionSearch` Delegation (`host/recall-index.js` Slimming)**: Removed the 120-session copying loop from Fleet's SQLite FTS5 cache (auto-purging any legacy `sess:*` rows). `fleet_recall` now passes cross-session full-text search directly to DSH `0.4` `ctx.sessionSearch` (with workspace allowlist including multi-dir `extraDirs`, `origins: [null]` subagent filtering, internal/forgotten session exclusion, redaction, and tombstone filtering) while Fleet's own zero-dep SQLite index focuses purely on portable Markdown assets.
- **Zero-Config Smart Routing via DSH `ctx.auxiliaryModel`**: Added `modelRouting.routerModelMode: 'auxiliary' | 'custom'` (fresh installs default to `'auxiliary'`, automatically following DSH Settings → Models → Auxiliary Model; existing users with a manually picked `routerModel` migrate smoothly to `'custom'`). Added live two-mode toggle and resolved-model badge in Settings.
- **Multi-Directory Personal Knowledge Vault (`global-memory`) & Unified Git Audit**: Personal Assistant workspace now idempotently mounts `[assistantDir, globalMemoryRoot]` via DSH `0.4` multi-dir `Environment` (preserving any user-added dirs), giving the assistant native read/write/Git access to assistant memory, deliverables (`artifacts/`), and expert knowledge bases (`experts/`), and exposing all files in DSH's native right-hand file tree with zero custom CMS code. Hidden `global-memory` itself from business workspace lists and `bootstrap` project-bot creation; idempotently maintains `<globalMemoryRoot>/.gitignore` (`assistant/scratch/`, `*.bak-upgrade-*`); added first-class `personalMemoryRepo` Git facts to `pulseRefresh` and `fleet_panorama` plus Personal Assistant `AGENTS.md` v7.

### Added
- **Hard-Forget & Recall Blocklist Safety Valve**: Added `GET /api/superagent-fleet/assistant/memory/forgotten` and `POST /api/superagent-fleet/assistant/memory/unforget` (63 routes total) plus a restrained **Hard forget & blocklist** modal next to Settings → Personal Assistant organize history (deterministic keyword purge + view/unblock active tombstones).
- **DSH `0.4` Hardening & Regression Suite**: Added multi-dir `+N dirs` badge in Workspaces tab, graceful `EXEC_HOST_CWD_UNSUPPORTED` / `EXEC_HOSTS_UNAVAILABLE` fallback hints in `fleet_delegate_readonly`, `spikes/assistant-bg/dsh040-capabilities.test.mjs` (34 spikes total), and `package/test/integration/v0160-dsh040-native.test.mjs` (164 tests total).
- **Unified Readonly Guard & Defense-in-Depth for Unattended Background Tasks**: Extended the monotonic `ctx.tools.guard` readonly allowlist & sensitive-path guard (`host/assistant-delegation.js`, `index.js`) to cover **all** unattended background sessions — including `AssistantDreamer.runInboxPrepTick` (background inbox prep) and `[fleet-internal] advisor` (zero-tool allowlist) — alongside `fleet_delegate_readonly`. Added durable `sandbox/mode: 'read-only'` (`SessionAdapter.setSandboxMode`) and fail-closed enforcement so `approval/policy: 'never'` is never applied (and readonly delegation refuses to start) when `ctx.tools.guard` is unavailable.

## [0.15.1] - 2026-12-26

### Changed
- **Focused DSH Plugin Positioning & Store Metadata Refresh**: Refocused the plugin's positioning, READMEs (`README.md`, `README_EN.md`, `package/README.md`), npm package `description`/`keywords`, `dsh.catalog.summary`, in-app plugin `meta.description` (`client.js` & `locale/{zh,en}.json`), and documentation navigation squarely on the full DeepSeek Harness plugin experience — personal assistant, smart workspace routing, desktop alerts, readonly cross-project delegation, and portable `.memory/` — with the standalone `.memory/` Skill positioned cleanly as an optional entry for non-DSH tools.

## [0.15.0] - 2026-12-26

### Added
- **Unified Zero-Dependency Notification Engine (`host/assistant-notifier.js`)**: Decoupled `active.md` deadline checks from `assistant-dreamer.js`'s `no_delta` / organize-cooldown gates into an independent 0-token periodic scan (respecting quiet hours and per-item deduplication without spawning unsolicited AI chats). Unifies 4 restrained alert types: `due` (active item deadlines), `delegation` (async readonly delegation completion/failure with artifact path), `waiting` / `done` (cross-project session state transitions, seeded on first load to avoid historical spam), and `cadence` (scheduled reviews).
- **Web Desktop Notifications, Tab Title Badge & Launchpad Reminder Banner**: Added browser `Notification` API support (with one-click permission request and "Send test notification" button in Settings), click-to-focus/jump handling, dynamic `document.title` unread badge across both Launchpad and native DSH sessions, and a compact single-row `ReminderBanner` on Launchpad (hidden when empty) with one-click **Open assistant / Snooze 1d (updates `active.md` due date) / Done (archives item) / Dismiss**.
- **Optional 1-Line Webhook Push (Zero Dependency)**: Added an optional external Webhook URL setting (off by default, pure `fetch`) with automatic payload adaptation for **Bark** (iPhone lock-screen push), **ntfy**, **Feishu/Lark**, **WeCom**, **DingTalk**, and generic JSON POST, plus event filtering, quiet-hours respect, automatic secret redaction, and a "Test push" button.
- **4 New HTTP Routes & Phase 3 Tests**: Added `GET /assistant/notifications` and `POST /assistant/notifications/{scan,action,test}` (61 routes total) plus `package/test/integration/v0150-assistant-step3.test.mjs` (158 tests total).

### Changed
- **Automatic Structured Due-Date Capture (`AGENTS.md` v6 + Dreamer Prompt)**: Upgraded Personal Assistant rules to v6 and enhanced background organize prompts so concrete dates/deadlines mentioned in chats are converted into explicit `due: YYYY-MM-DD` metadata in `active.md`.
- **0-Token Default for Deadline Reminders**: Background due-date reminders now surface via the Launchpad reminder bar, browser notifications, and optional Webhook instead of auto-spawning LLM sessions in regular auto ticks.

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
- **4-Layer Personal Assistant Memory**: Introduced `package/host/assistant-memory.js` with `.memory/core.md`, `.memory/active.md`, on-demand `.memory/{people,topics,artifacts}/`, append-only `.memory/evidence/YYYY-MM.md`, and isolated `scratch/` directory. Includes non-destructive migration from legacy `profile/focus/preferences/inbox.md`, protected core principles, conflict superseding, expiry metadata, and full-pipeline forget (`AssistantForgottenStore` tombstone + SQLite FTS5 cleanup + redacted audit entry).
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
