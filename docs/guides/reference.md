# 命令、模型工具、接口与开发手册

本文汇总 Superagent Fleet 的模型工具、HTTP 接口、斜杠命令、存储布局、常见排障与本地开发测试命令。

---

## 1. 斜杠命令

| 命令 | 用途 |
| --- | --- |
| `/fleet-init` | 显式初始化控制目录骨架 |
| `/fleet-status` | 只读查看当前控制目录与任务概况 |
| `/fleet-done` | 结单当前执行会话绑定的任务 |
| `/fleet-handoff` | 手动分步执行会话交接 |

---

## 2. 模型工具（24 个）

| 工具 | 职责 | 调用权限 |
| --- | --- | --- |
| `fleet_workspaces` | 列出全部工作区（含接管状态、`.memory/` 启用状态、项目 Bot 与路由名片） | 所有会话 |
| `fleet_workspace_adopt` | 零侵入接管 / 取消接管工作区（自动提取 README 路由名片） | 仅主对话 |
| `fleet_workspace_memory_init` | 按需开启 `.memory/` 记忆（`preview` / `agents_mode: "pointer"\|"none"` / `scan_project`） | 仅主对话 |
| `fleet_workspace_profile_refresh` | 刷新项目路由名片（自动重读 README 或手动写入）并同步路由缓存 | 仅主对话 |
| `fleet_bots` | 列出项目 Bot 与专家 Bot | 所有会话 |
| `fleet_memory` | 读取或检索 Bot 与工作区记忆 | 所有会话 |
| `fleet_memory_teach` | 教导规则/画像/经验/信念（用户亲口规则 `user_confirmed: true` 直批） | 主对话；专家自会话限自己 |
| `fleet_memory_forget` | 撤回/遗忘指定记忆条目 | 主对话；专家自会话限自己 |
| `fleet_memory_patch_confirm` / `fleet_memory_patch_reject` | 主对话确认或拒绝待确认记忆提案 | 仅主对话 |
| `fleet_memory_dream` | 整理工作区 `.memory/`（支持 `upserts`、`episode`、`commitMemory`）或知识目录（`archive_docs`、`allow_secrets`） | 仅主对话 |
| `fleet_bot_create` / `fleet_bot_confirm` / `fleet_bot_reject` | 一句话创建专家 Bot 提案、主对话确认或拒绝 | 仅主对话 |
| `fleet_bot_ingest_doc` | 收编零散文档进专家目录并登记 `AGENTS.md`（支持 `SECRET_WARNING` 分级放行） | 主对话；专家自会话限自己 |
| `fleet_dispatch` | 派发任务（支持 `kind: execute\|query\|reminder`、`lightweight`、`writeScopes`、`use_sandbox`） | 仅主对话 |
| `fleet_steer` | 向未结任务执行会话追加指令或转发文本回答 | 仅主对话 |
| `fleet_progress` / `fleet_list` / `fleet_get` | 查询任务进度、列表与详情 | 所有会话 |
| `fleet_finish` | 结单任务（支持用户原话代填 `evidence_note` / `specs_note`） | 仅主对话 |
| `fleet_remind_cancel` | 取消提醒定时器 | 仅主对话 |
| `fleet_pulse` | 采集或读取已接管工作区 Git/会话脉搏 | 所有会话 |
| `fleet_create_draft_task` | 创建草稿任务（不绑定不派发） | 仅主对话 |

---

## 3. 核心 HTTP 接口（`/api/superagent-fleet/*`）

| 方法与路径 | 用途 |
| --- | --- |
| `GET /bootstrap/preview`、`POST /bootstrap/confirm` | 两阶段路径确认预览与落盘 |
| `GET /discovered` | 列出所有发现的工作区（含 `adopted`、`memoryEnabled`、`memoryDocCount`、`routingProfile`） |
| `POST /workspaces/adopt`、`POST /workspaces/unadopt` | 零侵入接管（自动提取路由名片）/ 取消接管 |
| `POST /workspaces/memory-preview`、`POST /workspaces/memory-init` | `.memory/` 记忆开启预览与落盘（`agentsMode`、`scanProject`） |
| `POST /workspaces/profile-refresh` | 刷新项目路由名片并更新路由名录缓存 |
| `POST /workspace/dream` | 工作区 `.memory/` 整理与 `chore(memory)` 独立提交 |
| `GET /fleet-bots`、`POST /fleet-bot/update`、`POST /fleet-bot/ingest` | Bot 列表、更新名片/描述与文档收编 |
| `GET /inbox`、`GET /pending-interactions`、`POST /pending-interactions/resolve` | 收件箱与主对话原地审批/提问卡片解决 |
| `GET /pulse`、`POST /pulse/refresh` | 读取与刷新项目脉搏快照 |

---

## 4. 存储与控制目录布局

| 路径 | 职责 |
| --- | --- |
| `~/superagent-fleet/` | Fleet 主工作区与控制目录（`registry.json`、`settings.json`、`AGENTS.md` v12、`backups/`） |
| `~/superagent-fleet/global-memory/experts/` | 跨项目专家 Bot 知识目录（`AGENTS.md` + 专题 `.md` + `archive/`） |
| `~/superagent-fleet/sandbox` | 默认统一沙箱工作区（`fleet-sandbox`） |
| `<项目>/.memory/` | 按需启用的项目活记忆（`PROTOCOL.md`、`NOW.md`、`architecture.md`、`decisions.md`、`pitfalls.md`、`timeline.md`、`episodes/`、`local/`） |

---

## 5. 常见故障排查

| 现象 | 原因与处理 |
| --- | --- |
| 接管项目后目录里没有 `.memory/`？ | 新版起「接管」默认零侵入。若需要 `.memory/`，在工作区页点击「开启记忆」或让主对话调用 `fleet_workspace_memory_init`。 |
| 改了 `README.md` 后主对话路由还没反映新功能？ | 在 Bot 中心点该项目 Bot 的「从 README 刷新」（或「编辑名片」），也可在主对话说「刷新某项目的路由名片」。 |
| 提醒返回 `unavailable` | DSH 宿主当前未提供 `schedule` 服务，系统如实降级，不假装会提醒。 |
| 结单被门禁挡住 | 标准 `execute` 任务需要验证证据与 `docs/specs/` 变更声明；可在主对话说明结果由模型按原话代填（仍校验磁盘文件存在）。 |
| 工作区弹出审批/提问卡 | 可直接在主对话输入框上方的停靠条或收件箱原地提交；跳过去查看后可点顶部「← 返回主对话」。 |

---

## 6. 开发与全量测试命令

> 插件代码位于 `package/`，保持零运行时依赖；Node 24 下务必进入 `package/` 执行 `npm test`（勿对 `node --test` 传裸目录名）。

```bash
# 1. 插件单元与集成测试
cd package && npm test

# 2. DSH 底层接口回归与打包冒烟（如有本地 DSH 安装可设 DSH_ROOT）
node --test spikes/registry/registry.test.mjs spikes/projection/*.test.mjs spikes/session/session-api.test.mjs
node spikes/bundle/static-check.mjs
node spikes/bundle/host-smoke.mjs

# 3. 验证全局 Skill 包与条件 Hook（只读干跑）
node skills/workspace-memory/install.mjs --dry-run
echo '{"cwd":"/tmp"}' | node skills/workspace-memory/hooks/check-memory.mjs
```
