# Superagent Fleet（DSH轻舰队）

**给 DeepSeek Harness 装上个人助理、智能调度和跨工具记忆——一个入口管完你所有的 AI 工作。**

[English README](README_EN.md) ｜ [中文文档](docs/README.md)

[![CI](https://github.com/geyonder/dsh-superagent-fleet/actions/workflows/ci.yml/badge.svg)](https://github.com/geyonder/dsh-superagent-fleet/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/version-v0.16.2-blue)](#快速开始)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.4.0%2B-success)](#快速开始)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen)](#快速开始)
[![Cross-Agent Memory](https://img.shields.io/badge/.memory%2F-DSH%20%7C%20Claude%20Code%20%7C%20Codex%20%7C%20Cursor%20%7C%20Antigravity-purple)](docs/guides/workspace-memory.md)
[![Blog](https://img.shields.io/badge/blog-%E8%88%B8%E6%89%AC%E5%8F%B7-orange)](https://www.geyonder.com)

## 快速开始

完整版作为 DSH 插件运行在本地电脑或常开服务器上；如果你暂时不用 DSH，也可以单独只装其中的跨工具 `.memory/` 记忆 Skill：

### 方式一：安装完整版 DSH 插件（DSH轻舰队）

> [!WARNING]
> **非兼容大版本升级提示（`v0.16.0` 仅支持 DSH `0.4.0+`）**
> - `v0.16.0` 起原生适配 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) **`0.4.0+`**（`engines.dsh: >=0.4.0-rc.1 <0.5.0-0`），移除了旧版 `0.2.x`/`0.3.x` 兼容分支，**不再支持 DSH `0.3.0` 及以下版本**。
> - **升级请先升级 DSH 到 `0.4.0+`**，再运行 `dsh plugin --profile web add dsh-superagent-fleet@latest`（已有 `.memory/`、个人知识库与手动配置的路由模型均自动无损迁移，无需手工操作）。
> - **仍停留在 DSH `0.3.0` 的用户**，请锁定安装兼容末版：`dsh plugin --profile web add dsh-superagent-fleet@0.15.1`（切勿直接拉 `@latest`）。

适合 DSH `0.4.0+` 用户，支持本地电脑或自己的常开服务器，需要 Node.js `^24.22.3` 或 `>= 26.13.1`（[详细上手指南](docs/guides/getting-started.md)）：

```bash
dsh plugin --profile web add dsh-superagent-fleet
dsh web
```

> 也可在 DSH 内置插件市场 **`dsh-market`** 或 **[1024 Store](https://deepseek1024.com)** 搜索 `dsh-superagent-fleet` 一键安装；DSH `0.4.0+` 用户升级用 `dsh plugin --profile web add dsh-superagent-fleet@latest`。

### 方式二：不用 DSH？只装「Fleet 轻记忆」跨工具 `.memory/` Skill
适合 **WorkBuddy / TRAE / Claude Code / Codex / Cursor / Antigravity** 用户，装进本机全局 Skills 目录，换工具、开新窗不再重讲项目背景（[详细说明](docs/guides/workspace-memory.md)）：

```bash
git clone https://github.com/geyonder/dsh-superagent-fleet.git
node dsh-superagent-fleet/skills/superagent-fleet-memory/install.mjs --dry-run   # 先预览会装到哪
node dsh-superagent-fleet/skills/superagent-fleet-memory/install.mjs             # 一键安装
```

![Superagent Fleet 主控台全景](docs/assets/launchpad-overview.png)

## 它和常见工具有什么不同？

这套东西主要解决的是**个人（或极小团队）同时推进多条工作线、手头摊子多**的麻烦，而不是大团队、大型项目的工程协作问题。它不是为了取代市面上的专业工具，只是选了一条更简单、更透明的路：

| 对比对象 | 它们的强项 | DSH轻舰队（Superagent Fleet）的取舍 |
| --- | --- | --- |
| **Muse / Grok Bot 等云端助理** | 开箱即用，24 小时在云端帮你对接外部网页和服务 | 跑在自己的电脑或服务器上，能直接改本地代码仓和文档，所有记录都在自己手里，不绑云端、随时能换工具 |
| **T3 Code / Orca 等多 Agent 工作台** | 自由聚合多个 Agent 订阅，在一个界面里并行开分支写代码、看改动、合 PR | 更关心十几个长期项目怎么不丢线头、怎么配一个看全局的个人助理（两者完全可以一起用） |
| **Mem0 / OpenMemory / Zep / Letta 等记忆插件** | 向量库或知识图谱检索能力强，适合大规模知识库 | 不装数据库、不建黑盒，记忆就是目录里的几份短 Markdown，AI 记错了打开就能改，换工具打开同一个目录照样接得上 |

> 想看更详细的设计取舍，可以翻一下 [设计思路与“我们故意不做什么”](docs/guides/philosophy.md)。

## 核心体验

### 1. 安静克制的个人助理：4 层记忆、静默整理与只读跨项目调研
个人助理住在一个独立的目录里，平时不刷屏、不讨好，主要帮你做四件事：
- **4 层个人记忆 + 多目录个人知识库 + 真正可遗忘**：个人助理把你的长期原则（`core.md`）、当前重点与到期事项（`active.md`）、按需专题与成品目录（`people/topics/artifacts` + `artifacts/` 正式交付物）和月度证据（`evidence/`）分层存放，并借助 DSH `0.4` 多目录工作区环境自动挂载完整 `global-memory/`（助理记忆、成品与专家库均可在 DSH 原生侧边栏直接预览，也支持统一 Git 未提交盘点与提交）；明确说「忘掉某件事」或用设置页「硬遗忘与屏蔽词」安全阀时全链路清理并拦截复活。
- **两阶段夜间静默整理、规则透明可定制、安全 Git 同步与克制 Web 提醒，绝不发早报垃圾**：在「🌙 后台记忆整理与同步」里提供省流 / 均衡 / 多设备全自动 3 档预设、独立整理模型与 Token 预算护栏，无新改动 0 消耗跳过；可只读查看内置标准整理规则，并在 `dream-custom.md` 补充个人整理偏好（随个人知识库同步、升级不覆盖）；有新进展时串行整理项目 `.memory/` 与个人助理记忆（整理历史支持**一键回退**），并按需开启安全 Git 同步（`off` / `commit` / `sync`，密钥拦截、公开仓排除 `episodes/`、绝不强推）或 **AI 智能仓库同步开关**；同时在「🔔 提醒与通知」里集中管理免打扰时段与独立 0 消耗的到期巡检、异步调研交付与跨项目「等你拍板/刚跑完」浏览器桌面通知（首页单行轻提醒条支持一键推迟/完成，另可选 1 行 Bark/飞书 Webhook 兜底手机锁屏推送）。
- **只读跨项目调研委托**：想深入某个已接管项目查代码实现或排查风险、但暂不切过去改代码时，个人助理可派一次性只读委托任务（底层强制禁用写工具与终端命令），同步当场给结论或后台跑完自动把报告落盘到成品目录并更新事项。
- **随时 `@` 自己的专家或其他项目帮忙**：把常用经验整理成独立文件夹，在任意对话里打个 `@` 就能请进来，默认只带一段简短目录，不撑爆上下文。

**记忆实战**：只说 6 个字「帮我把投影关掉」（不提型号与控制脚本），助理自动关联专题记忆直接办妥：

![记忆实战：6 个字自动关联专题记忆关闭客厅投影仪](docs/assets/memory-scene-a-projector.gif)

**只读跨项目调研委托**：不切出个人助理窗口，派只读子代理深入其他项目核对预算明细（禁写、禁终端命令），顺手抓出原表里的统计口径误差：

![只读跨项目调研委托实战：不切窗口核对项目预算明细](docs/assets/memory-scene-d-delegate.gif)

> 更多真实场景演示（全新窗口 5 秒无缝续接、半夜想开新坑时的温和刹车与交互拍板卡、后台静默整理 5 次记录回看），见 [个人助理、静默整理与 `@Bot`](docs/guides/assistant-and-bots.md)。

### 2. 一句话智能路由与自动选模型，一屏管完十几个项目
不改 DSH 原来的聊天框，只在外面套一层清爽的总入口，手机单手也能用：
- **一句话直达 + 借力官方辅助模型零配置自动选模型**：在首页直接说想干嘛，路由小模型默认跟随 DSH `0.4` 官方辅助模型（开箱即用，也可在统一三段模型与档案选择器里手动指定），自动送到对应项目或交给 **🧭 个人助理**（随手杂事也归助理，临时文件自动隔离在独立 `scratch/`）；还能按任务自动切模型档案（个人助理自动模式同样生效），只对这一次新开的对话生效，不改乱全局默认。
- **所有活跃会话一目了然**：哪个项目卡在等你确认、哪个刚跑完还没看、哪个正在跑，全部置顶；点进去还是原生对话，点顶栏 **`[🏠 Fleet]`** 一键退回。

<p align="center">
  <img src="docs/assets/mobile-triage.png" alt="手机端一屏单手控场" width="320" />
</p>

![一句话智能路由、自动选模型与后台运行演示](docs/assets/smart-routing-demo.gif)

### 3. 跨工具不断线的 `.memory/` 纯 Markdown 记忆
不搭数据库，也不跑后台服务，直接用几份控制好长度的 Markdown 把项目进度和踩过的坑留在目录里（比如 `NOW.md` 不超过 60 行，每次直接覆盖更新；方案讨论收敛后自动归档并在末尾附 1 行透明回执，去掉“要不要归档”的确认税）。**DSH、Claude Code、Codex、Cursor、Antigravity** 打开同一个目录，读写的是同一份记忆。

默认会在项目目录里建一个 `.memory/` 文件夹（有一定侵入性，换来记忆跟着项目走）；在意目录干净的话，也支持**零改动只接管**或**团队仓无痕模式**（写进本地 `.git/info/exclude`，队友完全看不见）。

![查看项目 .memory/ 分层记忆与历史讨论归档](docs/assets/memory-workflow.png)

## 我们故意不做什么，以及欢迎一起改进

老实说，这套东西目前只是达到了**“初步好用”**的状态，还有很多粗糙的地方，欢迎提 Issue、分享你的用法，或者一起把它打磨得更顺手。

但不管是现在还是以后，有一条底线我们想一起守住——**刻意避免工程上和功能上的复杂化**：
- 保持零第三方运行时依赖，不引入重型数据库和外部服务；
- 保持所有记忆都是人能直接看、直接改的纯 Markdown；
- 不另造聊天界面，不做自动群聊，不发定时早报打扰人。

## 文档导航

| 文档 | 适合谁看 |
| --- | --- |
| **[DSH 完整版上手指南](docs/guides/getting-started.md)** | 装了 DSH 插件的人：安装、目录接管、一句话跳转、模型档案与手机日常用法 |
| **[个人助理、静默整理与 `@Bot`](docs/guides/assistant-and-bots.md)** | 想配好个人助理 4 层记忆、桌面提醒、只读调研、后台静默整理和专家 `@Bot` 的人 |
| **[`.memory/` 跨工具项目记忆指南](docs/guides/workspace-memory.md)** | 想了解 `.memory/` 文件规则与无痕模式，或只在 Claude Code / Codex / Cursor 里单独装记忆 Skill 的人 |
| **[设计思路与“我们故意不做什么”](docs/guides/philosophy.md)** | 好奇为什么做成这样、以及它和常见工具取舍边界的人 |
| **[命令、接口与开发手册](docs/guides/reference.md)** | 维护者和折腾党：全部命令、工具、HTTP 接口、目录结构与测试命令 |

## 作者与协议

- 作者博客：**[舸扬号（www.geyonder.com）](https://www.geyonder.com)**（附初版设计复盘：[《给 DeepSeek Harness 写了个多工作区主控台，顺便把项目记忆做成了跨工具的 Markdown》](https://www.geyonder.com/posts/dsh-superagent-fleet-console)）
- 开源协议：**[MIT License](LICENSE)** ｜ 零第三方依赖

如果这套简单、透明的用法正好帮到了你，欢迎点个 ⭐ Star，或者来 [Issues](https://github.com/geyonder/dsh-superagent-fleet/issues) 聊聊你的想法。
