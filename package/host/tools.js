// 模型工具（v0.13.0）：二元跳转、全局态势、4 层个人助理记忆读写/遗忘与目录型 Bot 按需召回（24 个工具）。
// 零依赖：不导入 @deepseek-ai/dsh-tools，直接提供 register() 要求的 JSON-schema 形状。

import { FleetServiceError } from './service.js';

function requireString(args, key, max = 4096) {
  const value = args?.[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new FleetServiceError('INVALID_INPUT', `${key} is required and must be a non-empty string`);
  }
  if (value.length > max) throw new FleetServiceError('INVALID_INPUT', `${key} exceeds ${max} chars`);
  return value;
}

async function isBotSelfSession(service, exec, targetBotId) {
  const callerId = exec?.agent?.id ?? null;
  if (!callerId || typeof targetBotId !== 'string' || targetBotId === '') return false;
  const self = await service.isBotSelfSession(callerId, targetBotId).catch(() => ({ ok: false }));
  return self?.ok === true;
}

export function buildToolDefinitions(service) {
  const objectOutput = { type: 'object', additionalProperties: true };
  return [
    {
      name: 'fleet_jump',
      description: [
        '干净跳转到目标项目工作区或个人助理（use_assistant: true）开启原生会话并触发前端自动切过去。任意会话均可调用，但仅在用户明确要求切换工作区、去另一个项目继续或转交个人助理时使用（切勿无故自动切屏）。',
        '绝不主动把无关项目 Bot 记忆灌进自动路由会话，尊重目标工作区自身的 AGENTS.md。',
        '若用户只说「去某库」（未带具体任务），省略 text 或设 draft_only:true 直接打开空白输入框；',
        '日常问答、调研、跨项目盘点与临时杂活传 use_assistant:true（兼容旧参数 use_sandbox:true 也会转发到个人助理）；仅当用户主动 @ 或明确要求跨项目借脑/专家协同时传 bot_ids（兼容 expert_bot_ids）。',
        '若返回 mode:candidates，先向用户简短确认，再带 workspaceId 重新调用。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          workspaceId: { type: 'string', description: '可选：目标工作区 id 或名称（可用 fleet_workspaces 查得）' },
          text: { type: 'string', description: '可选：用户干净的原话或梳理后的开场诉求；省略则仅打开空白新会话' },
          use_sandbox: { type: 'boolean', description: '可选：兼容旧参数，会自动静默转发至个人助理' },
          use_assistant: { type: 'boolean', description: '可选：日常问答、调研、跨项目盘点、个人规划或临时脚本时传 true 跳入个人助理工作区' },
          bot_ids: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：用户主动指定挂载的跨项目 Bot id 列表（专家 Bot 与项目 Bot 均可，自动路由不主动传入）',
          },
          expert_bot_ids: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：兼容参数，与 bot_ids 合并生效',
          },
          tier: {
            type: 'string',
            enum: ['fast', 'standard', 'deep'],
            description: '可选：模型档位（fast=快问/小改，standard=常规编码，deep=架构设计/调研推演/重构）',
          },
          profile_id: {
            type: 'string',
            description: '可选：指定模型档案 id（如 quick / standard / deep / writing 或自定义档案 id）',
          },
          draft_only: { type: 'boolean', description: '可选：true=仅带草稿跳到目标工作区输入框不立即发送' },
        },
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args, exec) {
        return service.launchSession({
          workspaceId: typeof args?.workspaceId === 'string' ? args.workspaceId : (typeof args?.workspace_id === 'string' ? args.workspace_id : null),
          text: typeof args?.text === 'string' ? args.text : '',
          useSandbox: args?.use_sandbox === true,
          useAssistant: args?.use_assistant === true,
          botIds: Array.isArray(args?.bot_ids) ? args.bot_ids : [],
          expertBotIds: Array.isArray(args?.expert_bot_ids) ? args.expert_bot_ids : [],
          tier: typeof args?.tier === 'string' ? args.tier : null,
          profileId: typeof args?.profile_id === 'string' ? args.profile_id : null,
          draftOnly: args?.draft_only === true,
          forceSelect: false,
          originSessionId: exec?.agent?.id ?? null,
        });
      },
    },
    {
      name: 'fleet_panorama',
      description: '读取全局工作全貌（只读）：正在进行/等待确认的原生会话、各已接管工作区 .memory/NOW.md 摘要与待办、个人知识库（personalMemoryRepo，含助理记忆/成品/专家记忆）Git 未提交状态、项目脉搏及行动建议；可按需附带最近 Git 提交与 NOW.md 滞后信号。',
      parameters: {
        type: 'object',
        properties: {
          include_git_recent: { type: 'boolean', description: '可选：true=附带各已接管项目最近 3 条脱敏 Git 提交与 NOW.md 滞后信号（个人助理全局盘点推荐开启）' },
        },
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        return service.getPanorama({ includeGitRecent: args?.include_git_recent === true });
      },
    },
    {
      name: 'fleet_workspace_memory_read',
      description: [
        '按需只读下钻指定已接管工作区或个人助理（workspaceId="assistant"）的记忆文档、项目说明与 Git 近况摘要。',
        '传空 doc 列出 .memory/、episodes/、README 摘要、package.json 安全元信息与 docs/ 清单（即使未启用 .memory/ 也能列出）；',
        '传 "NOW.md" / "decisions.md" / "pitfalls.md" / "architecture.md" / ".memory/episodes/<file>.md" / "README.md" / "CLAUDE.md" / "AGENTS.md" / "package.json" / "docs/<file>.md" / "git-summary" 读取对应内容（严格拒绝未接管项目与路径穿越）。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          workspaceId: { type: 'string', description: '目标工作区 id、精确标题，或 "assistant"（读取个人助理记忆）' },
          doc: { type: 'string', description: '可选：文档名（NOW.md / decisions.md / README.md / CLAUDE.md / AGENTS.md / package.json / docs/<file>.md / .memory/episodes/<file>.md / git-summary 等）；省略则列出清单' },
          max_chars: { type: 'number', description: '可选：最大返回字节数（256..24000，默认 8192）' },
        },
        required: ['workspaceId'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        return service.readWorkspaceMemoryDoc({
          workspaceId: requireString(args, 'workspaceId', 200),
          doc: typeof args?.doc === 'string' ? args.doc : null,
          maxChars: typeof args?.max_chars === 'number' ? args.max_chars : 8192,
        });
      },
    },
    {
      name: 'fleet_recall',
      description: [
        '统一跨项目记忆与历史对话情景召回工具（自动脱敏且严格限定已接管工作区 + 个人助理 + 沙箱 + 专家 Bot）。',
        '① 传 query：一次跨所有已接管 .memory/、episodes/、README/docs、专家 Bot、个人助理记忆与授权历史对话做全文检索；',
        '② 传 sessionId：精读指定授权历史会话的纯净对话轮次与工具摘要（未接管项目报 403）；',
        '③ 传 mode:"bootstrap_digest"：聚合近 30 天各项目状态、决策与跨仓会话证据用于冷启动建档；',
        '④ 传 mode:"user_signals_since_cursor"：提取上次整理之后新增对话的用户原话与关注分布，用于增量更新个人记忆。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['search', 'read_session', 'bootstrap_digest', 'user_signals_since_cursor'],
            description: '可选：召回模式（省略时传 sessionId 自动为 read_session，传 query 自动为 search）',
          },
          query: { type: 'string', description: 'mode="search" 时的检索词（支持中英文混合关键词）' },
          sessionId: { type: 'string', description: 'mode="read_session" 时要精读的历史会话 ID' },
          scopes: {
            type: 'array',
            items: { type: 'string', enum: ['assistant', 'memory', 'episodes', 'docs', 'bots', 'sessions'] },
            description: '可选：按来源范围过滤（默认全源混排）',
          },
          workspaceId: { type: 'string', description: '可选：限定单个工作区 id、"assistant" 或 "sandbox"' },
          days: { type: 'number', description: '可选：限定最近 N 天内更新的内容（建档默认 30）' },
          limit: { type: 'number', description: '可选：返回最大条数（1..25，默认 10）' },
          around_seq: { type: 'number', description: '可选：read_session 时围绕特定事件 seq 居中截取窗口' },
          max_turns: { type: 'number', description: '可选：read_session 时最多返回的消息条数（默认 16）' },
          max_chars: { type: 'number', description: '可选：read_session 时最大返回字符数（默认 12000）' },
          advance_cursor: { type: 'boolean', description: '可选：在 bootstrap_digest 或 user_signals_since_cursor 完成后顺便更新上次整理进度' },
        },
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args, exec) {
        return service.recallAssistantMemory({
          mode: typeof args?.mode === 'string' ? args.mode : null,
          query: typeof args?.query === 'string' ? args.query : null,
          sessionId: typeof args?.sessionId === 'string' ? args.sessionId : null,
          scopes: Array.isArray(args?.scopes) ? args.scopes : null,
          workspaceId: typeof args?.workspaceId === 'string' ? args.workspaceId : null,
          days: typeof args?.days === 'number' ? args.days : null,
          limit: typeof args?.limit === 'number' ? args.limit : 10,
          aroundSeq: typeof args?.around_seq === 'number' ? args.around_seq : null,
          maxTurns: typeof args?.max_turns === 'number' ? args.max_turns : 16,
          maxChars: typeof args?.max_chars === 'number' ? args.max_chars : 12000,
          advanceCursor: args?.advance_cursor === true,
          callerSessionId: exec?.agent?.id ?? null,
        });
      },
    },
    {
      name: 'fleet_assistant_memory_read',
      description: [
        '按需读取个人助理 4 层记忆（自动脱敏并过滤已遗忘记录，严禁读取 scratch/）。',
        '省略 doc 返回分层总览与第 3 层知识地图目录（people/topics/artifacts 仅返回标题与摘要）；',
        '传 doc（如 "core.md"、"active.md"、"people/alice.md"、"topics/homelab.md"、"artifacts/index.md"、"evidence/2026-12.md"）读取正文。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          layer: {
            type: 'string',
            enum: ['overview', 'core', 'active', 'people', 'topics', 'artifacts', 'evidence'],
            description: '可选：按层过滤返回范围（默认 overview）',
          },
          doc: { type: 'string', description: '可选：.memory/ 内的相对文档路径' },
          include_expired: { type: 'boolean', description: '可选：是否包含已过有效期的知识条目（默认 false）' },
          max_chars: { type: 'number', description: '可选：最大返回字符数（256..24000，默认 8192）' },
        },
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        return service.readAssistantMemory({
          layer: typeof args?.layer === 'string' ? args.layer : 'overview',
          doc: typeof args?.doc === 'string' ? args.doc : null,
          includeExpired: args?.include_expired === true,
          maxChars: typeof args?.max_chars === 'number' ? args.max_chars : 8192,
        });
      },
    },
    {
      name: 'fleet_assistant_memory_write',
      description: [
        '原子更新个人助理 4 层记忆并自动追加第 4 层证据记录（拒绝密钥与路径穿越；修改 core.md 的 principles 底线必须 user_confirmed:true）。',
        'action: upsert_core / upsert_active / complete_active / upsert_knowledge / save_artifact / supersede / append_evidence。',
        '生成正式方案、调研报告或对比文档时优先用 save_artifact 落盘至 artifacts/ 并自动登记成品目录。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['upsert_core', 'upsert_active', 'complete_active', 'upsert_knowledge', 'save_artifact', 'supersede', 'append_evidence'],
            description: '写入动作',
          },
          section: { type: 'string', enum: ['profile', 'habits', 'principles'], description: 'upsert_core 或 supersede(core.md) 目标段落' },
          entry_id: { type: 'string', description: '可选：目标事项 id（如 act-20261224-a1b2）或关联事项 id' },
          title: { type: 'string', description: '可选：事项、知识条目或成品名称' },
          content: { type: 'string', description: '可选：记录或成品正文' },
          status: { type: 'string', enum: ['active', 'waiting', 'delegated', 'paused'], description: '可选：active.md 事项状态' },
          due: { type: 'string', description: '可选：YYYY-MM-DD 截止日期' },
          expires_at: { type: 'string', description: '可选：YYYY-MM-DD 知识有效期' },
          owner: { type: 'string', description: '可选：等待对象或委托负责人' },
          project: { type: 'string', description: '可选：关联项目名称或 id' },
          category: { type: 'string', enum: ['people', 'topics', 'artifacts'], description: 'upsert_knowledge 分类' },
          slug: { type: 'string', description: '可选：知识文件或成品短名（不含 .md）' },
          summary: { type: 'string', description: '可选：一句话摘要（用于新窗口极简目录）' },
          artifact_path: { type: 'string', description: '可选：成品路径或自定义文件名' },
          replace_body: { type: 'boolean', description: '可选：upsert_knowledge 更新已有卡片时 true=替换正文而非追加' },
          doc: { type: 'string', description: '可选：supersede 目标文档路径' },
          confidence: { type: 'string', enum: ['fact', 'observation', 'hypothesis'], description: '可信度：事实/观察/推测（默认 fact）' },
          source: { type: 'string', description: '可选：信息来源' },
          supersedes_id: { type: 'string', description: '可选：被取代的旧条目 id' },
          supersedes_text: { type: 'string', description: '可选：被取代的旧条目关键词' },
          reason: { type: 'string', description: '可选：完成、取消或取代原因' },
          outcome: { type: 'string', enum: ['completed', 'cancelled'], description: 'complete_active 结果类型（默认 completed）' },
          user_confirmed: { type: 'boolean', description: '修改核心原则与底线时必须经用户明确确认并传 true' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        return service.writeAssistantMemory({
          action: requireString(args, 'action', 48),
          section: typeof args?.section === 'string' ? args.section : null,
          entryId: typeof args?.entry_id === 'string' ? args.entry_id : null,
          title: typeof args?.title === 'string' ? args.title : '',
          content: typeof args?.content === 'string' ? args.content : '',
          status: typeof args?.status === 'string' ? args.status : 'active',
          due: typeof args?.due === 'string' ? args.due : null,
          expiresAt: typeof args?.expires_at === 'string' ? args.expires_at : null,
          owner: typeof args?.owner === 'string' ? args.owner : null,
          project: typeof args?.project === 'string' ? args.project : null,
          category: typeof args?.category === 'string' ? args.category : null,
          slug: typeof args?.slug === 'string' ? args.slug : null,
          summary: typeof args?.summary === 'string' ? args.summary : '',
          artifactPath: typeof args?.artifact_path === 'string' ? args.artifact_path : null,
          replaceBody: args?.replace_body === true,
          doc: typeof args?.doc === 'string' ? args.doc : null,
          confidence: typeof args?.confidence === 'string' ? args.confidence : 'fact',
          source: typeof args?.source === 'string' ? args.source : null,
          supersedesId: typeof args?.supersedes_id === 'string' ? args.supersedes_id : null,
          supersedesText: typeof args?.supersedes_text === 'string' ? args.supersedes_text : null,
          reason: typeof args?.reason === 'string' ? args.reason : null,
          outcome: typeof args?.outcome === 'string' ? args.outcome : 'completed',
          userConfirmed: args?.user_confirmed === true,
          callerRole: 'assistant',
        });
      },
    },
    {
      name: 'fleet_delegate_readonly',
      description: [
        '向指定已接管业务项目发起一次性只读调研/排查委托（不切出当前个人助理会话，严禁修改业务仓文件或执行终端命令）。',
        '适合需要深入某项目源码核实实现、查风险或盘点架构但暂不改代码的场景；若需修改代码，请改用 fleet_jump。',
        'mode="sync"（默认）直接等待脱敏调研结论返回当前对话；mode="async" 后台执行完毕后自动落盘成品到 artifacts/ 并更新 active.md 事项。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          workspaceId: { type: 'string', description: '目标已接管项目工作区 id 或名称' },
          task: { type: 'string', description: '具体明确的只读调研或代码排查任务' },
          mode: { type: 'string', enum: ['sync', 'async'], description: '可选：sync（默认，当场返回）或 async（后台跑完自动回收成品与事项）' },
          active_entry_id: { type: 'string', description: '可选：关联的 active.md 事项 id' },
          save_artifact: { type: 'boolean', description: '可选：是否将调研报告自动保存为成品（async 默认 true，sync 默认 false）' },
          timeout_ms: { type: 'number', description: '可选：超时毫秒数（15000..300000，默认 120000）' },
        },
        required: ['workspaceId', 'task'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args, exec) {
        return service.delegateReadonlyTask({
          workspaceId: requireString(args, 'workspaceId', 200),
          task: requireString(args, 'task', 2000),
          mode: typeof args?.mode === 'string' ? args.mode : 'sync',
          activeEntryId: typeof args?.active_entry_id === 'string' ? args.active_entry_id : null,
          saveArtifact: typeof args?.save_artifact === 'boolean' ? args.save_artifact : null,
          timeoutMs: typeof args?.timeout_ms === 'number' ? args.timeout_ms : undefined,
          parentAgent: exec?.agent ?? null,
          callerSignal: exec?.signal ?? null,
        });
      },
    },
    {
      name: 'fleet_assistant_memory_forget',
      description: [
        '全链路彻底遗忘个人助理记录（文件 + 运行态 + SQLite 索引 + 历史对话召回拦截）。',
        '先传 dry_run: true 预览受影响文件与条数并向用户确认，确认后再传 user_confirmed: true 执行；审计日志绝不复述被遗忘内容。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          entry_id: { type: 'string', description: '可选：按条目 id 遗忘' },
          doc: { type: 'string', description: '可选：删除整个第 3 层知识文档（仅限 people/ topics/ artifacts/）' },
          query: { type: 'string', description: '可选：按关键词清理并阻止历史对话再次召回' },
          session_id: { type: 'string', description: '可选：屏蔽指定历史会话不被召回' },
          block_recall: { type: 'boolean', description: '可选：是否写入拦截标记防止历史对话回流（默认 true）' },
          dry_run: { type: 'boolean', description: '可选：true=仅预览影响范围，不改盘' },
          user_confirmed: { type: 'boolean', description: '不可逆删除操作，必须经用户明确确认并传 true' },
        },
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        return service.forgetAssistantMemory({
          entryId: typeof args?.entry_id === 'string' ? args.entry_id : null,
          doc: typeof args?.doc === 'string' ? args.doc : null,
          query: typeof args?.query === 'string' ? args.query : null,
          sessionId: typeof args?.session_id === 'string' ? args.session_id : null,
          blockRecall: args?.block_recall !== false,
          dryRun: args?.dry_run === true,
          userConfirmed: args?.user_confirmed === true,
        });
      },
    },
    {
      name: 'fleet_workspaces',
      description: '列出全部工作区：名称、路径、是否接管、是否开启 .memory/ 记忆、项目 Bot 名与路由名片。只读。',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute() {
        const workspaces = await service.listDiscoveredWorkspaces();
        return {
          ok: true,
          workspaces: workspaces.map((w) => ({
            id: w.id,
            title: w.title,
            path: w.path,
            extraDirs: Array.isArray(w.extraDirs) ? w.extraDirs : [],
            adopted: w.adopted,
            memoryEnabled: Boolean(w.memoryEnabled),
            memoryDocCount: w.memoryDocCount ?? 0,
            routingProfile: w.routingProfile ?? '',
            projectBotId: w.projectBotId,
            source: w.source,
          })),
        };
      },
    },
    {
      name: 'fleet_workspace_adopt',
      description: [
        '接管或取消接管一个工作区（完全零侵入）。',
        '接管只授权脉搏观测与自动提取 README 路由名片，绝不修改目标项目的 AGENTS.md 或创建 .memory/ 文件；',
        '若需启用 .memory/ 记忆请另调 fleet_workspace_memory_init。任意会话均可调用。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          workspaceId: { type: 'string', description: '工作区 id 或工作区名称（可由 fleet_workspaces 查得）' },
          adopt: { type: 'boolean', description: 'true=接管（默认），false=取消接管' },
          preview: { type: 'boolean', description: '可选：true=预览记忆开启计划（兼容保留）' },
          user_confirmed: { type: 'boolean', description: '可选：仅在显式 init_memory:true 合并已有 AGENTS.md 时传 true' },
          init_memory: { type: 'boolean', description: '可选：默认 false（零侵入）；传 true 时顺便启用 .memory/ 记忆' },
        },
        required: ['workspaceId'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        const workspaceId = requireString(args, 'workspaceId', 200);
        const adopt = args?.adopt !== false;
        const discovered = await service.listDiscoveredWorkspaces();
        let target = discovered.find((w) => w.id === workspaceId);
        if (!target) {
          const byTitle = discovered.filter((w) => (w.title || '') === workspaceId);
          if (byTitle.length === 1) target = byTitle[0];
          else if (byTitle.length > 1) {
            return { ok: false, code: 'WORKSPACE_NOT_FOUND', message: `工作区名称「${workspaceId}」命中多个项目，请让用户选择后改用工作区 id。` };
          }
        }
        if (!target) {
          return { ok: false, code: 'WORKSPACE_NOT_FOUND', message: `没有找到工作区「${workspaceId}」。可先用 fleet_workspaces 查看候选。` };
        }
        if (adopt && args?.preview === true) {
          return service.previewAdoptWorkspace({ workspaceId: target.id });
        }
        const result = adopt
          ? await service.adoptWorkspace({
            workspaceId: target.id,
            userConfirmed: args?.user_confirmed === true,
            initWorkspaceMemory: args?.init_memory === true,
          })
          : await service.unadoptWorkspace({ workspaceId: target.id });
        return {
          ...result,
          workspaceName: target.title || target.id,
          message: adopt
            ? (result.pendingAgentsMergeConfirm
              ? `已接管「${target.title || target.id}」，但检测到目标目录已有 AGENTS.md，未自动修改；请向用户确认是否合并指针后用 fleet_workspace_memory_init（user_confirmed:true）执行。`
              : `已接管「${target.title || target.id}」（未改动项目文件${result.routingProfile ? `，已提取名片：${result.routingProfile}` : ''}）${result.projectBotId ? `，项目 Bot @${result.projectBotId}` : ''}。`)
            : `已取消接管「${target.title || target.id}」。`,
        };
      },
    },
    {
      name: 'fleet_workspace_memory_init',
      description: [
        '按需为一个工作区开启 .memory/ 项目记忆（仅落 .memory/PROTOCOL.md 与可选 2 行 AGENTS.md 极薄指针，不预铺空壳，备份外置至控制目录）。',
        'preview:true 先扫描预览；已有 AGENTS.md 且选 pointer 时须经用户确认传 user_confirmed:true；scan_project:true 可顺便发起扫描建档。任意会话均可调用。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          workspaceId: { type: 'string', description: '工作区 id 或工作区名称' },
          preview: { type: 'boolean', description: 'true=仅扫描已有 AGENTS.md / .memory/ 状态并返回预览，不写盘' },
          agents_mode: { type: 'string', description: 'pointer（默认，文末加 2 行极薄指针）| none（完全不改 AGENTS.md）' },
          scan_project: { type: 'boolean', description: '可选：true=开启后顺便拉起扫描任务生成初始 NOW.md / architecture.md' },
          user_confirmed: { type: 'boolean', description: '已有 AGENTS.md 且选 pointer 模式时传 true 确认追加 2 行指针' },
        },
        required: ['workspaceId'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        const workspaceId = requireString(args, 'workspaceId', 200);
        const discovered = await service.listDiscoveredWorkspaces();
        let target = discovered.find((w) => w.id === workspaceId);
        if (!target) {
          const byTitle = discovered.filter((w) => (w.title || '') === workspaceId);
          if (byTitle.length === 1) target = byTitle[0];
          else if (byTitle.length > 1) {
            return { ok: false, code: 'WORKSPACE_NOT_FOUND', message: `工作区名称「${workspaceId}」命中多个项目，请改用工作区 id。` };
          }
        }
        if (!target) {
          return { ok: false, code: 'WORKSPACE_NOT_FOUND', message: `没有找到工作区「${workspaceId}」。` };
        }
        if (args?.preview === true) {
          return service.previewInitWorkspaceMemory({ workspaceId: target.id });
        }
        return service.initWorkspaceMemory({
          workspaceId: target.id,
          agentsMode: typeof args?.agents_mode === 'string' ? args.agents_mode : 'pointer',
          scanProject: args?.scan_project === true,
          userConfirmed: args?.user_confirmed === true,
        });
      },
    },
    {
      name: 'fleet_workspace_profile_refresh',
      description: '刷新工作区的项目路由名片（主控台据此识别项目归属）：不传 description 时自动从 README.md / package.json 提取；传 description 时手动更新并立即刷新路由名录。任意会话均可调用。',
      parameters: {
        type: 'object',
        properties: {
          workspaceId: { type: 'string', description: '工作区 id 或工作区名称' },
          description: { type: 'string', description: '可选：自定义的一句话项目定位与关键词（≤120 字）' },
        },
        required: ['workspaceId'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        const workspaceId = requireString(args, 'workspaceId', 200);
        const discovered = await service.listDiscoveredWorkspaces();
        let target = discovered.find((w) => w.id === workspaceId);
        if (!target) {
          const byTitle = discovered.filter((w) => (w.title || '') === workspaceId);
          if (byTitle.length === 1) target = byTitle[0];
          else if (byTitle.length > 1) {
            return { ok: false, code: 'WORKSPACE_NOT_FOUND', message: `工作区名称「${workspaceId}」命中多个项目，请改用工作区 id。` };
          }
        }
        if (!target) {
          return { ok: false, code: 'WORKSPACE_NOT_FOUND', message: `没有找到工作区「${workspaceId}」。` };
        }
        return service.refreshWorkspaceProfile({
          workspaceId: target.id,
          description: typeof args?.description === 'string' ? args.description : null,
        });
      },
    },
    {
      name: 'fleet_bots',
      description: '列出 Fleet Bot：名称、类型（project=项目 Bot / expert=专家 Bot）、职责。可用 workspaceId 过滤。只读。',
      parameters: {
        type: 'object',
        properties: {
          workspaceId: { type: 'string', description: '可选：按所属工作区过滤' },
        },
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        const result = await service.listFleetBots();
        const bots = (result.bots ?? [])
          .filter((b) => (args?.workspaceId ? b.workspaceId === args.workspaceId : true))
          .map((b) => ({
            id: b.id,
            name: b.name,
            kind: b.kind,
            workspaceId: b.workspaceId,
            description: b.description,
          }));
        return { ok: true, bots };
      },
    },
    {
      name: 'fleet_bot_read',
      description: [
        '按需只读查阅某个 Fleet Bot 的 L0 索引地图或目录内指定文档（支持项目 Bot 与专家 Bot）。',
        '不传 doc 时返回 L0 轻指针与文档清单（不灌正文）；传入 doc（如 ".memory/architecture.md" 或 "style-guide.md"）时精准读取该文件正文。',
      ].join(''),
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: 'Bot id（可通过 fleet_bots 或上下文中的 L0 指针获得）' },
          doc: { type: 'string', description: '可选：目录内相对文件路径，省略则返回 L0 索引与文档清单' },
          maxChars: { type: 'number', description: '可选：最大返回字节数（256–16384，默认 8192）' },
        },
        required: ['botId'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        return service.readFleetBotDoc({
          botId: requireString(args, 'botId', 64),
          doc: typeof args?.doc === 'string' && args.doc.trim() ? args.doc.trim() : null,
          maxChars: typeof args?.maxChars === 'number' ? args.maxChars : 8192,
        });
      },
    },
    {
      name: 'fleet_memory',
      description: [
        '读取 Fleet Bot 的长期记忆。botId 与 workspaceId 二选一；kind 过滤（rule=规则/profile=画像/experience=经验/belief=信念）；',
        'query 做本地全文检索，命中会刷新使用时间。查无结果会明确返回「没有找到相关记忆」——不要编造记忆。',
      ].join(''),
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: 'Bot id（fleet_bots 返回的 id）' },
          workspaceId: { type: 'string', description: '可选：按工作区项目 Bot 查询' },
          kind: { type: 'string', description: '可选：rule / profile / experience / belief' },
          query: { type: 'string', description: '可选：检索关键词' },
        },
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        return service.searchFleetMemory({
          botId: args?.botId,
          workspaceId: args?.workspace_id ?? args?.workspaceId,
          kind: args?.kind,
          query: args?.query,
        });
      },
    },
    {
      name: 'fleet_memory_teach',
      description: [
        '把一条值得长期记住的内容教给某个 Bot。任何会话均可调用，并按主场/客场分级写回：',
        '在 Bot 专属会话（主场）中，profile/experience 直接写入，rule/belief 传 user_confirmed:true 时直接写入；',
        '在其他任意会话（客场，包括主对话/沙箱/项目会话）中采用保守写回：一律生成待确认记忆提案，经用户确认后再调 fleet_memory_patch_confirm 生效。',
      ].join(''),
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: 'Bot id' },
          kind: { type: 'string', description: 'rule / profile / experience / belief' },
          content: { type: 'string', description: '记忆内容（一句话，不超过 500 字符）' },
          ref: { type: 'string', description: '可选：来源引用' },
          user_confirmed: {
            type: 'boolean',
            description: '可选：仅在 Bot 专属会话且为用户亲口明确要求记住 rule/belief 时直接生效（跨会话一律走待确认提案）',
          },
        },
        required: ['botId', 'kind', 'content'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args, exec) {
        const botId = requireString(args, 'botId', 64);
        const isSelf = await isBotSelfSession(service, exec, botId);
        return service.teachFleetMemory({
          botId,
          kind: requireString(args, 'kind', 16),
          content: requireString(args, 'content', 500),
          ref: typeof args?.ref === 'string' ? args.ref : null,
          userConfirmed: args?.user_confirmed === true,
          forceProposal: !isSelf,
        });
      },
    },
    {
      name: 'fleet_memory_forget',
      description: '忘掉某个 Bot 的一条记忆（软撤回标记，可在面板恢复）。任意会话均可调用。',
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: 'Bot id' },
          entryId: { type: 'string', description: '记忆条目 id（fleet_memory 返回的 entryId）' },
        },
        required: ['botId', 'entryId'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        return service.forgetFleetMemory({
          botId: requireString(args, 'botId', 64),
          entryId: requireString(args, 'entryId', 96),
        });
      },
    },
    {
      name: 'fleet_bot_create',
      description: '一句话创建跨项目专家 Bot（生成确认提案后用 ask_user_question 确认，再调 fleet_bot_confirm 生效）。任何会话均可调用，但必须先经用户确认后才可调用 fleet_bot_confirm 生效。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Bot 名称（如「部署助手」）' },
          description: { type: 'string', description: '什么时候调用它（一句话）' },
          instructions: { type: 'string', description: '职责说明（Markdown，可含操作要点）' },
          initialRules: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：要记住的规则（最多 8 条）',
          },
          capabilities: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：可执行动作声明',
          },
        },
        required: ['name'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        return service.proposeBotCreation({
          name: requireString(args, 'name', 64),
          description: typeof args?.description === 'string' ? args.description : '',
          instructions: typeof args?.instructions === 'string' ? args.instructions.slice(0, 8000) : '',
          initialRules: Array.isArray(args?.initialRules) ? args.initialRules : [],
          capabilities: Array.isArray(args?.capabilities) ? args.capabilities : [],
        });
      },
    },
    {
      name: 'fleet_bot_confirm',
      description: '确认生效一个建 Bot 提案（传 proposal_id）。任何会话均可调用，但必须在用户明确确认后才可调用。',
      parameters: {
        type: 'object',
        properties: {
          proposal_id: { type: 'string', description: 'fleet_bot_create 返回的 proposalId' },
        },
        required: ['proposal_id'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        return service.confirmBotCreation({
          proposalId: requireString(args, 'proposal_id', 96),
          userConfirmed: true,
        });
      },
    },
    {
      name: 'fleet_bot_reject',
      description: '拒绝或撤回一个建 Bot 提案（传 proposal_id）。任何会话均可调用。',
      parameters: {
        type: 'object',
        properties: {
          proposal_id: { type: 'string', description: '待拒绝的建 Bot 提案 proposalId' },
        },
        required: ['proposal_id'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        return service.rejectBotCreation({
          proposalId: requireString(args, 'proposal_id', 96),
        });
      },
    },
    {
      name: 'fleet_memory_patch_confirm',
      description: '用户确认某条待确认记忆提案后生效（botId + patch_id）。任何会话均可调用，但必须在用户明确确认后才可调用。',
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: 'Bot id' },
          patch_id: { type: 'string', description: '待确认记忆提案 patchId' },
        },
        required: ['botId', 'patch_id'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        const botId = requireString(args, 'botId', 64);
        return service.applyFleetMemoryPatch({
          botId,
          patchId: requireString(args, 'patch_id', 96),
          userConfirmed: true,
        });
      },
    },
    {
      name: 'fleet_memory_patch_reject',
      description: '拒绝或关闭一条待确认记忆提案（botId + patch_id）。任意会话均可调用。',
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: 'Bot id' },
          patch_id: { type: 'string', description: '待拒绝记忆提案 patchId' },
        },
        required: ['botId', 'patch_id'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        const botId = requireString(args, 'botId', 64);
        return service.rejectFleetMemoryPatch({
          botId,
          patchId: requireString(args, 'patch_id', 96),
        });
      },
    },
    {
      name: 'fleet_memory_dream',
      description: [
        '语义化整理记忆。支持工作区 .memory/ 整理（workspaceId，任意会话可调）与专家 Bot 整理（botId）：',
        '工作区模式区分现状 Upsert（NOW.md/architecture.md/pitfalls.md）与 timeline.md 只追加，可选 episode 双段式冷原片与 commitMemory:true 单独提交 chore(memory)；',
        'Bot 模式下，任意会话均可调 proposals 提交待确认提案，仅 Bot 专属会话可直接执行 upserts/archive_docs 改写其知识目录。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: '专家 Bot id（与 workspaceId 二选一）' },
          workspaceId: { type: 'string', description: '工作区 id（整理工作区 .memory/ 时传）' },
          summary: { type: 'string', description: '工作区整理摘要（用作 chore(memory) commit 消息）' },
          timelineNote: { type: 'string', description: '追加到 .memory/timeline.md 的一条里程碑记录（只追加不删旧）' },
          upserts: {
            type: 'object',
            description: '现状类文件原地更新映射（键为 NOW.md / architecture.md / pitfalls.md / decisions.md）',
            additionalProperties: { type: 'string' },
          },
          episode: {
            type: 'object',
            description: '可选（仅 workspaceId 模式）：将高价值讨论/决策归档为 .memory/episodes/YYYY-MM-DD-<slug>.md 双段式原片并自动在 timeline.md 挂链接',
            properties: {
              slug: { type: 'string', description: '简短主题文件名（不含日期与 .md）' },
              title: { type: 'string', description: '一行主题标题' },
              content: { type: 'string', description: '双段式完整正文（上半段专题结论 + 下半段原始指令与核心回答）' },
            },
            required: ['content'],
            additionalProperties: false,
          },
          commitMemory: { type: 'boolean', description: '仅 workspaceId 模式：是否仅暂存 AGENTS.md 与 .memory/ 提交独立的 chore(memory) commit' },
          archive_docs: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：需移入 archive/ 归档的过时文档文件名列表',
          },
          allow_secrets: {
            type: 'boolean',
            description: '可选：仅知识目录正文生效，经用户明确确认保留内网/个人笔记凭证时传 true',
          },
          proposals: {
            type: 'array',
            description: '可选（botId 模式）：语义整理提案数组',
            items: {
              type: 'object',
              properties: {
                action: { type: 'string', description: 'add / conflict / demote / dormant' },
                kind: { type: 'string', description: 'action=add 时：rule / profile / experience / belief' },
                content: { type: 'string', description: 'action=add 时：合并或新归纳后的内容' },
                supersedeIds: { type: 'array', items: { type: 'string' } },
                entryIdA: { type: 'string' },
                entryIdB: { type: 'string' },
                entryId: { type: 'string' },
                importance: { type: 'number' },
                note: { type: 'string' },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args, exec) {
        const workspaceId = typeof args?.workspaceId === 'string' && args.workspaceId.trim() ? args.workspaceId.trim() : undefined;
        if (workspaceId) {
          return service.dreamWorkspace({
            workspaceId,
            summary: typeof args?.summary === 'string' && args.summary.trim() ? args.summary.trim() : 'consolidate session memory',
            upserts: args?.upserts && typeof args.upserts === 'object' ? args.upserts : {},
            timelineNote: typeof args?.timelineNote === 'string' && args.timelineNote.trim() ? args.timelineNote.trim() : null,
            episode: args?.episode && typeof args.episode === 'object' ? args.episode : null,
            commitMemory: args?.commitMemory === true,
          });
        }
        const botId = requireString(args, 'botId', 64);
        const isSelf = await isBotSelfSession(service, exec, botId);
        const hasLayeredUpdates = (args?.upserts && typeof args.upserts === 'object' && Object.keys(args.upserts).length > 0)
          || (typeof args?.timelineNote === 'string' && args.timelineNote.trim().length > 0)
          || (args?.episode && typeof args.episode === 'object');
        const hasArchiveDocs = Array.isArray(args?.archive_docs) && args.archive_docs.length > 0;
        if (!isSelf && (hasLayeredUpdates || hasArchiveDocs)) {
          return {
            ok: false,
            code: 'CONSERVATIVE_WRITE_REQUIRED',
            message: '跨会话整理 Bot 记忆采用保守写回：请使用 fleet_memory_teach 或 fleet_memory_dream(proposals) 提交待确认记忆提案，经用户确认后再调 fleet_memory_patch_confirm 生效；若需直接改写该 Bot 知识目录文档，请在该 Bot 专属会话中操作。',
          };
        }
        if (hasLayeredUpdates || hasArchiveDocs) {
          return service.dreamExpertBot({
            botId,
            summary: typeof args?.summary === 'string' && args.summary.trim() ? args.summary.trim() : 'consolidate expert memory',
            upserts: args?.upserts && typeof args.upserts === 'object' ? args.upserts : {},
            archiveDocs: Array.isArray(args?.archive_docs) ? args.archive_docs : [],
            timelineNote: typeof args?.timelineNote === 'string' && args.timelineNote.trim() ? args.timelineNote.trim() : null,
            episode: args?.episode && typeof args.episode === 'object' ? args.episode : null,
            allowSecrets: args?.allow_secrets === true,
          });
        }
        return service.proposeSemanticDream({
          botId,
          proposals: Array.isArray(args?.proposals) ? args.proposals : null,
        });
      },
    },
    {
      name: 'fleet_bot_ingest_doc',
      description: '把零散专题文档收编复制到专家 Bot 自己的知识目录并登记进 AGENTS.md（任意会话均可调用；默认保留原文件，遇 SECRET_WARNING 时先询问再决定 allow_secrets，删原文件需 user_confirmed:true）。',
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: '目标专家 Bot id' },
          source_path: { type: 'string', description: '待收编的源文档绝对路径' },
          target_name: { type: 'string', description: '可选：落入 Bot 目录后的新文件名' },
          allow_secrets: { type: 'boolean', description: '可选：收到 SECRET_WARNING 并经用户确认保留个人凭证时传 true' },
          source_action: { type: 'string', description: '原文件处理：keep（默认）/ trash / delete' },
          user_confirmed: { type: 'boolean', description: '执行 trash/delete 移除原文件时必须经用户明确确认并传 true' },
        },
        required: ['botId', 'source_path'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        const botId = requireString(args, 'botId', 64);
        return service.ingestBotDoc({
          botId,
          sourcePath: requireString(args, 'source_path', 1024),
          targetName: typeof args?.target_name === 'string' && args.target_name.trim() ? args.target_name.trim() : null,
          allowSecrets: args?.allow_secrets === true,
          sourceAction: typeof args?.source_action === 'string' ? args.source_action : 'keep',
          userConfirmed: args?.user_confirmed === true,
        });
      },
    },
    {
      name: 'fleet_pulse',
      description: '查看所有已接管项目工作区的实时脉搏事实：Git 未提交改动数（dirtyCount）、最后提交时间、活跃会话数。只读。',
      parameters: {
        type: 'object',
        properties: {
          refresh: { type: 'boolean', description: '可选：是否立即重新采集（默认 true）' },
        },
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        const shouldRefresh = args?.refresh !== false;
        let result = shouldRefresh ? await service.pulseRefresh() : await service.pulseSnapshot();
        if (!result?.snapshot && !shouldRefresh) {
          result = await service.pulseRefresh();
        }
        const discovered = await service.listDiscoveredWorkspaces();
        const nameMap = new Map(discovered.map((w) => [w.id, w.title || w.id]));
        return {
          ok: true,
          capturedAt: result?.snapshot?.capturedAt ?? null,
          workspaces: (result?.snapshot?.workspaces ?? []).map((w) => ({
            ...w,
            workspaceName: nameMap.get(w.workspaceId) ?? w.workspaceId,
          })),
        };
      },
    },
  ];
}

function renderJson(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2).slice(0, 16 * 1024) }];
}

export function registerTools(ctx, service) {
  const definitions = buildToolDefinitions(service);
  for (const definition of definitions) {
    ctx.effect(() => ctx.tools.register(definition));
  }
  return definitions;
}
