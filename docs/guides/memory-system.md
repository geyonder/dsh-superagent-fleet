# 工作区活记忆（`.memory/`）与跨机同步指南

本指南深入说明产品界面之外的完整记忆工程设计：为什么记忆与接管必须分离、存量大项目如何零侵扰接入、热冷分层与双段式冷原片如何化解「上下文腐烂」与「有损压缩」的矛盾、`.memory/NOW.md` 如何驱动 Launchpad 首页全景，以及如何用全局 Skill 与条件 Hook 在多台开发机、多种 AI Agent 间保持完全一致的行为。

> 想了解这套记忆协议如何吸收 Anthropic、Google ADK、Hindsight 与 Mnemon 的研究思想并与向量记忆中间件（Mem0/Letta/Zep）做出差异化取舍，详见 [设计哲学、同类项目对比与演进蓝图](landscape-and-philosophy.md)。

---

## 1. 为什么「接管」与「开启记忆」必须分离？

在存量大项目（例如已有数百行根 `AGENTS.md`、多个子包 `AGENTS.md`、完善 `docs/` 的 Monorepo）中，强行塞入一套冗长记忆协议与 5 个写满 `（待补充）` 的空壳文件会带来三个问题：

1. **注意力失焦**：过长的记忆规范会稀释项目本身的架构与测试红线；
2. **空壳误导**：外部 Agent 进场后会反复读取空模板文件，浪费首轮上下文；
3. **双源分裂**：重复创建 `.memory/architecture.md` 会与项目原有的 `docs/` 形成双份真相。

因此 Fleet 将「**零侵入接管**（授权智能路由与 Git 脉搏）」和「**按需开启 `.memory/`**（沉淀结构化活记忆）」彻底拆开。

---

## 2. 启用 `.memory/`：极薄入口 + 零空壳 + 外置备份

当你在「工作区」页点击「**开启记忆**」或让主对话调用 `fleet_workspace_memory_init` 时：

1. **只写规范标记 `.memory/PROTOCOL.md`**：约 35 行的独立协议文件，说明渐进召回、Upsert/Append 分离、双段式原片与提交规范；**绝不预建任何 `（待补充）` 空壳文件**。
2. **可选两种 `AGENTS.md` 处理方式**：
   - **追加 2 行极薄指针（默认推荐）**：
     ```markdown
     <!-- memory-protocol: v1 -->
     > 本项目启用 `.memory/` 渐进式记忆：当前状态见 `.memory/NOW.md`，读写与归档规范见 `.memory/PROTOCOL.md`。
     ```
     若目标仓库已有 `AGENTS.md`，原文件会先备份到 **`~/superagent-fleet/backups/`**，绝不在你的项目根目录留下未跟踪的 `.bak` 脏文件。
   - **完全不改 `AGENTS.md`（零修改模式）**：适合多人协作大仓或有严格规范审查的团队。此时完全靠 `.memory/` 目录标记与本机全局 Skill/Hook 触发记忆协议。
3. **可选一次性扫描建档**：在弹窗勾选「开启并顺便扫描项目现状」时，Fleet 会顺手拉起一次轻量只读调研，通读 `README` 与代码结构后只写入有真实内容的 `.memory/NOW.md` 与 `architecture.md`。
4. **私有隔离（100% 无痕模式）**：如果你只想在团队仓库里为自己保留私人笔记或本地记忆：
   - 私人笔记可放入 `.memory/local/`，并在项目 `.gitignore` 忽略；
   - 若连 `.gitignore` 都不想改，可直接将 `.memory/` 写入本地的 `.git/info/exclude`（配合开启时的「不修改 `AGENTS.md`」模式，对远程仓库做到 100% 无痕）。

---

## 3. 热冷分层、行数预算与双段式冷原片（`episodes/`）

`.memory/` 采用「**热记忆高信噪比 + 冷原片按需追溯**」的三层模型，防止 Anthropic 研究中警示的「Context Rot（上下文腐烂）」与博尔赫斯「与帝国一样大的地图」悖论：

