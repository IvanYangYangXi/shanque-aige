// 配表服务（docs/03 第 4.5 节、docs/07 table_query / table_write）：
// 监听 tables/，解析 Schema 和数据，校验（含跨表 rowRef），问题进问题列表；table_write 校验后稳定写盘，一次调用一个可撤销事务。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { getComponentDef, type EntityChange, type Issue } from '@aige/core';
import {
  canonicalRow, defaultRow, findRowReferrers, parseTable, parseTableSchema, serializeTable, summarizeSchema, TABLE_NAME_RE, validateTables,
  type SchemaIssue, type TableIssue, type TableRow, type TableSchema, type TableSet,
} from '@aige/tables';
import { CoreError } from './errors';
import { atomicWrite, readTextIfExists } from './fsutil';
import type { TxnSource } from './history';
import type { ProjectService } from './project';

export const TABLES_DIR = 'tables';

export interface TableState {
  name: string;
  schemaText: string | null;
  schema: TableSchema | null;
  schemaIssues: SchemaIssue[];
  tableText: string | null;
  rows: TableRow[];
  parseError: string | null;
}

export interface TableQuery {
  table?: string;
  ids?: string[];
  /** 条件：{ 列: 值 } 表示相等；{ 列: { gt / gte / lt / lte / ne / in / contains: 值 } } */
  where?: Record<string, unknown>;
  fields?: string[];
  limit?: number;
  cursor?: string;
}

export interface TableWrite {
  table: string;
  /** 新增或修改的行：已有的行按字段合并（只改写出来的字段），没有的行按 Schema 默认值新建 */
  upsert?: Record<string, unknown>[];
  /** 要删除的行 id（需要 confirm） */
  delete?: string[];
  /** true：upsert 里已有的行整行替换（没写的字段被去掉，需要 confirm） */
  replace?: boolean;
  /** 修改时去掉的字段：{ id, fields } */
  unset?: { id: string; fields: string[] }[];
  confirm?: boolean;
  dryRun?: boolean;
  label?: string;
}

const issueKey = (i: TableIssue) => i.path + '|' + i.reason;

function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  for (const [k, cond] of Object.entries(where)) {
    const v = row[k];
    if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
      for (const [op, x] of Object.entries(cond as Record<string, unknown>)) {
        switch (op) {
          case 'eq': if (JSON.stringify(v) !== JSON.stringify(x)) return false; break;
          case 'ne': if (JSON.stringify(v) === JSON.stringify(x)) return false; break;
          case 'gt': if (!(typeof v === 'number' && v > (x as number))) return false; break;
          case 'gte': if (!(typeof v === 'number' && v >= (x as number))) return false; break;
          case 'lt': if (!(typeof v === 'number' && v < (x as number))) return false; break;
          case 'lte': if (!(typeof v === 'number' && v <= (x as number))) return false; break;
          case 'in': if (!Array.isArray(x) || !x.some((y) => JSON.stringify(y) === JSON.stringify(v))) return false; break;
          case 'contains':
            if (typeof v === 'string') { if (!v.toLowerCase().includes(String(x).toLowerCase())) return false; }
            else if (Array.isArray(v)) { if (!v.some((y) => JSON.stringify(y) === JSON.stringify(x))) return false; }
            else return false;
            break;
          default: throw new CoreError('VALIDATION_FAILED', '不支持的条件 ' + op, [{ path: 'where.' + k + '.' + op, reason: '可用：eq、ne、gt、gte、lt、lte、in、contains' }]);
        }
      }
    } else if (JSON.stringify(v) !== JSON.stringify(cond)) return false;
  }
  return true;
}

export class TableService {
  readonly tables = new Map<string, TableState>();
  /** 最近一次全量校验的结果 */
  issues: TableIssue[] = [];
  private pending = new Map<string, NodeJS.Timeout>();

  constructor(readonly project: ProjectService) {}

  private abs(rel: string): string { return path.join(this.project.root, rel); }
  private schemaRel(name: string): string { return TABLES_DIR + '/' + name + '.schema.json'; }
  private tableRel(name: string): string { return TABLES_DIR + '/' + name + '.table.json'; }

