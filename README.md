# Superagent Fleet

**管理所有本地仓库的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）总控台 + 跨 Claude Code / Cursor / Codex 通用的 `.memory/` 纯 Markdown 记忆协议——手机一屏拍板、首页一句话派活，换工具或开新窗口不再「失忆」。**

[English README](README_EN.md) ｜ 中文文档

[![Version](https://img.shields.io/badge/version-v0.11.0-blue)](#快速开始)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.2.2--rc.5%20%7C%200.3.0-informational)](#快速开始)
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

### 2. 碎片时间一句话派活（自动接回项目上下文）
平时在外面、开会间隙突然冒出个念头，记在备忘录里过两天基本就沉底了。现在直接在首页随手丢一句话（如「把博客顶栏链接修一下」「家里 NAS 反代规则得调一下」），它会自动认出对应目录，连同那个项目最新的上下文一起拉起原生会话；随手查命令、写一次性脚本则自动落入独立沙箱。
- **极省额度**：点项目胶囊或句子里带项目名 **0 Token 直跳**；走模型判断时每个项目只传 **80 字简介**，可以单独绑一个便宜的本地快模型（例如 `gemma4-4bit` 就够用），也支持通过可扩展的**模型档案（Model Profiles）**（内置 4 个核心档案 + 14 项预填模板，可自由增删并绑定推理强度）与 **Fleet 全局兜底默认模型**按任务自动匹配最合适的模型（只对当前新会话生效，不改写全局默认）。即使手动锁定了工作区，依然会自动跑纯模型档案路由；首页发射台底部明牌显示当前将用模型，随时可一键切换任意模型。

![一句话语义路由与跳转演示](docs/assets/smart-routing-demo.gif)

### 3. 跨工具通用的 `.memory/` 分层记忆（可脱离 DSH 单独用）
不上向量库，也不挂后台服务，直接在项目下用控制行数的纯 Markdown 防止上下文撑爆：
- `NOW.md`（**限 60 行以内**，每次直接覆盖，只留当前进度与卡点，开新窗口几百 Token 就能对齐）
- `architecture.md` / `decisions.md` / `pitfalls.md`（各 **200 行以内**，开新窗口按需挑 1–2 篇读）
- `timeline.md`（只追加里程碑）+ `episodes/`（深度讨论归档，平时写代码不加载）

配合仓库自带的无依赖脚本，**DSH、Claude Code、Codex、Cursor、Antigravity** 打开同一目录读写同一份记忆。

- **自动记忆机制**：开新会话时有脚本检查目录并提醒按需读取；改完代码提交前，模型会顺手把现状和踩坑刷新好；聊出大方案时，会在回复末尾问一句要不要归档。目前落盘前还是会让你点一下确认（主要为了看清模型到底改了哪几行），实测下来主流模型改得挺稳，后续会加自动落库开关。
- **真实自用实测**：本插件从 `v0.1` 写到 `v0.11.0`（127 个单测与集成测试、多次大重构，含 `v0.3` 一次性删掉 9 个状态机核心文件、以及 `v0.8.1` 果断回滚过度设计保持首页极简），全程靠这个插件自动管理的上下文，每次独立任务直接新开会话直接说。

![Bot 中心查看项目 .memory/ 分层记忆与讨论归档](docs/assets/memory-workflow.png)

### 4. 🧭 个人助理：独立思考大模型 + 跨仓记忆召回 + 防盲从诤友协议
- **小脑与大脑解耦**：小模型（小脑）只管毫秒级意图路由；个人助理（大脑）运行在物理隔离的独立主场工作区（`global-memory/assistant/`），绑定独立的高智能思考模型，并直通宿主联网、本地浏览器及 DSH `0.3.0` 官方连接器。
- **首轮全知 + 统一情景召回（`fleet_recall`）**：首轮 0ms 自动注入人本位核心记忆与各已接管项目实时脉冲（同时彻底剥离主控台跳转干扰）；借助 DSH `0.3.0` `ctx.sessionQuery` 冷读底座与零外部依赖的 `node:sqlite` FTS5 中文双字分词索引，一条 `fleet_recall` 即可跨已接管 `.memory/`、`episodes/`、`README/docs`、专家 Bot 与授权历史对话（含沙箱）检索或精读纯净轮次，并支持 30 天一键证据建档；`fleet_workspace_memory_read` 同步放宽至未开 `.memory/` 项目的 `README` / `docs` 安全下钻。
- **快慢双轨沉淀与「诤友协议」**：人本位记忆采用 `4+1` 结构（`profile / focus / preferences / inbox` + `journal`），严格分离「清醒北极星准则 / 协作习惯与兴趣雷达 / 惯性盲区镜鉴」；偶发倾向经跨 `>=3` 次独立会话证据晋升，新冲动撞上 `Not Now` 红线或历史踩坑时温和踩刹车并先将灵感安全暂存 `inbox.md`，知情拍板后全力配合（Disagree & Commit）。空点 `🧭 个人助理` 默认续聊、`🧭 找助理盘点 / 助理建档` 草稿进框绝不代发。

### 5. `@Bot` 按需跨项目借脑
把日常通用经验整理成独立目录的**专家 Bot**，每个已接管项目本身也是可召唤的**项目 Bot**。在任意对话打 `@` 只注入**百字目录索引**，模型真正需要哪篇再调只读工具去翻；跨会话写回经验先出提案，确认后才落盘。

> **为什么这套机制在 DSH 上特别顺手？** 闭源客户端用起来虽顺滑，但上下文塞了什么、工具怎么调、记忆何时触发全是黑盒。DSH 是完全开放的 Harness，上下文和运行机制全透明可调，才能把本地小模型路由、按需 `@Bot` 读取和 `.memory/` 揉成贴合自己习惯的工作流（详见 [灵感来源与设计取舍](docs/guides/landscape-and-philosophy.md)）。

---

## 目录侵入性与三档模式

放弃外部向量库换来的是零后台依赖、编辑器随手可改、Git 可看 diff；代价是开启记忆会在项目内新增文件。因此拆成三档自选：

- **仅接管工作区（零改动）**：只用总控台、Git 状态汇总与一句话路由，**不碰原目录任何文件**。
- **开启 `.memory/`（默认）**：新建 `.memory/` 目录，并在根目录 `AGENTS.md` 末尾追加 2 行引导（原文件自动备份）。
- **团队仓无痕模式**：不改 `AGENTS.md`，自动把 `.memory/` 写入本地 `.git/info/exclude`，本地跨工具共用记忆、对远端仓库完全不可见。

---

## 快速开始

### 方式一：安装完整 DSH 插件
兼容 DSH `0.2.2-rc.5` 与 `0.3.0`（含 `0.3.0-rc.x`）、Node.js `24.x`（DSH `0.3.0` 需 `>=24.22.3`）：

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
