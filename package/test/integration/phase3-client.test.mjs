// 阶段 3 客户端契约测试：语言包键位对齐、面板结构、主题 token 与安全约束。
// 运行：node --test 'package/test/integration/*.test.mjs'
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..', '..');
const read = (p) => readFile(path.join(root, p), 'utf8');

test('语言包：en/zh 键位完全对齐且 meta 齐全', async () => {
  const en = JSON.parse(await read('package/locale/en.json'));
  const zh = JSON.parse(await read('package/locale/zh.json'));
  const enKeys = Object.keys(en).sort();
  const zhKeys = Object.keys(zh).sort();
  assert.deepEqual(zhKeys, enKeys);
  assert.ok(en.meta.title && en.meta.description);
  assert.ok(zh.meta.title && zh.meta.description);
  for (const key of ['panelLabel', 'title', 'loading', 'retry', 'empty', 'groupPending', 'groupActive', 'groupDone',
    'onboardTitle', 'initButton', 'dispatchTitle', 'previewButton', 'confirmDispatch', 'planSave',
    'bindCurrent', 'createSession', 'openSession', 'complete', 'cancelTask', 'reopen', 'block',
    'autoHandoff', 'autoHandoffNote', 'autoHandoffTimeout', 'inboxMatch', 'inboxConfirm', 'inboxPlaceholder',
    'waitingDecision', 'needsAttention', 'awaitingReview', 'blockerQuestion', 'jumpSession', 'diagnostics']) {
    assert.ok(en[key] && zh[key], `missing locale key: ${key}`);
  }
  // 状态与运行时枚举键齐全
  for (const status of ['draft', 'planned', 'active', 'blocked', 'completed', 'archived', 'cancelled']) {
    assert.ok(en[`status_${status}`], `missing status_${status}`);
  }
  for (const runtime of ['idle', 'running', 'waiting-user', 'disconnected', 'stale', 'failed', 'unknown']) {
    assert.ok(en[`runtime_${runtime}`], `missing runtime_${runtime}`);
  }
  for (const role of ['pending', 'active', 'superseded', 'source']) {
    assert.ok(en[`role_${role}`], `missing role_${role}`);
  }
});

