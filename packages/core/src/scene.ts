// 场景模型与序列化（docs/03 第 4.2 节）。
import { newId } from './ids';
import { componentOrder, fillEntityDefaults, getComponentDef } from './schema';
import { deepClone, roundDeep, toFileText } from './json';

export const SCENE_FORMAT = 'aige.scene/1';
export const PROJECT_FORMAT = 'aige.project/1';

export interface Override {
  path: string;
  value: unknown;
  /** 覆盖预制体里的哪个子实体（预制体里的实体 id）；不写表示根实体 */
  entity?: string;
}

export interface EntityData {
  id: string;
  name: string;
  parent: string | null;
  /** 大纲文件夹路径（例如 "道具/石头"），只用于整理，只对根实体有效；不影响变换和运行 */
  folder?: string;
  /** 在编辑器中隐藏（类似 UE 大纲的眼睛），不影响运行时 */
  hidden?: boolean;
  tags?: string[];
  prefab?: string;
  overrides?: Override[];
  /** 展开出来的预制体子实体：所属实例的 id（只在编辑器和运行时里出现，不写盘） */
  fromInstance?: string;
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
  /** 2d：XY 平面（+Y 上、+X 右，Z 只排序），编辑器默认正交 2D 视图；默认 3d（docs/03 第 4.1 节） */
  dimension?: '2d' | '3d';
  /** 2D 项目：1 米多少像素（默认 32），决定精灵的自动尺寸、像素对齐和网格吸附 */
  pixelsPerUnit?: number;
  /** 手机上推荐的屏幕方向（docs/03 第 4.1 节）：landscape 横屏 / portrait 竖屏 / any（默认）。Web 版方向不符时提示旋转，编辑器设备预览默认用它 */
  orientation?: 'landscape' | 'portrait' | 'any';

  /** 联机设置（docs/15）：enabled 后 Web 构建输出联机服务器 */
  multiplayer?: import('./net/context').NetSettings;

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
  if (e.folder && !e.parent) ordered.folder = e.folder;
  if (e.hidden) ordered.hidden = true;
  if (e.tags && e.tags.length) ordered.tags = [...e.tags];
  if (e.prefab) ordered.prefab = e.prefab;
  if (e.overrides && e.overrides.length) ordered.overrides = deepClone(e.overrides);
  ordered.components = roundDeep(comps);
  return ordered as unknown as EntityData;
}

export function serializeScene(doc: SceneDoc): string {
  return toFileText({ format: doc.format, id: doc.id, settings: doc.settings ?? {}, entities: doc.entities.map(canonicalEntity) });
}

/**
 * 按 Schema 给场景里项目 / 模块组件缺的字段补默认值（只在内存里补，场景文件可以只写和默认值不同的字段）。
 * 组件还没登记（脚本没构建）时跳过；登记后再调用一次即可。返回补了几个字段。
 */
export function fillSceneDefaults(doc: SceneDoc): number {
  let n = 0;
  for (const e of doc.entities) if (e && e.components && typeof e.components === 'object') n += fillEntityDefaults(e.components as Record<string, unknown>);
  return n;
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
  for (const e of doc.entities) { e.name ??= ''; e.parent ??= null; }
  fillSceneDefaults(doc);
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