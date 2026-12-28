import {type SequenceClip,validSequenceClip} from './motion';
// 场景批量编辑（scene_edit 的语义，docs/07 第 4 节）。一批操作要么全部生效，要么全部不生效。
import type { WorldSettings } from './world/format';
import { roadOwner, syncRoadLinks } from './world/road-links';
import { newId } from './ids';
import { deepClone } from './json';
import { fillEntityDefaults, getComponentDef, listComponentDefs, normalizeComponent, type Issue, type Vec3 } from './schema';
import { canonicalEntity, type EntityData, type SceneDoc } from './scene';
import { compose, decompose, invert, multiply, type Mat4 } from './transform';
import { splitChildId, updateInstance, validateInstance, type EditContext } from './prefab';

export interface CreateOp { op: 'create'; ref?: string; name?: string; parent?: string | null; folder?: string; hidden?: boolean; tags?: string[]; components?: Record<string, unknown> }
export interface UpdateOp { op: 'update'; id: string; name?: string; folder?: string | null; hidden?: boolean; tags?: string[]; components?: Record<string, unknown>; set?: Record<string, unknown>; unset?: string[] }
export interface DeleteOp { op: 'delete'; id: string }
/** keepWorld=true：保持世界位置、旋转、缩放不变（重新计算本地变换）；默认保持本地变换 */
export interface ReparentOp { op: 'reparent'; id: string; parent: string | null; keepWorld?: boolean; folder?: string | null }
/** 打组：新建一个空实体放在这些实体的中心，把它们挂到下面（保持世界变换） */
export interface GroupOp { op: 'group'; ids: string[]; ref?: string; name?: string }
/** 解组：把子实体挂回组的父实体（保持世界变换），删除组。只能解只有 Transform 组件的空实体 */
export interface UngroupOp { op: 'ungroup'; id: string }
/**
 * 大纲文件夹（只用于整理，存在场景 settings.outlinerFolders 里，空文件夹也会保存）：
 * create 新建；rename 把 path 改成 to（里面的实体和子文件夹跟着改）；delete 删除文件夹，里面的实体移到上一级文件夹
 */
export interface FolderOp { op: 'folder'; action: 'create' | 'rename' | 'delete'; path: string; to?: string }
export interface DuplicateOp { op: 'duplicate'; id: string; ref?: string; offset?: Vec3; name?: string }
/**
 * 实例化预制体：prefab 是预制体 id 或路径（prefabs/xxx.prefab.json）；at 是实例的 Transform；
 * overrides 按路径覆盖预制体里的值（entity 指定子实体，不写表示根实体）。场景里只保存 prefab + overrides，不展开
 */
export interface InstantiateOp { op: 'instantiate'; prefab: string; ref?: string; name?: string; parent?: string | null; folder?: string; tags?: string[]; at?: { pos?: Vec3; rot?: Vec3; scale?: Vec3 }; overrides?: { path: string; value: unknown; entity?: string }[]; snap?: string }
export type EditOp = {op:'sequenceClips'; clips:SequenceClip[]} | {op:'cameraCuts'; cuts:import('./motion').CameraCut[]} | CreateOp | UpdateOp | DeleteOp | ReparentOp | GroupOp | UngroupOp | FolderOp | DuplicateOp | InstantiateOp;

/** 单个实体的变化：before/after 为 null 分别表示新建/删除。 */
export interface EntityChange {
  id: string;
  before: EntityData | null;
  after: EntityData | null;
  beforeIndex: number;
  afterIndex: number;
}

/** 场景设置的变化（目前只有大纲文件夹） */
export interface SettingsChange { before: Record<string, unknown>; after: Record<string, unknown> }

