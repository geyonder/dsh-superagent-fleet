// Flight Log 重建（阶段 4）。
// 契约来源：docs/MVP开发蓝图.md 第 7.4 节；决策 D-012（200 事件 / 256 KiB 双限）。
// 原则：
// - 冷安全读取：只经 sessionController.events() 从磁盘读已提交事件，不唤醒 Agent。
// - 血缘顺序：按 TaskRecord.sessions 数组顺序逐 Session 渲染；Session 内按 eventSeq
//   排序；不做跨 Session 伪精确时间拼接。
// - 脱敏：全部事件正文经 RedactionRules；单条限长；原始内容只存在于 Session log。
// - 原子性：先生成完整文件并原子替换，再原子推进 checkpoint；checkpoint 缺失/损坏
//   一律隔离并全量重建（MVP 每次全量重建，checkpoint 仅作恢复判断与后续增量优化）。
// - 不编造：普通事件只渲染有界 JSON 摘要；不宣称逐文件 diff。

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const MAX_EVENTS = 200;
const MAX_BYTES = 256 * 1024;
const SUPPORTED_TYPES = new Set([
  'session/title', 'turn/start', 'turn/end',
  'user/message', 'assistant/message', 'tool/call', 'tool/result',
]);

function safeId(name) {
  return String(name).replace(/[^A-Za-z0-9._-]/g, '_');
}

export class FlightLogBuilder {
  /**
   * @param options.controlRoot 控制目录。
   * @param options.sessions SessionAdapter。
   * @param options.redaction RedactionRules。
   * @param options.resolveDocRoot 可选：taskRecord -> 任务文档挂载根绝对路径
   *   （D-016 workspace 任务在业务仓库；缺省回退控制目录，兼容遗留任务）。
   */
  constructor({ controlRoot, sessions, redaction, now, resolveDocRoot }) {
    this.controlRoot = controlRoot;
    this.sessions = sessions;
    this.redaction = redaction;
    this.now = now ?? (() => new Date());
    this.resolveDocRoot = resolveDocRoot ?? (async () => this.controlRoot);
  }

  checkpointPath(taskId) {
    return path.join(this.controlRoot, '.fleet', 'audit', `${safeId(taskId)}.json`);
  }

