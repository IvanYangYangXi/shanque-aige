// 配表只读 API（docs/04 第 4 节 tables）。数据由引擎在运行开始时装入，配表改动后立即替换，不需要重启。
// 用法：
//   import { tables } from '@aige/sdk';
//   const row = tables.get('monsters', 'slime_small');   // 找不到返回 undefined
//   for (const r of tables.rows('monsters')) { ... }      // 按 id 排序
// 行类型可以用 interface 声明（T 只要求是对象）：tables.get<MonsterRow>('monsters', id)。
// 拿到的行是冻结的只读对象，不要缓存到组件里：配表热更新后要重新 get 才能拿到新数值。
import { evalCurve, tableStore, type TableRow } from '@aige/tables';

export type { TableRow };
export { evalCurve };

export const tables = {
  /** 按 id 取一行；表或行不存在时返回 undefined */
  get<T extends object = TableRow>(table: string, id: string): T | undefined {
    return tableStore().get(table, id) as T | undefined;
  },
  /** 按 id 取一行；不存在时抛错（错误信息带表名和 id，方便定位） */
  require<T extends object = TableRow>(table: string, id: string): T {
    const r = tableStore().get(table, id) as T | undefined;
    if (!r) throw new Error('配表 ' + table + ' 里没有 id 为 ' + id + ' 的行');
    return r;
  },
  /** 一张表的全部行（按 id 排序）；表不存在时返回空数组 */
  rows<T extends object = TableRow>(table: string): readonly T[] {
    return tableStore().rows(table) as readonly T[];
  },
  /** 表（或表里的某一行）是否存在 */
  has(table: string, id?: string): boolean {
    return tableStore().has(table, id);
  },
  /** 已装入的表名 */
  names(): string[] {
    return tableStore().tables();
  },
  /** 数据版本：每次配表热更新加 1 */
  get version(): number {
    return tableStore().version;
  },
  /** 配表热更新时回调（参数是变化的表名）；返回取消函数 */
  onChange(fn: (tables: string[]) => void): () => void {
    return tableStore().onChange(fn);
  },
};