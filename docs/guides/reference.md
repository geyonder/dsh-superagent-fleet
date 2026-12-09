# 命令、工具、接口与开发手册

本文汇总 Superagent Fleet 的斜杠命令、22 个模型工具、63 条 HTTP 接口、本地 MCP 服务（`fleet-brain-mcp`）、控制目录存储结构、插件包核心架构、常见问题排查以及本地测试命令。

---

## 1. 斜杠命令（2 条）

| 命令 | 用途 |
| --- | --- |
| `/fleet-init` | 显式初始化控制目录骨架 |
| `/fleet-status` | 只读查看控制目录状态、Bot 列表与当前设置 |

---

## 2. 模型工具（22 个）

| 工具 | 职责 | 调用权限 |
| --- | --- | --- |
| `fleet_jump` | 打开目标工作区或 `fleet-sandbox` 原生会话（支持 `workspaceId` / `text` / `use_sandbox` / `bot_ids`（兼容 `expert_bot_ids`） / `tier`（`fast`/`standard`/`deep`） / `draft_only`） | 所有会话（仅在用户明确要求切换时调用） |
| `fleet_panorama` | 只读获取活跃与近期会话、已接管项目 `.memory/NOW.md` 主线与建议 | 所有会话 |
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
| `fleet_git_inspect` | 纯只读 Git 查询（锁死 `status` / `log` / `diff`，含路径安全防护） | 所有会话（Scout 首选） |
| `fleet_scout_report` | 提交结构化先遣探路呈批卡（含备选方案与风险）并调用 `concludeTurn()` 停机等批 | 仅 Scout 会话可见（`when`） |
| `fleet_me_read` | 只读获取 `global-memory/ME.md` 主理人活画像与待审品味提案 | 所有会话 |

---

## 3. HTTP 接口总览（`/api/superagent-fleet/*`，共 63 条）

| 分组 | 方法与路径 | 用途 |
| --- | --- | --- |
| **主控台与跳转** | `GET /status`、`POST /init`、`GET /home`、`POST /launch`、`GET /jump-poll`、`POST /advisor`、`GET /router` | 状态检查、首页全景聚合、跳转与局部选模型、一次性跳转轮询、按需 AI 梳理简报 |
| **智能路由与模型分档** | `POST /route-preview`、`GET /model-routing/status`、`POST /model-routing/test` | 450ms 快速模型路由预览、获取宿主 `modelCatalog()` 与路由可用性、测试路由模型连通性与延迟 |
| **初始化与工作区** | `GET /bootstrap/preview`、`POST /bootstrap/confirm`、`POST /bootstrap`、`GET /discovered`、`POST /workspaces/adopt-preview`、`POST /workspaces/adopt`、`POST /workspaces/unadopt` | 首次路径确认与初始化、工作区发现、接管与取消接管 |
| **项目记忆与名片** | `POST /workspaces/memory-preview`、`POST /workspaces/memory-init`、`POST /workspaces/profile-refresh`、`POST /workspace/dream` | `.memory/` 预览与开启、从 README 刷新名片、工作区受控 `chore(memory)` 整理 |
| **设置** | `GET /settings`、`POST /settings` | 读写 `defaultHomeScreen`、`routingRules`、`modelRouting`（含 `routerEnabled`、`routerModel`、`tieringEnabled`、`tiers`、`workspaceTiers`）、`ignoredWorkspacePaths`、`sensitivePaths` |
| **目录型 Bot 与记忆** | `GET /fleet-bots`、`GET /fleet-bot/read`、`POST /fleet-bots/create`、`POST /fleet-bot/update`、`GET /fleet-bot/memory`、`GET /fleet-bot/context`、`POST /fleet-bot/memory/{add,revoke,unrevoke,update,delete}` | Bot CRUD、L0/单文档按需只读、名片更新、记忆只读预览、条目增删改与撤回/恢复 |
| **提案、整理与文档收编** | `GET /fleet-bot/memory-patches`、`POST /fleet-bot/memory-patch/{apply,reject}`、`POST /fleet-bot/dream`、`POST /fleet-bot/ingest` | 记忆提案审批、专家目录记忆整理、零散 Markdown 文档收编 |
| **Bot 直聊与建 Bot 提案** | `GET /fleet-bot/chat`、`POST /fleet-bot/chat/ensure`、`GET /fleet-bot/create-proposals`、`POST /fleet-bot/create/{confirm,reject}` | 打开专家或项目直聊会话、建 Bot 提案确认与拒绝 |
| **Git 状态快照** | `GET /pulse`、`POST /pulse/refresh` | 读取与按需刷新已接管工作区的 Git 未提交改动快照 |
| **先遣探路与完工接力** | `GET /scouts`、`POST /scouts/{approve,dismiss}`、`GET /relays`、`POST /relays/{undo,apply-now,dismiss}` | 先遣只读探路呈批与原会话转正、完工自动刷新 `NOW.md` 撤回/确认/关闭 |
| **参谋信号、ME 画像与 Brain** | `GET /chief/signals`、`POST /chief/signals/dismiss`、`GET/POST /me`、`POST /me/observe`、`GET /me/proposals`、`POST /me/proposals/{apply,reject}`、`GET /brain/status`、`POST /brain/{reindex,search}` | 4 类零 Token 信号、白盒 `ME.md` 与品味提案审批、SQLite FTS5/可选 `qmd` 索引检索 |

