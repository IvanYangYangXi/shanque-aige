import { translate, currentText } from './i18n';
// 编辑器的所有修改操作：一律通过 Core 的命令总线（scene.edit / history.*），不直接改本地数据。
import { readTransform } from '@aige/runtime';
import { junctionPorts,restKey } from '@aige/core';
import type { EditOp, SceneDoc } from '@aige/core';
import { Rpc, RpcError } from './rpc';
import { addLocalLog, get, set, toast, type AssetRecord, type ProjectInfo, type TxnSummary } from './store';
import { planSlots, type TextureExport } from './model-util';
import { canvasToPngBlob, loadImage, textureToCanvas } from './texture-util';
import { ask } from './overlays';
import { assetUrl } from './viewport';
import type { Texture } from 'three/webgpu';
import { is2D } from './two-d-editor';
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

/** 范围选择的起点（最后一次普通点击或 Ctrl 点击的实体） */
let anchor: string | null = null;

export function select(ids: string[]) {
  if (ids.length === 1) anchor = ids[0]!;
  set(ids.length ? { selection: ids, rightTab: 'details' } : { selection: ids });
}

/**
 * 列表里的点选（和 UE、资源管理器一致）：
 * 单击 = 只选它；Ctrl = 切换它；Shift = 从起点选到它（范围）；Ctrl+Shift = 把范围追加到已选。
 */
export function selectInList(order: string[], id: string, ctrl: boolean, shift: boolean) {
  const cur = get().selection;
  if (shift) {
    const from = anchor && order.includes(anchor) ? anchor : cur.find((x) => order.includes(x)) ?? id;
    const i = order.indexOf(from), j = order.indexOf(id);
    const range = order.slice(Math.min(i, j), Math.max(i, j) + 1);
    const next = ctrl ? [...cur, ...range.filter((x) => !cur.includes(x))] : range;
    set({ selection: next, rightTab: 'details' }); // 范围选择不改变起点
    return;
  }
  if (ctrl) {
    anchor = id;
    set({ selection: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id], rightTab: 'details' });
    return;
  }
  select([id]);
}

const nameOf = (id: string) => get().doc?.entities.find((e) => e.id === id)?.name ?? id;

export type NewKind = 'audio-source' | 'camera' | 'directional' | 'post' | 'box' | 'sphere' | 'cylinder' | 'capsule' | 'plane' | 'point-light' | 'spot-light' | 'sky-light' | 'height-fog' | 'local-fog' | 'water-surface' | 'road' | 'curve' | 'junction' | 'region' | 'polygon' | 'empty';

