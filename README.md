# Superagent Fleet

**为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）打造的统一启动主控台（Launchpad）、零污染纯净跳转引擎与工作区 `.memory/` 活记忆层。**

打开 DSH 即落入 Fleet 主控台：查看全部正在运行或等你拍板的会话、各工作区 `.memory/NOW.md` 主线与下一步智能建议；输入一句话或轻点工作区胶囊，秒级开起干净的原生 DSH 会话。在任何对话底部都有「`🏠 Fleet` + 活跃/未读/最近会话胶囊」横跳条，桌面和手机小屏都能单手秒切。

---

## 核心特性（v0.3.0）

- **默认首屏 Launchpad（设置可关）**：打开 DSH 默认展示统一主控台（设置页可关闭回到原生对话视图），集结「Omni-Launcher 一句话发射」「正在关注会话」「AI/实时智能建议」「项目 `.memory/NOW.md` 全景」。
- **零污染纯净跳转（Omni-Launcher + `fleet_jump`）**：
  - 自动按**工作区名称 / 路径归一化直配**、**路由名片 + `.memory/NOW.md` 关键词评分**定位目标工作区；无特定归属提问自动进 **`fleet-sandbox`**；只说「去某库看看」则打开干净空白输入框不发废话消息。
  - **绝不污染目标会话**：不把当前项目 Bot 记忆或繁琐护栏硬塞给目标工作区，完全尊重目标仓库自带的 `AGENTS.md`；跨项目专家协作仅显式挂载 `expert` Bot。
- **底部拇指胶囊横跳条（`conversation.input.dock`）**：每个对话输入框上方原生附着「`🏠 Fleet` + 待确认/刚完成未读/运行中/最近访问会话」胶囊，手机端单手点一下回主台或直接切到另一个项目会话。
- **按需 `.memory/` 活记忆与跨机一致协议**：接管工作区零侵入，按需一键写入 `.memory/PROTOCOL.md` + 极薄 `AGENTS.md` 指针；内置 [`skills/workspace-memory/`](skills/workspace-memory/SKILL.md) 全局 Skill 与条件 `SessionStart` Hook。
- **统一目录型专家 Bot**：支持零散文档复制收编、分级密钥检测、以及点击直接在 DSH 原生右侧边栏看改知识。

---

## 30 秒快速开始

### 1. 环境与安装

- **环境要求**：DSH `>= 0.2.2-rc.5`、Node.js `24.x`

```bash
dsh plugin --profile web add '@local/superagent-fleet@link:/绝对路径/dsh-superagent-fleet/package'
dsh web
```

### 2. 日常使用四步走

1. **首次确认路径**：首次启动自动打开 Fleet 主控台，确认「控制目录（`~/superagent-fleet/`）」「全局通用记忆」「统一沙箱（`fleet-sandbox`）」。
2. **零侵入接管项目**：切到「工作区」页一键「接管」常用仓库，自动从 `README.md` / `package.json` 提取一句「路由名片」，**不改动仓库文件**。
3. **发射台或主对话直达目标**：

| 你做 / 你说 | Fleet 做 |
| --- | --- |
| 在 Launchpad 点某工作区胶囊 / 主对话说「去 dsh 改一下」 | 打开目标工作区空白原生会话并切过去（不发多余消息） |
| 「我想去 my deepresearch 讨论记忆架构与播客脚本」 | 归一化直配 `my-deep-research`，建干净原生会话发原文并自动跳转 |
| 「帮我写一段临时脚本分析日志」 | 无明确项目归属，自动跳转进 `fleet-sandbox` 统一沙箱 |
| 点「✨ AI 参谋建议」或列表里「拉起检查 →」 | 基于 `.memory/NOW.md` 与 Git 脉搏生成下一步建议，点一下直接开跑 |

4. **底部胶囊丝滑横跳**：在任意项目聊到一半，点输入框上方 `🏠 Fleet` 回主台或点旁边的红点/绿点会话胶囊直接切去另一项工作。

---

## 安全与数据边界

- **主对话守卫（Fail-closed）**：`fleet_jump`、接管与记忆配置写入工具仅限主工作区会话调用；专家 Bot 自会话仅可维护自身记忆/文档。
- **项目隔离红线**：跳转引擎硬禁止将 `project` Bot 混入 `expert_bot_ids`；已移除重型跨区任务状态机、`registry.json` 与强插式 `plan.md` 护栏。
- **密钥分级防护**：路由名片、`AGENTS.md` 与 Git 工程 `.memory/` 硬拒绝明文密钥/Token；个人知识目录正文遇疑似凭据返回 `SECRET_WARNING`，需用户显式确认才放行。

---

## 深度指南（`docs/guides/`）

| 指南 | 适合什么时候看 |
| --- | --- |
| [上手指南与日常工作流](docs/guides/getting-started.md) | 安装、路径确认、零侵入接管、Launchpad 发射、胶囊横跳与主对话路由 |
| [工作区活记忆与跨机同步](docs/guides/memory-system.md) | 启用 `.memory/`、双段式原片归档、安装全局 Skill/Hook 与开源排除规则 |
| [智能路由、项目名片与专家 Bot](docs/guides/routing-and-bots.md) | 三级匹配引擎、`README.md` 名片刷新、统一目录型专家 Bot 与文档收编 |
| [命令、工具、接口与开发手册](docs/guides/reference.md) | 18 个模型工具、36 条 HTTP 路由、2 条命令、存储布局与测试验证 |

> 完整插件包结构说明见 [package/README.md](package/README.md)；产品规格见 [docs/产品说明.md](docs/产品说明.md)。
