// 编辑器的所有修改操作：一律通过 Core 的命令总线（scene.edit / history.*），不直接改本地数据。
import type { EditOp, SceneDoc } from '@aige/core';
import { Rpc, RpcError } from './rpc';
import { addLocalLog, get, set, toast, type AssetRecord, type ProjectInfo, type TxnSummary } from './store';
import type { Viewport } from './viewport';

let rpc: Rpc;
let vp: Viewport | null = null;
export const bindRpc = (r: Rpc) => { rpc = r; };
export const bindViewport = (v: Viewport | null) => { vp = v; };
export const viewport = () => vp;
export const getRpc = () => rpc;

function report(e: unknown) {
  const err = e as RpcError;
  const detail = err.details?.[0];
  const msg = (err.message ?? String(e)) + (detail ? '：' + detail.path + ' ' + detail.reason : '');
  toast(msg);
  addLocalLog('error', msg, 'editor');
}

export async function edit(label: string, ops: EditOp[]): Promise<{ txn: string | null; refs: Record<string, string> } | null> {
  try {
    return await rpc.call('scene.edit', { scene: get().scene, label, ops, source: 'user' });
  } catch (e) { report(e); return null; }
}

/** force=true（重新连上 Core 时）：不管场景有没有切换都重新拉取，Core 重启期间文件可能被改过 */
export async function loadProject(force = false) {
  const info = await rpc.call<ProjectInfo>('project.info');
  set({ project: info });
  if (force || get().scene !== info.activeScene || !get().doc) await loadScene(info.activeScene, !force);
}

export async function loadScene(scene: string, clearSelection = true) {
  const r = await rpc.call<{ scene: string; doc: SceneDoc }>('scene.get', { scene });
  const ids = new Set(r.doc.entities.map((e) => e.id));
  set({ scene: r.scene, doc: r.doc, selection: clearSelection ? [] : get().selection.filter((id) => ids.has(id)) });
}

export async function refreshHistory() {
  const r = await rpc.call<{ items: TxnSummary[] }>('history.list', { limit: 100 });
  set({ history: r.items });
}

export async function refreshStatus() {
  const r = await rpc.call<{ problems: { kind: string; file: string; message: string; at: string }[] }>('project.status');
  set({ problems: r.problems });
}

export function select(ids: string[]) { set(ids.length ? { selection: ids, rightTab: 'details' } : { selection: ids }); }

const nameOf = (id: string) => get().doc?.entities.find((e) => e.id === id)?.name ?? id;

export type NewKind = 'box' | 'sphere' | 'cylinder' | 'capsule' | 'plane' | 'point-light' | 'spot-light' | 'sky-light' | 'empty';

export async function createEntity(kind: NewKind) {
  const [x, , z] = vp?.groundTarget() ?? [0, 0, 0];
  const prim = (shape: string, name: string, y = 0.5, size?: number[]) => ({ op: 'create' as const, ref: 'n', name, components: { Transform: { pos: [x, y, z] }, Primitive: size ? { shape, size } : { shape } } });
  const op: EditOp =
    kind === 'box' ? prim('box', 'Cube') :
    kind === 'sphere' ? prim('sphere', 'Sphere') :
    kind === 'cylinder' ? prim('cylinder', 'Cylinder') :
    kind === 'capsule' ? prim('capsule', 'Capsule', 1, [1, 2, 1]) :
    kind === 'plane' ? prim('plane', 'Plane', 0.01, [4, 1, 4]) :
    kind === 'point-light' ? { op: 'create', ref: 'n', name: 'PointLight', components: { Transform: { pos: [x, 3, z] }, Light: { type: 'point', intensity: 30, range: 12 } } } :
    kind === 'spot-light' ? { op: 'create', ref: 'n', name: 'SpotLight', components: { Transform: { pos: [x, 5, z] }, Light: { type: 'spot', intensity: 60, range: 20, angle: 50 } } } :
    kind === 'sky-light' ? { op: 'create', ref: 'n', name: 'SkyLight', components: { Transform: { pos: [x, 6, z] }, SkyLight: {} } } :
    { op: 'create', ref: 'n', name: 'Empty', components: { Transform: { pos: [x, 0, z] } } };
  const r = await edit('新建 ' + (op as { name: string }).name, [op]);
  if (r?.refs.n) select([r.refs.n]);
}

