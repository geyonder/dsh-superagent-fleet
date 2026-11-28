# 产品设计哲学、同类项目深度对比与演进蓝图

> 适用读者：想深度评估 Superagent Fleet 架构取舍的开发者、AI Agent 产品设计者，以及作为本项目后续迭代决策的核心参照系。
> 更新日期：2026-11-28 ｜ 对应版本：`v0.4.0`

---

## 一、产品第一性原理：五条不可动摇的公理

Superagent Fleet 不是拍脑袋拼凑的功能集合，而是经过多轮真实重度使用、推倒重来与做减法后沉淀出的五条设计公理：

1. **注意力是最稀缺的资源（Attention-First）**
   多项目并行时，人真正缺的不是「再多一个聊天窗口」，而是**一眼知道此刻该管什么**。需要人拍板的会话永远排在第一眼；不需要人介入的噪音尽量退场；点击建议与待办永远「只进草稿、不代发出」，把最终发令权留给人类。
2. **原生优先，绝不重造轮子（Native-First, Zero Parallel State Machines）**
   DSH 宿主本身已经具备原生会话、审批卡片、提问卡片、右侧边栏文档编辑与工作区登记。凡是宿主已经做好的能力，Fleet 绝不再造一套平行工单、第二套聊天界面或独立 Markdown 编辑器——**路由分发与全局视野归 Fleet，执行自由归原生 Agent**。
3. **纯净上下文优先于堆砌提示词（Zero-Pollution Context）**
   上下文窗口不是垃圾桶。跳转进项目会话时，只传用户纯净原话，绝不塞入其他工作区的项目记忆或冗长护栏；项目自己的 `AGENTS.md` 与按需召回的 `.memory/` 才是唯一事实源。
4. **本地优先、纯文本可审计、不锁定单一工具（Local-First & Tool-Agnostic Memory）**
   长期记忆属于开发者与代码仓库本身，不属于某个黑盒向量数据库或云端 SaaS。用 Git 可 diff 的纯 Markdown 文件承载 `.memory/`，让人类随时能看能改，也让 Claude Code、Codex、Cursor、Antigravity 与 DSH 能无缝接力同一份项目记忆。
5. **模型分工与局部生效（Right Model for the Right Job, Scoped Locally）**
   快问快答、常规编码与深度架构推演天然需要不同算力与推理档位。智能路由应由快速低成本模型在 450ms 内顺手判清去向与档位，并**仅对当前新建会话局部生效**，绝不污染全局默认设置。

---

## 二、行业全景与同类项目深度对比

Superagent Fleet 在设计与演进过程中，系统调研并吸收了 **三大阵营、12+ 代表性项目与前沿研究** 的精华，同时也结合「个人多工作区日常高频开发」的真实场景，做出了明确差异化取舍。

### 阵营 A：DSH 生态与多 Bot 协作派

#### 1. DeepSeek 官方 [`dsh-superagent-prototype`](https://github.com/deepseek-ai/dsh-superagent-prototype)
- **对方定位**：面向**单个 GitHub 仓库**的事件驱动自治研究原型（监听 Issue/PR/CI，飞书可选接入，后台开 work item 并提 PR）。
- **我们借鉴了什么**：
  - 官方 `000-philosophy.md` 的「**注意力经济学**」（尽量少占人的注意力，尽量多给价值）；
  - 面板只聚焦「需要人处理的事」的克制理念；
  - 透明化确认与路径知情原则。
- **核心区别**：
  - 官方原型是「**单仓库、事件驱动、非交互式后台自治**」；
  - Superagent Fleet 是「**5–20 个本地工作区、人机高频交互、一站式启动主控台**」，核心解决开发者跨项目切脉、一句话路由、局部挂挡选模型与跨项目记忆聚合。

#### 2. [`OpenMausBot`](https://github.com/milind-soni/OpenMausBot)（原 OpenGrokBot）· [`Fei2411/DS-Bot`](https://github.com/Fei2411/DS-Bot) · [`rlaope/deepseek-bot`](https://github.com/rlaope/deepseek-bot)
- **对方定位**：将多个 Agent 封装为「常驻聊天联系人 / 数字员工」，支持独立人格、长期会话、Bot 间互发消息或群聊协作。
- **我们借鉴了什么**：
  - Bot = 人设 + 记忆 + 权限的一体封装，每个专家 Bot 拥有独立目录；
  - 用人类可读的 Markdown 文件作为记忆载体（而非不透明数据库）；
  - `deepseek-bot` 的「召回找不到就明说，绝不硬编」与审批边界意识。
