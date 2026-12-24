# 命令、工具、接口与开发手册（`v0.13.0`）

本文汇总 **DSH轻舰队（Superagent Fleet `v0.13.0`）** 的 2 条斜杠命令、24 个模型工具、55 条 HTTP 接口、控制目录存储结构、插件包核心架构、常见问题排查以及本地测试命令。

---

## 1. 斜杠命令（2 条）

| 命令 | 用途 |
| --- | --- |
| `/fleet-init` | 显式初始化控制目录骨架 |
| `/fleet-status` | 只读查看控制目录状态、Bot 列表与当前设置 |

---

## 2. 模型工具（24 个）

| 工具 | 职责 | 调用权限 |
| --- | --- | --- |
| `fleet_jump` | 打开目标工作区或 `global-memory/assistant/` 个人助理原生会话（支持 `workspaceId` / `text` / `use_assistant` / `bot_ids` / `profile_id` / `tier` / `draft_only`；旧 `use_sandbox` 参数自动静默转发至个人助理） | 所有会话（仅在用户明确要求切换时调用） |
| `fleet_panorama` | 只读获取活跃与近期会话、已接管项目 `.memory/NOW.md` 主线与建议；传 `include_git_recent: true` 时附带各项目最近 3 条脱敏提交与 `NOW.md` 滞后提示 | 所有会话 |
| `fleet_workspace_memory_read` | 按需只读下钻指定已接管工作区或个人助理（`workspaceId="assistant"`）的 `.memory/`（含 `episodes/`）、`README.md`、`CLAUDE.md`、`AGENTS.md`、`package.json` 安全摘要、`docs/*.md` 或 `git-summary` | 所有会话（严格拒绝未接管项目与路径穿越） |
| `fleet_recall` | 跨已接管项目记忆/文档/专家 Bot/授权历史对话（兼容历史沙箱只读回溯）的统一全文检索（`query`）、纯净会话精读（`sessionId`）、30 天冷启动建档聚合（`bootstrap_digest`，含截断明示）与水位游标增量信号提取（`user_signals_since_cursor`） | 所有会话（未接管项目历史会话报 403，全量自动脱敏） |
| `fleet_assistant_memory_read` | 按需读取个人助理 4 层活记忆（`overview` / `core` / `active` / `people` / `topics` / `artifacts` / `evidence`）或指定专题文档正文 | 所有会话（仅限受控 `.memory/`，严禁读取 `scratch/`） |
| `fleet_assistant_memory_write` | 向个人助理 4 层活记忆写入、更新或取代条目（支持到期日期与新旧取代；改写受保护核心原则需确认） | 所有会话（受保护原则需 `user_confirmed`） |
| `fleet_assistant_memory_forget` | 全链路遗忘指定助理记忆条目：清理正文、移除 SQLite FTS5 索引、写入防复活墓碑并记录脱敏审计条目 | 所有会话 |
| `fleet_workspaces` | 列出全部工作区（接管状态、`.memory/` 启用情况、项目 Bot 与路由名片） | 所有会话 |
| `fleet_workspace_adopt` | 接管或取消接管工作区（自动提取 README 路由名片，不改原目录） | 所有会话（零侵入） |
| `fleet_workspace_memory_init` | 按需开启工作区 `.memory/` 记忆（`preview` / `agents_mode: "pointer"\|"none"` / `scan_project`） | 所有会话（合并 `AGENTS.md` 需 `user_confirmed`） |
| `fleet_workspace_profile_refresh` | 刷新项目路由名片并同步主对话名录与路由缓存 | 所有会话 |
| `fleet_bots` | 列出项目 Bot 与专家 Bot | 所有会话 |
| `fleet_bot_read` | 按需只读查阅 Bot 的 L0 索引地图（省略 `doc`）或目录内指定文档正文（传 `doc`，含防逃逸与敏感文件保护） | 所有会话 |
| `fleet_memory` | 读取或检索 Bot 与工作区 `.memory/` 记忆 | 所有会话 |
| `fleet_memory_teach` | 写入规则/画像/经验/信念（主场直写经验/画像，跨会话一律强制生成待确认提案） | 所有会话（主场直写 / 客场强制提案） |
| `fleet_memory_forget` | 软撤回或遗忘指定记忆条目（可在面板恢复） | 所有会话 |
| `fleet_memory_patch_confirm` / `fleet_memory_patch_reject` | 确认或拒绝待审批的记忆提案 | 所有会话（`confirm` 须经用户确认后调用） |
| `fleet_memory_dream` | 整理工作区 `.memory/` 或整理专家 Bot（跨会话限 `proposals` 提案模式，直接改目录文档仅限自会话） | 工作区：所有会话；Bot：`proposals` 所有会话 / 目录改写仅自会话 |
| `fleet_bot_create` / `fleet_bot_confirm` / `fleet_bot_reject` | 提交创建专家 Bot 提案、确认或拒绝 | 所有会话（`confirm` 须经用户确认后调用） |
| `fleet_bot_ingest_doc` | 将零散文档复制收编进专家目录并登记到 `AGENTS.md`（支持 `SECRET_WARNING` 分级放行） | 所有会话（默认保留原文件，删原文件需 `user_confirmed`） |
| `fleet_pulse` | 采集或读取已接管工作区的 Git 状态快照 | 所有会话 |

