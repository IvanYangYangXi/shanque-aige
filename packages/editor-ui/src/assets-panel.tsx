import { translate, useText } from './i18n';
import { Divider } from './divider';
// 资源浏览器（底部）和资源属性（右侧）。资源属性只显示资产本身的设置，场景实例的参数在 Details。
import { useEffect, useMemo, useRef, useState } from 'react';
import { ASSET_TYPE_LABEL, MATERIAL_PARENTS, isParentFeature, parentForSlot, listMaterialFeatures, MATERIAL_PARAMS_DEF, TEXTURE_SLOTS, type AssetType, type MaterialDoc, type TextureSlot } from '@aige/core';
import * as A from './actions';
import { newScreen, openScreen, setMode, useUi } from './ui-editor';
import { UI_DIR } from '@aige/core';
import { FieldEditor, NumberInput } from './panels';
import { useStore, type AssetRecord } from './store';
import { availableItems,openMenu } from './overlays';
import { assetUrl } from './viewport';
import type { EntityData } from '@aige/core';
import type { ModelTemplate } from '@aige/runtime';
import type { Texture } from 'three/webgpu';
import { hex, slotTextures } from './model-util';
import { textureToCanvas } from './texture-util';
import { cachedThumb, modelThumb, thumbKey } from './thumbnails';
import { AssetList, BatchBar, EMPTY_FILTER, FilterBar, matchFilter, matchText, PipelineSection, useUnused, VBadge, type AssetFilter } from './asset-extras';

export const ASSET_MIME = 'application/x-aige-asset';
const ICON: Record<AssetType, string> = { model: '▣', texture: '▦', hdri: '◐', material: '●', audio: '♪', tileset: '▤' };
const isImage = (a: AssetRecord) => a.type === 'texture' || (a.type === 'hdri' && /\.(png|jpe?g|webp)$/i.test(a.path));

function ModelThumb({ a, size }: { a: AssetRecord; size: number }) {
  const tx = useText();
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
  return <span className={'thumb icon' + (failed ? ' failed' : ' loading')} title={failed ? tx('模型加载失败，无法生成缩略图') : tx('正在生成缩略图')} style={{ width: size, height: size, fontSize: size * 0.45 }}>{ICON.model}</span>;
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
export function AssetPicker({ kind, value, onCommit, post = false, emptyLabel='（无）' }: { kind: string; value: string | null; onCommit: (v: string | null) => void; emptyLabel?:string;post?:boolean }) {
  const tx = useText();
  const assets = useStore((s) => s.assets);
  const types = kind === 'hdri' ? ['hdri', 'texture'] : [kind];
  const options = assets.filter((a) => types.includes(a.type));
  const cur = assets.find((a) => a.guid === value);
  return (
    <span className="picker">
      <select value={value ?? ''} onChange={(e) => onCommit(e.target.value || null)} title={cur?.path ?? value ?? ''}>
        <option value="">{tx.label(emptyLabel)}</option>
        {value && !cur && <option value={value}>{tx('缺失：')}{value}</option>}
        {options.map((a) => <option key={a.guid} value={a.guid}>{a.name}</option>)}
      </select>
      {kind==='material' && !post && <button className="mini" title={tx('新建并应用材质')} onClick={()=>void A.createMaterial('NewMaterial',undefined,onCommit)}>＋</button>}
      {cur && <button className="mini" title={tx('在资源浏览器中定位')} onClick={() => A.selectAsset(cur.guid)}>→</button>}
    </span>
  );
}

// ---------------- 资源浏览器 ----------------
export const PATH_MIME = 'application/x-aige-path';
const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const nameOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const isRoot = (p: string) => !p.includes('/');

/** 拖放目标：接受资源或文件夹的拖入（移动），高亮 */
function useMoveTarget(dir: string) {
  const [over, setOver] = useState(false);
  // 子元素接住了 drop 时外层收不到 dragleave：拖动结束（任何地方 drop 或取消）时统一清除高亮
  useEffect(() => {
    if (!over) return;
    const clear = () => setOver(false);
    window.addEventListener('dragend', clear, true);
    window.addEventListener('drop', clear, true);
    return () => { window.removeEventListener('dragend', clear, true); window.removeEventListener('drop', clear, true); };
  }, [over]);
  return {
    over,
    props: {
      'data-folder': dir,
      onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes(PATH_MIME)) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'; setOver(true); } },
      onDragLeave: (e: React.DragEvent) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setOver(false); },
      onDrop: (e: React.DragEvent) => {
        setOver(false);
        const p = e.dataTransfer.getData(PATH_MIME);
        if (!p) return;
        e.preventDefault(); e.stopPropagation();
        if (p !== dir && parentOf(p) !== dir) void A.moveItems([p], dir);
      },
    },
  };
}

