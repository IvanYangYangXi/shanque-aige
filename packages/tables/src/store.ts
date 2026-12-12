// 运行时的配表数据（只读）。SDK 的 tables API 读这里；编辑器在开始运行前装入全部表，
// 配表改动（table_write 或外部改文件）时立即替换数据，游戏状态不受影响（docs/04 第 10 节）。
import type { TableRow } from './validate';

type Listener = (tables: string[]) => void;

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v as object)) deepFreeze(x);
  }
  return v;
}

export class TableStore {
  private data = new Map<string, { rows: readonly TableRow[]; byId: Map<string, TableRow> }>();
  private listeners = new Set<Listener>();
  /** 每次替换数据加 1；脚本可以用它判断配表是否变过 */
  version = 0;

  /** 替换一张表的全部数据（rows 会被深拷贝并冻结，脚本拿到的数据不能修改） */
  set(table: string, rows: readonly Record<string, unknown>[]): void {
    this.replace({ [table]: rows });
  }

  /** 一次替换多张表；值为 null 表示删除这张表 */
  replace(tables: Record<string, readonly Record<string, unknown>[] | null>, notify = true): void {
    const names = Object.keys(tables);
    for (const name of names) {
      const rows = tables[name];
      if (!rows) { this.data.delete(name); continue; }
      const copy = deepFreeze(JSON.parse(JSON.stringify(rows)) as TableRow[]);
      this.data.set(name, { rows: Object.freeze(copy), byId: new Map(copy.map((r) => [r.id, r] as const)) });
    }
    this.version++;
    if (notify) for (const fn of this.listeners) { try { fn(names); } catch { /* 监听者异常不影响数据替换 */ } }
  }

  /** 清空（运行结束时） */
  clear(): void {
    this.data.clear();
    this.version++;
  }

  get<T extends TableRow = TableRow>(table: string, id: string): T | undefined {
    return this.data.get(table)?.byId.get(id) as T | undefined;
  }

  rows<T extends TableRow = TableRow>(table: string): readonly T[] {
    return (this.data.get(table)?.rows ?? []) as readonly T[];
  }

  has(table: string, id?: string): boolean {
    const t = this.data.get(table);
    return !!t && (id === undefined || t.byId.has(id));
  }

  tables(): string[] {
    return [...this.data.keys()].sort();
  }

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }
}

const KEY = '__aigeTableStore';

/** 全局唯一的配表数据：用 globalThis 保存，脚本包和引擎包各自打包时拿到的也是同一份 */
export function tableStore(): TableStore {
  const g = globalThis as unknown as Record<string, TableStore | undefined>;
  return (g[KEY] ??= new TableStore());
}

/** 曲线求值：关键点 [[t, v], ...] 按 t 线性插值，超出范围取两端的值 */
export function evalCurve(curve: readonly (readonly number[])[], t: number): number {
  if (!curve.length) return 0;
  if (t <= curve[0]![0]!) return curve[0]![1]!;
  for (let i = 1; i < curve.length; i++) {
    const [t1, v1] = curve[i]! as [number, number];
    if (t <= t1) {
      const [t0, v0] = curve[i - 1]! as [number, number];
      return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0 || 1);
    }
  }
  return curve[curve.length - 1]![1]!;
}
