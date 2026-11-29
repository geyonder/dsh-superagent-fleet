# Superagent Fleet（DSH 插件包）

`dsh-superagent-fleet`（`v0.4.1`）：受 DeepSeek 官方 Super Agent 启发，面向 DeepSeek Harness（DSH）的个人多项目总控台、快速模型语义路由与会话局部选模型、`@Bot` 按需召回知识代理、纯净会话跳转以及跨工具 `.memory/` 工作区记忆插件。

- **安装**：`dsh plugin --profile web add dsh-superagent-fleet`（DSH `>= 0.2.2-rc.5`、Node.js `24.x`）
- **仓库与指南**：[github.com/geyonder/dsh-superagent-fleet](https://github.com/geyonder/dsh-superagent-fleet)
- **作者博客**：[舸扬号（www.geyonder.com）](https://www.geyonder.com)
- **协议**：[MIT](https://github.com/geyonder/dsh-superagent-fleet/blob/main/package/LICENSE)

> 面向用户的介绍与使用指南见仓库根 [README](https://github.com/geyonder/dsh-superagent-fleet/blob/main/README.md)、[设计理念与同类项目对比](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/landscape-and-philosophy.md) 与 [上手指南](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/getting-started.md)；本文面向插件包维护者。

## 核心架构（v0.4.1）

- **默认首屏统一主控台**：客户端启动自动调用 `layout.selectPanel('superagent-fleet')`（设置页 `defaultHomeScreen` 可关）；顶部按 `--dsh-frame-leading-clearance` 避让桌面端窗口控件与侧栏按钮。
- **两层路由与可选三档局部选模型（`routeIntent` / `launchSession`）**：
  - **即时名称直配 + 独立 `routerModel`**：纯导航（「去 dsh」）0ms 打开空白对话；其余输入在停手 450ms 后由 `routerModel`（留空则复用 DSH 默认模型）经 `llm.prepareCall` 判断目标工作区与建议档位，置信度 `< 0.5` 返回候选，不可用时安全降级。
  - **可选三档模型映射（`tieringEnabled`）与局部生效**：默认关闭以保持零配置体验；开启后可为 `fast` / `standard` / `deep` 从 `modelCatalog()` 选择模型与推理强度，并在「高级路由偏好」配置 `routingRules` 与 `workspaceTiers`；优先级 `显式 tier > workspaceTiers > 路由建议`。通过 `ctx.agents.get(sessionId).model.select()` 只写目标会话，不改写全局默认模型。
  - **已知限制**：纯导航（`mode: 'blank'`）与「带草稿进输入框」（`draftOnly: true`）不提前创建后端会话，因此无法提前绑定模型档位（返回 `tier: null`）；`tieringEnabled: false` 时 `OmniLauncher` 隐藏档位按钮并返回 `tier: null`。
- **上下文隔离与 `@Bot` 按需召唤**：自动路由绝不往目标会话灌注项目 Bot 记忆；当用户在发射台或原生输入框主动 `@Bot`（项目 Bot 与专家 Bot 平权召唤）时，客户端仅发规范标记 `@[名称](fleet-bot:<id>)`，Host `agent/pre-step` 还原纯净 `@名称` 气泡并在折叠 `ContextMessageNode` 注入极轻 L0 轻指针，配合 `fleet_bot_read` 按需读取与跨会话保守记忆提案写回。
- **会话顶栏与跳转桥（`FleetSessionHeaderUtilities` / `FleetSessionBridgeDock`）**：支持一键返回主台、6 秒去向提示条及 `/jump-poll` 自动跳屏。
- **项目 `.memory/NOW.md` 全景与 AI 简报**：零 Token 聚合待确认会话、Git 未提交改动、`.memory/NOW.md` 主线与待办；支持一键触发内部会话生成 JSON 智能简报（失败自动退回 `deterministic` 摘要）。

## 目录结构

| 文件 | 职责 |
| --- | --- |
| `index.js` | 宿主入口：装配服务（含惰性 `getLlm`）、`agent/pre-step` `@Bot` 拦截、HTTP 路由、命令、19 个模型工具与 `[Fleet 路由名录]` `systemPrompt` 注入 |
| `host/bot-mentions.js` | `@Bot` 召唤协议：`formatBotMention`、`parseBotMentions`、`SessionBotGrantStore` 与 `createBotPreStepHandler` |
| `host/llm-router.js` | 快速模型路由引擎：`resolveLlm`、`callRouterModel`、`buildRouterSystemPrompt`、`parseRouterOutput`、`RouteCache`（LRU/TTL/single-flight）、`RouteLog`（纠偏日志） |
| `host/service.js` | 核心服务：`bootstrap`、无改动 `adoptWorkspace`、`resolveSmartRoute`（名称直配）、`routeIntent`、`launchSession`（统一 `botIds` 召唤）、`consumePendingJump`、`settings` |
| `host/sessions.js` | 会话适配器：含 `modelCatalog()` 与会话局部 `selectModel()`（不修改全局默认） |
| `host/service-memory.js` | 目录型 Bot CRUD、`readFleetBotDoc`、L0 轻指针组装、文档收编、记忆提案（含跨会话 `forceProposal` 保守模式）与整理 |
| `host/service-pulse.js` | `panelHome` 全景聚合、`generateSmartBriefing` AI 简报（含降级）与 `pulseRefresh` Git 状态采集 |
| `host/service-shared.js` | 错误类型、原子写、运行时阻塞提问提取、全局辅助函数 |
| `host/workspace-memory.js` | `.memory/PROTOCOL.md`、引导指针、`renderBotL0Pointer`、`readBotDirectoryDoc`（防逃逸/拦截敏感文件）、`.memory/NOW.md` 摘要解析与 `chore(memory)` 整理 |
| `host/home.js` / `templates.js` | `FleetHome`（`settings.json` 含 `routingRules`/`modelRouting`、`AGENTS.md` v15、Bot 目录）、默认模板骨架 |
| `host/routes.js` / `commands.js` / `tools.js` | `/api/superagent-fleet/*` 46 条路由（含 `/fleet-bot/read`）、`fleet-init`/`fleet-status`、19 个模型工具（含 `fleet_bot_read`） |
| `client.js` + `locale/{zh,en}.json` | 单文件无构建前端面板（`OmniLauncher`、`@` 置顶级联+筛选 `buildBotTriggerSource`、各视图与三处同键同值词典） |

## 约束与验证

- 零运行时依赖；`engines.dsh >= 0.2.2-rc.5`。
- `package/client.js` 仅使用白名单 `--dsw-*` CSS 变量与原生 `--dsh-frame-leading-clearance`。
- 密钥与权限边界：仅主工作区会话可调用 `fleet_jump` 与工作区管理写工具；项目工程记忆与名片硬拦截密钥。

```bash
cd package && npm test
```
