# 快速模型智能路由、三档选模型与专家 Bot 指南

本指南深入讲解 Superagent Fleet `v0.4.0` 的智能路由内核、三档模型局部挂挡机制、项目路由名片同步，以及统一目录型专家 Bot 的使用方式。

---

## 1. 快速模型智能路由引擎（`host/llm-router.js` + `routeIntent`）

在 `v0.4.0` 之前，基于空格分词与字符二元组重合度的规则路由在中文场景下极易失效，也分不清「随口提到某项目名」与「真正要在哪干活」。`v0.4.0` 彻底砍掉规则打分层，升级为**「0ms 纯导航直配 + 450ms 快速模型语义路由」**双轨引擎：

```mermaid
flowchart TD
  I["用户输入"] --> E{"已锁定工作区 / 沙箱?"}
  E -->|"是"| HIT["直接命中（0ms）"]
  E -->|"否"| N{"纯导航句式?\n(如「去 dsh」「打开 fleet」)"}
  N -->|"是且命中唯一项目名"| BLANK["0ms 名称直配\nmode: blank 打开空白会话"]
  N -->|"否"| LLM["停手 450ms → 查 LRU/TTL 缓存\n调快速模型 llm.prepareCall"]
  LLM -->|"置信度 ≥ 0.5"| OUT["一次输出:\nworkspace + alternatives + isPureNav + tier + reason"]
  LLM -->|"置信度 < 0.5"| CAND["返回 candidates 多候选澄清条"]
  LLM -->|"模型不可用 / 超时"| FALL["诚实安全降级:\n名称直配 或 提示手动点选胶囊"]
```

### 1.1 为什么又快又省？

1. **强制最低推理档**：调用 DSH 宿主 `ctx.llm.prepareCall` 时自动挑选目标模型支持的最低非重度 `reasoningEffort`（`none` / `minimal` / `low`），避免路由器空转长思考链。
2. **Prefix-Cache 友好提示词**：路由器系统提示词按确定性顺序拼接「固定指令 → `[工作区名录]`（含 80 字路由名片）→ `[用户偏好规则]` → `[用户纠正示例]`」，高频输入天然命中前缀缓存。
3. **LRU + TTL + Single-Flight 缓存**：内置 50 条、10 分钟 TTL 规范化缓存与并发去重（single-flight），打字预览与按 `Enter` 提交（最多等 2500ms）共享同一次模型调用，绝不重复发请求。
4. **纯导航零废话**：只要路由器或本地名称直配判断为纯导航（`isPureNav: true`），就返回 `mode: 'blank'` 打开目标工作区空白输入框，绝不发送「去 dsh 看看」之类的无意义首句。

### 1.2 偏好规则与 `route-log.jsonl` 纠偏学习闭环

智能路由支持两层个性化对齐：
- **显式自然语言规则（`settings.routingRules`）**：在「设置 → 智能路由与模型档位」中按行写入规则（最多 20 条），稳定注入路由器系统提示词。例如：
  ```text
  灵感、想法、点子、推演、议题类话题 → my-deep-research
  NAS 运维、Docker Compose 与家庭网络排查 → homelab-ops
  ```
- **隐式纠偏学习（`<controlRoot>/routing/route-log.jsonl`）**：每当你在发射台看到路由建议后，手动改选了别的工作区胶囊或切换了档位再出发，`launchSession` 会自动记录一条 `{ text, suggested, final, corrected: true }` 到追加日志（超过 1000 行自动保留最新 500 行）。后续路由会自动召回最近纠正示例作为 few-shot 参考，越用越懂你的工作区边界。

---

## 2. 三档模型动态挂挡与局部生效

### 2.1 三档分工与优先级

在设置页可从 DSH 实时目录 `modelCatalog()` 为三个档位分别绑定 `provider`、`model` 与 `reasoningEffort`：

| 档位 | 标签 | 典型任务 | 特别说明 |
| --- | --- | --- | --- |
| `fast` | `⚡ 快速` | 快问快答、简单查询、小改动、单行命令 | **同时兼作智能路由判断模型** |
| `standard` | `● 标准` | 常规功能编码、修 Bug、补单测 | 未配置或模型缺省时的安全回退档 |
| `deep` | `🧠 深度` | 架构设计、深度调研推演、多文件重构、写技术方案 | 适合开启较高推理强度 |

