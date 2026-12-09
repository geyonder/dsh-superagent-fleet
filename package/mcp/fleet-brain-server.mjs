#!/usr/bin/env node
// Fleet Brain 零依赖跨工具本地 MCP Server（v0.8.0）：
// - 将主理人活画像（ME.md）、已接管工作区 .memory/ 记忆、目录型 @Bot 与 FTS5 检索暴露给 Claude Code / Antigravity / Cursor / Codex 等外部工具
// - 写操作（fleet_brain_propose_memory）严格过 8 类密钥围栏并生成待确认提案进入 Fleet 统一呈批台，绝不绕过审批直写

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SuperagentFleetService } from '../host/service.js';
import { readMeProfile } from '../host/commander-observer.js';
import { detectSecret } from '../host/home.js';

const SERVER_INFO = {
  name: 'fleet-brain-mcp',
  version: '0.8.0',
};
const PROTOCOL_VERSION = '2024-11-05';

function parseControlRoot(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--control-root' && argv[i + 1]) {
      return path.resolve(argv[i + 1]);
    }
    if (argv[i].startsWith('--control-root=')) {
      return path.resolve(argv[i].slice('--control-root='.length));
    }
  }
  if (process.env.FLEET_CONTROL_ROOT) {
    return path.resolve(process.env.FLEET_CONTROL_ROOT);
  }
  return path.join(os.homedir(), 'superagent-fleet');
}

function buildToolsList() {
  return [
    {
      name: 'fleet_brain_context',
      description: 'Read global commander profile (ME.md), adopted workspaces (.memory/NOW.md digests), and available @Bot directory.',
      inputSchema: {
        type: 'object',
        properties: {
          workspace: { type: 'string', description: 'Optional workspace id or name to focus on' },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'fleet_brain_search',
      description: 'Full-text search across ME.md, adopted workspace .memory/ docs, and @Bot directory knowledge via local SQLite FTS5 (or optional qmd).',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search keywords or phrase' },
          workspaceId: { type: 'string', description: 'Optional workspace id filter' },
          kind: { type: 'string', enum: ['me', 'workspace_memory', 'bot_doc'], description: 'Optional source kind filter' },
          limit: { type: 'integer', description: 'Max results (default 8, max 30)' },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
    {
      name: 'fleet_brain_read_doc',
      description: 'Read a specific Bot directory doc or workspace .memory/ file safely with path-traversal and secret protection.',
      inputSchema: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: 'Target Bot id (when reading a Bot doc)' },
          workspacePath: { type: 'string', description: 'Target workspace path (when reading a .memory/ doc)' },
          doc: { type: 'string', description: 'Relative doc name (e.g., AGENTS.md, NOW.md, decisions.md)' },
          maxChars: { type: 'integer', description: 'Max chars to return (default 8192)' },
        },
        required: ['doc'],
        additionalProperties: false,
      },
    },
    {
      name: 'fleet_brain_propose_memory',
      description: 'Submit a conservative memory update proposal (never writes directly; enters Fleet Approval Inbox after secret check).',
      inputSchema: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: 'Target Bot id (use fleet_brain_context to list bots)' },
          kind: { type: 'string', enum: ['rule', 'profile', 'experience', 'belief'], description: 'Memory entry kind' },
          content: { type: 'string', description: 'Concise memory content to propose' },
          reason: { type: 'string', description: 'Optional reason for the proposal' },
        },
        required: ['botId', 'content'],
        additionalProperties: false,
      },
    },
  ];
}

function createService(controlRoot) {
  // 离线 MCP 模式不依赖 live DSH workspaceRegistry，从 settings.json 还原已接管工作区路径
  const service = new SuperagentFleetService({
    controlRoot,
    workspaceRegistry: {
      list() {
        return [];
      },
    },
  });
  return service;
}

async function listKnownWorkspacesFromSettings(service) {
  const settings = await service.home.readSettings();
  const adopted = settings.adoptedWorkspaces ?? {};
  const bots = await service.home.listBots().catch(() => []);
  const botById = new Map(bots.map((b) => [b.id, b]));
  const botByWsId = new Map(
    bots.filter((b) => b.kind === 'project' && b.workspaceId).map((b) => [b.workspaceId, b]),
  );
  const profiles = settings.modelRouting?.workspaceProfiles ?? {};
  const list = [];
  for (const [id, info] of Object.entries(adopted)) {
    if (!info || typeof info !== 'object') continue;
    const bot = (info.projectBotId ? botById.get(info.projectBotId) : null) ?? botByWsId.get(id) ?? null;
    const wsPath = info.path || bot?.workspacePath || null;
    if (!wsPath) continue;
    list.push({
      id,
      title: info.title || bot?.name || path.basename(wsPath),
      path: wsPath,
      adopted: true,
      projectBotId: bot?.id ?? info.projectBotId ?? null,
      routingProfile: profiles[id] ?? info.routingProfile ?? bot?.description ?? '',
    });
  }
  return { settings, workspaces: list };
}

