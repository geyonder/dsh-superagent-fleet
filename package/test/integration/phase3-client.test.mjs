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
  for (const key of ['panelLabel', 'title', 'loading', 'retry', 'tabOverview', 'tabWorkspaces', 'tabBots', 'tabSettings',
    'onboardTitle', 'initButton', 'launcherTitle', 'launcherPlaceholder', 'launcherSubmit', 'launcherDraft',
    'liveSectionTitle', 'advisorSectionTitle', 'panoramaSectionTitle', 'dockHomeBtn',
    'settingDefaultHomeScreen', 'wsOpenChatBtn', 'panoramaContinueBtn', 'panoramaNewChatBtn']) {
    assert.ok(en[key] && zh[key], `missing locale key: ${key}`);
  }
  for (const key of ['liveWaitingBadge', 'liveUnreadBadge', 'liveRunningBadge', 'liveIdleBadge',
    'dockBadgeWaiting', 'dockBadgeUnread', 'dockBadgeRunning']) {
    assert.ok(en[key] && zh[key], `missing badge key: ${key}`);
  }
});

test('client.js：插槽注册、API 基路径与安全约束', async () => {
  const client = await read('package/client.js');
  assert.match(client, /id: 'dsh-superagent-fleet'/);
  // 第二阶段（P2-6/P2-7）：注入 uiWorkspace（打开主对话）与 inputTriggers（@ 源）。
  assert.match(client, /inject: \['slots', 'locale', 'layout', 'uiWorkspace', 'inputTriggers'\]/);
  assert.match(client, /ctx\.slots\.inject\('sidebar\.panellist'/);
  assert.match(client, /ctx\.slots\.inject\('main'/);
  assert.match(client, /ctx\.slots\.inject\('conversation\.session\.header\.utilities'/);
  assert.match(client, /ctx\.slots\.inject\('conversation\.hero\.options'/);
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
  // 关键交互位存在（v0.3.1：实时路由预览、近期已完成含沙箱、全景待办带草稿、会话顶栏、落地条）。
  for (const testid of ['fleet-panel', 'fleet-refresh', 'fleet-onboard-init',
    'fleet-tab-home', 'fleet-open-workspaces', 'fleet-open-bots', 'fleet-open-settings',
    'fleet-omni-launcher', 'fleet-launcher-input', 'fleet-launcher-submit', 'fleet-launcher-draft',
    'fleet-route-preview', 'fleet-live-sessions', 'fleet-recent-sessions',
    'fleet-advisor', 'fleet-advisor-btn', 'fleet-panorama', 'fleet-panorama-todo',
    'fleet-pulse-refresh', 'fleet-setting-default-home',
    'fleet-setting-router-model', 'fleet-setting-router-min-chars', 'fleet-setting-tiering-enabled',
    'fleet-routing-advanced-toggle', 'fleet-routing-test-input', 'fleet-routing-test-btn',
    'fleet-ws-search', 'fleet-ws-select-all', 'fleet-ws-batch-adopt', 'fleet-ws-open-chat',
    'fleet-ws-routing-btn', 'fleet-ws-routing-modal',
    'fleet-ws-init-memory', 'fleet-memory-init-modal', 'fleet-memory-init-confirm', 'fleet-memory-init-cancel',
    'fleet-bot-profile-refresh-', 'fleet-bot-create-open',
    'fleet-session-header', 'fleet-header-workspace', 'fleet-header-home',
    'fleet-route-landing-banner', 'fleet-waiting-dock', 'fleet-dock-jump-']) {
    assert.ok(client.includes(`'${testid}'`) || client.includes(`"${testid}"`) || client.includes(`\`${testid}`) || client.includes(testid), `missing data-testid ${testid}`);
  }
  // v0.3.1 不变量：全景待办、未提交改动与 AI 梳理建议只带草稿进输入框，绝不自动 api('launch')
  const panoStart = client.indexOf('function ProjectsPanoramaSection');
  const panoEnd = client.indexOf('function FleetPanel');
  assert.ok(panoStart > 0 && panoEnd > panoStart);
  const panoSrc = client.slice(panoStart, panoEnd);
  assert.doesNotMatch(panoSrc, /api\(['"]launch['"]/);
  assert.match(panoSrc, /navigateToWorkspaceBlank/);
  // v0.3.0 清理：旧任务台/handoff/DispatchDialog/legacy console 已全部移除。
  assert.doesNotMatch(client, /function InboxCard|function CreateCard|function DispatchDialog|function TaskCard|function AdvisorSection|function FleetQuickSwitcherDock/);
  assert.doesNotMatch(client, /fleet-migrate|fleet-legacy-console|fleet-setting-sync-shared|fleet-plan-save|fleet-auto-handoff/);
  // v0.3.0 新特性断言
  assert.match(client, /defaultHomeScreen/);
  assert.match(client, /jump-poll/);
  // v0.8.0 评审静态守卫：杜绝未定义函数/主题 Token/无效 Chip tone 与缺失 CSS 类
  assert.doesNotMatch(client, /\bformatRelTime\b/);
  assert.doesNotMatch(client, /\bT\.text2\b|\bT\.accent\b/);
  assert.doesNotMatch(client, /tone:\s*['"](err|ok)['"]/);
  assert.match(client, /\.fleet-col\s*\{/);
  assert.match(client, /\.fleet-section-title\s*\{/);
});

test('client.js previewSmartRoute 与后端 resolveSmartRoute 判定完全一致', async () => {
  const vm = await import('node:vm');
  const { resolveSmartRoute } = await import('../../host/service.js');
  const src = await read('package/client.js');
  const start = src.indexOf('function normSlugClient');
  const end = src.indexOf('    function Chip(');
  assert.ok(start > 0 && end > start);
  const fn = vm.runInNewContext(`${src.slice(start, end)}\npreviewSmartRoute;`, {}, { timeout: 2000 });

  const projects = [
    {
      id: 'ws-research',
      title: 'my-deep-research',
      path: '/tmp/my-deep-research',
      routingProfile: '学术论文追踪与每日播客生成工作台',
      nowDigest: { summaryItems: ['RSS 解析去重'], todoItems: ['补齐 arXiv API 重试退避'] },
    },
    {
      id: 'ws-dsh',
      title: 'dsh',
      path: '/tmp/dsh',
      routingProfile: 'DeepSeek Harness 插件宿主与客户端',
      routingAliases: ['车队', 'fleet'],
      nowDigest: { summaryItems: ['面板插槽适配'], todoItems: [] },
    },
  ];

  const cases = [
    '我想去 dsh 改一下',
    '去车队',
    '去 my deepresearch 讨论记忆架构',
    '帮我查一下明年端午节是星期几',
  ];
  for (const text of cases) {
    const clientRes = fn(text, projects);
    const hostRes = resolveSmartRoute({ text, workspaces: projects });
    assert.equal(clientRes.kind, hostRes.kind, `kind mismatch for: ${text}`);
    assert.equal(Boolean(clientRes.isPureNav), Boolean(hostRes.isPureNav), `isPureNav mismatch for: ${text}`);
    if (hostRes.kind === 'workspace') {
      assert.equal(clientRes.workspace.id, hostRes.workspace.id, `workspace mismatch for: ${text}`);
      assert.equal(clientRes.matchReason, hostRes.matchReason, `matchReason mismatch for: ${text}`);
    }
  }
  assert.equal(fn('帮我查一下明年端午节是星期几', projects).kind, 'none');

  // 歧义候选校验（纯名称直配同时命中两个工作区）
  const ambigProjects = [
    ...projects,
    { id: 'ws-research-sub', title: 'deep-research', path: '/tmp/deep-research', routingProfile: '', nowDigest: null },
  ];
  const ambigClient = fn('打开 my-deep-research 看一下', ambigProjects);
  const ambigHost = resolveSmartRoute({ text: '打开 my-deep-research 看一下', workspaces: ambigProjects });
  assert.equal(ambigClient.kind, 'candidates');
  assert.equal(ambigHost.kind, 'candidates');
  assert.deepEqual(
    JSON.parse(JSON.stringify(ambigClient.candidates.map((c) => c.workspaceId))),
    ambigHost.candidates.map((c) => c.workspaceId),
  );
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

test('buildBotTriggerSource：order=-10 提权、级联分类与筛选、纯净 codec 序列化', async () => {
  const vm = await import('node:vm');
  const fs = await import('node:fs');
  const src = fs.readFileSync(path.join(root, 'package/client.js'), 'utf8');
  const bots = [
    { id: 'exp-arch', name: '架构顾问', kind: 'expert', description: '评审系统设计' },
    { id: 'proj-blog', name: '博客区', kind: 'project', description: '个人博客仓库' },
  ];
  let registeredSource = null;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(obj) {
          sandbox.__mod = obj.factory(() => ({
            createElement: (...args) => ({ args }),
            useState: (v) => [v, () => {}],
            useCallback: (f) => f,
            useEffect: () => {},
            useRef: (v) => ({ current: v }),
            useMemo: (f) => f(),
          }));
        },
      },
    },
    fetch: async (url) => {
      if (String(url).includes('api/superagent-fleet/fleet-bots')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, data: { ok: true, bots } }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, data: { settings: { defaultHomeScreen: false } } }) };
    },
    URLSearchParams,
    setTimeout,
    clearTimeout,
    AbortController,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { timeout: 2000 });
  const dicts = JSON.parse(await read('package/locale/zh.json'));
  const ctx = {
    effect: (fn) => fn(),
    locale: { register: () => {}, bind: () => (k) => dicts[k] ?? k },
    slots: { inject: () => () => {}, register: () => {} },
    layout: { selectPanel: () => {} },
    uiWorkspace: {},
    inputTriggers: {
      registerSource(source) {
        registeredSource = source;
        return () => {};
      },
    },
  };
  sandbox.__mod.apply(ctx);
  assert.ok(registeredSource);
  assert.equal(registeredSource.trigger, '@');
  assert.equal(registeredSource.order, -10);
  assert.equal(registeredSource.showGroupTitle, false);

  const emptyCandidates = await registeredSource.candidates({ sessionId: 's1' }, { query: '', signal: new AbortController().signal });
  assert.equal(emptyCandidates.length, 2);
  assert.equal(emptyCandidates[0].drill, true);
  assert.equal(emptyCandidates[0].name, 'bot/expert/');
  assert.equal(emptyCandidates[1].name, 'bot/project/');

  const pickCat = registeredSource.onPick({ candidate: emptyCandidates[1], action: 'pick' });
  assert.deepEqual(JSON.parse(JSON.stringify(pickCat)), { text: '@bot/project/', continue: true });

  const crumbs = registeredSource.header({ sessionId: 's1' }, { query: 'bot/project/', drilled: false });
  assert.equal(crumbs.length, 2);
  assert.equal(crumbs[1].current, true);

  const projItems = await registeredSource.candidates({ sessionId: 's1' }, { query: 'bot/project/', signal: new AbortController().signal });
  assert.equal(projItems.length, 1);
  assert.equal(projItems[0].label, '博客区');

  const flatItems = await registeredSource.candidates({ sessionId: 's1' }, { query: '架构', signal: new AbortController().signal });
  assert.equal(flatItems.length, 1);
  assert.equal(flatItems[0].label, '架构顾问');

  const pickedBot = registeredSource.onPick({ candidate: projItems[0], action: 'pick' });
  assert.equal(pickedBot.insert.ref, '@[博客区](fleet-bot:proj-blog)');
  assert.equal(pickedBot.insert.clipboardText, '@博客区');

  const serialized = await registeredSource.codec.serialize(pickedBot.insert.ref, new AbortController().signal);
  assert.equal(serialized, '@[博客区](fleet-bot:proj-blog)');
  assert.ok(!serialized.includes('<bot'));
  assert.equal(registeredSource.codec.clipboardText(pickedBot.insert.ref), '@博客区');
});
