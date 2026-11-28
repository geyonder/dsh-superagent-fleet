# 文档索引

本目录包含面向用户的 **5 份开源深度指南（`guides/`）** 与产品规格说明。

> **历史冷归档提示：`docs/archive/` 为过往迭代设计方案、评审记录与历史台账，日常使用与新开 Agent 会话默认无需阅读。**

---

## 一、开源深度指南（`docs/guides/`）

| 指南 | 内容概览 |
| --- | --- |
| [产品设计哲学、同类项目对比与演进蓝图](guides/landscape-and-philosophy.md) | 五条设计第一性原理、12+ 同类项目/论文全景对比、四次架构做减法复盘、Non-Goals 与迭代蓝图 |
| [上手指南与日常工作流](guides/getting-started.md) | 安装、两阶段路径确认、零侵入接管、三档模型配置、Launchpad 日常用法与会话顶栏返航 |
| [快速模型路由、三档选模型与专家 Bot](guides/routing-and-bots.md) | 0ms 直配 + 450ms LLM 路由引擎、`route-log` 纠偏学习、局部挂挡原理、项目名片与目录型专家 Bot |
| [工作区活记忆（`.memory/`）与跨机同步](guides/memory-system.md) | 开启 `.memory/`、团队大仓无痕接入、双段式原片归档、安装 `skills/workspace-memory/` 全局 Skill/Hook |
| [命令、工具、接口与开发手册](guides/reference.md) | 2 条斜杠命令、18 个模型工具、45 条 HTTP 路由、存储布局、常见排障与全量测试命令 |

---

## 二、产品说明与入口链接

- 产品规格总览：[产品说明.md](产品说明.md)
- 开源仓库门面：[../README.md](../README.md)
- 插件包维护者手册：[../package/README.md](../package/README.md)
