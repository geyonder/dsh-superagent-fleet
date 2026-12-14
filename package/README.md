# Superagent Fleet

**A personal command center for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) — manage all your local projects in one view. Just say what you need and approve decisions; no more switching directories, digging through old sessions, or re-explaining project context.** ｜ 受 [DeepSeek 官方 Super Agent](https://github.com/deepseek-ai/dsh-superagent-prototype) 启发的个人多项目总控台。

![Superagent Fleet 主控台全景](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/launchpad-overview.png)

- **安装**：`dsh plugin --profile web add dsh-superagent-fleet`（兼容 DSH `0.2.2-rc.5` 与 `0.3.0`，Node.js `24.x` / DSH `0.3.0` 需 `>=24.22.3`）
- **仓库与完整文档**：[github.com/geyonder/dsh-superagent-fleet](https://github.com/geyonder/dsh-superagent-fleet)（[English README](https://github.com/geyonder/dsh-superagent-fleet/blob/main/README_EN.md)）
- **作者博客**：[舸扬号（www.geyonder.com）](https://www.geyonder.com)
- **协议**：[MIT](https://github.com/geyonder/dsh-superagent-fleet/blob/main/package/LICENSE)（零第三方运行时依赖）

## 核心能力（v0.11.0）

1. **多工作区主控台**：跨项目一屏收拢「等你确认 / 刚跑完未读 / 运行中」会话与 Git 未提交改动，手机端单手即可拍板；会话顶栏 `[🏠 Fleet]` 一键返回。
2. **一句话智能路由与模型档案**：在主控台直接输入想法，自动进入对应工作区的原生会话；支持可扩展**模型档案（Model Profiles）**（4 核心档案 + 14 项预填模板）、**Fleet 全局兜底默认模型**与发射台明牌快速切模型（仅对当前新会话生效，不改全局默认；锁定工作区时自动走纯模型档案路由）。
3. **跨工具通用 `.memory/` 记忆**：纯 Markdown 分层记忆（`NOW.md` / 架构 / 决策 / 踩坑 / 时间线），配合仓库自带 Skill 在 **DSH、Claude Code、Codex、Cursor、Antigravity** 间共用同一份记忆。
4. **🧭 个人助理（独立思考大模型 + `fleet_recall` 统一召回 + 防盲从诤友协议）**：在独立 `global-memory/assistant/` 主场绑定高智能思考模型并直通宿主联网/浏览器/连接器；首轮 0ms 注入个人核心记忆与跨项目脉冲；通过 `fleet_recall`（`ctx.sessionQuery` 冷读 + 零外部依赖 `node:sqlite` FTS5）一次检索已接管记忆、`episodes/`、`README/docs`、专家 Bot 与授权历史对话并支持 30 天一键建档；`4+1` 记忆结构分离北极星准则、兴趣习惯（`>=3` 次证据晋升）与盲区镜鉴（`Not Now` + 诤友踩刹车），空点默认续聊、盘点草稿进框不代发。
5. **`@Bot` 按需召唤**：任意对话里 `@专家 Bot` 或 `@其他项目` 跨项目借脑（L0 轻指针按需读取，跨会话写回走确认提案）。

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
