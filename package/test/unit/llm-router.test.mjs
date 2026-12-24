import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { extractWorkspaceRoutingProfile } from '../../host/workspace-memory.js';

import {
  buildRouterSystemPrompt,
  callRouterModel,
  normalizeModelCatalog,
  parseRouterOutput,
  RouteCache,
  RouteLog,
} from '../../host/llm-router.js';

test('parseRouterOutput：支持前后杂讯、校验 workspaceId/tier/confidence 并拦截非法 id', () => {
  const valid = new Set(['ws-dsh', 'ws-research']);

  // 带前后文字和 Markdown 代码围栏
  const noisy = '好的，分析如下：\n```json\n{"workspace":"ws-research","alternatives":["ws-dsh","ws-ghost","ws-dsh"],"isPureNav":false,"tier":"deep","confidence":1.5,"reason":"  架构推演与多文件重构设计超出十二字截断测试  "}\n```';
  const parsed = parseRouterOutput(noisy, valid);
  assert.equal(parsed.workspaceId, 'ws-research');
  assert.deepEqual(parsed.alternatives, ['ws-dsh']);
  assert.equal(parsed.isPureNav, false);
  assert.equal(parsed.tier, 'deep');
  assert.equal(parsed.confidence, 1);
  assert.equal(parsed.reason.length <= 24, true);

  // sandbox 别名统一静默转发至 assistant 且 isPureNav 强制 false
  const sb = parseRouterOutput('{"workspace":"sandbox","isPureNav":true,"tier":"BAD_TIER","confidence":-0.3}', valid);
  assert.equal(sb.workspaceId, 'assistant');
  assert.equal(sb.isPureNav, false);
  assert.equal(sb.tier, 'standard');
  assert.equal(sb.confidence, 0);

  // 非法 workspaceId 拒绝
  assert.equal(parseRouterOutput('{"workspace":"ws-unknown","tier":"fast"}', valid), null);
  assert.equal(parseRouterOutput('not json at all', valid), null);

  // 数字编号目录：支持 target 数字、0/临时沙箱/fleet-sandbox/A/个人助理 统一转发为 assistant，title 与 aliases 容错匹配
  const dir = [
    { id: 'ws-dsh', title: 'dsh-superagent-fleet', dirName: 'dsh-superagent-fleet', aliases: ['车队', 'fleet'] },
    { id: 'ws-research', title: 'my-deep-research', dirName: 'my-deep-research', aliases: ['研究库'] },
  ];
  assert.equal(parseRouterOutput('{"target": 1, "reason": "命中"}', dir).workspaceId, 'ws-dsh');
  assert.equal(parseRouterOutput('{"target": 0}', dir).workspaceId, 'assistant');
  assert.equal(parseRouterOutput('{"workspace": "fleet-sandbox"}', dir).workspaceId, 'assistant');
  assert.equal(parseRouterOutput('{"workspace": "临时沙箱"}', dir).workspaceId, 'assistant');
  assert.equal(parseRouterOutput('{"target": "A"}', dir).workspaceId, 'assistant');
  assert.equal(parseRouterOutput('{"target": "个人助理"}', dir).workspaceId, 'assistant');
  assert.equal(parseRouterOutput('{"target": "my-deep-research"}', dir).workspaceId, 'ws-research');
  assert.equal(parseRouterOutput('{"target": "车队"}', dir).workspaceId, 'ws-dsh');
  assert.equal(parseRouterOutput('{"target": 99}', dir), null);
});