---

## 3. HTTP 接口总览（`/api/superagent-fleet/*`，共 55 条）

| 分组 | 方法与路径 | 用途 |
| --- | --- | --- |
| **主控台与跳转** | `GET /status`、`POST /init`、`GET /home`、`POST /launch`、`POST /sessions/preset-model`、`GET /jump-poll`、`POST /advisor`、`GET /router` | 状态检查、首页全景聚合、跳转与局部选模型、空白/草稿会话安全预设模型、一次性跳转轮询、按需 AI 梳理简报 |
| **智能路由与模型档案** | `POST /route-preview`、`GET /model-routing/status`、`POST /model-routing/test` | `minChars` 达标后 750ms 防抖预热路由（支持 `lockedWorkspaceId`/`lockedAssistant`，旧 `lockedSandbox` 自动转发个人助理）、获取宿主 `modelCatalog()` 与路由可用性、测试路由模型连通性与延迟 |
| **初始化与工作区** | `GET /bootstrap/preview`、`POST /bootstrap/confirm`、`POST /bootstrap`、`GET /discovered`、`POST /workspaces/adopt-preview`、`POST /workspaces/adopt`、`POST /workspaces/unadopt`、`POST /workspaces/routing` | 首次路径确认与初始化、工作区发现、接管/取消接管与工作区路由配置更新 |
| **项目记忆与名片** | `POST /workspaces/memory-preview`、`POST /workspaces/memory-init`、`POST /workspaces/profile-refresh`、`POST /workspace/dream` | `.memory/` 预览与开启、从 README 刷新名片、工作区受控 `chore(memory)` 整理 |
| **设置** | `GET /settings`、`POST /settings` | 读写 `defaultHomeScreen`、`routingRules`、`modelRouting`、`assistant`（思考模型 `model`、`recall` 与 `proactivity` 静默整理/免打扰/节拍器/到期提醒开关）、`ignoredWorkspacePaths`、`sensitivePaths` |
| **个人助理 4 层活记忆与后台整理** | `GET /assistant/status`、`GET /assistant/memory`、`POST /assistant/memory/write`、`POST /assistant/memory/forget`、`POST /assistant/recall`、`POST /assistant/dream`、`POST /assistant/prep`（实验性内部接口，暂未在设置页暴露） | 读取助理状态与 `recentDreams`（最近 5 条整理明细）；读写与全链路遗忘 4 层活记忆；调用统一召回引擎；手动触发静默整理（默认遵守双水位增量闸门，传 `ignoreDelta: true` 可强制忽略增量）；实验性预研任务接口 |
| **目录型 Bot 与记忆** | `GET /fleet-bots`、`GET /fleet-bot/read`、`POST /fleet-bots/create`、`POST /fleet-bot/update`、`GET /fleet-bot/memory`、`GET /fleet-bot/context`、`POST /fleet-bot/memory/{add,revoke,unrevoke,update,delete}` | Bot CRUD、L0/单文档按需只读、名片更新、记忆只读预览、条目增删改与撤回/恢复 |
| **提案、整理与文档收编** | `GET /fleet-bot/memory-patches`、`POST /fleet-bot/memory-patch/{apply,reject}`、`POST /fleet-bot/dream`、`POST /fleet-bot/ingest` | 记忆提案审批、专家目录记忆整理、零散 Markdown 文档收编 |
| **Bot 直聊与建 Bot 提案** | `GET /fleet-bot/chat`、`POST /fleet-bot/chat/ensure`、`GET /fleet-bot/create-proposals`、`POST /fleet-bot/create/{confirm,reject}` | 打开专家或项目直聊会话、建 Bot 提案确认与拒绝 |
| **Git 状态快照** | `GET /pulse`、`POST /pulse/refresh` | 读取与按需刷新已接管工作区的 Git 未提交改动快照 |

---

## 4. 存储与控制目录布局

