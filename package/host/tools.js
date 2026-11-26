// 模型工具（阶段 2）：只读查询与草稿创建。
// 契约来源：docs/MVP实现设计.md 第 2 节第 6 条、第 4 节阶段 2；
// docs/MVP开发蓝图.md 第 6.2 节（不向模型开放 routeCommit 等确认类写操作）。
// 零依赖：不导入 @deepseek-ai/dsh-tools，直接提供 register() 要求的
// JSON-schema 形状（defineTool 仅是参数规格转换器，见 P0 源码核验）。
// execute 收到的 args 未经 schema 校验，因此每个工具先手工校验必需参数；
// 业务校验仍由 service.js 重新执行。

import { FleetServiceError } from './service.js';

function requireString(args, key, max = 4096) {
  const value = args?.[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new FleetServiceError('INVALID_INPUT', `${key} is required and must be a non-empty string`);
  }
  if (value.length > max) throw new FleetServiceError('INVALID_INPUT', `${key} exceeds ${max} chars`);
  return value;
}

// ROUTER_ONLY 守卫（第二阶段 P2-3 / D-028；2026-11-19 按用户拍板放宽）：
// fleet_dispatch 与 fleet_finish 只有 Fleet 主对话可调用。主对话 = ①登记会话
// （settings.router.sessionId，老规则保留）或 ②cwd 在 Fleet 主目录下的会话
// （docs/archive/评审与实测-2026-11-19/2026-11-19-技术拆解-ROUTER守卫放宽.md）。两者都判不了或 sessions 不可用
// 时拒绝，不退化成放行（fail-closed）。已核验：ToolExecutionInput.agent 存在，
// Agent.id 即 SessionId（dsh-tools/lib/types/contracts.d.ts:36、dsh-agent/lib/types/types.d.ts:12-15）。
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
        message: `只有 Fleet 主对话（${verdict.controlRoot} 工作区里的会话）可以派发或结单。请在主对话里操作。`,
      };
    }
    return null;
  })();
}

