/** 玩法插件 v1 是现有 module 的可选契约。旧模块不需要重写清单。 */
export const PLUGIN_API = 1;
export const PLUGIN_KINDS = ['gameplay', 'presentation', 'tools', 'integration'] as const;
export interface PluginInfo {
  api: number;
  kind: typeof PLUGIN_KINDS[number];
  provides: string[];
  requires: string[];
  conflicts: string[];
  tags: string[];
}
const capability = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;
const fields = ['api', 'kind', 'provides', 'requires', 'conflicts', 'tags'];
export function readPlugin(raw: unknown): PluginInfo | undefined {
  if (raw === undefined) return;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('aige.plugin 需要对象');
  const p = raw as Record<string, unknown>;
  for (const k of Object.keys(p)) if (!fields.includes(k)) throw Error('未知插件字段 ' + k);
  if (p.api !== PLUGIN_API) throw Error('插件 API 不兼容，需要 ' + PLUGIN_API);
  if (!PLUGIN_KINDS.some(x => x === p.kind)) throw Error('不支持的插件分类 ' + String(p.kind));
  function list(key: string, rule: RegExp): string[] {
    const a = p[key] === undefined ? [] : p[key];
    if (!Array.isArray(a) || a.some(s => typeof s !== 'string' || !rule.test(s)) || new Set(a).size !== a.length)
      throw Error(key + ' 必须为格式正确、无重复的字符串数组');
    return a;
  }
  const provides = list('provides', capability);
  if (!provides.length) throw Error('插件必须声明 provides');
  return { api: PLUGIN_API, kind: p.kind as PluginInfo['kind'], provides, requires: list('requires', capability),
    conflicts: list('conflicts', capability), tags: list('tags', /^[^\s,]{1,32}$/) };
}

type Member = { name: string; display: string; plugin?: PluginInfo; dependencies?: string[] };
/** 能力仅用于校验；禁止因机器上装了某个包就自动选中它。 */
export function pluginProblems(modules: Member[]): string[] {
  const names = new Map<string, string>(), owners = new Map<string, string>(), problems: string[] = [];
  for (const m of modules) {
    const prev = names.get(m.name);
    if (prev !== undefined) problems.push('模块名重复：' + m.name + ' (' + prev + ', ' + m.display + ')');
    names.set(m.name, m.display);
    for (const c of m.plugin?.provides ?? []) {
      if (owners.has(c)) problems.push('能力冲突：' + c + ' (' + owners.get(c) + ', ' + m.name + ')');
      else owners.set(c, m.name);
    }
  }
  for (const m of modules) {
    for (const c of m.plugin?.requires ?? []) {
      const dep = owners.get(c);
      if (!dep) problems.push(m.name + ' 缺少能力 ' + c);
      else if (!m.dependencies?.includes(dep)) problems.push(m.name + ' 需直接依赖 ' + dep + ' 以使用 ' + c);
    }
    for (const c of m.plugin?.conflicts ?? []) if (owners.has(c))
      problems.push(m.name + ' 与 ' + owners.get(c) + ' 的 ' + c + ' 互斥');
  }
  return problems;
}
