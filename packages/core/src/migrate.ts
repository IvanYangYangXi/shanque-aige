// 热重载时的组件数据迁移（docs/04 第 13.5 节的迁移表）。纯函数，Node 里也能跑。
import { deepClone } from './json';
import type { ComponentDef, FieldDef } from './schema';

export interface MigrationLog { level: 'info' | 'warn'; msg: string }

/** 一个组件里需要改动的字段 */
export interface ComponentMigration {
  name: string;
  added: string[];
  removed: string[];
  /** 类型变了，重置为默认值 */
  retyped: string[];
  /** enum 字段：当前值不在新选项里时重置 */
  enumFields: string[];
}

export interface MigrationPlan {
  components: ComponentMigration[];
  /** 定义被删除的组件（数据留在实体上） */
  removedComponents: string[];
  addedComponents: string[];
}

const sameType = (a: FieldDef, b: FieldDef) => a.kind === b.kind && (a.kind !== 'assetRef' || a.assetKind === b.assetKind);

/** 比较新旧两版项目组件定义，得出迁移计划 */
export function planMigration(oldDefs: readonly ComponentDef[], newDefs: readonly ComponentDef[]): MigrationPlan {
  const oldMap = new Map(oldDefs.map((d) => [d.name, d]));
  const newMap = new Map(newDefs.map((d) => [d.name, d]));
  const components: ComponentMigration[] = [];
  for (const n of newDefs) {
    const o = oldMap.get(n.name);
    if (!o) continue;
    const m: ComponentMigration = { name: n.name, added: [], removed: [], retyped: [], enumFields: [] };
    for (const k of n.order) {
      const of = o.fields[k], nf = n.fields[k]!;
      if (!of) m.added.push(k);
      else if (!sameType(of, nf)) m.retyped.push(k);
      else if (nf.kind === 'enum') m.enumFields.push(k);
    }
    for (const k of o.order) if (!(k in n.fields)) m.removed.push(k);
    if (m.added.length || m.removed.length || m.retyped.length || m.enumFields.length) components.push(m);
  }
  return {
    components,
    removedComponents: oldDefs.filter((d) => !newMap.has(d.name)).map((d) => d.name),
    addedComponents: newDefs.filter((d) => !oldMap.has(d.name)).map((d) => d.name),
  };
}

/** 迁移一个组件实例（原地修改）。返回改动的字段 */
export function migrateComponentData(data: Record<string, unknown>, def: ComponentDef, m: ComponentMigration): { added: string[]; removed: string[]; reset: string[] } {
  const r = { added: [] as string[], removed: [] as string[], reset: [] as string[] };
  for (const k of m.added) if (!(k in data)) { data[k] = deepClone(def.fields[k]!.default); r.added.push(k); }
  for (const k of m.removed) if (k in data) { delete data[k]; r.removed.push(k); }
  for (const k of m.retyped) { data[k] = deepClone(def.fields[k]!.default); r.reset.push(k); }
  for (const k of m.enumFields) {
    const f = def.fields[k]!;
    if (!f.options!.includes(data[k] as string)) { data[k] = deepClone(f.default); r.reset.push(k); }
  }
  // 补上数据里缺的字段（例如旧数据本来就不完整）
  for (const k of def.order) if (!(k in data)) data[k] = deepClone(def.fields[k]!.default);
  return r;
}

/**
 * 按计划迁移一组实体的组件数据（entities 里每项是“组件名 → 数据”的 Map）。
 * 返回日志：新增 / 删除字段记 info；类型变了、enum 重置、删除组件定义记 warn（带受影响的实体数）。
 */
export function migrateEntities(
  entities: Iterable<{ components: Map<string, Record<string, unknown>> }>,
  newDefs: readonly ComponentDef[],
  plan: MigrationPlan,
): MigrationLog[] {
  const defs = new Map(newDefs.map((d) => [d.name, d]));
  const byComp = new Map(plan.components.map((m) => [m.name, m]));
  const resetCount = new Map<string, number>();
  const removedCount = new Map<string, number>();
  const list = [...entities];
  for (const e of list) {
    for (const [name, data] of e.components) {
      if (plan.removedComponents.includes(name)) { removedCount.set(name, (removedCount.get(name) ?? 0) + 1); continue; }
      const m = byComp.get(name);
      const def = defs.get(name);
      if (!m || !def) continue;
      const r = migrateComponentData(data, def, m);
      for (const k of r.reset) resetCount.set(name + '.' + k, (resetCount.get(name + '.' + k) ?? 0) + 1);
    }
  }
  const logs: MigrationLog[] = [];
  for (const m of plan.components) {
    if (m.added.length) logs.push({ level: 'info', msg: m.name + ' 新增字段 ' + m.added.join('、') });
    if (m.removed.length) logs.push({ level: 'info', msg: m.name + ' 删除字段 ' + m.removed.join('、') });
  }
  for (const [k, n] of resetCount) {
    const [comp, field] = k.split('.');
    const m = byComp.get(comp!)!;
    logs.push({ level: 'warn', msg: (m.retyped.includes(field!) ? '字段类型变了，' : 'enum 当前值不在新选项里，') + '已重置为默认值：' + k + '（' + n + ' 个实体）' });
  }
  for (const [name, n] of removedCount) logs.push({ level: 'warn', msg: '组件 ' + name + ' 的定义被删除：数据留在 ' + n + ' 个实体上，不再被任何系统处理；重新定义同名组件后恢复' });
  return logs;
}
