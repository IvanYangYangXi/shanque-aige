// 项目服务：Core 是项目数据的唯一写入者（docs/02 第 2、4 节）。
import { watch, promises as fs, type FSWatcher } from 'node:fs';
import path from 'node:path';
import {
  applyChanges, applyEdit, diffScenes, EditError, FormatError, getComponentDef, materialTextureRefs, META_FORMAT, newId,
  normalizeMaterial, parseProject, parseScene, serializeScene, toFileText,
  type AssetMeta, type EditContext, type EditOp, type EntityChange, type EntityData, type Issue, type ProjectManifest, type SceneDoc, type WorldSettings,
} from '@aige/core';
import { AssetService, type AssetRecord, type AssetsChanged } from './assets';
import { CoreError } from './errors';
import { atomicWrite, readTextIfExists, resolveInside, sha1, toPosix } from './fsutil';
import { History, type FileChange, type FsOp, type Txn, type TxnSource } from './history';
import { isLargeScenePath, largeOwnerOf, loadLargeScene, writeLargeScene, type LargeFiles } from './world/large-scene';
import { promises as fsp } from 'node:fs';

export interface SceneState {
  onRoadChanges?:(changes:EntityChange[])=>void;
  rel: string;
  abs: string;
  doc: SceneDoc;
  diskHash: string;
  dirty: boolean;
  timer: NodeJS.Timeout | null;
  conflict: { at: string; diskText: string } | null;
  /** 大场景（scenes/<名字>/scene.json + chunks/）：各文件上次写入的哈希 */
  large?: LargeFiles;
}

export interface Problem {
  kind: 'conflict' | 'parse-error' | 'write-error' | 'script' | 'validation';
  file: string;
  message: string;
  at: string;
}

export type CoreEvent =
  | { type: 'scene.changed'; scene: string; txn: string | null; source: TxnSource | 'undo' | 'redo'; label: string; entities: { id: string; entity: EntityData | null; index: number }[] }
  | { type: 'scene.reloaded'; scene: string }
  | { type: 'scene.settings'; scene: string; settings: Record<string, unknown> }
  | { type: 'history.changed' }
  | { type: 'project.changed' }
  | { type: 'problem'; problem: Problem }
  | { type: 'problem.resolved'; file: string }
  | ({ type: 'assets.changed' } & AssetsChanged)
  | { type: 'scripts.built'; [k: string]: unknown }
  | { type: 'editorExt.built'; [k: string]: unknown }
  | { type: 'input.changed'; [k: string]: unknown }
  | { type: 'log'; [k: string]: unknown }
  /** 领域模块的事件（terrain.changed、foliage.changed、job.changed 等） */
  | { type: `${string}.${string}`; [k: string]: unknown };

type Listener = (e: CoreEvent) => void;

const IGNORED = /^(\.aige|build|node_modules|\.git)(\/|$)/;
export const WRITE_DEBOUNCE_MS = 300;

export interface EditOutcome {
  txn: string | null;
  refs: Record<string, string>;
  changed: { id: string; name: string; change: 'created' | 'updated' | 'deleted' }[];
  warnings: string[];
}

export class ProjectService {
  manifest: ProjectManifest;
  readonly scenes = new Map<string, SceneState>();
  readonly history = new History();
  readonly problems = new Map<string, Problem>();
  activeScene: string;
  private listeners = new Set<Listener>();
  private watcher: FSWatcher | null = null;
  private pendingFs = new Map<string, NodeJS.Timeout>();
  private manifestHash = '';
  readonly assets: AssetService;
  // ---- 扩展点（配表、预制体、工作流等模块挂在这里，见 tables-ext.ts） ----
  /** 项目里任意文件变化（已防抖，路径相对项目根）时调用的钩子（脚本监听、配表、预制体）。
   *  所有钩子都会被调用；任一钩子返回 true 表示这个文件已经处理，不再走默认逻辑 */
  readonly fileHooks = new Set<(rel: string) => boolean | void>();
  /** 无视口时也要让大场景的道路删除、撤销与地形合成保持一致。 */
  prepareRoadLayers?: (scene:string)=>Promise<unknown>;
  /** 场景编辑的额外校验（例如组件 rowRef 引用的配表行是否存在） */
  readonly editCheckers: ((changes: EntityChange[]) => Issue[])[] = [];
  /** 场景编辑的上下文（预制体解析） */
  editContext: EditContext = {};
  /** 发给编辑器之前对实体做变换（展开预制体实例）；返回的列表可以比输入多 */
  entityView: ((scene: string, list: { id: string; entity: EntityData | null; index: number }[]) => { id: string; entity: EntityData | null; index: number }[]) | null = null;
  /** 整个场景发给编辑器之前的变换（展开预制体实例）；不改变存储的数据 */
  docView: ((scene: string, doc: SceneDoc) => SceneDoc) | null = null;
  /** flush（Ctrl+S、退出）时一起执行的写盘任务，例如地形和植被 */
  readonly flushHooks = new Set<() => Promise<void>>();

  private constructor(readonly root: string, manifest: ProjectManifest) {
    this.manifest = manifest;
    this.activeScene = manifest.startScene;
    this.assets = new AssetService(root, (c) => this.emit({ type: 'assets.changed', ...c }));
    if (manifest.dimension === '2d') this.assets.textureDefaults = { filter: 'nearest', compress: 'none' };
  }

  static async open(root: string): Promise<ProjectService> {
    const abs = path.resolve(root);
    const text = await readTextIfExists(path.join(abs, 'project.json'));
    if (text === null) throw new CoreError('NOT_FOUND', '不是 AIGE 项目（缺少 project.json）：' + abs);
    let manifest: ProjectManifest;
    try { manifest = parseProject(text); } catch (e) { throw toCoreError(e, 'project.json'); }
    const p = new ProjectService(abs, manifest);
    p.manifestHash = sha1(text);
    await p.getScene(manifest.startScene);
    await p.assets.scan();
    return p;
  }

