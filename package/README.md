# Superagent Fleet（DSH 插件包）

`@local/superagent-fleet`：DeepSeek Harness（DSH）的跨项目调度、零侵入路由与目录型记忆插件。

> 面向用户与开源社区的文档见仓库根 [README](../README.md) 与 [docs/guides/](../docs/guides/getting-started.md)；本文面向插件包维护者。

## 核心设计（v0.2.0）

- **接管与记忆彻底解耦**：
  - `adoptWorkspace` 默认零侵入：仅授权派发与脉搏、建项目 Bot、只读提取 `README.md` / `package.json` 生成「路由名片」；
  - `initWorkspaceMemory` 独立按需开启 `.memory/`：仅落 `.memory/PROTOCOL.md` + 可选 2 行 `AGENTS.md` 极薄指针（原文件备份外置至控制目录 `backups/`），不预铺 `（待补充）` 空壳，支持 `scanProject: true` 触发轻量调研建档。
- **路由名片（Routing Profile）**：`refreshRouterDirectoryCache` 将项目 Bot 的一句话简介注入主对话 `[Fleet 路由名录]`；`refreshWorkspaceProfile` 与 `fleet-bot/update` 支持随时重读 `README.md` 或手改并立即刷新缓存。
- **统一目录型 Bot 模型**：项目 Bot（`project`）与专家 Bot（`knowledge`）统一为「注册卡 + 独立目录 `workspacePath`（`AGENTS.md` 索引 + 专题文档 + `archive/`）」，工作区同仓派发自动跳过重复注入长 `AGENTS.md`（`skipAgentsIndex: true`）；支持 `fleet_bot_ingest_doc` 收编零散文档与分级 `SECRET_WARNING` 放行。
- **主对话闭环与原地交互**：`InteractionBridge`（`ctx.on` prepend 拦截审批/提问）、`FleetWaitingDock` 原地卡片与一键返回主对话、快慢双档回报环、A1 收件箱与 B1 项目脉搏。

## 目录结构

| 文件 | 职责 |
| --- | --- |
| `index.js` | 宿主入口：装配服务、HTTP 路由、命令、24 个工具、`InteractionBridge` 与回报环 |
| `host/service.js` | 唯一业务与权限入口：接管/记忆开启/名片刷新、派发/改向/结单/归档、路由名录缓存 |
| `host/service-memory.js` | 目录型 Bot CRUD、上下文渲染（支持 `skipAgentsIndex`）、文档收编、提案与 Dreamer |
| `host/service-pulse.js` / `service-reports.js` / `service-interactions.js` | 面板首页、A1 收件箱、B1 脉搏、双档回报环与主对话原地交互桥 |
| `host/workspace-memory.js` | 目录记忆引擎：`.memory/PROTOCOL.md`、极薄指针、`extractWorkspaceRoutingProfile`、受控 Dreamer |
| `host/home.js` / `registry.js` / `templates.js` | `FleetHome`（`settings.json`、`AGENTS.md` v12）、任务原子写与隔离守卫 |
| `host/routes.js` / `tools.js` | `/api/superagent-fleet/*` 路由与 24 个模型工具定义 |
| `client.js` + `locale/{zh,en}.json` | 单文件无构建面板（`WorkspacesView`、`MemoryInitModal`、`BotCenter` 名片编辑与刷新、三处同键同值） |

## 约束与验证

- 零运行时依赖；`engines.dsh >= 0.2.2-rc.2`（实测 `0.2.2-rc.5`）。
- 仅主工作区会话可调用核心调度与配置变更工具（`guardRouterOnly` fail-closed）。
- 密钥与防提示注入护栏：路由名片、`AGENTS.md`、Git 工程记忆硬拦截密钥；知识正文经用户确认方可 `allow_secrets: true` 放行。

```bash
cd package && npm test
```
