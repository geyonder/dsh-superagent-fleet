# 命令、模型工具、接口与开发手册

本文汇总 Superagent Fleet `v0.4.0` 的斜杠命令、18 个模型工具、45 条 HTTP 路由、控制目录存储布局、常见排障与本地全量测试命令。

---

## 1. 斜杠命令（2 条）

| 命令 | 用途 |
| --- | --- |
| `/fleet-init` | 显式初始化控制目录骨架 |
| `/fleet-status` | 只读查看控制目录状态与 Bot/设置概况 |

---

## 2. 模型工具（18 个）

| 工具 | 职责 | 调用权限 |
| --- | --- | --- |
| `fleet_jump` | 纯净跳转到目标工作区或 `fleet-sandbox` 开原生会话（支持 `workspaceId` / `text` / `use_sandbox` / `expert_bot_ids` / `tier`（`fast`/`standard`/`deep`） / `draft_only`） | 仅主对话 |
| `fleet_panorama` | 只读获取活跃与近期会话、已接管项目 `.memory/NOW.md` 主线与行动建议 | 所有会话 |
| `fleet_workspaces` | 列出全部工作区（接管状态、`.memory/` 启用情况、项目 Bot 与路由名片） | 所有会话 |
| `fleet_workspace_adopt` | 零侵入接管 / 取消接管工作区（自动提取 README 路由名片） | 仅主对话 |
| `fleet_workspace_memory_init` | 按需开启 `.memory/` 记忆（`preview` / `agents_mode: "pointer"\|"none"` / `scan_project`） | 仅主对话 |
| `fleet_workspace_profile_refresh` | 刷新项目路由名片并同步主对话名录与路由缓存 | 仅主对话 |
| `fleet_bots` | 列出项目 Bot 与专家 Bot | 所有会话 |
| `fleet_memory` | 读取或检索 Bot 与工作区 `.memory/` 记忆 | 所有会话 |
| `fleet_memory_teach` | 教导规则/画像/经验/信念（用户亲口确认规则 `user_confirmed: true` 直批） | 主对话；专家自会话限自己 |
| `fleet_memory_forget` | 撤回/遗忘指定记忆条目 | 主对话；专家自会话限自己 |
| `fleet_memory_patch_confirm` / `fleet_memory_patch_reject` | 主对话确认或拒绝待确认记忆提案 | 仅主对话 |
| `fleet_memory_dream` | 整理工作区 `.memory/`（`upserts`、`episode`、`commitMemory`）或专家目录（`archive_docs`、`allow_secrets`） | 仅主对话 |
| `fleet_bot_create` / `fleet_bot_confirm` / `fleet_bot_reject` | 创建专家 Bot 提案、主对话确认或拒绝 | 仅主对话 |
| `fleet_bot_ingest_doc` | 收编零散文档进专家目录并登记 `AGENTS.md`（支持 `SECRET_WARNING` 分级放行） | 主对话；专家自会话限自己 |
| `fleet_pulse` | 采集或读取已接管工作区 Git 脉搏快照 | 所有会话 |

---

## 3. HTTP 接口总览（`/api/superagent-fleet/*`，共 45 条）

| 分组 | 方法与路径 | 用途 |
| --- | --- | --- |
| **主控台与跳转** | `GET /status`、`POST /init`、`GET /home`、`POST /launch`、`GET /jump-poll`、`POST /advisor`、`GET /router` | 状态检查、首页全景聚合、纯净跳转与局部选模型、一次性跳转轮询、按需 AI 梳理简报 |
| **智能路由与模型档位** | `POST /route-preview`、`GET /model-routing/status`、`POST /model-routing/test` | 450ms 快速模型语义路由预览、获取宿主 `modelCatalog()` 与路由可用性状态、测试路由模型连通性与延迟 |
| **初始化与工作区** | `GET /bootstrap/preview`、`POST /bootstrap/confirm`、`POST /bootstrap`、`GET /discovered`、`POST /workspaces/adopt-preview`、`POST /workspaces/adopt`、`POST /workspaces/unadopt` | 两阶段知情初始化、工作区自动发现、零侵入接管与取消接管 |
| **项目记忆与名片** | `POST /workspaces/memory-preview`、`POST /workspaces/memory-init`、`POST /workspaces/profile-refresh`、`POST /workspace/dream` | `.memory/` 预览与按需开启、从 README 刷新路由名片、工作区受控 `chore(memory)` 整理 |
| **设置** | `GET /settings`、`POST /settings` | 读写 `defaultHomeScreen`、`routingRules`、`modelRouting`（含三档绑定与 `workspaceTiers`）、`ignoredWorkspacePaths`、`sensitivePaths` |
| **目录型 Bot 与记忆** | `GET /fleet-bots`、`POST /fleet-bots/create`、`POST /fleet-bot/update`、`GET /fleet-bot/memory`、`GET /fleet-bot/context`、`POST /fleet-bot/memory/{add,revoke,unrevoke,update,delete}` | Bot CRUD、路由名片更新、记忆只读预览、条目增删改与撤回/恢复 |
| **提案、做梦与文档收编** | `GET /fleet-bot/memory-patches`、`POST /fleet-bot/memory-patch/{apply,reject}`、`POST /fleet-bot/dream`、`POST /fleet-bot/ingest` | 记忆提案审阅核销、专家目录做梦整理、零散 Markdown 文档收编 |
| **Bot 直聊与建 Bot 提案** | `GET /fleet-bot/chat`、`POST /fleet-bot/chat/ensure`、`GET /fleet-bot/create-proposals`、`POST /fleet-bot/create/{confirm,reject}` | 确保专家/项目原生直聊会话、建 Bot 提案确认与拒绝 |
| **项目脉搏** | `GET /pulse`、`POST /pulse/refresh` | 读取与按需刷新已接管工作区 Git 脉搏快照 |