| 层级 | 文件 | 维护方式 | 行数建议 | 是否默认加载 |
| --- | --- | --- | --- | --- |
| **L0 入口** | `AGENTS.md` + `.memory/PROTOCOL.md` | 极薄指针 + 稳定协议 | ≤ 120 行 | 是 |
| **L1 热记忆** | `.memory/NOW.md` | **原地覆盖（Upsert）**，绝对日期 `YYYY-MM-DD` | ≤ 60 行 | 按需读 1–2 份；**同时驱动 Launchpad 全景** |
| **L1 热记忆** | `.memory/architecture.md`、`pitfalls.md` | **原地覆盖（Upsert）** | ≤ 200 行 | 按需读 1–2 份 |
| **L1 热记忆** | `.memory/decisions.md` | 保留现行口径；推翻旧决策写「旧 → 新（日期+原因）」 | ≤ 200 行 | 按需读 1–2 份 |
| **L1 演进线** | `.memory/timeline.md` | **只追加（Append-only）**，永不删旧 | ≤ 300 行（按年切分） | 复盘时读 |
| **L2 冷原片** | `.memory/episodes/YYYY-MM-DD-主题.md` | **上下双段式**：上半段结论与否决方案 + 下半段原味指令与核心回答 | 不限 | **开发期严禁读取**，仅顺 `timeline.md` 链接回溯 |

### 与 Launchpad 首页的零 Token 联动

Fleet 主控台首页的「**项目记忆全貌**」会直接只读解析每个已接管项目的 `.memory/NOW.md`，提取最近状态摘要与待办清单，叠加 Git 脉搏构成跨项目态势地图：
- 全程 **零 LLM Token 消耗**；
- 点击卡片中任意待办事项，自动以「**带草稿进输入框 ↗**」方式切入该工作区，衔接上一次思路零冷启动。

### 日常触发纪律

- **纯执行 / 修 Bug / 小改**：不写 Episode；提交前顺手刷新热记忆并在 `timeline.md` 末尾加一行。
- **高价值讨论 / 技术拍板**：方案收敛时主动询问用户是否归档；确认后写入双段式 `.memory/episodes/YYYY-MM-DD-<slug>.md`，并在 `timeline.md` / `decisions.md` 行尾挂 `→ [详见原片](.memory/episodes/...)`。
- **独立提交**：使用 `fleet_memory_dream(commitMemory: true)` 或手动提交时，仅暂存 `AGENTS.md` 与 `.memory/` 生成独立 `chore(memory): ...` commit，不混入业务代码脏改动。
- **开源快照隔离**：同步公开仓库或发布代码快照时，务必排除 `.memory/episodes/` 与 `.memory/local/`。

---

## 4. 多台开发机 & 跨 Agent 行为统一（全局 Skill + 条件 Hook）

为了避免换了机器或换了工具（Antigravity、Claude Code、Codex、Cursor）后记忆行为走样，本仓库提供了可独立安装的跨项目包 [`skills/workspace-memory/`](../../skills/workspace-memory/SKILL.md)：

### 一键安装到本机全局目录

```bash
# 预览安装目标（自动探测 ~/.agents/skills、~/.claude/skills、~/.gemini/antigravity/skills 等）
node skills/workspace-memory/install.mjs --dry-run

# 执行软链安装（Windows 无权限时自动回退复制，或手动加 --copy）
node skills/workspace-memory/install.mjs
```

### 配置条件型 `SessionStart` Hook（推荐）

`skills/workspace-memory/hooks/check-memory.mjs` 会在新会话启动时用 ~1ms 检查当前目录（向上至 `.git` 根）是否存在 `.memory/`：
- **没有 `.memory/` 的项目**：立即输出 `{}`，**零提示、零干扰**；
- **有 `.memory/` 的项目**：注入一行提醒（禁止平时读 `episodes/`、`NOW.md` 超过 72 小时未更新时温和提醒）。

运行 `install.mjs` 后终端会打印可直接粘贴进宿主 `hooks.json` 的配置片段：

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

### 陌生开发机的兜底机制

如果你临时在一台**未安装全局 Skill 与 Hook** 的开发机上拉取项目，只要开启了 `.memory/`，Agent 依然能顺着 `AGENTS.md` 里的 2 行指针（或目录里的 `.memory/PROTOCOL.md`）读到完整协议并保持一致行为。

---

## 5. 演进路线（Backlog）：独立 Memory MCP Server

目前推荐轻量纯文件组合（Skill + `.memory/PROTOCOL.md` + 可选 Hook）作为主方案。后续如需在 Antigravity / Claude Code / Cursor 等外部客户端获得**代码级硬校验**（强制拦截密钥、行数预算告警、双段式校验、自动挂 `timeline.md` 链接、强制只 `git add .memory/` 独立 commit），规划中的演进项如下：

- **[ ] `mcp/memory-server.mjs`（待办）**：基于现有的零依赖 [`package/host/workspace-memory.js`](../../package/host/workspace-memory.js) 封装标准 stdio MCP Server，暴露 `memory_status`、`memory_update_hot`、`memory_archive_episode`、`memory_commit` 四个确定性工具，与全局 Skill 配合（Skill/Hook 管何时触发，MCP 管安全落盘）。
