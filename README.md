# Superagent Fleet

**把 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）从「单仓库对话工具」升级为「多工作区个人 AI 指挥台」。**

> **统一启动主控台（Launchpad） · 快速模型语义路由与三档局部挂挡 · 零污染纯净跳转 · 跨工具 Git 原生 `.memory/` 活记忆层**

[![Version](https://img.shields.io/badge/version-v0.4.0-blue)](#)
[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.5-informational)](#30-秒快速开始)
[![Runtime Dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen)](#工程克制与安全边界)
[![Cross-Agent Memory](https://img.shields.io/badge/.memory%2F-DSH%20%7C%20Claude%20Code%20%7C%20Codex%20%7C%20Cursor%20%7C%20Antigravity-purple)](docs/guides/memory-system.md)

---

## 为什么需要 Superagent Fleet？

当你每天在 **5–20 个真实项目**（代码仓库、调研笔记、运维脚本、个人工具）之间高频切换时，单窗口 AI Agent 会很快遇到四个结构性瓶颈：

1. **多项目失明**：十几个工作区的会话散落各处——哪个正在等你点审批？哪个 10 分钟前刚跑完？哪个仓库还有未提交改动和悬而未决的待办？
2. **启动摩擦与模型错配**：每次冒出一个想法，都要自己找项目、开会话、手动切模型（快问快答浪费深度推理模型，架构重构又忘了换强模型；改完默认模型还会污染下一次会话）；临时提问还总把当前业务仓库弄脏。
3. **上下文的两极陷阱**：要么每次新会话都「失忆」重讲背景，要么用重型编排器硬灌冗长护栏与历史摘要导致「上下文腐烂（Context Rot）」，换台机器或换个 Agent 客户端（Claude Code / Codex / Cursor / Antigravity）更是记忆全丢。
4. **跨项目知识无处安放**：运维手册、架构规范、评审清单不属于任何单个仓库，塞进全局提示词又会拖慢每一轮无关对话。

**Superagent Fleet 的回答只有八个字：聚焦注意，大道至简。**

它不做臃肿的二次工单系统，也不劫持 DSH 原生对话体验，而是站在 DSH 之上做好三件事：
- **看清全局**：打开 DSH 默认落入统一主控台，一眼掌握跨项目会话动态、`.memory/NOW.md` 主线与 Git 脉搏；
- **精准分发**：说一句话，450ms 内由快速模型一次判清「去哪个工作区 + 挂哪档模型」，零污染送进原生会话；
- **活记忆沉淀**：以纯 Markdown + Git 原生的 `.memory/` 协议沉淀项目长期记忆，并把跨项目专长封装为独立目录型专家 Bot。

```mermaid
flowchart LR
  U["你的一句话 / 点选胶囊"] --> L["Omni-Launcher 主控台\n0ms 纯导航直配 · 450ms 快速模型路由"]
  L -->|"一次判定：工作区 + 档位 + 理由\n(偏好规则 + route-log.jsonl 纠偏学习)"| D{"分发策略"}
  D -->|"明确项目 + 任务"| S1["目标项目原生会话\n局部绑定 fast / standard / deep\n只传纯净原话 · 零污染"]
  D -->|"纯导航 / 点待办"| S2["目标空白会话 / 预填草稿\n只进输入框，绝不代发"]
  D -->|"无特定归属"| S3["fleet-sandbox 统一沙箱\n不污染业务仓库"]
  E["+ @专家 Bot（可选）\n跨项目独立知识目录"] -. 按需挂载 .-> S1
  S1 <-->|"按需读写 L0→L1→L2"| M[".memory/ 活记忆\nNOW / decisions / pitfalls / timeline / episodes"]
  M -->|"0-Token 聚合 + 按需 AI 梳理"| L
```

---

## 六大核心亮点（v0.4.0）

### 1. 注意力优先的默认首屏主控台（Launchpad）
打开 DSH 默认直接落入 Fleet 主控台（设置页可随时关回原生首屏），全屏收敛为三大高信噪比区域：
- **Omni-Launcher 一句话发射台**：输入诉求时实时预览目标工作区与建议模型档位；点击工作区快捷胶囊 0 延迟直达；支持「带草稿进输入框 ↗」「🧪 临时沙箱」与「`+ @专家`」按需挂载。
- **会话与任务动态（Live & Recent Activity）**：按注意力优先级置顶 **`等你拍板`**（审批/提问阻塞）→ **`刚跑完未读`** → **`后台运行中`**，下方留存 **近期已完成（含沙箱会话与最后回复摘要）**，任务跑完不再凭空蒸发。
- **项目记忆全貌 + 按需 `✨ AI 梳理全貌`**：零 Token 聚合各已接管项目的 `.memory/NOW.md` 主线、待办清单与 Git 未提交改动；坚守 **「草稿进框」铁律**——点击任意 `□ 待办`、`N 未提交改动` 或 AI 梳理建议项，永远只带预填草稿进入目标工作区输入框，绝不未经确认替你发出。

### 2. 快速模型语义路由 + 越用越懂你的纠偏闭环
彻底砍掉脆弱的关键词/分词打分规则，改用「**确定性直配 + 快速模型语义判定**」双轨引擎：
- **0ms 纯导航直配**：说「去 dsh」「打开 fleet」等纯导航句式，零延迟打开目标空白会话，绝不发一句废话。
- **450ms 一次判定四维度**：停手 450ms 后，通过 DSH 宿主 `llm.prepareCall`（强制低推理档 + prefix-cache 友好提示词 + LRU/TTL/single-flight 缓存）一次输出：`目标工作区`、`备选候选`、`是否纯导航`、`任务难度档位` 与简短中文理由。能分清「随口提到某项目名」与「真正要在哪干活」。
- **诚实不瞎猜**：无明确归属自动进 **`fleet-sandbox`**；置信度 `< 0.5` 返回多候选澄清条；模型不可用时安全降级为名称直配或候选列表。
- **规则 + 纠偏持续对齐**：支持在设置页配置自然语言偏好规则（如「灵感、推演类话题 → my-deep-research」）；每次你手动改选了系统建议的工作区或档位，都会写入 `routing/route-log.jsonl` 并动态作为纠偏示例回注路由器。

### 3. 三档模型动态挂挡，会话局部生效零污染
把好钢用在刀刃上，告别「简单问答也在等深度推理」或「手动切完模型忘改回来」：
- 在设置页直接从 DSH `modelCatalog()` 为 **`⚡ fast（快速）` / `● standard（标准）` / `🧠 deep（深度）`** 分别绑定模型与推理强度（`fast` 兼作路由判定模型），还可给特定项目设定**工作区固定档位**。
- 清晰可控的优先级：`显式切换档位 > 工作区固定档位 > 路由建议档位 > DSH 默认`。
- **绝不篡改全局默认**：在建会话后、发首句前调用 `agent.model.select()` 仅写入当前会话局部 `model/selection` 事件；发射台输入框旁可一键循环覆盖档位。

### 4. 零污染纯净跳转 + 极简顶栏返航
经过真实重度试用后，我们主动砍掉了自建 Task 状态机、5 相位交接流与强插式执行护栏：
- **绝不污染目标会话**：跳转新建工作区会话时只传你的纯净原话，绝不灌注其他项目的 Bot 记忆或冗长模板护栏，100% 尊重目标仓库自带的 `AGENTS.md`；代码层硬拒绝将任何 `project` Bot 混入 `expertBotIds`；同一工作区支持自由并发多会话。
- **把输入框空间还给对话**：会话顶栏嵌入极简工作区徽标（`📁 项目` / `🧪 临时沙箱` / `🏠 主工作区`）与带关注角标的 **`[🏠 Fleet]`** 一键返航钮；输入框上方常态彻底隐藏，仅在智能路由落地前 6 秒亮起轻量去向提示条（可一键「回主台重选」）。

### 5. 四层解耦的 `.memory/` 活记忆协议（不锁定 DSH，跨 Agent 通用）
很多记忆方案要么把记忆锁死在私有数据库，要么一接入就往老仓库塞满空模板。Fleet 将「接管」与「记忆」彻底解耦为四个正交层级：
1. **自动发现**：直接读取 DSH `workspaceRegistry`，绝不维护第二份工作区账本。
2. **零侵入接管**：一键授权路由与 Git 脉搏，只读提取 40–80 字「路由名片」，**零改动目标仓库文件**。
3. **按需开启 `.memory/`**：仅写入 `.memory/PROTOCOL.md` + 可选 2 行极薄 `AGENTS.md` 指针（原文件外置备份至控制目录 `backups/`），**绝不预建「待补充」空壳**；支持「零修改 `AGENTS.md` + `.git/info/exclude`」100% 无痕团队大仓模式。
4. **L0 → L1 → L2 热冷分层 + 双段式冷原片**：
   - **热记忆（Upsert）**：`NOW.md`（≤60 行）、`architecture.md`、`pitfalls.md` 原地覆写只留此刻真相；`decisions.md` 记录「旧 → 新」演进因果；
   - **演进线（Append-only）**：`timeline.md` 只追加永不删旧；
   - **冷原片（`episodes/`）**：单文件上下双段（上半段专题结论与被否决方案 + 下半段原味交锋与关键指令），**开发期严禁读取**，仅复盘时顺 `timeline.md` 链接按需追溯，对外开源一键排除。
- **跨工具跨机一致**：仓库内置独立的 [`skills/workspace-memory/`](skills/workspace-memory/SKILL.md) 全局 Skill 与 1ms 条件 `SessionStart` Hook（无 `.memory/` 零打扰），在 **DSH、Claude Code、Codex、Antigravity、Cursor** 间无缝共用同一份 Git 记忆。

### 6. 统一目录型专家 Bot 与文档收编
- 将项目 Bot 与跨项目专家 Bot 统一为「`bot.json` 注册卡 + 独立目录（`AGENTS.md` 索引 + 专题 `.md` + `archive/`）」。
- 支持 `fleet_bot_ingest_doc` 一键复制收编零散笔记并登记地图、受控「做梦整理（Dreamer）」、重要度衰减与撤回；直接复用 DSH 原生右侧边栏看/改 Markdown，不重造编辑器。

---

## 与同类项目和思路有什么区别？

Superagent Fleet 站在多位先驱的肩膀上——深度吸收了 **DeepSeek 官方原型** 的注意力经济学、**Anthropic** 的上下文工程与做梦整理研究、**Hindsight / Mnemon** 的结构化与宿主监督思想、以及 **DS-Bot / OpenMausBot** 的目录封装理念，同时针对「**多工作区日常高频工程协作**」做出了鲜明取舍：

| 对照对象 | 它的核心定位与长处 | Superagent Fleet 借鉴了什么 | Superagent Fleet 的关键区别 |
| --- | --- | --- | --- |
| **[`dsh-superagent-prototype`](https://github.com/deepseek-ai/dsh-superagent-prototype)**<br>*(DeepSeek 官方研究原型)* | 面向**单仓库**的事件驱动后台自治 Agent（监听 GitHub Issue/PR/CI） | 「注意力经济学」哲学、只呈需要人关注的事、透明化确认 | Fleet 面向**个人 5–20 个本地多工作区的高频交互切换**，补齐了统一首屏主控台、快速模型语义路由、三档局部选模型与跨项目全景 |
| **[OpenMausBot](https://github.com/milind-soni/OpenMausBot) / [DS-Bot](https://github.com/Fei2411/DS-Bot) / [deepseek-bot](https://github.com/rlaope/deepseek-bot)**<br>*(多 Bot 联系人 / 群聊派)* | 每个 Bot 是独立人格与常驻会话，像聊天软件里联系同事或拉群协作 | Bot = 人设 + 记忆 + 权限一体封装、Markdown 可读记忆、召回诚实边界 | Fleet **不把项目封装成常驻聊天群**，而是以「代码工作区」为事实中心、以「原生会话」为一次一目标的纯净容器，避免多 Bot 互聊失控与上下文串台 |
| **Claude Code `CLAUDE.md` / 原生 IDE 多窗口**<br>*(单仓上下文规范派)* | 靠仓库根规则文件规范单仓 Agent 行为，简单直接 | 「文档即记忆」、完全尊重仓库自带 `AGENTS.md` | 单仓规范缺少**跨仓库态势雷达**、语义路由、Upsert/Append 分轨与双段式 `episodes/` 冷原片；Fleet 将其升级为可跨 5+ 工具复用的渐进记忆协议与全局指挥台 |
| **[Mem0](https://github.com/mem0ai/mem0) / [Letta](https://github.com/letta-ai/letta) / [Zep](https://github.com/getzep/graphiti) / [Hindsight](https://github.com/vectorize-io/hindsight) / [Mnemon](https://github.com/mnemon-dev/mnemon)**<br>*(独立记忆服务 / 向量图谱派)* | 自动化抽取对话记忆，支持向量/知识图谱/时序检索或独立二进制监督 | 证据与推断分离、来源可追溯撤回、空闲做梦整理、宿主监督与重要度衰减 | 独立数据库/向量库对个人代码仓而言「黑盒难审、运维偏重、脱离 Git」。Fleet 选择 **零依赖纯 Markdown + 独立 `chore(memory)` Git 提交 + 严格行数预算**，人类随时可读可改、任意 Agent 零冷启动接手 |
| **LiteLLM / OpenRouter / 通用 LLM Router**<br>*(API 网关路由派)* | 请求级模型路由、限流与多厂商成本优化 | 按任务难度分级用模型、降本提速 | 通用网关不懂你的本地工作区结构、README 名片和个人路由偏好；Fleet 把**工作区定位 + 三档模型挂挡 + 纠偏学习**融为一次轻量判定，直接落入 DSH 会话局部模型选择 |

> 想深入了解 12+ 参考项目逐一拆解、我们刻意放弃的反模式，以及从 v0.1 到 v0.4 的四次真实架构演进复盘，强烈推荐阅读：**[产品设计哲学、同类项目深度对比与演进蓝图](docs/guides/landscape-and-philosophy.md)**。

---

## 30 秒快速开始

### 1. 安装插件

- **环境要求**：DSH `>= 0.2.2-rc.5`、Node.js `24.x`

```bash
git clone <你的仓库地址> dsh-superagent-fleet
dsh plugin --profile web add '@local/superagent-fleet@link:/绝对路径/dsh-superagent-fleet/package'
dsh web
```

### 2. 四步开启多工作区指挥台

1. **两阶段知情初始化**：首次启动自动进入 Fleet 主控台，预览并确认「主工作区控制目录（`~/superagent-fleet/`）」「全局知识库（`global-memory`）」「统一沙箱（`fleet-sandbox`）」。
2. **零侵入接管常用项目**：切到「**工作区**」页一键接管仓库，自动提取 `README.md` 路由名片，**不改动仓库任何文件**；需要长期记忆沉淀的项目再按需点「**开启记忆**」。
3. **配置智能路由与三档模型（推荐）**：在「**设置**」页为 `⚡ 快速` / `● 标准` / `🧠 深度` 选好对应模型并点「**测试路由模型**」，按需写下你的自然语言路由偏好规则。
4. **一句话出发**：

| 你做 / 你说 | Fleet 为你做 |
| --- | --- |
| 点某个工作区胶囊，或输入「去 dsh 看看」 | **0ms 直配**，直接打开目标工作区空白原生会话（不发多余消息） |
| 「帮我重构 dsh-superagent-fleet 的路由缓存并补单测」 | 450ms 判定目标仓 + **`🧠 deep`** 档位，建纯净原生会话局部绑定强模型并自动跳转 |
| 「帮我写一段 awk 命令统计 nginx 502」 | 无特定项目归属，自动分流进 **`🧪 fleet-sandbox`** + **`⚡ fast`** 档位 |
| 在项目全貌点击某条 `□ 待办` 或 `3 未提交改动` | **仅带草稿**进入目标工作区输入框，由你核对后再发送 |
| 在某项目聊到一半想切回全局 | 点会话顶栏 **`[🏠 Fleet]`**（有待确认/未读时带角标）一键回主台 |

### 3. （可选）把 `.memory/` 活记忆协议带到 Claude Code / Codex / Cursor / Antigravity

即使不在 DSH 里，你也可以单独安装本仓库内置的跨工具记忆协议 Skill 与 1ms 条件 Hook：

```bash
node skills/workspace-memory/install.mjs --dry-run   # 预览本机探测到的全局 Skill 目录
node skills/workspace-memory/install.mjs             # 一键软链安装并打印 Hook 配置片段
```

---

## 工程克制与安全边界

- **零运行时依赖**：`package/` 仅依赖 Node.js 标准库与 DSH 宿主契约；前端 `client.js` 单文件无构建、严格复用宿主亮/暗主题 `--dsw-*` 设计变量并支持中英双语。
- **主工作区强守卫（Fail-closed）**：`fleet_jump`、工作区接管、记忆初始化与提案核销等写工具仅允许在主工作区会话调用；专家 Bot 自会话严格限制仅操作自身知识目录。
- **零污染与防越权**：硬禁止把 `project` Bot 传入 `expertBotIds`；全局模型设置只读不改；面板所有待办与 AI 建议项一律「只进草稿、不代发送」。
- **密钥分级防护**：路由名片、`AGENTS.md` 与 Git 工程 `.memory/` 硬拒绝明文 API Key、私钥、Bearer Token、带凭据 URL 等 8 类常见密钥；个人专家知识目录正文遇疑似凭据触发 `SECRET_WARNING`，需知情确认方能保留。

---

## 完整文档导航（1 + 5 体系）

| 文档 | 核心内容与阅读场景 |
| --- | --- |
| **[设计哲学、同类对比与演进蓝图](docs/guides/landscape-and-philosophy.md)** | 12+ 同类项目/论文逐一对比、设计第一性原理、四次真实架构演进复盘、Non-Goals 与路线图 |
| **[上手指南与日常工作流](docs/guides/getting-started.md)** | 安装、知情初始化、零侵入接管、三档模型配置、Launchpad 日常用法与顶栏返航 |
| **[快速模型路由、三档选模型与专家 Bot](docs/guides/routing-and-bots.md)** | 0ms 直配 + 450ms LLM 路由内核、纠偏日志闭环、局部挂挡原理、项目名片与目录型专家 Bot |
| **[工作区活记忆（`.memory/`）与跨机同步](docs/guides/memory-system.md)** | 热冷分层、双段式 `episodes/` 原片归档、团队大仓无痕接入、全局 Skill/Hook 安装与开源隔离 |
| **[命令、工具、接口与开发手册](docs/guides/reference.md)** | 2 条命令、18 个模型工具、45 条 HTTP 路由、存储目录布局、排障指南与全量测试命令 |
| **[产品规格说明](docs/产品说明.md)** · **[插件包架构](package/README.md)** | 面向产品设计与维护者的系统对象模型、交互契约与模块骨架 |

---

## 演进路线（Roadmap）

- [x] **v0.3**：零侵入接管与 `.memory/` 彻底解耦、双段式 `episodes/` 冷原片、跨 Agent `skills/workspace-memory/` 包、砍掉重型 Task 状态机升级统一 Launchpad
- [x] **v0.3.1**：Launchpad 三区收敛、「草稿进框」铁律、已完成与沙箱留存、极简会话顶栏徽标
- [x] **v0.4.0**：快速模型语义智能路由、LRU/TTL 缓存与 `route-log.jsonl` 纠偏学习、三档模型会话局部挂挡
- [ ] **v0.5（规划中）**：独立零依赖 **Memory MCP Server**（`mcp/memory-server.mjs`），为 Claude Code / Cursor / Antigravity 提供代码级密钥拦截、行数预算检查与独立 `chore(memory)` 提交工具
- [ ] **远期探索**：路由纠偏可视化管理与统计面板、跨设备专家知识库同步方案、更多 DSH 宿主版本适配

---

*如果 Superagent Fleet 帮你在多项目并行开发中找回了专注与掌控感，欢迎 Star、提 Issue 或分享你的多工作区工作流！*
