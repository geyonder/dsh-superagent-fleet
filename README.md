# Superagent Fleet

**受 [DeepSeek 官方 Super Agent](https://github.com/deepseek-ai/dsh-superagent-prototype) 启发，把 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）变成管理你所有本地项目的个人总控台——只管说一句话和拍板，不用再切目录、翻旧会话、重讲项目背景。**

**[English README](README_EN.md)**｜中文文档

[![Version](https://img.shields.io/badge/version-v0.4.2-blue)](#)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.5-informational)](#快速开始)
[![Runtime Dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen)](#文档导航)
[![Cross-Agent Memory](https://img.shields.io/badge/.memory%2F-DSH%20%7C%20Claude%20Code%20%7C%20Codex%20%7C%20Cursor%20%7C%20Antigravity-purple)](docs/guides/memory-system.md)
[![Blog](https://img.shields.io/badge/blog-%E8%88%B8%E6%89%AC%E5%8F%B7-orange)](https://www.geyonder.com)

> 📝 设计背景与开发复盘：《**[给 DeepSeek Harness 写了个多工作区主控台，顺便把项目记忆做成了跨工具的 Markdown](https://www.geyonder.com/posts/dsh-superagent-fleet-console)**》｜作者博客：**[舸扬号](https://www.geyonder.com)**

![Superagent Fleet 主控台全景](docs/assets/launchpad-overview.png)

---

## 这是什么？

受 **[DeepSeek 官方 Super Agent 文章与原型（`dsh-superagent-prototype`）](https://github.com/deepseek-ai/dsh-superagent-prototype)** 启发——官方原型让单个仓库里的后台 Agent「少打扰人、只把需要拍板的事推到前面」；而 **Superagent Fleet** 把这套理念落到了**个人多工作区日常**（代码仓库、周报、运营文档、调研笔记等）：

它不重造聊天框，也不改变 DSH 的原生对话体验，只在它之上加一层**全局总控台**（桌面端与**手机移动端**同样顺手）：

| 以前在多个本地项目间用 DSH | 装上 Superagent Fleet 之后 |
| --- | --- |
| 来回切目录 → 翻旧会话 → 重新解释一遍项目背景 | 打开即全局，**说一句话自动路由进对的工作区开干**，不用先翻目录 |
| 很难一眼看清哪个项目跑完了、哪个卡住等你拍板（手机上更难切） | 跨工作区的**待确认 / 未读 / 运行中**会话一屏收拢，手机端顺手点 |
| 项目经验散在各自聊天记录里，换 Claude Code / Cursor / Codex 就「失忆」 | 任意会话随时 **`@其他项目` 或 `@专家 Bot` 借脑**；纯 Markdown `.memory/` **换工具照样接着用** |

---

## 核心功能

### 1. 一个界面，管理所有工作区和会话
打开 DSH 默认进入 Fleet 主控台（设置页可切回原生首屏），在一个页面里看清全局：
- **所有会话状态一目了然**：集中展示跨工作区的待确认（等你审批/回答）、刚跑完未读、后台运行中以及近期已完成的会话，随时点进去接着聊；在任意会话里点顶栏 **`[🏠 Fleet]`** 就能一键回到全局。
- **项目近况全貌**：汇总各项目的当前主线、待办与 Git 未提交改动；需要时可点 **`✨ AI 梳理全貌`** 生成跨项目简报（点待办或建议会先带草稿进目标输入框，由你确认后再发）。

### 2. 一句话直达目标工作区
想到一件事不用先翻目录再建会话——直接在主控台说一句话（或点一下项目胶囊），自动判断该去哪个工作区并带着原话打开原生会话；没有明确项目归属的临时杂事会进统一的临时沙箱，不弄乱业务目录。
- **默认零配置可用**：直接复用 DSH 当前默认模型做路由；
- **按需扩展**：可单独指定更轻快的路由模型，也可按需开启「按任务难度为当前会话选用不同模型」（只作用于当前会话，不改 DSH 全局默认）。

![一句话语义路由与纯净跳转演示](docs/assets/smart-routing-demo.gif)

### 3. 跨工具通用的项目记忆（`.memory/`）
设计目标是让你每一句话新开个会话就行，不再纠结历史工作上下文的问题。在需要长期沉淀的项目目录里，用纯 Markdown 文件维护项目现状（`NOW.md`）、架构、关键决策、踩坑记录和讨论归档：
- 既是 Agent 进场时的按需上下文，也直接驱动主控台首页的项目全貌；
- 不绑定 DSH，配合仓库自带的全局 Skill，可以在 **DSH、Claude Code、Codex、Cursor、Antigravity** 之间共用同一份记忆。

![Bot 中心查看项目 .memory/ 分层记忆与讨论归档](docs/assets/memory-workflow.png)

### 4. 随时 `@` 召唤的 Bot 知识库
把不属于单一项目的通用经验（架构规范、安全清单、写作风格等）整理成**专家 Bot**，同时每个已接管项目本身也可以作为**项目接口人**；在任意对话里直接 `@` 它们就能跨项目借脑，或者拉多位专家一起会诊并在确认后各自沉淀经验。

---

## 使用前请注意：对项目的侵入性

在决定是否使用之前，有一件重要的事需要提前说清楚：**本插件的记忆功能对项目目录是有侵入性的。**

这是因为我选择把项目记忆以纯 Markdown 文件直接放进项目目录（而不是锁在外部数据库或某个插件私有存储里），以换取「人类可读可改、Git 可追踪、换任何 AI 工具都能接着用」。具体影响分两档，完全由你按需决定：

- **仅「接管工作区」→ 零侵入**：只用于主控台总览、Git 状态查看与一句话路由，**不会改动原目录里的任何文件**。
- **开启「`.memory/` 记忆」→ 有侵入**：
  - 会在项目根目录新增 `.memory/` 目录（存放协议、现状、决策、踩坑与归档文件）；
  - 默认会在根目录 `AGENTS.md` 追加 2 行引导（原有 `AGENTS.md` 会自动备份到控制目录）。
- **多人协作仓库的折中方案**：如果你想在团队仓库里用记忆、但不想把文件提交到远端，开启时可以选择**不改 `AGENTS.md`**，并将 `.memory/` 加入本地 `.git/info/exclude`，做到对远程仓库不可见。

> 如果你非常介意项目仓库里出现额外的 Agent 目录，且日常固定只用某一款 AI 工具，那么该工具内置的记忆或独立记忆插件可能更适合你；如果你和我一样经常在多个 AI 工具间切换、希望项目记忆跟着仓库走，这个取舍会非常顺手。

---

## 灵感来源与设计取舍

这个项目站在了很多优秀文章与开源作品的肩膀上。以下列出主要借鉴的思路，以及因为我的个人场景和约束所做的**不同取舍**：

- **[DeepSeek Super Agent 文章与官方原型（`dsh-superagent-prototype`）](https://github.com/deepseek-ai/dsh-superagent-prototype)** — **本项目的直接起点**  
  整个项目最初就是受 DeepSeek 关于 Super Agent 的文章与官方原型启发而做的，尤其认同「尽量少打扰人、只把需要人拍板的事推到前面」的交互理念。**取舍在于**：官方原型更侧重面向单个 GitHub 仓库的事件驱动后台 Agent，而我日常是交互式高频切换多个本地目录，因此把它做成了面向个人多工作区的统一主控台与入口层。
- **Anthropic 的上下文工程与记忆实践（[`Effective Context Engineering`](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) · [`Components of Agent Memory`](https://www.anthropic.com/research/components-of-agent-memory)）**  
  Anthropic 的这几篇文章把上下文膨胀、按需渐进加载和文档即记忆讲得非常透彻，`.memory/` 的分层与行数预算直接借鉴了这些思路。**取舍在于**：我不想这套方法只能在 Claude Code 里生效，希望在 DSH、Codex、Cursor、Antigravity 等任何 Agent 里都能用，所以把它抽离成了工具无关的纯 Markdown 约定。
- **专业记忆项目（[Mem0](https://github.com/mem0ai/mem0) · [Hindsight](https://github.com/vectorize-io/hindsight) · [Mnemon](https://github.com/mnemon-dev/mnemon) · [Letta](https://github.com/letta-ai/letta) 等）**  
  这些记忆工具在自动抽取、事实与推断分离、重要度衰减等方面设计得很深入，本项目也吸收了其中的部分理念。**取舍在于**：独立记忆服务或绑定单一插件的方案，一旦换了 AI 工具或脱离该插件，积累的记忆就很难直接复用或手动维护。为了彻底摆脱工具锁定，加上我的工作台强依赖记忆机制需要深度定制，所以我暂时放弃了向量库和后台服务，选择把记忆放进项目目录里（代价就是前面提到的项目侵入性）。
- **社区多 Bot 方案（[DS-Bot](https://github.com/Fei2411/DS-Bot) · [OpenMausBot](https://github.com/milind-soni/OpenMausBot) 等）**  
  借鉴了「用独立目录封装领域知识与 Markdown 记忆」的思路。**取舍在于**：我不想把工作区做成常驻聊天群，而是保留每个项目原生会话的干净独立，只在需要跨项目借脑或专家会诊时通过 `@Bot` 按需引入。

> 更完整的设计思考与边界说明，见 **[灵感来源与设计取舍](docs/guides/landscape-and-philosophy.md)** 与博客长文《**[给 DeepSeek Harness 写了个多工作区主控台，顺便把项目记忆做成了跨工具的 Markdown](https://www.geyonder.com/posts/dsh-superagent-fleet-console)**》（个人博客 **[舸扬号](https://www.geyonder.com)**）。

---

## 快速开始

### 1. 安装插件

- **环境要求**：DSH `>= 0.2.2-rc.5`、Node.js `24.x`

从 npm 一行安装（推荐）：

```bash
dsh plugin --profile web add dsh-superagent-fleet
dsh web
```

- **DSH Desktop 或已装 `dsh-market` 的用户**：也可直接在界面打开 **插件 → 添加插件**（或在 **Plugin Market** 中搜索 `dsh-superagent-fleet`）一键安装并启用。

或者从源码克隆本地链接安装（适合参与开发与二次定制）：

```bash
git clone https://github.com/geyonder/dsh-superagent-fleet.git
dsh plugin --profile web add 'dsh-superagent-fleet@link:/绝对路径/dsh-superagent-fleet/package'
dsh web
```

### 2. 三步上手

1. **确认控制目录**：打开 DSH 默认进入 Fleet 主控台，首次确认三个默认目录（控制目录 `~/superagent-fleet/`、全局知识库 `global-memory`、统一沙箱 `fleet-sandbox`）。
2. **接管工作区**：在「**工作区**」页一键接管常用目录（此时不改原目录文件）；确实需要长期沉淀的项目再按需点「**开启记忆**」。
3. **一句话出发**：在主控台输入想法或点项目胶囊，直接进入对应工作区的原生会话；在任意会话里随时可以 `@专家Bot` 或 `@其他项目` 借脑。

### 3. （可选）在其他 AI 工具里共用 `.memory/`

> 💡 **真实样板间**：本插件自身就是用这套 `.memory/` 协议跨工具接力开发出来的——作者的自用仓库已用该协议维护数周，真实记忆（含踩坑、决策因果与演进时间线）而非空壳演示，后续会以博客文章配截图展示。
>
> 🔧 **暂时不用 DSH / 未升级 Node 24？** `.memory/` 记忆协议本身与 DSH 无关，可单独在 Claude Code / Cursor / Codex / Antigravity 里先用起来（见下方脚本）。

```bash
node skills/workspace-memory/install.mjs --dry-run   # 预览探测到的全局 Skill 目录
node skills/workspace-memory/install.mjs             # 一键软链安装并打印 Hook 配置片段
```

---

## 文档导航

### 面向使用者
| 文档 | 说明 |
| --- | --- |
| **[上手指南与日常工作流](docs/guides/getting-started.md)** | 安装、目录确认、工作区接管、模型设置与日常用法 |
| **[灵感来源与设计取舍](docs/guides/landscape-and-philosophy.md)** | 项目缘起、借鉴的思路、关键取舍（含侵入性）与明确不做的事 |
| **[智能路由、模型分档与 `@Bot` 知识库](docs/guides/routing-and-bots.md)** | 路由配置、偏好规则、按难度选模型与 `@Bot` 使用详解 |
| **[工作区记忆（`.memory/`）与跨工具同步](docs/guides/memory-system.md)** | 按需开启、多人仓库无痕模式、分层规则与跨工具 Skill 安装 |

### 面向开发者与维护者
| 文档 | 说明 |
| --- | --- |
| **[命令、工具、接口与开发手册](docs/guides/reference.md)** | 斜杠命令、19 个模型工具、46 条 HTTP 接口、目录结构与测试命令 |
| **[内部产品规格说明](docs/产品说明.md)** · **[命令、工具、接口与源码架构](docs/guides/reference.md)** | 对象模型、交互契约、权限边界与源码模块说明 |

---

## 作者与协议

- **作者博客**：**[舸扬号（www.geyonder.com）](https://www.geyonder.com)**
- **开源协议**：**[MIT License](LICENSE)**

如果你也经常同时在多个本地目录间切换，欢迎点个 **Star** 关注后续迭代，或在 [Issues](https://github.com/geyonder/dsh-superagent-fleet/issues) 分享你的工作流与建议。
