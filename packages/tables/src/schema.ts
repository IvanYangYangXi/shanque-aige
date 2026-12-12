// 配表 Schema（docs/03 第 4.5 节）：JSON Schema 的子集，加上游戏专用类型。
// 一张表 = tables/<表名>.schema.json + tables/<表名>.table.json。

export const TABLE_SCHEMA_FORMAT = 'aige.table-schema/1';

export type ColumnType =
  | 'string' | 'number' | 'integer' | 'boolean' | 'enum'
  | 'assetRef' | 'rowRef' | 'vec2' | 'vec3' | 'color' | 'curve'
  | 'array' | 'object';

export const COLUMN_TYPES: readonly ColumnType[] = ['string', 'number', 'integer', 'boolean', 'enum', 'assetRef', 'rowRef', 'vec2', 'vec3', 'color', 'curve', 'array', 'object'];

/** 一列（或嵌套字段）的定义 */
export interface ColumnDef {
  type: ColumnType;
  title?: string;
  description?: string;
  default?: unknown;
  /** 允许写 null（不写这一项时 null 视为错误；不在 required 里的字段可以直接省略） */
  nullable?: boolean;
  // number / integer
  minimum?: number;
  maximum?: number;
  // string
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  // enum（也兼容 JSON Schema 的 { "type": "string", "enum": [...] }）
  enum?: string[];
  // assetRef：资产类型（model / texture / hdri / material / audio），不写表示任意类型
  assetType?: string;
  // rowRef：引用的表名
  table?: string;
  // array
  items?: ColumnDef;
  minItems?: number;
  maxItems?: number;
  // object
  properties?: Record<string, ColumnDef>;
  required?: string[];
}

export interface TableSchema {
  format: typeof TABLE_SCHEMA_FORMAT;
  title?: string;
  description?: string;
  /** 列定义，声明顺序就是写盘时的键顺序；第一列必须是 id（字符串） */
  properties: Record<string, ColumnDef>;
  required: string[];
  /** 列的顺序（从 properties 的声明顺序得到） */
  order: string[];
}

export interface SchemaIssue { path: string; reason: string }

/** 行 id：人类可读、在整张表内唯一（docs/03 第 5 节） */
export const ROW_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
/** 表名：小写字母、数字、下划线 */
export const TABLE_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;

const KNOWN_KEYS = new Set(['type', 'title', 'description', 'default', 'nullable', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'enum', 'assetType', 'table', 'items', 'minItems', 'maxItems', 'properties', 'required', 'additionalProperties', '$comment']);

function parseColumn(raw: unknown, path: string, issues: SchemaIssue[]): ColumnDef | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { issues.push({ path, reason: '列定义必须是对象，例如 { "type": "number" }' }); return null; }
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!KNOWN_KEYS.has(k)) issues.push({ path: path + '.' + k, reason: '不支持的关键字；可用：' + [...KNOWN_KEYS].filter((x) => x !== '$comment').join('、') });
  let type = r.type as ColumnType;
  // JSON Schema 的写法：{ "type": "string", "enum": [...] } 等同于 enum
  if (type === 'string' && Array.isArray(r.enum)) type = 'enum';
  if (!COLUMN_TYPES.includes(type)) { issues.push({ path: path + '.type', reason: '类型必须是以下之一：' + COLUMN_TYPES.join(' / ') }); return null; }
  const d: ColumnDef = { type };
  for (const k of ['title', 'description', 'pattern', 'assetType', 'table'] as const) {
    if (r[k] === undefined) continue;
    if (typeof r[k] !== 'string') issues.push({ path: path + '.' + k, reason: '必须是字符串' }); else d[k] = r[k] as string;
  }
  for (const k of ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems'] as const) {
    if (r[k] === undefined) continue;
    if (typeof r[k] !== 'number' || !Number.isFinite(r[k])) issues.push({ path: path + '.' + k, reason: '必须是数字' }); else d[k] = r[k] as number;
  }
  if (r.nullable !== undefined) { if (typeof r.nullable !== 'boolean') issues.push({ path: path + '.nullable', reason: '必须是 true 或 false' }); else d.nullable = r.nullable; }
  if (r.default !== undefined) d.default = r.default;
  if (d.pattern !== undefined) { try { new RegExp(d.pattern); } catch { issues.push({ path: path + '.pattern', reason: '不是合法的正则表达式' }); } }
  if (type === 'enum') {
    if (!Array.isArray(r.enum) || !r.enum.length || !r.enum.every((x) => typeof x === 'string')) issues.push({ path: path + '.enum', reason: 'enum 类型必须给出字符串选项列表，例如 ["melee", "ranged"]' });
    else d.enum = [...(r.enum as string[])];
  }
  if (type === 'rowRef' && !d.table) issues.push({ path: path + '.table', reason: 'rowRef 必须写 table（引用哪张表）' });
  if (type === 'array') {
    const it = parseColumn(r.items, path + '.items', issues);
    if (it) d.items = it;
  }
  if (type === 'object') {
    const props = parseProperties(r.properties, path + '.properties', issues);
    d.properties = props.properties;
    d.required = parseRequired(r.required, props.order, path + '.required', issues);
  }
  return d;
}