  async scan(): Promise<void> {
    const names = new Set<string>();
    for (const f of await fs.readdir(this.abs(TABLES_DIR)).catch(() => [] as string[])) {
      const m = /^(.+)\.(schema|table)\.json$/.exec(f);
      if (m) names.add(m[1]!);
    }
    this.tables.clear();
    for (const n of [...names].sort()) await this.load(n);
    this.revalidate();
  }

  private async load(name: string): Promise<TableState | null> {
    const schemaText = await readTextIfExists(this.abs(this.schemaRel(name)));
    const tableText = await readTextIfExists(this.abs(this.tableRel(name)));
    if (schemaText === null && tableText === null) { this.tables.delete(name); return null; }
    const st: TableState = { name, schemaText, schema: null, schemaIssues: [], tableText, rows: [], parseError: null };
    if (schemaText !== null) { const r = parseTableSchema(schemaText); st.schema = r.schema; st.schemaIssues = r.issues; }
    if (tableText !== null) { try { st.rows = parseTable(tableText); } catch (e) { st.parseError = (e as Error).message; } }
    this.tables.set(name, st);
    return st;
  }

  tableSet(override?: { name: string; rows: TableRow[] }): TableSet {
    const schemas = new Map<string, TableSchema | null>();
    const rows = new Map<string, unknown[]>();
    for (const t of this.tables.values()) {
      if (t.schemaText === null) continue;
      schemas.set(t.name, t.schema);
      rows.set(t.name, override?.name === t.name ? override.rows : t.rows);
    }
    return { schemas, rows };
  }

  /** 全量校验（Schema 问题、解析错误、行数据、跨表引用），并刷新问题列表 */
  revalidate(): TableIssue[] {
    const out: TableIssue[] = [];
    for (const t of this.tables.values()) {
      if (t.schemaText === null) out.push({ severity: 'error', table: t.name, path: this.schemaRel(t.name), reason: '缺少表结构文件 ' + this.schemaRel(t.name) });
      for (const i of t.schemaIssues) out.push({ severity: 'error', table: t.name, path: this.schemaRel(t.name) + (i.path ? '#' + i.path : ''), reason: i.reason });
      if (t.parseError) out.push({ severity: 'error', table: t.name, path: this.tableRel(t.name), reason: t.parseError });
    }
    out.push(...validateTables(this.tableSet(), { assetType: (g) => this.project.assets.index.get(g)?.type ?? null }));
    this.issues = out;
    const byTable = new Map<string, TableIssue[]>();
    for (const i of out) (byTable.get(i.table) ?? byTable.set(i.table, []).get(i.table)!).push(i);
    const at = new Date().toISOString();
    this.project.replaceProblems('tables#', [...byTable].map(([name, list]) => ({
      key: 'tables#' + name,
      problem: { kind: 'validation', file: this.tableRel(name), at, message: '配表 ' + name + ' 有 ' + list.length + ' 处问题：' + list.slice(0, 3).map((i) => i.path + '：' + i.reason).join('；') + (list.length > 3 ? '……（project_validate 查看全部）' : '') },
    })));
    return out;
  }

  /** 文件监听：tables/ 下的文件由这里处理 */
  onFs(rel: string): boolean {
    if (rel !== TABLES_DIR && !rel.startsWith(TABLES_DIR + '/')) return false;
    const m = /^tables\/([^/]+)\.(schema|table)\.json$/.exec(rel);
    // tables 目录本身的事件（Windows 上每次写文件都会来）忽略；文件的增删改都有单独的事件
    if (!m) return true;
    const name = m[1]!;
    this.debounce(name, () => this.reload(name, rel));
    return true;
  }

  /**
   * 文件监听有 60ms 防抖：agent 刚写完 tables/<表>.schema.json 就调用 table_write 时，监听事件可能还没处理。
   * 写入前如果这张表还有待处理的文件事件，或者内存里没有表结构，就直接从磁盘加载一次。
   */
  async flushPending(name: string): Promise<void> {
    const old = this.pending.get(name);
    const cur = this.tables.get(name);
    if (!old && cur && cur.schemaText !== null) return;
    if (old) { clearTimeout(old); this.pending.delete(name); }
    await this.reload(name);
  }

