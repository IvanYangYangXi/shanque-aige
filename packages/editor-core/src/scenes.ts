// 场景管理（scene_manage，docs/07）：新建、复制、重命名、删除（confirm）、切换、设为启动场景。
// 新建大场景只建 scene.json 骨架（地形、区块、流式加载由大场景模块负责）。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  createScene, defaultsOf, getComponentDef, newId, parseScene, serializeScene, toFileText,
  type EntityData, type SceneDoc,
} from '@aige/core';
import { CoreError } from './errors';
import { atomicWrite, readTextIfExists, toPosix } from './fsutil';
import type { TxnSource } from './history';
import type { ProjectService } from './project';

function comp(name: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const def = getComponentDef(name);
  return { ...(def ? defaultsOf(def) : {}), ...over };
}

/** 新场景的默认内容：地面、太阳、天光（和空白模板一致） */
export function defaultSceneEntities(): EntityData[] {
  return [
    { id: newId('e'), name: 'Ground', parent: null, tags: ['static'], components: { Transform: comp('Transform', { pos: [0, -0.05, 0] }), Primitive: comp('Primitive', { size: [30, 0.1, 30], color: '#7d8478', roughness: 0.95, castShadow: false }), RigidBody: comp('RigidBody', { type: 'fixed', mass: 0 }), Collider: comp('Collider', { friction: 0.8 }) } },
    { id: newId('e'), name: 'Sun', parent: null, components: { Transform: comp('Transform', { pos: [0, 10, 0], rot: [35, 0, 25] }), Light: comp('Light', { type: 'directional', color: '#fff4e5', intensity: 2.5, range: 0, castShadow: true }) } },
    { id: newId('e'), name: 'SkyLight', parent: null, components: { Transform: comp('Transform', { pos: [0, 6, 0] }), SkyLight: comp('SkyLight') } },
  ];
}

export class SceneManager {
  constructor(readonly project: ProjectService) {}

  private abs(rel: string): string { return path.join(this.project.root, rel); }