export async function createEntity(kind: NewKind) {
  const [x, , z] = vp?.groundTarget() ?? [0, 0, 0];
  const prim = (shape: string, name: string, y = 0.5, size?: number[]) => ({ op: 'create' as const, ref: 'n', name, components: { Transform: { pos: [x, y, z] }, Primitive: size ? { shape, size } : { shape } } });
  const ground = (dx = 0, dz = 0) => vp?.view.world?.field.heightAt(x + dx, z + dz) ?? 0;
  const y = ground();
  const op: EditOp =
    kind === 'junction' ? {
      op:'create',ref:'n',name:'路口',components:{Transform:{pos:[x,y,z]},RoadJunction:{shape:'tee',ports:junctionPorts('tee')}}
    } :
    kind === 'road' || kind === 'curve' ? { op: 'create', ref: 'n', name: kind==='road'?'Road':'Curve', components: { Transform: { pos: [x, y, z] /* 起点 */ }, Spline: {
      points: [[0,0,0], [5,ground(5)-y,0], [10,ground(10,3)-y,3]], width: 4, road: kind==='road', color: kind==='road'?'#987958':'#ffcc33' } } } :
    kind === 'region' || kind === 'polygon' ? { op: 'create', ref: 'n', name: 'Region', components: {
      Transform: { pos: [x, y, z] }, RegionVolume: { shape: kind === 'polygon' ? 'polygon' : 'box' } } } :
    kind === 'box' ? prim('box', 'Cube') :
    kind === 'sphere' ? prim('sphere', 'Sphere') :
    kind === 'cylinder' ? prim('cylinder', 'Cylinder') :
    kind === 'capsule' ? prim('capsule', 'Capsule', 1, [1, 2, 1]) :
    kind === 'plane' ? prim('plane', 'Plane', 0.01, [4, 1, 4]) :
    kind === 'camera' ? { op: 'create', ref: 'n', name: 'Camera', components: {
      Transform: vp ? readTransform(vp.camera) : { pos: [x, y+2, z+5] },
      Camera: { fov: vp?.camera.fov ?? 50, main: !get().doc?.entities.some(e => e.components.Camera && (e.components.Camera as {main?:boolean}).main !== false) }
    } } :
    kind === 'audio-source' ? {op:'create',ref:'n',name:'AudioSource',components:{Transform:{pos:[x,y+1,z]},AudioSource:{spatial:true}}} :
    kind === 'post' ? { op: 'create', ref: 'n', name: 'PostProcessVolume', components: { Transform: { pos: [x, y+2, z] }, PostProcessVolume: {} } } :
    kind === 'directional' ? { op: 'create', ref: 'n', name: 'Sun', components: { Transform: { pos: [x, y+6, z], rot: [30,0,25] }, Light: { type: 'directional', intensity: 3, castShadow: true } } } :
    kind === 'point-light' ? { op: 'create', ref: 'n', name: 'PointLight', components: { Transform: { pos: [x, y+3, z] }, Light: { type: 'point', intensity: 30, range: 12 } } } :
    kind === 'spot-light' ? { op: 'create', ref: 'n', name: 'SpotLight', components: { Transform: { pos: [x, y+5, z] }, Light: { type: 'spot', intensity: 60, range: 20, angle: 50 } } } :
    kind === 'height-fog' ? { op: 'create', ref: 'n', name: 'HeightFog', components: { Transform: { pos: [x, 0, z] }, HeightFog: {} } } :
    kind === 'local-fog' ? { op: 'create', ref: 'n', name: 'LocalFog', components: { Transform: { pos: [x, 2, z] }, LocalFog: {} } } :
    kind === 'water-surface' ? { op: 'create', ref: 'n', name: 'WaterSurface', components: { Transform: { pos: [x, 0, z] }, WaterSurface: {} } } :
    kind === 'sky-light' ? { op: 'create', ref: 'n', name: 'SkyLight', components: { Transform: { pos: [x, 6, z] }, SkyLight: {} } } :
    { op: 'create', ref: 'n', name: 'Empty', components: { Transform: { pos: [x, 0, z] } } };
  const r = await edit('新建 ' + (op as { name: string }).name, [op]);
  if (r?.refs.n) {
    select([r.refs.n]);
    if (kind === 'road' || kind === 'curve' || kind === 'polygon') toast(translate('拖动控制点调整形状，Ctrl + 单击地面追加点'));
  }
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
  const verb = mode === 'pilot' ? '调整镜头' : mode === 'translate' ? '移动' : mode === 'rotate' ? '旋转' : '缩放';
  await edit(verb + ' ' + nameOf(id), [{ op: 'update', id, components: { Transform: t } }]);
}

export async function undo(txn?: string) {
  await vp?.flushPilot();
  try { await rpc.call('history.undo', txn ? { txn } : {}); } catch (e) { report(e); }
}

export async function redo(txn?: string) {
  await vp?.flushPilot();
  try { await rpc.call('history.redo', txn ? { txn } : {}); } catch (e) { report(e); }
}

export async function flush() {
  await vp?.flushPilot();
  try { await rpc.call('file.flush'); toast(currentText()('已写盘')); } catch (e) { report(e); }
}

export async function resolveConflict(scene: string, keep: 'disk' | 'memory') {
  try { await rpc.call('project.resolveConflict', { scene, keep }); await refreshStatus(); } catch (e) { report(e); }
}