  on(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** 广播事件；扩展模块也用它广播自己的事件（例如 tables.changed、workflow.changed） */
  emitEvent(e: CoreEvent | { type: string; [k: string]: unknown }): void {
    this.emit(e as unknown as CoreEvent);
  }

  /** 扩展模块（例如场景之外的变化）通知编辑器：一组实体变了，不记撤销历史 */
  emitEntities(scene: string, label: string, entities: { id: string; entity: EntityData | null; index: number }[]): void {
    this.emit({ type: 'scene.changed', scene, txn: null, source: 'external', label, entities });
  }

  /** 用新列表替换某一类问题（key 以 prefix 开头的全部问题），例如配表校验结果；同 setProblems */
  replaceProblems(prefix: string, list: { key: string; problem: Problem }[]): void {
    this.setProblems(prefix, list);
  }

  /** 场景文件改名后更新缓存和撤销历史里的路径 */
  renameSceneState(from: string, to: string, abs: string): void {
    const st = this.scenes.get(from);
    if (st) { this.scenes.delete(from); st.rel = to; st.abs = abs; this.scenes.set(to, st); }
    this.history.renameScene(from, to);
    if (this.activeScene === from) this.activeScene = to;
  }

  /** 从缓存里去掉一个场景（删除场景时） */
  dropSceneState(rel: string): void {
    const st = this.scenes.get(rel);
    if (st?.timer) clearTimeout(st.timer);
    this.scenes.delete(rel);
  }

  private emit(e: CoreEvent): void {
    for (const fn of this.listeners) { try { fn(e); } catch { /* 监听者异常不影响 Core */ } }
  }

  async listScenes(): Promise<string[]> {
    const out: string[] = [];
    const walk = async (dir: string) => {
      let items: import('node:fs').Dirent[];
      try { items = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const it of items) {
        const abs = path.join(dir, it.name);
        if (it.isDirectory()) await walk(abs);
        else if (it.name.endsWith('.scene.json') || (it.name === 'scene.json' && dir !== path.join(this.root, 'scenes'))) out.push(toPosix(path.relative(this.root, abs)));
      }
    };
    await walk(path.join(this.root, 'scenes'));
    return out.sort();
  }

  async getScene(rel: string = this.activeScene): Promise<SceneState> {
    const key = toPosix(rel);
    const cached = this.scenes.get(key);
    if (cached) return cached;
    let abs: string;
    try { abs = resolveInside(this.root, key); } catch (e) { throw new CoreError('VALIDATION_FAILED', (e as Error).message); }
    if (isLargeScenePath(key)) {
      let r;
      try { r = await loadLargeScene(this.root, key); } catch (e) { throw toCoreError(e, key); }
      if (!r) throw new CoreError('NOT_FOUND', '场景不存在：' + key, [], ['用 project_status 查看项目里的场景列表']);
      const st: SceneState = { rel: key, abs, doc: r.doc, diskHash: sha1(r.text), dirty: false, timer: null, conflict: null, large: r.files };
      this.scenes.set(key, st);
      return st;
    }
    const text = await readTextIfExists(abs);
    if (text === null) throw new CoreError('NOT_FOUND', '场景不存在：' + key, [], ['用 project_status 查看项目里的场景列表']);
    let doc: SceneDoc;
    try { doc = parseScene(text); } catch (e) { throw toCoreError(e, key); }
    const st: SceneState = { rel: key, abs, doc, diskHash: sha1(text), dirty: false, timer: null, conflict: null };
    this.scenes.set(key, st);
    return st;
  }

  async setActiveScene(rel: string): Promise<void> {
    await this.getScene(rel);
    this.activeScene = toPosix(rel);
    this.emit({ type: 'project.changed' });
  }

  /** 执行一次批量编辑 = 一个事务。 */
  async edit(rel: string | undefined, ops: EditOp[], label: string, source: TxnSource, extra: { custom?: Txn['custom'] } = {}): Promise<EditOutcome> {
    const st = await this.getScene(rel ?? this.activeScene);
    if(st.large && !st.onRoadChanges && (st.doc.settings.world as WorldSettings|undefined)?.heightLayers?.some(l=>l.owner && !l.detached))
      await this.prepareRoadLayers?.(st.rel);
    if (st.conflict) throw new CoreError('CONFLICT', '场景文件被外部修改，和编辑器里未写盘的改动冲突：' + st.rel, [], ['先调用 project_status 查看冲突，再决定保留哪一份']);
    let result;
    try { result = applyEdit(st.doc, ops, this.editContext); } catch (e) { throw toCoreError(e); }
    const refIssues = [...this.checkAssetRefs(result.changes), ...this.editCheckers.flatMap((fn) => fn(result.changes))];
    if (refIssues.length) {
      applyChanges(st.doc, result.changes, 'undo', result.settings);
      throw new CoreError('VALIDATION_FAILED', '资产引用无效（' + refIssues.length + ' 处）', refIssues, ['用 asset_search 查找正确的资产 GUID']);
    }
    if (result.changes.length === 0 && !result.settings) return { txn: null, refs: result.refs, changed: [], warnings: result.warnings };
    const fullLabel = source === 'ai' ? 'AI：' + label : label;
    const txn = this.history.push({ label: fullLabel, source, scene: st.rel, changes: result.changes, settings: result.settings, custom: extra.custom });
    this.markDirty(st);
    if (result.settings) this.emit({ type: 'scene.settings', scene: st.rel, settings: st.doc.settings });
    this.emitChanges(st, txn.id, source, fullLabel, result.changes);
    this.emit({ type: 'history.changed' });
    return { txn: txn.id, refs: result.refs, changed: summarize(result.changes), warnings: result.warnings };
  }

  /** 场景里 assetRef 字段引用的资产必须存在且类型匹配 */
  private checkAssetRefs(changes: EntityChange[]): Issue[] {
    const issues: Issue[] = [];
    for (const c of changes) {
      if (!c.after) continue;
      for (const [comp, data] of Object.entries(c.after.components)) {
        const def = getComponentDef(comp);
        if (!def || !data || typeof data !== 'object') continue;
        for (const k of def.order) {
          const f = def.fields[k]!;
          const v = (data as Record<string, unknown>)[k];
          if (v === null || v === undefined) continue;
          const refs: [string, unknown][] = f.kind === 'assetRef' ? [['', v]] : f.kind === 'assetMap' ? Object.entries(v as object).map(([n, g]) => ['.' + n, g]) : [];
          for (const [sub, g] of refs) {
            const rec = this.assets.index.get(String(g));
            const where = c.after.name + '.' + comp + '.' + k + sub;
            if (!rec) { issues.push({ path: where, reason: '资产不存在：' + String(g) }); continue; }
            const ok = f.assetKind === 'hdri' ? rec.type === 'hdri' || rec.type === 'texture' : rec.type === f.assetKind;
            if (!ok) issues.push({ path: where, reason: '需要 ' + f.assetKind + ' 类型的资产，' + rec.path + ' 是 ' + rec.type });
          }
        }
      }
    }
    return issues;
  }

  // ---------------- 文件型事务（材质、meta） ----------------
  async fileTxn(label: string, source: TxnSource, files: FileChange[]): Promise<string> {
    const txn = this.history.push({ label: source === 'ai' ? 'AI：' + label : label, source, scene: '', changes: [], files });
    try {
      for (const f of files) await this.assets.writeText(f.path, f.after);
    } catch (e) {
      this.history.discard(txn.id);
      for (const f of files) await this.assets.writeText(f.path, f.before).catch(() => {});
      throw e;
    }
    await this.assets.refreshPaths(files.map((f) => f.path));
    this.emit({ type: 'history.changed' });
    return txn.id;
  }

  private async applyFiles(files: FileChange[], dir: 'undo' | 'redo'): Promise<void> {
    const list = dir === 'undo' ? [...files].reverse() : files;
    for (const f of list) await this.assets.writeText(f.path, dir === 'undo' ? f.before : f.after);
    await this.assets.refreshPaths(files.map((f) => f.path));
  }

  private checkTextures(doc: ReturnType<typeof normalizeMaterial>['doc']): Issue[] {
    const issues: Issue[] = [];
    for (const [slot, g] of Object.entries(doc.textures)) {
      if (!g) continue;
      const rec = this.assets.index.get(g);
      if (!rec) issues.push({ path: 'textures.' + slot, reason: '贴图资产不存在：' + g });
      else if (rec.type !== 'texture') issues.push({ path: 'textures.' + slot, reason: rec.path + ' 不是贴图（' + rec.type + '）' });
    }
    return issues;
  }

  /** 新建材质：materials/<名称>.material.json + meta，作为一个可撤销事务。 */
  async createMaterial(name: string, init: Record<string, unknown> | undefined, source: TxnSource, dir?: string): Promise<{ txn: string; asset: AssetRecord }> {
    const rel = await this.assets.uniqueMaterialPath(name, dir);
    const n = normalizeMaterial(init ?? {});
    const issues = [...n.issues, ...this.checkTextures(n.doc)];
    if (issues.length) throw new CoreError('VALIDATION_FAILED', '材质参数无效（' + issues.length + ' 处）', issues, ['用 sdk_docs(topic="materials") 查看材质格式']);
    const meta: AssetMeta = { format: META_FORMAT, guid: newId('a'), type: 'material', tags: [], source: { kind: source === 'ai' ? 'generated' : 'created', at: new Date().toISOString() } };
    const txn = await this.fileTxn('新建材质 ' + rel.split('/').pop(), source, [
      { path: rel + '.meta', before: null, after: toFileText(meta) },
      { path: rel, before: null, after: toFileText(n.doc) },
    ]);
    return { txn, asset: this.assets.get(meta.guid) };
  }

  /** 修改材质：set 用点路径，例如 { "params.roughness": 0.3, "features.rim.enabled": true }；unset 恢复默认值。 */
  async editMaterial(guid: string, set: Record<string, unknown>, unset: string[], label: string | undefined, source: TxnSource): Promise<{ txn: string | null; asset: AssetRecord }> {
    const { rec, text, doc } = await this.assets.readMaterial(guid);
    const raw = JSON.parse(JSON.stringify(doc)) as Record<string, unknown>;
    const issues: Issue[] = [];
    for (const [k, v] of Object.entries(set ?? {})) setDeep(raw, k, v, issues);
    for (const k of unset ?? []) unsetDeep(raw, k);
    const n = normalizeMaterial(raw);
    issues.push(...n.issues, ...this.checkTextures(n.doc));
    if (issues.length) throw new CoreError('VALIDATION_FAILED', '材质修改无效（' + issues.length + ' 处）', issues, ['用 sdk_docs(topic="materials") 查看字段']);
    const after = toFileText(n.doc);
    if (after === text) return { txn: null, asset: rec };
    const keys = [...Object.keys(set ?? {}), ...(unset ?? [])];
    const txn = await this.fileTxn(label ?? '修改材质 ' + rec.name + '：' + keys.join('、'), source, [{ path: rec.path, before: text, after }]);
    return { txn, asset: this.assets.get(guid) };
  }

  /** 修改资产 meta（导入缩放、轴心、标签）。 */
  async updateMeta(guid: string, set: Record<string, unknown>, source: TxnSource): Promise<{ txn: string | null; asset: AssetRecord }> {
    const rec = this.assets.get(guid);
    const metaRel = rec.path + '.meta';
    const before = await this.assets.readText(metaRel);
    const meta = JSON.parse(JSON.stringify(rec.meta)) as Record<string, unknown>;
    const issues: Issue[] = [];
    for (const [k, v] of Object.entries(set ?? {})) {
      if (k === 'import.scale') { if (typeof v === 'number' && v > 0) setDeep(meta, k, v, issues); else issues.push({ path: k, reason: '必须是大于 0 的数字' }); }
      else if (k === 'import.pivot') { if (['bottom-center', 'center', 'origin', 'bottom-corner'].includes(v as string)) setDeep(meta, k, v, issues); else issues.push({ path: k, reason: '必须是 bottom-center / center / bottom-corner / origin' }); }
      else if (k.startsWith('import.') || k === 'preset') { const r = checkImportKey(k, v); if (r) issues.push({ path: k, reason: r }); else if (v === null) unsetDeep(meta, k); else setDeep(meta, k, v, issues); }
      else if (k === 'tags') { if (Array.isArray(v) && v.every((x) => typeof x === 'string')) meta.tags = v; else issues.push({ path: k, reason: '必须是字符串数组' }); }
      else if (k.startsWith('materials.') && k.length > 'materials.'.length && rec.type === 'model') {
        // 资源级默认材质：模型的某个材质槽默认用哪个材质（所有实例生效，实例可以再用 Model.slots 覆盖）
        const slot = k.slice('materials.'.length);
        const mats = ((meta.materials ??= {}) as Record<string, string>);
        if (v === null || v === '') delete mats[slot];
        else if (typeof v !== 'string' || this.assets.index.get(v)?.type !== 'material') issues.push({ path: k, reason: '必须是材质资产的 GUID 或 null' });
        else mats[slot] = v;
        if (!Object.keys(mats).length) delete meta.materials;
      }
      else issues.push({ path: k, reason: '只能修改 preset、import.*（scale、pivot、rotationY、normalize、lod、texture.maxSize / compress / normalMap）、tags、materials.<材质槽>（模型）' });
    }
    if (issues.length) throw new CoreError('VALIDATION_FAILED', 'meta 修改无效', issues);
    const after = toFileText(meta);
    if (after === before) return { txn: null, asset: rec };
    const txn = await this.fileTxn('修改资产设置 ' + rec.name + '：' + Object.keys(set).join('、'), source, [{ path: metaRel, before, after }]);
    return { txn, asset: this.assets.get(guid) };
  }

  /** 资产被谁引用（已加载的场景 + 材质） */
  async referencesOf(guid: string): Promise<{ scene: string; entity: string; name: string }[] | string[]> {
    const out: { scene: string; entity: string; name: string }[] = [];
    for (const rel of await this.listScenes()) {
      const st = await this.getScene(rel).catch(() => null);
      if (!st) continue;
      for (const e of st.doc.entities) if (JSON.stringify(e.components).includes(guid)) out.push({ scene: rel, entity: e.id, name: e.name });
    }
    // 模型 meta 里的默认材质也算引用
    for (const r of this.assets.index.values()) if (r.type === 'model' && Object.values((r.meta as { materials?: Record<string, string> }).materials ?? {}).includes(guid)) out.push({ scene: '（资源默认材质）', entity: r.guid, name: r.name });
    return out;
  }

  async materialsUsing(guid: string): Promise<string[]> {
    const out: string[] = [];
    for (const r of this.assets.index.values()) {
      if (r.type !== 'material') continue;
      try { const { doc } = await this.assets.readMaterial(r.guid); if (materialTextureRefs(doc).includes(guid)) out.push(r.guid); } catch { /* 忽略坏文件 */ }
    }
    return out;
  }

  // ---------------- 资源和文件夹的文件系统操作（可撤销） ----------------
  private async applyFsOps(ops: FsOp[], dir: 'undo' | 'redo'): Promise<void> {
    const list = dir === 'undo' ? [...ops].reverse() : ops;
    for (const op of list) {
      if (op.kind === 'move') {
        const [from, to] = dir === 'undo' ? [op.to, op.from] : [op.from, op.to];
        if (!(await this.assets.pathExists(from))) throw new CoreError('CONFLICT', (dir === 'undo' ? '无法撤销' : '无法重做') + '：' + from + ' 已经不存在（可能被外部移动或删除了）');
        if (await this.assets.pathExists(to)) throw new CoreError('CONFLICT', (dir === 'undo' ? '无法撤销' : '无法重做') + '：' + to + ' 已经有同名文件');
        await this.assets.movePath(from, to);
      } else if (dir === 'redo') {
        await fsp.mkdir(path.join(this.root, op.path), { recursive: true });
      } else {
        await fsp.rmdir(path.join(this.root, op.path)).catch(() => { /* 文件夹里又放了东西，就保留 */ });
      }
    }
    await this.assets.resync();
  }

  /** 先记入撤销历史再执行：文件监听可能在执行过程中就把变化推给编辑器，这时按 Ctrl+Z 必须撤销到这一步 */
  async fsTxn(label: string, source: TxnSource, ops: FsOp[]): Promise<string> {
    const txn = this.history.push({ label: source === 'ai' ? 'AI：' + label : label, source, scene: '', changes: [], fsops: ops });
    try { await this.applyFsOps(ops, 'redo'); } catch (e) { this.history.discard(txn.id); await this.assets.resync(); throw e; }
    this.emit({ type: 'history.changed' });
    return txn.id;
  }

  /** 资源路径或 GUID → 规范化的相对路径（文件或文件夹） */
  async resolveItem(item: string): Promise<{ path: string; dir: boolean }> {
    const rec = this.assets.index.get(item);
    const rel = rec ? rec.path : this.assets.checkPath(item);
    if (!(await this.assets.pathExists(rel))) throw new CoreError('NOT_FOUND', '资源或文件夹不存在：' + item, [], ['用 asset_search 或 asset_manage(action="folders") 查看']);
    return { path: rel, dir: await this.assets.isDir(rel) };
  }

  async mkdir(dir: string, source: TxnSource): Promise<{ txn: string | null; path: string }> {
    const rel = this.assets.checkPath(dir, '文件夹');
    if (/[\\:*?"<>|]/.test(rel)) throw new CoreError('VALIDATION_FAILED', '文件夹名不能包含 \\ : * ? " < > |');
    const ops: FsOp[] = [];
    const seg = rel.split('/');
    for (let i = 1; i <= seg.length; i++) {
      const p = seg.slice(0, i).join('/');
      if (!(await this.assets.pathExists(p))) ops.push({ kind: 'mkdir', path: p });
      else if (!(await this.assets.isDir(p))) throw new CoreError('CONFLICT', p + ' 已经是一个文件');
    }
    if (!ops.length) return { txn: null, path: rel };
    return { txn: await this.fsTxn('新建文件夹 ' + rel, source, ops), path: rel };
  }

  async moveItems(items: string[], toDir: string, source: TxnSource): Promise<{ txn: string | null; moved: { from: string; to: string }[]; warnings: string[] }> {
    const dest = this.assets.checkPath(toDir, '目标文件夹');
    if (!(await this.assets.isDir(dest))) throw new CoreError('NOT_FOUND', '目标文件夹不存在：' + dest, [], ['先用 asset_manage(action="mkdir") 新建']);
    const ops: FsOp[] = [];
    const warnings: string[] = [];
    for (const it of items) {
      const { path: from, dir } = await this.resolveItem(it);
      if (path.posix.dirname(from) === dest) continue;
      if (dir && (dest === from || dest.startsWith(from + '/'))) throw new CoreError('VALIDATION_FAILED', '不能把文件夹移动到它自己里面：' + from);
      if (dir && !from.includes('/')) throw new CoreError('VALIDATION_FAILED', '不能移动根目录 ' + from);
      const to = await this.assets.freePath(dest + '/' + path.posix.basename(from));
      ops.push({ kind: 'move', from, to });
      if (!dir && [...this.assets.index.values()].find((r) => r.path === from)?.type === 'model') {
        const siblings = (await fsp.readdir(path.join(this.root, path.posix.dirname(from)))).filter((n) => !n.endsWith('.meta') && n !== path.posix.basename(from));
        if (siblings.length) warnings.push(from + '：模型的外部贴图按相对路径查找，单独移动模型文件可能导致贴图缺失，建议移动整个文件夹');
      }
    }
    if (!ops.length) return { txn: null, moved: [], warnings: ['没有需要移动的项（已经在目标文件夹里）'] };
    const label = '移动 ' + (ops.length === 1 ? path.posix.basename((ops[0] as { from: string }).from) : ops.length + ' 项') + ' 到 ' + dest;
    const txn = await this.fsTxn(label, source, ops);
    return { txn, moved: ops.map((o) => ({ from: (o as { from: string }).from, to: (o as { to: string }).to })), warnings };
  }

  async renameItem(item: string, newName: string, source: TxnSource): Promise<{ txn: string | null; from: string; to: string }> {
    const { path: from, dir } = await this.resolveItem(item);
    if (!from.includes('/')) throw new CoreError('VALIDATION_FAILED', '不能重命名根目录 ' + from);
    let name = String(newName ?? '').trim();
    if (!name || /[\\/:*?"<>|]/.test(name) || name === '.' || name === '..') throw new CoreError('VALIDATION_FAILED', '名称不能为空，也不能包含 \\ / : * ? " < > |');
    if (!dir) {
      // 保留原扩展名：用户只写名字时自动补上
      const ext = from.toLowerCase().endsWith('.material.json') ? '.material.json' : path.posix.extname(from);
      if (!name.toLowerCase().endsWith(ext.toLowerCase())) name += ext;
    }
    const to = path.posix.dirname(from) + '/' + name;
    if (to === from) return { txn: null, from, to };
    if (to.toLowerCase() !== from.toLowerCase() && (await this.assets.pathExists(to))) throw new CoreError('CONFLICT', '已经有同名的' + (dir ? '文件夹' : '文件') + '：' + to);
    const ops: FsOp[] = to.toLowerCase() === from.toLowerCase()
      // 只改大小写：Windows 上要经过一个临时名字
      ? [{ kind: 'move', from, to: from + '.renaming' }, { kind: 'move', from: from + '.renaming', to }]
      : [{ kind: 'move', from, to }];
    const txn = await this.fsTxn('重命名 ' + path.posix.basename(from) + ' → ' + name, source, ops);
    return { txn, from, to };
  }

  /** 删除前的检查：涉及哪些资源、还有哪些引用（同一批里互相引用的不算） */
  async deletePlan(items: string[]): Promise<{ items: { path: string; dir: boolean }[]; assets: AssetRecord[]; references: { asset: string; by: string; where: string }[] }> {
    const resolved: { path: string; dir: boolean }[] = [];
    for (const it of items) {
      const r = await this.resolveItem(it);
      if (!r.path.includes('/')) throw new CoreError('VALIDATION_FAILED', '不能删除根目录 ' + r.path);
      if (!resolved.some((x) => x.path === r.path || r.path.startsWith(x.path + '/'))) resolved.push(r);
    }
    const assets: AssetRecord[] = [];
    for (const r of resolved) {
      if (r.dir) assets.push(...this.assets.assetsUnder(r.path));
      else { const g = [...this.assets.index.values()].find((x) => x.path === r.path); if (g) assets.push(g); }
    }
    const gone = new Set(assets.map((a) => a.guid));
    const references: { asset: string; by: string; where: string }[] = [];
    for (const a of assets) {
      for (const u of (await this.referencesOf(a.guid)) as { scene: string; entity: string; name: string }[]) {
        if (gone.has(u.entity)) continue;
        references.push({ asset: a.path, by: u.name, where: u.scene });
      }
      if (a.type === 'texture') for (const m of await this.materialsUsing(a.guid)) if (!gone.has(m)) references.push({ asset: a.path, by: this.assets.index.get(m)?.path ?? m, where: '材质贴图' });
    }
    return { items: resolved, assets, references };
  }

  /** 删除：移到 .aige/trash/<时间>/，可以撤销。必须 confirm=true */
  async deleteItems(items: string[], confirm: boolean, dryRun: boolean, source: TxnSource) {
    const plan = await this.deletePlan(items);
    const summary = { items: plan.items.map((x) => x.path), assets: plan.assets.length, references: plan.references };
    if (dryRun) return { txn: null, dryRun: true, ...summary };
    if (!confirm) {
      throw new CoreError('CONFIRM_REQUIRED', '删除 ' + plan.items.length + ' 项（含 ' + plan.assets.length + ' 个资源）需要确认' + (plan.references.length ? '，其中 ' + plan.references.length + ' 处引用会失效' : ''),
        plan.references.map((r) => ({ path: r.asset, reason: '被 ' + r.by + '（' + r.where + '）引用' })), ['先向用户确认，再带 confirm=true 重试；删除可以撤销']);
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const ops: FsOp[] = plan.items.map((x) => ({ kind: 'move', from: x.path, to: '.aige/trash/' + stamp + '/' + x.path }));
    const label = '删除 ' + (plan.items.length === 1 ? path.posix.basename(plan.items[0]!.path) : plan.items.length + ' 项');
    const txn = await this.fsTxn(label, source, ops);
    return { txn, dryRun: false, ...summary };
  }

  async undo(txnId?: string): Promise<Txn[]> {
    const txns = this.history.popUndo(txnId);
    for (const t of txns) {
      // 自定义事务（配表、预制体、地形等）先执行；只有自定义部分（没有场景变化）时不再碰场景
      if (t.custom) {
        try { await t.custom.undo(); }
        catch (err) {
          this.history.popRedo(t.id);
          this.emit({ type: 'history.changed' });
          throw err;
        }
        if (!t.changes.length && !t.settings) continue;
      }
      if (t.fsops) { await this.applyFsOps(t.fsops, 'undo'); continue; }
      if (t.files) { await this.applyFiles(t.files, 'undo'); continue; }
      if (!t.scene) continue;
      const st = await this.getScene(t.scene);
      applyChanges(st.doc, t.changes, 'undo', t.settings);
      this.markDirty(st);
      if (t.settings) this.emit({ type: 'scene.settings', scene: st.rel, settings: st.doc.settings });
      this.emitChanges(st, t.id, 'undo', '撤销：' + t.label, t.changes, 'undo');
    }
    this.emit({ type: 'history.changed' });
    return txns;
  }

  async redo(txnId?: string): Promise<Txn[]> {
    const txns = this.history.popRedo(txnId);
    for (const t of txns) {
      if (t.custom) {
        try { await t.custom.redo(); }
        catch (err) {
          this.history.popUndo(t.id);
          this.emit({ type: 'history.changed' });
          throw err;
        }
        if (!t.changes.length && !t.settings) continue;
      }
      if (t.fsops) { await this.applyFsOps(t.fsops, 'redo'); continue; }
      if (t.files) { await this.applyFiles(t.files, 'redo'); continue; }
      if (!t.scene) continue;
      const st = await this.getScene(t.scene);
      applyChanges(st.doc, t.changes, 'redo', t.settings);
      this.markDirty(st);
      if (t.settings) this.emit({ type: 'scene.settings', scene: st.rel, settings: st.doc.settings });
      this.emitChanges(st, t.id, 'redo', '重做：' + t.label, t.changes, 'redo');
    }
    this.emit({ type: 'history.changed' });
    return txns;
  }

  private emitChanges(st: SceneState, txn: string | null, source: TxnSource | 'undo' | 'redo', label: string, changes: EntityChange[], dir: 'undo' | 'redo' = 'redo'): void {
    st.onRoadChanges?.(changes);
    let entities = changes.map((c) => {
      const entity = dir === 'undo' ? c.before : c.after;
      return { id: c.id, entity, index: entity ? st.doc.entities.findIndex((e) => e.id === c.id) : -1 };
    });
    if (this.entityView) entities = this.entityView(st.rel, entities);
    this.emit({ type: 'scene.changed', scene: st.rel, txn, source, label, entities });
  }

  private markDirty(st: SceneState): void {
    st.dirty = true;
    if (st.timer) clearTimeout(st.timer);
    st.timer = setTimeout(() => { void this.write(st); }, WRITE_DEBOUNCE_MS);
  }

  private async write(st: SceneState): Promise<void> {
    if (st.timer) { clearTimeout(st.timer); st.timer = null; }
    if (!st.dirty || st.conflict) return;
    if (st.large) {
      st.dirty = false;
      try {
        await writeLargeScene(this.root, st.rel, st.doc, st.large);
        st.diskHash = st.large.get(st.rel) ?? st.diskHash;
        if (this.problems.delete(st.rel + '#write')) this.emit({ type: 'problem.resolved', file: st.rel });
      } catch (e) {
        st.dirty = true;
        this.addProblem(st.rel + '#write', { kind: 'write-error', file: st.rel, message: (e as Error).message, at: new Date().toISOString() });
      }
      return;
    }
    const text = serializeScene(st.doc);
    const hash = sha1(text);
    st.dirty = false;
    if (hash === st.diskHash) return;
    const prev = st.diskHash;
    st.diskHash = hash; // 先记下哈希，避免文件监听把自己的写入当成外部修改
    try {
      await atomicWrite(st.abs, text);
      if (this.problems.delete(st.rel + '#write')) this.emit({ type: 'problem.resolved', file: st.rel });
    } catch (e) {
      st.diskHash = prev;
      st.dirty = true;
      this.addProblem(st.rel + '#write', { kind: 'write-error', file: st.rel, message: (e as Error).message, at: new Date().toISOString() });
    }
  }

  /** 立即把所有未写盘的改动写入磁盘（Ctrl+S、退出时）。 */
  async flush(): Promise<void> {
    for (const st of this.scenes.values()) if (st.dirty) await this.write(st);
    for (const fn of this.flushHooks) await fn().catch(() => {});
  }

  /** 整批替换某一类问题（key 以 prefix 开头的）；脚本诊断、配表校验、预制体解析错误用 */
  setProblems(prefix: string, list: { key: string; problem: Problem }[]): void {
    let changed = false;
    for (const k of [...this.problems.keys()]) if (k.startsWith(prefix) && !list.some((x) => x.key === k)) { const old = this.problems.get(k)!; this.problems.delete(k); this.emit({ type: 'problem.resolved', file: old.file }); changed = true; }
    for (const x of list) {
      const old = this.problems.get(x.key);
      if (old && old.message === x.problem.message) continue;
      this.problems.set(x.key, x.problem);
      this.emit({ type: 'problem', problem: x.problem });
      changed = true;
    }
    void changed;
  }


  private addProblem(key: string, p: Problem): void {
    this.problems.set(key, p);
    this.emit({ type: 'problem', problem: p });
  }

  startWatching(): void {
    if (this.watcher) return;
    this.watcher = watch(this.root, { recursive: true }, (_ev, filename) => {
      if (!filename) return;
      const rel = toPosix(filename.toString());
      if (IGNORED.test(rel) || rel.includes('.tmp-')) return;
      const old = this.pendingFs.get(rel);
      if (old) clearTimeout(old);
      this.pendingFs.set(rel, setTimeout(() => { this.pendingFs.delete(rel); void this.onFileChanged(rel); }, 80));
    });
  }

  stopWatching(): void {
    this.watcher?.close();
    this.watcher = null;
    for (const t of this.pendingFs.values()) clearTimeout(t);
    this.pendingFs.clear();
  }

  /** 外部改了文件：没有未写盘改动就直接重载并记一个“外部修改”事务；有的话标记冲突。 */
  async onFileChanged(rel: string): Promise<void> {
    let handled = false;
    for (const fn of this.fileHooks) { try { if (fn(rel) === true) handled = true; } catch { /* 忽略 */ } }
    if (handled) return;
    if (rel === 'project.json') return this.reloadManifest();
    if (rel === 'assets' || rel === 'materials' || rel.startsWith('assets/') || rel.startsWith('materials/')) { this.assets.onFsChange(rel); return; }
    const largeKey = largeOwnerOf(rel, this.scenes.keys());
    if (largeKey) return this.onLargeFileChanged(this.scenes.get(largeKey)!, rel);
    if (rel.endsWith('.scene.json') && !this.scenes.has(rel)) { this.emit({ type: 'project.changed' }); return; }
    const st = this.scenes.get(rel);
    if (!st) return;
    const text = await readTextIfExists(st.abs);
    if (text === null) {
      this.addProblem(rel + '#parse', { kind: 'parse-error', file: rel, message: '场景文件被删除', at: new Date().toISOString() });
      return;
    }
    const hash = sha1(text);
    if (hash === st.diskHash) return;
    if (st.dirty) {
      st.conflict = { at: new Date().toISOString(), diskText: text };
      this.addProblem(rel + '#conflict', { kind: 'conflict', file: rel, message: '文件被外部修改，同时编辑器里还有未写盘的改动', at: st.conflict.at });
      return;
    }
    let doc: SceneDoc;
    try { doc = parseScene(text); } catch (e) {
      const ce = toCoreError(e, rel);
      this.addProblem(rel + '#parse', { kind: 'parse-error', file: rel, message: ce.message + ce.details.map((d) => '；' + d.path + '：' + d.reason).join(''), at: new Date().toISOString() });
      return;
    }
    if (this.problems.delete(rel + '#parse')) this.emit({ type: 'problem.resolved', file: rel });
    const changes = diffScenes(st.doc, doc);
    const settingsChanged = JSON.stringify(st.doc.settings) !== JSON.stringify(doc.settings);
    st.doc = doc;
    st.diskHash = hash;
    if (settingsChanged) this.emit({ type: 'scene.settings', scene: rel, settings: doc.settings });
    if (changes.length === 0) { this.emit({ type: 'scene.reloaded', scene: rel }); return; }
    const txn = this.history.push({ label: '外部修改：' + rel, source: 'external', scene: rel, changes });
    this.emitChanges(st, txn.id, 'external', txn.label, changes);
    this.emit({ type: 'history.changed' });
  }

  /** 大场景的 scene.json 或区块文件被外部修改：哈希和自己写入的一样就忽略；否则整体重载并按实体对比 */
  private async onLargeFileChanged(st: SceneState, rel: string): Promise<void> {
    const text = await readTextIfExists(path.join(this.root, rel));
    if (text !== null && st.large?.get(rel) === sha1(text)) return;
    if (text === null && !st.large?.has(rel)) return;
    if (st.dirty) {
      this.addProblem(st.rel + '#conflict', { kind: 'conflict', file: rel, message: '大场景文件被外部修改，同时编辑器里还有未写盘的改动（大场景不支持保留磁盘版本，下次写盘会覆盖）', at: new Date().toISOString() });
      return;
    }
    let r;
    try { r = await loadLargeScene(this.root, st.rel); } catch (e) {
      const ce = toCoreError(e, rel);
      this.addProblem(st.rel + '#parse', { kind: 'parse-error', file: rel, message: ce.message, at: new Date().toISOString() });
      return;
    }
    if (!r) return;
    if (this.problems.delete(st.rel + '#parse')) this.emit({ type: 'problem.resolved', file: st.rel });
    const changes = diffScenes(st.doc, r.doc);
    const settingsChanged = JSON.stringify(st.doc.settings) !== JSON.stringify(r.doc.settings);
    st.doc = r.doc;
    st.large = r.files;
    st.diskHash = sha1(r.text);
    if (settingsChanged) this.emit({ type: 'scene.settings', scene: st.rel, settings: r.doc.settings });
    if (changes.length === 0) { this.emit({ type: 'scene.reloaded', scene: st.rel }); return; }
    const txn = this.history.push({ label: '外部修改：' + rel, source: 'external', scene: st.rel, changes });
    this.emitChanges(st, txn.id, 'external', txn.label, changes);
    this.emit({ type: 'history.changed' });
  }

  /** 给领域模块（handlers/*）发事件：场景设置变化、自定义事件 */
  notify(e: CoreEvent): void { this.emit(e); }

  /** 标记场景需要写盘（领域模块直接改了 doc 之后调用） */
  touchScene(st: SceneState): void { this.markDirty(st); }

  /** 解决冲突：keep=disk 用磁盘版本覆盖内存；keep=memory 用内存版本覆盖磁盘。 */
  async resolveConflict(rel: string, keep: 'disk' | 'memory'): Promise<void> {
    const st = this.scenes.get(toPosix(rel));
    if (!st?.conflict) throw new CoreError('NOT_FOUND', '这个场景没有冲突：' + rel);
    const diskText = st.conflict.diskText;
    st.conflict = null;
    this.problems.delete(st.rel + '#conflict');
    this.emit({ type: 'problem.resolved', file: st.rel });
    if (keep === 'memory') { st.dirty = true; await this.write(st); return; }
    if (st.timer) { clearTimeout(st.timer); st.timer = null; }
    st.dirty = false;
    st.diskHash = '';
    await atomicWrite(st.abs + '.conflict-backup.json', serializeScene(st.doc));
    st.diskHash = sha1(diskText);
    const doc = parseScene(diskText);
    const changes = diffScenes(st.doc, doc);
    st.doc = doc;
    if (changes.length) {
      const txn = this.history.push({ label: '外部修改（解决冲突）：' + st.rel, source: 'external', scene: st.rel, changes });
      this.emitChanges(st, txn.id, 'external', txn.label, changes);
      this.emit({ type: 'history.changed' });
    }
  }

  private async reloadManifest(): Promise<void> {
    const text = await readTextIfExists(path.join(this.root, 'project.json'));
    if (text === null || sha1(text) === this.manifestHash) return;
    try {
      this.manifest = parseProject(text);
      this.manifestHash = sha1(text);
      if (this.problems.delete('project.json#parse')) this.emit({ type: 'problem.resolved', file: 'project.json' });
      this.emit({ type: 'project.changed' });
    } catch (e) {
      this.addProblem('project.json#parse', { kind: 'parse-error', file: 'project.json', message: (e as Error).message, at: new Date().toISOString() });
    }
  }

  async readWorkflow(): Promise<unknown> {
    const text = await readTextIfExists(path.join(this.root, 'design', 'workflow.json'));
    if (!text) return null;
    try { return JSON.parse(text); } catch { return null; }
  }

  async close(): Promise<void> {
    this.stopWatching();
    await this.flush();
  }
}

function summarize(changes: EntityChange[]): EditOutcome['changed'] {
  return changes.map((c) => ({
    id: c.id,
    name: (c.after ?? c.before)!.name,
    change: c.before === null ? 'created' : c.after === null ? 'deleted' : 'updated',
  }));
}

export function toCoreError(e: unknown, file?: string): CoreError {
  if (e instanceof CoreError) return e;
  if (e instanceof EditError) return new CoreError(e.code, e.message, e.details, e.code === 'NOT_FOUND' ? ['先用 scene_query 确认实体 id'] : ['按 details 修正后重试']);
  if (e instanceof FormatError) return new CoreError('VALIDATION_FAILED', (file ? file + '：' : '') + e.message, e.details);
  return new CoreError('INTERNAL', (e as Error)?.message ?? String(e));
}
/** 资产导入设置的校验（docs/03 第 4.4 节、06 第 3 节）；返回错误原因，合法返回 null */
function checkImportKey(k: string, v: unknown): string | null {
  const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
  switch (k) {
    case 'preset': return v === null || (typeof v === 'string' && /^[a-z][a-z0-9_-]*$/.test(v)) ? null : '必须是预设名（小写）或 null';
    case 'import.rotationY': return v === null || num(v) ? null : '必须是数字（度）';
    case 'import.normalize': return v === null || (typeof v === 'object' && ['height', 'grid', 'fit'].includes((v as { mode?: string }).mode ?? '') && num((v as { value?: unknown }).value) && (v as { value: number }).value > 0) ? null : '必须是 null 或 { mode: height|grid|fit, value: >0 }';
    case 'import.lod': return v === null || (Array.isArray(v) && v.length > 0 && v.every((x) => num(x) && x > 0 && x <= 1)) ? null : '必须是 (0,1] 的数字数组，例如 [1, 0.5, 0.2]';
    case 'import.texture.maxSize': return v === null || [256, 512, 1024, 2048, 4096].includes(v as number) ? null : '必须是 256 / 512 / 1024 / 2048 / 4096';
    case 'import.texture.compress': return v === null || ['ktx2-etc1s', 'ktx2-uastc', 'none'].includes(v as string) ? null : '必须是 ktx2-etc1s / ktx2-uastc / none';
    case 'import.texture.normalMap': return v === null || typeof v === 'boolean' ? null : '必须是 true / false';
    default: return '不认识的导入设置';
  }
}

function setDeep(obj: Record<string, unknown>, dotPath: string, value: unknown, issues: Issue[]): void {
  const seg = dotPath.split('.');
  let cur: Record<string, unknown> = obj;
  for (let i = 0; i < seg.length - 1; i++) {
    const k = seg[i]!;
    const next = cur[k];
    if (next === undefined || next === null) cur[k] = {};
    else if (typeof next !== 'object' || Array.isArray(next)) { issues.push({ path: dotPath, reason: seg.slice(0, i + 1).join('.') + ' 不是对象' }); return; }
    cur = cur[k] as Record<string, unknown>;
  }
  cur[seg[seg.length - 1]!] = JSON.parse(JSON.stringify(value ?? null));
}

function unsetDeep(obj: Record<string, unknown>, dotPath: string): void {
  const seg = dotPath.split('.');
  let cur: unknown = obj;
  for (let i = 0; i < seg.length - 1; i++) { cur = (cur as Record<string, unknown>)?.[seg[i]!]; if (!cur || typeof cur !== 'object') return; }
  delete (cur as Record<string, unknown>)[seg[seg.length - 1]!];
}