  async readCheckpoint(taskId) {
    try {
      return JSON.parse(await readFile(this.checkpointPath(taskId), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  }

  // 冷分页读取一个 Session 的全部支持事件（从头到尾）。
  // 返回 { events, maxSeq }：maxSeq 是本次读取到的最大已提交 seq（含不支持类型），
  // 供调用方直接生成 checkpoint，避免二次全量读取（两次读取间若有新事件会错位）。
  async readAllEvents(sessionId) {
    const collected = [];
    let maxSeq = -1;
    let beforeSeq;
    for (let page = 0; page < 50; page += 1) {
      const result = await this.sessions.events({ sessionId, beforeSeq, maxMessages: 200 });
      const records = (result?.records ?? []).slice();
      if (records.length === 0) break;
      for (const r of records) {
        const seq = r?.event?.seq;
        if (Number.isInteger(seq) && seq > maxSeq) maxSeq = seq;
      }
      collected.push(...records.filter((r) => SUPPORTED_TYPES.has(r.event.type)));
      if (!result.hasMore) break;
      const lowest = records[0]?.event?.seq;
      if (!Number.isInteger(lowest) || lowest <= 0) break;
      beforeSeq = lowest;
    }
    collected.sort((a, b) => a.event.seq - b.event.seq);
    return { events: collected, maxSeq };
  }

  // 渲染完整 flight log 文本（血缘顺序 + 脱敏 + 双限窗口）。
  // 同时返回 checkpoints（{sessionId: maxSeq}），rebuild 直接复用同一份读取结果。
  async render(taskRecord) {
    const sessions = taskRecord.sessions ?? [];
    const sections = [];
    let omitted = 0;
    let lastKept = null;
    for (const entry of sessions) {
      const { events, maxSeq } = await this.readAllEvents(entry.sessionId);
      const lines = events.map((r) => `- [${r.event.seq}] ${r.event.type}: ${this.redaction.applyValue(r.event.data)}`);
      sections.push({ entry, lines, maxSeq });
    }
    // D1 窗口：全部行展平后仅保留最近 MAX_EVENTS 条（按血缘顺序展平，截去头部）。
    const total = sections.reduce((sum, s) => sum + s.lines.length, 0);
    if (total > MAX_EVENTS) {
      omitted = total - MAX_EVENTS;
      let skip = omitted;
      for (const s of sections) {
        if (skip >= s.lines.length) {
          skip -= s.lines.length;
          s.lines = [];
        } else {
          s.lines = s.lines.slice(skip);
          skip = 0;
        }
      }
      lastKept = MAX_EVENTS;
    }

    const header = [
      `# 飞行日志：${taskRecord.taskId} ${taskRecord.title}`,
      '',
      `- 重建时间：${this.now().toISOString()}`,
      '- 来源：DSH Session log 冷读派生（已脱敏、限长）；原始内容只存在于受控 Session log。',
      '- 本文件可随时删除并由插件重建；请勿手工编辑业务内容。',
      omitted > 0 ? `- 省略：早期 ${omitted} 条事件未展开（保留最近 ${MAX_EVENTS} 条；完整历史见 Session log）。` : '- 覆盖：本任务血缘全部已提交事件。',
      '',
      '## 会话血缘',
      '',
    ];
    const lineage = sections.map((s, i) => `${i + 1}. ${s.entry.sessionId}（${s.entry.role}，加入于 ${s.entry.joinedAt}；${s.lines.length} 条事件）`);

    const body = [];
    for (const s of sections) {
      if (s.lines.length === 0) continue;
      body.push('', `### ${s.entry.sessionId}`, ...s.lines);
    }

    let text = [...header, ...lineage, ...body].join('\n') + '\n';
    // 体积限：超 256 KiB 时从头部裁剪（保留标题与说明，裁剪事件正文）。
    if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) {
      const kept = [];
      let size = Buffer.byteLength([...header, ...lineage].join('\n'), 'utf8');
      const bodyLines = body.slice().reverse();
      for (const line of bodyLines) {
        const cost = Buffer.byteLength(line, 'utf8') + 1;
        if (size + cost > MAX_BYTES) break;
        kept.push(line);
        size += cost;
      }
      const keptReversed = kept.reverse();
      const dropped = bodyLines.length - keptReversed.length;
      text = [...header, ...lineage, '', `（因体积上限省略较早 ${dropped} 行，完整历史见 Session log）`, ...keptReversed].join('\n') + '\n';
    }
    return { text, omitted, checkpoints: Object.fromEntries(sections.map((s) => [s.entry.sessionId, s.maxSeq])) };
  }

  // 全量重建并原子替换；随后原子推进 checkpoint（先生成完整日志，再推进）。
  // checkpoint 复用 render 的同一次读取结果，不二次拉取全部事件。
  async rebuild(taskRecord) {
    const docRoot = await this.resolveDocRoot(taskRecord);
    const planDir = path.dirname(path.join(docRoot, taskRecord.planPath ?? `tasks/${taskRecord.taskId}/plan.md`));
    const target = path.join(planDir, 'flight_log.md');
    const { text, checkpoints } = await this.render(taskRecord);
    await mkdir(planDir, { recursive: true });
    await atomicWrite(target, text);

    await mkdir(path.dirname(this.checkpointPath(taskRecord.taskId)), { recursive: true });
    await atomicWrite(this.checkpointPath(taskRecord.taskId), `${JSON.stringify({ updatedAt: this.now().toISOString(), checkpoints }, null, 2)}\n`);
    return { rebuilt: true, path: path.relative(docRoot, target).replace(/\\/g, '/'), bytes: Buffer.byteLength(text, 'utf8') };
  }
}

async function atomicWrite(targetPath, contents) {
  await mkdir(path.dirname(targetPath), { recursive: true });
  const tempPath = path.join(path.dirname(targetPath), `.${path.basename(targetPath)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    await writeFile(tempPath, contents, { flag: 'wx' });
    await rename(tempPath, targetPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

// checkpoint 损坏隔离（蓝图 7.4 第 5 条）；返回隔离后的重建建议。
export async function quarantineCheckpoint(controlRoot, taskId, cause) {
  const target = path.join(controlRoot, '.fleet', 'audit', `${safeId(taskId)}.json`);
  const quarantineDir = path.join(controlRoot, '.fleet', 'quarantine');
  await mkdir(quarantineDir, { recursive: true });
  try {
    await rename(target, path.join(quarantineDir, `checkpoint-${safeId(taskId)}-${randomUUID()}.json`));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return { quarantined: true, cause: String(cause?.message ?? cause).slice(0, 300) };
}

export function planHashOf(text) {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

export { MAX_EVENTS, MAX_BYTES, SUPPORTED_TYPES };