---

## 4. 存储与控制目录布局

| 路径 | 职责 |
| --- | --- |
| `~/superagent-fleet/` | Fleet 主工作区与控制目录（`settings.json`、`AGENTS.md`、`bots/`、`routing/`、`backups/`、`pulse/`、`.fleet/`） |
| `~/superagent-fleet/.fleet/session-bot-grants.json` | 会话级 `@Bot` 授权表（记录各会话被用户显式召唤过的 Bot，用于保守提案写回鉴权） |
| `~/superagent-fleet/routing/route-log.jsonl` | 智能路由决策与用户改选纠偏日志（自动保留最新 500–1000 条） |
| `~/superagent-fleet/global-memory/experts/` | 跨项目专家 Bot 知识目录（`AGENTS.md` 索引 + 专题 `.md` + `archive/`） |
| `~/superagent-fleet/sandbox` | 默认统一沙箱工作区（`fleet-sandbox`） |
| `<项目>/.memory/` | 按需启用的项目记忆目录（`PROTOCOL.md`、`NOW.md`、`architecture.md`、`decisions.md`、`pitfalls.md`、`timeline.md`、`episodes/`、`local/`） |

---

## 5. 插件包核心架构（v0.8.0，源码维护者视角）

- **默认首屏统一主控台**：客户端启动自动调用 `layout.selectPanel('superagent-fleet')`（设置页 `defaultHomeScreen` 可关）；顶部按 `--dsh-frame-leading-clearance` 避让桌面端窗口控件与侧栏按钮。
- **两层路由与可选三档局部选模型（`routeIntent` / `launchSession`）**：
  - **即时名称直配 + 独立 `routerModel`**：纯导航（「去 dsh」）0ms 打开空白对话；其余输入在停手 450ms 后由 `routerModel`（留空则复用 DSH 默认模型）经 `llm.prepareCall` 判断目标工作区与建议档位，置信度 `< 0.5` 返回候选，不可用时安全降级。
  - **可选三档模型映射（`tieringEnabled`）与局部生效**：默认关闭以保持零配置体验；开启后可为 `fast` / `standard` / `deep` 从 `modelCatalog()` 选择模型与推理强度，并在「高级路由偏好」配置 `routingRules` 与 `workspaceTiers`；优先级 `显式 tier > workspaceTiers > 路由建议`。通过 `ctx.agents.get(sessionId).model.select()` 只写目标会话，不改写全局默认模型。
  - **已知限制**：纯导航（`mode: 'blank'`）与「带草稿进输入框」（`draftOnly: true`）不提前创建后端会话，因此无法提前绑定模型档位（返回 `tier: null`）；`tieringEnabled: false` 时 `OmniLauncher` 隐藏档位按钮并返回 `tier: null`。
- **上下文隔离与 `@Bot` 按需召唤**：自动路由绝不往目标会话灌注项目 Bot 记忆；当用户在发射台或原生输入框主动 `@Bot`（项目 Bot 与专家 Bot 平权召唤）时，客户端仅发规范标记 `@[名称](fleet-bot:<id>)`，Host `agent/pre-step` 还原纯净 `@名称` 气泡并在折叠 `ContextMessageNode` 注入极轻 L0 轻指针，配合 `fleet_bot_read` 按需读取与跨会话保守记忆提案写回。
- **会话顶栏与跳转桥（`FleetSessionHeaderUtilities` / `FleetSessionBridgeDock`）**：支持一键返回主台、6 秒去向提示条及 `/jump-poll` 自动跳屏。
- **项目 `.memory/NOW.md` 全景与 AI 简报**：零 Token 聚合待确认会话、Git 未提交改动、`.memory/NOW.md` 主线与待办；支持一键触发内部会话生成 JSON 智能简报（失败自动退回 `deterministic` 摘要）。

### 源码目录结构（`package/`）