/**
 * ▶ / ■：和 MCP run_start 走同一个 Core 入口（run.start / run.stop），由 Core 统一准备并下发脚本 bundle、
 * 输入配置，并登记 running 状态与日志。Core 再通过 ui.run 回到本页面的 viewport.startPlay。
 * 以前这里直接 vp.startPlay() 不带 scripts，组件 Schema 注册了但项目脚本一个都没下发，运行时只有编辑态实体。
 */
export async function togglePlay() {
  await vp?.flushPilot();
  if (!vp) return;
  try {
    if (get().playing) await rpc.call('run.stop');
    else await rpc.call('run.start', { scene: get().scene });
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
/** targetDir：导入到这个文件夹（原样放入）；不传则按类型放进 assets/models、assets/textures 等 */
export async function uploadFiles(files: { file: File; path: string }[], targetDir?: string): Promise<AssetRecord[]> {
  if (!files.length) return [];
  const folder = '.upload-' + Date.now().toString(36);
  set({ importing: get().importing + files.length });
  try {
    for (const f of files) {
      const rel = 'assets/_inbox/' + folder + '/' + f.path.replace(/^\/+/, '');
      const r = await fetch('/api/upload?path=' + encodeURIComponent(rel), { method: 'POST', body: f.file });
      if (!r.ok) throw new Error(translate('上传失败：') + f.path + '（' + ((await r.json().catch(() => ({}))) as { error?: string }).error + '）');
    }
    const r = await rpc.call<{ imported: AssetRecord[]; skipped: string[]; warnings: string[] }>('asset.processInbox', { folder, targetDir });
    await refreshAssets();
    const msg = translate('已导入') + ' ' + r.imported.length + ' ' + translate('个资源') + (targetDir ? ' ' + translate('到') + ' ' + targetDir : '') + (r.skipped.length ? '，' + r.skipped.length + ' ' + translate('个文件类型不支持') : '');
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
    if (!target) { toast(translate('把材质拖到场景里的物体上')); return; }
    const comp = target.components.Primitive ? 'Primitive' : target.components.Model ? 'Model' : target.components.RoadJunction ? 'RoadJunction' : (target.components.Spline as {road?:boolean})?.road ? 'Spline' : null;
    if (!comp) { toast(target.name + ' ' + translate('不支持材质')); return; }
    await edit('给 ' + target.name + ' 赋材质 ' + a.name, [{ op: 'update', id: target.id, set: { ['components.' + comp + '.material']: guid } }]);
  } else if (a.type === 'hdri') {
    const sky = doc?.entities.find((e) => e.components.SkyLight);
    if (sky) await edit('天光使用 ' + a.name, [{ op: 'update', id: sky.id, set: { 'components.SkyLight.mode': 'texture', 'components.SkyLight.texture': guid } }]);
    else await edit('新建天光 ' + a.name, [{ op: 'create', name: 'SkyLight', components: { Transform: { pos: [0, 6, 0] }, SkyLight: { mode: 'texture', texture: guid } } }]);
  } else if (a.type === 'texture' && is2D()) {
    // 2D：贴图拖进视口 = 新建精灵（轴心在底边中点，尺寸按像素 / pixelsPerUnit 自动计算）
    const name = a.name.replace(/\.[^.]+$/, '');
    const r = await edit('放置精灵 ' + name, [{ op: 'create', ref: 'n', name, components: { Transform: { pos: point }, Sprite: { texture: guid, pivot: [0.5, 0] } } }]);
    if (r?.refs.n) select([r.refs.n]);
  } else if (a.type === 'tileset') {
    const name = a.name.replace(/\.tileset\.json$/, '');
    const tm = targetEntity && doc?.entities.find((e) => e.id === targetEntity && e.components.Tilemap);
    if (tm) await edit('Tilemap 换图块集 ' + name, [{ op: 'update', id: tm.id, set: { 'components.Tilemap.tileset': guid } }]);
    else { const r = await edit('新建 Tilemap ' + name, [{ op: 'create', ref: 'n', name: 'Tilemap', components: { Transform: { pos: [Math.round(point[0]), Math.round(point[1]), 0] }, Tilemap: { tileset: guid } } }]); if (r?.refs.n) select([r.refs.n]); }
  } else if (a.type === 'texture') {
    toast(translate('贴图请拖到材质的贴图槽，或在资源属性里选择（2D 视图里拖进视口会新建精灵）'));
  } else {
    toast(translate('这类资源还不能放进场景'));
  }
}

export async function animateMaterial(guid:string,duration=1){
  const asset=assetOf(guid);
  if(!asset || asset.type!=='material')return;
  const existing=get().doc?.entities.find(e=>(e.components.MaterialTrack as {asset?:string})?.asset===guid);
  let id=existing?.id;
  if(!existing?.components.KeyframeMotion){

    const KeyframeMotion={clip:JSON.stringify({mode:'once',ease:'smooth',duration:Math.max(.05,Math.min(duration,600)),
      keys:[{...restKey,groups:[]},{...restKey,t:1,groups:[]}]})};
    const r=await edit('绑定共享材质动画',[id?{op:'update',id,components:{KeyframeMotion}}:{
      op:'create',ref:'binding',name:'共享材质 · '+asset.name,components:{Transform:{},MaterialTrack:{asset:guid},KeyframeMotion}
    }]);
    if(!r)return;
    id??=r.refs.binding;
  }
  if(id){select([id]);set({bottomTab:'animation',narrowTab:'animation'});}
}

export async function createMaterial(name = 'NewMaterial', dir?: string, apply?: (guid:string)=>void, post = false) {
  try {
    const r = await rpc.call<{ asset: AssetRecord }>('asset.createMaterial', { name, dir, material: post ? {parent:'post'} : undefined });
    await refreshAssets();
    if (apply) apply(r.asset.guid); else selectAsset(r.asset.guid);
  } catch (e) { report(e); }
}

export async function editMaterial(guid: string, setMap: Record<string, unknown>) {
  try { await rpc.call('asset.editMaterial', { guid, set: setMap }); } catch (e) { report(e); }
}

export async function updateMeta(guid: string, setMap: Record<string, unknown>) {
  try { await rpc.call('asset.updateMeta', { guid, set: setMap }); } catch (e) { report(e); }
}

export function setViewSetting<K extends keyof import('./store').ViewSettings>(k: K, v: import('./store').ViewSettings[K]) {
  const vs = { ...get().viewSettings, [k]: v };
  localStorage.setItem('aige.viewSettings', JSON.stringify(vs));
  set({ viewSettings: vs });
}

export function toggleGameView() {
  const v = !get().gameView;
  set({ gameView: v });
  toast(v ? currentText()('游戏视图：开（G 退出）') : currentText()('游戏视图：关'));
}

// ---------------- 实时预览（不写盘、不进撤销历史；提交时才走命令总线） ----------------
function setIn(obj: Record<string, unknown>, dotPath: string, value: unknown) {
  const seg = dotPath.split('.');
  let cur = obj;
  for (let i = 0; i < seg.length - 1; i++) {
    const k = seg[i]!;
    cur[k] = { ...((cur[k] as Record<string, unknown>) ?? {}) };
    cur = cur[k] as Record<string, unknown>;
  }
  cur[seg[seg.length - 1]!] = value;
}

/** 预览实体组件的修改；value 为 undefined 表示恢复成已提交的数据 */
export function previewEntity(id: string, path: string, value: unknown) {
  const e = get().doc?.entities.find((x) => x.id === id);
  if (!vp || !e) return;
  if (value === undefined) { vp.view.upsert(e); return; }
  const copy = { ...e, components: { ...e.components } } as unknown as Record<string, unknown>;
  setIn(copy, path, value);
  vp.view.upsert(copy as unknown as typeof e);
}

/** 预览材质的修改；value 为 undefined 表示恢复 */
export function previewMaterial(guid: string, path: string, value: unknown) {
  const h = vp?.assets.materials.get(guid);
  if (!h) return;
  if (value === undefined) { h.revertPreview(); return; }
  const doc = JSON.parse(JSON.stringify(h.saved)) as Record<string, unknown>;
  setIn(doc, path, value);
  h.preview(doc);
}
// ---------------- 贴图查看器 ----------------
export function openTextureViewer(t: Texture, title: string) {
  set({ viewer: { title, load: async () => textureToCanvas(t) } });
}

export function openAssetViewer(a: AssetRecord) {
  const plain = /\.(png|jpe?g|webp)$/i.test(a.path);
  set({ viewer: {
    title: a.path,
    note: plain ? undefined : translate('HDR/EXR 经过色调映射（Reinhard + 伽马）显示，像素值是映射后的 8 位值'),
    load: async () => {
      if (plain) return loadImage(assetUrl(a));
      if (!vp) throw new Error(translate('视口还没有初始化'));
      return textureToCanvas(await vp.assets.texture(a.guid, false));
    },
  } });
}

// ---------------- 模型材质槽 ----------------
/** 把模型自带的材质转成可编辑的 AIGE 材质（导出内嵌贴图 → 新建材质 → 设为资源默认材质）。keys 不传表示全部槽 */
export async function extractSlotMaterials(modelGuid: string, keys?: string[]) {
  const a = assetOf(modelGuid);
  if (!vp || !a) return;
  try {
    const tpl = await vp.assets.model(modelGuid);
    const slots = tpl.slots.filter((s) => !keys || keys.includes(s.key));
    const base = a.name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_\-\u4e00-\u9fa5]+/g, '_');
    const gltf = /\.(glb|gltf)$/i.test(a.path);
    const exports = new Map<string, TextureExport>();
    const plans = planSlots(slots, base, gltf, exports);
    // glTF 的贴图按 flipY=false 使用，AIGE 材质按 flipY=true 加载，所以导出时上下翻转
    const files: { file: File; path: string }[] = [];
    for (const e of exports.values()) {
      const blob = await canvasToPngBlob(textureToCanvas(e.texture, { flip: e.texture.flipY === false, channel: e.channel }));
      files.push({ file: new File([blob], e.fileName, { type: 'image/png' }), path: e.fileName });
    }
    const imported = files.length ? await uploadFiles(files) : [];
    const byName = new Map(imported.map((r) => [r.meta.source?.originalName ?? r.name, r.guid] as const));
    const metaSet: Record<string, string> = {};
    for (const p of plans) {
      const textures: Record<string, string> = {};
      for (const [slot, file] of Object.entries(p.textures)) { const g = byName.get(file); if (g) textures[slot] = g; else p.warnings.push(file + ' ' + translate('导入失败')); }
      const r = await rpc.call<{ asset: AssetRecord }>('asset.createMaterial', { name: base + '_' + p.slot.key, material: { ...p.material, textures } });
      metaSet['materials.' + p.slot.key] = r.asset.guid;
    }
    if (Object.keys(metaSet).length) await rpc.call('asset.updateMeta', { guid: modelGuid, set: metaSet });
    await refreshAssets();
    const warns = plans.flatMap((p) => p.warnings.map((w) => p.slot.key + '：' + w));
    toast(translate('已转换') + ' ' + plans.length + ' ' + translate('个材质槽') + (warns.length ? '，' + warns.length + ' ' + translate('条提醒见日志') : ''));
    addLocalLog(warns.length ? 'warn' : 'info', a.name + ' ' + translate('转为可编辑材质：') + plans.map((p) => p.slot.key).join('、') + (warns.length ? '；' + warns.join('；') : ''));
  } catch (e) { report(e); }
}
// ---------------- 资源目录 ----------------
export async function refreshFolders() {
  const r = await rpc.call<{ folders: { path: string; assets: number }[] }>('asset.folders');
  set({ folders: r.folders });
  if (!r.folders.some((f) => f.path === get().assetDir)) openFolder('assets');
}