export interface EditResult {
  changes: EntityChange[];
  settings?: SettingsChange;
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
  if (seg[0] === 'folder' && seg.length === 1) {
    const f = normFolder(value);
    if (f === undefined) issues.push({ path: where, reason: 'folder 必须是文件夹路径字符串（用 / 分隔）或 null' });
    else if (e.parent) issues.push({ path: where, reason: '只有根实体可以放进大纲文件夹；子实体跟随父实体' });
    else if (f) e.folder = f; else delete e.folder;
    return null;
  }
  if (seg[0] === 'hidden' && seg.length === 1) {
    if (typeof value !== 'boolean') issues.push({ path: where, reason: 'hidden 必须是 true 或 false' });
    else if (value) e.hidden = true; else delete e.hidden;
    return null;
  }
  if (seg[0] === 'tags' && seg.length === 1) {
    if (!Array.isArray(value) || !value.every((x) => typeof x === 'string')) issues.push({ path: where, reason: 'tags 必须是字符串数组' });
    else e.tags = value as string[];
    return null;
  }
  if (seg[0] !== 'components' || seg.length < 2) {
    issues.push({ path: where, reason: '只能修改 name、folder、hidden、tags、components.<组件>[.<字段>]；改父实体请用 reparent' });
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

/** 规范化文件夹路径：去掉首尾和重复的 /；空字符串或 null 表示不在文件夹里（返回 ''），格式不对返回 undefined */
export function normFolder(v: unknown): string | undefined {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v !== 'string') return undefined;
  const p = v.split('/').map((s) => s.trim()).filter(Boolean);
  if (p.some((s) => /[\\:*?"<>|]/.test(s))) return undefined;
  return p.join('/');
}

const trsOf = (e: EntityData) => (e.components.Transform ?? {}) as { pos?: number[]; rot?: number[]; scale?: number[] };

/** 实体的世界矩阵（沿父链相乘） */
function worldMatrix(list: EntityData[], id: string | null, guard = 0): Mat4 {
  if (!id || guard > 256) return compose({});
  const e = list.find((x) => x.id === id);
  if (!e) return compose({});
  return multiply(worldMatrix(list, e.parent, guard + 1), compose(trsOf(e) as never));
}

/** 把实体的本地变换改成“挂到 newParent 下后世界变换不变” */
function keepWorldTransform(list: EntityData[], e: EntityData, newParent: string | null): EntityData {
  const world = worldMatrix(list, e.id);
  const local = multiply(invert(worldMatrix(list, newParent)), world);
  const d = decompose(local);
  const tr = { ...trsOf(e), pos: d.pos, rot: d.rot, scale: d.scale };
  return { ...e, components: { ...e.components, Transform: tr } };
}

/**
 * 在场景上执行一批编辑操作。成功时原地修改 doc 并返回实体级变化；
 * 任一操作失败时抛出 EditError，doc 保持不变。
 */
export function applyEdit(doc: SceneDoc, ops: EditOp[], ctx: EditContext = {}): EditResult {
  if (!Array.isArray(ops) || ops.length === 0) throw new EditError('VALIDATION_FAILED', 'ops 不能为空', [{ path: 'ops', reason: '至少需要一个操作' }]);
  const work = doc.entities.slice();
  const originals = new Map<string, { entity: EntityData | null; index: number }>();
  const refs: Record<string, string> = {};
  const issues: Issue[] = [];
  const warnings: string[] = [];

  const find = (id: string) => work.findIndex((e) => e.id === id);
  let clips:SequenceClip[]|undefined;
  let cuts:import('./motion').CameraCut[]|undefined;
  const settingsBefore = deepClone(doc.settings ?? {});
  let folders = new Set<string>(Array.isArray(doc.settings?.outlinerFolders) ? (doc.settings.outlinerFolders as string[]) : []);
  const under = (f: string | undefined, p: string) => !!f && (f === p || f.startsWith(p + '/'));
  const touch = (id: string) => {
    if (originals.has(id)) return;
    const i = doc.entities.findIndex((e) => e.id === id);
    originals.set(id, { entity: i >= 0 ? doc.entities[i]! : null, index: i });
  };
  const resolve = (v: unknown): string | null => (v === null || v === undefined ? null : typeof v === 'string' ? (refs[v] ?? v) : String(v));
  const mustFind = (raw: unknown, where: string): number => {
    const id = resolve(raw);
    const i = id ? find(id) : -1;
    if (i < 0 && id && splitChildId(id)) throw new EditError('VALIDATION_FAILED', '预制体实例的子实体不能单独做这个操作：' + id, [{ path: where, reason: '子实体只能用 update 修改组件字段（记为覆盖）；要删除或移动请操作整个实例，或者修改预制体' }]);
    if (i < 0) throw new EditError('NOT_FOUND', '实体不存在：' + String(raw), [{ path: where, reason: '实体不存在，先用 scene_query 确认 id' }]);
    return i;
  };

  ops.forEach((op, n) => {
    const p = 'ops[' + n + ']';
    switch (op?.op) {
      case 'sequenceClips':{
        if(!Array.isArray(op.clips) || op.clips.some(c=>!validSequenceClip(c) ||
          (c.entity!==undefined && !work.some(e=>e.id===c.entity && e.components[c.kind==='audio'?'AudioSource':'Model']))) ||
          new Set(op.clips.map(c=>c.id)).size!==op.clips.length)
          issues.push({path:p,reason:'无效的骨骼或音频片段'});
        else clips=deepClone(op.clips);
        break;
      }
      case 'cameraCuts': {
        if(!Array.isArray(op.cuts) || op.cuts.some((c,i)=>!c || !Number.isFinite(c.time) || c.time<0 || (c.blend!==undefined && (!Number.isFinite(c.blend) || c.blend<0)) ||
          (i>0 && c.time<=op.cuts[i-1]!.time) || !work.find(e=>e.id===c.camera)?.components.Camera))
          issues.push({path:p,reason:'镜头切换需要有效相机和递增的时间'});
        else cuts=op.cuts.map(({time,camera})=>({time,camera}));
        break;
      }
      case 'create': {
        if (op.ref !== undefined && (typeof op.ref !== 'string' || refs[op.ref])) issues.push({ path: p + '.ref', reason: 'ref 必须是本批次内唯一的字符串' });
        const parent = resolve(op.parent);
        if (parent && find(parent) < 0) issues.push({ path: p + '.parent', reason: '父实体不存在：' + parent });
        const comps = normalizeAll({ Transform: {}, ...(op.components ?? {}) }, p + '.components', issues);
        const id = newId('e');
        const e: EntityData = { id, name: typeof op.name === 'string' && op.name ? op.name : 'Entity', parent, components: comps };
        if (op.tags) e.tags = [...op.tags];
        if (op.folder !== undefined) setPath(e, 'folder', op.folder, p + '.folder', issues);
        if (op.hidden !== undefined) setPath(e, 'hidden', op.hidden, p + '.hidden', issues);
        touch(id);
        work.push(e);
        if (typeof op.ref === 'string') refs[op.ref] = id;
        break;
      }
      case 'update': {
        // 预制体实例（根或展开出来的子实体）：组件的修改记成覆盖
        const child = splitChildId(resolve(op.id) ?? '');
        const ii = child ? find(child.instance) : -1;
        if (child && ii < 0) throw new EditError('NOT_FOUND', '实体不存在：' + String(op.id), [{ path: p + '.id', reason: '所属的预制体实例不存在' }]);
        const inst = ii >= 0 ? work[ii]! : work[mustFind(op.id, p + '.id')]!;
        if (inst.prefab) {
          const pf = ctx.prefab?.(inst.prefab) ?? null;
          if (!pf) { issues.push({ path: p + '.id', reason: '预制体不存在：' + inst.prefab + '（先修复预制体文件或删除这个实例）' }); break; }
          const e = deepClone(inst);
          if (child) {
            if (op.name !== undefined || op.tags !== undefined || op.folder !== undefined || op.hidden !== undefined) issues.push({ path: p, reason: '预制体实例的子实体只能修改组件字段；改名请修改预制体' });
          } else {
            if (op.name !== undefined) setPath(e, 'name', op.name, p + '.name', issues);
            if (op.tags !== undefined) setPath(e, 'tags', op.tags, p + '.tags', issues);
            if (op.folder !== undefined) setPath(e, 'folder', op.folder, p + '.folder', issues);
            if (op.hidden !== undefined) setPath(e, 'hidden', op.hidden, p + '.hidden', issues);
            const plain: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(op.set ?? {})) if (!k.startsWith('components.')) setPath(e, k, v, p + '.set["' + k + '"]', issues); else plain[k] = v;
            updateInstance(e, null, { components: op.components, set: plain, unset: op.unset }, pf, p, issues);
          }
          if (child) updateInstance(e, child.local, op, pf, p, issues);
          touch(e.id);
          work[ii >= 0 ? ii : find(inst.id)] = e;
          break;
        }
        const i = find(inst.id);
        const e = deepClone(work[i]!);
        const dirty = new Set<string>();
        if (op.name !== undefined) setPath(e, 'name', op.name, p + '.name', issues);
        if (op.tags !== undefined) setPath(e, 'tags', op.tags, p + '.tags', issues);
        if (op.folder !== undefined) setPath(e, 'folder', op.folder, p + '.folder', issues);
        if (op.hidden !== undefined) setPath(e, 'hidden', op.hidden, p + '.hidden', issues);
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
        fillEntityDefaults(e.components as Record<string, unknown>); // 没改到的项目 / 模块组件也补齐缺的字段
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
        let moved = op.keepWorld ? keepWorldTransform(work, work[i]!, parent) : { ...work[i]! };
        moved = { ...moved, parent };
        if (parent) delete moved.folder; // 子实体跟随父实体，不单独放文件夹
        else if (op.folder !== undefined) { const f = normFolder(op.folder); if (f === undefined) issues.push({ path: p + '.folder', reason: 'folder 格式不对' }); else if (f) moved.folder = f; else delete moved.folder; }
        work[i] = moved;
        break;
      }
      case 'group': {
        if (!Array.isArray(op.ids) || op.ids.length === 0) { issues.push({ path: p + '.ids', reason: '至少需要一个实体' }); break; }
        const idx = op.ids.map((x, k) => mustFind(x, p + '.ids[' + k + ']'));
        // 已经选了祖先时，后代跟着走，不单独处理
        const ids = idx.map((k) => work[k]!.id);
        const top = ids.filter((x) => !ids.some((y) => y !== x && descendantsIn(work, y).includes(x)));
        const parents = new Set(top.map((x) => work[find(x)]!.parent));
        const parent = parents.size === 1 ? [...parents][0]! : null;
        const first = work[find(top[0]!)]!;
        // 组放在这些实体世界位置的中心（换算到组父级的本地坐标）
        const wp = top.map((x) => { const m = worldMatrix(work, x); return [m[12]!, m[13]!, m[14]!]; });
        const c = [0, 1, 2].map((k) => wp.reduce((s, v) => s + v[k]!, 0) / wp.length);
        const lc = decompose(multiply(invert(worldMatrix(work, parent)), compose({ pos: c as [number, number, number] }))).pos;
        const gid = newId('e');
        const g: EntityData = { id: gid, name: typeof op.name === 'string' && op.name ? op.name : 'Group', parent, components: { Transform: { pos: lc, rot: [0, 0, 0], scale: [1, 1, 1] } } };
        if (!parent && first.folder) g.folder = first.folder;
        touch(gid);
        work.splice(find(first.id), 0, g);
        for (const x of top) {
          const k = find(x);
          touch(x);
          const moved = { ...keepWorldTransform(work, work[k]!, gid), parent: gid };
          delete moved.folder;
          work[k] = moved;
        }
        if (typeof op.ref === 'string') refs[op.ref] = gid;
        break;
      }
      case 'ungroup': {
        const i = mustFind(op.id, p + '.id');
        const g = work[i]!;
        const extra = Object.keys(g.components).filter((k) => k !== 'Transform');
        if (extra.length) { issues.push({ path: p + '.id', reason: g.name + ' 带有组件 ' + extra.join('、') + '，不是组，不能解组' }); break; }
        for (const ch of work.filter((x) => x.parent === g.id)) {
          const k = find(ch.id);
          touch(ch.id);
          const moved = { ...keepWorldTransform(work, ch, g.parent), parent: g.parent };
          if (!g.parent && g.folder) moved.folder = g.folder;
          work[k] = moved;
        }
        touch(g.id);
        work.splice(find(g.id), 1);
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
      case 'folder': {
        const path = normFolder(op.path);
        if (!path) { issues.push({ path: p + '.path', reason: '文件夹路径不能为空，用 / 分隔，不能包含 \\ : * ? " < > |' }); break; }
        if (op.action === 'create') {
          const seg = path.split('/');
          for (let k = 1; k <= seg.length; k++) folders.add(seg.slice(0, k).join('/'));
        } else if (op.action === 'rename') {
          const to = normFolder(op.to);
          if (!to) { issues.push({ path: p + '.to', reason: '新路径不能为空' }); break; }
          if (to === path) break;
          if (to.startsWith(path + '/')) { issues.push({ path: p + '.to', reason: '不能把文件夹移到它自己里面' }); break; }
          const map = (f: string) => to + f.slice(path.length);
          folders = new Set([...folders].map((f) => (under(f, path) ? map(f) : f)));
          const seg = to.split('/');
          for (let k = 1; k <= seg.length; k++) folders.add(seg.slice(0, k).join('/'));
          work.forEach((e, k) => { if (!e.parent && under(e.folder, path)) { touch(e.id); work[k] = { ...e, folder: map(e.folder!) }; } });
        } else if (op.action === 'delete') {
          const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
          folders = new Set([...folders].filter((f) => !under(f, path)));
          work.forEach((e, k) => {
            if (e.parent || !under(e.folder, path)) return;
            touch(e.id);
            const n = { ...e };
            if (parent) n.folder = parent; else delete n.folder;
            work[k] = n;
          });
        } else issues.push({ path: p + '.action', reason: '必须是 create、rename 或 delete' });
        break;
      }
      case 'instantiate': {
        if (op.ref !== undefined && (typeof op.ref !== 'string' || refs[op.ref])) issues.push({ path: p + '.ref', reason: 'ref 必须是本批次内唯一的字符串' });
        const pf = typeof op.prefab === 'string' && op.prefab ? ctx.prefab?.(op.prefab) ?? null : null;
        if (!pf) { issues.push({ path: p + '.prefab', reason: '预制体不存在：' + String(op.prefab) + '（写预制体 id，或 prefabs/ 下的路径，例如 prefabs/pillar.prefab.json）' }); break; }
        const parent = resolve(op.parent);
        if (parent && find(parent) < 0) issues.push({ path: p + '.parent', reason: '父实体不存在：' + parent });
        const id = newId('e');
        const base = (pf.entities[0]!.components.Transform ?? {}) as Record<string, unknown>;
        const e: EntityData = { id, name: typeof op.name === 'string' && op.name ? op.name : pf.name, parent, prefab: pf.id, components: { Transform: { ...deepClone(base), ...deepClone(op.at ?? {}) } } };
        if (Array.isArray(op.overrides) && op.overrides.length) {
          e.overrides = op.overrides.map((o) => { const x: { path: string; value: unknown; entity?: string } = { path: String(o?.path ?? ''), value: deepClone(o?.value) }; if (o?.entity) x.entity = String(o.entity); return x; });
          e.overrides.forEach((o, k) => { if (o.entity && !pf.entities.some((x) => x.id === o.entity)) issues.push({ path: p + '.overrides[' + k + '].entity', reason: '预制体里没有这个实体：' + o.entity }); });
        }
        if (op.tags) e.tags = [...op.tags];
        if (op.folder !== undefined) setPath(e, 'folder', op.folder, p + '.folder', issues);
        if (op.snap) warnings.push('instantiate 的 snap 暂未实现，已按 at 的位置放置');
        validateInstance(e, pf, p, issues);
        touch(id);
        work.push(e);
        if (typeof op.ref === 'string') refs[op.ref] = id;
        break;
      }
      default:
        issues.push({ path: p + '.op', reason: '未知操作；可用：create、update、delete、reparent、group、ungroup、folder、duplicate、instantiate' });
    }
  });

  const boundMaterials=new Set<string>();
  for(const e of work){
    const asset=(e.components.MaterialTrack as {asset?:string}|undefined)?.asset;
    if(!asset || !e.components.KeyframeMotion)continue;
    if(boundMaterials.has(asset))issues.push({path:e.id,reason:'该材质资产已绑定动画，请在已有轨道上添加参数'});
    boundMaterials.add(asset);
  }
  if (issues.length) throw new EditError('VALIDATION_FAILED', '编辑校验失败（' + issues.length + ' 处）', issues);

  syncRoadLinks(work,touch);
  const changes: EntityChange[] = [];
  for (const [id, orig] of originals) {
    const fi = work.findIndex((e) => e.id === id);
    const after = fi >= 0 ? work[fi]! : null;
    const before = orig.entity;
    if (!before && !after) continue;
    if (before && after && JSON.stringify(canonicalEntity(before)) === JSON.stringify(canonicalEntity(after))) continue;
    changes.push({ id, before: before && deepClone(before), after: after && deepClone(after), beforeIndex: orig.index, afterIndex: fi });
  }
  // 实体用到的文件夹也记进列表（保证大纲里能看到，删除空文件夹时不会把它们丢掉）
  for (const e of work) if (!e.parent && e.folder) { const seg = e.folder.split('/'); for (let k = 1; k <= seg.length; k++) folders.add(seg.slice(0, k).join('/')); }
  const nextFolders = [...folders].sort();
  const prevFolders = Array.isArray(settingsBefore.outlinerFolders) ? (settingsBefore.outlinerFolders as string[]) : [];
  let settings: SettingsChange | undefined;
  if(!cuts && Array.isArray(settingsBefore.cameraCuts)){
    const kept=settingsBefore.cameraCuts.filter(c=>c && work.some(e=>e.id===c.camera && e.components.Camera));
    if(kept.length!==settingsBefore.cameraCuts.length)cuts=kept;
  }
  if(!clips && Array.isArray(settingsBefore.sequenceClips)){
    const kept=settingsBefore.sequenceClips.filter(c=>c.entity===undefined || work.some(e=>e.id===c.entity && e.components[c.kind==='audio'?'AudioSource':'Model']));
    if(kept.length!==settingsBefore.sequenceClips.length)clips=kept;
  }
  if (clips || cuts || JSON.stringify(nextFolders) !== JSON.stringify(prevFolders)) {
    const after = { ...settingsBefore };
    if(clips?.length)after.sequenceClips=clips;
    else if(clips)delete after.sequenceClips;
    if(cuts?.length)after.cameraCuts=cuts;
    else if(cuts)delete after.cameraCuts;
    if (nextFolders.length) after.outlinerFolders = nextFolders; else delete after.outlinerFolders;
    settings = { before: settingsBefore, after };
    doc.settings = deepClone(after);
  }
  // 与删除共用同一个设置快照，撤销时精确恢复原来的显隐、强度和关联。
  const world=settingsBefore.world as WorldSettings|undefined;
  if(world?.heightLayers?.length) {
    const removed=new Set(changes.filter(c=>roadOwner(c.before) && !roadOwner(c.after)).map(c=>c.id));
    if(removed.size && world.heightLayers.some(l=>l.owner && removed.has(l.owner))){
      const heightLayers=world.heightLayers.map(l=>l.owner && removed.has(l.owner)
        ? {...l,visible:false,detached:true} : l);
      const after={...doc.settings,world:{...world,heightLayers}};
      settings={before:settingsBefore,after};
      doc.settings=deepClone(after);
    }
  }
  if (changes.length === 0 && !settings) warnings.push('这批操作没有产生任何变化');
  doc.entities = work;
  return { changes, settings, refs, warnings };
}

/** 撤销（undo）或重做（redo）一组变化。 */
export function applyChanges(doc: SceneDoc, changes: EntityChange[], dir: 'undo' | 'redo', settings?: SettingsChange): void {
  if (settings) doc.settings = deepClone(dir === 'undo' ? settings.before : settings.after);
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