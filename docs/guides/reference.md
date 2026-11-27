# 命令、模型工具、接口与开发手册

本文汇总 Superagent Fleet v0.3.0 的斜杠命令、18 个模型工具、HTTP 路由、控制目录布局、常见排障与本地验证命令。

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
| `fleet_jump` | 纯净跳转到目标工作区或 `fleet-sandbox` 开原生会话（支持 `draft_only` / `use_sandbox` / `expert_bot_ids`） | 仅主对话 |
| `fleet_panorama` | 只读获取活跃会话、已接管项目 `.memory/NOW.md` 主线与行动建议 | 所有会话 |
| `fleet_workspaces` | 列出全部工作区（接管状态、`.memory/` 启用情况、项目 Bot 与路由名片） | 所有会话 |
| `fleet_workspace_adopt` | 零侵入接管 / 取消接管工作区（自动提取 README 路由名片） | 仅主对话 |
| `fleet_workspace_memory_init` | 按需开启 `.memory/` 记忆（`preview` / `agents_mode: "pointer"\|"none"` / `scan_project`） | 仅主对话 |
| `fleet_workspace_profile_refresh` | 刷新项目路由名片并同步主对话名录缓存 | 仅主对话 |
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

## 3. 核心 HTTP 接口（`/api/superagent-fleet/*`）

| 方法与路径 | 用途 |
| --- | --- |
| `GET /home` | 统一主控台全景数据：`activeSessions`、`projects`（含 `nowDigest` 与 `pulse`）、`suggestions`、`advisor` |
| `POST /launch` | 发射台跳转引擎：返回 `mode: 'session' | 'blank' | 'candidates'` |
| `GET /jump-poll` | 按 `sessionId` 一次性消费主工作区通过 `fleet_jump` 触发的待跳转目标 |
| `POST /advisor` | 触发智能参谋会话生成重点行动简报（失败安全降级为确定性摘要） |
| `GET /settings`、`POST /settings` | 读写 `defaultHomeScreen`、`ignoredWorkspacePaths`、`sensitivePaths` 等设置 |
| `GET /bootstrap/preview`、`POST /bootstrap/confirm` | 首次路径预览与确认落盘 |
| `GET /discovered`、`POST /workspaces/adopt`、`POST /workspaces/unadopt` | 工作区发现列表、零侵入接管与取消接管 |
| `POST /workspaces/memory-preview`、`POST /workspaces/memory-init`、`POST /workspaces/profile-refresh`、`POST /workspace/dream` | 工作区 `.memory/` 启用、名片刷新与 `chore(memory)` 整理提交 |
| `GET /fleet-bots`、`POST /fleet-bot/update`、`POST /fleet-bot/ingest`、`POST /fleet-bot/chat/ensure` | Bot 列表、名片更新、文档收编与直聊会话创建 |
| `GET /pulse`、`POST /pulse/refresh` | 读取与刷新 Git 脉搏快照 |

---

## 4. 存储与控制目录布局

| 路径 | 职责 |
| --- | --- |
| `~/superagent-fleet/` | Fleet 主工作区与控制目录（`settings.json`、`AGENTS.md` v13、`bots/`、`backups/`、`pulse/`、`.fleet/`） |
| `~/superagent-fleet/global-memory/experts/` | 跨项目专家 Bot 知识目录（`AGENTS.md` + 专题 `.md` + `archive/`） |
| `~/superagent-fleet/sandbox` | 默认统一沙箱工作区（`fleet-sandbox`） |
| `<项目>/.memory/` | 按需启用的项目活记忆（`PROTOCOL.md`、`NOW.md`、`architecture.md`、`decisions.md`、`pitfalls.md`、`timeline.md`、`episodes/`、`local/`） |

---

## 5. 常见故障排查

| 现象 | 原因与处理 |
| --- | --- |
| 想恢复 DSH 原生空白页为默认首屏？ | 进入 Fleet 面板右上角「**设置**」，关闭「启动时默认展示 Fleet 主控台」（`defaultHomeScreen: false`）即可。 |
| 在某项目对话想快速跳去另一工作区？ | 直接点对话输入框正上方停靠条最左边的 **`🏠 Fleet`** 回主控台，或直接点旁边的近期/待处理会话胶囊。 |
| 改了 `README.md` 后 Launchpad 或路由名录没更新？ | 在「**Bot 中心**」找到对应项目点击「**从 README 刷新**」，或在主对话调用 `fleet_workspace_profile_refresh`。 |
| 点击「✨ AI 参谋简报」显示「实时摘要」而非 AI 生成？ | 说明当前无可用大模型会话或超时未返回 JSON，系统按诚实降级规则回退为本地确定性简报。 |

---

## 6. 开发与全量测试命令

> 插件代码位于 `package/`，保持零运行时依赖；Node 24 下务必进入 `package/` 执行 `npm test`（勿对 `node --test` 传裸目录名）。

```bash
# 1. 插件单元与集成测试
cd package && npm test

# 2. DSH 底层接口回归与打包冒烟
node --test spikes/registry/registry.test.mjs spikes/projection/*.test.mjs spikes/session/session-api.test.mjs
node spikes/bundle/static-check.mjs
node spikes/bundle/host-smoke.mjs

# 3. 验证全局 Skill 包与条件 Hook（只读干跑）
node skills/workspace-memory/install.mjs --dry-run
echo '{"cwd":"/tmp"}' | node skills/workspace-memory/hooks/check-memory.mjs
```
