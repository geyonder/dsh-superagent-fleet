# Superagent Fleet（DSH轻舰队）

**给 DeepSeek Harness 装上个人助理、智能调度和跨工具记忆——一个入口管完你所有的 AI 工作。**

## 快速开始

### 方式一：安装完整版 DSH 插件（DSH轻舰队）

> **⚠️ 非兼容升级提示（`v0.16.0` 仅支持 DSH `0.4.0+`）**
> - `v0.16.0` 起仅兼容 DSH **`0.4.0+`**（`engines.dsh: >=0.4.0-rc.1 <0.5.0-0`），不再支持 DSH `0.3.0` 及以下版本。
> - 老用户升级请**先将 DSH 升级至 `0.4.0+`**，再升级本插件（已有 `.memory/`、个人知识库与自定义模型配置自动无损迁移）。
> - 仍使用 DSH `0.3.0` 的用户请锁定版本：`dsh plugin --profile web add dsh-superagent-fleet@0.15.1`。

原生适配 DSH `0.4.0+`，需要 Node.js `^24.22.3` 或 `>= 26.13.1`：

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

1. **安静克制的个人助理、两阶段夜间整理、安全 Git 同步与只读调研**：4 层纯 Markdown 个人记忆与成品目录随时续接，借助 DSH `0.4` 多目录工作区原生挂载完整 `global-memory/`，历史会话检索直连官方 `ctx.sessionSearch`；免打扰集中归入「提醒与通知」绝不拦夜间整理，支持 3 档预设、独立整理模型、只读查看内置整理规则与 `dream-custom.md` 个人偏好定制、项目 `.memory/` → 个人助理两阶段静默整理与整理历史一键回退，按需开启多设备安全 Git 同步（密钥拦截、绝不强推）或 AI 智能仓库同步开关；独立 0 消耗到期巡检、异步调研交付与跨项目待确认支持浏览器桌面弹窗与可选 Webhook 锁屏推送；支持只读委托回收结论与设置页硬遗忘安全阀；任意对话打 `@` 即可请专家或其他项目帮忙。
2. **零配置一句话智能路由与统一模型选择器**：路由小模型默认跟随 DSH `0.4` 官方辅助模型（开箱即用，也可通过统一三段模型与档案选择器手选），首页一句话自动送到对应项目并选好合适模型，不改乱全局默认；所有目录里「等你确认 / 刚跑完 / 正在跑」的会话、待办和未提交改动集中在一页，手机单手也顺手。
3. **跨工具不断线的 `.memory/` 纯 Markdown 记忆**：纯 Markdown 留在项目目录里，方案收敛自动归档并附 1 行透明回执，看得见、随时能改，支持零改动只接管或团队仓无痕模式。

![一句话智能路由、自动选模型与后台运行演示](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/smart-routing-demo.gif)

![记忆实战：6 个字自动关联专题记忆关闭客厅投影仪](https://raw.githubusercontent.com/geyonder/dsh-superagent-fleet/main/docs/assets/memory-scene-a-projector.gif)

## 文档导航

完整中文文档请见仓库 [docs/guides/](https://github.com/geyonder/dsh-superagent-fleet)：

- [DSH 完整版上手指南](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/getting-started.md)
- [个人助理、静默整理与 `@Bot`](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/assistant-and-bots.md)
- [`.memory/` 跨工具项目记忆指南](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/workspace-memory.md)
- [设计思路与“我们故意不做什么”](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/philosophy.md)
- [命令、接口与开发手册](https://github.com/geyonder/dsh-superagent-fleet/blob/main/docs/guides/reference.md)
