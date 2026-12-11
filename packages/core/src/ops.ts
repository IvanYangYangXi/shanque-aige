// 场景批量编辑（scene_edit 的语义，docs/07 第 4 节）。一批操作要么全部生效，要么全部不生效。
import { newId } from './ids';
import { deepClone } from './json';
import { getComponentDef, listComponentDefs, normalizeComponent, type Issue, type Vec3 } from './schema';
import { canonicalEntity, type EntityData, type SceneDoc } from './scene';

export interface CreateOp { op: 'create'; ref?: string; name?: string; parent?: string | null; tags?: string[]; components?: Record<string, unknown> }
export interface UpdateOp { op: 'update'; id: string; name?: string; tags?: string[]; components?: Record<string, unknown>; set?: Record<string, unknown>; unset?: string[] }
export interface DeleteOp { op: 'delete'; id: string }
export interface ReparentOp { op: 'reparent'; id: string; parent: string | null }
export interface DuplicateOp { op: 'duplicate'; id: string; ref?: string; offset?: Vec3; name?: string }
export interface InstantiateOp { op: 'instantiate'; prefab: string }
export type EditOp = CreateOp | UpdateOp | DeleteOp | ReparentOp | DuplicateOp | InstantiateOp;

/** 单个实体的变化：before/after 为 null 分别表示新建/删除。 */
export interface EntityChange {
  id: string;
  before: EntityData | null;
  after: EntityData | null;
  beforeIndex: number;
  afterIndex: number;
}

export interface EditResult {
  changes: EntityChange[];
  /** create / duplicate 里的 ref → 新实体 id */
  refs: Record<string, string>;
  warnings: string[];
}

export type EditErrorCode = 'VALIDATION_FAILED' | 'NOT_FOUND';

export class EditError extends Error {
  constructor(readonly code: EditErrorCode, message: string, readonly details: Issue[] = []) {
    super(message);
    this.name = 'EditError';
  }
}

function availableComponents(): string {
  return listComponentDefs().map((d) => d.name).join('、');
}

function normalizeAll(comps: Record<string, unknown>, path: string, issues: Issue[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, data] of Object.entries(comps)) {
    const def = getComponentDef(name);
    if (!def) { issues.push({ path: path + '.' + name, reason: '未知组件；可用组件：' + availableComponents() }); continue; }
    const r = normalizeComponent(def, data, path + '.' + name);
    issues.push(...r.issues);
    out[name] = r.value;
  }
  return out;
}

function descendantsIn(list: EntityData[], id: string): string[] {
  const children = new Map<string, string[]>();
  for (const e of list) if (e.parent) (children.get(e.parent) ?? children.set(e.parent, []).get(e.parent)!).push(e.id);
  const out: string[] = [];
  const walk = (x: string) => { out.push(x); for (const c of children.get(x) ?? []) walk(c); };
  walk(id);
  return out;
}

function setPath(e: EntityData, path: string, value: unknown, where: string, issues: Issue[]): string | null {
  const seg = path.split('.');
  if (seg[0] === 'name' && seg.length === 1) {
    if (typeof value !== 'string') issues.push({ path: where, reason: 'name 必须是字符串' }); else e.name = value;
    return null;
  }
  if (seg[0] === 'tags' && seg.length === 1) {
    if (!Array.isArray(value) || !value.every((x) => typeof x === 'string')) issues.push({ path: where, reason: 'tags 必须是字符串数组' });
    else e.tags = value as string[];
    return null;
  }
  if (seg[0] !== 'components' || seg.length < 2) {
    issues.push({ path: where, reason: '只能修改 name、tags、components.<组件>[.<字段>]；改父实体请用 reparent' });
    return null;
  }
  const comp = seg[1]!;
  if (!getComponentDef(comp)) { issues.push({ path: where, reason: '未知组件 ' + comp + '；可用组件：' + availableComponents() }); return null; }
  if (seg.length === 2) { e.components[comp] = deepClone(value); return comp; }
  const obj = (e.components[comp] ??= {}) as Record<string, unknown>;
  let cur: Record<string, unknown> | unknown[] = obj;
  for (let i = 2; i < seg.length - 1; i++) {
    const k = seg[i]!;
    let nxt = (cur as Record<string, unknown>)[k];
    // 中间层还没有（例如旧数据里没有新加的字段）就创建；写入后会按 Schema 校验
    if (nxt === undefined && !Array.isArray(cur)) nxt = (cur as Record<string, unknown>)[k] = {};
    if (nxt === null || typeof nxt !== 'object') { issues.push({ path: where, reason: '路径不存在：' + seg.slice(0, i + 1).join('.') }); return null; }
    cur = nxt as Record<string, unknown>;
  }
  const last = seg[seg.length - 1]!;
  if (Array.isArray(cur)) {
    const n = Number(last);
    if (!Number.isInteger(n) || n < 0 || n >= cur.length) { issues.push({ path: where, reason: '数组下标越界：' + last }); return null; }
    cur[n] = deepClone(value);
  } else {
    (cur as Record<string, unknown>)[last] = deepClone(value);
  }
  return comp;
}

