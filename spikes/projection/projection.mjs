const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      return isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? part.text : '';
    })
    .filter(Boolean)
    .join('\n');
}

function summarizeEvent(event) {
  const data = isRecord(event.data) ? event.data : {};
  switch (event.type) {
    case 'turn/start':
      return `turn ${String(data.turn)} started`;
    case 'turn/end':
      return `turn ${String(data.turn)} ended: ${String(data.reason)}`;
    case 'step/start':
      return `turn ${String(data.turn)} step ${String(data.step)} started`;
    case 'step/end':
      return `turn ${String(data.turn)} step ${String(data.step)} ended`;
    case 'user/message':
      return `user: ${contentText(data.content)}`;
    case 'assistant/message':
      return `assistant: ${contentText(isRecord(data.message) ? data.message.content : undefined)}`;
    case 'tool/call':
      return `tool ${String(data.name)}: ${String(data.arguments)}`;
    case 'tool/result':
      return `tool result: ${contentText(isRecord(data.message) ? data.message.content : undefined)}`;
    default:
      return null;
  }
}

function boundedText(text, maxTextChars) {
  const characters = Array.from(text);
  if (characters.length <= maxTextChars) return { text, truncated: false };
  return {
    text: `${characters.slice(0, maxTextChars - 1).join('')}…`,
    truncated: true,
  };
}

/** Validate the spike's JSON state without making the pure kernel depend on zod. */
export function parseFleetState(value) {
  if (!isRecord(value) || !Array.isArray(value.entries)
    || !Number.isSafeInteger(value.omittedEntries) || value.omittedEntries < 0) {
    throw new TypeError('invalid fleet projection state');
  }
  for (const entry of value.entries) {
    if (!isRecord(entry) || !Number.isSafeInteger(entry.seq) || entry.seq < 0
      || typeof entry.type !== 'string' || typeof entry.text !== 'string'
      || typeof entry.truncated !== 'boolean') {
      throw new TypeError('invalid fleet projection entry');
    }
  }
  return value;
}

export function parseFleetView(value) {
  return parseFleetState(value);
}

/**
 * Create a ProjectionDefinition-shaped unit. Schemas are injected so this file
 * stays dependency-free; the runtime smoke test supplies the installed zod.
 */
export function createFleetProjection({
  stateSchema,
  viewSchema,
  key = 'fleet.flightLog',
  maxEntries = 50,
  maxTextChars = 120,
}) {
  if (typeof stateSchema?.parse !== 'function' || typeof viewSchema?.parse !== 'function') {
    throw new TypeError('stateSchema and viewSchema with synchronous parse() are required');
  }
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1
    || !Number.isSafeInteger(maxTextChars) || maxTextChars < 2) {
    throw new RangeError('invalid projection output bounds');
  }

  return {
    key,
    stateVersion: 1,
    stateSchema,
    init() {
      return { entries: [], omittedEntries: 0 };
    },
    apply(state, event) {
      const summary = summarizeEvent(event);
      if (summary === null) return state;
      const text = boundedText(summary, maxTextChars);
      const entries = [...state.entries, {
        seq: event.seq,
        type: event.type,
        text: text.text,
        truncated: text.truncated,
      }];
      const overflow = Math.max(0, entries.length - maxEntries);
      return {
        entries: overflow === 0 ? entries : entries.slice(overflow),
        omittedEntries: state.omittedEntries + overflow,
      };
    },
    wire: {
      viewSchema,
      view(state) {
        return {
          entries: state.entries.map((entry) => ({ ...entry })),
          omittedEntries: state.omittedEntries,
        };
      },
    },
  };
}

function normalizeLineage(lineage) {
  if (!Array.isArray(lineage)) throw new TypeError('lineage must be an array');
  const ids = new Set();
  return lineage.map((session) => {
    const sessionId = session?.header?.id;
    if (typeof sessionId !== 'string' || sessionId.length === 0 || ids.has(sessionId)
      || !Array.isArray(session.events)) {
      throw new TypeError('lineage requires unique session ids and event arrays');
    }
    ids.add(sessionId);
    const events = [...session.events].sort((left, right) => left.seq - right.seq);
    events.forEach((event, index) => {
      if (!isRecord(event) || event.seq !== index || typeof event.type !== 'string') {
        throw new Error(`session ${sessionId} has non-contiguous eventSeq at offset ${index}`);
      }
    });
    return { header: session.header, events };
  });
}

