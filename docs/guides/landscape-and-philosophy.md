# 设计理念与同类项目对比

> 本文面向正在评估工具选型的开发者与 AI Agent 产品设计者，介绍 Superagent Fleet 的设计原则、与同类开源方案的对比以及产品边界。

---

## 一、核心设计原则

Superagent Fleet 围绕五个简单的原则来设计：

1. **优先呈现需要人关注的事**
   并行处理多个项目时，最缺的不是再多一个聊天框，而是一眼看清现在该管哪件事。主控台把等待审批或提问的会话放在最前面，不重要的状态尽量退后；点击待办或 AI 建议永远只把草稿填进输入框，不替用户直接发送。
2. **复用 DSH 原生能力，不另造平行系统**
   DSH 本身已经做好了原生会话、审批卡片、提问交互、右侧边栏文档编辑与工作区管理。Fleet 只补齐跨项目的入口调度和全局视图，不重造工单状态机、聊天输入框或第二套编辑器。
3. **保持工作区会话上下文干净，显式 `@Bot` 才按需注入**
   自动路由跳进某个项目会话时，只带去你的原话，绝不塞入其他项目的记忆或冗长模板；只有用户主动 `@Bot`（项目 Bot 或专家 Bot）时，才会在折叠上下文注入极轻 L0 索引地图供 `fleet_bot_read` 按需提取，用户气泡本身保持零污染。
4. **记忆纯文本、本地可控、不绑定单一工具**
   项目记忆属于代码仓库和用户本人，不应该锁在黑盒向量库或云端服务里。用 Git 可追踪、人类直接可读可改的纯 Markdown 文件保存 `.memory/`，让 DSH、Claude Code、Codex、Cursor 和 Antigravity 都能无缝接手同一份记忆。
5. **按任务选模型，且只影响当前会话**
   快问快答、日常开发和复杂架构设计适合不同的模型与推理强度。快速路由模型在 450ms 内一次判断目标工作区与建议档位，并且只在新建会话时局部生效，不修改用户的全局默认模型。

---

## 二、与同类项目和方案的对比

Superagent Fleet 在设计时吸收了多类开源项目与记忆研究中的实用做法，同时针对「个人同时管理 3–20 个本地工作区」这一具体场景做出了取舍：

### 阵营 A：DSH 生态与多 Bot 协作方案

#### 1. DeepSeek 官方 [`dsh-superagent-prototype`](https://github.com/deepseek-ai/dsh-superagent-prototype)
- **对方定位**：面向**单个 GitHub 仓库**的事件驱动后台 Agent（监听 Issue/PR/CI，飞书可选接入，后台处理并提 PR）。
- **借鉴之处**：尽量少打扰用户的理念、面板只呈现需要人拍板的事、操作前透明确认。
- **核心区别**：官方原型聚焦单仓库后台自动处理；Fleet 面向**个人多本地工作区（代码仓库 + 周报/运营/调研等日常目录）的交互式高频切换**，提供统一首屏主控台、一句话路由、局部选模型和跨项目状态总览。

#### 2. [`OpenMausBot`](https://github.com/milind-soni/OpenMausBot) · [`Fei2411/DS-Bot`](https://github.com/Fei2411/DS-Bot) · [`rlaope/deepseek-bot`](https://github.com/rlaope/deepseek-bot)
- **对方定位**：把多个 Agent 包装成「聊天联系人 / 数字员工」，各自拥有长期对话，支持 Bot 之间群聊协作。
- **借鉴之处**：用独立目录封装专长和权限、用 Markdown 保存可读记忆、检索不到就如实说明而不硬编。
- **核心区别**：聊天群形态在做研发或写文档时容易出现 Bot 互相客套、上下文失控的问题。Fleet **把项目记忆放回工作区 `.memory/`，并把项目 Bot 与专家 Bot 统一为可随处 `@` 召唤的知识代理**——平时不互聊，需要跨项目借脑或多专家会诊时通过 `@Bot` 挂载 L0 轻指针按需读取，讨论完走保守提案确认各自沉淀记忆。

