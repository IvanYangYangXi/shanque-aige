import { useText } from './i18n';
// 大纲：文件夹（只用于整理）、父子层级、显示/隐藏、打组、拖动整理、右键菜单。
import { useEffect, useMemo, useState } from 'react';
import type { EntityData } from '@aige/core';
import * as A from './actions';
import { availableItems,openMenu } from './overlays';
import { createPrefabFromSelection } from './tables-panel';
import { get, set, useStore, type MenuItem } from './store';

const ENT_MIME = 'application/x-aige-entities';
const FOLDER_MIME = 'application/x-aige-outliner-folder';

type Row =
  | { kind: 'folder'; path: string; depth: number; hasKids: boolean; hidden: 'all' | 'some' | 'none' }
  | { kind: 'entity'; e: EntityData; depth: number; hasKids: boolean; inheritedHidden: boolean };

const COLLAPSE_KEY = 'aige.outliner.collapsed';
const loadCollapsed = () => { try { return new Set<string>(JSON.parse(localStorage.getItem(COLLAPSE_KEY) ?? '[]')); } catch { return new Set<string>(); } };

function iconOf(e: EntityData, group: boolean) {
  const c = e.components;
  if (group) return '▣';
  if (c.SkyLight) return '◐';
  if (c.Light) return '☀';
  if (c.Camera) return '◫';
  if (c.Model) return '◆';
  if (c.Primitive) return '■';
  return '○';
}