function validatePrevious(previous, lineage, definition) {
  if (!isRecord(previous) || !isRecord(previous.state) || !isRecord(previous.checkpoint)) {
    return { reason: 'checkpoint-corrupt' };
  }
  const previousIds = previous.state.lineage;
  const currentIds = lineage.map((session) => session.header.id);
  if (!Array.isArray(previousIds) || previousIds.some((id) => typeof id !== 'string')) {
    return { reason: 'state-corrupt' };
  }
  if (previousIds.length > currentIds.length
    || previousIds.some((id, index) => id !== currentIds[index])) {
    return { reason: 'lineage-changed' };
  }
  if (!isRecord(previous.state.sessions)
    || Object.keys(previous.state.sessions).length !== previousIds.length
    || previousIds.some((id) => !hasOwn(previous.state.sessions, id))) {
    return { reason: 'state-corrupt' };
  }

  const checkpointIds = Object.keys(previous.checkpoint);
  if (previousIds.some((id) => !hasOwn(previous.checkpoint, id))) {
    return { reason: 'checkpoint-missing' };
  }
  if (checkpointIds.length !== previousIds.length) return { reason: 'checkpoint-corrupt' };
  for (const id of previousIds) {
    const seq = previous.checkpoint[id];
    if (!Number.isSafeInteger(seq) || seq < -1) return { reason: 'checkpoint-corrupt' };
  }

  const sessions = {};
  for (const id of previousIds) {
    let state;
    try {
      state = definition.stateSchema.parse(previous.state.sessions[id]);
      parseFleetState(state);
    } catch {
      return { reason: 'state-corrupt' };
    }
    const lastEntrySeq = state.entries.at(-1)?.seq ?? -1;
    if (lastEntrySeq > previous.checkpoint[id]) return { reason: 'state-corrupt' };
    sessions[id] = state;
  }

  for (const session of lineage) {
    const id = session.header.id;
    if (!hasOwn(previous.checkpoint, id)) continue;
    const logEnd = session.events.at(-1)?.seq ?? -1;
    if (previous.checkpoint[id] > logEnd) return { reason: 'seq-rollback' };
  }
  return { sessions, checkpoint: previous.checkpoint };
}

function taskView(definition, lineage, sessions) {
  return {
    sessions: lineage.map(({ header }) => ({
      sessionId: header.id,
      ...definition.wire.view(sessions[header.id]),
    })),
  };
}

/**
 * Pure task-level multi-session fold. It never reads/writes artifacts: on bad
 * persisted inputs it returns a quarantine plan and performs a full in-memory
 * replay. An adapter must enact that plan with atomic filesystem operations.
 */
export function projectTask({ definition, lineage: inputLineage, previous = undefined, viewCorrupted = false }) {
  const lineage = normalizeLineage(inputLineage);
  const hasPrevious = previous !== undefined && previous !== null;
  let seed = { sessions: {}, checkpoint: {} };
  let recovery = { mode: 'full', reason: 'cold-start', quarantine: [] };

  if (hasPrevious && viewCorrupted) {
    recovery = {
      mode: 'full',
      reason: 'view-corrupt',
      quarantine: ['projection-view', 'projection-checkpoint'],
    };
  } else if (hasPrevious) {
    const valid = validatePrevious(previous, lineage, definition);
    if ('reason' in valid) {
      recovery = {
        mode: 'full',
        reason: valid.reason,
        quarantine: ['projection-view', 'projection-checkpoint'],
      };
    } else {
      seed = valid;
      recovery = { mode: 'incremental', reason: 'checkpoint-tail', quarantine: [] };
    }
  }

  const sessions = {};
  const checkpoint = {};
  let appliedEvents = 0;
  for (const { header, events } of lineage) {
    const id = header.id;
    let state = hasOwn(seed.sessions, id)
      ? seed.sessions[id]
      : definition.init(header, 0);
    const cursor = hasOwn(seed.checkpoint, id) ? seed.checkpoint[id] : -1;
    for (const event of events) {
      if (event.seq <= cursor) continue;
      state = definition.apply(state, event);
      if (state && typeof state.then === 'function') {
        throw new TypeError('ProjectionDefinition.apply must be synchronous');
      }
      appliedEvents += 1;
    }
    sessions[id] = state;
    checkpoint[id] = events.at(-1)?.seq ?? -1;
  }

  const state = {
    lineage: lineage.map(({ header }) => header.id),
    sessions,
  };
  return {
    state,
    checkpoint,
    view: taskView(definition, lineage, sessions),
    recovery,
    stats: { appliedEvents },
  };
}
