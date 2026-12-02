# 工作区记忆（`.memory/`）与跨工具同步

本文介绍 Superagent Fleet 的 `.memory/` 工作区记忆设计：为什么把「接管工作区」与「开启记忆」拆开、如何在大仓库中无痕启用、热冷分层和行数限制如何避免上下文膨胀，以及如何通过全局 Skill 和条件 Hook 在多台设备、多个 AI 工具间保持一致。

> 想了解为什么选择把记忆放进项目目录（以及背后的取舍与侵入性说明），请看 [灵感来源与设计取舍](landscape-and-philosophy.md)。

---

## 1. 为什么「接管」与「开启记忆」要分开？

在一个已经很完整的大型仓库（例如根目录下有数百行 `AGENTS.md`、多个子目录 `AGENTS.md` 和完善 `docs/`）里，一接入就往里面塞冗长的记忆规范和一堆写满 `（待补充）` 的空模板文件，会立刻带来三个问题：

1. **分散注意力**：过长的记忆规范会冲淡项目原有的架构与测试约束；
2. **空文件浪费上下文**：Agent 进场后反复读取空模板，消耗首轮上下文空间；
3. **文档分叉**：新建 `.memory/architecture.md` 容易和原本就有的 `docs/` 出现两套说法。

因此 Fleet 把**「接管工作区」**（只授权智能路由与 Git 状态查看，不改原目录文件）和**「开启 `.memory/`」**（只在真正需要长期沉淀记忆的项目里按需启用）彻底分开。

---

## 2. 按需启用 `.memory/`：轻量入口与无痕模式

在「工作区」页点击「**开启记忆**」或在对话中调用 `fleet_workspace_memory_init` 时，Fleet 只做最小写入：

1. **只生成 `.memory/PROTOCOL.md`**：约 35 行的独立协议文件，说明按需读取、原地更新与归档规范；**绝不预先生成空壳文件**。
2. **两种 `AGENTS.md` 处理方式**：
   - **追加 2 行引导（默认推荐）**：
     ```markdown
     <!-- memory-protocol: v1 -->
     > 本项目启用 `.memory/` 渐进式记忆：当前状态见 `.memory/NOW.md`，读写与归档规范见 `.memory/PROTOCOL.md`。
     ```
     如果仓库原本已有 `AGENTS.md`，原文件会先备份到 **`~/superagent-fleet/backups/`**，不会在项目目录里留下 `.bak` 文件。
   - **完全不改 `AGENTS.md`（零修改模式）**：适合多人协作或提交审查严格的大仓库，此时只靠 `.memory/` 目录和本机全局 Skill/Hook 触发记忆协议。
3. **可选初次扫描建档**：在弹窗勾选「开启并顺便扫描项目现状」时，Fleet 会做一次轻量只读扫描，读完 `README` 和代码结构后只把真实内容写入 `.memory/NOW.md` 和 `architecture.md`。
4. **个人私有无痕模式**：如果只想在团队仓库里为自己保存本地记忆：
   - 私人笔记放在 `.memory/local/`，并在项目 `.gitignore` 里忽略；
   - 如果连 `.gitignore` 也不想动，可以把 `.memory/` 写进本地的 `.git/info/exclude`（再配合不改 `AGENTS.md`），对远程仓库做到完全无痕。

---

## 3. 分层结构、行数预算与归档方式

`.memory/` 把记忆分成「日常按需加载的热记忆」「只追加的演进时间线」和「平时不读、复盘才打开的完整归档」三层，避免文档越写越长把上下文撑爆（代码项目和周报、调研等日常目录都适用）：

![Bot 中心查看项目 .memory/ 分层记忆与讨论归档](../assets/memory-workflow.png)

| 层级 | 文件 | 维护方式 | 行数建议 | 加载时机 |
| --- | --- | --- | --- | --- |
| **L0 入口** | `AGENTS.md` + `.memory/PROTOCOL.md` | 两行引导 + 独立协议 | ≤ 120 行 | 会话开始时读 |
| **L1 热记忆** | `.memory/NOW.md` | **原地覆盖更新**，统一用 `YYYY-MM-DD` 日期 | ≤ 60 行 | 按需读取；**同时驱动主控台全貌** |
| **L1 热记忆** | `.memory/architecture.md`、`pitfalls.md` | **原地覆盖更新** | ≤ 200 行 | 按需读 1–2 份 |
| **L1 热记忆** | `.memory/decisions.md` | 保留当前决定；推翻旧决定时注明「旧 → 新（日期+原因）」 | ≤ 200 行 | 按需读 1–2 份 |
| **L1 演进线** | `.memory/timeline.md` | **只追加**，不删除旧记录 | ≤ 300 行（可按年切分） | 复盘时读 |
| **L2 完整归档** | `.memory/episodes/YYYY-MM-DD-主题.md` | **上下两部分**：上部分写结论与被否决方案，下部分留原始讨论精华 | 不限 | **日常开发禁止读取**，仅复盘时顺 `timeline.md` 链接查看 |

### 与主控台首页的零 Token 联动

主控台首页的「**项目记忆全貌**」直接解析每个已接管项目的 `.memory/NOW.md`，提取当前进度与待办，加上 Git 未提交改动形成全局视图：
- 解析过程**不消耗模型 Token**；
- 点击卡片里的任意待办，直接以「带草稿进输入框 ↗」的方式打开目标工作区，不用重新翻找上下文。

