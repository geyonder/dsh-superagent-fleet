# 命令、工具、接口与开发手册

本文汇总 Superagent Fleet 的斜杠命令、21 个模型工具、49 条 HTTP 接口、控制目录存储结构、插件包核心架构、常见问题排查以及本地测试命令。

---

## 1. 斜杠命令（2 条）

| 命令 | 用途 |
| --- | --- |
| `/fleet-init` | 显式初始化控制目录骨架 |
| `/fleet-status` | 只读查看控制目录状态、Bot 列表与当前设置 |

---

## 2. 模型工具（21 个）

| 工具 | 职责 | 调用权限 |
| --- | --- | --- |
| `fleet_jump` | 打开目标工作区、`global-memory/assistant/` 个人助理（`use_assistant: true`）或 `fleet-sandbox` 原生会话（支持 `workspaceId` / `text` / `use_sandbox` / `use_assistant` / `bot_ids` / `profile_id` / `tier` / `draft_only`） | 所有会话（仅在用户明确要求切换时调用） |
| `fleet_panorama` | 只读获取活跃与近期会话、已接管项目 `.memory/NOW.md` 主线与建议；传 `include_git_recent: true` 时附带各项目最近 3 条脱敏提交与 `NOW.md` 滞后提示 | 所有会话 |
| `fleet_workspace_memory_read` | 按需只读下钻指定已接管工作区或个人助理（`workspaceId="assistant"`）的 `.memory/`（含 `episodes/`）、`README.md`、`CLAUDE.md`、`AGENTS.md`、`package.json` 安全摘要、`docs/*.md` 或 `git-summary` | 所有会话（严格拒绝未接管项目与路径穿越） |
| `fleet_recall` | 跨已接管项目记忆/文档/专家 Bot/授权历史对话（含沙箱）的统一全文检索（`query`）、纯净会话精读（`sessionId`）、30 天冷启动建档聚合（`bootstrap_digest`）与水位游标增量信号提取（`user_signals_since_cursor`） | 所有会话（未接管项目历史会话报 403，全量自动脱敏） |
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

## 3. HTTP 接口总览（`/api/superagent-fleet/*`，共 47 条）

| 分组 | 方法与路径 | 用途 |
| --- | --- | --- |
| **主控台与跳转** | `GET /status`、`POST /init`、`GET /home`、`POST /launch`、`POST /sessions/preset-model`、`GET /jump-poll`、`POST /advisor`、`GET /router` | 状态检查、首页全景聚合、跳转与局部选模型、空白/草稿会话安全预设模型、一次性跳转轮询、按需 AI 梳理简报 |
| **智能路由与模型档案** | `POST /route-preview`、`GET /model-routing/status`、`POST /model-routing/test` | `minChars` 达标后 750ms 防抖预热路由（支持 `lockedWorkspaceId`/`lockedSandbox`/`lockedAssistant`）、获取宿主 `modelCatalog()` 与路由可用性、测试路由模型连通性与延迟 |
| **初始化与工作区** | `GET /bootstrap/preview`、`POST /bootstrap/confirm`、`POST /bootstrap`、`GET /discovered`、`POST /workspaces/adopt-preview`、`POST /workspaces/adopt`、`POST /workspaces/unadopt` | 首次路径确认与初始化、工作区发现、接管与取消接管 |
| **项目记忆与名片** | `POST /workspaces/memory-preview`、`POST /workspaces/memory-init`、`POST /workspaces/profile-refresh`、`POST /workspace/dream` | `.memory/` 预览与开启、从 README 刷新名片、工作区受控 `chore(memory)` 整理 |
| **设置** | `GET /settings`、`POST /settings` | 读写 `defaultHomeScreen`、`routingRules`、`modelRouting`（含 `routerEnabled`、`routerModel`、`minChars`、`tieringEnabled`、`defaultModel`、`profiles`、`workspaceModels`、`workspaceRouting`，兼容旧 `tiers`/`workspaceTiers`）、`assistant`（思考模型 `model`、`recall.includeSandbox` 与 `proactivity` 预留槽）、`ignoredWorkspacePaths`、`sensitivePaths` |
| **个人助理召回** | `GET /assistant/status`、`POST /assistant/recall` | 读取助理冷启动/水位线状态并调用统一召回引擎（`search` / `read_session` / `bootstrap_digest` / `user_signals_since_cursor`） |
| **目录型 Bot 与记忆** | `GET /fleet-bots`、`GET /fleet-bot/read`、`POST /fleet-bots/create`、`POST /fleet-bot/update`、`GET /fleet-bot/memory`、`GET /fleet-bot/context`、`POST /fleet-bot/memory/{add,revoke,unrevoke,update,delete}` | Bot CRUD、L0/单文档按需只读、名片更新、记忆只读预览、条目增删改与撤回/恢复 |
| **提案、整理与文档收编** | `GET /fleet-bot/memory-patches`、`POST /fleet-bot/memory-patch/{apply,reject}`、`POST /fleet-bot/dream`、`POST /fleet-bot/ingest` | 记忆提案审批、专家目录记忆整理、零散 Markdown 文档收编 |
| **Bot 直聊与建 Bot 提案** | `GET /fleet-bot/chat`、`POST /fleet-bot/chat/ensure`、`GET /fleet-bot/create-proposals`、`POST /fleet-bot/create/{confirm,reject}` | 打开专家或项目直聊会话、建 Bot 提案确认与拒绝 |
| **Git 状态快照** | `GET /pulse`、`POST /pulse/refresh` | 读取与按需刷新已接管工作区的 Git 未提交改动快照 |