| 路径 | 职责 |
| --- | --- |
| `~/superagent-fleet/` | Fleet 主工作区与控制目录（`settings.json`、`AGENTS.md`、`bots/`、`routing/`、`backups/`、`pulse/`、`.fleet/`） |
| `~/superagent-fleet/.fleet/assistant-state.json` | 个人助理双水位状态（`lastProcessedSessionAt`、`lastProcessedMemoryMtimeMs`、`lastPulseFingerprint`、`lastDreamAt/Status/Summary`、`recentDreams` 最近 5 条整理明细、`latestStaleNotes` 最新待对账快照、`lastNudgeAt`、`nudgedSignalFingerprints` 7 天指纹去重、`lastCadenceAt`、`blindspotCandidates`） |
| `~/superagent-fleet/.fleet/recall-index.sqlite` | 零外部依赖 `node:sqlite` FTS5 派生全文检索缓存（可随时删重建） |
| `~/superagent-fleet/.fleet/session-bot-grants.json` | 会话级 `@Bot` 授权表（用于跨会话保守提案写回鉴权） |
| `~/superagent-fleet/routing/route-log.jsonl` | 智能路由决策与用户改选纠偏日志（自动保留最新 500–1000 条） |
| `~/superagent-fleet/global-memory/assistant/` | 个人助理独立主场工作区（`AGENTS.md` v4 + 4 层活记忆 `.memory/{core.md,active.md,people/,topics/,artifacts/,evidence/YYYY-MM.md}` + 隔离临时区 `scratch/`，旧 4 文件自动无损迁移） |
| `~/superagent-fleet/global-memory/experts/` | 跨项目专家 Bot 知识目录（`AGENTS.md` 索引 + 专题 `.md` + `archive/`） |
| `<项目>/.memory/` | 按需启用的项目记忆目录（`PROTOCOL.md`、`NOW.md`、`architecture.md`、`decisions.md`、`pitfalls.md`、`timeline.md`、`episodes/`、`local/`） |

---

## 5. 插件包核心架构（`v0.13.0`，源码维护者视角）

| 文件 | 职责 |
| --- | --- |
| `index.js` | 宿主入口：装配服务（含惰性 `getLlm`）、`agent/pre-step` `@Bot` 与用户活跃度/助理简报刷新拦截、`agent/created` 空白会话预设模型、后台静默整理定时器（`.unref()` 卸载清理）、HTTP 路由、命令、24 工具与 `fleet-router-directory` / `fleet-assistant-briefing` 注入 |
| `host/assistant-memory.js` | 个人助理 4 层活记忆引擎：`core.md` / `active.md` / `{people,topics,artifacts}/` / `evidence/YYYY-MM.md` 读写、旧 4 文件无损迁移与回退读、核心原则保护、新旧取代、到期字段、`AssistantForgottenStore` 遗忘墓碑拦截与 `<= 2400` 字符瘦身首轮底牌 |
| `host/assistant-dreamer.js` | 后台静默整理与异步预研引擎：`isWithinQuietHours`、`sliceEpisodeForDream`（双段式 `≤ 2KB` 抽金切片）、`computePulseFingerprint`、`parseDreamJsonOutput`、`detectHardNudgeSignals`（仅盯 `active.md` 真实期限）、`isCadenceDue`、`parsePendingPrepItems`、`AssistantDreamer`（0-Token 双水位闸门 + `prepareCall` 静默提纯 + 严格分级写权限 + `approval/policy: 'never'` 异步跑腿） |
| `host/recall-index.js` | 统一跨源情景回忆引擎：`FleetRecallIndex`（`ctx.sessionQuery` 冷读 + 懒加载 `node:sqlite` FTS5 CJK Bigram/`LIKE` 兜底、去重已迁移旧文件与遗忘清理、`search` / `buildBootstrapDigest` / `buildUserSignalsSinceCursor` / `collectMemoryDeltasSinceCursor`） |
| `host/bot-mentions.js` | `@Bot` 召唤协议：`formatBotMention`、`parseBotMentions`、`SessionBotGrantStore` 与 `createBotPreStepHandler` |
| `host/llm-router.js` | 快速模型路由引擎：`resolveLlm`、`callRouterModel`、`buildRouterSystemPrompt`（二元路由：具体项目 vs 个人助理）、`parseRouterOutput`、`RouteCache`（LRU/TTL/single-flight）、`RouteLog`（纠偏日志） |
| `host/service.js` | 核心服务：`bootstrap`、无改动 `adoptWorkspace`、`resolveSmartRoute`、`routeIntent`、`launchSession`（个人助理 `auto` 模型档案自动选型 + 干净新窗口）、`presetBlankSessionModel`、`getAssistantStatus`、`read/write/forgetAssistantMemory`、`recallAssistantMemory`、`runAssistantDream`、`runAssistantInboxPrep`、`settings` |
| `host/sessions.js` | 会话适配器：兼容 DSH `0.3.0`（`ctx.modelController.catalog()`、`list({}, signal)`）与 `0.2.2`、`listSessionsForRecall`、`readSessionTurns`、会话局部 `selectModel()` 与无值守 `setApprovalPolicy(sessionId, 'never'\|'ask')` |
| `host/service-memory.js` | 目录型 Bot CRUD、`readFleetBotDoc`、L0 轻指针组装、文档收编、记忆提案（含跨会话 `forceProposal` 保守模式）与整理 |
| `host/service-pulse.js` | `panelHome` 全景聚合、`generateSmartBriefing` AI 简报（含降级）与 `pulseRefresh` Git 状态采集 |
| `host/service-shared.js` | 错误类型、原子写、运行时阻塞提问提取、全局辅助函数 |
| `host/workspace-memory.js` | `.memory/PROTOCOL.md`、引导指针、`renderBotL0Pointer`、`readBotDirectoryDoc`、`.memory/NOW.md` 摘要解析与 `chore(memory)` 整理 |
| `host/home.js` / `templates.js` | `FleetHome`（`settings.json`、`assistant-state.json`、`AGENTS.md` v16、助理规则 v4）、默认模板骨架 |
| `host/routes.js` / `commands.js` / `tools.js` | `/api/superagent-fleet/*` 55 条路由、2 条斜杠命令、24 个模型工具 |
| `client.js` + `locale/{zh,en}.json` | 单文件无构建前端面板（二元 `OmniLauncher`、模型档案画廊、个人助理思考模型与后台静默整理设置、最近 5 条整理明细回看、`@` 置顶级联菜单、`conversation.hero.options` 空白页徽标与三处严格对齐词典） |