  private debounce(key: string, fn: () => Promise<void>): void {
    const old = this.pending.get(key);
    if (old) clearTimeout(old);
    this.pending.set(key, setTimeout(() => { this.pending.delete(key); void fn(); }, 60));
  }

  /** 外部改了表文件：重新加载、校验，通知编辑器和运行中的游戏 */
  async reload(name: string, rel?: string): Promise<void> {
    // 内容和内存里的一样（多半是自己刚写的）就不用重载
    const cur = this.tables.get(name);
    if (rel && cur) {
      const text = await readTextIfExists(this.abs(rel));
      if (text === (rel.endsWith('.schema.json') ? cur.schemaText : cur.tableText)) return;
    }
    await this.load(name);
    this.revalidate();
    this.project.emitEvent({ type: 'tables.changed', tables: [name], source: 'external' });
  }

  get(name: string): TableState {
    const t = this.tables.get(name);
    if (!t || t.schemaText === null) throw new CoreError('NOT_FOUND', '配表不存在：' + name, [], ['已有的表：' + ([...this.tables.keys()].join('、') || '（无）'), '新表先写 tables/' + name + '.schema.json（表结构），再用 table_write 写数据']);
    return t;
  }

  /** 行是否存在：表不存在返回 null */
  rowExists(table: string, id: string): boolean | null {
    const t = this.tables.get(table);
    if (!t || t.schemaText === null) return null;
    return t.rows.some((r) => r?.id === id);
  }

  /** 全部表的行（给运行时装入） */
  allRows(): Record<string, TableRow[]> {
    const out: Record<string, TableRow[]> = {};
    for (const t of this.tables.values()) if (t.schemaText !== null) out[t.name] = t.rows;
    return out;
  }

  list(): { name: string; title?: string; rows: number; columns: number; errors: number; file: string }[] {
    return [...this.tables.values()].map((t) => ({
      name: t.name, title: t.schema?.title, rows: t.rows.length, columns: t.schema?.order.length ?? 0,
      errors: this.issues.filter((i) => i.table === t.name && i.severity === 'error').length, file: this.tableRel(t.name),
    }));
  }

  query(q: TableQuery) {
    if (!q.table) return { tables: this.list() };
    const t = this.get(q.table);
    const limit = Math.min(Math.max(q.limit ?? 50, 1), 500);
    const offset = q.cursor ? Math.max(0, parseInt(q.cursor, 10) || 0) : 0;
    const rows = t.rows.filter((r) => r && typeof r === 'object' && (!q.ids || q.ids.includes(r.id)) && (!q.where || matches(r, q.where)));
    const page = rows.slice(offset, offset + limit).map((r) => {
      if (!q.fields?.length) return canonicalRow(t.schema, r);
      const o: Record<string, unknown> = { id: r.id };
      for (const f of q.fields) if (r[f] !== undefined) o[f] = r[f];
      return o;
    });
    const issues = this.issues.filter((i) => i.table === t.name);
    return {
      table: t.name, file: this.tableRel(t.name),
      schema: t.schema ? summarizeSchema(t.schema) : null,
      total: rows.length, rows: page, nextCursor: offset + limit < rows.length ? String(offset + limit) : null,
      issues: issues.slice(0, 50), errors: issues.filter((i) => i.severity === 'error').length,
    };
  }