---

## 4. 存储与控制目录布局

| 路径 | 职责 |
| --- | --- |
| `~/superagent-fleet/` | Fleet 主工作区与控制目录（`settings.json`、`AGENTS.md`、`bots/`、`routing/`、`backups/`、`pulse/`、`.fleet/`） |
| `~/superagent-fleet/.fleet/session-bot-grants.json` | 会话级 `@Bot` 授权表（记录各会话被用户显式召唤过的 Bot，用于保守提案写回鉴权） |
| `~/superagent-fleet/routing/route-log.jsonl` | 智能路由决策与用户改选纠偏日志（自动保留最新 500–1000 条） |
| `~/superagent-fleet/global-memory/assistant/` | 个人助理专属主场工作区（`AGENTS.md` v2 行为规则 + 4+1 人本位记忆 `.memory/{profile,focus,preferences,inbox}.md` + `journal/YYYY-MM.md`） |
| `~/superagent-fleet/.fleet/` | 运行时缓存（`assistant-state.json` 全局记忆水位游标、`recall-index.sqlite` FTS5 派生缓存、`session-bot-grants.json`、`routing/route-log.jsonl`） |
| `~/superagent-fleet/global-memory/experts/` | 跨项目专家 Bot 知识目录（`AGENTS.md` 索引 + 专题 `.md` + `archive/`） |
| `~/superagent-fleet/sandbox` | 默认统一沙箱工作区（`fleet-sandbox`） |
| `<项目>/.memory/` | 按需启用的项目记忆目录（`PROTOCOL.md`、`NOW.md`、`architecture.md`、`decisions.md`、`pitfalls.md`、`timeline.md`、`episodes/`、`local/`） |

---

## 5. 插件包核心架构（v0.10.0，源码维护者视角）

- **默认首屏统一主控台**：客户端启动自动调用 `layout.selectPanel('superagent-fleet')`（设置页 `defaultHomeScreen` 可关）；顶部按 `--dsh-frame-leading-clearance` 避让桌面端窗口控件与侧栏按钮。
- **高智能个人助理主场（`global-memory/assistant/`，`v0.10.0` → `v0.11.0`）**：物理隔离控制根目录 `.fleet/`，自动在 `workspaceRegistry` 登记并在普通项目列表隐藏；支持独立的 `settings.assistant.model`（自动推荐优先 `deep` / 绑定档案 / 指定模型 / 跟随 DSH），首轮 0ms 注入高密度 `fleet-assistant-briefing`（剔除主控台跳转指令）并支持 `fleet_recall` 跨库/跨会话召回、`4+1` 防盲从人本位记忆（「清醒北极星 / 协作习惯与兴趣雷达 / 盲区镜鉴与诤友协议」）及直通宿主联网、浏览器与官方连接器；空点 `🧭 个人助理` 默认续聊、`🧭 找助理盘点` 带草稿进框。
- **解耦式智能路由、可扩展模型档案与四级优先级选模型（`routeIntent` / `launchSession`）**：
  - **即时名称直配 + 独立 `routerModel`**：纯导航（「去 dsh」）0ms 打开空白对话；其余输入达 `minChars`（默认 6）停手 750ms 后由 `routerModel`（留空则复用 DSH 默认模型）经 `llm.prepareCall` 判断目标工作区与匹配模型档案，低置信度或不可用时平滑进沙箱兜底。手动锁定工作区/沙箱时自动切换为纯模型档案路由（不带工作区名录）。
  - **可扩展模型档案（`profiles`）与 Fleet 全局兜底默认（`defaultModel`）**：默认提供 4 个核心档案（`quick`/`standard`/`deep`/`writing`），设置页画廊支持 14 项预填模板与自由新建，数据结构预留 `fallbacks: []`（兼容旧 `tiers`/`workspaceTiers` 无损迁移）。选型按确定性四级优先级链：`发射台手选 > 工作区固定（档案/具体模型） > 智能档案匹配 > Fleet 兜底默认 > 跟随 DSH 默认`。通过 `ctx.agents.get(sessionId).model.select()` 只写目标会话，不改写全局默认模型。
  - **空白会话与带草稿进框预设默认模型（`v0.9.1`）**：Host 监听 `agent/created` 按 `cwd` 识别目标工作区/沙箱，为尚无模型记录的空白会话自动局部写入「工作区固定 > Fleet 兜底默认」模型；从发射台、全景待办或 `fleet_jump` 带草稿切入工作区时，`navigateToWorkspaceBlank` 通过 `uiWorkspace.connectWorkspace` + `POST /sessions/preset-model` 同步刷新复用空白会话的模型（若用户在空白页手动改过模型且未传 `force: true`，绝不覆盖）。
