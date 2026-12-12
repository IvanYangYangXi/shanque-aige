// 预制体（docs/03 第 4.2 节）：prefabs/*.prefab.json 保存一组实体（第一个是根）；
// 场景里的实例只保存 prefab（预制体 id）、自己的 Transform 和 overrides（按路径覆盖），不展开存储。
// 编辑器和运行时拿到的是展开后的实体：根实体 id 不变，子实体 id = 实例 id + "~" + 预制体里的实体 id。
import { newId } from './ids';
import { deepClone, toFileText } from './json';
import { defaultsOf, getComponentDef, normalizeComponent, type Issue } from './schema';
import { canonicalEntity, FormatError, type EntityData, type Override, type SceneDoc } from './scene';

export const PREFAB_FORMAT = 'aige.prefab/1';

export interface PrefabDoc {
  format: typeof PREFAB_FORMAT;
  /** 预制体 id（a_ + ULID），场景里的实例用它引用预制体；改文件名、移动文件都不影响 */
  id: string;
  name: string;
  /** 第一个是根实体（parent 为 null），其余实体的 parent 指向这个列表里的实体 */
  entities: EntityData[];
}

/** 按 id 或项目内路径（prefabs/xxx.prefab.json）找到预制体 */
export type PrefabResolver = (ref: string) => PrefabDoc | null;

/** applyEdit 的上下文：预制体解析等需要项目数据的能力 */
export interface EditContext {
  prefab?: PrefabResolver;
}

export const INSTANCE_SEP = '~';

export function childId(instance: string, local: string): string {
  return instance + INSTANCE_SEP + local;
}

/** 展开出来的子实体 id → { 实例 id, 预制体里的实体 id }；不是子实体返回 null */
export function splitChildId(id: string): { instance: string; local: string } | null {
  const i = id.indexOf(INSTANCE_SEP);
  return i > 0 ? { instance: id.slice(0, i), local: id.slice(i + 1) } : null;
}

export function parsePrefab(text: string): PrefabDoc {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { throw new FormatError('预制体文件不是合法 JSON：' + (e as Error).message); }
  const d = raw as Partial<PrefabDoc>;
  const issues: Issue[] = [];
  if (!d || typeof d !== 'object') throw new FormatError('预制体文件必须是对象');
  if (d.format !== PREFAB_FORMAT) issues.push({ path: 'format', reason: '必须是 ' + PREFAB_FORMAT });
  if (typeof d.id !== 'string' || !d.id) issues.push({ path: 'id', reason: '缺少预制体 id' });
  if (!Array.isArray(d.entities) || !d.entities.length) issues.push({ path: 'entities', reason: '至少要有一个实体（第一个是根）' });
  else {
    const ids = new Set<string>();
    d.entities.forEach((e, i) => {
      if (!e || typeof e.id !== 'string' || !e.id) issues.push({ path: 'entities[' + i + '].id', reason: '缺少实体 id' });
      else if (e.id.includes(INSTANCE_SEP)) issues.push({ path: 'entities[' + i + '].id', reason: '实体 id 不能包含 ' + INSTANCE_SEP });
      else if (ids.has(e.id)) issues.push({ path: 'entities[' + i + '].id', reason: '实体 id 重复：' + e.id });
      else ids.add(e.id);
      if (e && (typeof e.components !== 'object' || e.components === null)) issues.push({ path: 'entities[' + i + '].components', reason: '必须是对象' });
      if (e?.prefab) issues.push({ path: 'entities[' + i + '].prefab', reason: '暂不支持预制体嵌套' });
    });
    if (d.entities[0]?.parent) issues.push({ path: 'entities[0].parent', reason: '第一个实体是根，parent 必须是 null' });
    d.entities.forEach((e, i) => {
      if (i === 0 || !e) return;
      if (!e.parent || !ids.has(e.parent)) issues.push({ path: 'entities[' + i + '].parent', reason: '子实体的 parent 必须是预制体里的实体' });
    });
  }
  if (issues.length) throw new FormatError('预制体文件格式错误', issues);
  const doc = d as PrefabDoc;
  doc.name = typeof doc.name === 'string' && doc.name ? doc.name : doc.entities[0]!.name || 'Prefab';
  for (const e of doc.entities) { e.name ??= ''; e.parent ??= null; }
  return doc;
}

export function serializePrefab(doc: PrefabDoc): string {
  return toFileText({ format: PREFAB_FORMAT, id: doc.id, name: doc.name, entities: doc.entities.map(canonicalEntity) });
}

/**
 * 从场景里的一个实体（含全部子实体）生成预制体。根实体的 Transform 留在实例上，
 * 预制体里的根 Transform 写成默认值；实体 id 全部重新生成。
 */