function folderMenu(dir: string, file: React.RefObject<HTMLInputElement | null>, setImportDir: (d: string) => void) {
  return [
    { label: '打开', onClick: () => A.openFolder(dir) },
    { label: '新建文件夹…', onClick: () => A.newFolder(dir) },
    { label: '新建材质', onClick: () => A.createMaterial('NewMaterial', dir) },
    { label: '导入文件到这里…', onClick: () => { setImportDir(dir); file.current?.click(); } },
    'sep' as const,
    { label: '重命名…', hint: 'F2', disabled: isRoot(dir), onClick: () => A.renameItem(dir) },
    { label: '复制路径', onClick: () => A.copyText(dir, '路径') },
    { label: '在系统文件夹中显示', onClick: () => A.revealItem(dir) },
    'sep' as const,
    { label: '删除…', hint: 'Delete', danger: true, disabled: isRoot(dir), onClick: () => A.deleteItems([dir]) },
  ];
}

function assetMenu(a: AssetRecord) {
  const items: (import('./store').MenuItem)[] = [];
  if (a.type === 'model') items.push({ label: '放到场景（视口中心）', onClick: () => { const v = A.viewport(); if (v) void A.dropAsset(a.guid, v.groundTarget(), null); } });
  if (a.type === 'texture' || a.type === 'hdri') items.push({ label: '查看通道…', onClick: () => A.openAssetViewer(a) });
  if(a.type==='material')items.push({label:'添加材质资产动画',hint:'所有共享引用',onClick:()=>void A.animateMaterial(a.guid)});
  items.push({ label: a.type === 'material' ? '编辑' : '属性', onClick: () => A.selectAsset(a.guid) });
  items.push('sep',
    { label: '重命名…', hint: 'F2', onClick: () => A.renameItem(a.path) },
    { label: '复制 GUID', onClick: () => A.copyText(a.guid, ' GUID') },
    { label: '复制路径', onClick: () => A.copyText(a.path, '路径') },
    { label: '在系统文件夹中显示', onClick: () => A.revealItem(a.path) },
    'sep',
    { label: '删除…', hint: 'Delete', danger: true, onClick: () => A.deleteItems([a.path]) });
  return items;
}

function FolderNode({ dir, depth, children, expanded, toggle, menu }: { dir: string; depth: number; children: Map<string, string[]>; expanded: Set<string>; toggle: (d: string) => void; menu: (e: React.MouseEvent, d: string) => void }) {
  const cur = useStore((s) => s.assetDir);
  const count = useStore((s) => s.folders.find((f) => f.path === dir)?.assets ?? 0);
  const kids = children.get(dir) ?? [];
  const open = expanded.has(dir);
  const t = useMoveTarget(dir);
  return (
    <>
      <div className={'row folder-row' + (cur === dir ? ' sel' : '') + (t.over ? ' drop' : '')} style={{ paddingLeft: 4 + depth * 12 }} title={dir}
        draggable={!isRoot(dir)} onDragStart={(e) => { e.dataTransfer.setData(PATH_MIME, dir); e.dataTransfer.effectAllowed = 'move'; }}
        onClick={() => A.openFolder(dir)} onContextMenu={(e) => menu(e, dir)} {...t.props}>
        <span className="twisty" onClick={(e) => { e.stopPropagation(); toggle(dir); }}>{kids.length ? (open ? '▾' : '▸') : ''}</span>
        <span className="icon">{open && kids.length ? '📂' : '📁'}</span>
        <span className="name">{nameOf(dir)}</span>
        {count > 0 && <span className="muted">{count}</span>}
      </div>
      {open && kids.map((k) => <FolderNode key={k} dir={k} depth={depth + 1} children={children} expanded={expanded} toggle={toggle} menu={menu} />)}
    </>
  );
}

function FolderTile({ dir, selected, onSelect, menu }: { dir: string; selected: boolean; onSelect: () => void; menu: (e: React.MouseEvent) => void }) {
  const tx = useText();
  const t = useMoveTarget(dir);
  return (
    <div className={'tile folder' + (selected ? ' sel' : '') + (t.over ? ' drop' : '')} title={dir}
      draggable onDragStart={(e) => { e.dataTransfer.setData(PATH_MIME, dir); e.dataTransfer.effectAllowed = 'move'; }}
      onClick={(e) => { e.stopPropagation(); onSelect(); }} onDoubleClick={() => A.openFolder(dir)} onContextMenu={menu} {...t.props}>
      <span className="thumb icon folder-icon" style={{ width: 56, height: 56, fontSize: 30 }}>📁</span>
      <span className="tile-name">{nameOf(dir)}</span>
      <span className="tile-type">{tx('文件夹')}</span>
    </div>
  );
}