async function handleToolCall(service, name, args = {}) {
  if (name === 'fleet_brain_context') {
    const { settings, workspaces } = await listKnownWorkspacesFromSettings(service);
    const globalMemoryRoot = service.home.effectiveGlobalMemoryRoot(settings);
    const me = await readMeProfile({ globalMemoryRoot });
    const bots = await service.listFleetBots();
    const filterWs = typeof args.workspace === 'string' ? args.workspace.trim().toLowerCase() : '';
    const wsSummaries = [];
    for (const ws of workspaces) {
      if (filterWs && !ws.id.toLowerCase().includes(filterWs) && !ws.title.toLowerCase().includes(filterWs)) {
        continue;
      }
      const nowPath = path.join(ws.path, '.memory', 'NOW.md');
      let nowPreview = '';
      if (existsSync(nowPath)) {
        nowPreview = await readFile(nowPath, 'utf8').then((t) => t.slice(0, 1500)).catch(() => '');
      }
      wsSummaries.push({
        id: ws.id,
        title: ws.title,
        path: ws.path,
        routingProfile: ws.routingProfile,
        nowPreview: await service.redactText(nowPreview),
      });
    }
    return {
      ok: true,
      controlRoot: service.controlRoot,
      meProfile: me.hasSubstantiveContent ? await service.redactText(me.content) : '',
      workspaces: wsSummaries,
      bots: (bots?.bots ?? []).map((b) => ({
        id: b.id,
        name: b.name,
        kind: b.kind,
        description: b.description,
      })),
    };
  }

  if (name === 'fleet_brain_search') {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (!query) throw new Error('query is required');
    const { settings, workspaces } = await listKnownWorkspacesFromSettings(service);
    const bots = await service.home.listBots().catch(() => []);
    const globalMemoryRoot = service.home.effectiveGlobalMemoryRoot(settings);
    const st = await service.brainIndex.status();
    if (!st.exists || st.docCount === 0) {
      await service.brainIndex.reindex({
        globalMemoryRoot,
        workspaces,
        bots,
        resolveBotDir: (b) => service.resolveBotWorkspacePath(b),
        redactText: (t) => service.redactText(t),
      });
    }
    return service.searchBrain({
      query,
      workspaceId: typeof args.workspaceId === 'string' ? args.workspaceId : null,
      kind: typeof args.kind === 'string' ? args.kind : null,
      limit: typeof args.limit === 'number' ? args.limit : 8,
    });
  }

  if (name === 'fleet_brain_read_doc') {
    const doc = typeof args.doc === 'string' ? args.doc.trim() : '';
    if (!doc) throw new Error('doc is required');
    const maxChars = typeof args.maxChars === 'number' ? Math.min(Math.max(args.maxChars, 200), 24_000) : 8192;
    if (typeof args.botId === 'string' && args.botId.trim()) {
      return service.readFleetBotDoc({ botId: args.botId.trim(), doc, maxChars });
    }
    if (typeof args.workspacePath === 'string' && args.workspacePath.trim()) {
      const { workspaces } = await listKnownWorkspacesFromSettings(service);
      const canon = path.resolve(args.workspacePath.trim());
      const allowed = workspaces.some((w) => path.resolve(w.path) === canon);
      if (!allowed) throw new Error('workspacePath is not an adopted Fleet workspace');
      if (doc.includes('..') || path.isAbsolute(doc)) throw new Error('Invalid doc path');
      const memBase = path.resolve(canon, '.memory');
      const target = path.resolve(memBase, doc);
      if (target !== memBase && !target.startsWith(memBase + path.sep)) {
        throw new Error('Path traversal rejected');
      }
      const raw = await readFile(target, 'utf8');
      if (detectSecret(raw)) throw new Error('Document blocked by secret guard');
      return {
        ok: true,
        doc,
        content: await service.redactText(raw.slice(0, maxChars)),
      };
    }
    throw new Error('Either botId or workspacePath is required');
  }

  if (name === 'fleet_brain_propose_memory') {
    const botId = typeof args.botId === 'string' ? args.botId.trim() : '';
    const content = typeof args.content === 'string' ? args.content.trim() : '';
    if (!botId || !content) throw new Error('botId and content are required');
    const secretHit = detectSecret(content);
    if (secretHit) {
      throw new Error(`SECRET_DETECTED: refused to propose memory containing ${secretHit}`);
    }
    return service.teachFleetMemory({
      botId,
      kind: typeof args.kind === 'string' ? args.kind : 'experience',
      content,
      reason: typeof args.reason === 'string' ? args.reason : 'Proposed via fleet-brain-mcp',
      forceProposal: true,
    });
  }

  throw new Error(`Unknown tool: ${name}`);
}