export function Outliner() {
  const tx = useText();
  const doc = useStore((s) => s.doc);
  const selection = useStore((s) => s.selection);
  const renaming = useStore((s) => s.renaming);
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const [q, setQ] = useState('');
  const [selFolder, setSelFolder] = useState<string | null>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);
  useEffect(() => localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...collapsed])), [collapsed]);
  useEffect(() => { const clear = () => setDropKey(null); window.addEventListener('dragend', clear); window.addEventListener('drop', clear); return () => { window.removeEventListener('dragend', clear); window.removeEventListener('drop', clear); }; }, []);
  const toggle = (k: string) => setCollapsed((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  const rows = useMemo<Row[]>(() => {
    const list = doc?.entities ?? [];
    const ids = new Set(list.map((e) => e.id));
    const kids = new Map<string, EntityData[]>();
    const rootsIn = new Map<string, EntityData[]>(); // 文件夹 → 根实体
    for (const e of list) {
      if (e.parent && ids.has(e.parent)) (kids.get(e.parent) ?? kids.set(e.parent, []).get(e.parent)!).push(e);
      else (rootsIn.get(e.folder ?? '') ?? rootsIn.set(e.folder ?? '', []).get(e.folder ?? '')!).push(e);
    }
    const folderSet = new Set<string>((doc?.settings?.outlinerFolders as string[] | undefined) ?? []);
    for (const f of rootsIn.keys()) if (f) { const seg = f.split('/'); for (let i = 1; i <= seg.length; i++) folderSet.add(seg.slice(0, i).join('/')); }
    const subFolders = (parent: string) => [...folderSet].filter((f) => (parent ? f.startsWith(parent + '/') && !f.slice(parent.length + 1).includes('/') : !f.includes('/'))).sort((x, y) => x.localeCompare(y));
    const out: Row[] = [];
    const kw = q.trim().toLowerCase();
    if (kw) {
      // 搜索：平铺显示匹配的对象
      for (const e of list) if (e.name.toLowerCase().includes(kw)) out.push({ kind: 'entity', e, depth: 0, hasKids: false, inheritedHidden: false });
      return out;
    }
    const walkEntity = (e: EntityData, depth: number, hiddenAbove: boolean) => {
      const ch = kids.get(e.id) ?? [];
      out.push({ kind: 'entity', e, depth, hasKids: ch.length > 0, inheritedHidden: hiddenAbove });
      if (ch.length && !collapsed.has('e:' + e.id)) for (const c of ch) walkEntity(c, depth + 1, hiddenAbove || !!e.hidden);
    };
    const all = (f: string) => list.filter((e) => !e.parent && e.folder && (e.folder === f || e.folder.startsWith(f + '/')));
    const walkFolder = (f: string, depth: number) => {
      const inside = all(f);
      const nh = inside.filter((e) => e.hidden).length;
      const sub = subFolders(f), roots = rootsIn.get(f) ?? [];
      out.push({ kind: 'folder', path: f, depth, hasKids: sub.length + roots.length > 0, hidden: !inside.length || !nh ? 'none' : nh === inside.length ? 'all' : 'some' });
      if (collapsed.has('f:' + f)) return;
      for (const s of sub) walkFolder(s, depth + 1);
      for (const e of roots) walkEntity(e, depth + 1, false);
    };
    for (const f of subFolders('')) walkFolder(f, 0);
    for (const e of rootsIn.get('') ?? []) walkEntity(e, 0, false);
    return out;
  }, [doc, collapsed, q]);

  const order = rows.filter((r): r is Extract<Row, { kind: 'entity' }> => r.kind === 'entity').map((r) => r.e.id);
  const draggedIds = (id: string) => (selection.includes(id) ? selection : [id]);

  // ---------- 拖放 ----------
  const onDragOverRow = (e: React.DragEvent, key: string, accept: boolean) => {
    if (!accept || !(e.dataTransfer.types.includes(ENT_MIME) || e.dataTransfer.types.includes(FOLDER_MIME))) return;
    e.preventDefault(); e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDropKey(key);
  };
  const dropOnEntity = (e: React.DragEvent, target: string) => {
    e.preventDefault(); e.stopPropagation(); setDropKey(null);
    const ids = e.dataTransfer.getData(ENT_MIME);
    if (ids) void A.reparentTo(JSON.parse(ids), target);
  };
  const dropOnFolder = (e: React.DragEvent, folder: string) => {
    e.preventDefault(); e.stopPropagation(); setDropKey(null);
    const ids = e.dataTransfer.getData(ENT_MIME), f = e.dataTransfer.getData(FOLDER_MIME);
    if (ids) void A.reparentTo(JSON.parse(ids), null, folder || null);
    else if (f) void A.moveOutlinerFolder(f, folder);
  };

  // ---------- 右键菜单 ----------
  const entityMenu = (ev: React.MouseEvent, e: EntityData) => {
    const sel = get().selection.includes(e.id) ? get().selection : [e.id];
    if (!get().selection.includes(e.id)) A.select([e.id]);
    const allHidden = sel.every((id) => get().doc?.entities.find((x) => x.id === id)?.hidden);
    const items: MenuItem[] = [
      { label: tx('重命名'), hint: 'F2', disabled: sel.length !== 1, onClick: () => set({ renaming: e.id }) },
      { label: tx('复制'), hint: 'Ctrl+D', onClick: () => A.duplicateSelected() },
      { label: tx('聚焦'), hint: 'F', onClick: () => A.viewport()?.focus(sel) },
      'sep',
      { label: tx('打组'), hint: 'Ctrl+G', onClick: () => A.groupSelected() },
      { label: tx('解组'), hint: 'Shift+G', disabled: !sel.some(A.isGroup), onClick: () => A.ungroupSelected() },
      { label: tx('从父级分离'), disabled: !sel.some((id) => get().doc?.entities.find((x) => x.id === id)?.parent), onClick: () => A.reparentTo(sel, null, null) },
      { label: tx('新建文件夹并移入…'), onClick: () => A.newOutlinerFolder('', sel) },
      { label: tx('移出文件夹'), disabled: !sel.some((id) => get().doc?.entities.find((x) => x.id === id)?.folder), onClick: () => A.reparentTo(sel, null, null) },
      'sep',
      { label: allHidden ? tx('显示') : tx('隐藏'), hint: 'H', onClick: () => A.setHidden(sel, !allHidden) },
      { label: tx('复制 ID'), disabled: sel.length !== 1, onClick: () => A.copyText(e.id, ' ID') },
      { label: tx('创建预制体…'), disabled: sel.length !== 1 || !!e.prefab || !!e.fromInstance, onClick: () => createPrefabFromSelection() },
      'sep',
      { label: tx('删除'), hint: 'Delete', danger: true, onClick: () => A.deleteSelected() },
    ];
    openMenu(ev, availableItems(items));
  };
  const folderMenu = (ev: React.MouseEvent, path: string) => {
    setSelFolder(path);
    const inside = A.entitiesInFolder(path);
    openMenu(ev, availableItems([
      { label: tx('新建子文件夹…'), onClick: () => A.newOutlinerFolder(path) },
      { label: tx('重命名…'), onClick: () => A.renameOutlinerFolder(path) },
      { label: tx('选中里面的全部对象'), disabled: !inside.length, onClick: () => A.select(inside) },
      'sep',
      { label: tx('全部显示'), disabled: !inside.length, onClick: () => A.setHidden(inside, false) },
      { label: tx('全部隐藏'), disabled: !inside.length, onClick: () => A.setHidden(inside, true) },
      'sep',
      { label: tx('删除文件夹（保留里面的对象）'), danger: true, onClick: () => A.deleteOutlinerFolder(path) },
    ]));
  };
  const blankMenu = (ev: React.MouseEvent) => openMenu(ev, availableItems([
    { label: tx('新建文件夹…'), onClick: () => A.newOutlinerFolder('') },
    { label: tx('全部显示'), hint: 'Ctrl+H', disabled:!hiddenCount, onClick: () => A.showAll() },
  ]));

  const hiddenCount = doc?.entities.filter((e) => e.hidden).length ?? 0;
  return (
    <div className="panel outliner">
      <div className="panel-title">
        <span>{tx('大纲')} <span className="muted">{doc?.entities.length ?? 0}{hiddenCount ? ' ' + tx('· 隐藏') + ' ' + hiddenCount : ''}</span></span>
        <span className="title-btns">
          <button className="mini" title={tx('新建文件夹（只用于整理）')} onClick={() => A.newOutlinerFolder(selFolder ?? '')}>{tx('+ 文件夹')}</button>
        </span>
      </div>
      <input className="outliner-search" placeholder={tx('搜索对象')} value={q} onChange={(e) => setQ(e.target.value)} />
      <div className={'list' + (dropKey === 'root' ? ' drop' : '')}
        onClick={(ev) => { if (ev.target === ev.currentTarget) { A.select([]); setSelFolder(null); } }}
        onContextMenu={(ev) => { if (ev.target === ev.currentTarget) blankMenu(ev); }}
        onDragOver={(e) => onDragOverRow(e, 'root', true)} onDragLeave={(e) => { if (e.target === e.currentTarget) setDropKey(null); }} onDrop={(e) => dropOnFolder(e, '')}>
        {rows.map((r) => r.kind === 'folder' ? (
          <div key={'f:' + r.path} className={'row folder-row' + (selFolder === r.path ? ' sel-folder' : '') + (dropKey === 'f:' + r.path ? ' drop' : '') + (r.hidden === 'all' ? ' is-hidden' : '')} style={{ paddingLeft: 4 + r.depth * 14 }} title={r.path}
            draggable onDragStart={(e) => { e.dataTransfer.setData(FOLDER_MIME, r.path); e.dataTransfer.effectAllowed = 'move'; }}
            onDragOver={(e) => onDragOverRow(e, 'f:' + r.path, true)} onDrop={(e) => dropOnFolder(e, r.path)}
            onClick={() => setSelFolder(r.path)} onDoubleClick={() => toggle('f:' + r.path)} onContextMenu={(e) => folderMenu(e, r.path)}>
            <span className="twisty" onClick={(e) => { e.stopPropagation(); toggle('f:' + r.path); }}>{r.hasKids ? (collapsed.has('f:' + r.path) ? '▸' : '▾') : ''}</span>
            <span className="icon folder-ico">{collapsed.has('f:' + r.path) || !r.hasKids ? '📁' : '📂'}</span>
            <span className="name">{r.path.split('/').pop()}</span>
            <Eye state={r.hidden} onClick={() => { const ids = A.entitiesInFolder(r.path); void A.setHidden(ids, r.hidden !== 'all'); }} />
          </div>
        ) : (
          <div key={r.e.id} data-id={r.e.id} className={'row' + (selection.includes(r.e.id) ? ' sel' : '') + (dropKey === 'e:' + r.e.id ? ' drop' : '') + (r.e.hidden || r.inheritedHidden ? ' is-hidden' : '')} style={{ paddingLeft: 4 + r.depth * 14 }}
            draggable={renaming !== r.e.id}
            onDragStart={(e) => { const ids = draggedIds(r.e.id); e.dataTransfer.setData(ENT_MIME, JSON.stringify(ids)); e.dataTransfer.effectAllowed = 'move'; }}
            onDragOver={(e) => onDragOverRow(e, 'e:' + r.e.id, true)} onDrop={(e) => dropOnEntity(e, r.e.id)}
            onMouseDown={(ev) => { if (ev.shiftKey) ev.preventDefault(); }}
            onClick={(ev) => { setSelFolder(null); A.selectInList(order, r.e.id, ev.ctrlKey || ev.metaKey, ev.shiftKey); }}
            onDoubleClick={() => set({ renaming: r.e.id })}
            onContextMenu={(ev) => entityMenu(ev, r.e)}>
            <span className="twisty" onClick={(e) => { e.stopPropagation(); toggle('e:' + r.e.id); }}>{r.hasKids ? (collapsed.has('e:' + r.e.id) ? '▸' : '▾') : ''}</span>
            <span className="icon">{iconOf(r.e, r.hasKids && Object.keys(r.e.components).every((k) => k === 'Transform'))}</span>
            {renaming === r.e.id
              ? <input autoFocus className="inline" defaultValue={r.e.name} onClick={(e) => e.stopPropagation()}
                  onBlur={(ev) => { set({ renaming: null }); void A.rename(r.e.id, ev.currentTarget.value); }}
                  onKeyDown={(ev) => { ev.stopPropagation(); if (ev.key === 'Enter') ev.currentTarget.blur(); if (ev.key === 'Escape') set({ renaming: null }); }} />
              : <span className="name">{r.e.name || tx('(未命名)')}</span>}
            {q && r.e.folder && <span className="muted mini-path">{r.e.folder}</span>}
            <Eye state={r.e.hidden ? 'all' : 'none'} inherited={r.inheritedHidden} onClick={() => void A.setHidden(draggedIds(r.e.id), !r.e.hidden)} />
          </div>
        ))}
        {rows.length === 0 && <div className="empty">{q ? tx('没有匹配的对象') : tx('场景是空的')}</div>}
      </div>
    </div>
  );
}


function Eye({ state, inherited, onClick }: { state: 'all' | 'some' | 'none'; inherited?: boolean; onClick: () => void }) {
  const tx = useText();
  const title = state === 'all' ? tx('已隐藏（点击显示）') : state === 'some' ? tx('部分隐藏（点击全部隐藏）') : inherited ? tx('上级已隐藏') : tx('点击隐藏');
  return (
    <span className={'eye ' + state + (inherited ? ' inherited' : '')} title={title} onClick={(e) => { e.stopPropagation(); onClick(); }}>
      {state === 'all' ? <EyeOff /> : <EyeOn />}
    </span>
  );
}
const EyeOn = () => <svg viewBox="0 0 16 16" width="14" height="14"><path d="M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z" fill="none" stroke="currentColor" strokeWidth="1.3" /><circle cx="8" cy="8" r="2.2" fill="currentColor" /></svg>;
const EyeOff = () => <svg viewBox="0 0 16 16" width="14" height="14"><path d="M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z" fill="none" stroke="currentColor" strokeWidth="1.3" opacity=".5" /><path d="M2 14L14 2" stroke="currentColor" strokeWidth="1.4" /></svg>;