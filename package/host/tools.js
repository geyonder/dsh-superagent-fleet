// 模型工具（v0.3.0）：纯净跳转、全局态势与工作区/专家记忆管理（18 个高内聚工具）。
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

function guardRouterOnly(service, exec) {
  const callerId = exec?.agent?.id ?? null;
  return (async () => {
    if (!callerId) {
      return { ok: false, code: 'ROUTER_ONLY', message: '缺少调用会话标识，无法判定主对话身份。' };
    }
    const verdict = await service.isRouterSession(callerId);
    if (!verdict.ok) {
      return {
        ok: false,
        code: 'ROUTER_ONLY',
        message: `只有 Fleet 主对话（${verdict.controlRoot} 工作区里的会话）可以调用此操作。请在主对话里操作。`,
      };
    }
    return null;
  })();
}

function guardRouterOrSelfBot(service, exec, targetBotId) {
  return (async () => {
    const routerDenied = await guardRouterOnly(service, exec);
    if (!routerDenied) return null;
    if (typeof targetBotId !== 'string' || targetBotId === '') return routerDenied;
    const callerId = exec?.agent?.id ?? null;
    if (!callerId) return routerDenied;
    const self = await service.isBotSelfSession(callerId, targetBotId).catch(() => ({ ok: false }));
    if (self.ok) return null;
    return routerDenied;
  })();
}

