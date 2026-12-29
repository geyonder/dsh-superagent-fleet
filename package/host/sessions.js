// SessionController 适配器（阶段 2）。
// 契约来源：dev/archive/mvp/MVP开发蓝图.md 第 5.1 节运行时投影、7.1 节主链路；
// API 结论：dev/archive/mvp/MVP实现设计.md 第 2 节 + dev/archive/p0/evidence/P0-SESSION.md。
// 运行状态优先读原生 sessionController.list()/state()；不使用内存 sessions.create
// 冒充持久 Agent。本适配器只做形状收敛与有界输出，业务校验在 service.js。

import path from 'node:path';
import { normalizeModelCatalog } from './llm-router.js';

const RUNTIME_VALUES = ['idle', 'running', 'waiting-user', 'disconnected', 'stale', 'unknown'];
const PROMPT_MODES = ['queue', 'steer'];
const MAX_PROMPT_CHARS = 64 * 1024;
// Remote 包装层的第一行是 signal.throwIfAborted()（实测 0.2.2-rc.2），
// 因此所有受控调用都传入一个永不中止的信号；取消策略由调用方超时控制。
const NEVER_ABORTED = new AbortController().signal;

export class FleetSessionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FleetSessionError';
    this.code = code;
  }
}

export class SessionAdapter {
  // ctx 由 Host 传入；sessionController 在首次调用时才解析（服务可用性由宿主装配保证）。
  constructor(ctx) {
    this.ctx = ctx;
  }

  get controller() {
    const controller = this.ctx.sessionController;
    if (!controller) {
      throw new FleetSessionError('SESSION_SERVICE_UNAVAILABLE', 'sessionController is not available in this host context');
    }
    return controller;
  }

  getSessionQuery() {
    try {
      const sq = typeof this.ctx?.reflect?.get === 'function' ? this.ctx.reflect.get('sessionQuery') : null;
      return sq && typeof sq.listSessions === 'function' ? sq : null;
    } catch {
      return null;
    }
  }

