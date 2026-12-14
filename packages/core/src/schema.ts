// 组件 Schema：一份定义同时驱动序列化、Details 面板、MCP 参数校验和组件文档（docs/04 第 3 节）。
import { normalizeTileLayers, type TileLayer } from './two-d/tilemap';
import { normalizeSpriteClips, normalizeVec2List, type SpriteClip } from './two-d/fields';

export type FieldKind = 'number' | 'string' | 'bool' | 'vec2' | 'vec3' | 'color' | 'enum' | 'assetRef' | 'rowRef' | 'assetMap' | 'entityRef' | 'numberlist' | 'vec3list' | 'vec2list' | 'tilelayers' | 'spriteclips';

export interface FieldDef {
  kind: FieldKind;
  default: unknown;
  label?: string;
  description?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: readonly string[];
  assetKind?: string;
  table?: string;
  optional?: boolean;
}

export interface FieldOptions {
  label?: string;
  description?: string;
  min?: number;
  max?: number;
  step?: number;
}

export class Field<T> {
  declare readonly __type: T;
  constructor(readonly def: FieldDef) {}
  optional(): Field<T | null> {
    return new Field<T | null>({ ...this.def, optional: true });
  }
  describe(description: string): Field<T> {
    return new Field<T>({ ...this.def, description });
  }
}

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

export const t = {
  number: (def = 0, o: FieldOptions = {}) => new Field<number>({ kind: 'number', default: def, ...o }),
  string: (def = '', o: FieldOptions = {}) => new Field<string>({ kind: 'string', default: def, ...o }),
  bool: (def = false, o: FieldOptions = {}) => new Field<boolean>({ kind: 'bool', default: def, ...o }),
  vec2: (def: Vec2 = [0, 0], o: FieldOptions = {}) => new Field<Vec2>({ kind: 'vec2', default: def, ...o }),
  vec3: (def: Vec3 = [0, 0, 0], o: FieldOptions = {}) => new Field<Vec3>({ kind: 'vec3', default: def, ...o }),
  color: (def = '#ffffff', o: FieldOptions = {}) => new Field<string>({ kind: 'color', default: def, ...o }),
  enum: <const O extends readonly string[]>(options: O, def: O[number], o: FieldOptions = {}) =>
    new Field<O[number]>({ kind: 'enum', default: def, options, ...o }),
  assetRef: (assetKind: string, o: FieldOptions = {}) =>
    new Field<string | null>({ kind: 'assetRef', default: null, assetKind, ...o }),
  rowRef: (table: string, o: FieldOptions = {}) =>
    new Field<string | null>({ kind: 'rowRef', default: null, table, ...o }),
  /** 名称 → 资产 GUID 的映射（例如模型材质槽 → 材质）；值为 null 表示删除这一项 */
  assetMap: (assetKind: string, o: FieldOptions = {}) =>
    new Field<Record<string, string>>({ kind: 'assetMap', default: {}, assetKind, ...o }),
  /** 实体 ID 或 null（docs/04 第 13.2.1 节） */
  entityRef: (o: FieldOptions = {}) => new Field<string | null>({ kind: 'entityRef', default: null, ...o }),
  numberList: (def:number[]=[],o:FieldOptions={}) => new Field<number[]>({kind:'numberlist',default:def,...o}),
  /** 点列表 [[x, y, z], ...]（样条控制点、多边形区域顶点） */
  vec3List: (def: Vec3[] = [], o: FieldOptions = {}) => new Field<Vec3[]>({ kind: 'vec3list', default: def, ...o }),
  /** 2D 点列表 [[x, y], ...]（多边形碰撞体顶点） */
  vec2List: (def: Vec2[] = [], o: FieldOptions = {}) => new Field<Vec2[]>({ kind: 'vec2list', default: def, ...o }),
  /** Tilemap 图层（稀疏格子，docs/03 第 4.9 节） */
  tileLayers: (def: TileLayer[] = [], o: FieldOptions = {}) => new Field<TileLayer[]>({ kind: 'tilelayers', default: def, ...o }),
  /** 帧动画片段 */
  spriteClips: (def: SpriteClip[] = [], o: FieldOptions = {}) => new Field<SpriteClip[]>({ kind: 'spriteclips', default: def, ...o }),
};