function unsetPath(e: EntityData, path: string, where: string, issues: Issue[]): string | null {
  const seg = path.split('.');
  if (seg[0] === 'tags' && seg.length === 1) { delete e.tags; return null; }
  if (seg[0] !== 'components' || seg.length < 2 || seg.length > 3) {
    issues.push({ path: where, reason: 'unset 只支持 components.<组件>（移除组件）或 components.<组件>.<字段>（恢复默认值）' });
    return null;
  }
  const comp = seg[1]!;
  if (!(comp in e.components)) { issues.push({ path: where, reason: '实体上没有组件 ' + comp }); return null; }
  if (seg.length === 2) { delete e.components[comp]; return null; }
  delete (e.components[comp] as Record<string, unknown>)[seg[2]!];
  return comp;
}

/**
 * 在场景上执行一批编辑操作。成功时原地修改 doc 并返回实体级变化；
 * 任一操作失败时抛出 EditError，doc 保持不变。
 */
export function applyEdit(doc: SceneDoc, ops: EditOp[]): EditResult {
  if (!Array.isArray(ops) || ops.length === 0) throw new EditError('VALIDATION_FAILED', 'ops 不能为空', [{ path: 'ops', reason: '至少需要一个操作' }]);
  const work = doc.entities.slice();
  const originals = new Map<string, { entity: EntityData | null; index: number }>();
  const refs: Record<string, string> = {};
  const issues: Issue[] = [];
  const warnings: string[] = [];

  const find = (id: string) => work.findIndex((e) => e.id === id);
  const touch = (id: string) => {
    if (originals.has(id)) return;
    const i = doc.entities.findIndex((e) => e.id === id);
    originals.set(id, { entity: i >= 0 ? doc.entities[i]! : null, index: i });
  };
  const resolve = (v: unknown): string | null => (v === null || v === undefined ? null : typeof v === 'string' ? (refs[v] ?? v) : String(v));
  const mustFind = (raw: unknown, where: string): number => {
    const id = resolve(raw);
    const i = id ? find(id) : -1;
    if (i < 0) throw new EditError('NOT_FOUND', '实体不存在：' + String(raw), [{ path: where, reason: '实体不存在，先用 scene_query 确认 id' }]);
    return i;
  };

  ops.forEach((op, n) => {
    const p = 'ops[' + n + ']';
    switch (op?.op) {
      case 'create': {
        if (op.ref !== undefined && (typeof op.ref !== 'string' || refs[op.ref])) issues.push({ path: p + '.ref', reason: 'ref 必须是本批次内唯一的字符串' });
        const parent = resolve(op.parent);
        if (parent && find(parent) < 0) issues.push({ path: p + '.parent', reason: '父实体不存在：' + parent });
        const comps = normalizeAll({ Transform: {}, ...(op.components ?? {}) }, p + '.components', issues);
        const id = newId('e');
        const e: EntityData = { id, name: typeof op.name === 'string' && op.name ? op.name : 'Entity', parent, components: comps };
        if (op.tags) e.tags = [...op.tags];
        touch(id);
        work.push(e);
        if (typeof op.ref === 'string') refs[op.ref] = id;
        break;
      }
      case 'update': {
        const i = mustFind(op.id, p + '.id');
        const e = deepClone(work[i]!);
        const dirty = new Set<string>();
        if (op.name !== undefined) setPath(e, 'name', op.name, p + '.name', issues);
        if (op.tags !== undefined) setPath(e, 'tags', op.tags, p + '.tags', issues);
        for (const [name, val] of Object.entries(op.components ?? {})) {
          if (val === null) { delete e.components[name]; continue; }
          if (!getComponentDef(name)) { issues.push({ path: p + '.components.' + name, reason: '未知组件；可用组件：' + availableComponents() }); continue; }
          if (typeof val !== 'object' || Array.isArray(val)) { issues.push({ path: p + '.components.' + name, reason: '组件数据必须是对象（或 null 表示移除）' }); continue; }
          e.components[name] = { ...((e.components[name] as object) ?? {}), ...deepClone(val) };
          dirty.add(name);
        }
        for (const [path, val] of Object.entries(op.set ?? {})) { const c = setPath(e, path, val, p + '.set["' + path + '"]', issues); if (c) dirty.add(c); }
        for (const path of op.unset ?? []) { const c = unsetPath(e, path, p + '.unset', issues); if (c) dirty.add(c); }
        for (const name of dirty) {
          if (!(name in e.components)) continue;
          const r = normalizeComponent(getComponentDef(name)!, e.components[name], p + '.' + name);
          issues.push(...r.issues);
          e.components[name] = r.value;
        }
        touch(e.id);
        work[i] = e;
        break;
      }
      case 'delete': {
        const i = mustFind(op.id, p + '.id');
        for (const id of descendantsIn(work, work[i]!.id)) { touch(id); work.splice(find(id), 1); }
        break;
      }
      case 'reparent': {
        const i = mustFind(op.id, p + '.id');
        const id = work[i]!.id;
        const parent = resolve(op.parent);
        if (parent !== null) {
          if (find(parent) < 0) { issues.push({ path: p + '.parent', reason: '父实体不存在：' + parent }); break; }
          if (descendantsIn(work, id).includes(parent)) { issues.push({ path: p + '.parent', reason: '不能把实体挂到自己或自己的后代下面' }); break; }
        }
        touch(id);
        work[i] = { ...work[i]!, parent };
        break;
      }
      case 'duplicate': {
        const i = mustFind(op.id, p + '.id');
        const ids = descendantsIn(work, work[i]!.id);
        const map = new Map(ids.map((x) => [x, newId('e')] as const));
        const offset = op.offset ?? [1, 0, 0];
        ids.forEach((oldId, k) => {
          const src = work[find(oldId)]!;
          const c = deepClone(src);
          c.id = map.get(oldId)!;
          c.parent = k === 0 ? src.parent : map.get(src.parent!) ?? src.parent;
          if (k === 0) {
            c.name = op.name ?? src.name + '_copy';
            const tr = c.components.Transform as { pos?: Vec3 } | undefined;
            if (tr?.pos) tr.pos = [tr.pos[0] + offset[0], tr.pos[1] + offset[1], tr.pos[2] + offset[2]];
          }
          touch(c.id);
          work.push(c);
        });
        if (typeof op.ref === 'string') refs[op.ref] = map.get(ids[0]!)!;
        break;
      }
      case 'instantiate':
        issues.push({ path: p, reason: 'M1 暂不支持预制体实例化，请用 create' });
        break;
      default:
        issues.push({ path: p + '.op', reason: '未知操作；可用：create、update、delete、reparent、duplicate' });
    }
  });

  if (issues.length) throw new EditError('VALIDATION_FAILED', '编辑校验失败（' + issues.length + ' 处）', issues);

  const changes: EntityChange[] = [];
  for (const [id, orig] of originals) {
    const fi = work.findIndex((e) => e.id === id);
    const after = fi >= 0 ? work[fi]! : null;
    const before = orig.entity;
    if (!before && !after) continue;
    if (before && after && JSON.stringify(canonicalEntity(before)) === JSON.stringify(canonicalEntity(after))) continue;
    changes.push({ id, before: before && deepClone(before), after: after && deepClone(after), beforeIndex: orig.index, afterIndex: fi });
  }
  if (changes.length === 0) warnings.push('这批操作没有产生任何变化');
  doc.entities = work;
  return { changes, refs, warnings };
}

