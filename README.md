# Superagent Fleet

**给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）做的一个多项目总控台：在一个页面管完所有本地目录、一句大白话直达对应项目、配一个会后台「静默整理」的个人助理，还自带一套 Claude Code / Codex / Cursor 都能共用的纯 Markdown 项目记忆（`.memory/`）。**

[English README](README_EN.md) ｜ [中文文档](docs/README.md)

[![CI](https://github.com/geyonder/dsh-superagent-fleet/actions/workflows/ci.yml/badge.svg)](https://github.com/geyonder/dsh-superagent-fleet/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/version-v0.12.0-blue)](#快速开始)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.3.0%20%7C%200.2.2--rc.5%2B-success)](#快速开始)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen)](#快速开始)
[![Cross-Agent Memory](https://img.shields.io/badge/.memory%2F-DSH%20%7C%20Claude%20Code%20%7C%20Codex%20%7C%20Cursor%20%7C%20Antigravity-purple)](#4-跨工具通用的-memory-项目记忆不用-dsh-也能单独装)
[![Blog](https://img.shields.io/badge/blog-%E8%88%B8%E6%89%AC%E5%8F%B7-orange)](https://www.geyonder.com)

> ✅ **v0.12.0 已支持 DSH `0.3.0`**（同时兼容 DSH ≥ `0.2.2-rc.5`，Node.js `24.x`）—— 升级命令：`dsh plugin --profile web add dsh-superagent-fleet@latest`

> 📝 初版设计复盘：《**[给 DeepSeek Harness 写了个多工作区主控台，顺便把项目记忆做成了跨工具的 Markdown](https://www.geyonder.com/posts/dsh-superagent-fleet-console)**》

![Superagent Fleet 主控台全景](docs/assets/launchpad-overview.png)

---

## 它帮你解决什么麻烦？

如果你电脑里常年挂着十几个目录（代码仓库、博客、周报、脚本、调研笔记），平时还会在 DSH、Claude Code、Codex、Cursor 之间换着用，大概都遇到过这些烦心事：

| 以前怎么干活 | 用上 Superagent Fleet 之后 |
| --- | --- |
| 几个项目同时在后台跑，手机上要挨个切目录，才知道哪个卡在等你确认 | 所有目录里「等你确认 / 刚跑完 / 正在跑」的会话全放在同一屏，手机单手就能处理 |
| 突然想到件小事，得先找目录、开新窗、切模型；写个临时脚本还怕把正经仓库弄脏 | 首页直接打一句话，自动送到对应项目并选好合适的模型；临时杂活自动进沙箱 |
| 长对话越聊越乱，新开窗口或换 Claude Code / Cursor 打开，项目背景又得从头讲 | 把项目进度和踩过的坑记在目录里的 `.memory/` 项目记忆中，换工具照样接得上 |
| 想配个个人助理盯着全局，但又怕它每天弹早报刷屏，或者只会顺着你夸好 | 空闲时在后台「静默整理」并留存最近 5 条可回看记录（不弹多余未读），想开新坑撞上重点时先给你「提醒刹车」 |

---

## 核心功能

### 1. 一屏看清所有项目，手机单手就能管
不改 DSH 原来的聊天框，只在外面套一层清爽的总入口：
- **所有活跃会话一目了然**：哪个项目卡在等你批准、哪个刚跑完还没看、哪个正在后台跑，全部置顶；点进去还是原生对话，点顶栏 **`[🏠 Fleet]`** 一键退回。
- **项目近况汇总**：下半屏自动列出每个项目最近的待办和没提交的代码改动。点任意一条待办，会先帮你把草稿填进目标输入框，看一眼没问题再发，绝不替你乱发消息。

<p align="center">
  <img src="docs/assets/mobile-triage.png" alt="手机端一屏单手控场" width="320" />
</p>

### 2. 首页一句话直达，还能按任务自动选模型
在外面突然冒出个念头，直接在首页输入框敲一句（比如「把博客导航链接修一下」「帮我排一下今晚的优先级」）：
- **自动分流**：属于某个项目的，直接打开那个项目；跨项目盘点和规划，自动交给 **🧭 个人助理**；随手查命令、写一次性脚本，自动放进独立沙箱，不弄脏正经仓库。
- **自动挑合适的模型（不改全局默认）**：你可以把平时常用的模型分成「轻量速办 / 日常主力 / 深度攻坚 / 写作润色」几套档案，也可以在首页底栏随时一键切换。每次选模型**只对这一次新建的对话生效**，不会把 DSH 的全局默认模型改乱。
- **很省额度**：点项目按钮或句子里带项目名，完全不花 Token 直接跳转；需要判断去哪时，也可以单独绑一个便宜的本地小模型。

![首页一句话智能路由演示](docs/assets/smart-routing-demo.gif)

### 3. 🧭 个人助理：记得住事、不盲从、会后台静默整理
个人助理住在一个独立的目录里，可以单独给它配一个更擅长思考的大模型，平时能帮你做三件事：

- **跨项目翻旧账**：不管记忆记在哪个项目的项目记忆（`.memory/`）、文档里，还是之前的聊天记录里，直接问它「上个月我们为什么放弃了某某方案？」，它会自动翻出来给你看，不靠瞎猜。首次使用还能一键帮你扫描近 30 天的项目记录，快速整理出你的个人重点清单。
- **敢给你「提醒刹车」**：很多 AI 习惯顺着人夸好——你半夜手痒想重构旧脚手架，它还鼓掌叫好。你可以把「当前重点」和「明确暂缓做的事」写进助理记忆里；以后你再冲动开新坑，它会先温和提醒你一句，顺手把好点子存进待办灵感池里防忘。如果你确认「这次就是要做」，它立刻停止劝阻，全力帮你推进。
- **后台「静默整理」，不发早报垃圾，整理明细透明可查**：很多定时工具动不动每天早上给你推一条未读日报，三天就看烦了。Fleet 的做法很克制：
  - **平时悄悄整理**：直接复用个人助理的思考模型。你空闲一段时间后，助理先免费检查有没有新对话或项目记忆（`.memory/`）变动（没变化直接跳过、0 消耗）；有变化时悄悄把进展记进助理纪要、把零散想法收进待办灵感池（**绝不偷偷改你的个人原则或业务代码**，也**不制造任何未读会话**）。
  - **最近 5 次整理明细随时点开回看，一键带给助理核销**：每次静默整理参考了哪几个项目、多少场对话、新增了哪些纪要、待办灵感与待对账项，都会保存在设置页卡片里。随时可以点「查看记录」切过去 5 条核对，并点 **「🧭 带给助理对账/消化」** 把待对账项和灵感带草稿送进助理对话一键核销（如果近期没有新对话或项目记忆变更，手动点击也会直接跳过、0 消耗）。
  - **偶尔真正提醒**：默认不开每日早报。只有当你连续跑偏很久、或者某个核心项目有代码改了几天一直忘提交时，它才会轻声新开一条对话提醒你（同一提醒 7 天内不重复打扰；你也可以按需手动开启「每周一次」复盘提醒）。

![个人助理思考模型、后台静默整理与模型档案设置](docs/assets/assistant-proactivity-settings.png)

### 4. 跨工具通用的 `.memory/` 项目记忆（不用 DSH 也能单独装）
不搭向量数据库，也不装后台服务，直接用纯 Markdown 把项目记忆留在目录里，换任何编辑器都能打开改：
- `NOW.md`（控制在 60 行以内，只写当前进度和卡点，每次直接覆盖更新）
- `architecture.md` / `decisions.md` / `pitfalls.md`（结构、决策和踩坑记录，开新窗口按需挑 1–2 篇看，不撑爆上下文）
- `timeline.md`（只追加的大事记）+ `episodes/`（聊透大方案后的完整记录，平时写代码不读，复盘或后台静默整理时才看）

配合仓库自带的安装脚本，**DSH、Claude Code、Codex、Cursor、Antigravity** 打开同一个目录，读写的是同一份项目记忆。本插件自己从 `v0.1` 写到 `v0.12.0`，全程就是靠这套 `.memory/` 在不同窗口和工具之间接力写完的。

![查看项目 .memory/ 分层记忆与历史讨论归档](docs/assets/memory-workflow.png)

### 5. 随时 `@` 自己的专家和项目来帮忙
你可以把自己常用的经验（比如家庭网络折腾记录、部署规范、写作风格）建成一个个独立的「专家 Bot」，每个接管的项目也自带一个「项目 Bot」。在任意对话里打个 `@` 就能喊它们来帮忙——默认只带一段极短的目录简介，模型需要哪篇再去翻，既省上下文，又不会互相串台。

---

## 对原项目目录有没有改动？三档自己选

把记忆以纯 Markdown 放在项目目录里，好处是随时能手改、不绑定任何工具；如果你在意项目目录干净，提供三档自选：

- **只接管工作区（零改动）**：只用总控台、看 Git 改动和一句话跳转，**原目录一个文件都不碰**。
- **开启 `.memory/`（默认推荐）**：在项目里新建 `.memory/` 目录，并在 `AGENTS.md` 末尾加 2 行说明（原文件自动备份）。
- **团队仓库无痕模式**：不改 `AGENTS.md`，把 `.memory/` 写进本地 `.git/info/exclude`，自己本地跨工具随便用，推代码时远端仓库完全看不见。

---

## 快速开始

### 方式一：安装 DSH 插件
支持 DSH `0.2.2-rc.5` 与 `0.3.0`、Node.js `24.x`（DSH `0.3.0` 需 `>= 24.22.3`）：

```bash
dsh plugin --profile web add dsh-superagent-fleet
dsh web
```

- 也可以在 DSH 内置插件市场 **`dsh-market`** 或 **[1024 Store](https://deepseek1024.com)** 直接搜索 `dsh-superagent-fleet` 一键安装。
- 本地源码链接安装：
  ```bash
  git clone https://github.com/geyonder/dsh-superagent-fleet.git
  dsh plugin --profile web add 'dsh-superagent-fleet@link:/绝对路径/dsh-superagent-fleet/package'
  ```

### 方式二：不用 DSH，单独在 Claude Code / Cursor / Codex 使用 `.memory/`
这套项目记忆（`.memory/`）不依赖 DSH，一行命令就能装进本机全局 Skills 目录：

```bash
git clone https://github.com/geyonder/dsh-superagent-fleet.git
node dsh-superagent-fleet/skills/workspace-memory/install.mjs --dry-run   # 先预览会装到哪
node dsh-superagent-fleet/skills/workspace-memory/install.mjs             # 一键安装
```

---

## 文档导航

| 文档 | 看这篇能了解什么 |
| --- | --- |
| **[上手指南与日常用法](docs/guides/getting-started.md)** | 安装、基础配置，以及日常最常用的 5 个场景 |
| **[项目记忆（`.memory/`）、个人助理与后台静默整理](docs/guides/memory-system.md)** | `.memory/` 怎么用、团队仓怎么无痕、个人助理怎么提醒刹车和静默整理 |
| **[智能路由、模型档案与 `@Bot`](docs/guides/routing-and-bots.md)** | 怎么配快捷路由、怎么按任务自动选模型、怎么 `@` 专家帮忙 |
| **[设计思路与取舍](docs/guides/landscape-and-philosophy.md)** | 为什么不用向量库、为什么砍掉每日早报、以及一路做减法的思考 |
| **[接口与开发手册（给维护者）](docs/guides/reference.md)** | 全部命令、工具、HTTP 接口、目录结构与测试命令 |

---

## 作者与协议

- 作者博客：**[舸扬号（www.geyonder.com）](https://www.geyonder.com)**
- 开源协议：**[MIT License](LICENSE)** ｜ 零第三方依赖

如果你也在十几个本地目录和好几个 AI 工具之间切来切去，欢迎点个 ⭐ Star，或者在 [Issues](https://github.com/geyonder/dsh-superagent-fleet/issues) 聊聊你的用法。