export async function dispatchJsonRpc(service, msg) {
  if (!msg || typeof msg !== 'object') return null;
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  try {
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {
            tools: {},
            resources: {},
          },
          serverInfo: SERVER_INFO,
        },
      };
    }
    if (method === 'notifications/initialized' || method === 'initialized') {
      return null;
    }
    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }
    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: buildToolsList() } };
    }
    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments ?? {};
      const out = await handleToolCall(service, toolName, toolArgs);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
          isError: false,
        },
      };
    }
    if (method === 'resources/list') {
      const settings = await service.home.readSettings();
      const mePath = path.join(service.home.effectiveGlobalMemoryRoot(settings), 'ME.md');
      const resources = existsSync(mePath)
        ? [{ uri: 'fleet://me', name: 'ME.md (Commander Profile)', mimeType: 'text/markdown' }]
        : [];
      return { jsonrpc: '2.0', id, result: { resources } };
    }
    if (method === 'resources/read') {
      const uri = params?.uri;
      if (uri === 'fleet://me') {
        const profile = await service.getMeProfile();
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [{ uri, mimeType: 'text/markdown', text: profile.content }],
          },
        };
      }
      throw new Error(`Resource not found: ${uri}`);
    }
    if (isNotification) return null;
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  } catch (err) {
    if (isNotification) return null;
    if (method === 'tools/call') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: String(err?.message ?? err) }],
          isError: true,
        },
      };
    }
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: String(err?.message ?? err) },
    };
  }
}

function startStdioServer(controlRoot) {
  const service = createService(controlRoot);
  let buffer = Buffer.alloc(0);
  let useContentLength = false;

  const sendMessage = (payload) => {
    const json = JSON.stringify(payload);
    if (useContentLength) {
      const body = Buffer.from(json, 'utf8');
      process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
      process.stdout.write(body);
    } else {
      process.stdout.write(`${json}\n`);
    }
  };

  let chain = Promise.resolve();
  const handlePacket = (rawJson) => {
    chain = chain.then(async () => {
      let parsed;
      try {
        parsed = JSON.parse(rawJson);
      } catch {
        return;
      }
      const reply = await dispatchJsonRpc(service, parsed);
      if (reply) sendMessage(reply);
    }).catch(() => {});
  };

  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length > 0) {
      const textStart = buffer.toString('utf8', 0, Math.min(buffer.length, 32));
      if (/^Content-Length:/i.test(textStart)) {
        useContentLength = true;
        const headerEnd = buffer.indexOf('\r\n\r\n');
        const altEnd = headerEnd === -1 ? buffer.indexOf('\n\n') : -1;
        const sepIdx = headerEnd !== -1 ? headerEnd : altEnd;
        const sepLen = headerEnd !== -1 ? 4 : 2;
        if (sepIdx === -1) break;
        const headers = buffer.slice(0, sepIdx).toString('utf8');
        const m = /Content-Length:\s*(\d+)/i.exec(headers);
        if (!m) {
          buffer = buffer.slice(sepIdx + sepLen);
          continue;
        }
        const len = Number(m[1]);
        if (buffer.length < sepIdx + sepLen + len) break;
        const body = buffer.slice(sepIdx + sepLen, sepIdx + sepLen + len).toString('utf8');
        buffer = buffer.slice(sepIdx + sepLen + len);
        handlePacket(body);
      } else {
        const nl = buffer.indexOf('\n');
        if (nl === -1) break;
        const line = buffer.slice(0, nl).toString('utf8').trim();
        buffer = buffer.slice(nl + 1);
        if (line) handlePacket(line);
      }
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('fleet-brain-server.mjs')) {
  const controlRoot = parseControlRoot(process.argv.slice(2));
  startStdioServer(controlRoot);
}