### 记忆是怎么自动维护的？（4 个触发时机与确认机制）

很多人第一次看到 `.memory/` 下有好几个文件，第一反应是「这难道要我自己天天手写维护吗？」。其实完全不用，日常主要靠下面 4 个时机自动流转：

1. **开新窗口时自动提醒（进场对齐）**：配置了 `SessionStart` Hook 后，新开会话会花约 1ms 静默检查当前目录。没有 `.memory/` 零输出零打扰；有 `.memory/` 会自动提醒模型按需读 1–2 篇热记忆（如果 `NOW.md` 超过 72 小时没更新，还会提醒顺手刷新），同时提醒开发期别去翻 `episodes/`。
2. **常规改完代码 / 提交前顺手刷新**：做完小改动或修完 Bug，不需要写 `episodes/`；提交前模型会顺手把 `NOW.md`、`pitfalls.md` 原地更新好，并在 `timeline.md` 末尾补一行。使用 `fleet_memory_dream(commitMemory: true)` 或手动提交时，会只暂存 `AGENTS.md` 与 `.memory/` 生成单独的 `chore(memory): ...` commit，不和业务代码混在一起。
3. **聊透大方案时主动问归档**：做完重要技术调研或架构拍板、方案收敛时，模型会在回复末尾轻声问一句「要顺手归档进 `.memory/episodes/` 吗？」。你只需回两个字「归档」，它就会写成上段结论、下段原始讨论精华的归档文件，并自动在 `timeline.md` / `decisions.md` 行尾挂好 `→ [详见原片](.memory/episodes/...)` 链接。
4. **跨项目 `@Bot` 会诊后保守写回**：在别的会话里 `@` 某个专家 Bot 聊出新经验，模型会先整理成修改提案，经你确认后再写入对应专家目录。

> **关于「落盘前要不要每次点确认」的真实说明**：目前机制默认在修改记忆落盘前还是会让你确认一下，主要是作者本人比较谨慎，初期总想亲眼看清模型到底改了哪几行，顺便验证这套机制有没有跑偏。不过从自己四个版本实际天天用下来的体验看，现在主流模型整理记忆其实非常稳，很少需要手动拦下来改。后续版本会开放**自动落库可配置开关**，习惯省心的朋友打开后就不用来回点确认了。另外因为全部是纯 Markdown，万一哪天觉得 AI 写偏了，直接用编辑器改两行就行，下次开窗立刻生效。

- **开源或对外同步排除**：发布公开仓库或同步快照时，排除 `.memory/episodes/` 与 `.memory/local/`。

---

## 4. 多台设备与跨 AI 工具共用（全局 Skill + 条件 Hook）

为了在 **Antigravity、Claude Code、Codex、Cursor** 等工具之间保持相同的记忆读写习惯，仓库内置了独立的跨项目 Skill 包 [`skills/workspace-memory/`](../../skills/workspace-memory/SKILL.md)：

### 安装到本机全局 Skill 目录

```bash
# 预览将要安装的全局目录（自动探测 ~/.agents/skills、~/.claude/skills、~/.gemini/antigravity/skills 等）
node skills/workspace-memory/install.mjs --dry-run

# 执行软链安装（Windows 无权限时自动改为复制，也可手动加 --copy）
node skills/workspace-memory/install.mjs
```

### 配置条件型 `SessionStart` Hook（推荐）

`skills/workspace-memory/hooks/check-memory.mjs` 会在新会话启动时花约 1ms 检查当前目录（向上查到 `.git` 根目录）有没有 `.memory/`：
- **没有 `.memory/` 的项目**：直接返回 `{}`，零输出、零打扰；
- **有 `.memory/` 的项目**：注入一行提醒（提醒日常不读 `episodes/`，以及 `NOW.md` 超过 72 小时未更新时顺手刷新）。

运行 `install.mjs` 后终端会打印可直接复制进宿主 `hooks.json` 的配置片段：

```json
{
  "workspace-memory-check": {
    "SessionStart": [
      {
        "type": "command",
        "command": "node \"~/.agents/skills/workspace-memory/hooks/check-memory.mjs\"",
        "timeout": 5
      }
    ]
  }
}
```

### 在未安装 Skill 的新机器上兜底

即使在一台没有装全局 Skill 和 Hook 的电脑上拉取仓库，只要项目开启了 `.memory/`，Agent 依然能顺着 `AGENTS.md` 里的 2 行引导（或直接读 `.memory/PROTOCOL.md`）按同一套规则工作。

---

## 5. 后续规划：独立 Memory MCP Server

目前推荐纯文件方案（Skill + `.memory/PROTOCOL.md` + 可选 Hook）。后续为了让 Claude Code、Cursor、Antigravity 等外部客户端也能自动执行与 DSH 插件一致的密钥拦截、行数检查和独立 `chore(memory)` 提交，计划提供零依赖的独立 MCP Server：

- **`mcp/memory-server.mjs`（规划中）**：复用 [`package/host/workspace-memory.js`](../../package/host/workspace-memory.js)，提供 `memory_status`、`memory_update_hot`、`memory_archive_episode`、`memory_commit` 四个确定性工具，由 Skill/Hook 负责提醒时机、MCP 负责安全落盘。
