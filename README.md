# Superagent Fleet

**为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）增加多工作区统一主控台、一句话智能路由与跨工具项目记忆。**

> **统一启动主控台 · 一句话直达工作区 · 按需分档选模型 · 跨工具 `.memory/` 记忆层**

[![Version](https://img.shields.io/badge/version-v0.4.0-blue)](#)
[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.5-informational)](#快速开始)
[![Runtime Dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen)](#安全与边界)
[![Cross-Agent Memory](https://img.shields.io/badge/.memory%2F-DSH%20%7C%20Claude%20Code%20%7C%20Codex%20%7C%20Cursor%20%7C%20Antigravity-purple)](docs/guides/memory-system.md)

![Superagent Fleet 主控台全景](docs/assets/launchpad-overview.png)

---

## 为什么需要 Superagent Fleet？

无论是每天维护十几个代码仓库的**工程师**，还是同时处理周报、运营排期、调研笔记的**产品与运营人员**，只要手头并行 **3–20 个独立目录**，单窗口 AI 工具很快就会遇到四个问题：

1. **分散在不同目录里，状态看不清**：哪个项目正卡在审批或提问等你回复？哪个刚跑完？哪些文件夹还有没处理的待办和未提交代码？
2. **每次切换都要重找目录**：临时冒出一个想法（比如「汇总本周渠道数据写周报」或「修一下官网导航间距」），得先找目录、新建对话、再重新铺垫背景；随手问杂事又容易弄乱项目会话。
3. **上下文难以恰当保留**：要么每次开新对话都得重头讲背景，要么把大段规则硬塞进上下文反而让模型变笨；换台电脑或换个 AI 工具（Claude Code / Codex / Cursor / Antigravity），积累的上下文更是带不走。
4. **跨项目经验没地方放**：周报格式规范、评审清单、个人写作习惯不属于某个单一项目，塞进全局提示词又会拖慢每一轮无关对话。

**Superagent Fleet 的思路很简单：把入口收拢，把干扰去掉。**

它不另起炉灶做工单系统，也不改变 DSH 原生对话体验，只在 DSH 之上做好三件事：
- **看清全局**：打开 DSH 默认进入统一主控台，集中查看跨项目会话状态、`.memory/NOW.md` 主线与 Git 未提交改动；
- **一句话直达**：说一句话，停手 450ms 内自动判断去哪个工作区（可按需按任务难度切换当前会话模型），直接带着原话进入原生会话；
- **可带走的记忆**：用纯 Markdown + Git 管理的 `.memory/` 保存项目长期记忆，并把跨项目经验放进独立的专家 Bot 目录。

```mermaid
flowchart LR
  U["你的一句话 / 点击项目胶囊"] --> L["Omni-Launcher 主控台\n0ms 名称直达 · 450ms 快速模型语义路由"]
  L -->|"识别目标工作区\n(支持偏好规则 + route-log.jsonl 纠偏)"| D{"打开方式"}
  D -->|"明确工作区 + 任务"| S1["目标工作区原生会话\n可选按难度选 fast / standard / deep\n只传原话，不掺杂其他项目上下文"]
  D -->|"纯导航 / 点待办"| S2["目标空白会话 / 预填草稿\n只进输入框，绝不代发"]
  D -->|"无明确归属"| S3["fleet-sandbox 统一沙箱\n不弄乱业务工作区"]
  E["+ @专家 Bot（可选）\n跨项目独立知识目录"] -. 按需挂载 .-> S1
  S1 <-->|"按需读写 L0→L1→L2"| M[".memory/ 项目记忆\nNOW / decisions / pitfalls / timeline / episodes"]
  M -->|"零 Token 聚合 + 按需 AI 梳理"| L
```

---

## 核心功能

### 1. 统一主控台与「只填草稿，不代发」
打开 DSH 默认进入 Fleet 主控台（可在设置页切回原生首屏），页面分为三块：
- **Omni-Launcher 发射台**：输入想法时实时预览命中的工作区；点击快捷胶囊直接进入；支持「带草稿进输入框 ↗」「🧪 临时沙箱」以及按需勾选「`+ @专家`」（例如 `@文风与汇报顾问`）。
- **会话与任务动态**：按需要你关注的优先级置顶 **`等你拍板`**（等待审批或回答）→ **`刚跑完未读`** → **`后台运行中`**，下方保留 **近期已完成（含沙箱会话与最后回复摘要）**。
- **项目记忆全貌 + 按需 `✨ AI 梳理全貌`**：零 Token 汇总各已接管工作区的 `.memory/NOW.md` 主线、待办清单与 Git 未提交改动。点击任意 `□ 待办`、`N 未提交改动` 或 AI 梳理建议项，**只会把草稿填进目标工作区输入框**，确认后再由你手动发送。

![点击待办只带草稿进目标输入框](docs/assets/draft-in-box-demo.gif)

### 2. 一句话智能路由与顶栏一键返回
结合「**即时名称匹配 + 快速模型语义判断**」两套机制：
- **0ms 纯导航直达**：输入「去官网改版看看」「打开周报库」等导航语句时，立即打开目标工作区的空白原生会话，不发多余消息。
- **450ms 语义判断**：停手 450ms 后，调用轻快的路由模型一次性判断目标工作区并给出简短理由，能区分「只是顺口提到某项目」和「真正要在哪干活」。
- **不掺杂无关上下文**：跳转新建会话时只带你的原话，不注入其他工作区的记忆或冗长模板；会话顶栏常驻工作区徽标与 **`[🏠 Fleet]`** 返回按钮，智能路由跳转后前 6 秒下方还会短暂出现可关闭的去向提示条（支持一键「回主台重选」）。
- **越用越准的纠偏记录**：可在设置里写自然语言偏好规则；每次你手动改选了系统推荐的工作区，都会记入 `routing/route-log.jsonl`，供后续路由参考。

![一句话语义路由与纯净跳转演示](docs/assets/smart-routing-demo.gif)

### 3. 默认零配置可用，按需开启按难度切模型
设置页分为清晰的两层，不用一上来填复杂表单：
- **默认零配置就能路由**：不配置任何模型时，直接复用 DSH 当前默认模型判断工作区；如果希望预览更快、省下主力模型额度，只需单独为「路由判断模型」选一个响应最快的模型。
- **按需开启「按任务难度自动切换会话模型」**：默认关闭，首页保持简洁；开启后只需全局配一次 `⚡ 快速` / `● 标准` / `🧠 深度`（留空则回退 DSH 默认），发射台才会显示带真实模型名的档位按钮（如 `⚡ 快速 · qwen3.8-flash…`）。建会话时**仅写入当前会话的局部设置，绝不改动 DSH 全局默认模型**。

| 你的需求 | 怎么配置 | 实际效果 |
| --- | --- | --- |
| **只想省心：自动进对工作区** | **全留空（零配置）** | 复用 DSH 默认模型路由，界面不出现多余档位按钮 |
| **路由更快：秒出预览不占主力额度** | 只选一个 **路由判断模型** | 450ms 快速定位工作区，进会话仍用 DSH 默认模型 |
| **按难度分配模型：简单活省钱、复杂活上强模型** | 打开 **按任务难度自动切换会话模型**，选配 2–3 档模型 | 路由时顺便判定难度并切换当前会话模型，也可在发射台手动覆盖 |

![两层简洁的智能路由与模型设置](docs/assets/settings-routing.png)

### 4. 跨工具通用的 `.memory/` 项目记忆
Fleet 把「接管工作区」和「启用项目记忆」拆成两件独立的事：
1. **自动发现**：直接读取 DSH 已登记的工作区，不另建第二套目录台账。
2. **无改动接管**：一键接管后只读提取 40–80 字 `README.md` 摘要作为路由名片，**不改动原目录里的任何文件**。
3. **按需启用 `.memory/`**：只在需要长期沉淀的项目里写入 `.memory/PROTOCOL.md` 和可选的 2 行 `AGENTS.md` 引导（原 `AGENTS.md` 自动备份到控制目录 `backups/`），不生成写满「待补充」的空文件；也支持完全不改 `AGENTS.md` 并配合 `.git/info/exclude` 做到对远程仓库零痕迹。
4. **分层管理、按需加载**：
   - **热记忆**：`NOW.md`（≤60 行，同时驱动主控台全貌）、`architecture.md`、`pitfalls.md` 原地更新，只保留当前最新状态；`decisions.md` 记录关键取舍与变更原因；
   - **演进线**：`timeline.md` 只追加不删旧；
   - **完整归档（`episodes/`）**：上半部分记专题结论与被否决方案，下半部分留原始讨论精华，**平时开发不加载**，需要复盘时顺 `timeline.md` 链接打开，对外开源时可一键排除。
- **多工具共用**：仓库自带独立的 [`skills/workspace-memory/`](skills/workspace-memory/SKILL.md) 全局 Skill 与 1ms 条件 Hook，在 **DSH、Claude Code、Codex、Antigravity、Cursor** 之间共用同一套 `.memory/` 文件。

![Bot 中心查看项目 .memory/ 分层记忆与讨论归档](docs/assets/memory-workflow.png)

### 5. 跨项目专家 Bot
- 项目 Bot 与跨项目专家 Bot 共用统一的目录模型（`bot.json` 注册卡 + 独立目录：`AGENTS.md` 索引 + 专题 `.md` + `archive/`）。
- 适合沉淀 `@文风与汇报顾问`、`@产品评审官`、`@架构顾问` 等跨项目经验；支持复制收编零散 Markdown 笔记、定期整理记忆、重要度衰减与撤回，并可直接复用 DSH 原生右侧边栏查看和编辑文档。

### 6. 清晰的边界与降级策略
- 找不到明确归属时进入 **`fleet-sandbox`**；置信度低于 `0.5` 时返回多个候选让你自己选；路由模型不可用时自动退回名称匹配或手动点选，绝不瞎猜。

---

## 与同类工具的区别

Superagent Fleet 借鉴了 **DeepSeek 官方原型**、**Anthropic** 的上下文工程实践、**Hindsight / Mnemon** 的事实与推断分离思想，以及 **DS-Bot / OpenMausBot** 的目录式 Bot 设计，专注于解决「个人同时处理多个本地工作区」的问题：

| 对照对象 | 它的定位与长处 | Superagent Fleet 借鉴了什么 | 关键区别 |
| --- | --- | --- | --- |
| **[`dsh-superagent-prototype`](https://github.com/deepseek-ai/dsh-superagent-prototype)**<br>*(DeepSeek 官方研究原型)* | 面向**单个 GitHub 仓库**的事件驱动后台 Agent（监听 Issue/PR/CI） | 尽量少打扰人、只把需要确认的事推到前面 | Fleet 面向**个人 3–20 个本地工作区（代码、周报、调研等）的日常高频切换**，提供统一主控台、一句话路由、按难度选模型与跨项目全貌 |
| **[OpenMausBot](https://github.com/milind-soni/OpenMausBot) / [DS-Bot](https://github.com/Fei2411/DS-Bot) / [deepseek-bot](https://github.com/rlaope/deepseek-bot)**<br>*(多 Bot 联系人 / 群聊派)* | 每个 Bot 像聊天联系人一样拥有常驻会话，可拉群协作 | Bot 目录化封装、Markdown 可读记忆、找不到就明说 | Fleet **不把项目做成常驻聊天群**，而是以「工作区目录」为中心、每次带着纯净上下文开原生会话，避免多 Bot 串台 |
| **Claude Code `CLAUDE.md` / 原生 IDE 多窗口**<br>*(单仓规范派)* | 通过根目录规则文件约束单个仓库的 Agent 行为 | 文档即记忆、完全尊重仓库自带 `AGENTS.md` | 单仓规则缺少**跨项目全局视图**、语义路由与分层归档；Fleet 在保留纯文件兼容性的同时补齐多项目调度与跨 5+ 工具的记忆协议 |
| **[Mem0](https://github.com/mem0ai/mem0) / [Letta](https://github.com/letta-ai/letta) / [Zep](https://github.com/getzep/graphiti) / [Hindsight](https://github.com/vectorize-io/hindsight) / [Mnemon](https://github.com/mnemon-dev/mnemon)**<br>*(独立记忆服务 / 向量图谱派)* | 自动从对话抽取记忆，依赖向量库、知识图谱或独立二进制服务 | 区分客观事实与主观推断、来源可撤回、重要度衰减 | 向量库和独立服务对个人工作区来说运维偏重、黑盒难审。Fleet 采用 **零依赖纯 Markdown + 独立 `chore(memory)` Git 提交**，随时可读可改 |
| **LiteLLM / OpenRouter / 通用 LLM Router**<br>*(API 网关路由派)* | 请求级模型路由、限流与成本优化 | 按任务难度选模型、降本提速 | 通用网关不了解本地工作区、README 摘要和个人路由习惯；Fleet 把**工作区定位 + 可选分档 + 纠偏记录**合为一次轻量判断 |

> 想进一步了解设计取舍与同类项目逐一对比，请看 **[设计理念与同类项目对比](docs/guides/landscape-and-philosophy.md)**。

---

## 快速开始

### 1. 安装插件

- **环境要求**：DSH `>= 0.2.2-rc.5`、Node.js `24.x`

```bash
git clone <你的仓库地址> dsh-superagent-fleet
dsh plugin --profile web add '@local/superagent-fleet@link:/绝对路径/dsh-superagent-fleet/package'
dsh web
```

### 2. 四步开始使用

1. **首次启动确认目录**：打开 DSH 后默认进入 Fleet 主控台，确认三个默认目录路径：「主控制目录（`~/superagent-fleet/`）」「全局知识库（`global-memory`）」「统一沙箱（`fleet-sandbox`）」。
2. **接管常用工作区**：切到「**工作区**」页一键接管你的项目文件夹（代码仓、周报目录、调研库均可），自动提取 `README.md` 摘要，**不改原目录文件**；需要沉淀长期记忆的项目再按需点「**开启记忆**」。
3. **（可选）配置路由模型**：默认零配置就能用；也可以在「**设置 → 智能路由与模型**」单独把「路由判断模型」设成最快的模型并点「**测试路由模型**」。需要按难度切换会话模型时再打开对应开关。
4. **一句话出发**：

| 你做 / 你说 | Fleet 的处理 |
| --- | --- |
| 点工作区胶囊，或输入「去团队周报库看看」 | **0ms 直达**，直接打开目标工作区的空白原生会话 |
| 「帮我汇总本周渠道数据，起草周五的团队周报」 | 450ms 判断命中「团队周报与运营排期」，带着原话打开新原生会话并跳转 |
| 「帮我重构官网移动端导航并补响应式测试」 | 命中「官网前端改版」（若开启了按难度切模型，则只为该会话选深度模型） |
| 「帮我把这 3 段会议记录整理成表格要点」 | 无特定工作区归属，自动转入 **`🧪 fleet-sandbox`**，不弄脏业务项目 |
| 在项目全貌点某条 `□ 待办` 或 `2 未提交改动` | **只把草稿填进目标输入框**，由你核对后再发送 |
| 聊到一半想回全局看其他项目 | 点会话顶栏 **`[🏠 Fleet]`**（有待确认或未读会话时会亮数字角标） |

### 3. （可选）在其他 AI 工具里共用 `.memory/`

即使不在 DSH 中，也可以把仓库里的跨工具记忆 Skill 与 1ms 条件 Hook 安装到本机：

```bash
node skills/workspace-memory/install.mjs --dry-run   # 预览探测到的全局 Skill 目录
node skills/workspace-memory/install.mjs             # 一键软链安装并打印 Hook 配置片段
```

---

## 安全与边界

- **零运行时依赖**：`package/` 仅使用 Node.js 标准库；前端 `client.js` 单文件自包含，复用 DSH 原生亮/暗主题样式并支持中英双语。
- **严格的权限隔离**：`fleet_jump`、工作区接管、记忆开启等写操作仅允许在主工作区会话调用；专家 Bot 会话仅限操作自己的知识目录。
- **不串台、不篡改全局**：硬禁止把项目 Bot 当成跨项目专家注入其他会话；不修改你的 DSH 全局默认模型；所有待办和 AI 建议一律只填草稿、不自动发送。
- **敏感信息拦截**：路由名片、`AGENTS.md` 与 Git 工程 `.memory/` 会拦截 API Key、私钥、Bearer Token、带凭据 URL 等 8 类常见密钥；专家知识目录遇疑似凭据会触发警告，需手动确认才会保留。

---

## 文档导航

| 文档 | 内容说明 |
| --- | --- |
| **[设计理念与同类项目对比](docs/guides/landscape-and-philosophy.md)** | 五条核心设计原则、同类项目逐一对比、产品边界与后续规划 |
| **[上手指南与日常工作流](docs/guides/getting-started.md)** | 安装、首次目录确认、接管工作区、模型设置与四种日常用法 |
| **[智能路由、模型分档与专家 Bot](docs/guides/routing-and-bots.md)** | 0ms 直配 + 450ms 语义路由原理、纠偏学习、三档局部选模型、项目名片与专家 Bot |
| **[工作区记忆（`.memory/`）与跨工具同步](docs/guides/memory-system.md)** | 按需开启、无痕接入、分层结构与行数控制、跨工具 Skill 与 Hook 安装 |
| **[命令、工具、接口与开发手册](docs/guides/reference.md)** | 2 条命令、18 个模型工具、45 条 HTTP 接口、目录结构、常见问题与测试命令 |
| **[产品规格说明](docs/产品说明.md)** · **[插件包架构](package/README.md)** | 系统对象模型、交互边界与插件代码模块说明 |

---

## 后续计划

- **当前已提供（v0.4.0）**：统一主控台与「只填草稿」交互、0ms 直配 + 450ms 快速模型语义路由、`route-log.jsonl` 纠偏、可选三档局部选模型、跨工具 `.memory/` 记忆协议与目录型专家 Bot。
- **近期规划**：独立零依赖 **Memory MCP Server**（`mcp/memory-server.mjs`），让 Claude Code / Cursor / Antigravity 在读写 `.memory/` 时同样获得代码级密钥拦截、行数预算检查与独立 `chore(memory)` 提交能力。
- **长期探索**：路由纠偏记录可视化管理、跨设备专家知识库同步方案、适配更多 DSH 新版本能力。

---

*如果 Superagent Fleet 帮你理顺了多项目工作流，欢迎 Star、提 Issue 或分享你的使用方式。*