export interface ComponentMeta {
  label?: string;
  category?: string;
  description?: string;
}

export interface ComponentDef<F extends Record<string, Field<unknown>> = Record<string, Field<unknown>>> {
  readonly name: string;
  readonly label: string;
  readonly category: string;
  readonly description: string;
  readonly fields: { [K in keyof F]: FieldDef };
  readonly order: string[];
  readonly builtin: boolean;
  /** 项目组件：定义所在的脚本文件和行（相对项目根目录） */
  readonly source?: string;
  readonly line?: number;
  /** 仅类型用途 */
  readonly __value?: { [K in keyof F]: F[K]['__type'] };
}

export type ComponentValue<D> = D extends ComponentDef<infer F> ? { [K in keyof F]: F[K]['__type'] } : never;

const registry = new Map<string, ComponentDef>();

/** 只创建组件定义，不登记到注册表（脚本里的 defineComponent 用它，由宿主统一登记）。 */
export function makeComponentDef<F extends Record<string, Field<unknown>>>(
  name: string,
  fields: F,
  meta: ComponentMeta = {},
  builtin = false,
): ComponentDef<F> {
  if (typeof name !== 'string' || !/^[A-Z][A-Za-z0-9]*$/.test(name)) throw new Error('组件名必须是大驼峰：' + String(name));
  if (!fields || typeof fields !== 'object') throw new Error('组件 ' + name + ' 的字段必须是对象，例如 { value: t.number(0) }');
  const defs = {} as { [K in keyof F]: FieldDef };
  for (const k of Object.keys(fields) as (keyof F)[]) {
    const f = fields[k] as unknown as { def?: FieldDef };
    if (!f || typeof f !== 'object' || !f.def || typeof f.def.kind !== 'string') throw new Error('组件 ' + name + ' 的字段 ' + String(k) + ' 必须用 t.xxx() 定义');
    defs[k] = f.def;
  }
  return {
    name,
    label: meta.label ?? name,
    category: meta.category ?? (builtin ? '通用' : '脚本'),
    description: meta.description ?? '',
    fields: defs,
    order: Object.keys(fields),
    builtin,
  };
}

/** 定义并登记组件（引擎内置组件用；脚本里的组件由宿主整批登记，见 setProjectComponents）。 */
export function defineComponent<F extends Record<string, Field<unknown>>>(
  name: string,
  fields: F,
  meta: ComponentMeta = {},
  builtin = false,
): ComponentDef<F> {
  const def = makeComponentDef(name, fields, meta, builtin);
  registry.set(name, def as unknown as ComponentDef);
  return def;
}

export function getComponentDef(name: string): ComponentDef | undefined {
  return registry.get(name);
}

export function listComponentDefs(): ComponentDef[] {
  return [...registry.values()];
}

export function isBuiltinComponent(name: string): boolean {
  return registry.get(name)?.builtin === true;
}

/** 当前登记的项目组件（脚本定义的） */
export function listProjectComponents(): ComponentDef[] {
  return [...registry.values()].filter((d) => !d.builtin);
}

/**
 * 整批替换项目组件（docs/04 第 13.4 节第 6 步）：删除全部非内置组件，再登记新的。
 * 和内置组件重名的定义会被忽略（清单提取阶段已经报错）。defs 可以是 JSON 反序列化出来的纯数据。
 */
export function setProjectComponents(defs: readonly ComponentDef[]): void {
  for (const [k, d] of [...registry]) if (!d.builtin) registry.delete(k);
  for (const d of defs) {
    if (registry.get(d.name)?.builtin) continue;
    registry.set(d.name, { ...d, builtin: false });
  }
}

