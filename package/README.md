# Superagent Fleet（DSH 插件包）

`@local/superagent-fleet`：DeepSeek Harness（DSH）的「Bot 与长期记忆」插件。用户在 Fleet 主工作区对话里说一句话，Fleet 定位项目、带上 Bot 长期记忆派发执行，结果回报主对话；面板提供收件箱、项目脉搏、Bot 记忆管理与设置。

> 面向用户的使用说明（用户故事、场景）见仓库根 [README](../README.md)。本文面向插件维护者。

## 核心能力

- **主对话一句话入口**：主工作区（`~/superagent-fleet/`）里任何会话都是主对话（D-039，无登记字段）；`fleet_dispatch` 按任务类型分流（execute / query / reminder），记录 `originSessionId` 防多会话回报串台。
- **Bot 与四类长期记忆**：每个 Bot 一个目录（`bots/<id>/`：bot.json + instructions.md + memory.json + AGENTS.md 投影）。记忆分规则/画像/经验/信念，带来源、可撤回/恢复/编辑；用户亲口教的 rule/belief 经 `user_confirmed` 直批生效（留审计回执），模型推断走提案确认管道。
- **全场景记忆注入**：派发正文注入 `renderBotContext`（职责 + 规则 + 画像摘要）；客户端 @ 序列化内联完整上下文（`listFleetBots.contextPreview`）；专家 Bot 专属会话 cwd=Bot 目录（AGENTS.md 投影含 rule/profile，记忆变更自动刷新）；专家 Bot 自会话可 teach/forget 自己的记忆（`isBotSelfSession`，fail-closed）。
- **双层记忆落盘**：条目带 `scope`（shared/private）；项目 Bot 的共享规则/画像自动同步业务仓库 `AGENTS.md` 的 `FLEET-MANAGED-MEMORY` 标记块（只动块内、无条目不建文件、开关可关）。
- **回报环与收件箱**：宿主低频扫描 worker runtime 转变沿（idle/waiting-user/阻塞式提问）→【Fleet 回报】投递发起主对话；快慢双档调度（派发后 60s 快扫窗口 2s 一拍 + 15s 常态）；A1 收件箱三类（等你回答/等你验收/提醒待确认）由共享分类 `classification.js` 统一判定。
- **任务生命周期**：状态机（draft→planned→active→completed→archived / cancelled）+ registry 原子提交（排他锁、CAS、损坏隔离）；execute 走 plan.md 双门禁（验证证据 + specs 同步声明，代填可、校验不可免）；query/reminder/轻量 execute 免方案；轻量任务结单自动归档。
- **docsBase 挂载根**：settings.defaultDocsBase（默认 auto）——干净仓库任务落控制目录 `tasks/<id>/`（业务仓库零侵入），已有 `docs/active|specs` 的仓库沿用 workspace 落位；显式 control/workspace 可覆盖。
- **确认直批与提问卡**：接管（`fleet_workspace_adopt`）、建 Bot（`fleet_bot_confirm`）、结单等确认由模型用宿主提问工具承载；模型不能替用户批准外部动作（部署/删除/对外发送先问）。
- **项目脉搏**：`host/pulse.js` 手动采集已接管工作区事实（git 未提交数/最近提交/活跃会话），git 调用 `LC_ALL=C` 固定消息语言（locale 误分类修复）；快照 ≤30 份。
- **一键换会话**：autoHandoff（通知写回→等空闲→刷新飞行日志→冻结→五相位交接）；失败分步恢复。
- **三档模型预设**：tier1/2/3Preset 按阶段自动选择（auto=false 回退手动）；预设在会话创建时锁定。

## 目录结构

| 文件 | 职责 |
| --- | --- |
| `index.js` | 宿主入口：装配服务、路由、命令、工具、A2 动态提示节、回报环定时器 |
| `host/service.js` | 唯一业务入口（全部权限/状态/校验）+ 回报环 + A2 提醒缓存 + 共享记忆同步 |
| `host/home.js` | FleetHome：设置、Bot 存储、记忆事实源（memory.json）、AGENTS.md 投影、记忆提案管道 |
| `host/classification.js` | 共享任务分类（收件箱三类 + 三态焦点，含阻塞式提问判定） |
| `host/registry.js` | registry.json 唯一写者（排他锁、CAS、原子写、损坏隔离、任务落位） |
| `host/state-machine.js` / `host/task-schema.js` | 生命周期转换与 payload 校验 |
| `host/pulse.js` | 项目脉搏纯逻辑（git runner 注入、并发/超时、自观察过滤） |
| `host/routes.js` | `/api/superagent-fleet/*` HTTP 路由 |
| `host/tools.js` | 18 个模型工具（定义与守卫） |
| `host/sessions.js` | SessionAdapter（list/get/runtimeOf/prompt/events/stopAgent） |
| `host/handoff.js`、`host/audit.js`、`host/redaction.js`、`host/status-projection.js`、`host/templates.js` | 交接编排、飞行日志与脱敏、STATUS 投影、文档模板 |
| `client.js` | 浏览器控制台（单文件，原生 ESM + React.createElement，D-014） |
| `locale/` | zh/en 语言包（与 client.js 内联词典同键） |
| `test/` | 单元与集成测试（281 项） |

## 关键约束

- 零运行时依赖；`engines.dsh >=0.2.2-rc.2`（实测 rc.3）。
- 模型工具仅主对话可派发/结单（`guardRouterOnly`：会话 cwd 必须是控制目录，fail-closed）；Bot 自会话例外仅限操作自己的记忆。
- 提案（建 Bot、记忆补丁）走确认管道，7 天过期；确认类操作全部写审计回执。
- 密钥类内容写入记忆会被程序拒绝（模式过滤）。
- 指令被受理（accepted）不等于任务完成。
- 升级 DSH 版本后必须重跑受影响测试；跨宿主版本的字段契约（如 pendingInput 形状）以实测为准。
- 已知真机边界（2026-11-22）：A2 主对话提醒行在 rc.3 web 宿主未进入模型最终 prompt（section 求值正常，宿主装配链路问题）；schedule 服务在当前 mypc 宿主运行不可用（提醒诚实降级）。见 `../docs/产品说明.md` 第 8 节。

## 测试

```bash
cd package && npm test        # 281 项
```

当前开发交接见 `../docs/开发交接.md`；产品全貌见 `../docs/产品说明.md`；工作计划见 `../docs/开发计划.md`。