export function makePrefab(list: EntityData[], rootId: string, name?: string): { prefab: PrefabDoc; rootTransform: Record<string, unknown> | undefined } {
  const children = new Map<string, EntityData[]>();
  for (const e of list) if (e.parent) (children.get(e.parent) ?? children.set(e.parent, []).get(e.parent)!).push(e);
  const root = list.find((e) => e.id === rootId);
  if (!root) throw new FormatError('实体不存在：' + rootId);
  if (root.prefab) throw new FormatError(root.name + ' 已经是预制体实例，暂不支持预制体嵌套');
  const map = new Map<string, string>();
  const out: EntityData[] = [];
  const walk = (e: EntityData, parent: string | null) => {
    if (e.prefab) throw new FormatError(e.name + ' 是预制体实例，暂不支持预制体嵌套');
    const id = newId('e');
    map.set(e.id, id);
    const c: EntityData = { id, name: e.name, parent, components: deepClone(e.components) };
    if (e.tags?.length) c.tags = [...e.tags];
    out.push(c);
    for (const ch of children.get(e.id) ?? []) walk(ch, id);
  };
  walk(root, null);
  const rootTransform = deepClone(root.components.Transform) as Record<string, unknown> | undefined;
  const td = getComponentDef('Transform');
  out[0]!.components.Transform = td ? defaultsOf(td) : { pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] };
  return { prefab: { format: PREFAB_FORMAT, id: newId('a'), name: name || root.name || 'Prefab', entities: out }, rootTransform };
}

function setDeep(obj: Record<string, unknown>, seg: string[], value: unknown, where: string, issues: Issue[]): void {
  let cur: Record<string, unknown> = obj;
  for (let i = 0; i < seg.length - 1; i++) {
    const k = seg[i]!;
    if (cur[k] === undefined || cur[k] === null) cur[k] = {};
    if (typeof cur[k] !== 'object') { issues.push({ path: where, reason: '路径不存在：' + seg.slice(0, i + 1).join('.') }); return; }
    cur = cur[k] as Record<string, unknown>;
  }
  const last = seg[seg.length - 1]!;
  if (Array.isArray(cur)) {
    const n = Number(last);
    if (!Number.isInteger(n) || n < 0 || n >= cur.length) { issues.push({ path: where, reason: '数组下标越界：' + last }); return; }
    cur[n] = deepClone(value);
  } else cur[last] = deepClone(value);
}

/** 把一条覆盖应用到组件表上：path 是 components.<组件> 或 components.<组件>.<字段>[.<子字段>] */
export function applyOverride(comps: Record<string, unknown>, o: Override, where: string, issues: Issue[]): void {
  const seg = String(o.path ?? '').split('.');
  if (seg[0] !== 'components' || seg.length < 2 || !seg[1]) { issues.push({ path: where, reason: '覆盖路径必须是 components.<组件>[.<字段>]，实例的 Transform 直接改实例本身' }); return; }
  if (!getComponentDef(seg[1])) { issues.push({ path: where, reason: '未知组件 ' + seg[1] }); return; }
  if (seg.length === 2) { comps[seg[1]] = deepClone(o.value); return; }
  if (!comps[seg[1]]) comps[seg[1]] = {};
  setDeep(comps[seg[1]] as Record<string, unknown>, seg.slice(2), o.value, where, issues);
}

/** 展开一个实例：返回根实体（id 不变）和全部子实体。预制体不存在时只返回实例本身。 */
export function expandInstance(inst: EntityData, prefab: PrefabDoc | null, issues: Issue[] = []): EntityData[] {
  if (!inst.prefab) return [inst];
  if (!prefab) { issues.push({ path: inst.name, reason: '预制体不存在：' + inst.prefab }); return [inst]; }
  const rootLocal = prefab.entities[0]!.id;
  const out: EntityData[] = [];
  for (const pe of prefab.entities) {
    const isRoot = pe.id === rootLocal;
    const comps = deepClone(pe.components);
    if (isRoot) comps.Transform = deepClone(inst.components.Transform ?? pe.components.Transform ?? {});
    (inst.overrides ?? []).forEach((o, i) => { if ((o.entity ?? rootLocal) === pe.id) applyOverride(comps, o, inst.name + '.overrides[' + i + ']', issues); });
    if (isRoot) {
      out.push({ ...inst, components: comps });
    } else {
      const e: EntityData = { id: childId(inst.id, pe.id), name: pe.name, parent: pe.parent === rootLocal ? inst.id : childId(inst.id, pe.parent!), components: comps, fromInstance: inst.id };
      if (pe.tags?.length) e.tags = [...pe.tags];
      if (inst.hidden) e.hidden = true;
      out.push(e);
    }
  }
  for (const o of inst.overrides ?? []) if (o.entity && !prefab.entities.some((e) => e.id === o.entity)) issues.push({ path: inst.name + '.overrides', reason: '覆盖指向的实体在预制体里不存在了：' + o.entity });
  return out;
}

/** 展开整个场景（给编辑器视图和运行时用；不写盘） */
export function expandScene(doc: SceneDoc, resolve: PrefabResolver, issues: Issue[] = []): SceneDoc {
  if (!doc.entities.some((e) => e.prefab)) return doc;
  return { ...doc, entities: doc.entities.flatMap((e) => (e.prefab ? expandInstance(e, resolve(e.prefab), issues) : [e])) };
}