#### 3. [`OpenManus`](https://github.com/FoundationAgents/OpenManus) 及通用多 Agent 编排框架（AutoGen / CrewAI / MetaGPT）
- **对方定位**：面向复杂任务的通用多角色规划与 ReAct 编排框架。
- **借鉴之处**：规划与执行分离、外部能力通过标准接口接入。
- **核心区别**：重型编排框架习惯用预设流程图、固定角色剧本和中间状态机包住每一次执行，在日常开发里显得过重且束缚手脚。Fleet 不在日常任务外层套重型编排器，让 DSH 原生 Agent 保持完整执行自由。

---

### 阵营 B：长期记忆研究与独立记忆中间件

#### 4. Anthropic 记忆研究（[`Components of Agent Memory`](https://www.anthropic.com/research/components-of-agent-memory) · [`Effective Context Engineering`](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) · Claude Code `CLAUDE.md`）
- **对方定位**：分析上下文膨胀如何降低模型表现，提出渐进加载、离线整理记忆以及「文档即记忆」的思路。
- **借鉴之处**：为 `.memory/` 设定明确的行数上限（`NOW.md` ≤60 行、`architecture/decisions/pitfalls` ≤200 行）和按需读取规则；由宿主代码执行密钥检测与原子写；支持兼容仓库的 `AGENTS.md` 引导。
- **核心区别**：单仓 `CLAUDE.md` / `AGENTS.md` 偏静态规则，既无法在首页聚合 10+ 个项目的最新状态，也没有区分「覆盖更新（热记忆）」「只追加（时间线）」和「完整讨论归档（`episodes/`）」。`episodes/` 把结论和原始讨论分成上下两段，平时工作不加载，需要复盘时再按链接打开，兼顾上下文干净与信息完整。

#### 5. Google 记忆体系（Gemini Agent 四类记忆 · [ADK `Session / State / Memory`](https://google.github.io/adk-docs/sessions/memory/)）
- **对方定位**：按会话、语义、情节、程序四类管理记忆，支持接入内存或云端 Memory Bank / RAG。
- **借鉴之处**：专家 Bot 记忆采用四分法（`rule` 规则 / `profile` 画像 / `experience` 经验 / `belief` 信念），支持手动教导、整理提炼与文档收编三种写入途径。
- **核心区别**：不依赖任何云端托管记忆服务，全部文件 100% 存在本地磁盘，无需额外账号。

#### 6. [`Hindsight`](https://github.com/vectorize-io/hindsight) 与 [`Mnemon`](https://github.com/mnemon-dev/mnemon)
- **对方定位**：前者通过 Docker 独立服务维护四张逻辑记忆网；后者以单个 Go 二进制构建知识库，引入重要度衰减和去重。
- **借鉴之处**：把客观证据和主观推断分开，每条记忆可追溯来源、支持撤回与冲突标记，引入 90 天衰减与去重。
- **核心区别**：无需运行 Docker 容器、数据库或独立守护进程。Fleet 插件包保持零运行时依赖，项目记忆就是普通 Markdown 文件，直接享受 Git 版本控制与跨工具复用。

#### 7. [`Mem0`](https://github.com/mem0ai/mem0) · [`Letta (MemGPT)`](https://github.com/letta-ai/letta) · [`Zep / Graphiti`](https://github.com/getzep/graphiti)
- **对方定位**：通用对话记忆中间件，擅长海量非结构化聊天流的自动向量抽取或时序知识图谱。
- **核心区别**：向量和图谱适合海量客服或伴侣对话；而在个人多工作区场景下，单个项目最核心的记忆通常只有几百行文档——上向量库反而带来召回不稳定、难以手动直接修改、换工具带不走的额外复杂度。分层纯文本文件更直接可控。

---

### 阵营 C：模型路由与多窗口工具

#### 8. 通用 LLM Gateway / Router（OpenRouter / LiteLLM / RouteLLM）与原生多窗口 IDE
- **对方定位**：Gateway 负责接口层模型路由与计费；多窗口 IDE 负责单项目内深度编辑。
- **核心区别**：API 网关看不到本地工作区目录、`README.md` 名片和 Git 状态，也无法把路由直接变成「打开某个项目的新原生会话 + 按需挂载专家目录 + 局部选好模型」。Fleet 填补的是「个人多项目 AI 入口层」的空白。

