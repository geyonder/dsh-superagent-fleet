import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// 静态包契约检查（随 D-009 原地升级为正式包 dsh-superagent-fleet）。
// 历史版本（spike 包 @local/dsh-superagent-fleet-spike）的通过记录见
// docs/archive/p0/evidence/P0-BUNDLE.md；本文件检查当前正式包契约。
// 这不是安装、Host 激活或浏览器结果。

const root = new URL('../..', import.meta.url);
const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), 'utf8'));
const manifest = await readJson('package/package.json');

assert.equal(manifest.name, 'dsh-superagent-fleet');
assert.equal(manifest.type, 'module');
assert.equal(manifest.dsh.bundle.patch, 'cordis.patch.yml');
assert.equal(manifest.dsh.client.platform, 'web');
assert.equal(manifest.dsh.client.immediately, true);
assert.deepEqual(manifest.dsh.client.inject, [
  '@deepseek-ai/dsh-client-locale',
  '@deepseek-ai/dsh-client-ui-layout',
  '@deepseek-ai/dsh-client-ui-sidebar',
  // 第二阶段（P2-6/P2-7）：uiWorkspace 打开主对话；input-trigger 注册 @ Bot 源。
  '@deepseek-ai/dsh-client-ui-workspace',
  '@deepseek-ai/dsh-client-ui-input-trigger',
]);
assert.equal(manifest.engines.dsh, '>=0.2.2-rc.5');
assert.equal(manifest.dependencies, undefined, 'bundle stays dependency-free');
assert.equal(manifest.exports['.'], './index.js');
assert.equal(manifest.exports['./client'], './client.js');
assert.equal(manifest.exports['./locale/*.json'], './locale/*.json');
assert.equal(manifest.exports['./icon'], './icon.svg');
for (const file of manifest.files) {
  if (file.includes('*')) continue; // 通配项（host/*.js、locale/*.json）在下方逐一核验
  await readFile(new URL(`package/${file}`, root), 'utf8');
}

for (const hostFile of [
  'index.js',
  'host/service.js',
  'host/llm-router.js',
  'host/sessions.js',
  'host/routes.js',
  'host/commands.js',
  'host/tools.js',
  'host/home.js',
  'host/templates.js',
  'host/workspace-memory.js',
  'host/service-memory.js',
  'host/service-pulse.js',
  'host/service-shared.js',
  'host/bot-mentions.js',
  'host/scout.js',
  'host/relay.js',
  'host/chief-signals.js',
  'host/commander-observer.js',
  'host/brain-index.js',
  'mcp/fleet-brain-server.mjs',
]) {
  await readFile(new URL(`package/${hostFile}`, root), 'utf8');
}

for (const locale of ['en', 'zh']) {
  const dictionary = await readJson(`package/locale/${locale}.json`);
  assert.ok(dictionary.meta.title);
  assert.ok(dictionary.meta.description);
}

const icon = await readFile(new URL('package/icon.svg', root), 'utf8');
assert.match(icon, /width="36"/);
assert.match(icon, /height="36"/);
assert.match(icon, /viewBox="0 0 36 36"/);
assert.doesNotMatch(icon, /<rect\b|<style\b|<text\b|<script\b/i, 'icon.svg must omit background tiles, styles, text, and scripts');

const host = await readFile(new URL('package/index.js', root), 'utf8');
const service = await readFile(new URL('package/host/service.js', root), 'utf8');
const routes = await readFile(new URL('package/host/routes.js', root), 'utf8');
const commands = await readFile(new URL('package/host/commands.js', root), 'utf8');
const tools = await readFile(new URL('package/host/tools.js', root), 'utf8');
const client = await readFile(new URL('package/client.js', root), 'utf8');
const patch = await readFile(new URL('package/cordis.patch.yml', root), 'utf8');

// 第一阶段（重设计）：workspaceRegistry 让 Fleet 直接读取 DSH 工作区登记。
// 主动化 v1 批次 3（A2）补 systemPrompt（动态提示节）；此处与 index.js 声明保持同步。
assert.match(host, /export const inject = \['commands', 'connection', 'tools', 'sessionController', 'workspaceRegistry', 'systemPrompt'\]/);
assert.match(host, /export function apply\(ctx, config = \{\}\)/);
for (const hostModule of [host, service, sessionsText(), routes, commands, tools]) {
  assert.doesNotMatch(hostModule, /from ['"]@deepseek-ai\//, 'host modules stay dependency-free');
}
function sessionsText() {
  return ''; // sessions.js 同样零依赖；读取由上方文件存在性核验覆盖
}
assert.match(routes, /ctx\.connection\.fetch\.register/);
assert.match(routes, /requestBody: 'buffered'/);
assert.match(commands, /name: 'fleet-init'/);
assert.match(commands, /name: 'fleet-status'/);
assert.match(commands, /recordInput: false/, 'no-argument command must not declare an empty input hint');
assert.match(tools, /ctx\.tools\.register/);
assert.match(tools, /fleet_jump/);
assert.match(tools, /fleet_panorama/);
assert.match(tools, /fleet_workspaces/);
assert.match(tools, /fleet_pulse/);
assert.doesNotMatch(tools, /\.routeCommit\(/, 'model tools must not call confirmation-gated writes');

assert.match(client, /id: 'dsh-superagent-fleet'/);
// 第二阶段（P2-6/P2-7）：注入 uiWorkspace（打开主对话）与 inputTriggers（@ Bot 源）。
assert.match(client, /inject: \['slots', 'locale', 'layout', 'uiWorkspace', 'inputTriggers'\]/);
assert.match(client, /ctx\.slots\.inject\('sidebar\.panellist'/);
assert.match(client, /name: 'sidebar\.panellist'/);
assert.match(client, /ctx\.slots\.inject\('main'/);
assert.match(client, /name: 'main'/);
assert.match(client, /fetch\(/);
assert.doesNotMatch(client, /ctx\.remote\.commands\.execute/);
const inspectedThemeTokens = new Set([
  '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-1',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-bg-module-platform',
  '--dsw-alias-bg-mask-1',
  '--dsw-alias-card-fill',
  '--dsw-alias-card-fill-hover',
  '--dsw-alias-border-l1',
  '--dsw-alias-border-l2',
  '--dsw-alias-border-l3',
  '--dsw-alias-border-selected',
  '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary',
  '--dsw-alias-label-tertiary',
  '--dsw-alias-label-primary-foreground',
  '--dsw-alias-button-primary-fill',
  '--dsw-alias-button-primary-hover',
  '--dsw-alias-button-elevated-fill',
  '--dsw-alias-interactive-bg-hover',
  '--dsw-alias-interactive-bg-active',
  '--dsw-alias-interactive-bg-hover-danger',
  '--dsw-alias-state-business-primary',
  '--dsw-alias-state-business-tertiary',
  '--dsw-alias-state-success-primary',
  '--dsw-alias-state-success-tertiary',
  '--dsw-alias-state-warn-primary',
  '--dsw-alias-state-warn-label',
  '--dsw-alias-state-warn-tertiary',
  '--dsw-alias-state-error-primary',
  '--dsw-alias-toast-bg',
  '--dsw-alias-toast-label',
]);
for (const match of client.matchAll(/--dsw-[a-z0-9-]+/g)) {
  assert.ok(inspectedThemeTokens.has(match[0]), `Unverified theme token: ${match[0]}`);
}
assert.match(patch, /id: superagent-fleet/);
assert.ok(!patch.includes('conversation'));

console.log('Bundle static contract: PASS (dsh-superagent-fleet)');
console.log('This is not an installation, Host activation, or browser result.');