同时支持在设置页配置 **工作区固定档位（`workspaceTiers`）**。最终档位按严格优先级生效：

> **本次显式切换档位（发射台徽标 / `fleet_jump.tier`） > 工作区固定档位（`workspaceTiers`） > 路由模型建议档位 > DSH 默认模型**

### 2.2 为什么绝不会污染 DSH 全局默认模型？

DSH 的 `sessionController.selectModel` 会写入全局默认模型配置；因此 Fleet 刻意绕开全局写入，在 `launchSession` 创建目标会话后、发出首句消息前，直接调用目标会话的局部接口：
```text
createSession(workspaceId) → ctx.agents.get(sessionId).model.select(selected) → prompt(text)
```
仅向该新会话写入 `model/selection` 事件，你原有的 DSH 全局默认模型完好无损。会话启动后，你依然可以在 DSH 原生会话栏随时手动切换模型，Fleet 绝不中途劫持。

### 2.3 已知边界说明

- **纯导航空白会话（`mode: 'blank'`）与「带草稿进输入框」（`draftOnly: true`）**：这两种模式通过前端 `uiWorkspace.startSession` 打开未落盘的空白/草稿输入页，此时后端尚未创建会话 `sessionId`，因此暂不提前绑定模型档位（接口诚实返回 `tier: null`）。

> **零污染铁律**：无论走哪种路由与档位，新建工作区会话时只传递用户纯净原话（以及显式勾选的 `expert` 专家上下文），**绝不**灌注任何项目 Bot 的记忆或执行护栏，代码层硬拒绝将 `kind === 'project'` 的 Bot 传入 `expertBotIds`。

---

## 3. 项目名片（Routing Profile）与 `README.md` 同步

快速模型路由器与主对话 `[Fleet 路由名录]` 都依赖每个已接管项目的 40–80 字「路由名片」来理解项目定位。修改项目定位后有三种轻量刷新方式：

| 时机 | 方式 | 说明 |
| --- | --- | --- |
| **接管工作区时** | 自动提取 | 零侵入扫描 `README.md` 首段非徽章摘要（回退 `package.json` 的 `description`），严格经密钥检测 |
| **改完 `README.md` 后** | 面板一键刷新 | 在「**Bot 中心**」对应项目条目点击「**从 README 刷新**」或「**编辑名片**」 |
| **对话中触发** | 一句话刷新 | 在主对话调用 `fleet_workspace_profile_refresh`，立即更新名片与路由缓存 |

---

## 4. 统一目录型专家 Bot 与零散文档收编

项目 Bot（`kind: 'project'`）与专家 Bot（`kind: 'expert'`）采用同一套「**注册卡 `bot.json` + 独立目录 `workspacePath`**」底层模型：

- **项目 Bot（`kind: 'project'`）**：对应你的代码仓库，用于维护项目路由名片、项目工作区 `.memory/` 检索/整理与一键发起会话。**严禁**传入 `expertBotIds`。
- **专家 Bot（`kind: 'expert'`）**：目录位于 `<globalMemoryRoot>/experts/<bot-dir>/`，含 `AGENTS.md`（L1 知识地图）、专题 `.md` 与 `archive/`，适合沉淀架构规范、NAS 运维、安全评审等跨项目知识，可在 Launchpad 或主对话 `fleet_jump` 中通过 `+ @专家` 按需挂载。

### 零散文档收编（`fleet_bot_ingest_doc`）

把外部专题 Markdown 交给某位专家 Bot 保管时：
1. 工具将源文件**复制**进该专家知识目录并登记到其 `AGENTS.md` 地图；
2. 遇到疑似内网凭据返回 `SECRET_WARNING`，需经用户显式知情确认（`allow_secrets: true`）才保留原文；
3. 复制完成后询问用户原文件去留（保留 / 移入 `archive/` / 删除）。

### 复用 DSH 原生右侧边栏看/改知识

Fleet 不在面板里重造低配 Markdown 编辑器。在「**Bot 中心**」点击专家的「**和它聊**」或「**进 Bot 会话（原生边栏看/改）**」，即以该知识目录打开 DSH 原生会话，直接用右侧边栏优雅浏览和编辑全部文档。