---

## 4. 存储与控制目录布局

| 路径 | 职责 |
| --- | --- |
| `~/superagent-fleet/` | Fleet 主工作区与控制目录（`settings.json`、`AGENTS.md` v14、`bots/`、`routing/`、`backups/`、`pulse/`、`.fleet/`） |
| `~/superagent-fleet/routing/route-log.jsonl` | 智能路由决策与用户纠偏日志（自动保留最新 500–1000 条，为快速模型提供 few-shot 纠偏示例） |
| `~/superagent-fleet/global-memory/experts/` | 跨项目专家 Bot 知识目录（`AGENTS.md` 索引 + 专题 `.md` + `archive/`） |
| `~/superagent-fleet/sandbox` | 默认统一可复用沙箱工作区（`fleet-sandbox`） |
| `<项目>/.memory/` | 按需启用的项目活记忆（`PROTOCOL.md`、`NOW.md`、`architecture.md`、`decisions.md`、`pitfalls.md`、`timeline.md`、`episodes/`、`local/`） |

---

## 5. 常见故障排查

| 现象 | 原因与处理 |
| --- | --- |
| 想恢复 DSH 原生空白页为默认首屏？ | 进入 Fleet 面板「**设置**」，关闭「打开 DSH 时默认显示 Fleet 主控台」（`defaultHomeScreen: false`）即可。 |
| 发射台提示「路由模型不可用」或一直降级为手动点胶囊？ | 到「**设置 → 智能路由与模型档位**」确认已启用快速模型路由，为 `⚡ 快速档` 选一个当前宿主可用的模型并点「**测试路由模型**」排查连通性；若宿主未暴露 `llm` 服务，系统会自动安全降级。 |
| 为什么点「带草稿进输入框 ↗」或纯导航「去 dsh」没有自动切换三档模型？ | 纯导航与草稿模式通过前端打开未落盘输入框，尚未创建会话 `sessionId`，因此无法提前写入会话局部 `model/selection`（返回 `tier: null`），发出消息前可在 DSH 原生模型栏自由调整。 |
| 在某项目对话想快速回到主控台？ | 直接点会话顶栏右侧的 **`[🏠 Fleet]`** 按钮（有其他待确认/未读会话时会显示数字角标）；刚通过智能路由落地的前 6 秒也可点底部提示条里的「**回主台重选**」。 |
| 改了 `README.md` 后智能路由没认出新定位？ | 在「**Bot 中心**」找到对应项目点击「**从 README 刷新**」，或在主对话调用 `fleet_workspace_profile_refresh`。 |
| 点击「✨ AI 梳理全貌」显示「实时规则摘要」而非 AI 深度梳理？ | 说明当前无可用大模型会话或超时未返回结构化 JSON，系统按诚实降级原则回退为本地确定性摘要。 |

---

## 6. 开发与全量测试命令

> 插件代码位于 `package/`，保持**零运行时依赖**；`package/client.js` 单文件无构建且词典键位与 `package/locale/{zh,en}.json` 三处同步。Node 24 下务必进入 `package/` 执行 `npm test`（禁止对 `node --test` 传裸目录名）。

```bash
# 1. 插件单元与集成测试（v0.4.0 基线：83/83）
cd package && npm test

# 2. DSH 底层接口回归与打包冒烟（28/28 + static-check + host-smoke）
node --test spikes/registry/registry.test.mjs spikes/projection/*.test.mjs spikes/session/session-api.test.mjs
node spikes/bundle/static-check.mjs
node spikes/bundle/host-smoke.mjs

# 3. 验证全局 Skill 包与条件 Hook（只读干跑）
node skills/workspace-memory/install.mjs --dry-run
echo '{"cwd":"/tmp"}' | node skills/workspace-memory/hooks/check-memory.mjs
```