export function buildToolDefinitions(service) {
  const objectOutput = { type: 'object', additionalProperties: true };
  return [
    {
      name: 'fleet_jump',
      description: [
        '干净跳转到目标工作区或统一沙箱（fleet-sandbox）开启原生会话并触发前端自动切过去。只能由 Fleet 主对话调用。',
        '绝不向目标会话灌注项目 Bot 的 .memory/ 或执行护栏，尊重目标工作区自身的 AGENTS.md。',
        '若用户只说「去某库」（未带具体任务），省略 text 或设 draft_only:true 直接打开空白输入框；',
        '无特定项目归属的临时提问传 use_sandbox:true；仅在需要跨项目专家协同时传 expert_bot_ids（严禁传项目 Bot）。',
        '若返回 mode:candidates，先向用户简短确认，再带 workspaceId 重新调用。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          workspaceId: { type: 'string', description: '可选：目标工作区 id 或名称（可用 fleet_workspaces 查得）' },
          text: { type: 'string', description: '可选：用户干净的原话或梳理后的开场诉求；省略则仅打开空白新会话' },
          use_sandbox: { type: 'boolean', description: '可选：无明确项目归属时传 true，跳入统一沙箱工作区 fleet-sandbox' },
          expert_bot_ids: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：仅限跨项目专家 Bot id 列表（kind=expert），严禁传入项目 Bot',
          },
          tier: {
            type: 'string',
            enum: ['fast', 'standard', 'deep'],
            description: '可选：模型档位（fast=快问/小改，standard=常规编码，deep=架构设计/调研推演/重构）',
          },
          draft_only: { type: 'boolean', description: '可选：true=仅带草稿跳到目标工作区输入框不立即发送' },
        },
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args, exec) {
        const denied = await guardRouterOnly(service, exec);
        if (denied) return denied;
        return service.launchSession({
          workspaceId: typeof args?.workspaceId === 'string' ? args.workspaceId : (typeof args?.workspace_id === 'string' ? args.workspace_id : null),
          text: typeof args?.text === 'string' ? args.text : '',
          useSandbox: args?.use_sandbox === true,
          expertBotIds: Array.isArray(args?.expert_bot_ids) ? args.expert_bot_ids : [],
          tier: typeof args?.tier === 'string' ? args.tier : null,
          draftOnly: args?.draft_only === true,
          forceSelect: false,
          originSessionId: exec?.agent?.id ?? null,
        });
      },
    },
    {
      name: 'fleet_panorama',
      description: '读取全局工作全貌（只读）：正在进行/等待确认的原生会话、各已接管工作区 .memory/NOW.md 摘要与待办、项目脉搏及行动建议。',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute() {
        const home = await service.panelHome();
        return {
          ok: true,
          activeSessions: home.activeSessions,
          projects: home.projects.map((p) => ({
            id: p.id,
            title: p.title,
            adopted: p.adopted,
            memoryEnabled: p.memoryEnabled,
            dirtyCount: p.pulse?.dirtyCount ?? null,
            nowDigest: p.nowDigest,
            latestSessionId: p.latestSessionId,
          })),
          suggestions: home.suggestions,
        };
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
        '若需启用 .memory/ 记忆请另调 fleet_workspace_memory_init。只能由 Fleet 主对话调用。',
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
      async execute(args, exec) {
        const denied = await guardRouterOnly(service, exec);
        if (denied) return denied;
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
        '按需为一个工作区开启 .memory/ 活记忆（仅落 .memory/PROTOCOL.md 与可选 2 行 AGENTS.md 极薄指针，不预铺空壳，备份外置至控制目录）。',
        'preview:true 先扫描预览；已有 AGENTS.md 且选 pointer 时须经用户确认传 user_confirmed:true；scan_project:true 可顺便发起扫描建档。只能由 Fleet 主对话调用。',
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
      async execute(args, exec) {
        const denied = await guardRouterOnly(service, exec);
        if (denied) return denied;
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
      description: '刷新工作区的项目路由名片（主控台据此识别项目归属）：不传 description 时自动从 README.md / package.json 提取；传 description 时手动更新并立即刷新路由名录。只能由 Fleet 主对话调用。',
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
      async execute(args, exec) {
        const denied = await guardRouterOnly(service, exec);
        if (denied) return denied;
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
        '把一条值得长期记住的内容教给某个 Bot。主对话可调用；专家 Bot 在自己的专属会话（cwd=bot 目录）里也可以教自己的记忆。',
        'kind 必须是 rule（它遵守的规则）/ profile（它对项目的了解）/ experience（它做过的事）/ belief（它的判断）。',
        'profile 与 experience 立即写入并回报「已记住，可撤回」；rule 与 belief 默认生成待确认提案，用户在面板确认后才生效。',
        '例外：仅当这条内容是用户在当前对话里亲口明确要求记住（非模型自己总结提炼）时，传 user_confirmed:true，rule/belief 直接生效。',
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
            description: '可选：仅当这条 rule/belief 是用户在当前对话里亲口明确要求记住时传 true',
          },
        },
        required: ['botId', 'kind', 'content'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args, exec) {
        const denied = await guardRouterOrSelfBot(service, exec, args?.botId);
        if (denied) return denied;
        return service.teachFleetMemory({
          botId: requireString(args, 'botId', 64),
          kind: requireString(args, 'kind', 16),
          content: requireString(args, 'content', 500),
          ref: typeof args?.ref === 'string' ? args.ref : null,
          userConfirmed: args?.user_confirmed === true,
        });
      },
    },
    {
      name: 'fleet_memory_forget',
      description: '忘掉某个 Bot 的一条记忆（撤回标记，可在面板恢复）。主对话可调用；专家 Bot 在自己的专属会话里也可以忘掉自己的记忆。',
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
      async execute(args, exec) {
        const denied = await guardRouterOrSelfBot(service, exec, args?.botId);
        if (denied) return denied;
        return service.forgetFleetMemory({
          botId: requireString(args, 'botId', 64),
          entryId: requireString(args, 'entryId', 96),
        });
      },
    },
    {
      name: 'fleet_bot_create',
      description: '一句话创建跨项目专家 Bot（生成确认提案后用 ask_user_question 确认，再调 fleet_bot_confirm 生效）。只能由 Fleet 主对话调用。',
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
      async execute(args, exec) {
        const denied = await guardRouterOnly(service, exec);
        if (denied) return denied;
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
      description: '确认生效一个建 Bot 提案（传 proposal_id）。只能由 Fleet 主对话调用。',
      parameters: {
        type: 'object',
        properties: {
          proposal_id: { type: 'string', description: 'fleet_bot_create 返回的 proposalId' },
        },
        required: ['proposal_id'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args, exec) {
        const denied = await guardRouterOnly(service, exec);
        if (denied) return denied;
        return service.confirmBotCreation({
          proposalId: requireString(args, 'proposal_id', 96),
          userConfirmed: true,
        });
      },
    },
    {
      name: 'fleet_bot_reject',
      description: '拒绝或撤回一个建 Bot 提案（传 proposal_id）。只能由 Fleet 主对话调用。',
      parameters: {
        type: 'object',
        properties: {
          proposal_id: { type: 'string', description: '待拒绝的建 Bot 提案 proposalId' },
        },
        required: ['proposal_id'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args, exec) {
        const denied = await guardRouterOnly(service, exec);
        if (denied) return denied;
        return service.rejectBotCreation({
          proposalId: requireString(args, 'proposal_id', 96),
        });
      },
    },
    {
      name: 'fleet_memory_patch_confirm',
      description: '用户确认某条待确认记忆提案后生效（botId + patch_id）。只能由 Fleet 主对话调用。',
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
      async execute(args, exec) {
        const denied = await guardRouterOnly(service, exec);
        if (denied) return denied;
        return service.applyFleetMemoryPatch({
          botId: requireString(args, 'botId', 64),
          patchId: requireString(args, 'patch_id', 96),
          userConfirmed: true,
        });
      },
    },
    {
      name: 'fleet_memory_patch_reject',
      description: '拒绝或关闭一条待确认记忆提案（botId + patch_id）。只能由 Fleet 主对话调用。',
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
      async execute(args, exec) {
        const denied = await guardRouterOnly(service, exec);
        if (denied) return denied;
        return service.rejectFleetMemoryPatch({
          botId: requireString(args, 'botId', 64),
          patchId: requireString(args, 'patch_id', 96),
        });
      },
    },
    {
      name: 'fleet_memory_dream',
      description: [
        '语义化整理记忆（Dreamer）。只能由 Fleet 主对话调用。支持工作区 .memory/ 整理（workspaceId）与专家 Bot 整理（botId）：',
        '区分现状 Upsert（NOW.md/architecture.md/pitfalls.md）与 timeline.md 只追加，可选 episode 双段式冷原片与 commitMemory:true 单独提交 chore(memory)。',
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
        const denied = await guardRouterOnly(service, exec);
        if (denied) return denied;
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
        const hasLayeredUpdates = (args?.upserts && typeof args.upserts === 'object' && Object.keys(args.upserts).length > 0)
          || (typeof args?.timelineNote === 'string' && args.timelineNote.trim().length > 0)
          || (args?.episode && typeof args.episode === 'object');
        if (hasLayeredUpdates || (Array.isArray(args?.archive_docs) && args.archive_docs.length > 0)) {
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
      description: '把零散专题文档收编复制到专家 Bot 自己的知识目录并登记进 AGENTS.md（遇 SECRET_WARNING 时先询问再决定 allow_secrets）。',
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
      async execute(args, exec) {
        const botId = requireString(args, 'botId', 64);
        const denied = await guardRouterOrSelfBot(service, exec, botId);
        if (denied) return denied;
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
