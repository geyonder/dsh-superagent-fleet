import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// 正式包 @local/superagent-fleet 的合成 smoke：不启动 DSH、不写真实目录。
// 历史版本（spike 包）的通过记录见 docs/archive/p0/evidence/P0-BUNDLE.md。

const host = await import('../../package/index.js');
const { apply, inject, name } = host;
assert.equal(name, '@local/superagent-fleet');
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
assert.equal(fetchRegistrations.length >= 40, true, `expected route registrations, got ${fetchRegistrations.length}`);
assert.equal(commandRegistrations.length, 4, 'fleet-init/handoff/done + 2026-11-19 新增只读 fleet-status');
assert.equal(toolRegistrations.length, 24, '旧 4 + 阶段二 6 + 阶段三 3 + remind_cancel + adopt/bot_confirm/dream/pulse + reject/patch_confirm/patch_reject + ingest_doc + memory_init/profile_refresh');

// 零 Session、未初始化控制目录时 status 路由仍可应答（面板引导路径）。
const status = fetchRegistrations.find((r) => r.path === '/api/superagent-fleet/status');
assert.deepEqual(status.methods, ['GET']);
const response = await status.fetch(new Request('http://127.0.0.1/api/superagent-fleet/status'));
assert.equal(response.status, 200);
const body = await response.json();
assert.equal(body.ok, true);
assert.equal(body.data.initialized, false);

// 命令契约：无参数命令不得声明空 input.hint（P0-BUNDLE 实测 normalizeDefinition）。
const fleetDone = commandRegistrations.find((c) => c.name === 'fleet-done');
assert.equal(fleetDone.input, undefined);
const fleetInit = commandRegistrations.find((c) => c.name === 'fleet-init');
assert.ok(fleetInit.input.hint.length > 0);

// 工具契约：无确认类写操作（fleet_dispatch/fleet_finish 仅主对话，守卫在 execute 内）。
assert.deepEqual(toolRegistrations.map((t) => t.name), [
  'fleet_workspaces',
  'fleet_workspace_adopt', // 2026-11-22 UX 模块一：主对话直批接管（2026-11-26 改为默认零侵入）
  'fleet_workspace_memory_init', // 2026-11-26 独立按需开启 .memory/ 记忆
  'fleet_workspace_profile_refresh', // 2026-11-26 刷新项目路由名片
  'fleet_bots',
  'fleet_memory',
  'fleet_memory_teach',
  'fleet_memory_forget',
  'fleet_dispatch',
  'fleet_bot_create',
  'fleet_bot_confirm', // 2026-11-22 UX 模块一：建 Bot 提案对话内确认
  'fleet_bot_reject', // 2026-11-25 P1
  'fleet_memory_patch_confirm', // 2026-11-25 P1
  'fleet_memory_patch_reject', // 2026-11-25 P1
  'fleet_memory_dream', // 2026-11-22 UX 模块五：语义化做梦
  'fleet_bot_ingest_doc', // 2026-11-25 晚：目录型 Bot 文档收编
  'fleet_pulse', // 2026-11-22 UX 模块六：项目脉搏
  'fleet_progress',
  'fleet_finish',
  'fleet_remind_cancel', // P0-A（2026-11-20）
  'fleet_list',
  'fleet_get',
  'fleet_create_draft_task',
  'fleet_steer',
]);
assert.equal(toolRegistrations.find((t) => t.name === 'fleet_dispatch').execute.length, 2, 'dispatch 需要 exec 读 agent.id');
const fleetHandoff = commandRegistrations.find((c) => c.name === 'fleet-handoff');
assert.ok(fleetHandoff.input.hint.length > 0);

for (const dispose of disposers) dispose();

await rm(root, { recursive: true, force: true });
console.log('Dependency-free Host apply synthetic smoke: PASS');
console.log('This does not prove bundle resolution, Cordis activation, Remote transport, or installation.');
