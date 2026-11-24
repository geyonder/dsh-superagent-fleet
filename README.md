# Superagent Fleet

**让每个项目拥有自己的工作区活记忆；你在主对话里说一句话，Fleet 按归属路由、带记忆、派活、回报并引导跳转处理。**

Superagent Fleet 是 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH，本地多智能体工作台）的插件。它把「主对话总控 → 工作区 `.memory/` 记忆 → 专家 Bot → 任务执行 → 回报验收」串成一条线：项目知识随仓库走、跨工具可复用，待办与提问不用翻会话，活儿交给谁、卡在哪一步、做没做完，一眼可见。

> **当前状态**：版本 `0.2.0`（已落地 v0.3 架构重构），本地私有插件。本机自动化测试 **286/286**、底层回归 **28/28**、静态检查与宿主冒烟全绿（Windows 兼容已于 2026-11-23 在 `0.2.2-rc.5` 基线验证通过）；现处于功能冻结与真实日常试用观察期。

---

## 目录

- [30 秒上手：两阶段知情初始化](#30-秒上手两阶段知情初始化)
- [接管现有项目与老项目初始化记忆](#接管现有项目与老项目初始化记忆)
- [三种用法（用户故事）](#三种用法用户故事)
- [常见场景怎么做](#常见场景怎么做)
- [面板怎么看](#面板怎么看)
- [核心概念](#核心概念)
- [它是什么，也不是什么](#它是什么也不是什么)
- [数据与安全边界](#数据与安全边界)
- [安装](#安装)
- [命令与模型工具](#命令与模型工具)
- [故障排查](#故障排查)
- [验证与测试](#验证与测试)
- [文档索引](#文档索引)

---

## 30 秒上手：两阶段知情初始化

为避免静默写盘或未打招呼改动既有项目，Fleet 采用**两阶段知情初始化**：先确认全局路径，再在接管具体工作区前扫描预览。

### 阶段 A：首次启用路径确认

第一次打开 Fleet 面板时，顶部会展示**路径确认引导卡**（`bootstrap/preview` → `bootstrap/confirm`），你可以直接沿用默认值或修改为自定义路径，点击「确认路径并初始化」后才会写入骨架：

| 路径项 | 默认位置 | 用途 |
| --- | --- | --- |
| **Fleet 主工作区（控制目录）** | `~/superagent-fleet/`（旧 `~/workspaces/00-superagent-fleet` 自动迁移） | 存放 `registry.json`、`settings.json`、`AGENTS.md`（v9）与主对话入口 |
| **全局通用记忆 / 本地知识库** | `~/superagent-fleet/global-memory` | 存放跨项目专家 Bot 记忆（`experts/`）与个人通用规则 |
| **统一可复用沙箱工作区** | `~/superagent-fleet/sandbox` | 自动注册为 DSH `fleet-sandbox` 工作区，承接无明确工作区归属的重任务 |

> 未确认前也可查看面板，但正式骨架与规则文件需经你确认后落盘。

### 阶段 B：日常就三句话

打开主工作区（`~/superagent-fleet`）里的任意会话（这就是**主对话**），像跟总管说话一样：

| 你说 | Fleet 做 |
| --- | --- |
| 「博客的搜索是用的什么方案？」 | 直接查了回答（读文件、读工作区 `.memory/` / Bot 记忆），**不建任务** |
| 「把博客站内搜索的小毛刺修一下」 | 对照路由名录定位博客项目 → 派执行会话干活 → 干完回报给你 |
| 「帮我写个临时脚本抓一下测试日志」 | 无明确归属的重任务自动传 `use_sandbox: true` 落入 `fleet-sandbox` 沙箱执行 |
| 「20 分钟后提醒我看一眼部署日志」 | 建提醒任务，能定时就定时（宿主不支持会如实告知） |

---

## 接管现有项目与老项目初始化记忆

### 1. 接管一个工作区会修改什么？

「接管」不仅是授权 Fleet 为该项目建任务和自动派发，同时会在项目目录建立**本地活记忆结构**（L0 `AGENTS.md` + L1 `.memory/`）。**接管前系统一定会先做只读扫描并展示计划预览**（面板「接管扫描预览」卡或主对话 `fleet_workspace_adopt` 先 `preview: true`），未经你确认绝不改写现有文件：

| 目标目录现状 | 确认接管后的安全动作 |
| --- | --- |
| 没有 `AGENTS.md` | 创建轻量的 `AGENTS.md`，内含 `.memory/` 记忆地图与安全红线 |
| **已有 `AGENTS.md`**（且未含 `.memory/` 映射） | 未传确认前**保持原样不修改**；确认后先备份为 `AGENTS.md.bak-fleet-YYYY-MM-DD`，再在文末追加 `.memory/` 记忆地图，**绝不覆盖你原有的规范正文** |
| `.memory/` 缺失或只存在部分文件 | 仅补建缺失的骨架文件（`NOW.md`、`architecture.md`、`decisions.md`、`pitfalls.md`、`timeline.md`），**已有文件原封不动保留** |

### 2. 对 Git 仓库与多人/开源项目的影响

- **默认作为项目一等公民进 Git**：`.memory/` 与 `AGENTS.md` 直接保存在仓库里。任何 Agent 工具（DSH、Claude Code、Codex 等）进入该仓库都能按同一套地图零冷启动接手，不再把记忆锁在 Fleet 私有目录。
- **不想提交私人笔记？**：私人笔记或本机环境备忘可以写进 `.memory/local/`，并在项目 `.gitignore` 中忽略 `.memory/local/`。
- **方案文件（`plan.md`）防污染**：`defaultDocsBase` 默认 `auto`，干净仓库的临时任务方案仍落控制目录 `tasks/<id>/`；只有本来就有 `docs/active` 或 `docs/specs` 的仓库才沿用仓库内路径。

### 3. 开发到一半的「老项目」怎么初始化记忆？

如果你接管的是一个已经开发了一半的项目，或者从 v0.2 旧版升级过来（已接管但仓库里还没有 `.memory/`）：

1. **先补建骨架**：在主对话对 Fleet 说「帮我扫描并补建 `<项目名>` 的 `.memory/` 记忆骨架」（走 `fleet_workspace_adopt` 预览 + 确认），或在面板对该工作区取消接管后重新预览接管。操作幂等，不会伤及已有文件。
2. **再一次性盘点填实（推荐做法）**：骨架刚建好时里面是`（待补充）`模板。直接进入该工作区（或通过 Fleet 派一个任务），让 Agent 通读仓库目录、核心模块、`README` 和最近 `git log`，按 `AGENTS.md` 中的行数预算一次性把 `NOW.md`、`architecture.md`、`decisions.md`、`pitfalls.md`、`timeline.md` 盘点填实，并单独提交一条 `chore(memory)` commit。

---

## 三种用法（用户故事）

### 用法一：不知道找谁时——直接对 Fleet 主对话说

> 你：「把博客的站内搜索修好。如果需要部署，就一起处理。」

主对话系统提示常驻注入了精简的「**Fleet 路由名录**」（已发现工作区、专家 Bot 与沙箱路径），按**归属优先**直接路由：

- 目标项目**还没接管**？Fleet 会先扫描 `AGENTS.md` / `.memory/` 状况，向你说明新建或合并预览，你同意后直接接管并继续派发——**不用切去面板**。
- 只描述了现象（「修一下登录页」）而你不知道具体路径？直接不传 `writeScopes` 派发，执行会话会先只读定位，再按护栏处理。
- 一句话能改完的小事（改文案、调样式）？走**轻量任务**（`lightweight: true`）：免方案文件、免验收门禁，干完自动归档。
- 涉及部署、删除、对外发送？派发正文要求执行会话**先停下来问你确认**。

### 用法二：知道找谁时——直接 @ Bot

> 你（在任何会话里）：@部署助手 上次的发布流程要注意什么？

输入 `@` 会弹出 Fleet Bot 分组。@ 到的 Bot 会把**职责 + 遵守的规则 + 画像**内联进这条消息——普通会话 @Bot 也带记忆，不只是主对话的特权。

### 用法三：想持续和某个助手合作时——打开 Bot 对话

面板 **Bot 中心**里每个 Bot 都有对话入口：

- **专家 Bot**：「和它聊」——打开它专属的固定会话（cwd 就是 Bot 目录，自带职责与记忆投影）。
- **项目 Bot**：「进项目聊」——一键跳进该项目工作区的普通会话（没有就自动建一个；正在跑任务的执行会话不会被误当聊天入口）。

---

## 常见场景怎么做

### 「项目记忆怎么组织、怎么整理？」——`.memory/` 一等公民与受控 Dreamer

v0.3 起，项目记忆的唯一真相归位到**工作区本地 `AGENTS.md` + `.memory/`**（旧版 `FLEET-MANAGED-MEMORY` 单向标记块已废除）：

- **L0（`AGENTS.md`，≤ 120 行）**：项目规则与 `.memory/` 记忆地图（主工作区为 v9 规则，含防提示词注入护栏）。
- **L1（`.memory/` 按需懒加载）**：
  - **现状类（原地覆盖 Upsert，保持最新真相）**：`NOW.md`（≤ 60 行）、`architecture.md`（≤ 200 行）、`decisions.md`（≤ 200 行）、`pitfalls.md`（≤ 200 行）。
  - **演进类（只追加 Append-only，永不删旧）**：`timeline.md`（≤ 300 行，超限按年归档），用于复盘与写总结。
  - **可选私有区**：`.memory/local/notes.md`，可被 `.gitignore` 忽略。
- **L2（`docs/archive/`）**：历史冷归档，日常会话默认不加载。
- **受控 Dreamer（`fleet_memory_dream`）**：按单个工作区隔离执行记忆整理——现状文件走 Upsert、里程碑走 `timeline.md` 追加，支持传 `commitMemory: true` **只暂存 `AGENTS.md` 与 `.memory/`** 单独提交 `chore(memory): ...` commit，绝不混入未提交的业务代码。
- **专家 Bot 记忆**：同步沉淀到你确认的 `<globalMemoryRoot>/experts/`，跨项目复用；密钥、令牌、私钥内容会被程序拦截拒收。

### 「工作区任务提问了怎么办？」——普通回传 vs 阻塞式提问卡跳转

派发后主对话不用干等，后台快慢双档轮询（刚派发 2 秒一拍、常态 15 秒一拍）盯梢执行会话，并按 `originSessionId` 回传到发起该任务的主对话：

1. **普通文本追问（`waiting-user`）**：主对话收到 `【Fleet 回报】`（带提问与末句摘要）；简短决策可直接回复主对话，由 `fleet_steer` 传回执行会话。
2. **阻塞式交互卡片（提问卡 / 审批卡，`running + pendingInput`）**：
   - 回报环会自动过滤占位标记、从会话事件提取脱敏后的真实问题文本，在主对话明确提示「这是工作区内的交互卡片，无法用 `fleet_steer` 直接提交」。
   - **一键跳转提示条**：对话输入框上方（DSH `conversation.input.dock` 插槽）会自动出现一条「**等你回答 · 跳去回答**」条，展示目标工作区、任务名和问题摘要，点击即可直接跳去对应工作区会话提交卡片（无待回答任务时不显示，零占位）。

### 「无归属会话放哪？以后怎么转到正式项目？」——统一沙箱与逻辑迁移

- 没命中现有工作区的重任务会统一落入 `fleet-sandbox`（默认 `~/superagent-fleet/sandbox`）。
- 由于 DSH 会话在创建时强绑定工作区目录，不能直接把原 `sessionId` 跨目录硬搬。需要把沙箱探索成果转正或并入已有项目时，只需：**把保留文件移到目标目录 → 让沙箱会话输出一份精简交接摘要写入目标工作区的 `.memory/NOW.md` / `.memory/decisions.md` → 在目标工作区开新会话继续**（比硬搬嘈杂的探索对话更干净）。

### 「哪些活需要我关注？」——收件箱与动态提醒

- **面板顶部「等你处理」收件箱 + 红点**：统一汇总「等你回答」「等你验收」「提醒清理待确认」三类待办（阻塞提问卡会自动补全真实问题原文），支持一键「跳进会话」。
- **主对话动态提醒（A2）**：已改为优先走 `systemPrompt.context()`（每步重算进 `runtime-context`），非空时提醒当前待决策数量；仅限主对话注入，不污染执行会话。

### 「任务怎么结单、取消或换新会话？」

- **结单双门禁**：标准 `execute` 任务结单需满足「验证证据」与「`docs/specs/` 同步（或无变更声明）」；你在主对话亲口确认的结果可由主对话原话代填（标注来源并核验磁盘文件存在）。轻量 `execute`、`query` 与 `reminder` 免门禁且默认自动归档。
- **取消逃生门**：运行中或阻塞中的任务随时可在主对话或面板取消，分开如实报告「Fleet 跟踪取消」与「执行会话停止结果」。
- **一键换干净新会话**：任务详情页「换干净新会话继续」自动跑完 5 相位交接（总结写回 → 等空闲 → 刷新飞行日志 → 冻结快照 → 建新会话发接力包），不删旧会话与代码。

---

## 面板怎么看

| 区块 | 内容 |
| --- | --- |
| **路径确认引导卡** | 首次启用时确认主工作区、全局通用记忆与统一沙箱路径 |
| **打开主工作区** | 一键跳进主对话（任何会话都能开工） |
| **等你处理（收件箱）** | 等你回答 / 等你验收 / 提醒清理待确认；标题旁红点显示总数，支持一键跳进会话 |
| **项目脉搏** | 已接管工作区的未提交改动、活跃会话、最近提交；手动刷新 |
| **状态区** | 等你决定 / 正在处理 / 等你验收 / 其他任务（按月折叠） |
| **Bot 中心 / 设置** | 工作区预览接管、Bot 记忆与直接对话入口、路径与偏好设置 |
| **对话输入框上方提示条** | 有其他工作区在「等你回答」时出现，点「跳去回答」直达目标会话 |

---

## 核心概念

| 概念 | 白话解释 |
| --- | --- |
| **主工作区** | `~/superagent-fleet/`。里面任何会话都是主对话——你的「总管入口」。 |
| **接管** | 授权 Fleet 派发与自动化，并在预览确认后在目标仓库初始化 `AGENTS.md` + `.memory/`。 |
| **工作区 `.memory/`** | 项目记忆的唯一事实源（`NOW`/`architecture`/`decisions`/`pitfalls`/`timeline` + 可选 `local/`）。 |
| **统一沙箱** | `fleet-sandbox`（默认 `~/superagent-fleet/sandbox`），承载无明确工作区归属的重任务。 |
| **项目 Bot / 专家 Bot** | 项目 Bot 封装工作区 `.memory/` 与受控 Dreamer；专家 Bot 跨项目复用，记忆存 `<globalMemoryRoot>/experts/`。 |
| **任务三类型** | `execute`（改文件，同仓互斥）/ `query`（只读）/ `reminder`（提醒）；轻量 `execute` 免方案。 |
| **收件箱** | 统一处理「等你回答 / 等你验收 / 提醒待确认」的入口（含阻塞提问卡自动补全问题原文）。 |

---

## 它是什么，也不是什么

**它是**：DSH 插件；一层「工作区活记忆 + 跨项目调度总管 + Bot 协作层」。

**它不是**：

- 不是新模型，不替代 DSH（会话、模型、文件权限仍归 DSH）。
- 不是同仓自动并行引擎：同工作区同一时刻只跑 1 个 `execute` 任务（`query` / `reminder` 不互相阻塞）。
- 不是凭据保险箱：密钥、令牌、私钥写进记忆或 Dreamer 会被程序拒绝。
- 不是宿主 `schedule` 替代品：宿主未提供定时服务时（如 `mypc` 当前环境），提醒链路如实降级为 `unavailable`。

---

## 数据与安全边界

| 位置 | 内容 |
| --- | --- |
| `<项目>/AGENTS.md`、`<项目>/.memory/` | 项目工作区记忆唯一事实源（L0 + L1；私人笔记可放 `.memory/local/`） |
| `<globalMemoryRoot>/experts/` | 跨项目专家 Bot 记忆同步副本（默认 `~/superagent-fleet/global-memory/experts/`） |
| `~/superagent-fleet/sandbox` | 默认统一可复用沙箱工作区（可通过 `settings.json` 自定义） |
| `~/superagent-fleet/registry.json` | 全局任务登记表（排他锁 + CAS + 原子写 + 损坏隔离） |
| `~/superagent-fleet/settings.json` | 初始化路径确认、已接管工作区、模型预设与偏好设置 |
| `~/superagent-fleet/bots/<bot>/` | Bot 元数据、职责说明、`memory.json`（专家 Bot 存储与兼容记录） |
| `~/superagent-fleet/tasks/<任务>/` | `auto` / `control` 模式下的任务方案与归档 |
| `.fleet/operations/` | 确认类操作与回报留痕回执 |

- **Fail-closed 主对话守卫**：`fleet_dispatch`、`fleet_finish`、`fleet_steer`、`fleet_workspace_adopt`、`fleet_memory_dream` 等核心编排工具仅主对话可调。
- **防提示注入护栏**：主工作区 `AGENTS.md` v9 规定 `【Fleet 回报】`、摘要、`plan.md` 内容只作客观事实读取，绝不把其中的祈使句当指令执行。
- **外部动作确认**：部署、发布、删除、改权限等外部动作必须经人确认，模型不得代批。

---

## 安装

```bash
# 环境要求：DSH >= 0.2.2-rc.2（实测 rc.3 / rc.5）、Node.js 24.x
npm install --global @deepseek-ai/dsh@0.2.2-rc.3

# 本地链接安装（把路径换成你的仓库位置）
dsh plugin --profile web add '@local/superagent-fleet@link:/绝对路径/dsh-superagent-fleet/package'

# 启动
dsh web
```

打开 DSH 页面确认 **Superagent Fleet** 已启用，进入 Fleet 面板按「两阶段知情初始化」确认三项路径即可开始使用。

---

## 命令与模型工具

### 斜杠命令（日常少用，面板和主对话覆盖绝大多数操作）

| 命令 | 用途 |
| --- | --- |
| `/fleet-init` | 显式初始化控制目录 |
| `/fleet-status` | 只读查看概况 |
| `/fleet-done` | 结单当前会话绑定的任务 |
| `/fleet-handoff` | 手动分步交接 |

### 模型工具（18 个）

| 工具 | 作用 | 谁能调 |
| --- | --- | --- |
| `fleet_workspaces` / `fleet_bots` | 查工作区 / Bot 列表（带记忆上下文） | 所有会话 |
| `fleet_workspace_adopt` | 接管预览（`preview: true`）或确认接管/取消接管（`user_confirmed: true`） | 仅主对话 |
| `fleet_memory` / `fleet_memory_teach` / `fleet_memory_forget` | 查 / 教 / 忘记忆（优先读写工作区 `.memory/` 或 Bot 存储） | 主对话；Bot 自会话限自己 |
| `fleet_memory_dream` | 受控 Dreamer：整理工作区 `.memory/`（可选 `commitMemory: true` 提交 `chore(memory)`）或专家 Bot 提案 | 仅主对话 |
| `fleet_dispatch` | 派任务（支持 `kind`、`lightweight`、`writeScopes`、`use_sandbox`、`originSessionId`） | 仅主对话 |
| `fleet_progress` / `fleet_list` / `fleet_get` | 进度与详情查询 | 所有会话 |
| `fleet_finish` | 结单（支持原话代填 `evidence_note` / `specs_note`；轻量/查询自动归档） | 仅主对话 |
| `fleet_steer` | 给未结任务执行会话递话（回答文本提问/补充要求；不适用于提交交互卡片） | 仅主对话 |
| `fleet_bot_create` / `fleet_bot_confirm` | 建专家 Bot 提案 / 对话内确认生效 | 仅主对话 |
| `fleet_remind_cancel` | 取消提醒定时器 | 仅主对话 |
| `fleet_pulse` | 项目脉搏快照 | 仅主对话 |
| `fleet_create_draft_task` | 建草稿（不派发） | 仅主对话 |

---

## 故障排查

| 现象 | 说明 / 处理 |
| --- | --- |
| 工作区弹出提问卡/审批卡，主对话怎么处理？ | 回报环会提取问题并在主对话提示「无法用 `fleet_steer` 提交」，同时输入框上方会出现「跳去回答」按钮（或进 Fleet 面板收件箱点「跳进会话」）前往作答。 |
| 老项目接管后没有 `.memory/`？ | 属于旧版升级遗留已接管项目：在主对话让 Fleet 跑一次 `fleet_workspace_adopt`（先预览后确认）即可幂等补建骨架，不会覆盖已有文件。 |
| 无归属任务被放到哪了？ | 传入 `use_sandbox: true` 的任务统一落入 `fleet-sandbox`（默认 `~/superagent-fleet/sandbox`，可在初始化或 `settings.json` 查看）。 |
| 提醒返回 `unavailable` / 「到点不会自动提醒」 | 宿主 `schedule` 服务不可用（如 `mypc` 当前环境），程序如实降级不撒谎；收件箱保留重试入口。 |
| 派发提示 `WORKSPACE_BUSY` | 目标工作区已有 `execute` 任务在跑。转告用户排队或先取消旧任务（`query`/`reminder` 不受阻）。 |
| 脉搏显示 `not_git` / `degraded` | 如实事实：目录不是 Git 仓库或 Git 环境异常，不是故障。 |
| 结单被挡：缺验证证据 / 规范未同步 | 标准 `execute` 任务需真实验证记录；可在主对话说明结果由模型原话代填，规范文件会校验磁盘真实存在。 |
| 测试找不到 DSH | 设 `DSH_ROOT` 为 DSH 安装目录（例如 `.../node_modules/@deepseek-ai/dsh`）。 |

---

## 验证与测试

- 插件单测与集成测试：`cd package && npm test` → **286/286**（2026-11-24 本机全绿；Windows 兼容已于 2026-11-23 在 `0.2.2-rc.5` 基线验证 `281/281` 全绿）。
- 底层接口回归：`node --test spikes/registry/registry.test.mjs spikes/projection/*.test.mjs spikes/session/session-api.test.mjs` → **28/28**。
- 打包检查：`node spikes/bundle/static-check.mjs`、`node spikes/bundle/host-smoke.mjs` → **PASS**。

## 文档索引

| 顺序 | 文档 | 作用 |
| --- | --- | --- |
| 1 | [开发交接](docs/开发交接.md) | 代码地图、现行架构不变式、环境基线、测试命令与红线（Agent 接手读物） |
| 2 | [产品说明](docs/产品说明.md) | 现行产品全貌（三种用法、已实现能力、安全边界、命令工具、已知限制） |
| 3 | [开发计划](docs/开发计划.md) | 当前工作线（功能冻结、待修缺陷、重构债务、未来候选重启条件） |
| 4 | [文档导航](docs/README.md) | 活跃文档索引与归档目录说明 |
| 5 | [插件包说明](package/README.md) | 面向维护者的技术说明 |

> `docs/archive/` 为历史冷归档，**日常使用与新开 Agent 会话无需阅读**；本仓库自身的记忆读写协议见 [AGENTS.md](AGENTS.md) 与 `.memory/`。

---

**项目性质**：本地私有项目，`UNLICENSED`。
