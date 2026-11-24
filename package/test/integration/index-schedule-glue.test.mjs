// Q6（mypc 联调发现的缺陷）回归测试：宿主服务的安全读取。
// 模拟 cordis 上下文代理的关键行为——未在 inject 声明的服务，经属性访问抛
// "cannot get property ... without inject"；ctx.reflect.get 则无此要求。
// 运行：node --test 'package/test/integration/*.test.mjs'
import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveScheduleService } from '../../index.js';

// 构造一个行为对齐 cordis（@deepseek-ai/cordis lib/index.js ReflectService.handler）
// 的假 ctx：读 props 里登记的属性走代理规则，其余属性直通。
function fakeCordisCtx({ services = {} } = {}) {
  const target = {
    reflect: {
      get: (name) => services[name],
    },
  };
  return new Proxy(target, {
    get: (t, prop) => {
      if (Reflect.has(t, prop)) return Reflect.get(t, prop);
      if (prop in services) {
        throw new Error(`cannot get property "${String(prop)}" without inject`);
      }
      return undefined;
    },
  });
}

test('Q6：ctx.schedule 直读（未 inject）会抛错——旧缺陷的行为基线', () => {
  const ctx = fakeCordisCtx({ services: { schedule: { create: async () => ({}) } } });
  assert.throws(() => ctx.schedule, /without inject/);
});

test('Q6：宿主有 schedule 服务 → resolveScheduleService 经 reflect 取到并返回', () => {
  const schedule = { create: async () => ({ id: 's1' }) };
  const ctx = fakeCordisCtx({ services: { schedule } });
  assert.equal(resolveScheduleService(ctx), schedule);
});

test('Q6：宿主无 schedule 服务（reflect.get 返回 undefined）→ 返回 null 不抛', () => {
  const ctx = fakeCordisCtx({});
  assert.equal(resolveScheduleService(ctx), null);
});

test('Q6：取到的对象没有 create 方法 → 视为不可用返回 null', () => {
  const ctx = fakeCordisCtx({ services: { schedule: { somethingElse: true } } });
  assert.equal(resolveScheduleService(ctx), null);
});

test('Q6：极端宿主没有 reflect → 返回 null 不抛（插件仍可激活）', () => {
  const bare = {};
  assert.equal(resolveScheduleService(bare), null);
});
