---
name: workspace-memory
description: >-
  Cross-project progressive workspace memory protocol and two-part episode archive.
  Activates ONLY when a `.memory/` directory exists in the current workspace or Git root.
  Enforces lazy recall, Upsert vs Append separation, two-part episode archiving,
  independent `chore(memory)` commits, and secret protection across Antigravity, DSH, Claude Code, and Codex.
---

# Workspace Memory Protocol（跨项目工作区活记忆协议）

> 适用范围：所有支持全局 Skill / `AGENTS.md` 的 Agent（Antigravity、DSH、Claude Code、Codex、Cursor 等）。

## 激活前提（零失焦边界）

- **仅当工作区存在 `.memory/` 目录（或 `AGENTS.md` 含 `<!-- memory-protocol: ... -->` 指针）时生效。**
- 若当前仓库没有 `.memory/` 标记，保持完全静默，严格遵守该仓库自身的 `AGENTS.md` 与文档规范，绝不私自创建 `.memory/`。

## 1. 渐进式按需召回（L0 → L1 → L2）

- **不要一次全读 `.memory/`**；先看工作区 `AGENTS.md`（或 `.memory/PROTOCOL.md`），再按需读取 1–2 个相关文件：
  - 当前状态与下一步 → `.memory/NOW.md`（≤ 60 行）
  - 模块骨架与接口契约 → `.memory/architecture.md`（≤ 200 行）
  - 核心决策与取舍 → `.memory/decisions.md`（≤ 200 行）
  - 环境边界与踩坑记录 → `.memory/pitfalls.md`（≤ 200 行）
  - 里程碑演进线 → `.memory/timeline.md`（≤ 300 行）
- **无内容不建空壳**：绝不生成写满「待补充」的空文件；某类事实确实出现时再创建对应文档。
- **开发期严禁读取 `.memory/episodes/`**：冷原片仅在复盘设计、查被否决方案或顺着 `timeline.md` / `decisions.md` 行尾链接回溯时按需打开。

## 2. 现状覆盖（Upsert）与演进只追加分离

- **现状类（`NOW.md`、`architecture.md`、`pitfalls.md`）**：原地合并改写，永远只保留「此刻真相」，删除过时描述，日期统一使用绝对日期 `YYYY-MM-DD`。
- **决策类（`decisions.md`）**：保留现行口径；推翻旧决策时用 `旧做法 → 新做法（YYYY-MM-DD + 原因）` 留存演进因果。
- **演进线（`timeline.md`）**：**只追加、永不删除历史**；超过 300 行时按年份切分归档而不删旧内容。

## 3. 触发时机与双段式原片归档（Episode）

1. **纯执行 / 修 Bug / 小改**：不写 Episode；提交前顺手刷新热记忆（如 `NOW.md` / `pitfalls.md`）并在 `timeline.md` 末尾追加一行。
2. **高价值讨论 / 技术调研 / 架构拍板**：
   - 方案收敛时，在回复末尾附一行轻提示：*「本轮方案已收敛，要顺手归档进 `.memory/episodes/` 吗？」*
   - 用户确认或说出「归档」后，创建 `.memory/episodes/YYYY-MM-DD-<简短主题>.md`，包含上下两段：
     - **上半段（专题结论与骨架，40–80 行）**：背景与触发、核心方案、对比权衡、被否决方案及原因、最终拍板结论。
     - **下半段（`## 二、原始交锋与关键指令记录`）**：按轮次原味保留用户关键指令原话与助手核心分析正文（剔除机械工具流水；若在外部客户端补捞旧会话，可从本地会话 transcript 中提取）。
   - 在 `timeline.md`（及必要的 `decisions.md`）行尾挂反向指针：`→ [详见原片](.memory/episodes/YYYY-MM-DD-<简短主题>.md)`。

## 4. 独立提交与安全红线

- **独立提交**：记忆文件变更优先单独暂存 `AGENTS.md` 与 `.memory/`，提交 `chore(memory): <一句话摘要>`，绝不把业务代码脏改动混入记忆 commit。
- **密钥零容忍**：严禁将任何真实 API Key、密码、Token、Cookie 写入 `AGENTS.md` 或 `.memory/`；保留用户原话若含敏感凭据必须先行脱敏。
- **私人笔记与对外公开**：本机私人备忘可写进 `.memory/local/`（配合 `.gitignore` 或 `.git/info/exclude`）；公开开源或同步快照时必须排除 `.memory/episodes/` 与 `.memory/local/`。
