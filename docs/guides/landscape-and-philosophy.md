# 灵感来源与设计取舍

> 本文记录 Superagent Fleet 的项目缘起、借鉴了哪些优秀的文章与开源项目，以及围绕「个人多本地工作区」这一具体场景做了哪些权衡与取舍。

---

## 一、项目缘起

Superagent Fleet 最初直接源于 **DeepSeek 关于 Super Agent 的文章与官方原型 [`dsh-superagent-prototype`](https://github.com/deepseek-ai/dsh-superagent-prototype)**。

那篇文章提出了一个很打动人的方向：AI 工具不该让人在十几个窗口里疲于奔命，而应该有一个更克制的统一入口，把真正需要人拍板的事推到前面。顺着这个思路，我结合自己每天在**多个本地目录**（代码仓库、周报、调研笔记、文档库）之间高频切换、并且会混用多个 AI 编程工具的真实习惯，逐步演化出了现在的 Superagent Fleet。

### 为什么这套机制在 DSH 上特别顺手？

用过不少闭源 AI 客户端之后，我有一个很深的体会：闭源产品开箱确实顺滑，但系统提示词塞了什么、记忆什么时候生效、工具怎么调用全是黑盒，不合自己手型也没办法改。

**DSH 是一个完全开放的 Harness**：对话里到底塞了哪些上下文、调用了什么工具、每一步的运行机制全部透明可见，扩展接口也完全敞开。正因为如此，我们才能把这套工作流调成完全顺手的样子，比如：
- 给路由单独挂一个本机小模型（我自己用 `gemma4-4bit` 就够了），不耗主力模型额度；
- 在任意对话里按需 `@Bot` 只注入百字索引，缺哪篇模型自己调只读工具去翻，一眼能看清上下文开销；
- 按个人习惯决定记忆落盘前要不要确认、要不要启用三档选模型。

不是人去迁就黑盒工具，而是把开放的 Harness 调成贴合自己日常的样子，这也是我选择在 DSH 上做这套插件最核心的原因。

---

## 二、借鉴了什么，又为什么做了不同取舍

### 1. DeepSeek Super Agent 文章与 [`dsh-superagent-prototype`](https://github.com/deepseek-ai/dsh-superagent-prototype)
- **借鉴之处**：整个项目的起点。借鉴了「尽量少打扰用户、只把需要确认的事推到前面」「操作前透明确认」的核心交互理念。
- **我们的取舍**：官方原型聚焦于**单个 GitHub 仓库**的事件驱动后台 Agent（监听 Issue/PR/CI 并自动处理）；而我日常更多是面对本地十几个不同类型的目录做交互式高频切换。因此我把重心放到了「一个统一界面管理所有本地工作区和会话 + 一句话直达对应目录」。

### 2. Anthropic 的上下文工程与记忆研究（[`Effective Context Engineering`](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) · [`Components of Agent Memory`](https://www.anthropic.com/research/components-of-agent-memory) · Claude Code）
- **借鉴之处**：Anthropic 关于上下文腐化、按需渐进加载、离线整理记忆以及「文档即记忆」的文章非常扎实。本项目直接借鉴了这套思路，为 `.memory/` 设计了按需分层（热记忆 / 时间线 / 完整归档）和严格的行数预算。
- **我们的取舍**：我不想这套记忆体系只能在 Claude Code 里用。日常除了 DSH，我还会用到 Claude Code、Codex、Cursor、Antigravity，因此我把记忆规范抽离成了纯 Markdown 文件 + 通用 Skill/Hook，让任何支持读文件的 Agent 都能直接接手。

### 3. 专业记忆项目（[`Mem0`](https://github.com/mem0ai/mem0) · [`Letta (MemGPT)`](https://github.com/letta-ai/letta) · [`Zep / Graphiti`](https://github.com/getzep/graphiti) · [`Hindsight`](https://github.com/vectorize-io/hindsight) · [`Mnemon`](https://github.com/mnemon-dev/mnemon)）
- **借鉴之处**：这些项目在自动记忆抽取、事实与推断分离、来源可追溯、重要度衰减和去重等方面做得很深入。专家 Bot 的记忆分类、可撤回与衰减机制都借鉴了这些设计。
- **我们的取舍**：独立记忆服务（向量库、知识图谱、Docker 或独立守护进程）或绑定某一插件的私有记忆库，虽然检索能力强，但对我有一个致命顾虑——**如果我换了另一个 AI 工具，或者跳脱出这个插件，记忆还能不能顺畅地继续用、随时手工改？**  
  为了彻底避免工具锁定和运维负担，我放弃了向量检索和独立服务，选择把记忆以纯文本 Markdown 直接放进项目目录里，交给 Git 和文件系统管理。

### 4. 社区多 Bot 方案（[`DS-Bot`](https://github.com/Fei2411/DS-Bot) · [`OpenMausBot`](https://github.com/milind-soni/OpenMausBot) · [`deepseek-bot`](https://github.com/rlaope/deepseek-bot)）
- **借鉴之处**：用独立目录封装专长和权限、用可读 Markdown 保存经验、查不到就如实说明。
- **我们的取舍**：聊天联系人 / 群聊模式很适合拟人化协作，但在日常研发和写文档时，我更希望每个项目工作区保持干净的原生会话，不搞常驻 Bot 互聊。因此把项目和专家统一做成了「平时安静待在目录里，需要时在任意对话里 `@` 出来借脑或会诊」的知识库形态。

### 5. Google ADK 记忆分类与通用模型路由思路（[ADK Memory](https://google.github.io/adk-docs/sessions/memory/) · LiteLLM / OpenRouter）
- **借鉴之处**：借鉴了多类记忆划分（规则、画像、经验、信念）以及「简单活走快模型、复杂活走强模型」的分级思路。
- **我们的取舍**：不接入云端托管记忆服务，也不引入独立 API 网关；路由和模型分档全部复用 DSH 现有模型配置，只在新建会话时局部生效，不改动用户的全局默认模型。

---

## 三、绕不开的核心取舍：对项目的侵入性

选择「不依赖外部数据库和专属插件存储，把记忆直接放进项目目录」，带来的最直接代价就是**对被接管项目存在侵入性**。这是你在采用前最应该权衡清楚的一点：

| 使用方式 | 对原项目目录的影响 | 适用场景 |
| --- | --- | --- |
| **仅接管工作区** | **零改动**（只在 `~/superagent-fleet/` 记录元数据） | 只想用主控台总览会话、看 Git 状态、做一句话路由 |
| **开启 `.memory/`（默认推荐）** | 新增 `.memory/` 目录 + 在 `AGENTS.md` 追加 2 行引导（原文件自动备份） | 个人项目、或团队愿意把 Agent 记忆当作工程文档一起进 Git |
| **开启 `.memory/`（无痕模式）** | 仅本地新增 `.memory/`，不改 `AGENTS.md`，配合 `.git/info/exclude` 对远端不可见 | 多人协作仓库、不便提交额外目录到远端，但仍想本地跨工具复用记忆 |

**一句话总结这个取舍**：用可控的目录侵入，换取零外部依赖、人类完全可读可改、以及在 DSH / Claude Code / Codex / Cursor / Antigravity 之间随时无缝切换的自由。

---

## 四、核心设计原则与明确不做的事

### 坚持的原则
1. **复用 DSH 原生能力**：不另造聊天输入框、工单系统或第二套文档编辑器，只补齐跨工作区的入口和全局视图。
2. **默认克制、按需展开**：零配置即可路由；按难度选模型、开启 `.memory/`、挂载 `@Bot` 全都是按需开启，不强行塞满界面或污染上下文。
3. **本地文件优先、零运行时依赖**：插件包仅用 Node.js 标准库，所有配置与记忆都是本地可读文件，随时可以删掉插件而不丢失任何文档。

### 暂时不做的事（Non-Goals）
- **不做多 Agent 自动群聊或无人值守循环编排**：服务于人主导的多项目协作。
- **不做云端托管记忆库**：数据留在本地磁盘和你的仓库里。
- **不替用户隐式修改全局模型或在会话中途抢控**：路由只在建会话起点给建议，开始对话后随时可在 DSH 原生界面自由切换。
- **不自动创建隐藏 `git worktree`**：允许同一工作区自由并发多个原生会话，但不擅自增加 Git 分支管理负担。

---

## 五、后续演进方向

| 优先级 | 方向 | 解决什么问题 |
| :---: | --- | --- |
| **P1** | **记忆自动落库可配置开关** | 主流模型整理记忆已足够稳定，在保留默认确认模式的同时，开放可选自动落库配置，减少日常来回点确认的打扰 |
| **P1** | **独立 Memory MCP Server（`mcp/memory-server.mjs`）** | 让 Claude Code / Cursor / Antigravity 在读写 `.memory/` 时同样拥有代码级密钥拦截、行数检查与独立 `chore(memory)` 提交能力 |
| **P2** | **路由纠偏管理界面** | 在设置页查看与清理历史路由纠偏记录，一键把高频纠偏转成显式规则 |
| **P3** | **跨设备专家知识库同步指引** | 提供同步 `~/superagent-fleet/global-memory/experts/` 的规范模板，继续保持纯目录、不绑定特定云盘 |
| **P4** | **跟进 DSH 新版宿主能力** | 随 DSH 升级持续适配新扩展点，保持无配置开箱体验 |