  async listSessionsForRecall({ allowedCwds = null } = {}) {
    const allowedSet = Array.isArray(allowedCwds)
      ? new Set(allowedCwds.filter(Boolean).map((p) => path.resolve(p)))
      : null;
    const sq = this.getSessionQuery();
    if (sq) {
      try {
        const records = typeof sq.filterSessions === 'function' && allowedSet && allowedSet.size > 0
          ? await sq.filterSessions([{ kind: 'cwd', values: [...allowedSet] }], NEVER_ABORTED)
          : await sq.listSessions(NEVER_ABORTED);
        const filtered = (Array.isArray(records) ? records : []).filter((rec) => {
          const cwd = rec?.header?.cwd;
          if (typeof cwd !== 'string' || !cwd) return false;
          if (rec?.header?.origin === 'subagent') return false;
          if (!allowedSet) return true;
          return allowedSet.has(path.resolve(cwd));
        });
        const titleMap = new Map();
        if (filtered.length > 0 && typeof sq.readTitleSnapshots === 'function') {
          try {
            const titleObs = await sq.readTitleSnapshots(filtered.slice(0, 150).map((r) => r.header.id), NEVER_ABORTED);
            for (const row of titleObs ?? []) {
              if (row?.status === 'fulfilled') {
                const text = row.value?.title?.text ?? row.value?.title?.title;
                if (typeof text === 'string' && text.trim()) {
                  titleMap.set(row.sessionId, text.trim());
                }
              }
            }
          } catch { /* 标题批量读取失败不阻塞列表 */ }
        }
        let liveMap = null;
        try {
          const liveList = await this.list();
          liveMap = new Map(liveList.map((item) => [item.sessionId, item]));
        } catch { liveMap = null; }

        const out = [];
        for (const rec of filtered) {
          const h = rec.header ?? {};
          if (!h.id) continue;
          const live = liveMap?.get(h.id) ?? null;
          if (live?.blank === true) continue;
          const createdAtMs = Number(h.createdAt ?? 0) || 0;
          const updatedAtMs = Number(live?.updatedAt ?? h.updatedAt ?? createdAtMs) || createdAtMs;
          out.push({
            sessionId: h.id,
            cwd: h.cwd,
            title: titleMap.get(h.id) ?? live?.title ?? h.title ?? null,
            createdAtMs,
            updatedAtMs,
            live: Boolean(rec.live),
            persisted: Boolean(rec.persisted),
          });
        }
        out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
        return out;
      } catch { /* 回退到 sessionController.list */ }
    }

    const items = await this.list();
    return items
      .filter((item) => {
        if (!item?.sessionId || item.blank === true || item.origin === 'subagent' || typeof item.cwd !== 'string' || !item.cwd) return false;
        if (!allowedSet) return true;
        return allowedSet.has(path.resolve(item.cwd));
      })
      .map((item) => ({
        sessionId: item.sessionId,
        cwd: item.cwd,
        title: item.title ?? null,
        createdAtMs: Number(item.updatedAt ?? 0) || 0,
        updatedAtMs: Number(item.updatedAt ?? 0) || 0,
        live: true,
        persisted: true,
      }))
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  async readSessionTurns(sessionId, { aroundSeq = null, maxTurns = 16, maxChars = 12000 } = {}) {
    if (typeof sessionId !== 'string' || !sessionId) {
      throw new FleetSessionError('INVALID_INPUT', 'sessionId is required');
    }
    const turnCap = Math.min(Math.max(Number(maxTurns) || 16, 2), 60);
    const charCap = Math.min(Math.max(Number(maxChars) || 12000, 512), 48000);
    const sq = this.getSessionQuery();
    let header = null;
    let rawEvents = null;
    let title = null;

    if (sq && typeof sq.readSurface === 'function') {
      try {
        const snap = await sq.readSurface(sessionId);
        header = snap?.session ?? null;
        rawEvents = Array.isArray(snap?.events) ? snap.events : null;
        if (typeof sq.readTitle === 'function') {
          const tSnap = await sq.readTitle(sessionId, NEVER_ABORTED).catch(() => null);
          const tText = tSnap?.text ?? tSnap?.title;
          if (typeof tText === 'string' && tText.trim()) title = tText.trim();
        }
      } catch {
        rawEvents = null;
      }
    }

    if (!Array.isArray(rawEvents)) {
      const collected = [];
      let beforeSeq;
      for (let page = 0; page < 3; page += 1) {
        const res = await this.events({ sessionId, beforeSeq, maxMessages: 200 });
        const records = res?.records ?? [];
        if (records.length === 0) break;
        collected.push(...records.map((r) => r?.event ?? r).filter(Boolean));
        if (!res?.hasMore) break;
        const lowest = records[0]?.event?.seq ?? records[0]?.seq;
        if (!Number.isInteger(lowest) || lowest <= 0) break;
        beforeSeq = lowest;
      }
      collected.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
      rawEvents = collected;
      if (!header) {
        const meta = await this.get(sessionId).catch(() => null);
        if (meta) header = { id: meta.sessionId, cwd: meta.cwd ?? null, title: meta.title ?? null };
      }
    }

    const turns = [];
    let pendingTools = [];
    const pushTool = (name) => {
      if (typeof name === 'string' && name.trim() && !pendingTools.includes(name.trim()) && pendingTools.length < 8) {
        pendingTools.push(name.trim());
      }
    };

    for (const ev of rawEvents) {
      if (!ev || typeof ev.type !== 'string') continue;
      if (ev.type === 'tool/call') {
        pushTool(ev.data?.name);
        continue;
      }
      if (ev.type === 'user/message') {
        const src = ev.data?.source;
        if (src?.kind === 'fleet-bot-recall' || src?.form === 'recall') continue;
        const text = extractTextBlocks(ev.data?.content);
        if (!text) continue;
        pendingTools = [];
        turns.push({
          seq: Number.isInteger(ev.seq) ? ev.seq : null,
          time: typeof ev.time === 'number' ? new Date(ev.time).toISOString() : null,
          role: 'user',
          text,
        });
        continue;
      }
      if (ev.type === 'assistant/message') {
        const blocks = Array.isArray(ev.data?.message?.content) ? ev.data.message.content : [];
        for (const blk of blocks) {
          if (blk?.type === 'tool-call' || blk?.type === 'tool_use') {
            pushTool(blk.name);
          }
        }
        const text = extractTextBlocks(blocks);
        if (!text && pendingTools.length === 0) continue;
        turns.push({
          seq: Number.isInteger(ev.seq) ? ev.seq : null,
          time: typeof ev.time === 'number' ? new Date(ev.time).toISOString() : null,
          role: 'assistant',
          text: text || `[调用工具：${pendingTools.join(', ')}]`,
          ...(pendingTools.length > 0 ? { toolsUsed: pendingTools.slice() } : {}),
        });
        pendingTools = [];
      }
    }

    let selected = turns;
    let truncated = false;
    if (turns.length > turnCap) {
      truncated = true;
      if (Number.isInteger(aroundSeq)) {
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < turns.length; i += 1) {
          const d = turns[i].seq != null ? Math.abs(turns[i].seq - aroundSeq) : Infinity;
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        const half = Math.floor(turnCap / 2);
        const start = Math.max(0, Math.min(turns.length - turnCap, bestIdx - half));
        selected = turns.slice(start, start + turnCap);
      } else {
        const headCount = Math.min(2, Math.floor(turnCap / 3));
        const tailCount = turnCap - headCount;
        selected = [...turns.slice(0, headCount), ...turns.slice(turns.length - tailCount)];
      }
    }

    const perMsgBudget = Math.max(240, Math.floor(charCap / Math.max(selected.length, 1)));
    let remaining = charCap;
    const boundedTurns = [];
    for (const item of selected) {
      if (remaining <= 64) {
        truncated = true;
        break;
      }
      const cap = Math.min(perMsgBudget, remaining);
      let txt = item.text;
      if (txt.length > cap) {
        txt = `${txt.slice(0, Math.max(64, cap - 1))}…`;
        truncated = true;
      }
      remaining -= txt.length;
      boundedTurns.push({ ...item, text: txt });
    }

    return {
      sessionId,
      cwd: header?.cwd ?? null,
      title: title ?? header?.title ?? null,
      totalTurns: turns.length,
      truncated,
      turns: boundedTurns,
    };
  }

  // 有界会话列表：原生 list() 按活跃度排序；此处只保留 Fleet 需要的字段。
  async list() {
    const result = await this.controller.list({}, NEVER_ABORTED);
    const items = Array.isArray(result) ? result : (result?.items ?? []);
    if (!Array.isArray(items)) {
      throw new FleetSessionError('SESSION_LIST_INVALID', 'sessionController.list() returned no item array');
    }
    return items.map((item) => ({
      sessionId: item.sessionId,
      cwd: typeof item.cwd === 'string' ? item.cwd : null,
      running: item.running === true,
      agentAvailable: item.agentAvailable === true,
      blank: item.blank === true,
      origin: typeof item.origin === 'string' ? item.origin : null,
      parentSessionId: typeof item.parentSessionId === 'string' ? item.parentSessionId : null,
      updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : null,
    }));
  }

  async get(sessionId) {
    const items = await this.list();
    return items.find((item) => item.sessionId === sessionId) ?? null;
  }

  // 蓝图 5.1：runtime 由原生事件派生。missing → stale；running → running；
  // pendingInput 非空且未运行 → waiting-user；live 未运行 → idle；
  // 冷历史（active=false）→ disconnected；异常 → unknown。
  async runtimeOf(sessionId) {
    try {
      const state = await this.controller.state({ sessionId }, NEVER_ABORTED);
      const base = {
        sessionId,
        exists: true,
        running: state.running === true,
        active: state.active === true,
        cursor: typeof state.cursor === 'number' ? state.cursor : null,
        pendingInput: Array.isArray(state.pendingInput) ? state.pendingInput.slice(0, 8) : [],
        queueLength: state.queue ? state.queue.length : 0,
      };
      base.runtime = base.running
        ? 'running'
        : base.pendingInput.length > 0 ? 'waiting-user' : base.active ? 'idle' : 'disconnected';
      return base;
    } catch (error) {
      if (isNotFound(error)) {
        return { sessionId, exists: false, running: false, active: false, cursor: null, pendingInput: [], queueLength: 0, runtime: 'stale' };
      }
      return { sessionId, exists: null, running: false, active: false, cursor: null, pendingInput: [], queueLength: 0, runtime: 'unknown' };
    }
  }

  // Handoff 空白核对（蓝图 5.3）：新建目标会话必须未被使用。
  // 轻量实现：只读尾页一页事件——出现 turn/start 即非空白；空白会话没有事件，
  // 一页即空。旧实现回溯最多 50 页仅为数出一个布尔值；若最近 200 条里恰好没有
  // turn/start，按空白处理可接受（MVP 约束，#createTarget 另有 cwd 与返回 ID 核对）。
  async isBlankSession(sessionId) {
    const result = await this.events({ sessionId, maxMessages: 200 });
    const records = result?.records ?? [];
    return !records.some((r) => r.event?.type === 'turn/start');
  }

  // Handoff 对账用：查找指定 requestId 的受理证据。
  // 真实 DSH 的受理会写入 agent/inbox/spliced（含 inserted[].source.rpcId）或
  // user/message（data.source.rpcId）；两类都算"已受理"，禁止自动重发。
  async findPromptEvent(sessionId, requestId) {
    const records = await this.#allEvents(sessionId);
    for (const r of records) {
      if (r.event.type === 'user/message' && r.event.data?.source?.rpcId === requestId) return r;
      if (r.event.type === 'agent/inbox/spliced') {
        const inserted = Array.isArray(r.event.data?.inserted) ? r.event.data.inserted : [];
        if (inserted.some((m) => m?.source?.rpcId === requestId)) return r;
      }
    }
    return null;
  }

  // 冷分页全量读取（从尾页向前回溯到 seq 0）。
  async #allEvents(sessionId) {
    const collected = [];
    let beforeSeq;
    for (let page = 0; page < 50; page += 1) {
      const result = await this.events({ sessionId, beforeSeq, maxMessages: 200 });
      const records = result?.records ?? [];
      if (records.length === 0) break;
      collected.push(...records);
      if (!result.hasMore) break;
      const lowest = records[0]?.event?.seq;
      if (!Number.isInteger(lowest) || lowest <= 0) break;
      beforeSeq = lowest;
    }
    collected.sort((a, b) => a.event.seq - b.event.seq);
    return collected;
  }

