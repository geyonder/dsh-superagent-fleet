import test from 'node:test';
import assert from 'node:assert/strict';

import { SessionAdapter } from '../../host/sessions.js';

function makeCatalog(modelName) {
  return {
    default: { provider: 'deepseek', model: modelName },
    groups: [
      {
        id: 'deepseek',
        name: 'DeepSeek',
        models: [{ id: modelName, name: modelName }],
      },
    ],
  };
}

test('SessionAdapter.modelCatalog: DSH 0.3.0 优先读取 ctx.modelController.catalog()', async () => {
  const ctx = {
    sessionController: {},
    reflect: {
      get(name) {
        if (name === 'modelController') {
          return {
            async catalog() {
              return makeCatalog('deepseek-chat-v3');
            },
          };
        }
        return undefined;
      },
    },
  };
  const adapter = new SessionAdapter(ctx);
  const res = await adapter.modelCatalog();
  assert.equal(res?.default?.model, 'deepseek-chat-v3');
  assert.equal(res?.groups?.[0]?.provider, 'deepseek');
  assert.equal(res?.groups?.[0]?.models?.[0]?.model, 'deepseek-chat-v3');
});

test('SessionAdapter.modelCatalog: 无 modelController 时返回 null（DSH 0.4 不再回退已删除的 0.2.2 接口）', async () => {
  const ctx = {
    sessionController: {
      async modelCatalog() {
        return makeCatalog('deepseek-reasoner');
      },
    },
    reflect: {
      get() {
        return undefined;
      },
    },
  };
  const adapter = new SessionAdapter(ctx);
  const res = await adapter.modelCatalog();
  assert.equal(res, null);
});

test('SessionAdapter.modelCatalog: 两者均存在时优先 modelController.catalog()', async () => {
  let legacyCalled = false;
  const ctx = {
    sessionController: {
      async modelCatalog() {
        legacyCalled = true;
        return makeCatalog('legacy-model');
      },
    },
    reflect: {
      get(name) {
        if (name === 'modelController') {
          return {
            async catalog() {
              return makeCatalog('new-model');
            },
          };
        }
        return undefined;
      },
    },
  };
  const adapter = new SessionAdapter(ctx);
  const res = await adapter.modelCatalog();
  assert.equal(res?.default?.model, 'new-model');
  assert.equal(legacyCalled, false);
});

test('SessionAdapter.modelCatalog: 两者均不存在或 reflect.get 抛错时安全返回 null', async () => {
  const ctx = {
    sessionController: {},
    reflect: {
      get() {
        throw new Error('service not ready');
      },
    },
  };
  const adapter = new SessionAdapter(ctx);
  assert.equal(await adapter.modelCatalog(), null);
});

test('SessionAdapter.list: 向 sessionController.list 传入双参 ({}, AbortSignal)', async () => {
  let receivedArgs = null;
  const ctx = {
    sessionController: {
      async list(...args) {
        receivedArgs = args;
        return [{ sessionId: 's-1', cwd: '/tmp/ws', running: false, agentAvailable: true, blank: false, updatedAt: 100 }];
      },
    },
  };
  const adapter = new SessionAdapter(ctx);
  const list = await adapter.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].sessionId, 's-1');
  assert.equal(receivedArgs.length, 2);
  assert.deepEqual(receivedArgs[0], {});
  assert.equal(typeof receivedArgs[1]?.aborted, 'boolean');
  assert.equal(receivedArgs[1]?.aborted, false);
});

test('SessionAdapter.setSandboxMode: 写入合法 sandbox/mode 并拒绝非法模式', () => {
  const appended = [];
  const ctx = {
    sessionController: {},
    reflect: {
      get(name) {
        if (name !== 'agents') return null;
        return {
          get(sessionId) {
            return {
              session: {
                append(type, data) {
                  appended.push({ sessionId, type, data });
                },
              },
            };
          },
        };
      },
    },
  };
  const adapter = new SessionAdapter(ctx);
  const ok = adapter.setSandboxMode('s-ro', 'read-only');
  assert.deepEqual(ok, { applied: true, mode: 'read-only' });
  assert.deepEqual(appended, [{ sessionId: 's-ro', type: 'sandbox/mode', data: { mode: 'read-only' } }]);
  assert.throws(() => adapter.setSandboxMode('s-ro', 'invalid-mode'), /sandbox mode/);
});