export function openFolder(dir: string) {
  localStorage.setItem('aige.assetDir', dir);
  set({ assetDir: dir });
}

const baseName = (p: string) => p.split('/').pop() ?? p;

export async function newFolder(parent: string) {
  const name = await ask({ title: '新建文件夹', message: currentText()('在 {folder} 下新建').replace('{folder}', () => parent), input: 'NewFolder', okLabel: '新建' });
  if (!name) return;
  try {
    const r = await rpc.call<{ path: string }>('asset.mkdir', { path: parent + '/' + name });
    await refreshFolders();
    openFolder(r.path);
  } catch (e) { report(e); }
}

export async function renameItem(item: string) {
  const name = await ask({ title: '重命名', message: item, input: baseName(item), okLabel: '重命名' });
  if (!name || name === baseName(item)) return;
  try {
    const r = await rpc.call<{ from: string; to: string }>('asset.rename', { item, name });
    const dir = get().assetDir;
    if (dir === r.from || dir.startsWith(r.from + '/')) openFolder(r.to + dir.slice(r.from.length));
    await refreshFolders();
  } catch (e) { report(e); }
}

export async function moveItems(items: string[], to: string) {
  try {
    const r = await rpc.call<{ moved: unknown[]; warnings: string[] }>('asset.move', { items, to });
    for (const w of r.warnings) { toast(w); addLocalLog('warn', w); }
    if (r.moved.length) toast(translate('已移动') + ' ' + r.moved.length + ' ' + translate('项到') + ' ' + to + translate('（Ctrl+Z 可撤销）'));
  } catch (e) { report(e); }
}