- **上下文隔离与 `@Bot` 按需召唤**：自动路由绝不往目标会话灌注项目 Bot 记忆；当用户在发射台或原生输入框主动 `@Bot`（项目 Bot 与专家 Bot 平权召唤）时，客户端仅发规范标记 `@[名称](fleet-bot:<id>)`，Host `agent/pre-step` 还原纯净 `@名称` 气泡并在折叠 `ContextMessageNode` 注入极轻 L0 轻指针，配合 `fleet_bot_read` 按需读取与跨会话保守记忆提案写回。
- **会话顶栏与跳转桥（`FleetSessionHeaderUtilities` / `FleetSessionBridgeDock`）**：支持一键返回主台、6 秒去向提示条及 `/jump-poll` 自动跳屏。
- **项目 `.memory/NOW.md` 全景与 AI 简报**：零 Token 聚合待确认会话、Git 未提交改动、`.memory/NOW.md` 主线与待办；支持一键触发内部会话生成 JSON 智能简报（失败自动退回 `deterministic` 摘要）。

### 源码目录结构（`package/`）

| 文件 | 职责 |
| --- | --- |
| `index.js` | 宿主入口：装配服务（含惰性 `getLlm`）、`agent/pre-step` `@Bot` 与助理上下文刷新拦截、`agent/created` 空白会话预设模型、HTTP 路由、命令、21 个模型工具与 `fleet-router-directory` / `fleet-assistant-briefing` `systemPrompt` 注入 |
| `host/recall-index.js` | 统一跨源情景回忆引擎：基于 `ctx.sessionQuery` 冷读 + 懒加载 `node:sqlite` FTS5（CJK Bigram + `LIKE` 兜底）与 `.fleet/assistant-state.json` 水位游标 |
| `host/bot-mentions.js` | `@Bot` 召唤协议：`formatBotMention`、`parseBotMentions`、`SessionBotGrantStore` 与 `createBotPreStepHandler` |
| `host/llm-router.js` | 快速模型路由引擎：`resolveLlm`、`callRouterModel`、`buildRouterSystemPrompt`、`parseRouterOutput`、`RouteCache`（LRU/TTL/single-flight）、`RouteLog`（纠偏日志） |
| `host/service.js` | 核心服务：`bootstrap`、无改动 `adoptWorkspace`、`resolveSmartRoute`（名称直配）、`routeIntent`、`launchSession`（统一 `botIds` 召唤）、`consumePendingJump`、`settings` |
| `host/sessions.js` | 会话适配器：含 `modelCatalog()` 与会话局部 `selectModel()`（不修改全局默认） |
| `host/service-memory.js` | 目录型 Bot CRUD、`readFleetBotDoc`、L0 轻指针组装、文档收编、记忆提案（含跨会话 `forceProposal` 保守模式）与整理 |
| `host/service-pulse.js` | `panelHome` 全景聚合、`generateSmartBriefing` AI 简报（含降级）与 `pulseRefresh` Git 状态采集 |
| `host/service-shared.js` | 错误类型、原子写、运行时阻塞提问提取、全局辅助函数 |
| `host/workspace-memory.js` | `.memory/PROTOCOL.md`、引导指针、`renderBotL0Pointer`、`readBotDirectoryDoc`（防逃逸/拦截敏感文件）、`.memory/NOW.md` 摘要解析与 `chore(memory)` 整理 |
| `host/home.js` / `templates.js` | `FleetHome`（`settings.json` 含 `routingRules`/`modelRouting`、`AGENTS.md` v15、Bot 目录）、默认模板骨架 |
| `host/routes.js` / `commands.js` / `tools.js` | `/api/superagent-fleet/*` 47 条路由（含 `/sessions/preset-model`、`/fleet-bot/read`）、`fleet-init`/`fleet-status`、19 个模型工具（含 `fleet_bot_read`） |
| `client.js` + `locale/{zh,en}.json` | 单文件无构建前端面板（`OmniLauncher`、`@` 置顶级联+筛选 `buildBotTriggerSource`、各视图与三处同键同值词典） |