  // complete/cancel 的 idle 前置：会话必须存在且未在运行。
  async isIdle(sessionId) {
    const runtime = await this.runtimeOf(sessionId);
    if (runtime.exists === false) {
      throw new FleetSessionError('SESSION_MISSING', `bound session no longer exists: ${sessionId}`);
    }
    if (runtime.exists === null) {
      throw new FleetSessionError('SESSION_STATE_UNKNOWN', `session state could not be read: ${sessionId}`);
    }
    return !runtime.running;
  }

  // 创建会话。固定 sessionId 不是预留（P0-SESSION 结论）：返回值必须核对。
  // agentPreset（D-019）：可选；接口已在 DSH 0.2.2-rc.3 源码复核（SessionCreateRequest.agentPreset，
  // 缺省用部署默认；响应回带实际生效的 agentPreset）。
  // workspaceId（第二阶段 P2-4，已核验 SessionCreateRequest.types.d.ts:266-273）：
  // 与 cwd 互斥——给了 workspaceId 就不能给 cwd；二者都缺才是错误。
  async create({ sessionId, cwd, workspaceId, agentPreset }) {
    if (workspaceId !== undefined && workspaceId !== null && workspaceId !== '') {
      if (cwd !== undefined && cwd !== null && cwd !== '') {
        throw new FleetSessionError('INVALID_INPUT', 'workspaceId and cwd are mutually exclusive for session create');
      }
      const request = sessionId !== undefined ? { sessionId, workspaceId } : { workspaceId };
      if (typeof agentPreset === 'string' && agentPreset) request.agentPreset = agentPreset;
      return this.#finishCreate(request, sessionId !== undefined);
    }
    if (cwd === undefined || cwd === null || cwd === '') {
      throw new FleetSessionError('INVALID_INPUT', 'session create requires cwd or workspaceId');
    }
    const request = sessionId !== undefined ? { sessionId, cwd } : { cwd };
    if (typeof agentPreset === 'string' && agentPreset) request.agentPreset = agentPreset;
    return this.#finishCreate(request, sessionId !== undefined);
  }