/** 删除：先列出会失效的引用，确认后移到回收站（可撤销） */
export async function deleteItems(items: string[]) {
  try {
    const plan = await rpc.call<{ items: string[]; assets: number; references: { asset: string; by: string; where: string }[] }>('asset.delete', { items, dryRun: true });
    const tx = currentText();
    const what = plan.items.length === 1 ? baseName(plan.items[0]!) : plan.items.length + ' ' + tx('项');
    const ok = await ask({
      title: tx('删除 {item}？').replace('{item}', () => what),
      message: tx('共 {count} 个资源。').replace('{count}', String(plan.assets)) + (plan.references.length ? tx('下面这些引用会失效（场景里会显示为“缺失”）：') : tx('没有被引用。')) + tx('删除后可以用 Ctrl+Z 撤销。'),
      details: plan.references.map((r) => baseName(r.asset) + ' ← ' + r.by + '（' + r.where + '）'),
      okLabel: '删除', danger: true,
    });
    if (ok === null) return;
    await rpc.call('asset.delete', { items, confirm: true });
    if (get().assetSel && !get().assets.some((x) => x.guid === get().assetSel)) set({ assetSel: null });
    toast(tx('已删除 {item}（Ctrl+Z 可撤销）').replace('{item}', () => what));
  } catch (e) { report(e); }
}