test('client.js：插槽注册、API 基路径与安全约束', async () => {
  const client = await read('package/client.js');
  assert.match(client, /id: '@local\/superagent-fleet'/);
  // 第二阶段（P2-6/P2-7）：注入 uiWorkspace（打开主对话）与 inputTriggers（@ 源）。
  assert.match(client, /inject: \['slots', 'locale', 'layout', 'uiWorkspace', 'inputTriggers'\]/);
  assert.match(client, /ctx\.slots\.inject\('sidebar\.panellist'/);
  assert.match(client, /ctx\.slots\.inject\('main'/);
  assert.match(client, /ctx\.slots\.inject\('conversation\.input\.dock'/);
  assert.match(client, /key: PANEL_ID/);
  assert.match(client, /api\/superagent-fleet\//);
  // 蓝图 6.3：副作用不放 render；不替换 app root；不使用斜杠命令模拟接口
  assert.doesNotMatch(client, /document\.body\.innerHTML/);
  assert.doesNotMatch(client, /ctx\.remote\.commands\.execute/);
  assert.doesNotMatch(client, /<script|eval\(/);
  // 只使用已核验的主题 token
  const allowed = new Set([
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
    assert.ok(allowed.has(match[0]), `unverified theme token: ${match[0]}`);
  }
  // 关键交互位存在（供 Playwright/CDP 验收复用）。派发入口已收进主工作区会话
  //（2026-11-19：面板 DispatchDialog 随旧任务台退役），面板保留只读详情与结单操作。
  for (const testid of ['fleet-panel', 'fleet-refresh', 'fleet-onboard-init', 'fleet-plan-save',
    'fleet-auto-handoff', 'fleet-open-router', 'fleet-open-bots', 'fleet-open-settings',
    'fleet-tab-home', 'fleet-open-workspaces', 'fleet-ws-search', 'fleet-ws-select-all',
    'fleet-ws-batch-adopt', 'fleet-ws-init-memory', 'fleet-memory-init-modal', 'fleet-memory-init-confirm', 'fleet-memory-init-cancel',
    'fleet-bot-profile-refresh-', 'fleet-bot-create-open', 'fleet-router-card',
    'fleet-state-waiting', 'fleet-state-working', 'fleet-state-review', 'fleet-back-to-router',
    'fleet-pending-badge', 'fleet-waiting-dock', 'fleet-dock-jump-']) {
    assert.ok(client.includes(`'${testid}'`) || client.includes(`"${testid}"`) || client.includes(`\`${testid}`) || client.includes(testid), `missing data-testid ${testid}`);
  }
  // P4-4 第三步：旧任务台界面代码已删除（InboxCard/CreateCard 不复存在）。
  // 2026-11-19：DispatchDialog（依赖已删除的 task/preview、task/commit 路由）一并删除。
  // 2026-11-25：对外发布前清理旧胶囊迁移面板、死开关 syncSharedMemoryToRepo 与开发期遗留提示。
  assert.doesNotMatch(client, /function InboxCard|function CreateCard|function DispatchDialog/);
  assert.doesNotMatch(client, /fleet-migrate|fleet-legacy-console|fleet-setting-sync-shared/);
  // 幕僚长焦点台（D-018）：列表/头部去噪——rev 不再出现在任务卡与详情头部。
  assert.doesNotMatch(client, /rev \$\{task\.revision\}/);
  assert.doesNotMatch(client, /key: 'rev', style: styles\.chip/);
  // 焦点派生字段被卡片消费
  assert.match(client, /focus\.blockerQuestion/);
  assert.match(client, /focus\.nextActionSummary/);
  assert.match(client, /memSrc_workspace/);
});

test('client.js 工厂可执行：返回 inject/apply，词典键与 JSON 一致', async () => {
  const vm = await import('node:vm');
  const fs = await import('node:fs');
  const src = fs.readFileSync(path.join(root, 'package/client.js'), 'utf8');
  const sandbox = {
    require: (name) => {
      if (name === 'react') {
        return { createElement: (...args) => ({ args }), useState: (v) => [v, () => {}], useCallback: (f) => f, useEffect: () => {} };
      }
      throw new Error(`unexpected require: ${name}`);
    },
    window: { __ModuleLoader__: { load(obj) { sandbox.__mod = obj.factory(sandbox.require); } } },
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { timeout: 2000 });
  const mod = sandbox.__mod;
  assert.ok(mod, 'factory must register via window.__ModuleLoader__.load');
  assert.equal(JSON.stringify(mod.inject), JSON.stringify(['slots', 'locale', 'layout', 'uiWorkspace', 'inputTriggers']));
  assert.equal(typeof mod.apply, 'function');

  // 词典与 locale/*.json 同键（快照提取）。锚点带行首换行：只匹配模块级 return，
  // 不会被函数内更深缩进的 return { 干扰（第二阶段在词典后新增了 @ 源构建函数）。
  const start = src.indexOf('const localeDictionaries');
  const end = src.indexOf('\n    return {', start);
  const dicts = vm.runInNewContext(`${src.slice(start, end)}\nlocaleDictionaries;`, {}, { timeout: 2000 });
  for (const lang of ['en', 'zh']) {
    const json = JSON.parse(await read(`package/locale/${lang}.json`));
    assert.deepEqual(
      JSON.stringify(Object.keys(json).sort()),
      JSON.stringify(Object.keys(dicts[lang]).sort()),
      `${lang}.json 与内联词典键位不一致`,
    );
    // 译文内容也必须逐键一致（此前只对比键名，文案漂移不会被测出）。
    // 经 JSON 往返消除 vm 上下文的原型差异，只比较纯值。
    assert.deepEqual(JSON.parse(JSON.stringify(dicts[lang])), json, `${lang}.json 与内联词典译文不一致`);
  }
});