function parseProperties(raw: unknown, path: string, issues: SchemaIssue[]): { properties: Record<string, ColumnDef>; order: string[] } {
  const properties: Record<string, ColumnDef> = {};
  const order: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { issues.push({ path, reason: 'properties 必须是对象：{ 字段名: 定义 }' }); return { properties, order }; }
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) { issues.push({ path: path + '.' + k, reason: '字段名只能用字母、数字和下划线，并且不能以数字开头' }); continue; }
    const c = parseColumn(v, path + '.' + k, issues);
    if (c) { properties[k] = c; order.push(k); }
  }
  return { properties, order };
}

function parseRequired(raw: unknown, order: string[], path: string, issues: SchemaIssue[]): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string')) { issues.push({ path, reason: 'required 必须是字段名数组' }); return []; }
  for (const k of raw as string[]) if (!order.includes(k)) issues.push({ path, reason: 'required 里的字段 ' + k + ' 没有在 properties 里定义' });
  return (raw as string[]).filter((k) => order.includes(k));
}

/** 解析并检查一份表结构。返回 schema（有致命问题时为 null）和问题列表。 */
export function parseTableSchema(input: string | unknown): { schema: TableSchema | null; issues: SchemaIssue[] } {
  const issues: SchemaIssue[] = [];
  let raw: unknown = input;
  if (typeof input === 'string') {
    try { raw = JSON.parse(input); } catch (e) { return { schema: null, issues: [{ path: '', reason: '不是合法 JSON：' + (e as Error).message }] }; }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { schema: null, issues: [{ path: '', reason: '表结构必须是对象' }] };
  const r = raw as Record<string, unknown>;
  if (r.format !== undefined && r.format !== TABLE_SCHEMA_FORMAT) issues.push({ path: 'format', reason: '必须是 ' + TABLE_SCHEMA_FORMAT });
  if (r.type !== undefined && r.type !== 'object') issues.push({ path: 'type', reason: '表结构描述的是一行，type 只能是 object（可以省略）' });
  for (const k of Object.keys(r)) if (!['format', '$schema', '$comment', 'type', 'title', 'description', 'properties', 'required', 'additionalProperties'].includes(k)) issues.push({ path: k, reason: '不支持的关键字' });
  const { properties, order } = parseProperties(r.properties, 'properties', issues);
  const id = properties.id;
  if (!id) issues.push({ path: 'properties.id', reason: '每张表都必须有 id 列：{ "type": "string" }' });
  else if (id.type !== 'string') issues.push({ path: 'properties.id.type', reason: 'id 必须是 string' });
  else if (order[0] !== 'id') { order.splice(order.indexOf('id'), 1); order.unshift('id'); }
  const required = parseRequired(r.required, order, 'required', issues);
  if (id && !required.includes('id')) required.unshift('id');
  if (!id || id.type !== 'string') return { schema: null, issues };
  const schema: TableSchema = { format: TABLE_SCHEMA_FORMAT, properties, required, order };
  if (typeof r.title === 'string') schema.title = r.title;
  if (typeof r.description === 'string') schema.description = r.description;
  return { schema, issues };
}

/** 列的类型说明（给 agent 和编辑器看），例如 number ≥1、rowRef→items、array<rowRef→items> */
export function describeColumn(c: ColumnDef): string {
  switch (c.type) {
    case 'number':
    case 'integer':
      return c.type + (c.minimum !== undefined ? ' ≥' + c.minimum : '') + (c.maximum !== undefined ? ' ≤' + c.maximum : '');
    case 'enum': return 'enum(' + (c.enum ?? []).join(' | ') + ')';
    case 'rowRef': return 'rowRef→' + c.table;
    case 'assetRef': return 'assetRef' + (c.assetType ? '(' + c.assetType + ')' : '');
    case 'array': return 'array<' + (c.items ? describeColumn(c.items) : '?') + '>';
    case 'object': return 'object{' + Object.entries(c.properties ?? {}).map(([k, v]) => k + ': ' + describeColumn(v)).join(', ') + '}';
    default: return c.type;
  }
}

export interface SchemaSummary {
  title?: string;
  description?: string;
  columns: { name: string; type: string; required: boolean; title?: string; description?: string; default?: unknown }[];
  /** 本表引用了哪些表（rowRef） */
  refs: string[];
}

/** 给 table_query 返回的 Schema 摘要 */
export function summarizeSchema(s: TableSchema): SchemaSummary {
  const refs = new Set<string>();
  const walk = (c: ColumnDef) => { if (c.type === 'rowRef' && c.table) refs.add(c.table); if (c.items) walk(c.items); for (const p of Object.values(c.properties ?? {})) walk(p); };
  for (const c of Object.values(s.properties)) walk(c);
  return {
    title: s.title,
    description: s.description,
    columns: s.order.map((k) => {
      const c = s.properties[k]!;
      const o: SchemaSummary['columns'][number] = { name: k, type: describeColumn(c), required: s.required.includes(k) };
      if (c.title) o.title = c.title;
      if (c.description) o.description = c.description;
      if (c.default !== undefined) o.default = c.default;
      return o;
    }),
    refs: [...refs].sort(),
  };
}

/** 一列的默认值（新建行时用） */
export function defaultOf(c: ColumnDef): unknown {
  if (c.default !== undefined) return JSON.parse(JSON.stringify(c.default));
  switch (c.type) {
    case 'string': return '';
    case 'number': case 'integer': return c.minimum !== undefined && c.minimum > 0 ? c.minimum : 0;
    case 'boolean': return false;
    case 'enum': return c.enum?.[0] ?? '';
    case 'assetRef': case 'rowRef': return null;
    case 'vec2': return [0, 0];
    case 'vec3': return [0, 0, 0];
    case 'color': return '#ffffff';
    case 'curve': return [[0, 0], [1, 1]];
    case 'array': return [];
    case 'object': {
      const o: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(c.properties ?? {})) if ((c.required ?? []).includes(k)) o[k] = defaultOf(v);
      return o;
    }
  }
}

/** 按 Schema 生成一行的默认值（只含 required 列和有默认值的列） */
export function defaultRow(s: TableSchema, id: string): Record<string, unknown> {
  const row: Record<string, unknown> = { id };
  for (const k of s.order) {
    if (k === 'id') continue;
    const c = s.properties[k]!;
    if (s.required.includes(k) || c.default !== undefined) row[k] = defaultOf(c);
  }
  return row;
}
