# P0 spikes

这些目录是可复现的最小验证，不是完整 MVP 实现。统一状态见 `../docs/archive/p0/API验证记录.md`，详细边界见 `../docs/archive/p0/evidence/`。主线程在 DSH `0.2.2-rc.2` 联合复跑 registry/projection/Session 为 **28/28 PASS**；真实安装、浏览器、模型与持久化冷恢复不在此结果内。

## 联合复跑

```bash
node --test spikes/registry/registry.test.mjs spikes/projection/*.test.mjs spikes/session/session-api.test.mjs
```

Session 使用真实 Host API + synthetic admission-only Agent；`accepted` 不是模型完成。固定 sessionId 不是 reservation，Handoff 必须核对实际 create 返回。

## Bundle

```bash
node --check package/index.js
node --check package/client.js
node spikes/bundle/static-check.mjs
node spikes/bundle/host-smoke.mjs
node --experimental-loader ./spikes/bundle/cordis-loader.mjs spikes/bundle/schema-smoke.mjs
```

- `static-check.mjs`：manifest、exports、locale 和关键注册静态检查。
- `cordis-loader.mjs`：仅将当前 DSH 内置 Cordis/Schemastery 包映射给独立能力探针。
- `host-smoke.mjs`：真实零依赖 Host 源码 + 合成 ctx；验证命令、回包和 dispose。
- `schema-smoke.mjs`：独立的真实 Schemastery 默认导入/Config 探针；不是最终 bundle 的依赖或激活证明。

不证明 plugin_manager 安装、Cordis Host 激活、Remote transport 或浏览器面板。

## Registry

```bash
node --test spikes/registry/registry.test.mjs
```

验证 JSON registry 的排他锁、commitSeq/task revision CAS、requestId 幂等、原子 rename、异常注入和损坏隔离。不是 YAML/完整业务状态机/多主机验证。

## Projection

见 `projection/README.md` 和 `../docs/archive/p0/evidence/P0-PROJECTION.md`。真实 `SessionProjectionRegistry` 与纯函数测试分开记录，不冒充 Host/Client 挂载。

## Session

代码与结果见 `session/` 和 `../docs/archive/p0/evidence/P0-SESSION.md`。不使用真实模型凭据；`accepted` 不等于完成，Client `openSession` 未被合成测试覆盖。

## 规则

- 测试只使用 OS 临时目录或各目录被忽略的 `.tmp/`。
- 无第三方新依赖，不访问真实 NAS、生产项目或凭据。
- 失败与修正必须写入证据；不得只保留最后一次全绿输出。
- DSH 升级后重跑受影响 spike，旧结果仅作历史证据。