// 主对话或 Bot 自会话守卫（2026-11-22 UX 全量优化模块一/二）：fleet_memory_teach /
// fleet_memory_forget 默认仅主对话；例外是专家 Bot 在自己的专属会话（cwd=bot 目录）里
// 操作自己的记忆（targetBotId 命中且 cwd 匹配）。判不了身份时拒绝（fail-closed 同上）。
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
      name: 'fleet_workspaces',
      description: '列出全部工作区：名称、路径、是否接管、是否开启 .memory/ 记忆、项目 Bot 名与路由名片。派发前用它定位工作区。只读。',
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
        '接管或取消接管一个工作区（主对话一句话直批，默认零侵入）。',
        '接管只授权任务派发、脉搏观测与自动提取 README 路由名片，绝不修改目标项目的 AGENTS.md 或创建 .memory/ 文件；',
        '用户同意后一步即可完成接管并继续派发。若需启用 .memory/ 记忆请另调 fleet_workspace_memory_init。只能由 Fleet 主对话调用。',
      ].join(''),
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
              : `已接管「${target.title || target.id}」（未改动项目文件${result.routingProfile ? `，已提取名片：${result.routingProfile}` : ''}）${result.projectBotId ? `，项目 Bot @${result.projectBotId}` : ''}。现在可以继续派发（fleet_dispatch）。`)
            : `已取消接管「${target.title || target.id}」。`,
        };
      },
    },
    {
      name: 'fleet_workspace_memory_init',
      description: [
        '按需为一个工作区开启 .memory/ 活记忆（仅落 .memory/PROTOCOL.md 与可选 2 行 AGENTS.md 极薄指针，不预铺空壳，备份外置至控制目录）。',
        'preview:true 先扫描预览；已有 AGENTS.md 且选 pointer 时须经用户确认传 user_confirmed:true；scan_project:true 可顺便派发轻量扫描建档。只能由 Fleet 主对话调用。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          workspaceId: { type: 'string', description: '工作区 id 或工作区名称' },
          preview: { type: 'boolean', description: 'true=仅扫描已有 AGENTS.md / .memory/ 状态并返回预览，不写盘' },
          agents_mode: { type: 'string', description: 'pointer（默认，文末加 2 行极薄指针）| none（完全不改 AGENTS.md）' },
          scan_project: { type: 'boolean', description: '可选：true=开启后顺便派发一次轻量调研扫描项目现状并生成初始 NOW.md / architecture.md' },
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
      description: '刷新工作区的项目路由名片（主对话据此识别项目归属）：不传 description 时自动从 README.md / package.json 提取；传 description 时手动更新并立即刷新路由名录。只能由 Fleet 主对话调用。',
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
      description: '列出 Fleet Bot：名称、类型（project=项目 Bot / expert=专家 Bot）、职责、记忆条数。可用 workspaceId 过滤。只读。',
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
        '返回 needsConfirmation:true 时，必须告诉用户「已生成待确认提案，请在 Fleet 面板确认」，不要说成「已记住」。',
      ].join(''),
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: 'Bot id' },
          kind: { type: 'string', description: 'rule / profile / experience / belief' },
          content: { type: 'string', description: '记忆内容（一句话，不超过 500 字符）' },
          ref: { type: 'string', description: '可选：来源引用（如任务号）' },
          user_confirmed: {
            type: 'boolean',
            description: '可选：仅当这条 rule/belief 是用户在当前对话里亲口明确要求记住（非模型自己总结提炼）时传 true，可直接生效并支持撤回；结单自动提炼或模型推断必须传 false 或省略。',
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
      description: [
        '忘掉某个 Bot 的一条记忆（撤回标记，可在面板恢复）。主对话可调用；专家 Bot 在自己的专属会话里也可以忘掉自己的记忆。',
        '调用前必须先用 fleet_memory 找到条目，并向用户复述内容确认是哪一条。',
      ].join(''),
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
      name: 'fleet_dispatch',
      description: [
        '把用户说的一件活派发给某个工作区的执行会话。只派发，不执行；派发后立刻返回，不要等任务完成。',
        '只能由 Fleet 主对话调用（其他会话调用会被拒绝）。',
        'kind 分流：execute=动手改文件/跑构建/部署（默认）；query=只读查询任务（查不到答案或要留下书面分析时用，答完结单自动归档）；reminder=提醒事项。',
        'text 用用户原话；不确定工作区时先调 fleet_workspaces，候选多于一个就先问用户。',
        'writeScopes（写入范围）：若用户已明确指定要修改的目录或文件、或你已知目标路径，传入；',
        '若用户只描述了现象（如「修一下登录页小毛刺」）且你不知道具体文件路径，不要盲猜路径追问用户，直接不传 writeScopes 派发——执行会话会先只读定位目标文件，再按护栏规则处理。',
        '含部署、发布、删除、对外发送的活照常派发：正文会自动要求执行会话先向用户确认。',
        '返回 WORKSPACE_BUSY 时：目标工作区已有任务在执行，把原话转告用户并问清楚下一步；绝不宣称派发成功。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '用户的原话（1-4000 字符）' },
          kind: { type: 'string', description: '任务类型：execute（默认）/ query（只读查询）/ reminder（提醒）' },
          remind_after_seconds: {
            type: 'integer',
            description: '仅 kind=reminder：多少秒后提醒（由用户话里的时间换算；不传=只记录不提醒，转告时须如实说明不会自动提醒）',
          },
          workspaceId: { type: 'string', description: '可选：目标工作区 id；缺省时只有一个已接管工作区才自动选择' },
          botIds: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：Fleet Bot id 列表；缺省用该工作区的项目 Bot',
          },
          ownerBotId: {
            type: 'string',
            description: '可选：多 Bot 任务的负责人 Bot id；缺省由项目 Bot 负责',
          },
          writeScopes: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：写入范围（相对路径 glob，如 src/login/**）。已知目标路径或用户明确指定时传；只描述现象且不知道路径时不传（执行会话先定位再按护栏处理）。只读任务不传',
          },
          lightweight: {
            type: 'boolean',
            description: '可选：仅 kind=execute 时有效。单步小修改（如改文案、调单个样式、修简单小毛刺）传 true，免生成 plan.md 与 specs 门禁，完成后自动归档；多步开发、新功能或架构变更传 false（默认）。',
          },
          use_sandbox: {
            type: 'boolean',
            description: '可选：无明确工作区归属的重任务传 true，将任务落入统一可复用沙箱工作区。',
          },
        },
        required: ['text'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args, exec) {
        const denied = await guardRouterOnly(service, exec);
        if (denied) return denied;
        const result = await service.dispatchFromRouter({
          text: requireString(args, 'text', 4000),
          kind: typeof args?.kind === 'string' ? args.kind : undefined,
          workspaceId: args?.workspace_id ?? args?.workspaceId,
          botIds: args?.bot_ids ?? args?.botIds,
          ownerBotId: args?.owner_bot_id ?? args?.ownerBotId,
          writeScopes: Array.isArray(args?.write_scopes) ? args.write_scopes : (Array.isArray(args?.writeScopes) ? args.writeScopes : undefined),
          lightweight: args?.lightweight === true ? true : undefined,
          useSandbox: args?.use_sandbox === true,
          // 回报防串台（2026-11-22 UX 模块三）：记录派发发起的主对话会话。
          originSessionId: exec?.agent?.id ?? null,
        });
        // P0-A：reminder + remind_after_seconds → 派发成功后建 DSH 定时任务，
        // 目标锁定当前主对话会话（exec.agent.id）。失败随 result 如实返回，不抛。
        if (result?.ok && args?.kind === 'reminder' && args?.remind_after_seconds !== undefined) {
          const reminder = await service.scheduleReminder({
            taskId: result.taskId,
            afterSeconds: args.remind_after_seconds,
            routerSessionId: exec?.agent?.id,
          }).catch((error) => ({ ok: false, scheduled: false, code: 'SCHEDULE_CREATE_FAILED', error: String(error?.message ?? error) }));
          result.reminder = reminder;
          result.scheduled = reminder.scheduled === true;
        }
        return result;
      },
    },
    {
      name: 'fleet_bot_create',
      description: [
        '一句话创建专家 Bot：把一段职责说明沉淀为可复用的 Bot。只能由 Fleet 主对话调用。',
        '调用后生成确认提案：把提案里的名称、职责、初始规则复述给用户；用户在对话里明确回复确认后，',
        '调用 fleet_bot_confirm（传 proposal_id）落盘生效，无需让用户去面板。不要把密钥写进 initialRules。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Bot 名称（如「部署助手」）' },
          description: { type: 'string', description: '什么时候调用它（一句话）' },
          instructions: { type: 'string', description: '职责说明（Markdown，可含操作要点）' },
          initialRules: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：要记住的规则（最多 8 条，确认后作为规则类记忆写入）',
          },
          capabilities: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：可执行动作声明（如「部署」「回滚」）',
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
      description: '确认生效一个建 Bot 提案（必须先由 fleet_bot_create 生成提案并经用户确认后才可调用）。只能由 Fleet 主对话调用。',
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
      description: '拒绝或撤回一个不需要或重复的建 Bot 提案（传 proposal_id）。只能由 Fleet 主对话调用。',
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
      description: '用户确认某条待确认记忆提案后，调用本工具直接生效（botId + patch_id），避免重复调用 fleet_memory_teach 留下未关闭的提案。只能由 Fleet 主对话调用。',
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
        '语义化整理记忆（Dreamer）。只能由 Fleet 主对话调用。支持两种模式：',
        '① 工作区 .memory/ 整理（推荐，传 workspaceId）：区分现状 Upsert（NOW.md/architecture.md/pitfalls.md）与 timeline.md 只追加；有高价值讨论/决策拍板时一并传 episode 落盘双段式冷原片（.memory/episodes/）并自动在 timeline.md 挂链；可选 commitMemory:true 单独提交 chore(memory) commit；',
        '② 专家 Bot 记忆提案（传 botId）：先不传 proposals 拿记忆列表，再传 proposals 提交待确认提案。',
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
              slug: { type: 'string', description: '简短主题文件名（不含日期与 .md，如 dual-repo-snapshot）' },
              title: { type: 'string', description: '一行主题标题（未传 timelineNote 时用于自动生成挂链条目）' },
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
            description: '可选：仅知识目录正文生效，经用户明确确认保留内网/个人笔记凭证时传 true；AGENTS.md 索引始终禁止密钥',
          },
          proposals: {
            type: 'array',
            description: '可选（botId 模式）：语义整理提案数组',
            items: {
              type: 'object',
              properties: {
                action: { type: 'string', description: 'add / conflict / demote / dormant' },
                kind: { type: 'string', description: 'action=add 时：rule / profile / experience / belief' },
                content: { type: 'string', description: 'action=add 时：合并或新归纳后的内容（一句话）' },
                supersedeIds: { type: 'array', items: { type: 'string' }, description: 'action=add 时：被合并取代的旧条目 id 列表' },
                entryIdA: { type: 'string', description: 'action=conflict 时：矛盾条目 A' },
                entryIdB: { type: 'string', description: 'action=conflict 时：矛盾条目 B' },
                entryId: { type: 'string', description: 'action=demote/dormant 时：目标条目 id' },
                importance: { type: 'number', description: 'action=demote 时：降到的目标重要度（0-1）' },
                note: { type: 'string', description: '可选：给用户看的整理理由' },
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
      description: [
        '把零散专题文档收编复制到专家 Bot 自己的知识目录并登记进 AGENTS.md（封装即归宿）。',
        '若工具返回 SECRET_WARNING（检测到疑似密钥/凭证），必须暂停并用答题卡提示用户确认是否保留原文（allow_secrets: true）或先脱敏；',
        '文档复制成功后再询问用户如何处理原文件：保留（keep，默认）/ 移入归档（trash）/ 删除（delete，需传 user_confirmed: true）。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: '目标专家 Bot id' },
          source_path: { type: 'string', description: '待收编的源文档绝对路径' },
          target_name: { type: 'string', description: '可选：落入 Bot 目录后的新文件名（如 家庭网络拓扑与改造.md）' },
          allow_secrets: { type: 'boolean', description: '可选：收到 SECRET_WARNING 并经用户确认保留个人/内网凭证时传 true' },
          source_action: { type: 'string', description: '原文件处理：keep（默认保留）/ trash（移到归档备份并移除原文件）/ delete（删除原文件）' },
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
      description: [
        '查看所有已接管项目工作区的实时脉搏事实：Git 未提交改动数（dirtyCount）、最后提交时间（lastCommitAt）、当前活跃会话数（activeSessions）与最近活动时间。只读。',
        'refresh:true 时现场采集最新状态，false 时读取最近一次快照。用户问「项目状态」「有什么没提交的」时调用。',
      ].join(' '),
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
    {
      name: 'fleet_progress',
      description: '查询进行中任务的一句话进展。用户问「进度」「怎么样了」时调用；可传 taskId 查单个任务。只读。',
      parameters: {
        type: 'object',
        properties: {
          task_id: { type: 'string', description: '可选：任务编号；缺省返回全部未结任务' },
        },
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        const result = await service.readProgress({ taskId: args?.task_id ?? args?.taskId });
        return {
          ok: true,
          progress: result.progress.map((p) => ({
            taskId: p.taskId,
            title: p.title,
            status: p.status,
            summary: p.summary,
            awaitingReview: p.awaitingReview,
          })),
        };
      },
    },
    {
      name: 'fleet_finish',
      description: [
        '结单：把任务标记为完成。只在用户说「这事完成了」或执行会话明确报完成后调用；查询类（kind=query）任务收到【Fleet 回报】确认是结果后可直接调用。',
        '只能由 Fleet 主对话调用。conclusion 用一句话写清结果，会留在任务记录里。',
        '查询、提醒与轻量（lightweight）任务默认完成后自动归档（archive:false 可关闭）。',
        '结单成功后返回 memoryHint：按提示用 fleet_memory_teach 提出 1-4 条值得长期记住的条目（ref 用该任务号）。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          task_id: { type: 'string', description: '任务编号' },
          conclusion: { type: 'string', description: '一句话结论（不超过 500 字符）' },
          archive: { type: 'boolean', description: '可选：完成后立即归档（默认 false）' },
          evidence_note: {
            type: 'string',
            description: '可选：仅 execute 任务。用户在主对话明确说了验证结果时，把用户原话原样传入（写入 plan.md 验证证据小节并标注来源）。传之前先自己做零成本核验（如 read 目标文件确认存在）；核验能做就别传。禁止把用户没说过的话写进来。',
          },
          specs_note: {
            type: 'string',
            description: '可选：仅 execute 任务。用户明确说「没有架构/接口变更」或指明已同步的 docs/specs/ 文件（文件名只支持英数/./-/_）时，把用户原话传入。禁止自己编造声明；列文件分支会做磁盘存在性校验。',
          },
        },
        required: ['task_id', 'conclusion'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args, exec) {
        const denied = await guardRouterOnly(service, exec);
        if (denied) return denied;
        return service.finishFromRouter({
          taskId: requireString(args, 'task_id', 64),
          conclusion: requireString(args, 'conclusion', 500),
          // archive 三态透传（2026-11-20 修复）：模型不传 = undefined → 查询/提醒类自动归档；
          // 旧的 `args?.archive === true` 会把缺省压成 false，自动归档永远不触发。
          archive: args?.archive === undefined || args?.archive === null ? undefined : args?.archive === true,
          // P0-B 结单代答（2026-11-20）：用户原话代填，写入时标注来源，门禁照常校验。
          evidenceNote: typeof args?.evidence_note === 'string' ? args.evidence_note : undefined,
          specsNote: typeof args?.specs_note === 'string' ? args.specs_note : undefined,
        });
      },
    },
    {
      name: 'fleet_remind_cancel',
      description: '取消一个 reminder 任务的待触发提醒（用户说「那个提醒不用了」时调用）。只能由 Fleet 主对话调用。任务本身不受影响。',
      parameters: {
        type: 'object',
        properties: {
          task_id: { type: 'string', description: '任务编号' },
        },
        required: ['task_id'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args, exec) {
        const denied = await guardRouterOnly(service, exec);
        if (denied) return denied;
        return service.cancelReminder({ taskId: requireString(args, 'task_id', 64) });
      },
    },
    {
      name: 'fleet_list',
      description: '列出 Fleet 控制台概况：工作区、待处理/活跃/最近完成任务与运行时状态。只读。',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute() {
        return service.listOverview();
      },
    },
    {
      name: 'fleet_get',
      description: '读取单个 Fleet 任务的详情：状态、绑定会话、运行时与 plan 摘要。只读。',
      parameters: {
        type: 'object',
        properties: {
          task_id: { type: 'string', description: '任务编号，如 T-20261116-01' },
        },
        required: ['task_id'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        return service.getTaskDetail(requireString(args, 'task_id', 64));
      },
    },
    {
      name: 'fleet_create_draft_task',
      description: '在已登记工作区创建一个 Fleet 草稿任务（仅 draft，不派发、不绑定会话）。',
      parameters: {
        type: 'object',
        properties: {
          workspace_id: { type: 'string', description: '已登记工作区 ID' },
          title: { type: 'string', description: '任务标题（<=200 字符）' },
          write_scopes: { type: 'array', items: { type: 'string' }, description: '声明写入范围（相对路径 glob，不含 ..）' },
          base_branch: { type: 'string', description: '可选：基准分支' },
          base_commit: { type: 'string', description: '可选：基准提交完整 SHA' },
        },
        required: ['workspace_id', 'title'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args) {
        const workspaceId = requireString(args, 'workspace_id', 64);
        const title = requireString(args, 'title', 200);
        if (args.write_scopes !== undefined && !Array.isArray(args.write_scopes)) {
          throw new FleetServiceError('INVALID_INPUT', 'write_scopes must be an array of strings');
        }
        const base = args.base_branch !== undefined || args.base_commit !== undefined
          ? { branch: args.base_branch ?? '', commit: args.base_commit ?? '' }
          : undefined;
        const receipt = await service.createTask({ workspaceId, title, writeScopes: args.write_scopes ?? [], base });
        return {
          ok: true,
          taskId: receipt.taskId,
          revision: receipt.revision,
          status: 'draft',
          note: '草稿已创建（不派发、不绑定会话）。要开工请用 fleet_dispatch 重新派发，或在面板任务页绑定会话；不要让用户去面板找「确认派发」按钮——面板没有派发入口。',
        };
      },
    },
    {
      name: 'fleet_steer',
      description: [
        '向未结任务的执行会话追加一条指令：转发用户对执行会话问题的答复，或补充要求。只能由 Fleet 主对话调用。',
        '收到【Fleet 回报】说执行会话「在等你回答」时，把用户的答复用本工具传回去（text 用用户原话）。',
        '结单门禁要求补验证证据时，也可以用本工具让执行会话把证据写进 plan.md。',
        'mode 缺省 queue（下一回合）；会话正在跑且需要立即纠偏时用 steer（当前步）。',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          task_id: { type: 'string', description: '任务编号' },
          text: { type: 'string', description: '追加指令正文（1-4000 字符）' },
          mode: { type: 'string', description: '可选：queue（默认，下一回合）| steer（当前步）' },
        },
        required: ['task_id', 'text'],
        additionalProperties: false,
      },
      output: { schema: objectOutput, render: renderJson },
      async execute(args, exec) {
        const denied = await guardRouterOnly(service, exec);
        if (denied) return denied;
        return service.steerFromRouter({
          taskId: requireString(args, 'task_id', 64),
          text: requireString(args, 'text', 4000),
          mode: typeof args?.mode === 'string' ? args.mode : undefined,
        });
      },
    },
  ];
}

function renderJson(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2).slice(0, 16 * 1024) }];
}

// 注册器：宿主在 ctx.tools 可用时调用；返回定义列表供测试直接调用 execute。
export function registerTools(ctx, service) {
  const definitions = buildToolDefinitions(service);
  for (const definition of definitions) {
    ctx.effect(() => ctx.tools.register(definition));
  }
  return definitions;
}