/** 组件定义转成可以 JSON 传输的纯数据 */
export function componentDefToJson(d: ComponentDef): ComponentDef {
  return JSON.parse(JSON.stringify(d)) as ComponentDef;
}

/** 组件在序列化时的排序位置：注册顺序优先，未注册的按字母排在后面。 */
export function componentOrder(name: string): number {
  let i = 0;
  for (const k of registry.keys()) { if (k === name) return i; i++; }
  return Number.MAX_SAFE_INTEGER;
}

export interface Issue {
  path: string;
  reason: string;
}

function clone<T>(v: T): T {
  return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
}

export function validateField(def: FieldDef, value: unknown, path: string, issues: Issue[]): unknown {
  if (value === null && (def.optional || def.kind === 'assetRef' || def.kind === 'rowRef' || def.kind === 'entityRef')) return null;
  switch (def.kind) {
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) { issues.push({ path, reason: '必须是数字' }); return def.default; }
      if (def.min !== undefined && value < def.min) issues.push({ path, reason: '必须 ≥ ' + def.min });
      if (def.max !== undefined && value > def.max) issues.push({ path, reason: '必须 ≤ ' + def.max });
      return value;
    }
    case 'string':
      if (typeof value !== 'string') { issues.push({ path, reason: '必须是字符串' }); return def.default; }
      return value;
    case 'bool':
      if (typeof value !== 'boolean') { issues.push({ path, reason: '必须是 true 或 false' }); return def.default; }
      return value;
    case 'vec2':
      if (!Array.isArray(value) || value.length !== 2 || !value.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        issues.push({ path, reason: '必须是 2 个数字组成的数组，例如 [0, 0]' });
        return clone(def.default);
      }
      return [value[0], value[1]];
    case 'vec3':
      if (!Array.isArray(value) || value.length !== 3 || !value.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        issues.push({ path, reason: '必须是 3 个数字组成的数组，例如 [0, 0, 0]' });
        return clone(def.default);
      }
      return [value[0], value[1], value[2]];
    case 'color':
      if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) { issues.push({ path, reason: '必须是 #RRGGBB 格式的颜色' }); return def.default; }
      return value.toLowerCase();
    case 'enum':
      if (typeof value !== 'string' || !def.options!.includes(value)) {
        issues.push({ path, reason: '必须是以下之一：' + def.options!.join(' / ') });
        return def.default;
      }
      return value;
    case 'assetRef':
    case 'rowRef':
    case 'entityRef':
      if (typeof value !== 'string' || value === '') { issues.push({ path, reason: '必须是字符串 ID 或 null' }); return null; }
      return value;
    case 'numberlist':
      if (!Array.isArray(value) || !value.every(Number.isFinite) || (def.max!==undefined && value.length>def.max)) {
        issues.push({path,reason:'需要有限数值列表，最多 '+def.max+' 项'});
        return clone(def.default);
      }
      return value.slice();
    case 'vec3list': {
      if (!Array.isArray(value) || !value.every((p) => Array.isArray(p) && p.length === 3 && p.every((n) => typeof n === 'number' && Number.isFinite(n)))) {
        issues.push({ path, reason: '必须是点数组，例如 [[0, 0, 0], [1, 0, 2]]' });
        return clone(def.default);
      }
      if (def.max !== undefined && value.length > def.max) issues.push({ path, reason: '最多 ' + def.max + ' 个点' });
      return value.map((p) => [p[0], p[1], p[2]]);
    }
    case 'vec2list': return normalizeVec2List(value, path, issues, def.max);
    case 'tilelayers': return normalizeTileLayers(value, path, issues);
    case 'spriteclips': return normalizeSpriteClips(value, path, issues);
    case 'assetMap': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) { issues.push({ path, reason: '必须是对象：{ 名称: 资产 GUID }' }); return {}; }
      const out: Record<string, string> = {};
      for (const k of Object.keys(value as object).sort()) {
        const v = (value as Record<string, unknown>)[k];
        if (v === null || v === undefined || v === '') continue;
        if (typeof v !== 'string') { issues.push({ path: path + '.' + k, reason: '必须是资产 GUID 或 null' }); continue; }
        out[k] = v;
      }
      return out;
    }
  }
}