  /** 批量写入：校验后写盘，一次调用 = 一个可撤销事务 */
  async write(w: TableWrite, source: TxnSource) {
    if (typeof w.table !== 'string' || !TABLE_NAME_RE.test(w.table)) throw new CoreError('VALIDATION_FAILED', '表名不合法：' + String(w.table), [{ path: 'table', reason: '小写字母开头，只能用小写字母、数字、下划线' }]);
    if (!w.upsert?.length && !w.unset?.length && !w.delete?.length) {
      throw new CoreError('VALIDATION_FAILED', '没有写入操作。请传非空的 upsert、unset 或 delete 数组。',
        [{ path: 'upsert', reason: '新增或修改请用 upsert: [{ id: "...", 列名: 值 }]，不能用 rows' }],
        ['只想查看数据时用 table_query']);
    }
    await this.flushPending(w.table);
    const t = this.get(w.table);
    if (!t.schema) throw new CoreError('VALIDATION_FAILED', '表结构有错误，先修复 ' + this.schemaRel(t.name), t.schemaIssues.map((i) => ({ path: i.path, reason: i.reason })));
    if (t.parseError) throw new CoreError('VALIDATION_FAILED', '配表文件无法解析，先修复 ' + this.tableRel(t.name) + '：' + t.parseError);
    const schema = t.schema;
    const rows = new Map(t.rows.map((r) => [r.id, JSON.parse(JSON.stringify(r)) as TableRow] as const));
    const detailIssues: Issue[] = [];
    const created: string[] = [], updated: string[] = [], replaced: string[] = [], deleted: string[] = [], unchanged: string[] = [];
    (w.upsert ?? []).forEach((raw, i) => {
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) { detailIssues.push({ path: 'upsert[' + i + '].id', reason: '每一行都要写 id（字符串）' }); return; }
      const id = raw.id;
      const old = rows.get(id);
      let next: TableRow;
      if (!old) { next = { ...defaultRow(schema, id), ...JSON.parse(JSON.stringify(raw)) } as TableRow; created.push(id); }
      else if (w.replace) { next = JSON.parse(JSON.stringify(raw)) as TableRow; replaced.push(id); }
      else { next = { ...old, ...JSON.parse(JSON.stringify(raw)) } as TableRow; }
      if (old && !w.replace) (JSON.stringify(canonicalRow(schema, old)) === JSON.stringify(canonicalRow(schema, next)) ? unchanged : updated).push(id);
      rows.set(id, next);
    });
    for (const u of w.unset ?? []) {
      const r = rows.get(u.id);
      if (!r) { detailIssues.push({ path: 'unset', reason: '行不存在：' + u.id }); continue; }
      for (const f of u.fields ?? []) { if (f === 'id') detailIssues.push({ path: 'unset', reason: '不能去掉 id' }); else delete r[f]; }
      if (!created.includes(u.id) && !updated.includes(u.id) && !replaced.includes(u.id)) { updated.push(u.id); const k = unchanged.indexOf(u.id); if (k >= 0) unchanged.splice(k, 1); }
    }
    for (const id of w.delete ?? []) {
      if (!rows.has(id)) { detailIssues.push({ path: 'delete', reason: '行不存在：' + id }); continue; }
      rows.delete(id);
      deleted.push(id);
    }
    if (detailIssues.length) throw new CoreError('VALIDATION_FAILED', '写入参数有误（' + detailIssues.length + ' 处）', detailIssues);
    const nextRows = [...rows.values()];
    // 校验：只拦截这次写入新引入的问题（原来就有的问题作为警告返回）
    const before = new Set(validateTables(this.tableSet(), { assetType: (g) => this.project.assets.index.get(g)?.type ?? null }).map(issueKey));
    const after = validateTables(this.tableSet({ name: t.name, rows: nextRows }), { assetType: (g) => this.project.assets.index.get(g)?.type ?? null });
    const added = after.filter((i) => i.severity === 'error' && !before.has(issueKey(i)));
    const existing = after.filter((i) => before.has(issueKey(i)));
    const referrers = deleted.flatMap((id) => findRowReferrers(this.tableSet(), t.name, id).filter((r) => !(r.table === t.name && deleted.includes(r.row))).map((r) => ({ ...r, target: id })));
    const text = serializeTable(schema, nextRows);
    const summary = { table: t.name, file: this.tableRel(t.name), created, updated, replaced, deleted, unchanged, rows: nextRows.length };
    if (w.dryRun) return { ...summary, dryRun: true, txn: null, changed: text !== (t.tableText ?? ''), issues: added.map((i) => ({ path: i.path, reason: i.reason })), referrers, warnings: existing.length ? ['表里原来就有 ' + existing.length + ' 处问题（不影响这次写入），用 project_validate 查看'] : [] };
    if (added.length) {
      throw new CoreError('VALIDATION_FAILED', '配表校验失败（' + added.length + ' 处）', added.map((i) => ({ path: i.path, reason: i.reason })),
        referrers.length ? ['被删除的行还被引用：先改掉引用它的行（可以放在同一次 table_write 里），或者一起删除'] : ['按 details 修正后重试；字段定义用 table_query(table) 查看 schema']);
    }
    if ((deleted.length || replaced.length) && !w.confirm) {
      throw new CoreError('CONFIRM_REQUIRED', '删除 ' + deleted.length + ' 行、整行替换 ' + replaced.length + ' 行需要确认',
        [...deleted.map((id) => ({ path: t.name + '[' + id + ']', reason: '将被删除' })), ...replaced.map((id) => ({ path: t.name + '[' + id + ']', reason: '将被整行替换（没写的字段会被去掉）' }))],
        ['先用 dry_run=true 查看影响并告诉用户，用户同意后带 confirm=true 重试；写入可以撤销']);
    }
    const warnings = existing.length ? ['表里原来就有 ' + existing.length + ' 处问题（不影响这次写入），用 project_validate 查看'] : [];
    if (text === t.tableText) return { ...summary, dryRun: false, txn: null, changed: false, warnings: [...warnings, '数据没有变化'] };
    const beforeText = t.tableText;
    const label = w.label || '写配表 ' + t.name + '：' + [created.length && '新增 ' + created.length, (updated.length + replaced.length) && '修改 ' + (updated.length + replaced.length), deleted.length && '删除 ' + deleted.length].filter(Boolean).join('、') + ' 行';
    await this.writeText(t.name, text);
    const txn = this.project.history.push({
      label: source === 'ai' ? 'AI：' + label : label, source, scene: '', changes: [],
      custom: { undo: () => this.writeText(t.name, beforeText), redo: () => this.writeText(t.name, text), count: created.length + updated.length + replaced.length + deleted.length },
    });
    this.project.emitEvent({ type: 'history.changed' });
    return { ...summary, dryRun: false, txn: txn.id, changed: true, warnings };
  }

  /** 写表文件（null 表示删除文件），立即更新内存、校验并通知 */
  private async writeText(name: string, text: string | null): Promise<void> {
    const rel = this.tableRel(name);
    if (text === null) await fs.rm(this.abs(rel), { force: true });
    else await atomicWrite(this.abs(rel), text);
    await this.load(name);
    this.revalidate();
    this.project.emitEvent({ type: 'tables.changed', tables: [name], source: 'write' });
  }

  /** 场景编辑的额外校验：组件里 rowRef 字段引用的配表行必须存在 */
  checkComponentRows(components: Record<string, unknown>, where: string): Issue[] {
    const issues: Issue[] = [];
    for (const [comp, data] of Object.entries(components)) {
      const def = getComponentDef(comp);
      if (!def || !data || typeof data !== 'object') continue;
      for (const k of def.order) {
        const f = def.fields[k]!;
        const v = (data as Record<string, unknown>)[k];
        if (f.kind !== 'rowRef' || v === null || v === undefined || !f.table) continue;
        const ok = this.rowExists(f.table, String(v));
        if (ok === null) issues.push({ path: where + '.' + comp + '.' + k, reason: '配表 ' + f.table + ' 不存在（缺少 tables/' + f.table + '.schema.json）' });
        else if (!ok) issues.push({ path: where + '.' + comp + '.' + k, reason: '配表 ' + f.table + ' 里没有 id 为 ' + String(v) + ' 的行' });
      }
    }
    return issues;
  }

  checkChanges(changes: EntityChange[], expand: (e: NonNullable<EntityChange['after']>) => NonNullable<EntityChange['after']>[]): Issue[] {
    const out: Issue[] = [];
    for (const c of changes) if (c.after) for (const e of expand(c.after)) out.push(...this.checkComponentRows(e.components, e.name));
    return out;
  }
}