### 架构约束
- 零第三方运行时依赖；`engines.dsh >= 0.2.2-rc.5`（兼容 `0.2.2-rc.5` 与 `0.3.0-rc.x`）。
- `package/client.js` 仅使用白名单 `--dsw-*` CSS 变量与原生 `--dsh-frame-leading-clearance`。
- 后台静默整理严格分级写权限：绝不直改 `core.md` 或任何业务仓文件，且严禁索引或读取 `scratch/`；异步预研会话强制写入 `approval/policy: 'never'` 防挂起。

---

## 6. 常见问题排查

| 现象 | 原因与处理 |
| --- | --- |
| 想恢复 DSH 原生空白页为默认首屏？ | 进入 Fleet「**设置**」，关闭「打开 DSH 时默认显示 Fleet 主控台」（`defaultHomeScreen: false`）。 |
| 开启后台静默整理后，为什么没有每天生成新会话？ | 这是刻意设计：后台静默整理直调 `prepareCall` 只更新 `evidence/`、`active.md` 灵感池与 `latestStaleNotes`，**0 会话垃圾**；仅在 `active.md` 中存在临近或到期的真实期限事项，或开启周/日节拍器时才会新建未读会话。可在设置页点击「查看记录」回看最近 5 条整理明细，或点击「立即静默整理」（无新变更时 0 消耗跳过）。 |
| 发射台为什么总显示某个固定模型或不跟 DSH 上一次的模型走？ | 可在「**设置 → 智能路由与模型**」调整 **Fleet 兜底默认模型**，并在下方**模型档案画廊**中启用/绑定所需档案。 |
| 在某项目对话想快速回到主控台？ | 点会话顶栏右侧的 **`[🏠 Fleet]`** 按钮（有其他待确认或未读会话时会显示数字角标）；空白会话同样在 hero 栏提供 `[🏠 Fleet]` 与 `🧭 个人助理` 徽标。 |
| 改了 `README.md` 或 `.memory/NOW.md` 后智能路由没识别到新描述？ | 在「**Bot 中心**」找到对应项目点「**从 README 刷新**」，或在对话中调用 `fleet_workspace_profile_refresh`。 |

---

## 7. 开发与测试命令

> 插件代码在 `package/`，无第三方运行时依赖；`package/client.js` 为单文件无构建，词典键位须与 `package/locale/{zh,en}.json` 保持同步。Node 24 下务必进入 `package/` 目录执行 `npm test`（不要直接向 `node --test` 传裸目录名）。

```bash
# 1. 插件单元与集成测试（当前 150 项）
cd package && npm test

# 2. DSH 底层接口回归探针（当前 29 项，含 J2.2 无值守 approval/policy='never' 探针）
node --test spikes/assistant-bg/unattended-approval.test.mjs spikes/registry/registry.test.mjs spikes/projection/*.test.mjs spikes/session/session-api.test.mjs

# 3. 打包静态契约与无依赖宿主冒烟
node spikes/bundle/static-check.mjs
node spikes/bundle/host-smoke.mjs

# 4. 验证跨工具 Skill 包与条件 Hook（只读干跑）
node skills/superagent-fleet-memory/install.mjs --dry-run
echo '{"cwd":"/tmp"}' | node skills/superagent-fleet-memory/hooks/check-memory.mjs
```
