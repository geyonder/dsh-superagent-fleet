// @Bot 召唤协议：规范标记解析、L0 折叠上下文注入（agent/pre-step）与会话级 Bot 授权持久化。
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { atomicWriteAbs, canonicalize } from './service-shared.js';

const CANONICAL_BOT_MENTION_RE = /@\[([^\]\n]+)\]\(fleet-bot:([A-Za-z0-9_.-]+)\)/g;
const PLAIN_BOT_MENTION_RE = /(^|[\s(（[【「『"'])@([^\s@.,;:!?，。；：！？()[\]{}<>"'/\\]+)(?![./\\])/gu;
const MAX_STORED_SESSIONS = 200;

export function formatBotMention(bot) {
  const id = String(bot?.id ?? '').trim();
  const safeLabel = String(bot?.name ?? id ?? 'bot')
    .replace(/[\[\]\r\n]+/g, ' ')
    .trim() || id || 'bot';
  return `@[${safeLabel}](fleet-bot:${id})`;
}

export function parseBotMentions(text, knownBots = []) {
  const input = typeof text === 'string' ? text : String(text ?? '');
  if (!input.includes('@')) {
    return { cleanText: input, mentions: [] };
  }

  const bots = Array.isArray(knownBots) ? knownBots : [];
  const byId = new Map();
  const byNameLower = new Map();
  const byIdLower = new Map();
  for (const bot of bots) {
    if (!bot || typeof bot.id !== 'string' || !bot.id) continue;
    byId.set(bot.id, bot);
    byIdLower.set(bot.id.toLowerCase(), bot);
    if (typeof bot.name === 'string' && bot.name.trim()) {
      const key = bot.name.trim().toLowerCase();
      if (!byNameLower.has(key)) byNameLower.set(key, bot);
    }
  }

  const mentions = [];
  const seenBotIds = new Set();
  const addMention = (botId, label) => {
    if (!botId || seenBotIds.has(botId)) return;
    seenBotIds.add(botId);
    mentions.push({ botId, label });
  };

  // 先将规范标记替换为不带 @ 的占位符，避免后续纯文本 @扫描二次命中。
  const placeholders = [];
  const masked = input.replace(CANONICAL_BOT_MENTION_RE, (_full, rawLabel, rawId) => {
    const bot = byId.get(rawId) ?? null;
    const label = (bot?.name || String(rawLabel || rawId)).trim();
    addMention(rawId, label);
    const token = `\u0000FB_${placeholders.length}\u0000`;
    placeholders.push(`@${label}`);
    return token;
  });

  // 保守匹配纯文本 @名称：仅识别前置空白/标点且不接路径分隔符或后缀点的已知 Bot 名或 id。
  if (bots.length > 0 && masked.includes('@')) {
    PLAIN_BOT_MENTION_RE.lastIndex = 0;
    let match;
    while ((match = PLAIN_BOT_MENTION_RE.exec(masked)) !== null) {
      const token = String(match[2] ?? '').trim();
      if (!token) continue;
      const lower = token.toLowerCase();
      const hit = byNameLower.get(lower) ?? byIdLower.get(lower) ?? null;
      if (hit) {
        addMention(hit.id, hit.name || token);
      }
    }
  }

  const cleanText = placeholders.length > 0
    ? masked.replace(/\u0000FB_(\d+)\u0000/g, (_m, idx) => placeholders[Number(idx)] ?? '')
    : input;

  return { cleanText, mentions };
}

export function deepFreezeClone(value) {
  const cloned = structuredClone(value);
  const freezeRec = (node) => {
    if (node && typeof node === 'object') {
      Object.freeze(node);
      for (const v of Object.values(node)) freezeRec(v);
    }
    return node;
  };
  return freezeRec(cloned);
}

export class SessionBotGrantStore {
  constructor({ controlRoot, now = (() => new Date()) } = {}) {
    this.filePath = path.join(controlRoot, '.fleet', 'session-bot-grants.json');
    this.now = now;
    this.#cache = null;
    this.#writeQueue = Promise.resolve();
  }

  #cache;
  #writeQueue;

  async #load() {
    if (this.#cache) return this.#cache;
    let data = { version: 1, sessions: {} };
    if (existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(await readFile(this.filePath, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.sessions && typeof parsed.sessions === 'object') {
          data = { version: 1, sessions: { ...parsed.sessions } };
        }
      } catch { /* 损坏文件回退空表 */ }
    }
    this.#cache = data;
    return this.#cache;
  }

  async #save(data) {
    const entries = Object.entries(data.sessions);
    if (entries.length > MAX_STORED_SESSIONS) {
      entries.sort((a, b) => String(b[1]?.updatedAt ?? '').localeCompare(String(a[1]?.updatedAt ?? '')));
      data.sessions = Object.fromEntries(entries.slice(0, MAX_STORED_SESSIONS));
    }
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await atomicWriteAbs(this.filePath, `${canonicalize(data)}\n`);
  }

  async grant(sessionId, botIds = []) {
    if (typeof sessionId !== 'string' || !sessionId) return [];
    const incoming = [...new Set((Array.isArray(botIds) ? botIds : []).map((x) => String(x ?? '').trim()).filter(Boolean))];
    if (incoming.length === 0) return this.list(sessionId);
    const run = this.#writeQueue.then(async () => {
      const data = await this.#load();
      const existing = data.sessions[sessionId];
      const merged = [...new Set([...(Array.isArray(existing?.botIds) ? existing.botIds : []), ...incoming])];
      data.sessions[sessionId] = {
        botIds: merged,
        mode: 'read+propose',
        updatedAt: this.now().toISOString(),
      };
      await this.#save(data);
      return merged;
    });
    this.#writeQueue = run.catch(() => {});
    return run;
  }

  async list(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return [];
    const data = await this.#load();
    const entry = data.sessions[sessionId];
    return Array.isArray(entry?.botIds) ? [...entry.botIds] : [];
  }

  async has(sessionId, botId) {
    if (typeof sessionId !== 'string' || !sessionId || typeof botId !== 'string' || !botId) return false;
    const list = await this.list(sessionId);
    return list.includes(botId);
  }
}

export function createBotPreStepHandler(service) {
  return async function handleBotPreStep({ agent, signal } = {}, next) {
    const decision = await next();
    if (!decision || decision.kind === 'reject' || signal?.aborted === true) return decision;
    if (service?.isAssistantCwd?.(agent?.session?.header?.cwd)) {
      await service.refreshAssistantBriefingCacheIfStale?.().catch(() => {});
    }
    if (!Array.isArray(decision.messages) || decision.messages.length === 0) return decision;

    const hasCandidateText = decision.messages.some((msg) =>
      msg?.source?.kind === 'user'
      && Array.isArray(msg.content)
      && msg.content.some((b) => b?.type === 'text' && typeof b.text === 'string' && b.text.includes('@')));
    if (!hasCandidateText) return decision;

    const knownBots = await service.home.listBots().catch(() => []);
    const botsById = new Map(knownBots.map((b) => [b.id, b]));
    const sessionId = agent?.id ?? agent?.session?.id ?? null;
    const callerCwd = agent?.session?.header?.cwd ?? null;

    const nextMessages = [];
    let changed = false;

    for (const message of decision.messages) {
      if (message?.source?.kind !== 'user' || !Array.isArray(message.content)) {
        nextMessages.push(message);
        continue;
      }

      const mentions = [];
      const seenMentionIds = new Set();
      let textRewritten = false;

      const rewrittenContent = message.content.map((block) => {
        if (block?.type !== 'text' || typeof block.text !== 'string') return block;
        const parsed = parseBotMentions(block.text, knownBots);
        if (parsed.cleanText !== block.text) textRewritten = true;
        for (const m of parsed.mentions) {
          if (!seenMentionIds.has(m.botId)) {
            seenMentionIds.add(m.botId);
            mentions.push(m);
          }
        }
        return parsed.cleanText === block.text ? block : { ...block, text: parsed.cleanText };
      });

      const resolvedBots = mentions.map((m) => botsById.get(m.botId)).filter(Boolean);
      if (!textRewritten && resolvedBots.length === 0) {
        nextMessages.push(message);
        continue;
      }

      changed = true;
      const directMessage = textRewritten
        ? deepFreezeClone({ ...message, content: rewrittenContent })
        : message;
      nextMessages.push(directMessage);

      if (resolvedBots.length > 0) {
        if (sessionId && typeof service.grantSessionBots === 'function') {
          await service.grantSessionBots(sessionId, resolvedBots.map((b) => b.id)).catch(() => {});
        }
        const contextText = await service.renderSummonedBotsContext({
          bots: resolvedBots,
          callerCwd,
        });
        const contextMessage = deepFreezeClone({
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text: contextText }],
          source: {
            kind: 'fleet-bot-recall',
            form: 'recall',
            summary: `${resolvedBots.map((b) => `@${b.name}`).join('、')}（L0 按需只读 + 记忆提案）`,
            bots: resolvedBots.map((b) => ({ id: b.id, name: b.name, kind: b.kind })),
          },
        });
        nextMessages.push(contextMessage);
      }
    }

    return changed ? { ...decision, messages: nextMessages } : decision;
  };
}