### 架构约束

- 零运行时依赖；`engines.dsh >= 0.2.2-rc.5`。
- `package/client.js` 仅使用白名单 `--dsw-*` CSS 变量与原生 `--dsh-frame-leading-clearance`。
- 密钥与权限边界：仅主工作区会话可调用 `fleet_jump` 与工作区管理写工具；项目工程记忆与名片硬拦截密钥。

---

## 6. 常见问题排查

| 现象 | 原因与处理 |
| --- | --- |
| 想恢复 DSH 原生空白页为默认首屏？ | 进入 Fleet「**设置**」，关闭「打开 DSH 时默认显示 Fleet 主控台」（`defaultHomeScreen: false`）。 |
| 发射台为什么总显示某个固定模型或不跟 DSH 上一次的模型走？ | 可在「**设置 → 智能路由与模型**」调整 **Fleet 兜底默认模型**（锁成常用档案或具体模型，或显式切回「跟随 DSH 默认」），并在下方**模型档案画廊**中启用/绑定所需档案。 |
| 发射台提示「路由模型不可用」或一直退回手动点胶囊？ | 到「**设置 → 智能路由与模型**」确认已打开快速模型路由，并点「**测试路由模型**」检查连通性；若宿主未暴露 `llm` 服务，系统会自动退回名称匹配或手动选择。 |
| 为什么在空白会话点「新建对话」后，顶部还是没有自动套用某工作区模型？ | 请确认已在「**设置 → 智能路由与模型**」设置 **Fleet 兜底默认模型** 或在该工作区配置中绑定了固定模型/档案；若你在同一个空白页里之前手动切换过模型，为尊重你的手工选择，自动刷新不会覆盖（从发射台明确指定模型跳入时除外）。 |
| 在某项目对话想快速回到主控台？ | 点会话顶栏右侧的 **`[🏠 Fleet]`** 按钮（有其他待确认或未读会话时会显示数字角标）；刚通过智能路由进入的前 6 秒也可点上方提示条里的「**回主台重选**」。 |
| 改了 `README.md` 后智能路由没识别到新描述？ | 在「**Bot 中心**」找到对应项目点「**从 README 刷新**」，或在对话中调用 `fleet_workspace_profile_refresh`。 |
| 点「✨ AI 梳理全貌」显示「实时规则摘要」而非 AI 简报？ | 说明当前无可用大模型或生成超时，系统自动回退为本地规则汇总。 |

---

## 7. 开发与测试命令

> 插件代码在 `package/`，无第三方运行时依赖；`package/client.js` 为单文件无构建，词典键位须与 `package/locale/{zh,en}.json` 保持同步。Node 24 下务必进入 `package/` 目录执行 `npm test`（不要直接向 `node --test` 传裸目录名）。

```bash
# 1. 插件单元与集成测试
cd package && npm test

# 2. DSH 底层接口回归与打包冒烟检查
node --test spikes/registry/registry.test.mjs spikes/projection/*.test.mjs spikes/session/session-api.test.mjs
node spikes/bundle/static-check.mjs
node spikes/bundle/host-smoke.mjs

# 3. 验证跨工具 Skill 包与条件 Hook（只读干跑）
node skills/workspace-memory/install.mjs --dry-run
echo '{"cwd":"/tmp"}' | node skills/workspace-memory/hooks/check-memory.mjs
```
