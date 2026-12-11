import { useEffect, useMemo, useRef, useState } from 'react';
import { getComponentDef, listComponentDefs, type EntityData, type FieldDef } from '@aige/core';
import * as A from './actions';
import { AssetPicker, ModelSlots } from './assets-panel';
import { SkyLightEditor } from './sky-panel';
import { useStore, set } from './store';

// ---------------- 层级 ----------------
export function Hierarchy() {
  const doc = useStore((s) => s.doc);
  const selection = useStore((s) => s.selection);
  const [editing, setEditing] = useState<string | null>(null);
  const tree = useMemo(() => {
    const children = new Map<string | null, EntityData[]>();
    const ids = new Set(doc?.entities.map((e) => e.id));
    for (const e of doc?.entities ?? []) {
      const p = e.parent && ids.has(e.parent) ? e.parent : null;
      (children.get(p) ?? children.set(p, []).get(p)!).push(e);
    }
    return children;
  }, [doc]);
  const rows: { e: EntityData; depth: number }[] = [];
  const walk = (p: string | null, d: number) => { for (const e of tree.get(p) ?? []) { rows.push({ e, depth: d }); walk(e.id, d + 1); } };
  walk(null, 0);
  return (
    <div className="panel">
      <div className="panel-title">层级 <span className="muted">{doc?.entities.length ?? 0}</span></div>
      <div className="list" onClick={(ev) => { if (ev.target === ev.currentTarget) A.select([]); }}>
        {rows.map(({ e, depth }) => (
          <div key={e.id} className={'row' + (selection.includes(e.id) ? ' sel' : '')} style={{ paddingLeft: 8 + depth * 14 }}
            onClick={(ev) => A.selectInList(rows.map((r) => r.e.id), e.id, ev.ctrlKey || ev.metaKey, ev.shiftKey)}
            onMouseDown={(ev) => { if (ev.shiftKey) ev.preventDefault(); /* Shift 点击时不要选中文字 */ }}
            onDoubleClick={() => setEditing(e.id)}>
            <span className="icon">{iconOf(e)}</span>
            {editing === e.id
              ? <input autoFocus className="inline" defaultValue={e.name} onBlur={(ev) => { setEditing(null); void A.rename(e.id, ev.currentTarget.value); }} onKeyDown={(ev) => { if (ev.key === 'Enter') ev.currentTarget.blur(); if (ev.key === 'Escape') setEditing(null); }} />
              : <span className="name">{e.name || '(未命名)'}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

function toggle(list: string[], id: string) { return list.includes(id) ? list.filter((x) => x !== id) : [...list, id]; }
function iconOf(e: EntityData) {
  const c = e.components;
  if (c.Light) return '☀';
  if (c.Camera) return '◫';
  if (c.Primitive || c.Model) return '■';
  return '○';
}

// ---------------- Details（只显示选中实例的参数） ----------------
export function Details() {
  const doc = useStore((s) => s.doc);
  const selection = useStore((s) => s.selection);
  if (selection.length === 0) return <div className="panel"><div className="panel-title">Details</div><div className="empty">在视口或层级里选中一个实体</div></div>;
  if (selection.length > 1) return <div className="panel"><div className="panel-title">Details</div><div className="empty">已选中 {selection.length} 个实体</div></div>;
  const e = doc?.entities.find((x) => x.id === selection[0]);
  if (!e) return null;
  const missing = listComponentDefs().filter((d) => !(d.name in e.components));
  return (
    <div className="panel">
      <div className="panel-title">Details</div>
      <div className="details">
        <div className="field"><label>名称</label><TextInput value={e.name} onCommit={(v) => A.rename(e.id, v)} /></div>
        <div className="field"><label>ID</label><span className="mono muted sel-text">{e.id}</span></div>
        {Object.entries(e.components).map(([name, data]) => <ComponentBox key={name} entity={e} name={name} data={data as Record<string, unknown>} />)}
        <select className="add" value="" onChange={(ev) => { if (ev.target.value) void A.addComponent(e.id, ev.target.value); }}>
          <option value="">+ 添加组件</option>
          {missing.map((d) => <option key={d.name} value={d.name}>{d.label}（{d.name}）</option>)}
        </select>
      </div>
    </div>
  );
}

function ComponentBox({ entity, name, data }: { entity: EntityData; name: string; data: Record<string, unknown> }) {
  const def = getComponentDef(name);
  const [open, setOpen] = useState(true);
  return (
    <div className="comp">
      <div className="comp-title" onClick={() => setOpen(!open)}>
        <span>{open ? '▾' : '▸'} {def?.label ?? name}</span>
        {name !== 'Transform' && <button className="x" title="移除组件" onClick={(ev) => { ev.stopPropagation(); void A.removeComponent(entity.id, name); }}>×</button>}
      </div>
      {open && name === 'SkyLight' && def ? <SkyLightEditor entity={entity} data={data} /> : open && (def
        ? <>
          {def.order.filter((k) => !(name === 'Model' && k === 'slots')).map((k) => <FieldEditor key={k} label={def.fields[k]!.label ?? k} def={def.fields[k]!} value={data?.[k] ?? def.fields[k]!.default}
            onCommit={(v) => A.setPath(entity.id, 'components.' + name + '.' + k, v)}
            onPreview={(v) => A.previewEntity(entity.id, 'components.' + name + '.' + k, v)} />)}
          {name === 'Model' && <ModelSlots entity={entity} data={data} />}
        </>
        : <pre className="mono raw">{JSON.stringify(data, null, 2)}</pre>)}
    </div>
  );
}

export function FieldEditor({ label, def, value, onCommit, onPreview }: { label: string; def: FieldDef; value: unknown; onCommit: (v: unknown) => void; onPreview?: (v: unknown) => void }) {
  let input;
  switch (def.kind) {
    case 'number': input = <NumberInput value={value as number} step={def.step} onCommit={onCommit} />; break;
    case 'vec2': {
      const v = (value as number[]) ?? [0, 0];
      input = <div className="vec2">{[0, 1].map((i) => <NumberInput key={i} axis={'XY'[i]} value={v[i]!} onCommit={(n) => { const nv = [...v]; nv[i] = n; onCommit(nv); }} />)}</div>;
      break;
    }
    case 'vec3': {
      const v = (value as number[]) ?? [0, 0, 0];
      input = <div className="vec3">{[0, 1, 2].map((i) => <NumberInput key={i} axis={'XYZ'[i]} value={v[i]!} onCommit={(n) => { const nv = [...v]; nv[i] = n; onCommit(nv); }} />)}</div>;
      break;
    }
    case 'bool': input = <input type="checkbox" checked={!!value} onChange={(ev) => onCommit(ev.target.checked)} />; break;
    case 'enum': input = <select value={String(value)} onChange={(ev) => onCommit(ev.target.value)}>{def.options!.map((o) => <option key={o} value={o}>{o}</option>)}</select>; break;
    case 'color': input = <ColorInput value={String(value ?? '#ffffff')} onCommit={onCommit} onPreview={onPreview} />; break;
    case 'assetMap': input = <span className="muted">{Object.keys((value as object) ?? {}).length} 项</span>; break;
    case 'assetRef': input = <AssetPicker kind={def.assetKind!} value={(value as string | null) ?? null} onCommit={onCommit} />; break;
    case 'rowRef': input = <TextInput value={(value as string) ?? ''} placeholder="null" onCommit={(v) => onCommit(v === '' ? null : v)} />; break;
    default: input = <TextInput value={String(value ?? '')} onCommit={onCommit} />;
  }
  return <div className="field" title={def.description}><label>{label}</label>{input}</div>;
}

export function NumberInput({ value, onCommit, step, axis }: { value: number; onCommit: (v: number) => void; step?: number; axis?: string }) {
  const [text, setText] = useState(fmt(value));
  useEffect(() => setText(fmt(value)), [value]);
  const commit = () => {
    const n = Number(text);
    if (text.trim() === '' || !Number.isFinite(n)) { setText(fmt(value)); return; }
    if (n !== value) onCommit(n);
  };
  return (
    <span className="num">
      {axis && <i className={'axis ' + axis}>{axis}</i>}
      <input value={text} inputMode="decimal" step={step} onChange={(ev) => setText(ev.target.value)} onBlur={commit} onKeyDown={(ev) => { if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur(); if (ev.key === 'Escape') { setText(fmt(value)); } }} />
    </span>
  );
}
const fmt = (n: number) => (typeof n === 'number' ? String(Math.round(n * 10000) / 10000) : '');

export function TextInput({ value, onCommit, placeholder }: { value: string; onCommit: (v: string) => void; placeholder?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return <input value={text} placeholder={placeholder} onChange={(ev) => setText(ev.target.value)} onBlur={() => { if (text !== value) onCommit(text); }} onKeyDown={(ev) => { if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur(); }} />;
}

/**
 * 颜色：拖动选择器时（input 事件）实时预览，不写盘；关闭选择器时（change 事件）才提交一次，进撤销历史。
 * 预览值和原值相同时撤回预览。
 */
export function ColorInput({ value, onCommit, onPreview }: { value: string; onCommit: (v: string) => void; onPreview?: (v: unknown) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [live, setLive] = useState<string | null>(null);
  const cb = useRef({ value, onCommit, onPreview });
  cb.current = { value, onCommit, onPreview };
  useEffect(() => {
    const el = ref.current!;
    const onInput = () => { setLive(el.value); cb.current.onPreview?.(el.value); };
    const onChange = () => {
      setLive(null);
      if (el.value !== cb.current.value) cb.current.onCommit(el.value);
      else cb.current.onPreview?.(undefined);
    };
    el.addEventListener('input', onInput);
    el.addEventListener('change', onChange);
    return () => { el.removeEventListener('input', onInput); el.removeEventListener('change', onChange); };
  }, []);
  useEffect(() => { if (ref.current && live === null) ref.current.value = value; }, [value, live]);
  return <span className="color"><input ref={ref} type="color" defaultValue={value} /><span className="mono">{live ?? value}</span></span>;
}

// ---------------- 撤销历史 / 日志 / 问题 ----------------
export function HistoryPanel() {
  const history = useStore((s) => s.history);
  const items = [...history].reverse();
  return (
    <div className="list">
      {items.length === 0 && <div className="empty">还没有操作</div>}
      {items.map((t) => (
        <div key={t.id} className={'row hist' + (t.undone ? ' undone' : '')}>
          <span className={'badge ' + t.source}>{t.source === 'ai' ? 'AI' : t.source === 'external' ? '外部' : '你'}</span>
          <span className="name" title={t.label}>{t.label}</span>
          <span className="muted mono">{t.id} · {t.count}</span>
          {t.undone
            ? <button onClick={() => A.redo(t.id)}>重做到此</button>
            : <button onClick={() => A.undo(t.id)}>撤销到此</button>}
        </div>
      ))}
    </div>
  );
}

export function LogsPanel() {
  const logs = useStore((s) => s.logs);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [logs]);
  return (
    <div className="list logs">
      <div className="log-tools"><button onClick={() => set({ logs: [] })}>清空</button></div>
      {logs.map((l) => (
        <div key={l.seq + l.at} className={'log ' + l.level}><span className="muted mono">{l.at.slice(11, 19)}</span> <span className="muted">[{l.source}]</span> {l.msg}</div>
      ))}
      <div ref={end} />
    </div>
  );
}

export function ProblemsPanel() {
  const problems = useStore((s) => s.problems);
  return (
    <div className="list">
      {problems.length === 0 && <div className="empty">没有问题</div>}
      {problems.map((p) => (
        <div key={p.file + p.kind} className="row problem">
          <span className="badge external">{p.kind}</span>
          <span className="name">{p.file}：{p.message}</span>
          {p.kind === 'conflict' && <>
            <button onClick={() => A.resolveConflict(p.file, 'disk')}>保留磁盘版本</button>
            <button onClick={() => A.resolveConflict(p.file, 'memory')}>保留编辑器版本</button>
          </>}
        </div>
      ))}
    </div>
  );
}