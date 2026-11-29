# 文档索引

本目录区分「面向使用者」的指南与「面向开发者/维护者」的规格和手册。

---

## 一、面向使用者（`docs/guides/`）

| 指南 | 内容概览 |
| --- | --- |
| [上手指南与日常工作流](guides/getting-started.md) | 安装、首次目录确认、工作区接管、模型设置与四种日常用法 |
| [灵感来源与设计取舍](guides/landscape-and-philosophy.md) | 项目缘起（DeepSeek Super Agent 文章与原型）、借鉴与取舍、项目侵入性说明与非目标 |
| [智能路由、模型分档与 `@Bot` 知识代理](guides/routing-and-bots.md) | 路由原理、纠偏学习、三档局部选模型、`@Bot` 跨项目借脑与多专家会诊 |
| [工作区记忆（`.memory/`）与跨工具同步](guides/memory-system.md) | 按需开启 `.memory/`、多人仓库无痕模式、分层与行数控制、跨工具 Skill/Hook 安装 |

---

## 二、面向开发者与维护者

| 文档 | 内容概览 |
| --- | --- |
| [命令、工具、接口与开发手册](guides/reference.md) | 2 条斜杠命令、19 个模型工具、46 条 HTTP 接口、目录布局、常见排查与测试命令 |
| [内部产品规格说明](产品说明.md) | 对象模型、交互契约、状态流转与权限守卫 |
| [插件包说明](../package/README.md) | `package/` 面向使用者的安装与能力速览（源码架构见 [reference.md](./guides/reference.md)） |
| [仓库主页](../README.md) | 面向初次了解者的精简产品介绍与快速开始 |