export async function deleteSelected() {
  const ids = get().selection;
  if (!ids.length) return;
  await edit('删除 ' + (ids.length === 1 ? nameOf(ids[0]!) : ids.length + ' 个实体'), ids.map((id) => ({ op: 'delete', id })));
}

export async function duplicateSelected() {
  const ids = get().selection;
  if (!ids.length) return;
  const r = await edit('复制 ' + (ids.length === 1 ? nameOf(ids[0]!) : ids.length + ' 个实体'), ids.map((id, i) => ({ op: 'duplicate', id, ref: 'd' + i })));
  if (r) select(ids.map((_, i) => r.refs['d' + i]!).filter(Boolean));
}

export async function rename(id: string, name: string) {
  if (!name.trim() || name === nameOf(id)) return;
  await edit('重命名 ' + nameOf(id) + ' → ' + name, [{ op: 'update', id, name: name.trim() }]);
}

export async function setPath(id: string, path: string, value: unknown) {
  await edit('修改 ' + nameOf(id) + ' 的 ' + path.replace(/^components\./, ''), [{ op: 'update', id, set: { [path]: value } }]);
}

export async function addComponent(id: string, comp: string) {
  await edit('给 ' + nameOf(id) + ' 添加 ' + comp, [{ op: 'update', id, components: { [comp]: {} } }]);
}

export async function removeComponent(id: string, comp: string) {
  await edit('移除 ' + nameOf(id) + ' 的 ' + comp, [{ op: 'update', id, unset: ['components.' + comp] }]);
}

export async function reparent(id: string, parent: string | null) {
  await edit('调整 ' + nameOf(id) + ' 的父实体', [{ op: 'reparent', id, parent }]);
}

export async function commitTransform(id: string, t: { pos: number[]; rot: number[]; scale: number[] }, mode: string) {
  const verb = mode === 'translate' ? '移动' : mode === 'rotate' ? '旋转' : '缩放';
  await edit(verb + ' ' + nameOf(id), [{ op: 'update', id, components: { Transform: t } }]);
}

export async function undo(txn?: string) {
  try { await rpc.call('history.undo', txn ? { txn } : {}); } catch (e) { report(e); }
}

export async function redo(txn?: string) {
  try { await rpc.call('history.redo', txn ? { txn } : {}); } catch (e) { report(e); }
}

export async function flush() {
  try { await rpc.call('file.flush'); toast('已写盘'); } catch (e) { report(e); }
}

export async function resolveConflict(scene: string, keep: 'disk' | 'memory') {
  try { await rpc.call('project.resolveConflict', { scene, keep }); await refreshStatus(); } catch (e) { report(e); }
}

export async function togglePlay() {
  if (!vp) return;
  try {
    if (get().playing) { vp.stopPlay(); rpc.notify('runtime.status', { running: false }); }
    else { await vp.startPlay(); rpc.notify('runtime.status', { running: true, scene: get().scene }); }
  } catch (e) { report(e); }
}
// ---------------- 资产 ----------------
export async function refreshAssets() {
  const r = await rpc.call<{ items: AssetRecord[] }>('asset.list', { limit: 1000 });
  set({ assets: r.items });
}

export function selectAsset(guid: string | null) {
  set(guid ? { assetSel: guid, rightTab: 'asset', narrowTab: 'asset' } : { assetSel: null });
}

export const assetOf = (guid: string | null | undefined) => (guid ? get().assets.find((a) => a.guid === guid) : undefined);