- **核心区别**：
  - **工作区中心 vs 联系人中心**：聊人群聊形态在写代码时极易产生「多 Bot 互相客套/上下文失控/记忆锁在聊天流」的问题。Fleet 把**项目记忆直接归还给代码仓库 `.memory/`**，只把真正跨项目的专长（如运维手册、安全评审）做成目录型专家 Bot，并且用「一句话一目标、纯净开原生会话」替代常驻群聊。

#### 3. [`OpenManus`](https://github.com/FoundationAgents/OpenManus) 及传统多 Agent 编排框架（AutoGen / CrewAI / MetaGPT）
- **对方定位**：面向复杂任务的通用多角色规划与 ReAct 编排框架。
- **我们借鉴了什么**：规划与执行职责分离意识、外部能力通过标准协议隔离。
- **核心区别**：重型编排框架习惯用预设 DAG、固定角色剧本与中间状态机包裹每一次执行，在日常开发里显得过重且死板；Fleet 在 v0.1–v0.2 亲历了重型任务台带来的操作负担后，果断放弃平行状态机，让 DSH 原生 Agent 拥有完整自主权。

---

### 阵营 B：AI 长期记忆前沿研究与独立记忆中间件派

#### 4. Anthropic 记忆研究（[`Components of Agent Memory`](https://www.anthropic.com/research/components-of-agent-memory) · [`Effective Context Engineering`](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) · Claude Code `CLAUDE.md` & Memory Tool）
- **对方定位**：揭示上下文腐烂（Context Rot）机理，提出「海马体快速捕获 + 离线做梦（Dreaming）蒸馏」、客户端宿主权威存储与「文档即记忆」。
- **我们借鉴了什么**：
  - **防「与帝国一样大的地图」悖论**：为 `.memory/` 设定严格的行数预算（`NOW.md` ≤60 行、`architecture/decisions/pitfalls` ≤200 行）与按需渐进召回，拒绝无节制追加流水账；
  - **宿主权威写入与校验**：由插件宿主强制执行 8 类密钥正则拦截与原子写，而非放任模型裸写敏感信息；
  - **空闲做梦（Dreamer）**：支持受控整理记忆并生成独立 `chore(memory)` commit；
  - **文档即记忆**：100% 兼容仓库 `AGENTS.md`，仅追加 2 行极薄指针（甚至支持零修改模式）。
- **核心区别**：
  - 单仓 `CLAUDE.md` / `AGENTS.md` 偏向静态人工规则，既无法提供跨 10+ 项目的首页主线全景，也未区分「现状覆盖（Upsert）」「历史只追加（Append-only）」与「双段式冷原片（`episodes/`）」。
  - Fleet 独创的**上下双段式 `episodes/` 冷原片**（上半段结论与否决方案 + 下半段原味指令与核心分析，开发期严禁读取、复盘按链接追溯）完美化解了「有损摘要丢精华 vs 全量留存炸上下文」的两难。

#### 5. Google 记忆体系（Gemini Agent 四类记忆 · [ADK `Session / State / Memory`](https://google.github.io/adk-docs/sessions/memory/)）
- **对方定位**：将认知科学四分法（会话/语义/情节/程序记忆）工程化，并通过统一接口切换内存/云端 Memory Bank/RAG 后端。
- **我们借鉴了什么**：
  - 专家 Bot 记忆模型采用四分法（`rule` 规则 / `profile` 画像 / `experience` 经验 / `belief` 信念）；
  - 多写入口理念（显式教导、会话整理提炼、零散文档收编）。
- **核心区别**：坚决不引入云托管记忆依赖（Vertex Memory Bank 等），坚持 100% 本地磁盘、零外部账号与零网络强依赖。

#### 6. [`Hindsight`](https://github.com/vectorize-io/hindsight)（四网记忆）与 [`Mnemon`](https://github.com/mnemon-dev/mnemon)（宿主 LLM 监督 + 衰减）
- **对方定位**：Hindsight 通过四张逻辑网络区分客观事实与演化信念（Docker 独立服务）；Mnemon 以单 Go 二进制构建四图知识库，由宿主 LLM 担任裁判并引入重要度衰减与去重。
- **我们借鉴了什么**：
  - 证据（`evidence`）与推断（`inference`）分离，每条记忆标注来源、支持撤回与冲突标记；
  - 重要度衰减（90 天休眠）与相似度去重机制；
  - 「确定性存储归宿主、语义判断归模型」的轻量分工。