| 文件 | 职责 |
| --- | --- |
| `index.js` | 宿主入口：装配服务（含惰性 `getLlm`）、`agent/pre-step` `@Bot` 拦截、`tools/pre-execute` Scout 只读守卫、统一 `agent/status` 监听、HTTP 路由、命令、22 个模型工具与 `[Fleet 路由名录]`/`ME.md` `systemPrompt` 注入 |
| `host/scout.js` | 先遣只读探路：`ScoutManager`、精确白名单守卫、`runFleetGitInspect` 与热上下文转正 Prompt |
| `host/relay.js` | 完工自动接力：`RelayManager`（20s 防抖、`(sessionId, seq)` 去重、密钥/60 行/防幻觉/乐观并发保护与一键撤回） |
| `host/chief-signals.js` | 4 类零 Token 参谋信号探测器与 `ChiefSignalDismissStore`（7 天 TTL） |
| `host/commander-observer.js` | `ME.md`（<=60 行）白盒读写备份、`MeProposalStore` 与纠偏/原片/跨仓踩坑升维观察器 |
| `host/brain-index.js` | Node 24 `node:sqlite` FTS5 派生全文索引与可选 `qmd` 只读适配器 |
| `mcp/fleet-brain-server.mjs` | 零依赖本地 stdio MCP Server（`bin: fleet-brain-mcp`）：`fleet_brain_{context,search,read_doc,propose_memory}` |
| `host/bot-mentions.js` | `@Bot` 召唤协议：`formatBotMention`、`parseBotMentions`、`SessionBotGrantStore` 与 `createBotPreStepHandler` |
| `host/llm-router.js` | 快速模型路由引擎与 `callSimpleLlm`：`resolveLlm`、`callRouterModel`、`buildRouterSystemPrompt`、`parseRouterOutput`、`RouteCache`、`RouteLog` |
| `host/service.js` | 核心服务：`bootstrap`、无改动 `adoptWorkspace`、`resolveSmartRoute`、`routeIntent`、`launchSession`、Scout/Relay/Chief/ME/Brain 控制方法、`settings` |
| `host/sessions.js` | 会话适配器：含 `modelCatalog()` 与会话局部 `selectModel()`（不修改全局默认） |
| `host/service-memory.js` | 目录型 Bot CRUD、`readFleetBotDoc`、L0 轻指针组装、文档收编、记忆提案（含跨会话 `forceProposal` 保守模式）与整理 |
| `host/service-pulse.js` | `panelHome` 全景聚合、`generateSmartBriefing` AI 简报（`callSimpleLlm` + 指纹缓存 + 降级）与 `pulseRefresh` Git 状态采集 |
| `host/service-shared.js` | 错误类型、原子写、运行时阻塞提问提取、全局辅助函数 |
| `host/workspace-memory.js` | `.memory/PROTOCOL.md`、引导指针、`renderBotL0Pointer`、`readBotDirectoryDoc`（防逃逸/拦截敏感文件）、`.memory/NOW.md` 摘要解析与 `chore(memory)` 整理 |
| `host/home.js` / `templates.js` | `FleetHome`（`settings.json` 含 `autoUpdateNowEnabled`/`meProfileInjectEnabled`/`brainSearchBackend`/`routingRules`/`modelRouting`、`AGENTS.md` v15、Bot 目录）、默认模板骨架 |
| `host/routes.js` / `commands.js` / `tools.js` | `/api/superagent-fleet/*` 63 条路由、`fleet-init`/`fleet-status`、22 个模型工具 |
| `client.js` + `locale/{zh,en}.json` | 单文件无构建前端面板（`OmniLauncher`、`ApprovalInboxSection`、`ChiefSignalsSection`、`SettingsCard`、`@` 级联与三处同键同值词典） |

### 架构约束

- 零运行时依赖；`engines.dsh >= 0.2.2-rc.5`。
- `package/client.js` 仅使用白名单 `--dsw-*` CSS 变量与原生 `--dsh-frame-leading-clearance`。
- 密钥与权限边界：仅主工作区会话可调用 `fleet_jump` 与工作区管理写工具；项目工程记忆与名片硬拦截密钥。

---

## 6. 常见问题排查

| 现象 | 原因与处理 |
| --- | --- |
| 想恢复 DSH 原生空白页为默认首屏？ | 进入 Fleet「**设置**」，关闭「打开 DSH 时默认显示 Fleet 主控台」（`defaultHomeScreen: false`）。 |
| 发射台为什么没显示 `⚡ 快速 / ● 标准 / 🧠 深度` 切换按钮？ | 「按任务难度自动切换会话模型」默认关闭。需要时在「**设置 → 智能路由与模型**」打开开关并至少给一个档位选好模型即可显示。 |
| 发射台提示「路由模型不可用」或一直退回手动点胶囊？ | 到「**设置 → 智能路由与模型**」确认已打开快速模型路由，并点「**测试路由模型**」检查连通性；若宿主未暴露 `llm` 服务，系统会自动退回名称匹配或手动选择。 |
| 为什么点「带草稿进输入框 ↗」或纯导航「去 dsh」没有自动切换模型？ | 这两种操作直接打开未落盘的空白或草稿页，此时尚未创建会话 `sessionId`，无法提前写入会话局部模型设置（返回 `tier: null`），发送前可在 DSH 原生模型栏自由调整。 |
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
node --test spikes/registry/registry.test.mjs spikes/projection/*.test.mjs spikes/session/session-api.test.mjs spikes/hooks/scout-hooks.test.mjs
node spikes/bundle/static-check.mjs
node spikes/bundle/host-smoke.mjs

# 3. 验证跨工具 Skill 包与条件 Hook（只读干跑）
node skills/workspace-memory/install.mjs --dry-run
echo '{"cwd":"/tmp"}' | node skills/workspace-memory/hooks/check-memory.mjs
```
