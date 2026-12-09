import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SuperagentFleetService } from '../../host/service.js';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MCP_SERVER_PATH = path.join(PACKAGE_ROOT, 'mcp', 'fleet-brain-server.mjs');

function createStdioRpcClient(child) {
  let buf = '';
  const pending = new Map();

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    while (true) {
      const nl = buf.indexOf('\n');
      if (nl === -1) break;
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve } = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });

  let nextId = 1;
  return {
    request(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`RPC timeout for ${method}`));
        }, 5000);
        pending.set(id, {
          resolve: (msg) => {
            clearTimeout(timer);
            resolve(msg);
          },
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    notify(method, params = {}) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
  };
}

test('v0.8.0 fleet-brain-server.mjs 真实 stdio MCP 往返：context / FTS5 search / read_doc / propose_memory（密钥拦截+提案落盘）', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fleet-v08-mcp-'));
  const controlRoot = path.join(root, 'control');
  const wsDir = path.join(root, 'demo-repo');
  await mkdir(path.join(wsDir, '.memory'), { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeFile(path.join(wsDir, '.memory', 'NOW.md'), '# NOW\n- 当前主题：完成 MCP 跨工具脑桥验证\n', 'utf8');

  // 使用 SuperagentFleetService 初始化控制目录、接管工作区、写入 ME.md 与创建 Bot
  const svc = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: {
      list: () => [{ id: 'ws-demo', path: wsDir, title: 'demo-repo', sessionIds: [] }],
    },
  });
  await svc.bootstrap();
  await svc.adoptWorkspace({ workspaceId: 'ws-demo' });
  await svc.updateMeProfile({ content: '# ME\n\n## 1. 品味\n- 所有跨工具建议优先轻量零依赖实现。\n' });
  const botRes = await svc.createFleetBot({
    kind: 'expert',
    name: '架构参谋',
    description: '系统架构审查',
    instructions: '关注边界清晰度',
    userConfirmed: true,
  });
  const botId = botRes.bot.id;

  // 构造符号链接测试：通过 bin 名 fleet-brain-mcp 启动 + .memory 内 symlink 穿越拦截
  const binLink = path.join(root, 'fleet-brain-mcp');
  await symlink(MCP_SERVER_PATH, binLink);
  const outsideSecret = path.join(root, 'outside.txt');
  await writeFile(outsideSecret, 'SECRET_OUTSIDE', 'utf8');
  await symlink(outsideSecret, path.join(wsDir, '.memory', 'escape.md'));

  const child = spawn(process.execPath, [binLink, '--control-root', controlRoot], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => {
    try { child.kill('SIGTERM'); } catch {}
  });

  const rpc = createStdioRpcClient(child);

  const init = await rpc.request('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'test', version: '1.0' } });
  assert.equal(init.result.serverInfo.name, 'fleet-brain-mcp');
  rpc.notify('notifications/initialized', {});

  const list = await rpc.request('tools/list');
  const names = list.result.tools.map((x) => x.name);
  assert.deepEqual(names, [
    'fleet_brain_context',
    'fleet_brain_search',
    'fleet_brain_read_doc',
    'fleet_brain_propose_memory',
  ]);

  const ctxCall = await rpc.request('tools/call', { name: 'fleet_brain_context', arguments: {} });
  const ctxData = JSON.parse(ctxCall.result.content[0].text);
  assert.match(ctxData.meProfile, /轻量零依赖/);
  assert.equal(ctxData.workspaces.length, 1);

  const searchCall = await rpc.request('tools/call', {
    name: 'fleet_brain_search',
    arguments: { query: '脑桥验证' },
  });
  const searchData = JSON.parse(searchCall.result.content[0].text);
  assert.equal(searchData.backend, 'fts5');
  assert.ok(searchData.results.length >= 1);

  const readCall = await rpc.request('tools/call', {
    name: 'fleet_brain_read_doc',
    arguments: { workspacePath: wsDir, doc: 'NOW.md' },
  });
  const readData = JSON.parse(readCall.result.content[0].text);
  assert.match(readData.content, /MCP 跨工具脑桥验证/);

  // 拒绝符号链接穿越与 "."
  const escCall = await rpc.request('tools/call', {
    name: 'fleet_brain_read_doc',
    arguments: { workspacePath: wsDir, doc: 'escape.md' },
  });
  assert.equal(escCall.result.isError, true);
  assert.match(escCall.result.content[0].text, /Symlink path traversal/);

  const dotCall = await rpc.request('tools/call', {
    name: 'fleet_brain_read_doc',
    arguments: { workspacePath: wsDir, doc: '.' },
  });
  assert.equal(dotCall.result.isError, true);

  // 含密钥提案必须拦截
  const badPropose = await rpc.request('tools/call', {
    name: 'fleet_brain_propose_memory',
    arguments: { botId, content: 'token is sk-1234567890abcdef123456' },
  });
  assert.equal(badPropose.result.isError, true);
  assert.match(badPropose.result.content[0].text, /SECRET_DETECTED/);

  // 正常提案必须进入 pending patches 且保留 ref
  const goodPropose = await rpc.request('tools/call', {
    name: 'fleet_brain_propose_memory',
    arguments: { botId, kind: 'rule', content: 'MCP 外部工具写记忆一律先呈批。', reason: '来自外部会话' },
  });
  assert.equal(goodPropose.result.isError, false);
  const patches = await svc.listFleetMemoryPatches({ botId, status: 'pending' });
  assert.equal(patches.patches.length, 1);
  assert.equal(patches.patches[0].ref, '来自外部会话');
  assert.match(patches.patches[0].proposals[0].content, /MCP 外部工具写记忆一律先呈批/);
});