export async function revealItem(item: string) {
  try { await rpc.call('asset.reveal', { item }); } catch (e) { report(e); }
}

export async function copyText(text: string, what: string) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
  }
  toast(translate('复制结果') + currentText().label(what) + '：' + text);
}
// ---------------- 大纲 ----------------
const ents = () => get().doc?.entities ?? [];
const entOf = (id: string) => ents().find((e) => e.id === id);
const nm = (ids: string[]) => (ids.length === 1 ? entOf(ids[0]!)?.name ?? ids[0]! : ids.length + ' 个对象');
/** 去掉已经被选中祖先覆盖的后代（操作祖先就够了） */
export function topLevel(ids: string[]): string[] {
  const set_ = new Set(ids);
  return ids.filter((id) => { let p = entOf(id)?.parent; while (p) { if (set_.has(p)) return false; p = entOf(p)?.parent ?? null; } return true; });
}
/** 只有 Transform、并且有子实体的实体算“组” */
export const isGroup = (id: string) => { const e = entOf(id); return !!e && Object.keys(e.components).every((k) => k === 'Transform') && ents().some((x) => x.parent === id); };

export async function groupSelected() {
  const ids = topLevel(get().selection);
  if (!ids.length) { toast(translate('先选中要打组的对象')); return; }
  const r = await edit('打组 ' + nm(ids), [{ op: 'group', ids, ref: 'g', name: 'Group' }]);
  if (r?.refs.g) { select([r.refs.g]); set({ renaming: r.refs.g }); }
}

