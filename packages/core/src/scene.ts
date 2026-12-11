// 场景模型与序列化（docs/03 第 4.2 节）。
import { newId } from './ids';
import { componentOrder, getComponentDef } from './schema';
import { deepClone, roundDeep, toFileText } from './json';

export const SCENE_FORMAT = 'aige.scene/1';
export const PROJECT_FORMAT = 'aige.project/1';

export interface Override {
  path: string;
  value: unknown;
}

export interface EntityData {
  id: string;
  name: string;
  parent: string | null;
  tags?: string[];
  prefab?: string;
  overrides?: Override[];
  components: Record<string, unknown>;
}

export interface SceneDoc {
  format: typeof SCENE_FORMAT;
  id: string;
  settings: Record<string, unknown>;
  entities: EntityData[];
}

export interface ProjectManifest {
  format: typeof PROJECT_FORMAT;
  name: string;
  displayName?: string;
  engine: { version: string };
  template?: { id: string; version: string };
  startScene: string;
  modules?: Record<string, string>;
  units?: { meter: number; up: string; forward: string };
}

export class FormatError extends Error {
  constructor(message: string, readonly details: { path: string; reason: string }[] = []) {
    super(message);
    this.name = 'FormatError';
  }
}

export function createScene(settings: Record<string, unknown> = {}): SceneDoc {
  return { format: SCENE_FORMAT, id: newId('s'), settings, entities: [] };
}

function sortObject(o: Record<string, unknown>, order: string[]): Record<string, unknown> {
  const r: Record<string, unknown> = {};
  for (const k of order) if (k in o) r[k] = o[k];
  for (const k of Object.keys(o).filter((k) => !order.includes(k)).sort()) r[k] = o[k];
  return r;
}

/** 按固定键顺序整理实体：基础字段 → 组件（注册顺序）→ 组件字段（Schema 顺序）。 */
export function canonicalEntity(e: EntityData): EntityData {
  const comps: Record<string, unknown> = {};
  const names = Object.keys(e.components ?? {}).sort((a, b) => componentOrder(a) - componentOrder(b) || a.localeCompare(b));
  for (const n of names) {
    const v = e.components[n];
    const def = getComponentDef(n);
    comps[n] = def && v && typeof v === 'object' && !Array.isArray(v) ? sortObject(v as Record<string, unknown>, def.order) : v;
  }
  const out: EntityData = { id: e.id, name: e.name, parent: e.parent ?? null, components: comps };
  const ordered: Record<string, unknown> = { id: out.id, name: out.name, parent: out.parent };
  if (e.tags && e.tags.length) ordered.tags = [...e.tags];
  if (e.prefab) ordered.prefab = e.prefab;
  if (e.overrides && e.overrides.length) ordered.overrides = deepClone(e.overrides);
  ordered.components = roundDeep(comps);
  return ordered as unknown as EntityData;
}

export function serializeScene(doc: SceneDoc): string {
  return toFileText({ format: doc.format, id: doc.id, settings: doc.settings ?? {}, entities: doc.entities.map(canonicalEntity) });
}

export function parseScene(text: string): SceneDoc {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { throw new FormatError('场景文件不是合法 JSON：' + (e as Error).message); }
  const d = raw as Partial<SceneDoc>;
  const issues: { path: string; reason: string }[] = [];
  if (!d || typeof d !== 'object') throw new FormatError('场景文件必须是对象');
  if (d.format !== SCENE_FORMAT) issues.push({ path: 'format', reason: '必须是 ' + SCENE_FORMAT });
  if (typeof d.id !== 'string') issues.push({ path: 'id', reason: '缺少场景 id' });
  if (!Array.isArray(d.entities)) issues.push({ path: 'entities', reason: '必须是数组' });
  const seen = new Set<string>();
  (d.entities ?? []).forEach((e, i) => {
    if (!e || typeof e.id !== 'string') issues.push({ path: 'entities[' + i + '].id', reason: '缺少实体 id' });
    else if (seen.has(e.id)) issues.push({ path: 'entities[' + i + '].id', reason: '实体 id 重复：' + e.id });
    else seen.add(e.id);
    if (e && (typeof e.components !== 'object' || e.components === null)) issues.push({ path: 'entities[' + i + '].components', reason: '必须是对象' });
  });
  if (issues.length) throw new FormatError('场景文件格式错误', issues);
  const doc = d as SceneDoc;
  doc.settings ??= {};
  for (const e of doc.entities) { e.name ??= ''; e.parent ??= null; migrateEntity(e); }
  return doc;
}

export function parseProject(text: string): ProjectManifest {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { throw new FormatError('project.json 不是合法 JSON：' + (e as Error).message); }
  const p = raw as Partial<ProjectManifest>;
  const issues: { path: string; reason: string }[] = [];
  if (p.format !== PROJECT_FORMAT) issues.push({ path: 'format', reason: '必须是 ' + PROJECT_FORMAT });
  if (typeof p.name !== 'string' || !p.name) issues.push({ path: 'name', reason: '缺少项目名' });
  if (typeof p.startScene !== 'string') issues.push({ path: 'startScene', reason: '缺少启动场景' });
  if (issues.length) throw new FormatError('project.json 格式错误', issues);
  return p as ProjectManifest;
}

export function entityIndex(doc: SceneDoc): Map<string, number> {
  const m = new Map<string, number>();
  doc.entities.forEach((e, i) => m.set(e.id, i));
  return m;
}

/** 返回实体及其全部后代的 id（实体自身在前）。 */
export function descendantsOf(doc: SceneDoc, id: string): string[] {
  const children = new Map<string, string[]>();
  for (const e of doc.entities) if (e.parent) (children.get(e.parent) ?? children.set(e.parent, []).get(e.parent)!).push(e.id);
  const out: string[] = [];
  const walk = (x: string) => { out.push(x); for (const c of children.get(x) ?? []) walk(c); };
  walk(id);
  return out;
}
/** 同一格式版本内的字段迁移（读取时自动执行，下次写盘时生效）。 */
function migrateEntity(e: EntityData): void {
  // 2026-12-11：SkyLight.rotation（绕 Y 轴，度）合并进实体的 Transform.rot
  const sky = e.components.SkyLight as Record<string, unknown> | undefined;
  if (sky && 'rotation' in sky) {
    const ry = typeof sky.rotation === 'number' ? sky.rotation : 0;
    delete sky.rotation;
    const tr = (e.components.Transform ??= { pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] }) as { rot?: number[] };
    const rot = Array.isArray(tr.rot) ? tr.rot : [0, 0, 0];
    tr.rot = [rot[0] ?? 0, (rot[1] ?? 0) + ry, rot[2] ?? 0];
  }
}