test('callRouterModel：选最低推理强度、处理 max-tokens 兜底与超时取消', async () => {
  let capturedConfig = null;
  const fakeLlm = {
    async prepareCall(req, _signal, configure) {
      const resolvedModel = {
        provider: req.provider,
        model: req.model,
        reasoning: { efforts: [{ id: 'minimal' }, { id: 'low' }, { id: 'high' }] },
      };
      const controls = configure({ maxTokens: req.maxTokens }, resolvedModel);
      capturedConfig = { provider: req.provider, model: req.model, ...controls };
      return {
        config: capturedConfig,
        async *stream(opts) {
          if (opts.messages[0].content[0].text === 'slow') {
            await new Promise((resolve) => {
              const t = setTimeout(resolve, 200);
              opts.signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
            });
            return;
          }
          if (opts.messages[0].content[0].text === 'truncated-valid') {
            yield { type: 'reasoning-delta', index: 0, text: 'thinking...' };
            yield { type: 'text-delta', index: 1, text: '{"workspace":"sandbox","tier":"fast"}' };
            yield { type: 'finish', reason: { kind: 'max-tokens' } };
            return;
          }
          if (opts.messages[0].content[0].text === 'truncated-bad') {
            yield { type: 'reasoning-delta', index: 0, text: 'thinking too much' };
            yield { type: 'finish', reason: { kind: 'max-tokens' } };
            return;
          }
          if (opts.messages[0].content[0].text === 'provider-error') {
            yield { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH_MISSING', message: 'API key not configured' } } };
            return;
          }
          yield { type: 'text-delta', index: 0, text: '{"workspace":"ws-dsh","isPureNav":false,"tier":"fast","confidence":0.95}' };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  };

  const ok = await callRouterModel(fakeLlm, {
    provider: 'p1',
    model: 'm1',
    system: 'sys',
    input: 'normal',
    timeoutMs: 1000,
  });
  assert.equal(capturedConfig.reasoningEffort, 'minimal');
  assert.match(ok.text, /ws-dsh/);

  // max-tokens 但已有完整 JSON → 不抛错
  const truncOk = await callRouterModel(fakeLlm, {
    provider: 'p1',
    model: 'm1',
    system: 'sys',
    input: 'truncated-valid',
    timeoutMs: 1000,
  });
  assert.equal(truncOk.reasoningChars, 11);
  assert.match(truncOk.text, /sandbox/);

  // max-tokens 且无 JSON → 抛错并标记思考耗尽诊断码
  await assert.rejects(
    () => callRouterModel(fakeLlm, { provider: 'p1', model: 'm1', system: 'sys', input: 'truncated-bad', timeoutMs: 1000 }),
    (err) => /LLM_FINISH_MAX-TOKENS/.test(err.message) && err.routerCode === 'LLM_MAX_TOKENS_REASONING',
  );

  // finishReason.failure 透传真实错误码与原因（而非泛泛输出 error）
  await assert.rejects(
    () => callRouterModel(fakeLlm, { provider: 'p1', model: 'm1', system: 'sys', input: 'provider-error', timeoutMs: 1000 }),
    (err) => /LLM_FINISH_ERROR: AUTH_MISSING: API key not configured/.test(err.message)
      && err.routerCode === 'LLM_FINISH_ERROR'
      && err.providerCode === 'AUTH_MISSING',
  );

  // 超时 → 抛 LLM_TIMEOUT 并带 routerCode
  await assert.rejects(
    () => callRouterModel(fakeLlm, { provider: 'p1', model: 'm1', system: 'sys', input: 'slow', timeoutMs: 25 }),
    (err) => /LLM_TIMEOUT/.test(err.message) && err.routerCode === 'LLM_TIMEOUT',
  );
});

test('callRouterModel：finishReason 缺 kind / failure 仅 code / 多来源 detail 拼接', async () => {
  const mk = (reason) => ({
    async prepareCall(req) {
      return {
        config: { provider: req.provider, model: req.model },
        async *stream() {
          yield { type: 'text-delta', index: 0, text: 'partial' };
          yield { type: 'finish', reason };
        },
      };
    },
  });

  // 1) kind 缺失（宿主只给 failure）→ 不得输出 LLM_FINISH_UNDEFINED: undefined
  await assert.rejects(
    () => callRouterModel(mk({ failure: { code: 'RATE_LIMIT', message: 'too many requests' } }), { provider: 'p', model: 'm', system: 's', input: 'x', timeoutMs: 1000 }),
    (err) => /LLM_FINISH_UNKNOWN: RATE_LIMIT: too many requests/.test(err.message)
      && err.routerCode === 'LLM_FINISH_UNKNOWN'
      && err.providerCode === 'RATE_LIMIT'
      && !/undefined/.test(err.message),
  );

  // 2) failure 只有 code 而宿主另有 finishReason.message → 两者都保留（旧实现 failureCode ?? message 短路吞掉 message）
  await assert.rejects(
    () => callRouterModel(mk({ kind: 'error', message: 'upstream closed', failure: { code: 'ECONNRESET' } }), { provider: 'p', model: 'm', system: 's', input: 'x', timeoutMs: 1000 }),
    (err) => /LLM_FINISH_ERROR: ECONNRESET: upstream closed/.test(err.message)
      && err.providerCode === 'ECONNRESET',
  );

  // 3) 全部来源（failure.code + failure.message + finishReason.message + finishReason.code）不重复、不丢失
  await assert.rejects(
    () => callRouterModel(mk({ kind: 'error', message: 'host-msg', code: 'HOST_CODE', failure: { code: 'P_CODE', message: 'p-msg' } }), { provider: 'p', model: 'm', system: 's', input: 'x', timeoutMs: 1000 }),
    (err) => /P_CODE: p-msg: host-msg: HOST_CODE/.test(err.message),
  );

  // 4) 只有 kind、无任何 message/code → detail 退化为 kind 名，不出现 undefined
  await assert.rejects(
    () => callRouterModel(mk({ kind: 'content-filter' }), { provider: 'p', model: 'm', system: 's', input: 'x', timeoutMs: 1000 }),
    (err) => /LLM_FINISH_CONTENT-FILTER: content-filter/.test(err.message)
      && err.routerCode === 'LLM_FINISH_CONTENT_FILTER'
      && !/undefined/.test(err.message),
  );
});

test('callRouterModel：外部 abort 统一打 routerCode=LLM_ABORTED（single-flight 连坐不误分类）', async () => {
  const fakeLlm = {
    async prepareCall(req) {
      return {
        config: { provider: req.provider, model: req.model },
        async *stream(opts) {
          await new Promise((resolve) => {
            if (opts.signal.aborted) { resolve(); return; }
            opts.signal.addEventListener('abort', () => resolve(), { once: true });
          });
        },
      };
    },
  };
  const ac = new AbortController();
  const p = callRouterModel(fakeLlm, { provider: 'p', model: 'm', system: 's', input: 'x', timeoutMs: 5000, signal: ac.signal });
  setTimeout(() => ac.abort(new Error('component unmounted')), 15);
  await assert.rejects(
    () => p,
    (err) => err.routerCode === 'LLM_ABORTED',
  );
});

test('RouteCache：LRU、TTL 与 single-flight 并发合并', async () => {
  let now = 1000;
  const cache = new RouteCache({ max: 2, ttlMs: 500, now: () => now });
  let calls = 0;

  const [a, b] = await Promise.all([
    cache.getOrRun('  Hello   World ', async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return { workspaceId: 'ws-1' };
    }),
    cache.getOrRun('hello world', async () => {
      calls += 1;
      return { workspaceId: 'ws-1' };
    }),
  ]);
  assert.equal(calls, 1, 'concurrent identical queries share one in-flight call');
  assert.equal(a.workspaceId, 'ws-1');
  assert.equal(b.workspaceId, 'ws-1');

  const hit = await cache.getOrRun('HELLO world', async () => { calls += 1; return { workspaceId: 'ws-2' }; });
  assert.equal(calls, 1);
  assert.equal(hit.cached, true);

  // TTL 过期
  now += 600;
  const expired = await cache.getOrRun('hello world', async () => { calls += 1; return { workspaceId: 'ws-3' }; });
  assert.equal(calls, 2);
  assert.equal(expired.workspaceId, 'ws-3');

  // LRU 淘汰
  await cache.getOrRun('k2', async () => ({ workspaceId: 'ws-k2' }));
  await cache.getOrRun('k3', async () => ({ workspaceId: 'ws-k3' }));
  assert.equal(cache.get('hello world'), null);
});

test('RouteLog：追加、截断上限与只返回 corrected 示例', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fleet-routelog-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = new RouteLog({ controlRoot: dir, maxLines: 6, keepLines: 3 });

  for (let i = 0; i < 7; i += 1) {
    await log.append({
      text: `query ${i}`,
      suggested: { workspaceId: 'ws-a', tier: 'fast' },
      final: { workspaceId: i % 2 === 0 ? 'ws-b' : 'ws-a', tier: 'fast' },
      corrected: i % 2 === 0,
    });
  }

  const raw = await readFile(log.filePath, 'utf8');
  const lines = raw.trim().split('\n');
  assert.equal(lines.length, 3, 'exceeding maxLines compacts down to keepLines');

  const corrections = await log.recentCorrections(10);
  assert.ok(corrections.every((c) => c.corrected === true));
  assert.deepEqual(corrections.map((c) => c.text), ['query 4', 'query 6']);
});

test('buildRouterSystemPrompt 与 normalizeModelCatalog：提示词确定性、数字编号与按需省略 tier', () => {
  const args = {
    directory: [{ id: 'ws-1', title: 'proj', dirName: 'proj', aliases: ['主工程'], topics: ['架构'], routingProfile: '核心工程' }],
    rules: ['灵感类话题 → my-deep-research'],
    examples: [{ text: '写个脚本', final: { workspaceId: 'sandbox', tier: 'fast' } }],
    includeTier: false,
  };
  const p1 = buildRouterSystemPrompt(args);
  const p2 = buildRouterSystemPrompt(args);
  assert.equal(p1, p2);
  assert.match(p1, /0 \| 个人助理 \(assistant\)/);
  assert.match(p1, /1 \| proj \| 别名: 主工程 \| 负责: 架构 \| 核心工程/);
  assert.match(p1, /灵感类话题 → my-deep-research/);
  assert.match(p1, /写个脚本 → 0 \(个人助理\)/);
  assert.doesNotMatch(p1, /fast\|standard\|deep/, '未开模型分档时不注入 tier 字段说明');
  assert.doesNotMatch(p1, /isPureNav/, '路由模型 Prompt 不再包含 isPureNav');
  assert.match(p1, /强先验/, '路由模型 Prompt 应包含个人助理强先验规则');

  // 纠错样本过滤：完整路由模式下过滤仅改模型档位的样本，且只保留最近 5 条 <= 40 字短样本
  const noisyPrompt = buildRouterSystemPrompt({
    directory: [{ id: 'ws-1', title: 'proj', dirName: 'proj', aliases: [], topics: [], routingProfile: '' }],
    examples: [
      { text: '只是改档位不改工作区的长样本应该被过滤掉', suggested: { workspaceId: 'ws-1', profileId: 'deep' }, final: { workspaceId: 'ws-1', profileId: 'standard' } },
      { text: '样本1超长文本截断验证一二三四五六七八九十零一二三四五六七八九十零', suggested: { workspaceId: 'ws-1' }, final: { workspaceId: 'sandbox' } },
      { text: '样本2', suggested: { workspaceId: 'ws-1' }, final: { workspaceId: 'sandbox' } },
      { text: '样本3', suggested: { workspaceId: 'ws-1' }, final: { workspaceId: 'sandbox' } },
      { text: '样本4', suggested: { workspaceId: 'ws-1' }, final: { workspaceId: 'sandbox' } },
      { text: '样本5', suggested: { workspaceId: 'ws-1' }, final: { workspaceId: 'sandbox' } },
      { text: '样本6', suggested: { workspaceId: 'ws-1' }, final: { workspaceId: 'sandbox' } },
    ],
    includeProfiles: true,
    profiles: [{ id: 'standard', name: '日常主力', whenToUse: '常规' }],
  });
  assert.doesNotMatch(noisyPrompt, /只是改档位不改工作区/);
  assert.doesNotMatch(noisyPrompt, /样本1超长文本/);
  assert.match(noisyPrompt, /样本6 → 0 \(个人助理\)/);

  const pTier = buildRouterSystemPrompt({ ...args, includeTier: true });
  assert.match(pTier, /fast\|standard\|deep/);
  assert.match(pTier, /写个脚本 → 0 \(个人助理\), fast/);

  const cat = normalizeModelCatalog({
    default: { provider: 'ds', model: 'deepseek-chat' },
    groups: [{
      id: 'ds',
      name: 'DeepSeek',
      models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat', reasoning: { efforts: [{ id: 'none' }, { id: 'high' }] } }],
    }],
  });
  assert.equal(cat.groups[0].provider, 'ds');
  assert.equal(cat.groups[0].models[0].model, 'deepseek-chat');
  assert.deepEqual(cat.groups[0].models[0].efforts, ['none', 'high']);
});

test('extractWorkspaceRoutingProfile: 融合 README 与 .memory/NOW.md 生成活名片并拦截密钥', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fleet-profile-'));
  try {
    await writeFile(path.join(dir, 'README.md'), '# Demo\n\n跨项目调度与路由网关。\n', 'utf8');
    await mkdir(path.join(dir, '.memory'), { recursive: true });
    await writeFile(path.join(dir, '.memory', 'NOW.md'), '# NOW\n\n## 当前基线\n- 已上线个人助理与静默整理引擎\n', 'utf8');

    const res = await extractWorkspaceRoutingProfile(dir);
    assert.equal(res.skippedSecret, false);
    assert.match(res.summary, /跨项目调度与路由网关/);
    assert.match(res.summary, /近况：已上线个人助理与静默整理引擎/);
    assert.ok(res.summary.length <= 140);

    // NOW.md 含疑似密钥时必须拦截
    await writeFile(path.join(dir, '.memory', 'NOW.md'), '# NOW\n\n- token: sk-proj-secret1234567890abcdef1234\n', 'utf8');
    const sec = await extractWorkspaceRoutingProfile(dir);
    assert.equal(sec.skippedSecret, true);
    assert.equal(sec.summary, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
