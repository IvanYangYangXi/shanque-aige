// 配表数据校验：类型、范围、必填、未知字段、id 唯一，以及跨表的 rowRef 悬空引用和 assetRef 引用。
import { ROW_ID_RE, type ColumnDef, type TableSchema } from './schema';

export type TableRow = Record<string, unknown> & { id: string };

export interface TableIssue {
  severity: 'error' | 'warning';
  table: string;
  /** 行 id（表级问题为 undefined） */
  row?: string;
  /** 例如 items[sword].damage 或 items[sword].effects[1].target */
  path: string;
  reason: string;
}

/** 校验过程中收集到的引用，校验完一批表后统一检查 */
export interface RefUse { table: string; row: string; path: string; kind: 'row' | 'asset'; target: string; refTable?: string; assetType?: string }

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function checkValue(c: ColumnDef, v: unknown, path: string, ctx: { table: string; row: string; issues: TableIssue[]; refs: RefUse[] }): void {
  const bad = (reason: string): void => { ctx.issues.push({ severity: 'error', table: ctx.table, row: ctx.row, path, reason }); };
  if (v === null) { if (!c.nullable) bad('不能是 null' + (c.type === 'rowRef' || c.type === 'assetRef' ? '（可选引用请在 Schema 里写 "nullable": true）' : '')); return; }
  switch (c.type) {
    case 'string':
      if (typeof v !== 'string') return bad('必须是字符串');
      if (c.minLength !== undefined && v.length < c.minLength) bad('长度必须 ≥ ' + c.minLength);
      if (c.maxLength !== undefined && v.length > c.maxLength) bad('长度必须 ≤ ' + c.maxLength);
      if (c.pattern && !new RegExp(c.pattern).test(v)) bad('不符合格式 ' + c.pattern);
      return;
    case 'number':
    case 'integer':
      if (!isNum(v)) return bad('必须是数字');
      if (c.type === 'integer' && !Number.isInteger(v)) bad('必须是整数');
      if (c.minimum !== undefined && v < c.minimum) bad('必须 ≥ ' + c.minimum);
      if (c.maximum !== undefined && v > c.maximum) bad('必须 ≤ ' + c.maximum);
      return;
    case 'boolean':
      if (typeof v !== 'boolean') bad('必须是 true 或 false');
      return;
    case 'enum':
      if (typeof v !== 'string' || !(c.enum ?? []).includes(v)) bad('必须是以下之一：' + (c.enum ?? []).join(' / '));
      return;
    case 'color':
      if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(v)) bad('必须是 #RRGGBB（或 #RRGGBBAA）格式的颜色');
      return;
    case 'vec2':
    case 'vec3': {
      const n = c.type === 'vec2' ? 2 : 3;
      if (!Array.isArray(v) || v.length !== n || !v.every(isNum)) bad('必须是 ' + n + ' 个数字组成的数组，例如 ' + (n === 2 ? '[0, 0]' : '[0, 0, 0]'));
      return;
    }
    case 'curve': {
      // 曲线：[[t, v], ...]，t 严格递增，至少 1 个点；按 t 线性插值（evalCurve）
      if (!Array.isArray(v) || !v.length || !v.every((k) => Array.isArray(k) && k.length === 2 && isNum(k[0]) && isNum(k[1]))) return bad('曲线必须是关键点数组 [[t, 值], ...]，例如 [[0, 0], [1, 10]]');
      for (let i = 1; i < v.length; i++) if ((v[i] as number[])[0]! <= (v[i - 1] as number[])[0]!) return bad('关键点的 t 必须严格递增（第 ' + (i + 1) + ' 个）');
      return;
    }
    case 'assetRef':
      if (typeof v !== 'string' || !v) return bad('必须是资产 GUID（a_ 开头）');
      ctx.refs.push({ table: ctx.table, row: ctx.row, path, kind: 'asset', target: v, assetType: c.assetType });
      return;
    case 'rowRef':
      if (typeof v !== 'string' || !v) return bad('必须是 ' + c.table + ' 表里的行 id');
      ctx.refs.push({ table: ctx.table, row: ctx.row, path, kind: 'row', target: v, refTable: c.table });
      return;
    case 'array':
      if (!Array.isArray(v)) return bad('必须是数组');
      if (c.minItems !== undefined && v.length < c.minItems) bad('至少 ' + c.minItems + ' 项');
      if (c.maxItems !== undefined && v.length > c.maxItems) bad('最多 ' + c.maxItems + ' 项');
      if (c.items) v.forEach((x, i) => checkValue(c.items!, x, path + '[' + i + ']', ctx));
      return;
    case 'object': {
      if (typeof v !== 'object' || Array.isArray(v)) return bad('必须是对象');
      checkObject(c.properties ?? {}, c.required ?? [], v as Record<string, unknown>, path, ctx);
      return;
    }
  }
}

