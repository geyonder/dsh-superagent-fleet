# P0 Session Projection spike

仅使用合成 `SessionHeader`/`SessionEvent` 形状；不启动 DSH profile，不读取真实 Session、项目或凭据。

```bash
node --version
node --test spikes/projection/*.test.mjs
```

默认从任务指定的全局安装读取真实 runtime。可用 `DSH_ROOT=/path/to/@deepseek-ai/dsh` 覆盖安装根目录。

- `projection.mjs`：无依赖、纯同步的单 Session `ProjectionDefinition` 形内核，以及任务级多 Session 血缘/checkpoint 编排。
- `projection.test.mjs`：纯函数与故障恢复矩阵。
- `runtime-smoke.test.mjs`：真实 `@deepseek-ai/dsh-session-projection@0.2.1-rc.5` exports，在隔离 `Context` 中执行 `register/restoreFloor/restore/viewCheckpoint`。

`projectTask` 的 `quarantine` 是交给后续文件适配器的恢复计划，不是已执行的文件隔离。本 spike 不做 Markdown 渲染、原子替换、Host/Client 挂载或真实 Session 订阅。完整证据见 `docs/archive/p0/evidence/P0-PROJECTION.md`。
