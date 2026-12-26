# Superagent Fleet（DSH轻舰队）

**给 DeepSeek Harness 装上个人助理、智能调度和跨工具记忆——一个入口管完你所有的 AI 工作。**

## 快速开始

### 方式一：安装完整版 DSH 插件（DSH轻舰队）
兼容 DSH `0.2.2-rc.5` 与 `0.3.0`，需要 Node.js `24.x`：

```bash
dsh plugin --profile web add dsh-superagent-fleet
dsh web
```

### 方式二：不用 DSH？只装「Fleet 轻记忆」跨工具 `.memory/` Skill
适合 **WorkBuddy / TRAE / Claude Code / Codex / Cursor / Antigravity** 用户：

```bash
git clone https://github.com/geyonder/dsh-superagent-fleet.git
node dsh-superagent-fleet/skills/superagent-fleet-memory/install.mjs --dry-run
node dsh-superagent-fleet/skills/superagent-fleet-memory/install.mjs
```

![Superagent Fleet 主控台全景](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/launchpad-overview.png)

- **仓库与完整文档**：[github.com/geyonder/dsh-superagent-fleet](https://github.com/geyonder/dsh-superagent-fleet)（[English README](https://github.com/geyonder/dsh-superagent-fleet/blob/main/README_EN.md)）
- **作者博客**：[舸扬号（www.geyonder.com）](https://www.geyonder.com)
- **协议**：[MIT](https://github.com/geyonder/dsh-superagent-fleet/blob/main/package/LICENSE)（零第三方依赖）

## 核心体验

1. **安静克制的个人助理、浏览器桌面提醒、只读跨项目调研与 `@Bot`**：4 层纯 Markdown 个人记忆与成品目录随时续接；后台空闲时围绕当前事项悄悄整理进度与专题笔记（没变化 0 消耗、不发早报垃圾、绝不擅改核心原则）；独立 0 消耗到期巡检、异步调研交付与跨项目待确认支持浏览器桌面弹窗提醒、首页一键推迟/完成，以及可选 1 行 Bark/飞书 Webhook 锁屏推送；需要深入查某项目源码时可发起只读委托回收结论（DSH `0.3.0+`）；任意对话里打 `@` 即可请自己的专家或其他项目来帮忙。
2. **一句话智能路由与自动选模型，一屏管完所有项目**：首页一句话自动送到对应项目并选好合适模型，不改乱全局默认；所有目录里「等你确认 / 刚跑完 / 正在跑」的会话、待办和未提交改动集中在一页，手机单手也顺手。
3. **跨工具不断线的 `.memory/` 纯 Markdown 记忆**：纯 Markdown 留在项目目录里，看得见、随时能改，支持零改动只接管或团队仓无痕模式。

![一句话智能路由、自动选模型与后台运行演示](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/smart-routing-demo.gif)

![记忆实战：6 个字自动关联专题记忆关闭客厅投影仪](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/memory-scene-a-projector.gif)

## 文档导航

完整中文文档请见仓库 [docs/guides/](https://github.com/geyonder/dsh-superagent-fleet)：

- [DSH 完整版上手指南](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/getting-started.md)
- [个人助理、静默整理与 `@Bot`](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/assistant-and-bots.md)
- [`.memory/` 跨工具项目记忆指南](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/workspace-memory.md)
- [设计思路与“我们故意不做什么”](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/philosophy.md)
- [命令、接口与开发手册](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/reference.md)
