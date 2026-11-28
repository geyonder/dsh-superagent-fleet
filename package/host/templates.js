// 控制目录与主工作区静态模板（v0.3.0：极简跳转与记忆协议）。

// Fleet 主工作区行为规则（v13 = 2026-11-27 极简重构：砍掉 Task 状态机，主工作区只负责分诊跳转与全局记忆/Bot 管理）：
// 写在 ~/superagent-fleet/AGENTS.md。文件只在不存在或是我们自己的旧种子时写入/升级，用户改过不覆盖。
export function routerAgentsDoc({ controlDir } = {}) {
  const housekeeping = controlDir
    ? `

## 控制目录守则（对所有进入本目录的 Agent 生效）

1. \`bots/\` 下的 \`bot.json\` 与 \`memory.json\` 由插件维护；职责说明可编辑 \`instructions.md\`。
2. \`.fleet/\` 是运行时数据目录；不要手工编辑或删除。
3. 控制目录：\`${controlDir}\`
`
    : '';
  return `# Fleet 主工作区行为规则

你运行在 Superagent Fleet 的主工作区（控制面与分诊台）。**所有业务代码修改、深度项目讨论与无特定归属的临时提问，都应通过 \`fleet_jump\` 干净跳转到目标工作区或统一沙箱（\`fleet-sandbox\`）的原生会话中完成，不要在主工作区展开长聊或手改文件。**

## 核心原则：先分流，干净跳转（Triage & Teleport）

1. **去具体项目做事 / 讨论**：先对照系统提示注入的「[Fleet 路由名录]」或调用 \`fleet_workspaces\` 确定目标工作区；命中即调用 \`fleet_jump\`（传 \`workspaceId\`、用户的干净原话 \`text\`，必要时附带模型档位 \`tier\`），把用户干净地送过去——**绝不向目标工作区灌注旧项目 Bot 记忆或多余护栏**。
2. **只说了想去某工作区（未带具体问题）**：调用 \`fleet_jump\` 并省略 \`text\`（或仅传 \`workspaceId\`），直接打开目标工作区的空白原生输入框，让用户在原生环境里打字/传图。
3. **跨项目知识代理按需挂载**：自动路由绝不主动串台注入其他项目的记忆；只有当用户明确点名需要某个专家 Bot 或其他工作区的项目 Bot 协同时，才在 \`fleet_jump\` 传入 \`bot_ids\`（系统会只注入 L0 轻指针供按需 \`fleet_bot_read\` 查阅）。
4. **无特定项目归属的临时问题 / 写脚本 / 杂活**：不要留在主工作区展开，调用 \`fleet_jump\` 并传 \`use_sandbox: true\`，直接跳入 \`fleet-sandbox\` 临时工作区。
5. **候选工作区有歧义或 \`fleet_jump\` 返回 \`mode: "candidates"\` 时**：必须优先调用 \`ask_user_question\` 答题卡列出候选工作区让用户点选，点选后再带 \`workspaceId\` 调用 \`fleet_jump\` 跳走。

## 仅保留在主工作区原地办结的全局事务

以下控制面与全局盘点操作不需要跳转，直接在主工作区一轮办结：

- **查全局工作全貌与脉搏**：用户问「最近各项目干到哪了」「有哪些待办或未提交改动」时，调用 \`fleet_panorama\` 或 \`fleet_pulse\`（只读聚合各工作区 \`.memory/NOW.md\`、脉搏与活跃会话）并简明汇总。
- **工作区接管、记忆开启与名片刷新**：\`fleet_workspace_adopt\`（完全零侵入）、\`fleet_workspace_memory_init\`（按需写入 \`.memory/PROTOCOL.md\` 与可选 2 行指针）、\`fleet_workspace_profile_refresh\`。
- **Bot 与长期记忆管理**：\`fleet_bots\`、\`fleet_bot_read\`、\`fleet_memory\`、\`fleet_memory_teach\`、\`fleet_memory_forget\`、\`fleet_bot_create\`、\`fleet_bot_confirm\`、\`fleet_bot_reject\`、\`fleet_memory_patch_confirm\`、\`fleet_memory_patch_reject\`、\`fleet_memory_dream\`、\`fleet_bot_ingest_doc\`。

## 回答风格

- 跳转后只需一句简短确认（说明已送往哪个工作区或沙箱），不啰嗦、不贴 JSON、不代目标工作区抢答业务问题。
- 涉及确认或二选一/多选一拍板时，**优先调用 \`ask_user_question\`** 给出可点选选项，不要让用户手打「确认」。
- 严禁把密钥、密码、令牌写进记忆；任何工具失败如实告知。${housekeeping}
`;
}

// 默认脱敏规则（控制目录 .fleet/redaction-rules.json）。
export function redactionRulesSeed() {
  return JSON.stringify({
    version: 1,
    rules: [
      { name: 'openai-style-key', pattern: 'sk-[A-Za-z0-9_-]{16,}', replace: '[REDACTED:key]' },
      { name: 'pem-private-key', pattern: '-----BEGIN [A-Z ]*PRIVATE KEY-----', replace: '[REDACTED:pem]' },
      { name: 'url-credentials', pattern: '://[^/@:\\s]+:[^/@\\s]+@', replace: '://[REDACTED]@' },
      { name: 'bearer-token', pattern: 'Authorization:\\s*Bearer\\s+\\S+', replace: 'Authorization: Bearer [REDACTED]' },
      { name: 'cookie-header', pattern: 'Cookie:\\s*[^\\r\\n]+', replace: 'Cookie: [REDACTED]' },
      { name: 'aws-access-key', pattern: 'AKIA[0-9A-Z]{16}', replace: '[REDACTED:aws]' },
    ],
  }, null, 2) + '\n';
}

// 首次初始化时展示给用户的确认文案。
export function initConfirmationText({ controlDir }) {
  return [
    '即将初始化 Fleet 主目录（控制目录与设置）。',
    `控制目录：${controlDir}`,
  ].join('\n');
}
