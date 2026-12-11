// 资源浏览器（底部）和资源属性（右侧）。资源属性只显示资产本身的设置，场景实例的参数在 Details。
import { useEffect, useMemo, useRef, useState } from 'react';
import { ASSET_TYPE_LABEL, listMaterialFeatures, MATERIAL_PARAMS_DEF, TEXTURE_SLOTS, type AssetType, type MaterialDoc, type TextureSlot } from '@aige/core';
import * as A from './actions';
import { FieldEditor, NumberInput } from './panels';
import { useStore, type AssetRecord } from './store';
import { assetUrl } from './viewport';
import type { EntityData } from '@aige/core';
import type { ModelTemplate } from '@aige/runtime';
import type { Texture } from 'three/webgpu';
import { hex, slotTextures } from './model-util';
import { textureToCanvas } from './texture-util';
import { cachedThumb, modelThumb, thumbKey } from './thumbnails';

export const ASSET_MIME = 'application/x-aige-asset';
const ICON: Record<AssetType, string> = { model: '▣', texture: '▦', hdri: '◐', material: '●', audio: '♪' };
const isImage = (a: AssetRecord) => a.type === 'texture' || (a.type === 'hdri' && /\.(png|jpe?g|webp)$/i.test(a.path));

function ModelThumb({ a, size }: { a: AssetRecord; size: number }) {
  const all = useStore((s) => s.assets);
  const key = thumbKey(a, all);
  const [url, setUrl] = useState<string | null>(() => cachedThumb(key));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    const hit = cachedThumb(key);
    setUrl(hit);
    if (hit) return;
    let alive = true, timer = 0;
    const run = () => {
      const v = A.viewport();
      if (!v) { timer = window.setTimeout(run, 500); return; }
      modelThumb(v.assets, a, all).then((u) => alive && setUrl(u)).catch(() => alive && setFailed(true));
    };
    run();
    return () => { alive = false; clearTimeout(timer); };
  }, [key]);
  if (url) return <img className="thumb model" src={url} width={size} height={size} draggable={false} />;
  return <span className={'thumb icon' + (failed ? ' failed' : ' loading')} title={failed ? '模型加载失败，无法生成缩略图' : '正在生成缩略图'} style={{ width: size, height: size, fontSize: size * 0.45 }}>{ICON.model}</span>;
}

function Thumb({ a, size = 56 }: { a: AssetRecord; size?: number }) {
  if (a.type === 'model') return <ModelThumb a={a} size={size} />;
  if (isImage(a)) return <img className="thumb" src={assetUrl(a)} width={size} height={size} draggable={false} />;
  if (a.type === 'material' && a.preview) {
    const p = a.preview;
    const hi = p.metallic > 0.5 ? '#ffffff' : '#ffffffaa';
    return <span className="thumb mat" style={{ width: size, height: size, background: 'radial-gradient(circle at 35% 30%, ' + hi + ' 0%, ' + p.baseColor + ' ' + Math.round(18 + p.roughness * 40) + '%, #0008 100%)' }} />;
  }
  return <span className="thumb icon" style={{ width: size, height: size, fontSize: size * 0.45 }}>{ICON[a.type]}</span>;
}

/** 资产引用选择器（Details 和材质贴图槽共用） */
export function AssetPicker({ kind, value, onCommit }: { kind: string; value: string | null; onCommit: (v: string | null) => void }) {
  const assets = useStore((s) => s.assets);
  const types = kind === 'hdri' ? ['hdri', 'texture'] : [kind];
  const options = assets.filter((a) => types.includes(a.type));
  const cur = assets.find((a) => a.guid === value);
  return (
    <span className="picker">
      <select value={value ?? ''} onChange={(e) => onCommit(e.target.value || null)} title={cur?.path ?? value ?? ''}>
        <option value="">（无）</option>
        {value && !cur && <option value={value}>缺失：{value}</option>}
        {options.map((a) => <option key={a.guid} value={a.guid}>{a.name}</option>)}
      </select>
      {cur && <button className="mini" title="在资源浏览器中定位" onClick={() => A.selectAsset(cur.guid)}>→</button>}
    </span>
  );
}