- **核心区别**：无需部署 Docker 容器、向量库或独立守护进程。Fleet 的整个插件包保持**零运行时依赖**，项目记忆就是普通 Markdown 文件，直接享受 Git 版本历史、Code Review 与跨机同步。

#### 7. [`Mem0`](https://github.com/mem0ai/mem0) · [`Letta (MemGPT)`](https://github.com/letta-ai/letta) · [`Zep / Graphiti`](https://github.com/getzep/graphiti)
- **对方定位**：通用对话记忆中间件，擅长大规模非结构化聊天流的自动向量抽取、分页记忆或时序知识图谱。
- **核心区别**：
  - 面向海量客服/伴侣对话时，向量+图谱检索很有价值；
  - 但在**个人研发多项目场景**下，单项目高价值热记忆往往只有几百行核心文档——上向量库反而带来「黑盒召回漂移、难以人工直接编辑、基础设施复杂、换工具无法带走」的负收益。Fleet 用**确定性分层文件 + 极低心智负担**换取最高信噪比与 100% 可控性。

---

### 阵营 C：多窗口工作台与模型路由派

#### 8. 通用 LLM Gateway / Router（OpenRouter / LiteLLM / RouteLLM）与原生多窗口 IDE
- **对方定位**：Gateway 解决请求级模型选路与计费；IDE/终端多窗口解决单项目深度编辑。
- **核心区别**：
  - Gateway 看不到你的本地工作区目录、项目 `README.md` 名片、Git 脏状态，也无法把路由结果变成「打开对应项目的新原生会话 + 挂载专家目录 + 仅局部绑定模型档位」；
  - Fleet 把**语义工作区路由 + 难度分档 + 偏好规则 + `route-log.jsonl` 纠偏学习**融合成一次停手 450ms 的轻量判定，填补了「个人多项目 AI 入口层」的空白。

---

### 多维能力全景对照矩阵

| 能力维度 | Superagent Fleet (v0.4) | 官方 `dsh-superagent` | 多 Bot 群聊派 (`DS-Bot`/`OpenMausBot`) | 独立记忆中间件 (`Mem0`/`Hindsight`/`Mnemon`) | 原生单仓规则 (`CLAUDE.md`/`AGENTS.md`) |
| --- | :---: | :---: | :---: | :---: | :---: |
| 多工作区统一首屏与态势感知 | ✅ 原生 Launchpad | ❌ 单仓库 | ⚠️ 侧栏联系人列表 | ❌ 无工作区态势 | ❌ 单窗口盲区 |
| 语义路由 + 纠偏学习（`route-log`） | ✅ 0ms 直配 + 450ms LLM | ❌ GitHub 事件触发 | ⚠️ 手动选联系人/@ | ❌ 不涉及 | ❌ 手动切窗口 |
| 会话级三档模型局部挂挡 | ✅ 不改全局默认 | ❌ 固定模型 | ⚠️ 按 Bot 固定 | ❌ 不涉及 | ❌ 手动切换 |
| 零污染纯净会话（不强插护栏） | ✅ 硬隔离铁律 | ⚠️ 绑定 work item 流程 | ⚠️ 注入 Bot 人设长历史 | ⚠️ 向量召回易混入噪声 | ✅ 原生干净 |
| 项目记忆 Git 原生 & 人类直接可审 | ✅ 纯 Markdown + 独立 commit | ❌ 无专用活记忆层 | ⚠️ 偏 Bot 私有目录 | ❌ 依赖 DB / 向量 / 图谱 | ✅ 静态规则文件 |
| 热冷分层 + 双段式讨论冷原片 | ✅ L0/L1/L2 + `episodes/` | ❌ | ❌ | ⚠️ 摘要有损或全量重检索 | ❌ 无冷原片分层 |
| 跨工具/跨机器便携（非锁定） | ✅ Skill + 1ms Hook + `PROTOCOL.md` | ❌ 绑 DSH + GitHub | ❌ 绑自身运行时 | ⚠️ 需接 API/MCP 服务 | ✅ 纯文件 |
| 零运行时依赖 & 无额外守护进程 | ✅ 纯 Node 标准库 | ❌ 需事件集成配置 | ❌ 桌面/多进程 | ❌ 需 DB / Docker / 二进制 | ✅ 无依赖 |

---

## 三、真实演进复盘：我们是怎么「做减法」走到 v0.4.0 的？

记录演进不仅是为了透明，更是为了**防止未来迭代走回已被证伪的老路**。Superagent Fleet 至今经历了四次关键转向：

