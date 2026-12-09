# Superagent Fleet

**A personal command center for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) — manage all your local projects in one view. Just say what you need and approve decisions; no more switching directories, digging through old sessions, or re-explaining project context.** ｜ 受 [DeepSeek 官方 Super Agent](https://github.com/deepseek-ai/dsh-superagent-prototype) 启发的个人多项目总控台。

![Superagent Fleet 主控台全景](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/launchpad-overview.png)

- **安装**：`dsh plugin --profile web add dsh-superagent-fleet`（DSH `>=0.2.2-rc.5`、Node.js `24.x`）
- **仓库与完整文档**：[github.com/geyonder/dsh-superagent-fleet](https://github.com/geyonder/dsh-superagent-fleet)（[English README](https://github.com/geyonder/dsh-superagent-fleet/blob/main/README_EN.md)）
- **作者博客**：[舸扬号（www.geyonder.com）](https://www.geyonder.com)
- **协议**：[MIT](https://github.com/geyonder/dsh-superagent-fleet/blob/main/package/LICENSE)（零第三方运行时依赖）

## 核心能力（v0.8.0）

1. **多工作区主控台与统一呈批台**：跨项目收拢「等你确认 / 刚跑完未读 / 运行中」会话、Scout 呈批卡、完工接力卡与待确认提案，手机端单手即可拍板。
2. **先遣只读探路（Scout Mode）与一句话路由**：输入目标可直接 `[🛸 先帮我探路]` 后台只读调查出呈批卡，批准后在同一热上下文原会话转正开干；也支持一句话直接路由与分档选模型。
3. **完工自动接力与 4 类零 Token 参谋信号**：会话完工自动拟好或刷新 `.memory/NOW.md`（支持一键撤回与开关控制），主动探测静置 >24h 脏现场、挂起 >5 天待办、跨仓线索与多战线熵增。
4. **主理人活画像（`ME.md`）与跨工具通用 `.memory/`**：白盒 <= 60 行 `ME.md` 从纠偏与原片提炼品味偏好；纯 Markdown 分层记忆在 DSH、Claude Code、Codex、Cursor、Antigravity 间共用。
5. **`@Bot` 按需召唤与零依赖 `fleet-brain-mcp`**：内置 Node `node:sqlite` FTS5 索引（可选接入 `qmd`）与 `fleet-brain-mcp` stdio 服务，把 `ME.md`、`.memory/` 与 `@Bot` 带给所有外部 Agent 工具。

![一句话语义路由演示](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/smart-routing-demo.gif)

> 💡 **真实样板间**：本插件自身就是用这套 `.memory/` 协议跨工具接力开发的——作者的自用仓库已用该协议维护数周，真实记忆（含踩坑、决策因果与演进时间线）而非空壳演示，后续会以博客文章配截图展示。

> 🔧 **不用 DSH？** `.memory/` 记忆协议与 DSH 无关：`git clone` 本仓库后运行 `node skills/workspace-memory/install.mjs`，即可在 Claude Code / Cursor / Codex 里直接使用。

## 文档导航

| 文档 | 说明 |
| --- | --- |
| [上手指南](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/getting-started.md) | 安装、目录确认、工作区接管与日常用法 |
| [灵感来源与设计取舍](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/landscape-and-philosophy.md) | 设计公理、同类项目对比与侵入性边界 |
| [智能路由与 `@Bot`](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/routing-and-bots.md) | 路由配置、模型分档与 Bot 召唤详解 |
| [工作区记忆 `.memory/`](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/memory-system.md) | 分层规则、多人仓库无痕模式与跨工具安装 |
| [命令、工具、接口与开发手册](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/reference.md) | 斜杠命令、模型工具、HTTP 接口与源码架构（面向维护者） |

```bash
cd package && npm test   # 维护者：运行插件测试
```