// ---------------- 资源浏览器 ----------------
export function AssetBrowser() {
  const assets = useStore((s) => s.assets);
  const sel = useStore((s) => s.assetSel);
  const importing = useStore((s) => s.importing);
  const [q, setQ] = useState('');
  const [type, setType] = useState<'' | AssetType>('');
  const file = useRef<HTMLInputElement>(null);
  const list = useMemo(() => assets.filter((a) => (!type || a.type === type) && (!q || a.path.toLowerCase().includes(q.toLowerCase()))), [assets, q, type]);
  return (
    <div className="assets">
      <div className="asset-tools">
        <input placeholder="搜索名称或路径" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={type} onChange={(e) => setType(e.target.value as AssetType | '')}>
          <option value="">全部类型</option>
          {(Object.keys(ASSET_TYPE_LABEL) as AssetType[]).map((t) => <option key={t} value={t}>{ASSET_TYPE_LABEL[t]}</option>)}
        </select>
        <button onClick={() => file.current?.click()}>导入文件…</button>
        <button onClick={() => A.createMaterial()}>新建材质</button>
        <span className="muted">{importing ? '导入中…' : list.length + ' 个'}</span>
        <input ref={file} type="file" multiple hidden onChange={(e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ''; void A.uploadFiles(fs.map((f) => ({ file: f, path: f.name }))); }} />
      </div>
      <div className="asset-grid" onClick={(e) => { if (e.target === e.currentTarget) A.selectAsset(null); }}>
        {list.length === 0 && <div className="empty">还没有资源。把 fbx / glb / gltf / obj、png / jpg、hdr / exr 拖进编辑器窗口即可导入（整个文件夹拖进来会保留模型的外部贴图）。</div>}
        {list.map((a) => (
          <div key={a.guid} className={'tile' + (sel === a.guid ? ' sel' : '') + (a.problems?.length ? ' bad' : '')} title={a.path + (a.problems?.length ? '\n问题：' + a.problems.join('；') : '')}
            draggable onDragStart={(e) => { e.dataTransfer.setData(ASSET_MIME, a.guid); e.dataTransfer.effectAllowed = 'copy'; }}
            onClick={() => A.selectAsset(a.guid)}
            onDoubleClick={() => { const v = A.viewport(); if (v && a.type === 'model') void A.dropAsset(a.guid, v.groundTarget(), null); if (a.type === 'texture' || a.type === 'hdri') A.openAssetViewer(a); }}>
            <Thumb a={a} />
            <span className="tile-name">{a.name}</span>
            <span className="tile-type">{ASSET_TYPE_LABEL[a.type]}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------- 资源属性 ----------------
export function AssetInspector() {
  const guid = useStore((s) => s.assetSel);
  const a = useStore((s) => s.assets.find((x) => x.guid === guid));
  const [usedBy, setUsedBy] = useState<{ name: string; scene: string }[] | null>(null);
  const [model, setModel] = useState<{ size: number[]; triangles: number } | null>(null);
  useEffect(() => {
    setUsedBy(null); setModel(null);
    if (!a) return;
    A.getRpc().call<{ usedBy: { name: string; scene: string }[] }>('asset.info', { guid: a.guid }).then((r) => setUsedBy(r.usedBy)).catch(() => {});
    if (a.type === 'model') A.viewport()?.assets.model(a.guid).then((t) => setModel({ size: t.bounds.size, triangles: t.triangles })).catch(() => {});
  }, [a?.guid, a?.version]);
  if (!a) return <div className="panel"><div className="panel-title">资源属性</div><div className="empty">在资源浏览器里选中一个资源</div></div>;
  const imp = { scale: 1, pivot: 'bottom-center', ...(a.meta.import ?? {}) };
  return (
    <div className="panel">
      <div className="panel-title">资源属性 <span className="muted">{ASSET_TYPE_LABEL[a.type]}</span></div>
      <div className="details">
        <div className="asset-head"><Thumb a={a} size={64} /><div><div className="strong">{a.name}</div><div className="muted mono sel-text">{a.path}</div><div className="muted mono sel-text">{a.guid}</div><div className="muted">{(a.size / 1024).toFixed(1)} KB · 来源：{a.meta.source.kind}{a.meta.source.originalName ? '（' + a.meta.source.originalName + '）' : ''}</div></div></div>
        {a.problems?.length ? <div className="problems">{a.problems.map((p) => <div key={p}>⚠ {p}</div>)}</div> : null}
        {a.type === 'model' && <div className="comp">
          <div className="comp-title"><span>导入设置</span></div>
          <div className="field"><label>导入缩放</label><NumberInput value={imp.scale} onCommit={(v) => A.updateMeta(a.guid, { 'import.scale': v })} /></div>
          <div className="field"><label>轴心</label><select value={imp.pivot} onChange={(e) => A.updateMeta(a.guid, { 'import.pivot': e.target.value })}><option value="bottom-center">底部中心</option><option value="center">包围盒中心</option><option value="origin">保持原样</option></select></div>
          {model && <div className="field"><label>尺寸</label><span className="mono">{model.size.map((n) => n.toFixed(2)).join(' × ')} m · {model.triangles} 三角面</span></div>}
          <div className="hint-line">把模型拖进视口即可放置。单位自动换算成米：FBX 按文件里的单位设置，glTF 本身是米，OBJ 按米处理；导入缩放是在此基础上的额外缩放。</div>
        </div>}
        {a.type === 'model' && <AssetSlots a={a} />}
        {(a.type === 'texture' || a.type === 'hdri') && <div className="comp">
          <div className="comp-title"><span>图像</span><button className="mini" onClick={() => A.openAssetViewer(a)}>查看通道…</button></div>
          {isImage(a) ? <img className="tex-preview" src={assetUrl(a)} title="点击查看 RGBA 通道" onClick={() => A.openAssetViewer(a)} /> : <div className="hint-line">HDR / EXR：点击“查看通道”预览（色调映射后显示）。</div>}
        </div>}
        {a.type === 'hdri' && <div className="hint-line">拖进视口：设为天光的环境贴图（没有天光时会新建一个）。</div>}
        {a.type === 'material' && <MaterialEditor a={a} />}
        <div className="comp">
          <div className="comp-title"><span>被引用</span></div>
          <div className="used">{usedBy === null ? '…' : usedBy.length ? usedBy.map((u, i) => <div key={i}>{u.name} <span className="muted">（{u.scene}）</span></div>) : <span className="muted">场景里没有引用</span>}</div>
        </div>
      </div>
    </div>
  );
}

function MaterialEditor({ a }: { a: AssetRecord }) {
  const [doc, setDoc] = useState<MaterialDoc | null>(null);
  useEffect(() => {
    A.getRpc().call<{ doc: MaterialDoc }>('asset.readMaterial', { guid: a.guid }).then((r) => setDoc(r.doc)).catch(() => setDoc(null));
  }, [a.guid, a.version]);
  if (!doc) return <div className="muted">读取材质…</div>;
  const edit = (path: string, v: unknown) => A.editMaterial(a.guid, { [path]: v });
  const P = MATERIAL_PARAMS_DEF;
  const ormMode = !!doc.textures.orm;
  const separate = !!(doc.textures.roughness || doc.textures.metallic || doc.textures.ao);
  return (
    <>
      <div className="comp">
        <div className="comp-title"><span>着色</span></div>
        <div className="field"><label>着色方式</label><select value={doc.shading} onChange={(e) => edit('shading', e.target.value)}><option value="pbr">PBR（受光照）</option><option value="unlit">Unlit（不受光照）</option></select></div>
        <div className="field"><label>透明模式</label><select value={doc.alpha.mode} onChange={(e) => edit('alpha.mode', e.target.value)}><option value="opaque">不透明</option><option value="mask">裁剪（mask）</option><option value="dither">抖动半透（dither）</option><option value="blend">真半透（blend）</option></select></div>
        {doc.alpha.mode === 'mask' && <div className="field"><label>裁剪阈值</label><NumberInput value={doc.alpha.cutoff} onCommit={(v) => edit('alpha.cutoff', v)} /></div>}
        <div className="field"><label>双面</label><input type="checkbox" checked={doc.doubleSided} onChange={(e) => edit('doubleSided', e.target.checked)} /></div>
      </div>
      <div className="comp">
        <div className="comp-title"><span>基础参数</span></div>
        {P.order.map((k) => <FieldEditor key={k} label={P.fields[k]!.label ?? k} def={P.fields[k]!} value={(doc.params as Record<string, unknown>)[k]} onCommit={(v) => edit('params.' + k, v)} onPreview={(v) => A.previewMaterial(a.guid, 'params.' + k, v)} />)}
      </div>
      <div className="comp">
        <div className="comp-title"><span>贴图</span></div>
        {(Object.keys(TEXTURE_SLOTS) as TextureSlot[]).map((slot) => {
          const disabled = (slot === 'orm' && separate) || ((slot === 'roughness' || slot === 'metallic' || slot === 'ao') && ormMode);
          return (
            <div key={slot} className={'field' + (disabled ? ' disabled' : '')} title={TEXTURE_SLOTS[slot].description + (disabled ? '（ORM 和单独贴图二选一）' : '')}>
              <label>{TEXTURE_SLOTS[slot].label}</label>
              {disabled ? <span className="muted">与 {slot === 'orm' ? '单独贴图' : 'ORM'} 互斥</span> : <AssetPicker kind="texture" value={doc.textures[slot] ?? null} onCommit={(v) => edit('textures.' + slot, v)} />}
            </div>
          );
        })}
      </div>
      <div className="comp">
        <div className="comp-title"><span>UV 映射（所有贴图共用）</span></div>
        <div className="field"><label>平铺</label><div className="vec2">{[0, 1].map((i) => <NumberInput key={i} axis={'XY'[i]} value={doc.mapping.tiling[i]!} onCommit={(n) => { const t = [...doc.mapping.tiling]; t[i] = n; edit('mapping.tiling', t); }} />)}</div></div>
        <div className="field"><label>偏移</label><div className="vec2">{[0, 1].map((i) => <NumberInput key={i} axis={'XY'[i]} value={doc.mapping.offset[i]!} onCommit={(n) => { const t = [...doc.mapping.offset]; t[i] = n; edit('mapping.offset', t); }} />)}</div></div>
        <div className="field"><label>旋转（度）</label><NumberInput value={doc.mapping.rotation} onCommit={(n) => edit('mapping.rotation', n)} /></div>
      </div>
      {listMaterialFeatures().map((f) => {
        const v = (doc.features[f.name] ?? {}) as Record<string, unknown>;
        const on = !!v.enabled;
        return (
          <div key={f.name} className="comp">
            <div className="comp-title" title={f.description}><span><input type="checkbox" checked={on} onChange={(e) => edit('features.' + f.name + '.enabled', e.target.checked)} /> {f.label}</span><span className="muted">特性</span></div>
            {on && f.def.order.filter((k) => k !== 'enabled').map((k) => <FieldEditor key={k} label={f.def.fields[k]!.label ?? k} def={f.def.fields[k]!} value={v[k] ?? f.def.fields[k]!.default} onCommit={(nv) => edit('features.' + f.name + '.' + k, nv)} onPreview={(nv) => A.previewMaterial(a.guid, 'features.' + f.name + '.' + k, nv)} />)}
          </div>
        );
      })}
    </>
  );
}
// ---------------- 模型材质槽 ----------------
/** 加载模型模板（资产变了自动重新加载） */
export function useModelTemplate(guid: string | null | undefined): { tpl: ModelTemplate | null; err: string | null } {
  const version = useStore((s) => s.assets.find((x) => x.guid === guid)?.version);
  const [state, setState] = useState<{ tpl: ModelTemplate | null; err: string | null }>({ tpl: null, err: null });
  useEffect(() => {
    setState({ tpl: null, err: null });
    if (!guid) return;
    let alive = true;
    const v = A.viewport();
    if (!v) { setState({ tpl: null, err: '视口还没有初始化' }); return; }
    v.assets.model(guid).then((tpl) => alive && setState({ tpl, err: null })).catch((e) => alive && setState({ tpl: null, err: (e as Error).message }));
    return () => { alive = false; };
  }, [guid, version]);
  return state;
}

/** 贴图小缩略图，点击打开查看器 */
function TexChip({ t, label, missing }: { t: Texture; label: string; missing: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { if (!missing) try { setUrl(textureToCanvas(t, { maxSize: 48 }).toDataURL()); } catch { setUrl(null); } }, [t, missing]);
  if (missing) return <span className="tex-chip missing" title={'贴图文件缺失：' + (t.name || '未命名') + '（FBX 的外部贴图请连同文件夹一起拖入）'}>⚠ {label}</span>;
  return (
    <span className="tex-chip" title={label + '：' + (t.name || '内嵌贴图') + '（点击查看通道）'} onClick={() => A.openTextureViewer(t, label + ' · ' + (t.name || '内嵌贴图'))}>
      {url ? <img src={url} /> : <span className="thumb icon">▦</span>}{label}
    </span>
  );
}

const Swatch = ({ color }: { color: string }) => <span className="swatch" style={{ background: color }} />;
const matName = (g: string | null | undefined, list: AssetRecord[]) => (g ? list.find((x) => x.guid === g)?.name ?? '缺失：' + g : null);

/** 资源属性：模型自带材质槽 + 资源默认材质（所有实例生效） */
function AssetSlots({ a }: { a: AssetRecord }) {
  const { tpl, err } = useModelTemplate(a.guid);
  const assets = useStore((s) => s.assets);
  const defaults = a.meta.materials ?? {};
  if (err) return <div className="problems">模型加载失败：{err}</div>;
  if (!tpl) return <div className="muted">解析材质槽…</div>;
  const pending = tpl.slots.filter((s) => !defaults[s.key]);
  return (
    <div className="comp">
      <div className="comp-title"><span>材质槽（{tpl.slots.length}）</span>{pending.length > 0 && <button className="mini" title="把模型自带的材质（含内嵌贴图）转成可编辑的材质资产，并设为资源默认材质" onClick={() => A.extractSlotMaterials(a.guid)}>全部转为可编辑材质</button>}</div>
      {tpl.slots.map((s) => {
        const m = s.material;
        const def = defaults[s.key];
        return (
          <div key={s.key} className="slot">
            <div className="slot-head"><Swatch color={hex(m.color)} /><span className="strong">{s.key}</span>{s.name !== s.key && <span className="muted">（{s.name}）</span>}<span className="muted">· {s.meshes} 个网格</span></div>
            <div className="slot-body">
              <div className="muted">模型自带：粗糙度 {m.roughness.toFixed(2)} · 金属度 {m.metalness.toFixed(2)}{m.transparent ? ' · 半透明' : ''}</div>
              <div className="tex-chips">{slotTextures(m).map((x) => <TexChip key={x.slot} t={x.texture} label={x.label} missing={x.missing} />)}{!slotTextures(m).length && <span className="muted">无贴图</span>}</div>
              <div className="field"><label>资源默认材质</label><AssetPicker kind="material" value={def ?? null} onCommit={(v) => A.updateMeta(a.guid, { ['materials.' + s.key]: v })} /></div>
              {!def && <button className="mini" onClick={() => A.extractSlotMaterials(a.guid, [s.key])}>转为可编辑材质</button>}
            </div>
          </div>
        );
      })}
      <div className="hint-line">资源默认材质对所有用到这个模型的实例生效；单个实例可以在 Details 的“模型 → 材质槽”里再覆盖。</div>
    </div>
  );
}

/** Details：这个实例每个材质槽实际用的材质和来源，可以按槽覆盖（只影响这个实例） */
export function ModelSlots({ entity, data }: { entity: EntityData; data: Record<string, unknown> }) {
  const guid = data?.asset as string | null;
  const { tpl, err } = useModelTemplate(guid);
  const assets = useStore((s) => s.assets);
  const asset = assets.find((x) => x.guid === guid);
  if (!guid) return null;
  if (err) return <div className="problems">模型加载失败：{err}</div>;
  if (!tpl) return <div className="muted slot-pad">解析材质槽…</div>;
  const over = (data.slots as Record<string, string>) ?? {};
  const all = data.material as string | null;
  const defaults = asset?.meta.materials ?? {};
  const stale = Object.keys(over).filter((k) => !tpl.slots.some((s) => s.key === k));
  return (
    <div className="slots">
      <div className="slots-title">材质槽（正在使用的材质）</div>
      {tpl.slots.map((s) => {
        const [src, g] = over[s.key] ? ['实例按槽覆盖', over[s.key]] : all ? ['实例统一覆盖', all] : defaults[s.key] ? ['资源默认', defaults[s.key]] : ['模型自带', null];
        const ma = g ? assets.find((x) => x.guid === g) : undefined;
        return (
          <div key={s.key} className="slot">
            <div className="slot-head">
              <Swatch color={ma?.preview?.baseColor ?? hex(s.material.color)} />
              <span className="strong">{s.key}</span>
              <span className={'badge src-' + (g ? (over[s.key] || all ? 'inst' : 'asset') : 'model')}>{src}</span>
              <span className="slot-mat" title={ma?.path ?? s.name}>{matName(g, assets) ?? s.name}</span>
              {ma && <button className="mini" title="在资源属性中编辑这个材质" onClick={() => A.selectAsset(ma.guid)}>编辑</button>}
              {!g && <button className="mini" title="查看模型自带材质的贴图" onClick={() => A.selectAsset(guid)}>查看</button>}
            </div>
            <div className="field"><label>按槽覆盖</label><AssetPicker kind="material" value={over[s.key] ?? null} onCommit={(v) => A.setPath(entity.id, 'components.Model.slots.' + s.key, v)} /></div>
          </div>
        );
      })}
      {stale.length > 0 && <div className="problems">这些覆盖的槽在模型里不存在：{stale.join('、')}</div>}
    </div>
  );
}