/** 撤销（undo）或重做（redo）一组变化。 */
export function applyChanges(doc: SceneDoc, changes: EntityChange[], dir: 'undo' | 'redo'): void {
  const list = dir === 'undo' ? [...changes].reverse() : changes;
  for (const c of list) {
    const target = dir === 'undo' ? c.before : c.after;
    const index = dir === 'undo' ? c.beforeIndex : c.afterIndex;
    const cur = doc.entities.findIndex((e) => e.id === c.id);
    if (target === null) { if (cur >= 0) doc.entities.splice(cur, 1); }
    else if (cur >= 0) doc.entities[cur] = deepClone(target);
    else doc.entities.splice(Math.min(Math.max(index, 0), doc.entities.length), 0, deepClone(target));
  }
}

/** 对比两个版本的场景，得到实体级变化（用于外部改文件后的重载）。 */
export function diffScenes(a: SceneDoc, b: SceneDoc): EntityChange[] {
  const ai = new Map(a.entities.map((e, i) => [e.id, i] as const));
  const bi = new Map(b.entities.map((e, i) => [e.id, i] as const));
  const out: EntityChange[] = [];
  for (const [id, i] of ai) {
    const j = bi.get(id);
    const before = a.entities[i]!;
    const after = j === undefined ? null : b.entities[j]!;
    if (after && JSON.stringify(canonicalEntity(before)) === JSON.stringify(canonicalEntity(after))) continue;
    out.push({ id, before: deepClone(before), after: after && deepClone(after), beforeIndex: i, afterIndex: j ?? -1 });
  }
  for (const [id, j] of bi) if (!ai.has(id)) out.push({ id, before: null, after: deepClone(b.entities[j]!), beforeIndex: -1, afterIndex: j });
  return out;
}