/** 设置一条覆盖：同一目标、同一路径（或它下面的路径）的旧覆盖会被替换 */
export function setOverride(e: EntityData, path: string, value: unknown, entity?: string): void {
  const list = (e.overrides ?? []).filter((o) => (o.entity ?? undefined) !== entity || (o.path !== path && !o.path.startsWith(path + '.')));
  const o: Override = { path, value: deepClone(value) };
  if (entity) o.entity = entity;
  list.push(o);
  e.overrides = list;
}

/** 去掉一条覆盖（还原为预制体的值）；返回去掉了几条 */
export function removeOverride(e: EntityData, path: string, entity?: string): number {
  const before = e.overrides?.length ?? 0;
  e.overrides = (e.overrides ?? []).filter((o) => (o.entity ?? undefined) !== entity || (o.path !== path && !o.path.startsWith(path + '.')));
  if (!e.overrides.length) delete e.overrides;
  return before - (e.overrides?.length ?? 0);
}

interface InstanceUpdate { components?: Record<string, unknown>; set?: Record<string, unknown>; unset?: string[] }

/**
 * 对实例的修改（scene_edit 的 update）：Transform（根实体）直接改实例；其他组件的修改记成覆盖。
 * local 为 null 表示改根实体，否则是预制体里的子实体 id。修改后按 Schema 校验展开结果。
 */
export function updateInstance(e: EntityData, local: string | null, op: InstanceUpdate, prefab: PrefabDoc, where: string, issues: Issue[]): void {
  const rootLocal = prefab.entities[0]!.id;
  const target = local ?? rootLocal;
  const pe = prefab.entities.find((x) => x.id === target);
  if (!pe) { issues.push({ path: where + '.id', reason: '预制体里没有这个子实体：' + target }); return; }
  const entity = local && local !== rootLocal ? local : undefined;
  const isRoot = !entity;
  const has = (comp: string) => comp in pe.components || (e.overrides ?? []).some((o) => (o.entity ?? undefined) === entity && o.path === 'components.' + comp);
  for (const [name, val] of Object.entries(op.components ?? {})) {
    const p = where + '.components.' + name;
    if (!getComponentDef(name)) { issues.push({ path: p, reason: '未知组件' }); continue; }
    if (name === 'Transform' && isRoot) {
      if (val === null) { issues.push({ path: p, reason: '实例不能移除 Transform' }); continue; }
      e.components.Transform = { ...((e.components.Transform as object) ?? {}), ...deepClone(val as object) };
      continue;
    }
    if (val === null) {
      if (name in pe.components) issues.push({ path: p, reason: '不能在实例上移除预制体自带的组件 ' + name + '；需要的话请修改预制体' });
      else removeOverride(e, 'components.' + name, entity);
      continue;
    }
    if (typeof val !== 'object' || Array.isArray(val)) { issues.push({ path: p, reason: '组件数据必须是对象（或 null 表示移除）' }); continue; }
    if (has(name)) for (const [k, v] of Object.entries(val as object)) setOverride(e, 'components.' + name + '.' + k, v, entity);
    else setOverride(e, 'components.' + name, val, entity);
  }
  for (const [path, val] of Object.entries(op.set ?? {})) {
    const seg = path.split('.');
    const p = where + '.set["' + path + '"]';
    if (seg[0] !== 'components' || seg.length < 2) { issues.push({ path: p, reason: isRoot ? '实例只能修改 name、folder、hidden、tags 和 components.<组件>[.<字段>]' : '预制体实例的子实体只能修改 components.<组件>.<字段>（记为覆盖）' }); continue; }
    if (seg[1] === 'Transform' && isRoot) { setDeep(e.components, seg.slice(1), val, p, issues); continue; }
    if (!getComponentDef(seg[1]!)) { issues.push({ path: p, reason: '未知组件 ' + seg[1] }); continue; }
    setOverride(e, path, val, entity);
  }
  for (const path of op.unset ?? []) {
    const p = where + '.unset';
    if (path.startsWith('components.Transform') && isRoot) {
      const seg = path.split('.');
      if (seg.length === 3 && e.components.Transform) delete (e.components.Transform as Record<string, unknown>)[seg[2]!];
      else issues.push({ path: p, reason: '实例的 Transform 只能按字段恢复默认值' });
      continue;
    }
    if (!removeOverride(e, path, entity)) issues.push({ path: p, reason: '没有这个覆盖项：' + path + '（预制体自带的组件不能在实例上移除）' });
  }
  validateInstance(e, prefab, where, issues);
}

/** 按 Schema 校验实例展开后的组件（覆盖的值是否合法） */
export function validateInstance(e: EntityData, prefab: PrefabDoc, where: string, issues: Issue[]): void {
  const expanded = expandInstance(e, prefab, issues);
  for (const x of expanded) {
    for (const [name, data] of Object.entries(x.components)) {
      const def = getComponentDef(name);
      if (!def) { issues.push({ path: where + '.' + x.name + '.' + name, reason: '未知组件' }); continue; }
      const r = normalizeComponent(def, data, where + '.' + x.name + '.' + name);
      issues.push(...r.issues);
      if (x.id === e.id && name === 'Transform') e.components.Transform = r.value;
    }
  }
}