function checkObject(props: Record<string, ColumnDef>, required: string[], o: Record<string, unknown>, path: string, ctx: { table: string; row: string; issues: TableIssue[]; refs: RefUse[] }): void {
  for (const k of required) if (o[k] === undefined) ctx.issues.push({ severity: 'error', table: ctx.table, row: ctx.row, path: path + '.' + k, reason: '缺少必填字段' });
  for (const [k, v] of Object.entries(o)) {
    const c = props[k];
    if (!c) { ctx.issues.push({ severity: 'error', table: ctx.table, row: ctx.row, path: path + '.' + k, reason: '未知字段；可用字段：' + Object.keys(props).join('、') }); continue; }
    if (v !== undefined) checkValue(c, v, path + '.' + k, ctx);
  }
}

/** 校验一张表的全部行（不检查跨表引用；引用收集在 refs 里）。 */
export function validateRows(table: string, schema: TableSchema, rows: unknown[]): { issues: TableIssue[]; refs: RefUse[] } {
  const issues: TableIssue[] = [];
  const refs: RefUse[] = [];
  const seen = new Map<string, number>();
  rows.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { issues.push({ severity: 'error', table, path: table + '[#' + i + ']', reason: '每一行必须是对象' }); return; }
    const r = raw as Record<string, unknown>;
    const id = typeof r.id === 'string' ? r.id : '#' + i;
    const base = table + '[' + id + ']';
    if (typeof r.id !== 'string' || !ROW_ID_RE.test(r.id)) issues.push({ severity: 'error', table, row: id, path: base + '.id', reason: 'id 必须是人类可读的字符串（字母、数字、_ . -，以字母或数字开头），例如 slime_small' });
    else if (seen.has(r.id)) issues.push({ severity: 'error', table, row: id, path: base + '.id', reason: 'id 重复（第 ' + (seen.get(r.id)! + 1) + ' 行和第 ' + (i + 1) + ' 行）' });
    else seen.set(r.id, i);
    checkObject(schema.properties, schema.required, r, base, { table, row: id, issues, refs });
  });
  return { issues, refs };
}

export interface TableSet {
  /** 表名 → 结构（结构文件有致命问题时为 null） */
  schemas: Map<string, TableSchema | null>;
  rows: Map<string, unknown[]>;
}

export interface RefContext {
  /** 资产存在时返回它的类型，不存在返回 null；不传则不检查资产引用 */
  assetType?: (guid: string) => string | null;
}

/** 校验一组表：每张表的行 + 跨表 rowRef（悬空引用）+ Schema 里引用了不存在的表 + assetRef。 */
export function validateTables(set: TableSet, ctx: RefContext = {}): TableIssue[] {
  const out: TableIssue[] = [];
  const ids = new Map<string, Set<string>>();
  for (const [name, rows] of set.rows) ids.set(name, new Set(rows.map((r) => (r as { id?: unknown })?.id).filter((x): x is string => typeof x === 'string')));
  for (const [name, schema] of set.schemas) {
    if (!schema) continue;
    // Schema 里 rowRef 指向不存在的表
    const walk = (c: ColumnDef, p: string) => {
      if (c.type === 'rowRef' && c.table && !set.schemas.has(c.table)) out.push({ severity: 'error', table: name, path: name + '.schema.' + p, reason: 'rowRef 引用的表 ' + c.table + ' 不存在（缺少 tables/' + c.table + '.schema.json）' });
      if (c.items) walk(c.items, p + '.items');
      for (const [k, v] of Object.entries(c.properties ?? {})) walk(v, p + '.' + k);
    };
    for (const k of schema.order) walk(schema.properties[k]!, k);
    const { issues, refs } = validateRows(name, schema, set.rows.get(name) ?? []);
    out.push(...issues);
    for (const r of refs) {
      if (r.kind === 'row') {
        const target = ids.get(r.refTable!);
        if (!set.schemas.has(r.refTable!)) continue; // 上面已经报过表不存在
        if (!target?.has(r.target)) out.push({ severity: 'error', table: name, row: r.row, path: r.path, reason: '悬空引用：' + r.refTable + ' 表里没有 id 为 ' + r.target + ' 的行' });
      } else if (ctx.assetType) {
        const t = ctx.assetType(r.target);
        if (t === null) out.push({ severity: 'error', table: name, row: r.row, path: r.path, reason: '资产不存在：' + r.target });
        else if (r.assetType && t !== r.assetType && !(r.assetType === 'hdri' && t === 'texture')) out.push({ severity: 'error', table: name, row: r.row, path: r.path, reason: '需要 ' + r.assetType + ' 类型的资产，' + r.target + ' 是 ' + t });
      }
    }
  }
  return out;
}

/** 谁引用了某张表的某一行（删除行之前检查） */
export function findRowReferrers(set: TableSet, table: string, id: string): { table: string; row: string; path: string }[] {
  const out: { table: string; row: string; path: string }[] = [];
  for (const [name, schema] of set.schemas) {
    if (!schema) continue;
    const { refs } = validateRows(name, schema, set.rows.get(name) ?? []);
    for (const r of refs) if (r.kind === 'row' && r.refTable === table && r.target === id) out.push({ table: name, row: r.row, path: r.path });
  }
  return out;
}