/**
 * 按 Schema 规范化组件数据：补默认值、校验类型和范围、拒绝未知字段。
 * 返回规范化后的值（字段按 Schema 顺序）和问题列表。
 */
export function normalizeComponent(def: ComponentDef, data: unknown, path: string): { value: Record<string, unknown>; issues: Issue[] } {
  const issues: Issue[] = [];
  const src = (data ?? {}) as Record<string, unknown>;
  if (typeof src !== 'object' || Array.isArray(src)) {
    return { value: defaultsOf(def), issues: [{ path, reason: '组件数据必须是对象' }] };
  }
  const value: Record<string, unknown> = {};
  for (const k of def.order) {
    const f = def.fields[k]!;
    value[k] = k in src && src[k] !== undefined ? validateField(f, src[k], path + '.' + k, issues) : clone(f.default);
  }
  for (const k of Object.keys(src)) {
    if (!(k in def.fields)) issues.push({ path: path + '.' + k, reason: '未知字段；' + def.name + ' 的字段有：' + def.order.join('、') });
  }
  return { value, issues };
}

/**
 * 给组件数据补上缺的字段（按 Schema 默认值，只补顶层缺失或 undefined 的字段；不校验、不改已有值）。
 * 默认只处理项目 / 模块组件（脚本里 defineComponent 的）；返回补了几个字段。
 */
export function fillComponentDefaults(name: string, data: unknown, o: { builtin?: boolean } = {}): number {
  const def = registry.get(name);
  if (!def || (def.builtin && !o.builtin) || !data || typeof data !== 'object' || Array.isArray(data)) return 0;
  const v = data as Record<string, unknown>;
  let n = 0;
  for (const k of def.order) if (v[k] === undefined) { v[k] = clone(def.fields[k]!.default); n++; }
  return n;
}

/** 一个实体的全部组件补默认值（components 可以是场景文件里的对象，也可以是运行时的 Map）；返回补了几个字段 */
export function fillEntityDefaults(components: Record<string, unknown> | Map<string, unknown>, o: { builtin?: boolean } = {}): number {
  let n = 0;
  const entries = components instanceof Map ? [...components.entries()] : Object.entries(components ?? {});
  for (const [name, data] of entries) n += fillComponentDefaults(name, data, o);
  return n;
}

export function defaultsOf(def: ComponentDef): Record<string, unknown> {
  const v: Record<string, unknown> = {};
  for (const k of def.order) v[k] = clone(def.fields[k]!.default);
  return v;
}

/** 生成给 agent 读的组件文档（Markdown）。 */
export function describeComponents(defs: ComponentDef[] = listComponentDefs()): string {
  const lines: string[] = [];
  for (const d of defs) {
    lines.push('## ' + d.name + '（' + d.label + '）', d.description + (d.source ? (d.description ? '\n' : '') + '来源：' + d.source + (d.line ? ':' + d.line : '') + '（项目脚本）' : ''), '', '| 字段 | 类型 | 默认值 | 说明 |', '|---|---|---|---|');
    for (const k of d.order) {
      const f = d.fields[k]!;
      const type = f.kind === 'enum' ? f.options!.join(' / ') : f.kind + (f.min !== undefined ? ' ≥' + f.min : '') + (f.max !== undefined ? ' ≤' + f.max : '');
      lines.push('| ' + k + ' | ' + type + ' | ' + JSON.stringify(f.default) + ' | ' + [f.label, f.description].filter(Boolean).join('：') + ' |');
    }
    lines.push('');
  }
  return lines.join('\n');
}