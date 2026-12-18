// 脱敏（阶段 4）。
// 契约来源：dev/archive/mvp/MVP开发蓝图.md 第 9.1 节 Redaction 与第 8 节权限基线；
// 决策 D-012（flight log 限长）。规则来自控制目录 .fleet/redaction-rules.json
// （阶段 1 templates.redactionRulesSeed 生成的 6 条内置规则，用户可编辑），
// 外加确定性兜底：长输出截断与省略标记。绝不把密钥本身写进规则文件。

const DEFAULT_MAX_LINE_CHARS = 2000;

export class RedactionRules {
  // rules: [{name, pattern, replace}]；pattern 为字符串正则（构造失败则跳过该规则）。
  constructor(rules = [], { maxChars = DEFAULT_MAX_LINE_CHARS } = {}) {
    this.compiled = [];
    for (const rule of Array.isArray(rules) ? rules : []) {
      if (!rule || typeof rule.pattern !== 'string' || typeof rule.replace !== 'string') continue;
      try {
        this.compiled.push({ name: String(rule.name ?? 'rule'), regex: new RegExp(rule.pattern, 'g'), replace: rule.replace });
      } catch {
        // 非法正则不中断服务；该规则被忽略（蓝图：规则文件不含密钥，风险有限）。
      }
    }
    this.maxChars = maxChars;
  }

  static async loadFile(path, readFileFn) {
    const text = await readFileFn(path, 'utf8');
    const parsed = JSON.parse(text);
    return new RedactionRules(parsed?.rules ?? []);
  }

  // 对一段文本应用全部规则，再截断超长文本并附省略标记。
  apply(text, { maxChars = this.maxChars } = {}) {
    let out = String(text ?? '');
    for (const { regex, replace } of this.compiled) {
      out = out.replace(regex, replace);
    }
    if (Number.isFinite(maxChars) && maxChars > 0 && out.length > maxChars) {
      out = `${out.slice(0, maxChars)}…[已截断 ${out.length - maxChars} 字符]`;
    }
    return out;
  }

  // 事件对象 → 有界 JSON 字符串（先序列化后脱敏，保证 URL 凭据等模式可见）。
  applyValue(value) {
    let text;
    try {
      text = JSON.stringify(value) ?? 'null';
    } catch {
      text = String(value);
    }
    return this.apply(text);
  }
}