```mermaid
flowchart TD
  V1["v0.1 任务管理后台\n自建 registry.json · 工单卡 · 5相位交接 · 三段执行护栏"]
  V2["v0.2 Bot 与长期记忆层\n废除单会话登记 · 引入项目/专家 Bot 与四类记忆 · 审批瀑布流"]
  V3["v0.3 大道至简重构\n砍掉9个重型任务模块 · 接管与记忆四层解耦\n统一 Launchpad + 零污染跳转 + .memory/ 双段式冷原片"]
  V4["v0.4 智能路由与三档挂挡\n砍掉中文弱打分层 · 快速模型450ms一次判清工作区+档位\nroute-log.jsonl 纠偏学习 + 会话局部 model.select"]

  V1 -->|"痛点：对象选错，用户想干活却被迫先填工单"| V2
  V2 -->|"痛点：中心化记忆割裂、强灌护栏污染会话、跨区体验割裂"| V3
  V3 -->|"痛点：规则分词中文弱、随口提项目名易误判、缺自动选模型"| V4
```

### 我们刻意放弃的六类「反模式」（防回潮清单）

1. **不在 DSH 原生会话外再造平行 Task 状态机**：DSH 已有 `running` / `waiting-user` / `completionUnread` 三态，再造 `registry.json` 只会制造双份真相与状态漂移。
2. **不在面板里重造第二套聊天框或 Markdown 编辑器**：主对话与专家对话直接复用 DSH 原生对话与右侧边栏。
3. **不在接管工作区时强改目标仓库文件**：接管必须零侵入；`.memory/` 必须由用户按需显式开启，且绝不铺满「待补充」空壳。
4. **不把项目 Bot 记忆或重型执行护栏强灌进目标会话**：尊重目标仓库自己的 `AGENTS.md`，项目之间严格隔离。
5. **不替用户擅自发送 AI 建议或待办提示词**：面板里所有待办、脏改动与 AI 梳理建议项，点击后一律「带草稿进输入框」，由人把关发出。
6. **不用底部多胶囊浮条抢占对话输入框焦点**：回归极简会话顶栏工作区徽标 + `[🏠 Fleet]` 角标返航，底部停靠区常态完全消失。

---

## 四、产品边界（Non-Goals）与后期迭代思考框架

为了保持长期清晰的产品定位，明确以下 **Non-Goals（暂不追求）**：
- **不做重型多 Agent 自动群聊/无限循环自治编排**：Fleet 服务于「人类高掌控感的多项目协作」，不追求无人值守的 Bot 互聊。
- **不做云端多租户 SaaS 记忆库**：坚持本地优先、个人数据主权与零外部基础设施依赖。
- **不在会话中途劫持模型流**：Fleet 只在「派发建会话的起点」按三档映射做好局部选模型；会话开始后用户随时可在 DSH 原生界面自由切换。
- **不做自动 git worktree 并发编排**：允许同工作区自由并发多原生会话，但不擅自为用户创建隐藏 worktree 分支增加 Git 心智负担。

### 面向 v0.5+ 的迭代思考方向（供产品路线决策）

| 优先级 | 方向 | 要解决的核心问题 | 设计约束 |
| :---: | --- | --- | --- |
| **P1** | **独立 Memory MCP Server（`mcp/memory-server.mjs`）** | 让 Claude Code / Cursor / Antigravity 在读写 `.memory/` 时获得与 DSH 插件同等级的**代码级硬校验**（密钥拦截、行数预算告警、双段式校验、自动挂 `timeline.md` 链接、强制只 `git add .memory/` 提交） | 零运行时依赖，复用 `package/host/workspace-memory.js`；Skill/Hook 管何时触发，MCP 管安全落盘 |
| **P2** | **路由纠偏与可观测性面板** | `route-log.jsonl` 已默默记录纠偏样本，未来可在设置页查看最近命中率、删除误录样本、一键把高频纠偏升格为显式 `routingRules` | 保持克制，不做成复杂报表后台 |
| **P3** | **跨设备专家知识库同步指引与模板** | 多个开发机之间如何安全同步 `~/superagent-fleet/global-memory/experts/`（例如私有 Git 仓或加密同步）并保持密钥分级红线 | 不绑特定云盘，继续保持纯文件目录契约 |
| **P4** | **更多 DSH 宿主新能力跟进** | 随着 DSH 升级（如 `0.2.3+`），持续用 `spikes/` 探针核验新插槽与模型能力，探索对「带草稿进输入框」提前预选档位的宿主支持 | 坚持「先探针实测，再上正式代码」铁律 |
