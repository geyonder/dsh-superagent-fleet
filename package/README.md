# Superagent Fleet

**给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）做的一个多项目总控台：一屏管完所有本地目录、一句大白话直达对应项目、自带后台静默整理的个人助理，还支持跨 Claude Code / Codex / Cursor 共用纯 Markdown 项目记忆（`.memory/`）。**

> ✅ **v0.12.0 已支持 DSH `0.3.0`**（兼容 DSH ≥ `0.2.2-rc.5`，Node.js `24.x`）

![Superagent Fleet 主控台全景](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/launchpad-overview.png)

- **安装**：`dsh plugin --profile web add dsh-superagent-fleet`（兼容 DSH `0.2.2-rc.5` 与 `0.3.0`，Node.js `24.x`）
- **仓库与完整文档**：[github.com/geyonder/dsh-superagent-fleet](https://github.com/geyonder/dsh-superagent-fleet)（[English README](https://github.com/geyonder/dsh-superagent-fleet/blob/main/README_EN.md)）
- **作者博客**：[舸扬号（www.geyonder.com）](https://www.geyonder.com)
- **协议**：[MIT](https://github.com/geyonder/dsh-superagent-fleet/blob/main/package/LICENSE)（零第三方依赖）

## 核心功能

1. **一屏看清所有项目（桌面 + 手机顺手用）**：所有工作区里「等你确认 / 刚跑完 / 正在跑」的会话、项目待办和未提交改动集中在一页；点进对话处理完，点顶栏 `[🏠 Fleet]` 一键回到总控台。
2. **首页一句话直达 + 按任务自动选模型**：输入一句话自动送到对应项目、🧭 个人助理或临时沙箱；支持自定义模型档案（轻量速办 / 日常主力 / 深度攻坚 / 写作润色），选模型只对新开的这一条对话生效，不改乱 DSH 全局默认。
3. **🧭 个人助理（跨项目翻旧账 + 提醒刹车 + 后台静默整理）**：
   - 可以单独绑更擅长思考的大模型，跨项目的 `.memory/` 项目记忆和历史对话直接搜答案；
   - 把当前重点和「暂缓做的事」记进助理记忆，半夜手痒想开新坑时会温和提醒刹车、顺手帮你把点子存进待办灵感池；
   - 空闲时悄悄整理最近对话以及你在 Claude Code / Codex / Antigravity 里写进项目的 `.memory/` 项目记忆，**绝不发早报未读垃圾**，且支持随时在设置里点开回看最近 5 次整理的详细记录。
4. **跨工具共用 `.memory/` 项目记忆**：纯 Markdown 留在项目目录里，DSH、Claude Code、Codex、Cursor、Antigravity 共用同一份项目记忆（也支持完全零改动的只接管模式，或团队仓无痕模式）。
5. **随时 `@` 自己的专家或项目帮忙**：任意对话里打 `@` 就能把常用经验或其他项目背景请进来，默认只带一段简短索引，不撑爆上下文。

![首页一句话智能路由演示](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/smart-routing-demo.gif)

> 🔧 **不用 DSH？** `.memory/` 项目记忆本身不依赖 DSH：`git clone` 本仓库后运行 `node skills/workspace-memory/install.mjs`，就能在 Claude Code / Cursor / Codex / Antigravity 里直接用。

## 文档导航

| 文档 | 说明 |
| --- | --- |
| [上手指南与日常用法](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/getting-started.md) | 安装、基础设置与高频日常用法 |
| [项目记忆与个人助理](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/memory-system.md) | `.memory/` 怎么用、团队仓无痕、提醒刹车与后台静默整理 |
| [智能路由、模型档案与 `@Bot`](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/routing-and-bots.md) | 快捷路由、按任务选模型与 `@` 专家帮忙 |
| [设计思路与取舍](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/landscape-and-philosophy.md) | 为什么不用向量库、为什么砍掉每日早报 |
| [接口与开发手册（给维护者）](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/reference.md) | 命令、工具、接口与本地测试说明 |