export async function ungroupSelected() {
  const groups = get().selection.filter(isGroup);
  if (!groups.length) { toast(translate('选中的对象里没有组（只有 Transform、带子对象的空实体才是组）')); return; }
  const kids = ents().filter((e) => groups.includes(e.parent ?? '')).map((e) => e.id);
  const r = await edit('解组 ' + nm(groups), groups.map((id) => ({ op: 'ungroup', id })));
  if (r) select(kids);
}

export async function setHidden(ids: string[], hidden: boolean) {
  const todo = ids.filter((id) => !!entOf(id)?.hidden !== hidden);
  if (!todo.length) return;
  await edit((hidden ? '隐藏 ' : '显示 ') + nm(todo), todo.map((id) => ({ op: 'update', id, hidden })));
}

export async function toggleHideSelected() {
  const ids = get().selection;
  if (!ids.length) return;
  await setHidden(ids, !ids.every((id) => entOf(id)?.hidden));
}

export async function showAll() {
  await setHidden(ents().filter((e) => e.hidden).map((e) => e.id), false);
}

/** 挂到父实体下（保持世界变换）；parent=null 表示移到根，并可以同时放进文件夹 */
export async function reparentTo(ids: string[], parent: string | null, folder?: string | null) {
  const top = topLevel(ids).filter((id) => id !== parent);
  if (!top.length) return;
  const label = parent ? '把 ' + nm(top) + ' 挂到 ' + (entOf(parent)?.name ?? parent) + ' 下' : folder ? '把 ' + nm(top) + ' 移到文件夹 ' + folder : '把 ' + nm(top) + ' 移到根';
  await edit(label, top.map((id) => ({ op: 'reparent', id, parent, keepWorld: true, folder: parent ? undefined : folder ?? null })));
}

export async function newOutlinerFolder(parentFolder: string, moveIds: string[] = []) {
  const name = await ask({ title: '新建大纲文件夹', message: parentFolder ? currentText()('在 {folder} 下新建').replace('{folder}', () => parentFolder) : currentText()('大纲文件夹只用于整理，不影响位置和运行'), input: 'NewFolder', okLabel: '新建' });
  if (!name) return;
  const path = (parentFolder ? parentFolder + '/' : '') + name.replace(/\//g, '_');
  const top = topLevel(moveIds);
  await edit('新建文件夹 ' + path + (top.length ? ' 并移入 ' + nm(top) : ''), [
    { op: 'folder', action: 'create', path },
    ...top.map((id) => ({ op: 'reparent' as const, id, parent: null, keepWorld: true, folder: path })),
  ]);
}

export async function renameOutlinerFolder(path: string) {
  const name = await ask({ title: '重命名文件夹', message: path, input: path.split('/').pop()!, okLabel: '重命名' });
  if (!name) return;
  const to = (path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '') + name.replace(/\//g, '_');
  await edit('重命名文件夹 ' + path + ' → ' + to, [{ op: 'folder', action: 'rename', path, to }]);
}

export async function moveOutlinerFolder(path: string, intoFolder: string) {
  const to = (intoFolder ? intoFolder + '/' : '') + path.split('/').pop();
  if (to === path || intoFolder === path || intoFolder.startsWith(path + '/')) return;
  await edit('移动文件夹 ' + path + ' → ' + to, [{ op: 'folder', action: 'rename', path, to }]);
}

export async function deleteOutlinerFolder(path: string) {
  await edit('删除文件夹 ' + path + '（保留里面的对象）', [{ op: 'folder', action: 'delete', path }]);
}

/** 文件夹里的所有根实体（含子文件夹） */
export const entitiesInFolder = (path: string) => ents().filter((e) => !e.parent && !!e.folder && (e.folder === path || e.folder.startsWith(path + '/'))).map((e) => e.id);