/** 拖放或选择的文件（含文件夹里的相对路径）上传到 _inbox 的临时目录，再让 Core 入库 */
export async function uploadFiles(files: { file: File; path: string }[]): Promise<AssetRecord[]> {
  if (!files.length) return [];
  const folder = '.upload-' + Date.now().toString(36);
  set({ importing: get().importing + files.length });
  try {
    for (const f of files) {
      const rel = 'assets/_inbox/' + folder + '/' + f.path.replace(/^\/+/, '');
      const r = await fetch('/api/upload?path=' + encodeURIComponent(rel), { method: 'POST', body: f.file });
      if (!r.ok) throw new Error('上传失败：' + f.path + '（' + ((await r.json().catch(() => ({}))) as { error?: string }).error + '）');
    }
    const r = await rpc.call<{ imported: AssetRecord[]; skipped: string[]; warnings: string[] }>('asset.processInbox', { folder });
    await refreshAssets();
    const msg = '已导入 ' + r.imported.length + ' 个资源' + (r.skipped.length ? '，' + r.skipped.length + ' 个文件类型不支持' : '');
    toast(msg);
    addLocalLog(r.skipped.length ? 'warn' : 'info', msg + (r.skipped.length ? '：' + r.skipped.join('、') : ''));
    return r.imported;
  } catch (e) { report(e); return []; }
  finally { set({ importing: Math.max(0, get().importing - files.length) }); }
}

/** 把资产放进场景或用到实体上（从资源浏览器拖进视口，或拖入文件导入后） */
export async function dropAsset(guid: string, point: [number, number, number], targetEntity: string | null) {
  const a = assetOf(guid);
  if (!a) return;
  const doc = get().doc;
  const target = targetEntity ? doc?.entities.find((e) => e.id === targetEntity) : undefined;
  if (a.type === 'model') {
    const name = a.name.replace(/\.[^.]+$/, '');
    const r = await edit('放置模型 ' + name, [{ op: 'create', ref: 'n', name, components: { Transform: { pos: point }, Model: { asset: guid } } }]);
    if (r?.refs.n) select([r.refs.n]);
  } else if (a.type === 'material') {
    if (!target) { toast('把材质拖到场景里的物体上'); return; }
    const comp = target.components.Primitive ? 'Primitive' : target.components.Model ? 'Model' : null;
    if (!comp) { toast(target.name + ' 没有 Primitive 或 Model 组件，不能赋材质'); return; }
    await edit('给 ' + target.name + ' 赋材质 ' + a.name, [{ op: 'update', id: target.id, set: { ['components.' + comp + '.material']: guid } }]);
  } else if (a.type === 'hdri') {
    const sky = doc?.entities.find((e) => e.components.SkyLight);
    if (sky) await edit('天光使用 ' + a.name, [{ op: 'update', id: sky.id, set: { 'components.SkyLight.mode': 'texture', 'components.SkyLight.texture': guid } }]);
    else await edit('新建天光 ' + a.name, [{ op: 'create', name: 'SkyLight', components: { Transform: { pos: [0, 6, 0] }, SkyLight: { mode: 'texture', texture: guid } } }]);
  } else if (a.type === 'texture') {
    toast('贴图请拖到材质的贴图槽，或在资源属性里选择');
  } else {
    toast('这类资源还不能放进场景');
  }
}

export async function createMaterial(name = 'NewMaterial') {
  try {
    const r = await rpc.call<{ asset: AssetRecord }>('asset.createMaterial', { name });
    await refreshAssets();
    selectAsset(r.asset.guid);
  } catch (e) { report(e); }
}

export async function editMaterial(guid: string, setMap: Record<string, unknown>) {
  try { await rpc.call('asset.editMaterial', { guid, set: setMap }); } catch (e) { report(e); }
}

export async function updateMeta(guid: string, setMap: Record<string, unknown>) {
  try { await rpc.call('asset.updateMeta', { guid, set: setMap }); } catch (e) { report(e); }
}

export function toggleOutline() {
  const v = !get().showOutline;
  localStorage.setItem('aige.showOutline', v ? '1' : '0');
  set({ showOutline: v });
  toast(v ? '已开启选中描边' : '已关闭选中描边');
}