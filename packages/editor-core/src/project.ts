// 项目服务：Core 是项目数据的唯一写入者（docs/02 第 2、4 节）。
import { watch, promises as fs, type FSWatcher } from 'node:fs';
import path from 'node:path';
import {
  applyChanges, applyEdit, diffScenes, EditError, FormatError, parseProject, parseScene, serializeScene,
  type EditOp, type EntityChange, type EntityData, type ProjectManifest, type SceneDoc,
} from '@aige/core';
import { CoreError } from './errors';
import { atomicWrite, readTextIfExists, resolveInside, sha1, toPosix } from './fsutil';
import { History, type Txn, type TxnSource } from './history';

export interface SceneState {
  rel: string;
  abs: string;
  doc: SceneDoc;
  diskHash: string;
  dirty: boolean;
  timer: NodeJS.Timeout | null;
  conflict: { at: string; diskText: string } | null;
}

export interface Problem {
  kind: 'conflict' | 'parse-error' | 'write-error';
  file: string;
  message: string;
  at: string;
}

export type CoreEvent =
  | { type: 'scene.changed'; scene: string; txn: string | null; source: TxnSource | 'undo' | 'redo'; label: string; entities: { id: string; entity: EntityData | null; index: number }[] }
  | { type: 'scene.reloaded'; scene: string }
  | { type: 'history.changed' }
  | { type: 'project.changed' }
  | { type: 'problem'; problem: Problem }
  | { type: 'problem.resolved'; file: string };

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

  private constructor(readonly root: string, manifest: ProjectManifest) {
    this.manifest = manifest;
    this.activeScene = manifest.startScene;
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
    return p;
  }

  on(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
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
        else if (it.name.endsWith('.scene.json')) out.push(toPosix(path.relative(this.root, abs)));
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
  async edit(rel: string | undefined, ops: EditOp[], label: string, source: TxnSource): Promise<EditOutcome> {
    const st = await this.getScene(rel ?? this.activeScene);
    if (st.conflict) throw new CoreError('CONFLICT', '场景文件被外部修改，和编辑器里未写盘的改动冲突：' + st.rel, [], ['先调用 project_status 查看冲突，再决定保留哪一份']);
    let result;
    try { result = applyEdit(st.doc, ops); } catch (e) { throw toCoreError(e); }
    if (result.changes.length === 0) return { txn: null, refs: result.refs, changed: [], warnings: result.warnings };
    const fullLabel = source === 'ai' ? 'AI：' + label : label;
    const txn = this.history.push({ label: fullLabel, source, scene: st.rel, changes: result.changes });
    this.markDirty(st);
    this.emitChanges(st, txn.id, source, fullLabel, result.changes);
    this.emit({ type: 'history.changed' });
    return { txn: txn.id, refs: result.refs, changed: summarize(result.changes), warnings: result.warnings };
  }

  async undo(txnId?: string): Promise<Txn[]> {
    const txns = this.history.popUndo(txnId);
    for (const t of txns) {
      const st = await this.getScene(t.scene);
      applyChanges(st.doc, t.changes, 'undo');
      this.markDirty(st);
      this.emitChanges(st, t.id, 'undo', '撤销：' + t.label, t.changes, 'undo');
    }
    this.emit({ type: 'history.changed' });
    return txns;
  }

  async redo(txnId?: string): Promise<Txn[]> {
    const txns = this.history.popRedo(txnId);
    for (const t of txns) {
      const st = await this.getScene(t.scene);
      applyChanges(st.doc, t.changes, 'redo');
      this.markDirty(st);
      this.emitChanges(st, t.id, 'redo', '重做：' + t.label, t.changes, 'redo');
    }
    this.emit({ type: 'history.changed' });
    return txns;
  }

  private emitChanges(st: SceneState, txn: string | null, source: TxnSource | 'undo' | 'redo', label: string, changes: EntityChange[], dir: 'undo' | 'redo' = 'redo'): void {
    const entities = changes.map((c) => {
      const entity = dir === 'undo' ? c.before : c.after;
      return { id: c.id, entity, index: entity ? st.doc.entities.findIndex((e) => e.id === c.id) : -1 };
    });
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
    if (rel === 'project.json') return this.reloadManifest();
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
    st.doc = doc;
    st.diskHash = hash;
    if (changes.length === 0) { this.emit({ type: 'scene.reloaded', scene: rel }); return; }
    const txn = this.history.push({ label: '外部修改：' + rel, source: 'external', scene: rel, changes });
    this.emitChanges(st, txn.id, 'external', txn.label, changes);
    this.emit({ type: 'history.changed' });
  }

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
