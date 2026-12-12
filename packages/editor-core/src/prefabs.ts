// 预制体服务（docs/03 第 4.2 节、docs/05 第 6 节）：扫描和监听 prefabs/，给场景编辑提供预制体解析，
// 给编辑器展开实例；预制体文件改动后把新的展开结果推给编辑器（实例跟着变，场景文件不用改）。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  expandInstance, makePrefab, parsePrefab, serializePrefab,
  type EntityData, type EditOp, type PrefabDoc, type SceneDoc,
} from '@aige/core';
import { CoreError } from './errors';
import { atomicWrite, readTextIfExists, toPosix } from './fsutil';
import type { TxnSource } from './history';
import type { ProjectService } from './project';

export const PREFABS_DIR = 'prefabs';
type ViewEntry = { id: string; entity: EntityData | null; index: number };

export class PrefabService {
  readonly byId = new Map<string, { path: string; doc: PrefabDoc }>();
  /** 每个预制体文件最近一次加载的文本（判断文件监听到的是不是自己的写入） */
  private texts = new Map<string, string | null>();
  readonly byPath = new Map<string, string>();
  /** 解析失败的预制体文件：路径 → 错误信息 */
  readonly errors = new Map<string, string>();
  /** 已经推给编辑器的实例子实体：场景 → 实例 id → 子实体 id */
  private shown = new Map<string, Map<string, string[]>>();
  private pending = new Map<string, NodeJS.Timeout>();

  constructor(readonly project: ProjectService) {}

  private abs(rel: string): string { return path.join(this.project.root, rel); }

  async scan(): Promise<void> {
    this.byId.clear(); this.byPath.clear(); this.errors.clear();
    const walk = async (dir: string): Promise<void> => {
      for (const it of await fs.readdir(this.abs(dir), { withFileTypes: true }).catch(() => [])) {
        const rel = dir + '/' + it.name;
        if (it.isDirectory()) await walk(rel);
        else if (it.name.endsWith('.prefab.json')) await this.load(rel);
      }
    };
    await walk(PREFABS_DIR);
    this.publishProblems();
  }

  private async load(rel: string): Promise<PrefabDoc | null> {
    const text = await readTextIfExists(this.abs(rel));
    this.texts.set(rel, text);
    const oldId = this.byPath.get(rel);
    if (oldId) { this.byId.delete(oldId); this.byPath.delete(rel); }
    this.errors.delete(rel);
    if (text === null) return null;
    try {
      const doc = parsePrefab(text);
      const dup = this.byId.get(doc.id);
      if (dup && dup.path !== rel) { this.errors.set(rel, '预制体 id 和 ' + dup.path + ' 重复：' + doc.id + '（复制预制体文件后请改 id）'); return null; }
      this.byId.set(doc.id, { path: rel, doc });
      this.byPath.set(rel, doc.id);
      return doc;
    } catch (e) {
      const d = (e as { details?: { path: string; reason: string }[] }).details ?? [];
      this.errors.set(rel, (e as Error).message + d.map((x) => '；' + x.path + '：' + x.reason).join(''));
      return null;
    }
  }

  private publishProblems(): void {
    const at = new Date().toISOString();
    this.project.replaceProblems('prefab#', [...this.errors].map(([rel, msg]) => ({ key: 'prefab#' + rel, problem: { kind: 'parse-error', file: rel, message: msg, at } })));
  }