export function AssetBrowser() {
  const tx = useText();
  const assets = useStore((s) => s.assets);
  const uiScreens = useUi((s) => s.screens);
  const folders = useStore((s) => s.folders);
  const dir = useStore((s) => s.assetDir);
  const sel = useStore((s) => s.assetSel);
  const importing = useStore((s) => s.importing);
  const [q, setQ] = useState('');
  const [type, setType] = useState<'' | AssetType>('');
  const [filter, setFilter] = useState<AssetFilter>(EMPTY_FILTER);
  const [view, setView] = useState<'grid' | 'list'>(() => (localStorage.getItem('aige.assetView') === 'list' ? 'list' : 'grid'));
  const [multi, setMulti] = useState<Set<string>>(new Set());
  const unused = useUnused(filter.unused);
  const [selFolder, setSelFolder] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['assets', 'materials']));
  const [importDir, setImportDir] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);

  // 打开文件夹时展开它的所有上级
  useEffect(() => {
    setSelFolder(null);
    setExpanded((s) => { const n = new Set(s); let p = parentOf(dir); while (p) { n.add(p); p = parentOf(p); } return n; });
  }, [dir]);

  const children = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const f of folders) { const p = parentOf(f.path); if (p) (m.get(p) ?? m.set(p, []).get(p)!).push(f.path); }
    return m;
  }, [folders]);
  const searching = !!q || !!type || filter.status !== '' || !!filter.source || !!filter.tag || filter.unused;
  const subdirs = searching ? [] : children.get(dir) ?? [];
  // 搜索和筛选时包含子文件夹；全文匹配名称、路径、标签、生成提示词
  const list = useMemo(() => assets.filter((a) => searching
    ? a.path.startsWith(dir + '/') && (!type || a.type === type) && matchText(a, q) && matchFilter(a, filter, unused)
    : parentOf(a.path) === dir), [assets, dir, q, type, searching, filter, unused]);
  const pick = (a: AssetRecord, e: React.MouseEvent) => {
    e.stopPropagation(); setSelFolder(null);
    if (e.ctrlKey || e.metaKey) { setMulti((s) => { const n = new Set(s); if (sel && !n.size) n.add(sel); if (n.has(a.guid)) n.delete(a.guid); else n.add(a.guid); return n; }); }
    else setMulti(new Set());
    A.selectAsset(a.guid); grid.current?.focus();
  };
  const toggle = (d: string) => setExpanded((s) => { const n = new Set(s); if (n.has(d)) n.delete(d); else n.add(d); return n; });
  const fmenu = (e: React.MouseEvent, d: string) => openMenu(e, availableItems(folderMenu(d, file, setImportDir)));
  const crumbs = dir.split('/').map((_, i, arr) => arr.slice(0, i + 1).join('/'));
  const gridTarget = useMoveTarget(dir);
  const selAsset = list.find((a) => a.guid === sel);

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    const target = selFolder ?? selAsset?.path;
    if (e.key === 'Delete' && target) { e.preventDefault(); e.stopPropagation(); void A.deleteItems([target]); }
    else if (e.key === 'F2' && target) { e.preventDefault(); e.stopPropagation(); void A.renameItem(target); }
    else if (e.key === 'Backspace' && parentOf(dir)) { e.preventDefault(); e.stopPropagation(); A.openFolder(parentOf(dir)); }
    else if (e.key === 'Enter' && selFolder) { e.stopPropagation(); A.openFolder(selFolder); }
  };

  return (
    <div className="assets" onKeyDown={onKey}>
      <div className="asset-tools">
        <div className="crumbs">{crumbs.map((c, i) => <span key={c}>{i > 0 && <span className="muted"> / </span>}<a onClick={() => A.openFolder(c)} onContextMenu={(e) => fmenu(e, c)}>{nameOf(c)}</a></span>)}</div>
        <input placeholder={tx('搜索名称、标签、提示词')} value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={type} onChange={(e) => setType(e.target.value as AssetType | '')}>
          <option value="">{tx('全部类型')}</option>
          {(Object.keys(ASSET_TYPE_LABEL) as AssetType[]).map((t) => <option key={t} value={t}>{tx.label(ASSET_TYPE_LABEL[t])}</option>)}
        </select>
        <FilterBar f={filter} setF={setFilter} />
        <button className="mini" title={tx('网格 / 列表')} onClick={() => { const v = view === 'grid' ? 'list' : 'grid'; setView(v); localStorage.setItem('aige.assetView', v); }}>{view === 'grid' ? tx('☰ 列表') : tx('▦ 网格')}</button>
        <button onClick={() => { setImportDir(dir); file.current?.click(); }}>{tx('导入…')}</button>
        <button onClick={() => A.newFolder(dir)}>{tx('新建文件夹')}</button>
        <button onClick={() => A.createMaterial('NewMaterial', dir)}>{tx('新建材质')}</button>
        <button title={tx('新建游戏界面 ui/<名字>.ui.json，在“界面”模式里编辑')} onClick={() => void newScreen()}>{tx('新建界面')}</button>
        <span className="muted">{importing ? tx('导入中…') : (subdirs.length ? subdirs.length + ' ' + tx('个文件夹 ·') + ' ' : '') + list.length + ' ' + tx('个资源')}</span>
        <input ref={file} type="file" multiple hidden onChange={(e) => {
          const fs = [...(e.target.files ?? [])]; e.target.value = '';
          const to = importDir ?? dir;
          void A.uploadFiles(fs.map((f) => ({ file: f, path: f.name })), to === 'assets' ? undefined : to);
        }} />
      </div>
      <div className="asset-body">
        <div className="folder-tree" onContextMenu={(e) => { if (e.target === e.currentTarget) openMenu(e, [{ label: tx('新建文件夹…'), onClick: () => A.newFolder('assets') }]); }}>
          {['assets', 'materials'].map((r) => <FolderNode key={r} dir={r} depth={0} children={children} expanded={expanded} toggle={toggle} menu={fmenu} />)}
          <div className={'row' + (dir === UI_DIR ? ' sel' : '')} title={tx('游戏界面（ui/*.ui.json）：双击界面在“界面”模式里打开')} onClick={() => A.openFolder(UI_DIR)} onContextMenu={e=>openMenu(e,[
            {label:tx('打开'),onClick:()=>A.openFolder(UI_DIR)},{label:tx('新建界面'),onClick:()=>void newScreen()}
          ])}><span className="icon">🖥</span><span className="name">{tx('ui（游戏界面')} {uiScreens.length}{tx('右括号')}</span></div>
        </div>
        <Divider panel="folders" />
        <div ref={grid} tabIndex={0} className={'asset-grid' + (gridTarget.over ? ' drop' : '')} {...gridTarget.props}
          onClick={(e) => { if (e.target === e.currentTarget) { A.selectAsset(null); setSelFolder(null); } }}
          onContextMenu={(e) => {
            if(e.target!==e.currentTarget && !(e.target as Element).closest('.empty'))return;
            if(dir===UI_DIR){
              openMenu(e,[{label:tx('新建界面'),onClick:()=>void newScreen()}]);return;
            }
            const m=folderMenu(dir,file,setImportDir);
            openMenu(e,[...m.slice(1,4),'sep',m[6]!,m[7]!]);
          }}>
          {dir === UI_DIR && !searching && <>
            {uiScreens.length === 0 && <div className="empty">{tx('还没有游戏界面。点「新建界面」，或者在已连接山雀的 Agent 中说「做一个显示血量和金币的 HUD」。')}</div>}
            {uiScreens.map((s) => (
              <div key={s.name} className={'tile' + (s.error ? ' bad' : '')} title={s.path + (s.error ? tx('问题：') + s.error : '') + tx('双击在“界面”模式里打开')} onDoubleClick={() => { setMode('ui'); void openScreen(s.name); }}
                onContextMenu={(e) => openMenu(e, [{ label: tx('在界面模式里打开'), onClick: () => { setMode('ui'); void openScreen(s.name); } }, { label: tx('复制路径'), onClick: () => void A.copyText(s.path, tx('路径')) }])}>
                <span className="thumb-wrap"><span className="thumb ui-thumb">🖥</span></span>
                <span className="tile-name">{s.name}</span>
                <span className="tile-type">{tx('界面 ·')} {s.widgets} {tx('个控件')}{s.visible ? '' : ' ' + tx('· 开局隐藏')}</span>
              </div>
            ))}
          </>}
          {!searching && dir === 'assets' && list.length === 0 && subdirs.length === 0 && <div className="empty">{tx('还没有资源。把 fbx / glb / gltf / obj、png / jpg、hdr / exr 拖进来即可导入（可以拖整个文件夹）。')}</div>}
          {searching && list.length === 0 && <div className="empty">{tx('当前文件夹（含子文件夹）里没有匹配的资源')}</div>}
          <BatchBar guids={[...multi]} clear={() => setMulti(new Set())} />
          {view === 'list' && list.length > 0 && <AssetList list={list} sel={sel} multi={multi} onPick={pick}
            onMenu={(a, e) => { setSelFolder(null); A.selectAsset(a.guid); openMenu(e, assetMenu(a)); }}
            onDrag={(a, e) => { e.dataTransfer.setData(ASSET_MIME, a.guid); e.dataTransfer.setData(PATH_MIME, a.path); e.dataTransfer.effectAllowed = 'copyMove'; }} />}
          {subdirs.map((d) => <FolderTile key={d} dir={d} selected={selFolder === d} onSelect={() => { setSelFolder(d); A.selectAsset(null); grid.current?.focus(); }} menu={(e) => { setSelFolder(d); fmenu(e, d); }} />)}
          {view === 'grid' && list.map((a) => (
            <div key={a.guid} className={'tile' + (sel === a.guid || multi.has(a.guid) ? ' sel' : '') + (a.problems?.length ? ' bad' : '')} title={a.path + (a.problems?.length ? tx('问题：') + a.problems.join('；') : '')}
              draggable onDragStart={(e) => { e.dataTransfer.setData(ASSET_MIME, a.guid); e.dataTransfer.setData(PATH_MIME, a.path); e.dataTransfer.effectAllowed = 'copyMove'; }}
              onClick={(e) => pick(a, e)}
              onContextMenu={(e) => { setSelFolder(null); A.selectAsset(a.guid); openMenu(e, assetMenu(a)); }}
              onDoubleClick={() => { const v = A.viewport(); if (v && a.type === 'model') void A.dropAsset(a.guid, v.groundTarget(), null); if (a.type === 'texture' || a.type === 'hdri') A.openAssetViewer(a); }}>
              <span className="thumb-wrap"><Thumb a={a} /><VBadge a={a} /></span>
              <span className="tile-name">{a.name}</span>
              <span className="tile-type">{searching ? parentOf(a.path).slice(dir.length + 1) || tx.label(ASSET_TYPE_LABEL[a.type]) : tx.label(ASSET_TYPE_LABEL[a.type])}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------------- 资源属性 ----------------
export function AssetInspector() {
  const tx = useText();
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
  if (!a) return <div className="panel"><div className="panel-title">{tx('资源属性')}</div><div className="empty">{tx('在资源浏览器里选中一个资源')}</div></div>;
  const imp = { scale: 1, pivot: 'bottom-center', ...(a.meta.import ?? {}) };
  return (
    <div className="panel">
      <div className="panel-title">{tx('资源属性')} <span className="muted">{tx.label(ASSET_TYPE_LABEL[a.type])}</span></div>
      <div className="details">
        <div className="asset-head"><Thumb a={a} size={64} /><div><div className="strong">{a.name}</div><div className="muted mono sel-text">{a.path}</div><div className="muted mono sel-text">{a.guid}</div><div className="muted">{(a.size / 1024).toFixed(1)} {tx('KB · 来源：')}{a.meta.source?.kind ?? tx('未知')}{a.meta.source?.originalName ? '（' + a.meta.source?.originalName + '）' : ''}</div></div></div>
        {a.problems?.length ? <div className="problems">{a.problems.map((p) => <div key={p}>⚠ {p}</div>)}</div> : null}
        {a.type === 'model' && <div className="comp">
          <div className="comp-title"><span>{tx('导入设置')}</span></div>
          <div className="field"><label>{tx('导入缩放')}</label><NumberInput positive value={imp.scale} onCommit={(v) => A.updateMeta(a.guid, { 'import.scale': v })} /></div>
          <div className="field"><label>{tx('轴心')}</label><select value={imp.pivot} onChange={(e) => A.updateMeta(a.guid, { 'import.pivot': e.target.value })}><option value="bottom-center">{tx('底部中心')}</option><option value="center">{tx('包围盒中心')}</option><option value="origin">{tx('保持原样')}</option></select></div>
          {model && <div className="field"><label>{tx('尺寸')}</label><span className="mono">{model.size.map((n) => n.toFixed(2)).join(' × ')} m · {model.triangles} {tx('三角面')}</span></div>}
          <div className="hint-line">{tx('把模型拖进视口即可放置。单位自动换算成米：FBX 按文件里的单位设置，glTF 本身是米，OBJ 按米处理；导入缩放是在此基础上的额外缩放。')}</div>
        </div>}
        {a.type === 'model' && <AssetSlots a={a} />}
        {(a.type === 'texture' || a.type === 'hdri') && <div className="comp">
          <div className="comp-title"><span>{tx('图像')}</span><button className="mini" onClick={() => A.openAssetViewer(a)}>{tx('查看通道…')}</button></div>
          {isImage(a) ? <img className="tex-preview" src={assetUrl(a)} title={tx('点击查看 RGBA 通道')} onClick={() => A.openAssetViewer(a)} /> : <div className="hint-line">{tx('HDR / EXR：点击“查看通道”预览（色调映射后显示）。')}</div>}
        </div>}
        {a.type === 'hdri' && <div className="hint-line">{tx('拖进视口：设为天光的环境贴图（没有天光时会新建一个）。')}</div>}
        {a.type === 'material' && <MaterialEditor a={a} />}
        <PipelineSection a={a} />
        <div className="comp">
          <div className="comp-title"><span>{tx('被引用')}</span></div>
          <div className="used">{usedBy === null ? '…' : usedBy.length ? usedBy.map((u, i) => <div key={i}>{u.name} <span className="muted">（{u.scene}）</span></div>) : <span className="muted">{tx('场景里没有引用')}</span>}</div>
        </div>
      </div>
    </div>
  );
}

function MaterialEditor({ a }: { a: AssetRecord }) {
  const tx = useText();
  const [doc, setDoc] = useState<MaterialDoc | null>(null);
  useEffect(() => {
    A.getRpc().call<{ doc: MaterialDoc }>('asset.readMaterial', { guid: a.guid }).then((r) => setDoc(r.doc)).catch(() => setDoc(null));
  }, [a.guid, a.version]);
  if (!doc) return <div className="muted">{tx('读取材质…')}</div>;
  const edit = (path: string, v: unknown) => A.editMaterial(a.guid, { [path]: v });
  const parent=MATERIAL_PARENTS[doc.parent ?? 'standard'] ?? MATERIAL_PARENTS.standard;
  const P = MATERIAL_PARAMS_DEF;
  const ormMode = !!doc.textures.orm;
  const separate = !!(doc.textures.roughness || doc.textures.metallic || doc.textures.ao);
  return (
    <>
      <div className="comp">
        <div className="comp-title"><span>{tx('着色')}</span></div>
        <div className="field"><label>{tx('母材质')}</label><select aria-label={tx('母材质')} value={doc.parent ?? 'standard'} onChange={e=>edit('parent',e.target.value)}>
          {Object.entries(MATERIAL_PARENTS).map(([id,p])=><option key={id} value={id}>{tx.label(p.label)}</option>)}
        </select></div>
        {doc.parent === 'post' && <div className="muted">{tx('在后处理体积中引用此资产即可预览。映射前处理 HDR 场景色，映射后处理显示范围内的颜色。')}</div>}
        {doc.parent !== 'post' && <><div className="field"><label>{tx('着色方式')}</label><select value={doc.shading} onChange={(e) => edit('shading', e.target.value)}><option value="pbr">{tx('PBR（受光照）')}</option><option value="unlit">{tx('Unlit（不受光照）')}</option></select></div>
        <div className="field"><label>{tx('透明模式')}</label><select value={doc.alpha.mode} onChange={(e) => edit('alpha.mode', e.target.value)}><option value="opaque">{tx('不透明')}</option><option value="mask">{tx('裁剪（mask）')}</option><option value="dither">{tx('抖动半透（dither）')}</option><option value="blend">{tx('真半透（blend）')}</option></select></div>
        {doc.alpha.mode === 'mask' && <div className="field"><label>{tx('裁剪阈值')}</label><NumberInput min={0} max={1} step={.01} value={doc.alpha.cutoff} onPreview={v=>A.previewMaterial(a.guid,'alpha.cutoff',v)} onCommit={(v) => edit('alpha.cutoff', v)} /></div>}
        <div className="field"><label>{tx('双面')}</label><input type="checkbox" checked={doc.doubleSided} onChange={(e) => edit('doubleSided', e.target.checked)} /></div></>}
      </div>
      {doc.parent !== 'post' && <><div className="comp">
        <div className="comp-title"><span>{tx('基础参数')}</span></div>
        {P.order.map((k) => <FieldEditor key={k} label={tx.label(P.fields[k]!.label ?? k)} def={P.fields[k]!} value={(doc.params as Record<string, unknown>)[k]} onCommit={(v) => edit('params.' + k, v)} onPreview={(v) => A.previewMaterial(a.guid, 'params.' + k, v)} />)}
      </div>
      <div className="comp">
        <div className="comp-title"><span>{tx('贴图')}</span></div>
        {(Object.keys(TEXTURE_SLOTS) as TextureSlot[]).map((slot) => {
          if (parentForSlot(slot)) return null;
          const disabled = (slot === 'orm' && separate) || ((slot === 'roughness' || slot === 'metallic' || slot === 'ao') && ormMode);
          return (
            <div key={slot} className={'field' + (disabled ? ' disabled' : '')} title={tx.label(TEXTURE_SLOTS[slot].description) + (disabled ? tx('（ORM 和单独贴图二选一）') : '')}>
              <label>{tx.label(TEXTURE_SLOTS[slot].label)}</label>
              {disabled ? <span className="muted">{tx('与')} {slot === 'orm' ? tx('单独贴图') : 'ORM'} {tx('互斥')}</span> : <AssetPicker kind="texture" value={doc.textures[slot] ?? null} onCommit={(v) => edit('textures.' + slot, v)} />}
            </div>
          );
        })}
      </div>
      <div className="comp">
        <div className="comp-title"><span>{tx('基础 UV 映射')}</span></div>
        <div className="field"><label>{tx('平铺')}</label><div className="vec2">{[0, 1].map((i) => <NumberInput key={i} axis={'XY'[i]} value={doc.mapping.tiling[i]!} onCommit={(n) => { const t = [...doc.mapping.tiling]; t[i] = n; edit('mapping.tiling', t); }} />)}</div></div>
        <div className="field"><label>{tx('偏移')}</label><div className="vec2">{[0, 1].map((i) => <NumberInput key={i} axis={'XY'[i]} value={doc.mapping.offset[i]!} onCommit={(n) => { const t = [...doc.mapping.offset]; t[i] = n; edit('mapping.offset', t); }} />)}</div></div>
        <div className="field"><label>{tx('旋转（度）')}</label><NumberInput value={doc.mapping.rotation} onCommit={(n) => edit('mapping.rotation', n)} /></div>
      </div>
      </>}
      {listMaterialFeatures().map((f) => {
        if (doc.parent === 'post' && f.name !== 'postProcess') return null;
        const special=isParentFeature(f.name);
        if (special && parent.feature!==f.name) return null;
        const v = (doc.features[f.name] ?? {}) as Record<string, unknown>;
        const on = special || !!v.enabled;
        return (
          <div key={f.name} className="comp">
            <div className="comp-title" title={tx.label(f.description)}><span>{!special && <input type="checkbox" checked={on} onChange={(e) => edit('features.' + f.name + '.enabled', e.target.checked)} />} {tx.label(f.label)}</span><span className="muted">{special ? tx('母材质参数') : tx('通用特性')}</span></div>
            {on && f.name === 'outline' && <div className="muted">{doc.alpha.mode==='blend'
              ? tx('主体为半透明，已跳过描边。')
              : tx('材质 ID 为 -1 时应用到全部可用分区。每个选中的非透明分区额外绘制一次背面。')}</div>}
            {on && f.name === 'roadSurface' && <>
              <div className="muted">{tx('ID 0 为主体，ID 1 为路缘，透明模式由路缘所用材质决定。路缘宽度为 0 时只绘制主体。底纹用 UV0。方向层用 UV1，横跨路宽，纵向沿曲线重复。路口仅保留底纹。')}</div>
              {parent.slots.map(slot =>
                <div key={slot} className="field" title={tx.label(TEXTURE_SLOTS[slot].description)}>
                  <label>{tx.label(TEXTURE_SLOTS[slot].label)}</label>
                  <AssetPicker kind="texture" value={doc.textures[slot] ?? null} onCommit={v=>edit('textures.'+slot,v)}/>
                </div>)}
              <div className="muted">{tx('方向层 Alpha 控制叠色。真半透模式下，路缘遮罩和基础色 Alpha 控制边缘过渡，宽度 0 关闭。')}</div>
            </>}
            {on && f.def.order.filter((k) => k !== 'enabled').map((k) => <FieldEditor key={k} label={tx.label(f.def.fields[k]!.label ?? k)} def={f.def.fields[k]!} value={v[k] ?? f.def.fields[k]!.default} onCommit={(nv) => edit('features.' + f.name + '.' + k, nv)} onPreview={(nv) => A.previewMaterial(a.guid, 'features.' + f.name + '.' + k, nv)} />)}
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
    if (!v) { setState({ tpl: null, err: translate('视口还没有初始化') }); return; }
    v.assets.model(guid).then((tpl) => alive && setState({ tpl, err: null })).catch((e) => alive && setState({ tpl: null, err: (e as Error).message }));
    return () => { alive = false; };
  }, [guid, version]);
  return state;
}

/** 贴图小缩略图，点击打开查看器 */
function TexChip({ t, label, missing }: { t: Texture; label: string; missing: boolean }) {
  const tx = useText();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { if (!missing) try { setUrl(textureToCanvas(t, { maxSize: 48 }).toDataURL()); } catch { setUrl(null); } }, [t, missing]);
  if (missing) return <span className="tex-chip missing" title={tx('贴图文件缺失：') + (t.name || tx('未命名')) + tx('（FBX 的外部贴图请连同文件夹一起拖入）')}>⚠ {label}</span>;
  return (
    <span className="tex-chip" title={label + '：' + (t.name || tx('内嵌贴图')) + tx('（点击查看通道）')} onClick={() => A.openTextureViewer(t, label + ' · ' + (t.name || tx('内嵌贴图')))}>
      {url ? <img src={url} /> : <span className="thumb icon">▦</span>}{label}
    </span>
  );
}

const Swatch = ({ color }: { color: string }) => <span className="swatch" style={{ background: color }} />;
const matName = (g: string | null | undefined, list: AssetRecord[]) => (g ? list.find((x) => x.guid === g)?.name ?? translate('缺失：') + g : null);

/** 资源属性：模型自带材质槽 + 资源默认材质（所有实例生效） */
function AssetSlots({ a }: { a: AssetRecord }) {
  const tx = useText();
  const { tpl, err } = useModelTemplate(a.guid);
  const assets = useStore((s) => s.assets);
  const defaults = a.meta.materials ?? {};
  if (err) return <div className="problems">{tx('模型加载失败：')}{err}</div>;
  if (!tpl) return <div className="muted">{tx('解析材质槽…')}</div>;
  const pending = tpl.slots.filter((s) => !defaults[s.key]);
  return (
    <div className="comp">
      <div className="comp-title"><span>{tx('材质槽（')}{tpl.slots.length}）</span>{pending.length > 0 && <button className="mini" title={tx('把模型自带的材质（含内嵌贴图）转成可编辑的材质资产，并设为资源默认材质')} onClick={() => A.extractSlotMaterials(a.guid)}>{tx('全部转为可编辑材质')}</button>}</div>
      {tpl.slots.map((s) => {
        const m = s.material;
        const def = defaults[s.key];
        return (
          <div key={s.key} className="slot">
            <div className="slot-head"><Swatch color={hex(m.color)} /><span className="strong">ID {s.materialIds?.join('/') ?? '—'} · {s.key}</span>{s.name !== s.key && <span className="muted">（{s.name}）</span>}<span className="muted">· {s.meshes} {tx('个网格')}</span></div>
            <div className="slot-body">
              <div className="muted">{tx('模型自带：粗糙度')} {m.roughness.toFixed(2)} {tx('· 金属度')} {m.metalness.toFixed(2)}{m.transparent ? ' ' + tx('· 半透明') : ''}</div>
              <div className="tex-chips">{slotTextures(m).map((x) => <TexChip key={x.slot} t={x.texture} label={x.label} missing={x.missing} />)}{!slotTextures(m).length && <span className="muted">{tx('无贴图')}</span>}</div>
              <div className="field"><label>{tx('资源默认材质')}</label><AssetPicker kind="material" value={def ?? null} onCommit={(v) => A.updateMeta(a.guid, { ['materials.' + s.key]: v })} /></div>
              {!def && <button className="mini" onClick={() => A.extractSlotMaterials(a.guid, [s.key])}>{tx('转为可编辑材质')}</button>}
            </div>
          </div>
        );
      })}
      <div className="hint-line">{tx('资源默认材质对所有用到这个模型的实例生效；单个实例可以在 Details 的“模型 → 材质槽”里再覆盖。')}</div>
    </div>
  );
}

/** Details：这个实例每个材质槽实际用的材质和来源，可以按槽覆盖（只影响这个实例） */
export function RoadSlots({id,name,data}:{id:string;name:'Spline'|'RoadJunction';data:Record<string,unknown>}) {
  const tx = useText();
  const assets=useStore(s=>s.assets);
  const base=data.material as string|null, edge=data.edgeMaterial as string|null;
  const version=assets.find(a=>a.guid===base)?.version;
  const [info,setInfo]=useState<{guid:string;width:number|null}|null>(null);
  useEffect(()=>{
    let active=true;
    setInfo(null);
    if(base) A.getRpc().call<{doc:MaterialDoc}>('asset.readMaterial',{guid:base}).then(({doc})=>{
      if(active) setInfo({guid:base,width:doc.parent==='road' ? Number(doc.features.roadSurface?.edgeWidth ?? .25) : null});
    }).catch(()=>{if(active) setInfo({guid:base,width:null})});
    return ()=>{active=false};
  },[base,version]);
  const width=base && info?.guid!==base ? undefined : (base ? info?.width : null) ?? (edge ? .25 : 0);
  const title=(guid:string|null)=>assets.find(a=>a.guid===guid)?.name ?? (guid?tx('缺失材质'):tx('组件颜色'));
  return <div className="slots">
    <div className="slots-title">{tx('材质分区 ·')} {width===undefined?tx('读取中'):width>0?tx('2 个生效'):tx('1 个生效')}</div>
    <div className="slot">
      <div className="slot-head"><span className="strong">ID 0 · {name==='Spline'?tx('路面'):tx('路口主体')}</span></div>
      <AssetPicker kind="material" value={base ?? null} onCommit={v=>A.setPath(id,'components.'+name+'.material',v)}/>
    </div>
    <div className="slot">
      <div className="slot-head"><span className="strong">{tx('ID 1 · 路缘')}</span>
        <span className="muted">{width===0?tx('未生成'):edge?tx('独立指定'):tx('继承 ID 0')}</span>
      </div>
      <AssetPicker kind="material" emptyLabel={tx('继承主体材质')} value={edge ?? null} onCommit={v=>A.setPath(id,'components.'+name+'.edgeMaterial',v)}/>
      {edge && <button className="mini" onClick={()=>A.setPath(id,'components.'+name+'.edgeMaterial',null)}>{tx('清除覆盖')}</button>}
      <div className="muted">{width===undefined?tx('正在读取主体材质'):width>0
        ? tx('透明模式随材质 ·') + ' '+width+' ' + tx('米 ·') + ' '+title(edge || base)
        : info?.width===0?tx('主体的路缘宽度为 0。调高宽度即可显示已指定的材质。'):tx('指定路缘材质可生成 0.25 米过渡带，或使用道路母材质控制宽度。')}</div>
    </div>
  </div>;
}

export function ModelSlots({ entity, data }: { entity: EntityData; data: Record<string, unknown> }) {
  const tx = useText();
  const guid = data?.asset as string | null;
  const { tpl, err } = useModelTemplate(guid);
  const assets = useStore((s) => s.assets);
  const asset = assets.find((x) => x.guid === guid);
  if (!guid) return null;
  if (err) return <div className="problems">{tx('模型加载失败：')}{err}</div>;
  if (!tpl) return <div className="muted slot-pad">{tx('解析材质槽…')}</div>;
  const over = (data.slots as Record<string, string>) ?? {};
  const all = data.material as string | null;
  const defaults = asset?.meta.materials ?? {};
  const stale = Object.keys(over).filter((k) => !tpl.slots.some((s) => s.key === k));
  return (
    <div className="slots">
      <div className="slots-title">{tx('模型材质槽（')}{tpl.slots.length}）</div>
      <div className="muted">{tx('ID 按子网格编号。按槽指定优先于统一材质，清空后恢复继承。')}</div>
      {tpl.slots.map((s) => {
        const [src, g] = over[s.key] ? [tx('实例按槽覆盖'), over[s.key]] : all ? [tx('实例统一覆盖'), all] : defaults[s.key] ? [tx('资源默认'), defaults[s.key]] : [tx('模型自带'), null];
        const ma = g ? assets.find((x) => x.guid === g) : undefined;
        return (
          <div key={s.key} className="slot">
            <div className="slot-head">
              <Swatch color={ma?.preview?.baseColor ?? hex(s.material.color)} />
              <span className="strong">ID {s.materialIds?.join('/') ?? '—'} · {s.key}</span>
              <span className={'badge src-' + (g ? (over[s.key] || all ? 'inst' : 'asset') : 'model')}>{src}</span>
              <span className="slot-mat" title={ma?.path ?? s.name}>{matName(g, assets) ?? s.name}</span>
              {ma && <button className="mini" title={tx('在资源属性中编辑这个材质')} onClick={() => A.selectAsset(ma.guid)}>{tx('编辑')}</button>}
              {!g && <button className="mini" title={tx('查看模型自带材质的贴图')} onClick={() => A.selectAsset(guid)}>{tx('查看')}</button>}
            </div>
            <div className="field"><label>{tx('按槽覆盖')}</label><AssetPicker kind="material" value={over[s.key] ?? null} onCommit={(v) => A.setPath(entity.id, 'components.Model.slots.' + s.key, v)} /></div>
          </div>
        );
      })}
      {stale.length > 0 && <div className="problems">{tx('这些覆盖的槽在模型里不存在：')}{stale.join('、')}</div>}
    </div>
  );
}