  async #finishCreate(request, requestedFixedId) {
    const returned = await this.controller.create(request);
    const returnedSessionId = returned?.sessionId;
    if (typeof returnedSessionId !== 'string' || !returnedSessionId) {
      throw new FleetSessionError('CREATE_UNRESOLVED', 'session create returned no sessionId');
    }
    return {
      sessionId: returnedSessionId,
      reused: requestedFixedId && returnedSessionId === request.sessionId,
      agentPreset: typeof returned?.agentPreset === 'string' ? returned.agentPreset : null,
    };
  }

  async rename({ sessionId, title }) {
    const result = await this.controller.rename({ sessionId, title });
    return { title: result?.title ?? title, seq: result?.seq ?? null };
  }

  async modelCatalog() {
    let modelController = null;
    try {
      modelController = typeof this.ctx?.reflect?.get === 'function'
        ? this.ctx.reflect.get('modelController')
        : null;
    } catch {
      modelController = null;
    }
    if (modelController && typeof modelController.catalog === 'function') {
      const raw = await modelController.catalog();
      return normalizeModelCatalog(raw);
    }
    return null;
  }

  getLiveAgent(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return null;
    try {
      const agents = typeof this.ctx?.reflect?.get === 'function' ? this.ctx.reflect.get('agents') : null;
      return agents && typeof agents.get === 'function' ? (agents.get(sessionId) ?? null) : null;
    } catch {
      return null;
    }
  }

  inspectBlankAgent(agent) {
    const header = agent?.session?.header ?? {};
    const cwd = typeof header.cwd === 'string' && header.cwd.trim() ? header.cwd.trim() : null;
    const origin = typeof header.origin === 'string' ? header.origin : null;
    const isSeeded = header.isSeeded === true;

    let agents = null;
    try {
      agents = typeof this.ctx?.reflect?.get === 'function' ? this.ctx.reflect.get('agents') : null;
    } catch {
      agents = null;
    }

    const events = typeof agent?.session?.snapshotEvents === 'function'
      ? agent.session.snapshotEvents()
      : null;

    let isBlank = true;
    if (agents && typeof agents.turnBoundaryOf === 'function' && agent?.session) {
      try {
        const boundary = agents.turnBoundaryOf(agent.session);
        if (boundary && typeof boundary === 'object') {
          isBlank = boundary.openTurnStartSeq === null && boundary.lastTurn === 0;
        }
      } catch {
        isBlank = Array.isArray(events) ? !events.some((e) => e?.type === 'turn/start') : true;
      }
    } else if (Array.isArray(events)) {
      isBlank = !events.some((e) => e?.type === 'turn/start');
    }

    let recordedSelection = null;
    if (Array.isArray(events)) {
      for (const event of events) {
        if (event?.type === 'model/selection' && event.data?.provider && event.data?.model) {
          recordedSelection = {
            provider: event.data.provider,
            model: event.data.model,
            ...(typeof event.data.reasoningEffort === 'string' && event.data.reasoningEffort
              ? { reasoningEffort: event.data.reasoningEffort }
              : {}),
          };
        } else if (event?.type === 'request/header' && event.data?.header?.config) {
          const cfg = event.data.header.config;
          const adapterDefaults = event.data.header.adapterDefaults;
          if (cfg.provider && cfg.model) {
            const effort = adapterDefaults?.reasoningEffort === true ? undefined : cfg.reasoningEffort;
            recordedSelection = {
              provider: cfg.provider,
              model: cfg.model,
              ...(typeof effort === 'string' && effort ? { reasoningEffort: effort } : {}),
            };
          }
        }
      }
    } else if (typeof agent?.model?.recordedSelection === 'function') {
      const rec = agent.model.recordedSelection();
      if (rec && rec.provider && rec.model) {
        recordedSelection = {
          provider: rec.provider,
          model: rec.model,
          ...(typeof rec.reasoningEffort === 'string' && rec.reasoningEffort
            ? { reasoningEffort: rec.reasoningEffort }
            : {}),
        };
      }
    }

    return { cwd, origin, isSeeded, isBlank, recordedSelection };
  }

  async applyModelToAgent(agent, { provider, model, reasoningEffort } = {}) {
    if (!agent?.model || typeof agent.model.select !== 'function' || !provider || !model) {
      throw new FleetSessionError('INVALID_INPUT', 'applyModelToAgent requires live agent.model.select, provider, and model');
    }
    const selected = {
      provider,
      model,
      ...(typeof reasoningEffort === 'string' && reasoningEffort ? { reasoningEffort } : {}),
    };
    let llm = null;
    try {
      llm = typeof this.ctx?.reflect?.get === 'function' ? this.ctx.reflect.get('llm') : null;
    } catch {
      llm = null;
    }
    if (llm && typeof llm.resolveCallConfig === 'function') {
      await llm.resolveCallConfig(selected);
    }
    agent.model.select(selected);
    return { selected, scope: 'session' };
  }

  async selectModel({ sessionId, provider, model, reasoningEffort }) {
    if (!sessionId || !provider || !model) {
      throw new FleetSessionError('INVALID_INPUT', 'selectModel requires sessionId, provider, and model');
    }
    const selected = {
      provider,
      model,
      ...(typeof reasoningEffort === 'string' && reasoningEffort ? { reasoningEffort } : {}),
    };

    // 1. 首选会话局部路径：经 ctx.agents.get(sessionId).model.select(selected) 仅写该会话事件，零全局副作用
    const agent = this.getLiveAgent(sessionId);
    if (agent?.model && typeof agent.model.select === 'function') {
      return this.applyModelToAgent(agent, selected);
    }

    // 2. 兜底路径（如单测 mock 或无 agents 服务）：调用 controller.selectModel 并尽力恢复全局默认
    if (typeof this.controller.selectModel !== 'function') {
      throw new FleetSessionError('MODEL_SELECT_UNAVAILABLE', 'sessionController.selectModel is not available');
    }
    let defaultSvc = null;
    let origDefault = null;
    try {
      defaultSvc = typeof this.ctx?.reflect?.get === 'function' ? this.ctx.reflect.get('agentDefaultModel') : null;
      origDefault = typeof defaultSvc?.currentSelection === 'function' ? defaultSvc.currentSelection() : null;
    } catch {
      defaultSvc = null;
      origDefault = null;
    }

    const res = await this.controller.selectModel({ sessionId, ...selected });
    if (
      defaultSvc
      && typeof defaultSvc.saveSelection === 'function'
      && origDefault
      && (origDefault.provider !== selected.provider
        || origDefault.model !== selected.model
        || origDefault.reasoningEffort !== selected.reasoningEffort)
    ) {
      await defaultSvc.saveSelection(origDefault).catch(() => {});
    }
    return { selected: res?.selected ?? selected, scope: 'controller' };
  }

  //受理 ≠ 完成（蓝图 7.1）：accepted 只代表进入队列/当前步。
  async prompt({ sessionId, requestId, mode, text }) {
    if (!PROMPT_MODES.includes(mode)) {
      throw new FleetSessionError('INVALID_INPUT', `mode must be queue|steer, got ${String(mode)}`);
    }
    if (typeof text !== 'string' || text.length === 0) {
      throw new FleetSessionError('INVALID_INPUT', 'prompt text must be a non-empty string');
    }
    if (text.length > MAX_PROMPT_CHARS) {
      throw new FleetSessionError('PROMPT_TOO_LARGE', `prompt exceeds ${MAX_PROMPT_CHARS} chars`);
    }
    if (typeof requestId !== 'string' || !requestId) {
      throw new FleetSessionError('INVALID_INPUT', 'prompt requires requestId');
    }
    return this.controller.prompt(
      { sessionId, requestId, mode, content: [{ type: 'text', text }] },
      NEVER_ABORTED,
    );
  }

  // 冷安全事件读取（蓝图 7.4）：不唤醒已停止的 Agent。
  async events({ sessionId, throughSeq, beforeSeq, maxMessages }) {
    const request = {
      address: { kind: 'session', sessionId },
      maxMessages: Math.min(Math.max(Number(maxMessages) || 50, 1), 200),
    };
    if (throughSeq !== undefined) request.throughSeq = Number(throughSeq);
    if (beforeSeq !== undefined) request.beforeSeq = Number(beforeSeq);
    return this.controller.events(request, NEVER_ABORTED);
  }

  // A3 取消逃生门（主动化 v1 §5.3，2026-11-21）：接入宿主 Agent 取消原语。
  // 依据（已核实的 0.2.2-rc.2 类型）：dsh-agent lib/types/runtime-types.d.ts:185
  // `Agent.cancel(cause: AgentCancelCause, options?: CancelOptions): void`；
  // dsh-session types.d.ts:153 AgentCancelCause = {kind:'user'}|{kind:'parent'}|
  // {kind:'hook',reason}|{kind:'disposed'}；docs/subsystems/core.zh.md「Agent 句柄」
  // `ctx.agents.get(id)` 返回句柄（id 即 SessionId）。语义：清除排队与中途插入
  // 消息并中止活动回合；无活动时为 no-op。
  // 结果三态（诚实记录，不夸大）：
  // - stopped：agents 服务可用、句柄存在、cancel() 调用未抛错（= 停止已请求；
  //   cancel 是同步 void，宿主不回执"已中止"，此处不宣称更多）。
  // - unavailable：agents 服务缺失（未在 inject，走 ctx.reflect.get 兜底）、
  //   句柄找不到或无 cancel 方法。
  // - failed：cancel() 同步抛错。
  // 排队一条「请停止」提示不是本原语，不能冒充停止成功。
  stopAgent(sessionId) {
    let agents = null;
    try {
      agents = typeof this.ctx?.reflect?.get === 'function' ? this.ctx.reflect.get('agents') : null;
    } catch {
      agents = null;
    }
    if (!agents || typeof agents.get !== 'function') {
      return { state: 'unavailable', error: { code: 'AGENTS_SERVICE_UNAVAILABLE', message: 'agents service is not available in this host context' } };
    }
    let agent = null;
    try {
      agent = agents.get(sessionId) ?? null;
    } catch (error) {
      return { state: 'unavailable', error: { code: 'AGENT_LOOKUP_FAILED', message: String(error?.message ?? error).slice(0, 400) } };
    }
    if (!agent || typeof agent.cancel !== 'function') {
      return { state: 'unavailable', error: { code: 'AGENT_NOT_FOUND', message: `no live agent handle for session ${sessionId}` } };
    }
    try {
      agent.cancel({ kind: 'user' });
      return { state: 'stopped' };
    } catch (error) {
      return { state: 'failed', error: { code: error?.code ?? 'AGENT_CANCEL_FAILED', message: String(error?.message ?? error).slice(0, 400) } };
    }
  }

  // 无值守只读后台会话强制写 approval/policy（默认 'never'，DSH 语义为自动拒绝任何需审批操作而非放行），
  // 必须配合 ctx.tools.guard 单调只读守卫与 sandbox/mode='read-only' 一起使用。
  setApprovalPolicy(sessionId, policy = 'never') {
    if (policy !== 'never' && policy !== 'ask') {
      throw new FleetSessionError('INVALID_INPUT', 'approval policy must be one of "ask" or "never"');
    }
    let agents = null;
    try {
      agents = typeof this.ctx?.reflect?.get === 'function' ? this.ctx.reflect.get('agents') : null;
    } catch {
      agents = null;
    }
    let agent = null;
    try {
      agent = agents && typeof agents.get === 'function' ? (agents.get(sessionId) ?? null) : null;
    } catch {
      agent = null;
    }
    if (!agent?.session || typeof agent.session.append !== 'function') {
      return { applied: false, reason: 'agent-unavailable' };
    }
    try {
      agent.session.append('approval/policy', { policy });
      return { applied: true, policy };
    } catch (error) {
      return {
        applied: false,
        reason: 'append-failed',
        error: String(error?.message ?? error).slice(0, 200),
      };
    }
  }

  // 无值守只读后台会话持久化写入 sandbox/mode（默认 'read-only'），作为 ctx.tools.guard 之外的纵深沙箱边界。
  setSandboxMode(sessionId, mode = 'read-only') {
    if (mode !== 'read-only' && mode !== 'workspace-write' && mode !== 'danger-full-access') {
      throw new FleetSessionError('INVALID_INPUT', 'sandbox mode must be one of "read-only", "workspace-write", or "danger-full-access"');
    }
    let agents = null;
    try {
      agents = typeof this.ctx?.reflect?.get === 'function' ? this.ctx.reflect.get('agents') : null;
    } catch {
      agents = null;
    }
    let agent = null;
    try {
      agent = agents && typeof agents.get === 'function' ? (agents.get(sessionId) ?? null) : null;
    } catch {
      agent = null;
    }
    if (!agent?.session || typeof agent.session.append !== 'function') {
      return { applied: false, reason: 'agent-unavailable' };
    }
    try {
      agent.session.append('sandbox/mode', { mode });
      return { applied: true, mode };
    } catch (error) {
      return {
        applied: false,
        reason: 'append-failed',
        error: String(error?.message ?? error).slice(0, 200),
      };
    }
  }
}

function extractTextBlocks(content) {
  if (typeof content === 'string') return content.replace(/\r\n/g, '\n').trim();
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const blk of content) {
    if (blk?.type === 'text' && typeof blk.text === 'string' && blk.text.trim()) {
      parts.push(blk.text.trim());
    }
  }
  return parts.join('\n').replace(/\r\n/g, '\n').trim();
}

function isNotFound(error) {
  const code = error?.code ?? error?.remoteCode;
  const message = String(error?.message ?? '');
  return code === 'session/not-found' || /not[- ]found/i.test(message);
}

export { RUNTIME_VALUES, PROMPT_MODES, MAX_PROMPT_CHARS };