  /** 按 id 或路径找预制体 */
  resolve = (ref: string): PrefabDoc | null => {
    const byId = this.byId.get(ref);
    if (byId) return byId.doc;
    const rel = toPosix(ref).replace(/^\.\//, '');
    const id = this.byPath.get(rel) ?? this.byPath.get(PREFABS_DIR + '/' + rel) ?? this.byPath.get(rel + '.prefab.json') ?? this.byPath.get(PREFABS_DIR + '/' + rel + '.prefab.json');
    return id ? this.byId.get(id)!.doc : null;
  };

  pathOf(id: string): string | null { return this.byId.get(id)?.path ?? null; }

  list(): { id: string; path: string; name: string; entities: number }[] {
    return [...this.byId.entries()].map(([id, x]) => ({ id, path: x.path, name: x.doc.name, entities: x.doc.entities.length })).sort((a, b) => a.path.localeCompare(b.path));
  }

  /** 展开一个实体（实例 → 根 + 子实体；普通实体原样返回） */
  expand = (e: EntityData): EntityData[] => (e.prefab ? expandInstance(e, this.resolve(e.prefab)) : [e]);

  /** 整个场景展开给编辑器（同时记下推给编辑器的子实体，之后删除实例时要一起删） */
  viewDoc(scene: string, doc: SceneDoc): SceneDoc {
    const shown = new Map<string, string[]>();
    this.shown.set(scene, shown);
    if (!doc.entities.some((e) => e.prefab)) return doc;
    const entities: EntityData[] = [];
    for (const e of doc.entities) {
      const list = this.expand(e);
      if (e.prefab) shown.set(e.id, list.slice(1).map((x) => x.id));
      entities.push(...list);
    }
    return { ...doc, entities };
  }

  /** scene.changed 事件里的实体展开：实例带上子实体，删掉的子实体发 null */
  viewEntries(scene: string, list: ViewEntry[]): ViewEntry[] {
    const shown = this.shown.get(scene) ?? this.shown.set(scene, new Map()).get(scene)!;
    const out: ViewEntry[] = [];
    for (const x of list) {
      const prev = shown.get(x.id) ?? [];
      const expanded = x.entity ? this.expand(x.entity) : [];
      out.push(expanded[0] ? { ...x, entity: expanded[0] } : x);
      const kids = expanded.slice(1);
      for (const k of kids) out.push({ id: k.id, entity: k, index: -1 });
      for (const id of prev) if (!kids.some((k) => k.id === id)) out.push({ id, entity: null, index: -1 });
      if (kids.length) shown.set(x.id, kids.map((k) => k.id)); else shown.delete(x.id);
    }
    return out;
  }

  onFs(rel: string): boolean {
    if (rel !== PREFABS_DIR && !rel.startsWith(PREFABS_DIR + '/')) return false;
    // 只有子文件夹的变化（改名、移动、删除）才重新扫描；prefabs 目录本身的事件在 Windows 上每次写文件都会来，忽略
    if (!rel.endsWith('.prefab.json')) { if (rel !== PREFABS_DIR && !path.posix.extname(rel)) this.debounce('*', async () => { await this.scan(); await this.propagateAll('预制体更新：' + rel); }); return true; }
    this.debounce(rel, () => this.reload(rel));
    return true;
  }

  private debounce(key: string, fn: () => Promise<void>): void {
    const old = this.pending.get(key);
    if (old) clearTimeout(old);
    this.pending.set(key, setTimeout(() => { this.pending.delete(key); void fn(); }, 60));
  }

  /** 预制体文件变了：重新加载，把所有已加载场景里的实例重新展开推给编辑器 */
  async reload(rel: string): Promise<void> {
    const text = await readTextIfExists(this.abs(rel));
    if (this.texts.has(rel) && text === this.texts.get(rel)) return;
    const oldId = this.byPath.get(rel);
    const doc = await this.load(rel);
    this.publishProblems();
    const ids = new Set([oldId, doc?.id].filter((x): x is string => !!x));
    await this.propagate(ids, '预制体更新：' + rel);
    this.project.emitEvent({ type: 'prefabs.changed', path: rel, id: doc?.id ?? oldId ?? null });
  }

  private async propagateAll(label: string): Promise<void> {
    await this.propagate(new Set(this.byId.keys()), label);
  }

  /** 预制体改动传播到实例：场景文件不变，只把实例的新展开结果推给编辑器 */
  async propagate(ids: Set<string>, label: string): Promise<void> {
    for (const st of this.project.scenes.values()) {
      const list = st.doc.entities.map((e, index) => ({ e, index })).filter(({ e }) => e.prefab && ids.has(e.prefab));
      if (!list.length) continue;
      this.project.emitEntities(st.rel, label, this.viewEntries(st.rel, list.map(({ e, index }) => ({ id: e.id, entity: e, index }))));
    }
  }

  async writePrefab(rel: string, text: string | null): Promise<void> {
    if (text === null) await fs.rm(this.abs(rel), { force: true });
    else await atomicWrite(this.abs(rel), text);
    const oldId = this.byPath.get(rel);
    const doc = await this.load(rel);
    this.publishProblems();
    await this.propagate(new Set([oldId, doc?.id].filter((x): x is string => !!x)), '预制体更新：' + rel);
    this.project.emitEvent({ type: 'prefabs.changed', path: rel, id: doc?.id ?? oldId ?? null });
  }

  private async freePath(name: string, dir = PREFABS_DIR): Promise<string> {
    const base = (name.replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '') || 'Prefab');
    for (let i = 1; ; i++) {
      const rel = dir + '/' + base + (i > 1 ? '_' + i : '') + '.prefab.json';
      if ((await readTextIfExists(this.abs(rel))) === null && !this.byPath.has(rel)) return rel;
    }
  }

