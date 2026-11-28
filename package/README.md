# Superagent Fleet（DSH 插件包）

`@local/superagent-fleet`（`v0.4.0`）：DeepSeek Harness（DSH）的多工作区统一主控台、快速模型语义路由与会话局部选模型、纯净会话跳转以及 `.memory/` 工作区记忆插件。

> 面向用户的介绍与使用指南见仓库根 [README](../README.md)、[设计理念与同类项目对比](../docs/guides/landscape-and-philosophy.md) 与 [上手指南](../docs/guides/getting-started.md)；本文面向插件包维护者。

## 核心架构（v0.4.0）

- **默认首屏统一主控台**：客户端启动自动调用 `layout.selectPanel('superagent-fleet')`（设置页 `defaultHomeScreen` 可关）；顶部按 `--dsh-frame-leading-clearance` 避让桌面端窗口控件与侧栏按钮。
- **两层路由与可选三档局部选模型（`routeIntent` / `launchSession`）**：
  - **即时名称直配 + 独立 `routerModel`**：纯导航（「去 dsh」）0ms 打开空白对话；其余输入在停手 450ms 后由 `routerModel`（留空则复用 DSH 默认模型）经 `llm.prepareCall` 判断目标工作区与建议档位，置信度 `< 0.5` 返回候选，不可用时安全降级。
  - **可选三档模型映射（`tieringEnabled`）与局部生效**：默认关闭以保持零配置体验；开启后可为 `fast` / `standard` / `deep` 从 `modelCatalog()` 选择模型与推理强度，并在「高级路由偏好」配置 `routingRules` 与 `workspaceTiers`；优先级 `显式 tier > workspaceTiers > 路由建议`。通过 `ctx.agents.get(sessionId).model.select()` 只写目标会话，不改写全局默认模型。
  - **已知限制**：纯导航（`mode: 'blank'`）与「带草稿进输入框」（`draftOnly: true`）不提前创建后端会话，因此无法提前绑定模型档位（返回 `tier: null`）；`tieringEnabled: false` 时 `OmniLauncher` 隐藏档位按钮并返回 `tier: null`。
- **上下文隔离**：绝不往目标会话注入项目 Bot 记忆或无关规则；硬拒绝把 `kind === 'project'` 的 Bot 传入 `expertBotIds`。
- **会话顶栏与跳转桥（`FleetSessionHeaderUtilities` / `FleetSessionBridgeDock`）**：支持一键返回主台、6 秒去向提示条及 `/jump-poll` 自动跳屏。
- **项目 `.memory/NOW.md` 全景与 AI 简报**：零 Token 聚合待确认会话、Git 未提交改动、`.memory/NOW.md` 主线与待办；支持一键触发内部会话生成 JSON 智能简报（失败自动退回 `deterministic` 摘要）。

## 目录结构

| 文件 | 职责 |
| --- | --- |
| `index.js` | 宿主入口：装配服务（含惰性 `getLlm`）、HTTP 路由、命令、18 个模型工具与 `[Fleet 路由名录]` `systemPrompt` 注入 |
| `host/llm-router.js` | 快速模型路由引擎：`resolveLlm`、`callRouterModel`、`buildRouterSystemPrompt`、`parseRouterOutput`、`RouteCache`（LRU/TTL/single-flight）、`RouteLog`（纠偏日志） |
| `host/service.js` | 核心服务：`bootstrap`、无改动 `adoptWorkspace`、`resolveSmartRoute`（名称直配）、`routeIntent`、`launchSession`、`consumePendingJump`、`settings` |
| `host/sessions.js` | 会话适配器：含 `modelCatalog()` 与会话局部 `selectModel()`（不修改全局默认） |
| `host/service-memory.js` | 目录型 Bot CRUD、上下文渲染（支持 `skipAgentsIndex`）、文档收编、记忆提案与整理 |
| `host/service-pulse.js` | `panelHome` 全景聚合、`generateSmartBriefing` AI 简报（含降级）与 `pulseRefresh` Git 状态采集 |
| `host/service-shared.js` | 错误类型、原子写、运行时阻塞提问提取、全局辅助函数 |
| `host/workspace-memory.js` | `.memory/PROTOCOL.md`、引导指针、`.memory/NOW.md` 摘要解析（`readWorkspaceNowDigest`）、路由名片提取与 `chore(memory)` 整理 |
| `host/home.js` / `templates.js` | `FleetHome`（`settings.json` 含 `routingRules`/`modelRouting`、`AGENTS.md`、Bot 目录）、默认模板骨架 |
| `host/routes.js` / `commands.js` / `tools.js` | `/api/superagent-fleet/*` 路由（含 `/home`、`/launch`、`/route-preview`、`/model-routing/*`、`/jump-poll`、`/advisor`）、`fleet-init`/`fleet-status`、18 个模型工具 |
| `client.js` + `locale/{zh,en}.json` | 单文件无构建前端面板（`OmniLauncher` 含 450ms 路由预览与档位切换、`LiveFocusSection`、`ProjectsPanoramaSection`、`FleetSessionHeaderUtilities`、`FleetSessionBridgeDock`、`WorkspacesView`、`BotCenter`、`SettingsCard`，词典三处同键同值） |

## 约束与验证

- 零运行时依赖；`engines.dsh >= 0.2.2-rc.5`。
- `package/client.js` 仅使用白名单 `--dsw-*` CSS 变量与原生 `--dsh-frame-leading-clearance`。
- 密钥与权限边界：仅主工作区会话可调用 `fleet_jump` 与工作区管理写工具；项目工程记忆与名片硬拦截密钥。

```bash
cd package && npm test
```
