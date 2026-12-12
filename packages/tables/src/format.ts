// 配表写盘（docs/03 第 4.5、6 节）：数组，一行一条记录，按 id 排序；键顺序按 Schema 声明顺序；浮点数最多 4 位小数。
import { roundDeep } from '@aige/core';
import type { ColumnDef, TableSchema } from './schema';
import type { TableRow } from './validate';

export class TableFormatError extends Error {
  constructor(message: string) { super(message); this.name = 'TableFormatError'; }
}

/** 解析 *.table.json：必须是对象数组 */
export function parseTable(text: string): TableRow[] {
  let raw: unknown;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) { throw new TableFormatError('不是合法 JSON：' + (e as Error).message); }
  if (!Array.isArray(raw)) throw new TableFormatError('配表文件必须是数组：[{"id": "...", ...}, ...]');
  return raw as TableRow[];
}

function orderValue(c: ColumnDef | undefined, v: unknown): unknown {
  if (!c || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return c.type === 'array' && c.items ? v.map((x) => orderValue(c.items, x)) : v;
  if (c.type !== 'object') return v;
  return orderObject(c.properties ?? {}, Object.keys(c.properties ?? {}), v as Record<string, unknown>);
}

function orderObject(props: Record<string, ColumnDef>, order: string[], o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of order) if (o[k] !== undefined) out[k] = orderValue(props[k], o[k]);
  for (const k of Object.keys(o).filter((k) => !order.includes(k)).sort()) if (o[k] !== undefined) out[k] = o[k];
  return out;
}

/** 按 Schema 整理一行的键顺序（id 在最前；Schema 里没有的字段按字母排在最后） */
export function canonicalRow(schema: TableSchema | null, row: Record<string, unknown>): Record<string, unknown> {
  if (!schema) return orderObject({}, ['id'], row);
  return orderObject(schema.properties, schema.order, row);
}

const byId = (a: Record<string, unknown>, b: Record<string, unknown>) => {
  const x = String(a.id ?? ''), y = String(b.id ?? '');
  return x < y ? -1 : x > y ? 1 : 0;
};

/** 稳定写盘：同样的数据总是得到同样的文本，便于 diff */
export function serializeTable(schema: TableSchema | null, rows: Record<string, unknown>[]): string {
  if (!rows.length) return '[]\n';
  const lines = [...rows].sort(byId).map((r) => JSON.stringify(roundDeep(canonicalRow(schema, r))));
  return '[\n' + lines.join(',\n') + '\n]\n';
}