---

### 能力对照总览

| 能力维度 | Superagent Fleet | 官方 `dsh-superagent` | 多 Bot 群聊派 (`DS-Bot`/`OpenMausBot`) | 独立记忆中间件 (`Mem0`/`Hindsight`/`Mnemon`) | 原生单仓规则 (`CLAUDE.md`/`AGENTS.md`) |
| --- | :---: | :---: | :---: | :---: | :---: |
| 多工作区统一首屏与全局状态 | ✅ 原生主控台 | ❌ 单仓库 | ⚠️ 侧栏联系人列表 | ❌ 无工作区视图 | ❌ 单窗口视角 |
| 语义路由 + 纠偏记录（`route-log`） | ✅ 0ms 直配 + 450ms LLM | ❌ GitHub 事件触发 | ⚠️ 手动选联系人/@ | ❌ 不涉及 | ❌ 手动切窗口 |
| 会话级三档选模型（不改全局） | ✅ 局部生效 | ❌ 固定模型 | ⚠️ 按 Bot 固定 | ❌ 不涉及 | ❌ 手动切换 |
| 干净会话（不强塞无关上下文） | ✅ 硬隔离 | ⚠️ 绑定 work item 流程 | ⚠️ 注入 Bot 人设长历史 | ⚠️ 向量召回易混入噪声 | ✅ 原生干净 |
| 记忆 Git 原生 & 人类直接可读改 | ✅ 纯 Markdown + 独立 commit | ❌ 无专用活记忆层 | ⚠️ 偏 Bot 私有目录 | ❌ 依赖 DB / 向量 / 图谱 | ✅ 静态规则文件 |
| 分层加载 + 讨论归档（`episodes/`） | ✅ L0/L1/L2 分层 | ❌ | ❌ | ⚠️ 摘要有损或全量检索 | ❌ 无归档分层 |
| 跨工具 / 跨机器便携 | ✅ Skill + 1ms Hook | ❌ 绑 DSH + GitHub | ❌ 绑自身运行时 | ⚠️ 需接 API/MCP 服务 | ✅ 纯文件 |
| 零运行时依赖 & 无后台进程 | ✅ 纯 Node 标准库 | ❌ 需事件集成配置 | ❌ 桌面/多进程 | ❌ 需 DB / Docker / 二进制 | ✅ 无依赖 |

---

## 三、产品边界与后续规划

### 明确不做的事（Non-Goals）

- **不做多 Agent 自动群聊或无人值守循环编排**：Fleet 服务于人主导的多项目协作，不搞自动互聊的 Bot 群。
- **不做云端托管记忆库**：坚持本地文件优先，数据主权归个人和代码仓库。
- **不在会话中途干预用户切换模型**：只在创建会话起点按配置做好初始选择，对话开始后随时可在 DSH 原生界面自由改选。
- **不自动创建隐藏 `git worktree`**：允许同一工作区自由并发多个原生会话，但不擅自替用户建隐藏分支增加 Git 管理负担。

### 后续规划方向

| 优先级 | 方向 | 解决什么问题 | 设计约束 |
| :---: | --- | --- | --- |
| **P1** | **独立 Memory MCP Server（`mcp/memory-server.mjs`）** | 让 Claude Code / Cursor / Antigravity 在读写 `.memory/` 时获得与 DSH 插件一致的密钥拦截、行数告警与独立 `chore(memory)` 提交能力 | 零运行时依赖，复用现有解析与写入模块 |
| **P2** | **路由纠偏管理界面** | 支持在设置页查看 `route-log.jsonl` 命中情况、删除误录样本、一键把高频纠偏转成显式规则 | 保持简洁，不做复杂统计后台 |
| **P3** | **跨设备专家知识库同步方案** | 提供跨机器同步 `~/superagent-fleet/global-memory/experts/` 的规范模板与密钥安全检查指引 | 不绑定特定云盘，继续保持纯目录结构 |
| **P4** | **跟进 DSH 新版宿主能力** | 随着 DSH 升级持续适配新扩展点（例如在「带草稿进输入框」模式下提前预选会话模型） | 不破坏现有无配置开箱体验 |
