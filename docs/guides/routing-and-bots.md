# 智能路由、项目名片与专家 Bot 指南

本指南解释 Fleet 如何在主控台发射台与主对话中精准命中目标工作区、维护项目名片，以及管理统一目录型专家 Bot。

---

## 1. 三级定位路由引擎

无论是 Launchpad 发射台（`POST /api/superagent-fleet/launch`）还是主工作区对话调用 `fleet_jump`，底层共用同一套**零污染跳转引擎**：

1. **显式指定优先**：用户在发射台选中工作区胶囊，或调用方传 `workspaceId` / `use_sandbox: true` 时直接命中，无需猜测。
2. **工作区名称 / 目录名归一化直配**：忽略空格、连字符与大小写差异（例如「`my deepresearch`」自动命中 `my-deep-research`）。
   - 若整句话仅是导航意图（如「去 dsh 改一下」「打开 fleet 看看」），则进入 **`mode: 'blank'`**，直接打开目标工作区干净输入框。
3. **路由名片 + `.memory/NOW.md` 关键词评分**：结合各项目 40–80 字路由名片与 `.memory/NOW.md` 当前主线/待办做相关性打分；
   - 若最高分显著领先则直接命中；
   - 若多个项目分值接近，返回 **`candidates`** 候选澄清条让用户一键点选；
   - 若属于通用问题或临时脚本（无明确项目归属），自动落入 **`fleet-sandbox`**。

> **零污染铁律**：与 v0.2.0 不同，v0.3.0 创建工作区会话时只传递用户原话（外加显式勾选的 `expert` 专家上下文），绝不注入目标或源工作区项目 Bot 的记忆和繁琐模板护栏。

---

## 2. 项目名片（Routing Profile）与 `README.md` 同步

主对话通过 `systemPrompt` 常驻读取简明 `[Fleet 路由名录]`，Launchpad 关键词评分也会读取项目名片。修改项目定位后可通过三种方式刷新：

| 时机 | 方式 | 说明 |
| --- | --- | --- |
| **接管工作区时** | 自动提取 | 零侵入扫描 `README.md` 首段非徽章摘要（回退 `package.json` 的 `description`），严格经密钥检测 |
| **改完 `README.md` 后** | 面板一键刷新 | 在「**Bot 中心**」对应项目条目点击「**从 README 刷新**」或「**编辑名片**」 |
| **对话中触发** | 一句话刷新 | 在主对话调用 `fleet_workspace_profile_refresh`，立即更新名片与名录缓存 |

---

## 3. 统一目录型专家 Bot 与文档收编

项目 Bot（`kind: 'project'`）与专家 Bot（`kind: 'expert'`）采用同一套「**注册卡 `bot.json` + 独立目录 `workspacePath`**」底层结构：

- **项目 Bot（`kind: 'project'`）**：对应你的代码仓库，用于维护项目路由名片、项目工作区 `.memory/` 检索/整理，以及在工作区页或 Bot 中心一键发起会话。**严禁**将任何项目 Bot 传入跳转接口的 `expertBotIds`。
- **专家 Bot（`kind: 'expert'`）**：目录位于 `<globalMemoryRoot>/experts/<bot-dir>/`，含 `AGENTS.md`（L1 总览）、专题 `.md` 与 `archive/`，适合沉淀架构规范、NAS 运维、安全评审等跨项目知识，可在 Launchpad 或 `@专家` 中按需挂载。

### 零散文档收编（`fleet_bot_ingest_doc`）

把外部专题 Markdown 交给某位专家 Bot 保管时：
1. 工具将源文件**复制**进该专家知识目录并更新其 `AGENTS.md` 文档地图；
2. 遇到疑似内网凭据返回 `SECRET_WARNING`，需经用户显式 `allow_secrets: true` 才保留原文；
3. 复制完成后询问用户原文件去留（保留 / 移入 `archive/` / 删除）。

### 复用 DSH 原生右侧边栏看/改知识

在 Bot 中心点击专家的「**开会话**」或工作区的「**新会话**」，即可打开对应目录的 DSH 原生会话，直接用右侧边栏查看与编辑 Markdown 文档。
