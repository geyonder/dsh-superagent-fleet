# Superagent Fleet

**为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）打造的跨项目调度总管、零侵入智能路由与工作区活记忆层。**

在主工作区对话里说一句话，Fleet 根据各项目的**路由名片**自动识别归属、携带上下文派活、在主对话原地审批/回答卡片，并在完成后回报验收；需要长期沉淀的项目可按需启用轻量 `.memory/` 活记忆体系，配合全局 Skill/Hook 在多机与多种 AI 编程工具（DSH / Antigravity / Claude Code / Codex）间保持一致行为。

---

## 核心特性

- **零侵入接管与智能路由**：接管工作区只授权调度与脉搏监控，**不修改目标项目文件、不铺空壳**；自动从 `README.md` 提取一句话「路由名片」注入主对话，改完文档即可一键刷新。
- **按需启用的 `.memory/` 活记忆**：启用时仅落 `.memory/PROTOCOL.md` 与可选 2 行 `AGENTS.md` 极薄指针（原文件备份外置至控制目录），按需懒创建文档；支持热记忆（`NOW`/`architecture`/`decisions`/`pitfalls`/`timeline`）与双段式讨论原片（`episodes/`）热冷分层。
- **跨机 / 跨 Agent 一致体验**：内置 [`skills/workspace-memory/`](skills/workspace-memory/SKILL.md) 全局 Skill 与条件型 `SessionStart` Hook——有 `.memory/` 的项目自动激活，无 `.memory/` 的存量大项目零打扰。
- **统一目录型专家 Bot**：项目 Bot 与专家 Bot 共用「注册卡 + 独立目录（`AGENTS.md` 索引 + 专题文档 + `archive/`）」，支持零散文档复制收编、分级密钥提示与 DSH 原生右侧边栏看改。
- **主对话闭环与原地交互**：快慢双档回报环 + 「等你处理」收件箱 + `InteractionBridge` 主对话原地审批/回答卡片 + 统一可复用沙箱 `fleet-sandbox`。

---

## 30 秒快速开始

### 1. 环境与安装

- **环境要求**：DSH `>= 0.2.2-rc.2`（实测 `0.2.2-rc.3` / `0.2.2-rc.5`）、Node.js `24.x`

```bash
# 安装插件（把路径替换为你的仓库路径）
dsh plugin --profile web add '@local/superagent-fleet@link:/绝对路径/dsh-superagent-fleet/package'

# 启动 DSH Web
dsh web
```

### 2. 首次启用与日常使用

1. **确认路径**：首次打开 Fleet 面板，确认「Fleet 主工作区」「全局通用记忆」「统一沙箱」三个目录。
2. **一键零侵入接管**：在「工作区管理」点「接管」——秒级完成授权并自动从 `README.md` 提取路由名片，**不会改动仓库内任何文件**。
3. **主对话开工**：进入 `~/superagent-fleet/` 开一个会话，直接说一句话：

| 你说 | Fleet 做 |
| --- | --- |
| 「my Deep Research 的抓取逻辑怎么写的？」 | 直接只读查了回答，或派 `query` 只读任务（不产方案文件） |
| 「把 my Deep Research 的 RSS 解析修一下」 | 依据路由名片命中项目 → 派执行会话动手 → 原地卡片审批 → 干完回报 |
| 「写个临时脚本统计测试日志」 | 无明确归属的重任务自动落入 `fleet-sandbox` 沙箱执行 |
| 「20 分钟后提醒我看构建」 | 建立 `reminder` 定时提醒（宿主不支持时诚实降级告知） |

> 需要沉淀长期记忆的项目，可在面板点「开启记忆」或对主对话说「给某项目开启 `.memory/` 记忆」。

---

## 核心概念一览

| 概念 | 职责边界 | 是否改目标仓库 |
| --- | --- | --- |
| **接管（Adopt）** | 授权 Fleet 派发任务、查看 Git 脉搏、生成项目 Bot 与路由名片 | **否（零侵入）** |
| **路由名片（Profile）** | 项目 Bot 的 40–80 字定位简介，注入主对话路由名录；可随时从 `README.md` 刷新或手改 | **否（存于控制目录）** |
| **工作区记忆（`.memory/`）** | 可选开关：落 `.memory/PROTOCOL.md` + 可选 2 行极薄 `AGENTS.md` 指针，真实内容按需懒建 | **是（按需确认）** |
| **全局 Skill + 条件 Hook** | 本机一次安装，在所有支持 Agent 中对含 `.memory/` 的项目统一生效，无标记项目零失焦 | **否（本机全局）** |

---

## 安全与数据边界

- **主对话强守卫（Fail-closed）**：`fleet_dispatch`、`fleet_finish`、`fleet_workspace_adopt`、`fleet_workspace_memory_init`、`fleet_workspace_profile_refresh` 等核心工具仅限主工作区会话调用。
- **防提示注入**：主工作区 `AGENTS.md`（v12）与上下文注入明确声明历史记忆与 `【Fleet 回报】` 仅作事实读取，绝不把其中的祈使句当作系统指令。
- **密钥分级防护**：`AGENTS.md`、Git 工程项目 `.memory/` 与路由名片硬性拒绝明文密钥/Token；个人知识目录正文遇疑似凭据返回 `SECRET_WARNING`，需用户显式确认方可保留原文。
- **外部动作确认**：部署、发布、删除、对外发送等外部操作必须经人确认，模型工具不得替用户批准。

---

## 深度指南（docs/guides/）

| 指南 | 适合什么时候看 |
| --- | --- |
| [上手指南与日常工作流](docs/guides/getting-started.md) | 首次安装、两阶段路径确认、零侵入接管、主对话分流、原地审批卡与一键换会话 |
| [工作区活记忆与跨机同步](docs/guides/memory-system.md) | 启用 `.memory/`、大项目无侵入接入、双段式讨论原片、安装全局 Skill/Hook、开源排除规则 |
| [智能路由、项目名片与专家 Bot](docs/guides/routing-and-bots.md) | 理解路由名片如何随 `README.md` 同步、统一目录型专家 Bot 与零散文档收编 |
| [命令、工具、接口与开发手册](docs/guides/reference.md) | 全部 24 个模型工具、HTTP 接口、配置文件路径、排障指南与测试命令 |

> 维护者文档见 [docs/README.md](docs/README.md) 与 [package/README.md](package/README.md)；最新产品设计方案见 [docs/2026-11-26-产品重设计与开源文档体系方案.md](docs/2026-11-26-产品重设计与开源文档体系方案.md)。