  /**
   * 从场景里的一个实体（连同子实体）创建预制体；replace=true 时把原实体换成这个预制体的实例。
   * 写预制体文件和替换场景实体是同一个可撤销事务。
   */
  async create(o: { scene?: string; id: string; name?: string; path?: string; replace?: boolean }, source: TxnSource) {
    const st = await this.project.getScene(o.scene ?? this.project.activeScene);
    const ent = st.doc.entities.find((e) => e.id === o.id);
    if (!ent) throw new CoreError('NOT_FOUND', '实体不存在：' + o.id, [], ['先用 scene_query 确认 id；多个对象请先打组再创建预制体']);
    let made: ReturnType<typeof makePrefab>;
    try { made = makePrefab(st.doc.entities, ent.id, o.name); } catch (e) { throw new CoreError('VALIDATION_FAILED', (e as Error).message); }
    let rel = o.path ? toPosix(o.path) : await this.freePath(made.prefab.name);
    if (!rel.endsWith('.prefab.json')) rel += '.prefab.json';
    if (!rel.startsWith(PREFABS_DIR + '/') || rel.split('/').includes('..')) throw new CoreError('VALIDATION_FAILED', '预制体只能放在 prefabs/ 下：' + rel);
    if ((await readTextIfExists(this.abs(rel))) !== null) throw new CoreError('CONFLICT', '已经有同名的预制体文件：' + rel);
    const text = serializePrefab(made.prefab);
    const custom = { undo: () => this.writePrefab(rel, null), redo: () => this.writePrefab(rel, text) };
    await this.writePrefab(rel, text);
    const label = '创建预制体 ' + made.prefab.name;
    if (o.replace === false) {
      const txn = this.project.history.push({ label: source === 'ai' ? 'AI：' + label : label, source, scene: '', changes: [], custom });
      this.project.emitEvent({ type: 'history.changed' });
      return { prefab: { id: made.prefab.id, path: rel, name: made.prefab.name }, instance: null, txn: txn.id };
    }
    const ops: EditOp[] = [
      { op: 'delete', id: ent.id },
      { op: 'instantiate', ref: 'inst', prefab: made.prefab.id, name: ent.name, parent: ent.parent, ...(ent.folder ? { folder: ent.folder } : {}), ...(ent.tags?.length ? { tags: ent.tags } : {}), at: (made.rootTransform ?? {}) as never },
    ];
    try {
      const r = await this.project.edit(st.rel, ops, label, source, { custom });
      return { prefab: { id: made.prefab.id, path: rel, name: made.prefab.name }, instance: r.refs.inst ?? null, txn: r.txn };
    } catch (e) {
      await this.writePrefab(rel, null);
      throw e;
    }
  }

  /**
   * 把实例上的覆盖应用到预制体（docs/05 第 6 节“应用”）：写预制体文件、清掉这个实例的覆盖，其他实例跟着更新。
   */
  async applyInstance(o: { scene?: string; id: string }, source: TxnSource) {
    const st = await this.project.getScene(o.scene ?? this.project.activeScene);
    const inst = st.doc.entities.find((e) => e.id === o.id);
    if (!inst?.prefab) throw new CoreError('NOT_FOUND', '不是预制体实例：' + o.id);
    const info = this.byId.get(inst.prefab);
    if (!info) throw new CoreError('NOT_FOUND', '预制体不存在：' + inst.prefab);
    if (!inst.overrides?.length) return { txn: null, prefab: { id: inst.prefab, path: info.path }, applied: 0 };
    const expanded = expandInstance(inst, info.doc);
    const rootLocal = info.doc.entities[0]!.id;
    const next: PrefabDoc = JSON.parse(JSON.stringify(info.doc));
    for (const pe of next.entities) {
      const src = pe.id === rootLocal ? expanded[0]! : expanded.find((x) => x.id.endsWith('~' + pe.id));
      if (!src) continue;
      const comps = JSON.parse(JSON.stringify(src.components)) as Record<string, unknown>;
      if (pe.id === rootLocal) comps.Transform = pe.components.Transform; // 根的 Transform 属于实例，不进预制体
      pe.components = comps;
    }
    const beforeText = await readTextIfExists(this.abs(info.path));
    const text = serializePrefab(next);
    const custom = { undo: () => this.writePrefab(info.path, beforeText), redo: () => this.writePrefab(info.path, text) };
    await this.writePrefab(info.path, text);
    const n = inst.overrides.length;
    // 去掉实例上的覆盖：根实体和子实体的覆盖放在同一批操作里（一个事务）
    const rootPaths = [...new Set(inst.overrides.filter((x) => !x.entity).map((x) => x.path))];
    const ops: EditOp[] = rootPaths.length ? [{ op: 'update', id: inst.id, unset: rootPaths }] : [];
    for (const k of new Set(inst.overrides.filter((x) => x.entity).map((x) => x.entity + '|' + x.path))) {
      const [ent, p] = k.split('|') as [string, string];
      ops.push({ op: 'update', id: inst.id + '~' + ent, unset: [p] });
    }
    const r = await this.project.edit(st.rel, ops, '应用实例覆盖到预制体 ' + info.doc.name, source, { custom })
      .catch(async (e) => { await this.writePrefab(info.path, beforeText); throw e; });
    return { txn: r.txn, prefab: { id: inst.prefab, path: info.path }, applied: n };
  }
}