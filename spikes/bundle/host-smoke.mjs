import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// 正式包 dsh-superagent-fleet 的合成 smoke：不启动 DSH、不写真实目录。
// 历史版本（spike 包）的通过记录见 dev/archive/p0/evidence/P0-BUNDLE.md。

const host = await import('../../package/index.js');
const { apply, inject, name } = host;
assert.equal(name, 'dsh-superagent-fleet');
// 第一阶段（重设计）注入 workspaceRegistry；主动化 v1 批次 3（A2）补 systemPrompt。
assert.deepEqual(inject, ['commands', 'connection', 'tools', 'sessionController', 'workspaceRegistry', 'systemPrompt']);
assert.equal('Config' in host, false, 'the dependency-free bundle does not declare Config');

const root = await mkdtemp(path.join(tmpdir(), 'fleet-smoke-'));
const commandRegistrations = [];
const fetchRegistrations = [];
const toolRegistrations = [];
const disposers = [];
const ctx = {
  commands: {
    register(definition) {
      commandRegistrations.push(definition);
      return () => disposers.push('command');
    },
  },
  connection: {
    fetch: {
      register(route) {
        fetchRegistrations.push(route);
        return () => disposers.push('route');
      },
    },
  },
  tools: {
    register(definition) {
      toolRegistrations.push(definition);
      return () => disposers.push('tool');
    },
  },
  effect(callback) {
    return callback();
  },
};

apply(ctx, { controlRoot: root });
assert.equal(fetchRegistrations.length >= 30, true, `expected route registrations, got ${fetchRegistrations.length}`);
assert.equal(commandRegistrations.length, 2, 'fleet-init + fleet-status');
assert.equal(toolRegistrations.length, 25, 'v0.14.0 工具集（含 4 层个人记忆与只读跨项目委托）');

// 零 Session、未初始化控制目录时 status 路由仍可应答（面板引导路径）。
const status = fetchRegistrations.find((r) => r.path === '/api/superagent-fleet/status');
assert.deepEqual(status.methods, ['GET']);
const response = await status.fetch(new Request('http://127.0.0.1/api/superagent-fleet/status'));
assert.equal(response.status, 200);
const body = await response.json();
assert.equal(body.ok, true);
assert.equal(body.data.initialized, false);

// 命令契约：无参数命令不得声明空 input.hint（P0-BUNDLE 实测 normalizeDefinition）。
const fleetStatus = commandRegistrations.find((c) => c.name === 'fleet-status');
assert.equal(fleetStatus.input, undefined);
const fleetInit = commandRegistrations.find((c) => c.name === 'fleet-init');
assert.ok(fleetInit.input.hint.length > 0);

// 工具契约：无确认类写操作（fleet_jump 仅主对话，守卫在 execute 内）。
assert.deepEqual(toolRegistrations.map((t) => t.name), [
  'fleet_jump',
  'fleet_panorama',
  'fleet_workspace_memory_read',
  'fleet_recall',
  'fleet_assistant_memory_read',
  'fleet_assistant_memory_write',
  'fleet_delegate_readonly',
  'fleet_assistant_memory_forget',
  'fleet_workspaces',
  'fleet_workspace_adopt',
  'fleet_workspace_memory_init',
  'fleet_workspace_profile_refresh',
  'fleet_bots',
  'fleet_bot_read',
  'fleet_memory',
  'fleet_memory_teach',
  'fleet_memory_forget',
  'fleet_bot_create',
  'fleet_bot_confirm',
  'fleet_bot_reject',
  'fleet_memory_patch_confirm',
  'fleet_memory_patch_reject',
  'fleet_memory_dream',
  'fleet_bot_ingest_doc',
  'fleet_pulse',
]);
assert.equal(toolRegistrations.find((t) => t.name === 'fleet_jump').execute.length, 2, 'jump 需要 exec 读 agent.id');

for (const dispose of disposers) dispose();

await rm(root, { recursive: true, force: true });
console.log('Dependency-free Host apply synthetic smoke: PASS');
console.log('This does not prove bundle resolution, Cordis activation, Remote transport, or installation.');
