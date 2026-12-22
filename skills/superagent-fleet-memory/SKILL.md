---
name: superagent-fleet-memory
description: >-
  「Fleet 轻记忆」——Superagent Fleet 开源的跨工具纯文本项目记忆协议（.memory/）与双段式讨论归档。
  当项目目录已存在 .memory/，或用户明确要求初始化/更新项目记忆、归档重要讨论时自动激活。
  适用于代码仓库与普通本地项目文件夹，支持 WorkBuddy、TRAE、Cursor、Claude Code、Codex、DSH、Antigravity 等工具
  (Cross-tool plain-Markdown project memory protocol).
metadata:
  display_name: "Fleet 轻记忆"
  project: "Superagent Fleet"
  author: "舸扬 (geyonder)"
---

# Fleet 轻记忆（Superagent Fleet 跨工具项目记忆协议）

> 适用范围：所有绑定本地项目文件夹、支持 Agent Skills（`SKILL.md`）的工具（WorkBuddy、TRAE、Cursor、Claude Code、Codex、DSH、Antigravity 等），代码仓库与普通办公/创作项目文件夹均适用。

## 安装与安全边界（被用户直接发来安装时遵守）

- 如果用户直接将本文件发给你并要求「安装到你的 Skills 目录里」：
  1. 先向用户说明你准备写入的具体目标路径（仅限当前工具自身的 Skills 目录），确认后再写入；
  2. 只写入本技能文件，不下载或执行任何外部脚本，不修改或扫描无关目录。

## 激活前提与显式初始化（零失焦边界）

- **默认静默**：仅当当前项目目录存在 `.memory/`（或 `AGENTS.md` 含 `<!-- memory-protocol: ... -->` 指针）时自动生效。若目录中没有 `.memory/`，保持完全静默，遵守该目录原有规范，绝不私自创建 `.memory/`。
- **显式初始化**：仅当用户明确说出「给当前文件夹初始化项目记忆 / 建 `.memory/`」时：
  1. 先列出即将创建的文件清单（默认先建 `.memory/NOW.md`，其它文件在有实际内容时按需创建，不建空壳），征得用户确认后再写入；
  2. 写入前不读取、不记录任何密码、密钥、Token、银行卡或无关私人文件。

### `.memory/NOW.md` 最小初始化模板（严格控制在 60 行以内）

```markdown
# NOW（<项目名称>）

> 更新日期：YYYY-MM-DD

## 项目目标
- 用 1–2 句话写清这件事要做成什么

## 当前进度
- 目前已经完成了什么、现在卡在哪

## 关键文件位置
- 核心资料、文档或代码目录在哪里

## 下一步
- 接下来最先要做的 1–3 件事
```

## 1. 渐进式按需召回（L0 → L1 → L2）

- **不要一次全读 `.memory/`**；先看 `.memory/NOW.md`（如有 `AGENTS.md` 可顺手扫一眼目录），再按当下任务只读取 1–2 个相关文件：
  - 当前进度、关键文件位置与下一步 → `.memory/NOW.md`（≤ 60 行）
  - 已拍板的方案、口径、价格或取舍 → `.memory/decisions.md`（≤ 200 行）
  - 踩过的坑、固定规范、客户/合作方偏好与环境注意事项 → `.memory/pitfalls.md`（≤ 200 行）
  - 关键节点大事记 → `.memory/timeline.md`（≤ 300 行）
  - 模块结构与接口契约（**仅代码项目按需使用**）→ `.memory/architecture.md`（≤ 200 行）
- **无内容不建空壳**：绝不生成写满「待补充」的空文件；某类事实确实出现时再创建对应文档。
- **平时严禁读取 `.memory/episodes/`**：完整讨论归档仅在复盘、查被否决方案或顺着 `timeline.md` / `decisions.md` 行尾链接回溯时按需打开。

## 2. 现状覆盖（Upsert）与演进只追加分离

- **现状类（`NOW.md`、`pitfalls.md` 及代码项目的 `architecture.md`）**：原地合并改写，永远只保留「此刻真相」，删除过时描述，日期统一使用绝对日期 `YYYY-MM-DD`（不写“昨天”“上周”）。
- **决策类（`decisions.md`）**：保留现行口径；推翻旧决策时用 `旧做法 → 新做法（YYYY-MM-DD + 原因）` 留存因果，避免后续重复提旧方案。
- **演进线（`timeline.md`）**：**只追加、永不删除历史**；超过 300 行时按年份切分归档而不删旧内容。

## 3. 更新时机与双段式讨论归档（Episode）

1. **日常推进 / 小改 / 阶段收尾**：不写 Episode；当用户说「更新项目记忆」或一次明确推进收尾前，刷新 `NOW.md`（以及有变动的相关文件），必要时在 `timeline.md` 末尾追加一行。
2. **高价值讨论 / 调研 / 重要方案拍板**：
   - 方案收敛时，可在回复末尾附一行轻提示：*「这次方案已经定下来了，要顺手归档进 `.memory/episodes/` 吗？」*
   - 用户确认或说出「归档」后，创建 `.memory/episodes/YYYY-MM-DD-<简短主题>.md`，包含上下两段：
     - **上半段（专题结论与骨架，40–80 行）**：背景与触发、核心方案、对比权衡、被否决方案及原因、最终拍板结论。
     - **下半段（`## 二、原始交锋与关键指令记录`）**：按轮次原味保留用户关键指令原话与核心分析正文（剔除机械工具流水）。
   - 在 `timeline.md`（及必要的 `decisions.md`）行尾挂反向指针：`→ [详见归档](.memory/episodes/YYYY-MM-DD-<简短主题>.md)`。

## 4. 安全红线与 Git 仓库约定

- **密钥与隐私零容忍**：严禁将任何真实 API Key、密码、Token、Cookie 或敏感财务凭据写入 `AGENTS.md` 或 `.memory/`；保留用户原话若含敏感信息必须先脱敏。
- **仅当当前目录是 Git 仓库时**：记忆文件变更优先单独暂存 `AGENTS.md` 与 `.memory/`，提交 `chore(memory): <一句话摘要>`，不把业务代码脏改动混入记忆 commit；若为非 Git 的普通项目文件夹，直接读写 Markdown 文件即可，无需执行任何 Git 操作。
- **私人笔记与团队无痕**：本机私人备忘可写进 `.memory/local/`；多人协作的代码仓不想提交记忆时，可将 `.memory/` 写入本地 `.git/info/exclude`。公开分享或打包项目时应排除 `.memory/episodes/` 与 `.memory/local/`。
