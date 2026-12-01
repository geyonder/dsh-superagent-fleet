# Superagent Fleet

**管理所有本地仓库的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）总控台 + 跨 Claude Code / Cursor / Codex 通用的 `.memory/` 纯 Markdown 记忆协议——手机一屏拍板、首页一句话派活，换工具或开新窗口不再「失忆」。**

[English README](README_EN.md) ｜ 中文文档

[![Version](https://img.shields.io/badge/version-v0.4.2-blue)](#快速开始)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.5-informational)](#快速开始)
[![Runtime Dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen)](#文档导航)
[![Cross-Agent Memory](https://img.shields.io/badge/.memory%2F-DSH%20%7C%20Claude%20Code%20%7C%20Codex%20%7C%20Cursor%20%7C%20Antigravity-purple)](#3-跨工具通用的-memory-分层记忆可脱离-dsh-单独使用)
[![Blog](https://img.shields.io/badge/blog-%E8%88%B8%E6%89%AC%E5%8F%B7-orange)](https://www.geyonder.com)

> 📝 三次删代码与设计复盘：《**[给 DeepSeek Harness 写了个多工作区主控台，顺便把项目记忆做成了跨工具的 Markdown](https://www.geyonder.com/posts/dsh-superagent-fleet-console)**》

![Superagent Fleet 主控台全景](docs/assets/launchpad-overview.png)

---

## 解决什么问题？

手头同时维护十来个本地目录（代码仓、博客、文档、临时脚本），又经常在多款 AI 工具间切换时，本仓库提供两件**可合用、也可拆开单独用**的工具：

| 以前的多项目日常 | 用上 Superagent Fleet 之后 |
| --- | --- |
| 后台几个仓库同时跑任务，手机上得挨个切目录看哪个卡在审批/提问上 | 跨工作区的**待确认 / 刚跑完未读 / 运行中**会话一屏置顶，手机单手放行 |
| 临时改个小问题也得先翻目录、建会话；随手写脚本怕弄脏业务仓 | 首页**敲一句话直跳目标仓库**原生会话；无归属杂事自动进统一沙箱 |
| 长对话越聊越蠢，切到 Claude Code / Cursor 或开新窗口又彻底「失忆」 | 纯 Markdown **`.memory/` 分层记忆**跟目录走，多工具共用，每次放心开新窗口 |
| 通用规范和其他项目经验散落各处，贴进对话容易撑爆上下文 | 任意会话打 **`@Bot` 仅注入百字目录索引**，模型按需只读调取、确认后写回 |

---

## 核心亮点

### 1. 多工作区总控台：手机一屏拍板
不重造聊天框，只在原生 DSH 之上加一层全局入口：
- **待拍板会话置顶**：集中展示所有目录里「等你确认 / 刚跑完未读 / 运行中 / 近期完成」的会话，点进去仍是原汁原味的 DSH 会话，顶栏 `[🏠 Fleet]` 一键退回全局。
- **跨项目盘点**：下半屏直接汇总各项目的 `.memory/NOW.md` 待办与 Git 未提交改动，按需一键生成跨项目简报。

### 2. 首页一句话派活（0 Token 直跳 / 80 字轻量路由）
不用先找目录建会话——直接在首页敲需求（如「把博客顶栏链接修一下」），自动识别目标工作区并带着原话拉起原生会话；随手查命令、写一次性脚本自动落入独立沙箱。
- **极省 Token**：点项目胶囊或命中项目名 **0 Token 直跳**；走模型路由每个项目只传 **80 字名片**（可单独绑便宜快模型），也支持按任务难度为当前新会话单次选 `fast / standard / deep` 模型。

![一句话语义路由与纯净跳转演示](docs/assets/smart-routing-demo.gif)

### 3. 跨工具通用的 `.memory/` 分层记忆（可脱离 DSH 单独使用）
不依赖外部向量库或常驻后台服务，直接在项目下用**硬控行数预算**的纯 Markdown 防止上下文膨胀：
- `NOW.md`（**硬限 ≤60 行**，原地覆盖，只记当前进度与卡点，几百 Token 对齐现状）
- `architecture.md` / `decisions.md` / `pitfalls.md`（各 **≤200 行**，开新窗口按需挑 1–2 篇读取）
- `timeline.md`（只追加演进线）+ `episodes/`（深度讨论冷归档，日常写代码不加载）

配合仓库自带的零依赖脚本，**DSH、Claude Code、Codex、Cursor、Antigravity** 打开同一目录读写同一份记忆。

> **自举实测**：本插件从 `v0.1` 到 `v0.4.2`（91 项单测、3 次大重构，含 `v0.3` 一次性砍掉 9 个自建状态机核心文件），全程靠自身的 `.memory/` 跨新窗口接力开发，期间未翻过一次旧聊天记录。

![Bot 中心查看项目 .memory/ 分层记忆与讨论归档](docs/assets/memory-workflow.png)

### 4. `@Bot` 百字索引跨项目借脑
把代码规范、安全清单等整理成独立目录的**专家 Bot**，每个已接管项目本身也是可召唤的**项目 Bot**。在任意对话打 `@` 只注入**百字级目录索引**，模型真正需要哪篇再调只读工具读取；跨会话写回经验强制走修改提案，点确认后才落盘。

---

## 目录侵入性与三档模式

放弃外部向量库换来的是零后台依赖、编辑器随手可改、Git 可看 diff；代价是开启记忆会在项目内新增文件。因此拆成三档自选：

- **仅接管工作区（零改动）**：只用总控台、Git 状态汇总与一句话路由，**不碰原目录任何文件**。
- **开启 `.memory/`（默认）**：新建 `.memory/` 目录，并在根目录 `AGENTS.md` 末尾追加 2 行引导（原文件自动备份）。
- **团队仓无痕模式**：不改 `AGENTS.md`，自动把 `.memory/` 写入本地 `.git/info/exclude`，本地跨工具共用记忆、对远端仓库完全不可见。

---

## 快速开始

### 方式一：安装完整 DSH 插件
需 DSH `>= 0.2.2-rc.5`、Node.js `24.x`：

```bash
dsh plugin --profile web add dsh-superagent-fleet
dsh web
```

- **商店一键安装**：已在 **`dsh-market`**（插件市场「发现」页直接搜 `dsh-superagent-fleet`）与 **[1024 Store](https://deepseek1024.com)** 上架。
- **源码链接开发**：
  ```bash
  git clone https://github.com/geyonder/dsh-superagent-fleet.git
  dsh plugin --profile web add 'dsh-superagent-fleet@link:/绝对路径/dsh-superagent-fleet/package'
  ```

### 方式二：不用 DSH，单独在 Claude Code / Cursor / Codex 使用 `.memory/`
`.memory/` 协议与 DSH 无关，一行零依赖脚本即可软链到本机全局 Skills 目录（`~/.claude/skills`、`~/.codex/skills`、`~/.agents/skills` 等）：

```bash
git clone https://github.com/geyonder/dsh-superagent-fleet.git
node dsh-superagent-fleet/skills/workspace-memory/install.mjs --dry-run   # 预览探测到的路径
node dsh-superagent-fleet/skills/workspace-memory/install.mjs             # 一键软链安装
```

---

## 灵感与取舍

- **[DeepSeek Super Agent 原型](https://github.com/deepseek-ai/dsh-superagent-prototype)**：沿用「少打扰人、只把需要拍板的事推到前面」，从单仓库后台 Agent 扩展为本地多目录交互总控台。
- **[Anthropic 上下文工程](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)（及 [Agent Memory](https://www.anthropic.com/research/components-of-agent-memory)）**：落地渐进加载与行数预算，抽离为不绑定单一工具的纯 Markdown 约定。
- **[Mem0](https://github.com/mem0ai/mem0) / [Letta](https://github.com/letta-ai/letta) / [Hindsight](https://github.com/vectorize-io/hindsight) / [Mnemon](https://github.com/mnemon-dev/mnemon)**：放弃外部向量库与后台服务，换取零工具锁定、编辑器直改与 Git 可追踪。
- **[DS-Bot](https://github.com/Fei2411/DS-Bot) / [OpenMausBot](https://github.com/milind-soni/OpenMausBot)**：保留目录级领域知识封装，不做常驻群聊，改为对话内 `@Bot` 按需只读引入。

详见 **[灵感来源与设计取舍](docs/guides/landscape-and-philosophy.md)**。

---

## 文档导航

| 文档 | 内容 |
| --- | --- |
| **[上手指南与日常工作流](docs/guides/getting-started.md)** | 安装、首次目录确认、工作区接管与日常用法 |
| **[工作区记忆（`.memory/`）与跨工具同步](docs/guides/memory-system.md)** | 分层规则、行数预算、团队仓无痕模式与跨工具 Skill 安装 |
| **[智能路由、模型分档与 `@Bot` 知识库](docs/guides/routing-and-bots.md)** | 路由配置、按难度选模型与 `@Bot` 召唤/保守写回 |
| **[灵感来源与设计取舍](docs/guides/landscape-and-philosophy.md)** | 同类方案对比、目录侵入性边界与明确不做的事 |
| **[命令、工具、接口与开发手册](docs/guides/reference.md)** | 斜杠命令、19 个模型工具、46 条 HTTP 接口与测试指南 |
| **[内部产品规格说明](docs/产品说明.md)** | 对象模型、交互契约与权限确认边界（面向维护者） |

---

## 社区、友链与协议

- **作者博客**：**[舸扬号（www.geyonder.com）](https://www.geyonder.com)**
- **友情链接**：**[LINUX DO](https://linux.do/)** — 真诚、友善、团结、专业的技术与开源交流社区
- **开源协议**：**[MIT License](LICENSE)**（零第三方运行时依赖）

如果这个工具对你的多项目日常有帮助，欢迎点个 **Star**，或在 [Issues](https://github.com/geyonder/dsh-superagent-fleet/issues) 提建议与反馈。
