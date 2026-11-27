# Superagent Fleet（DSH 插件包）

`@local/superagent-fleet`（`v0.3.0`）：DeepSeek Harness（DSH）的统一启动主控台、零污染纯净跳转引擎与工作区 `.memory/` 记忆扩展。

> 面向用户的指南见仓库根 [README](../README.md) 与 [docs/guides/](../docs/guides/getting-started.md)；本文面向插件包维护者。

## 核心架构（v0.3.0）

- **默认首屏统一主控台**：客户端启动自动调用 `layout.selectPanel('superagent-fleet')`（设置页 `defaultHomeScreen` 可关）；顶部按 `--dsh-frame-leading-clearance` 避让 macOS/桌面端窗口控制按钮与侧栏开关。
- **纯净跳转引擎（`launchSession`）**：放弃旧版 `registry.json` 任务状态机与 5 相位交接，直接创建/打开 DSH 原生会话：
  - **三级定位**：显式 `workspaceId` / `useSandbox` → 归一化名称/目录匹配 → 路由名片 + `.memory/NOW.md` 关键词评分（歧义返回 `candidates`，无归属落入 `fleet-sandbox`）。
  - **纯导航空白模式**：未带明确任务时返回 `mode: 'blank'`，前端用 `uiWorkspace.startSession(workspaceId, { prompt, whenDraftExists })` 落入干净输入框。
  - **零污染铁律**：绝不往目标会话灌注项目 Bot 记忆或模板护栏；硬拒绝把 `kind === 'project'` 的 Bot 传入 `expertBotIds`。
- **拇指胶囊横跳条（`conversation.input.dock`）**：挂载 `FleetQuickSwitcherDock`，利用 DSH 原生 `useSessionStatus`（`running` / `pendingInteraction` / `completionUnread`）+ `jump-poll` 自动跳转 + `localStorage` 最近会话列表实现单手横跳与回主台。
- **项目 `.memory/NOW.md` 全景与 AI 参谋**：零 Token 确定性聚合待确认会话、Git 脏改动、`.memory/NOW.md` 主线与待办；支持一键触发内部会话生成 JSON 智能简报（失败安全降级为 `deterministic` 摘要）。

## 目录结构

| 文件 | 职责 |
| --- | --- |
| `index.js` | 宿主入口：装配服务、HTTP 路由、命令、18 个模型工具与 `[Fleet 路由名录]` `systemPrompt` 注入 |
| `host/service.js` | 核心服务：`bootstrap`、非侵入 `adoptWorkspace`、纯净 `launchSession`、`consumePendingJump`、`settings` |
| `host/service-memory.js` | 目录型 Bot CRUD、上下文渲染（支持 `skipAgentsIndex`）、文档收编、记忆提案与 Dreamer |
| `host/service-pulse.js` | `panelHome` 全景聚合、`generateSmartBriefing` AI 参谋（含降级）与 `pulseRefresh` Git 脉搏采集 |
| `host/service-shared.js` | 错误类型、原子写、运行时阻塞提问提取、全局辅助原语 |
| `host/workspace-memory.js` | `.memory/PROTOCOL.md`、极薄指针、`.memory/NOW.md` 摘要解析（`readWorkspaceNowDigest`）、路由名片提取与 `chore(memory)` Dreamer |
| `host/home.js` / `templates.js` | `FleetHome`（`settings.json`、`AGENTS.md` v13、Bot 目录）、默认骨架 |
| `host/routes.js` / `commands.js` / `tools.js` | `/api/superagent-fleet/*` 路由（含 `/home`、`/launch`、`/jump-poll`、`/advisor`）、`fleet-init`/`fleet-status`、18 个模型工具 |
| `client.js` + `locale/{zh,en}.json` | 单文件无构建面板（`OmniLauncher`、`LiveFocusSection`、`AdvisorSection`、`ProjectsPanoramaSection`、`FleetQuickSwitcherDock`、`WorkspacesView`、`BotCenter`、`SettingsCard`，三处同键同值） |

## 约束与验证

- 零运行时依赖；`engines.dsh >= 0.2.2-rc.5`。
- `package/client.js` 仅使用经过白名单核验的 `--dsw-*` CSS 变量与原生 `--dsh-frame-leading-clearance`。
- 密钥与权限边界：仅主工作区会话可调用 `fleet_jump` 与工作区管理写工具；项目工程记忆与名片硬拦截密钥。

```bash
cd package && npm test
```