  /** 场景名或路径 → scenes/ 下的相对路径（自动补 .scene.json） */
  normalize(p: string, large = false): string {
    let rel = toPosix(String(p ?? '').trim()).replace(/^\.\//, '');
    if (!rel) throw new CoreError('VALIDATION_FAILED', '缺少场景路径或名字', [{ path: 'path', reason: '例如 level2 或 scenes/level2.scene.json' }]);
    if (!rel.startsWith('scenes/')) rel = 'scenes/' + rel;
    if (large) { rel = rel.replace(/\.scene\.json$/, '').replace(/\/scene\.json$/, '') + '/scene.json'; }
    else if (!rel.endsWith('.scene.json')) rel += '.scene.json';
    if (rel.split('/').some((s) => s === '..' || s === '' || /[\\:*?"<>|]/.test(s))) throw new CoreError('VALIDATION_FAILED', '场景路径不合法：' + rel);
    return rel;
  }

  private async exists(rel: string): Promise<boolean> {
    return (await readTextIfExists(this.abs(rel))) !== null;
  }

  private async writeOrRemove(rel: string, text: string | null): Promise<void> {
    if (text === null) { this.project.dropSceneState(rel); await fs.rm(this.abs(rel), { force: true }); }
    else await atomicWrite(this.abs(rel), text);
    this.project.emitEvent({ type: 'project.changed' });
  }

  private txn(label: string, source: TxnSource, undo: () => Promise<void>, redo: () => Promise<void>): string {
    const t = this.project.history.push({ label: source === 'ai' ? 'AI：' + label : label, source, scene: '', changes: [], custom: { undo, redo } });
    this.project.emitEvent({ type: 'history.changed' });
    return t.id;
  }

  async create(o: { path: string; empty?: boolean; large?: boolean; settings?: Record<string, unknown>; activate?: boolean }, source: TxnSource) {
    const rel = this.normalize(o.path, o.large);
    if (await this.exists(rel)) throw new CoreError('CONFLICT', '场景已存在：' + rel, [], ['换一个名字，或用 switch 切换到它']);
    const doc: SceneDoc = createScene({ camera: 'topdown', background: '#1f232a', ...(o.settings ?? {}) });
    // 大场景：只建骨架（区块尺寸、空的区块索引），具体格式见 docs/03 第 4.3 节
    if (o.large) doc.settings = { ...doc.settings, large: { chunkSize: 64, chunks: [] } };
    if (!o.empty) doc.entities = defaultSceneEntities();
    const text = serializeScene(doc);
    await this.writeOrRemove(rel, text);
    const prevActive = this.project.activeScene;
    if (o.activate !== false && !o.large) await this.project.setActiveScene(rel);
    const txn = this.txn('新建场景 ' + rel, source, async () => { if (this.project.activeScene === rel) await this.project.setActiveScene(prevActive); await this.writeOrRemove(rel, null); }, () => this.writeOrRemove(rel, text));
    return { txn, scene: rel, id: doc.id, activeScene: this.project.activeScene };
  }

  async duplicate(o: { from?: string; to: string; activate?: boolean }, source: TxnSource) {
    await this.project.flush();
    const from = this.normalize(o.from ?? this.project.activeScene);
    const to = this.normalize(o.to);
    const src = await this.project.getScene(from);
    if (await this.exists(to)) throw new CoreError('CONFLICT', '场景已存在：' + to);
    const doc: SceneDoc = JSON.parse(JSON.stringify(src.doc));
    const map = new Map(doc.entities.map((e) => [e.id, newId('e')] as const));
    doc.id = newId('s');
    for (const e of doc.entities) { e.id = map.get(e.id)!; if (e.parent) e.parent = map.get(e.parent) ?? null; }
    const text = serializeScene(doc);
    await this.writeOrRemove(to, text);
    const prevActive = this.project.activeScene;
    if (o.activate) await this.project.setActiveScene(to);
    const txn = this.txn('复制场景 ' + from + ' → ' + to, source, async () => { if (this.project.activeScene === to) await this.project.setActiveScene(prevActive); await this.writeOrRemove(to, null); }, () => this.writeOrRemove(to, text));
    return { txn, scene: to, id: doc.id, entities: doc.entities.length, activeScene: this.project.activeScene };
  }

  private async move(from: string, to: string): Promise<void> {
    await this.project.flush();
    await fs.mkdir(path.dirname(this.abs(to)), { recursive: true });
    await fs.rename(this.abs(from), this.abs(to));
    this.project.renameSceneState(from, to, this.abs(to));
    if (this.project.manifest.startScene === from) await this.setStartRaw(to);
    this.project.emitEvent({ type: 'project.changed' });
  }

  private async setStartRaw(rel: string): Promise<void> {
    this.project.manifest = { ...this.project.manifest, startScene: rel };
    await atomicWrite(this.abs('project.json'), toFileText(this.project.manifest));
  }

  async rename(o: { from?: string; to: string }, source: TxnSource) {
    const from = this.normalize(o.from ?? this.project.activeScene);
    const to = this.normalize(o.to);
    if (from === to) return { txn: null, from, to };
    if (!(await this.exists(from))) throw new CoreError('NOT_FOUND', '场景不存在：' + from);
    if (await this.exists(to)) throw new CoreError('CONFLICT', '场景已存在：' + to);
    await this.move(from, to);
    const txn = this.txn('重命名场景 ' + from + ' → ' + to, source, () => this.move(to, from), () => this.move(from, to));
    return { txn, from, to, activeScene: this.project.activeScene, startScene: this.project.manifest.startScene };
  }

  async remove(o: { path: string; confirm?: boolean; dryRun?: boolean }, source: TxnSource) {
    const rel = this.normalize(o.path);
    if (!(await this.exists(rel))) throw new CoreError('NOT_FOUND', '场景不存在：' + rel);
    if (rel === this.project.manifest.startScene) throw new CoreError('VALIDATION_FAILED', '不能删除启动场景 ' + rel, [], ['先用 scene_manage(action="set_start") 换一个启动场景']);
    let entities = 0;
    try { entities = parseScene((await readTextIfExists(this.abs(rel)))!).entities.length; } catch { /* 坏文件也可以删 */ }
    const plan = { scene: rel, entities, active: rel === this.project.activeScene };
    if (o.dryRun) return { txn: null, dryRun: true, ...plan };
    if (!o.confirm) throw new CoreError('CONFIRM_REQUIRED', '删除场景 ' + rel + '（' + entities + ' 个实体）需要确认', [{ path: rel, reason: '删除后移到 .aige/trash，可以撤销' }], ['先向用户确认，再带 confirm=true 重试']);
    await this.project.flush();
    const trash = '.aige/trash/' + new Date().toISOString().replace(/[:.]/g, '-') + '/' + rel;
    const prevActive = this.project.activeScene;
    const del = async () => {
      if (this.project.activeScene === rel) await this.project.setActiveScene(this.project.manifest.startScene);
      this.project.dropSceneState(rel);
      await fs.mkdir(path.dirname(this.abs(trash)), { recursive: true });
      await fs.rename(this.abs(rel), this.abs(trash));
      this.project.history.dropScene(rel);
      this.project.emitEvent({ type: 'project.changed' });
    };
    const restore = async () => {
      await fs.mkdir(path.dirname(this.abs(rel)), { recursive: true });
      await fs.rename(this.abs(trash), this.abs(rel));
      if (prevActive === rel) await this.project.setActiveScene(rel);
      this.project.emitEvent({ type: 'project.changed' });
    };
    await del();
    const txn = this.txn('删除场景 ' + rel, source, restore, del);
    return { txn, dryRun: false, ...plan, activeScene: this.project.activeScene };
  }

  async setStart(o: { path: string }, source: TxnSource) {
    const rel = this.normalize(o.path, /[\\/]scene\.json$/.test(o.path));
    await this.project.getScene(rel);
    const before = this.project.manifest.startScene;
    if (before === rel) return { txn: null, startScene: rel };
    await this.setStartRaw(rel);
    const txn = this.txn('设为启动场景 ' + rel, source, () => this.setStartRaw(before), () => this.setStartRaw(rel));
    return { txn, startScene: rel };
  }

  async switchTo(o: { path: string }) {
    const rel = this.normalize(o.path, /[\\/]scene\.json$/.test(o.path));
    await this.project.setActiveScene(rel);
    return { activeScene: rel };
  }
}
