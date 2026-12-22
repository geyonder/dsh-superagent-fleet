# `.memory/` 跨工具项目记忆指南

这篇文档只讲 `.memory/` 项目记忆本身，**完全不依赖 DSH**。无论你用的是 **Claude Code、Codex、Cursor、Antigravity** 还是 **DSH**，只要按这套方式放在项目目录里，开新窗口、换工具打开同一个目录，都能接着上次的进度干，不用把背景从头再讲一遍。

![查看项目 .memory/ 分层记忆与历史讨论归档](../assets/memory-workflow.png)

## 1. 为什么用纯 Markdown，不用数据库？

市面上的很多记忆插件会把记录存进向量数据库或外部服务里。这么做检索能力强，但个人平时干活常遇到三个麻烦：
- **看不见、改不动**：AI 记错了一句话或者记住了一个已经放弃的方案，你很难直接打开删掉。
- **换个工具就失忆**：记忆绑在某一个客户端或插件里，今天用 Claude Code、明天换 Cursor，又得从头讲。
- **越记越乱**：把所有聊天碎片一股脑塞进库里，久了之后搜出来一堆过时信息，反而干扰模型判断。

`.memory/` 的思路很简单：**把项目记忆变成目录里的几份短 Markdown 文件，并且给每份文件定好规矩和行数上限。** 任何编辑器随时能看能改，Git 能看清每一行变动，换任何 AI 工具都能直接读。

## 2. 目录里这几份文件各管什么？

为了不把上下文撑爆，`.memory/` 按“多久读一次”分成了几份固定文件：

| 文件 | 写什么 | 怎么维护 | 什么时候读 |
| --- | --- | --- | --- |
| `.memory/NOW.md` | **此刻在干什么、卡在哪、下一步是什么** | 每次直接覆盖更新，严格控制在 **60 行以内** | 每次开新窗口先看它 |
| `.memory/architecture.md` | 项目目录结构、模块怎么分工 | 保持在 200 行以内 | 改代码前按需看 |
| `.memory/decisions.md` | 为什么选了这个方案、放弃了什么 | 推翻旧决定时写清「以前 → 现在」 | 准备改方案或架构前看 |
| `.memory/pitfalls.md` | 踩过的坑、测试命令、环境注意事项 | 踩坑就顺手补一条 | 排障和跑测试前看 |
| `.memory/timeline.md` | 项目大事记 | **只追加，不删旧记录** | 复盘或写阶段总结时看 |
| `.memory/episodes/` | 聊透一个大方案后的完整记录（上段结论，下段原话） | 聊完大方案说一句「归档」自动生成 | **平时写代码不读**，复盘或后台整理时才看 |

这套分工的核心在于**克制**：平时开新对话，模型只需要先扫一眼 60 行以内的 `NOW.md`，再按任务挑 1–2 篇相关文档看，不会一上来就把几万字历史塞进上下文。

## 3. 不用 DSH，怎么安装「Fleet 轻记忆」（`superagent-fleet-memory`）？

运行仓库自带的安装脚本，一行命令就能把这套 Skill（技术标识 `superagent-fleet-memory`）装进本机全局目录（支持 WorkBuddy、TRAE、Cursor、Claude Code、Codex、Antigravity 等）：

```bash
git clone https://github.com/geyonder/dsh-superagent-fleet.git
node dsh-superagent-fleet/skills/superagent-fleet-memory/install.mjs --dry-run   # 先预览会装到哪
node dsh-superagent-fleet/skills/superagent-fleet-memory/install.mjs             # 一键安装
```

装好之后，配合自带的启动检查脚本，每次新开对话时会在后台花约 1 毫秒看一眼当前目录：
- 如果目录里没有 `.memory/`，**什么也不做、零打扰**；
- 如果有 `.memory/`，会提醒模型按需先读 `NOW.md` 和 1–2 篇相关文档；
- 如果发现 `NOW.md` 超过 3 天没更新，还会顺手提醒你刷新一下近况。

## 4. 团队仓库不想提交 `.memory/` 怎么办？

如果这是多人协作的代码仓库，你不希望把自己的 `.memory/` 或 `AGENTS.md` 改动推到远端，可以用**团队仓库无痕模式**：

1. 不修改仓库原有的 `AGENTS.md`（或 `.gitignore`）；
2. 把 `.memory/` 写进你本机的 `.git/info/exclude` 文件里：
   ```text
   .memory/
   ```

这样 `.memory/` 只存在于你自己的电脑上，你平时在 Claude Code / Codex / Cursor / DSH 里照样跨工具共用，执行 `git status` 和 `git push` 时完全看不见，不会影响队友。

## 5. 日常怎么用最顺手？

- **刚接手一个项目**：让 AI 扫一眼仓库，帮你初始化 `.memory/NOW.md` 和 `architecture.md`。
- **干完一件事准备收工**：顺口说一句「更新一下 `.memory/NOW.md`」，或者记一条新踩的坑到 `pitfalls.md`。
- **聊透了一个重要方案**：说一句「把刚才的方案讨论归档到 `episodes/`」，保留核心结论和关键原话，以后再换工具也不会把刚否决的方案重提一遍。
- **发现 AI 记错了**：直接用编辑器打开对应的 `.md` 文件改掉就行，不用跟模型反复纠正。
