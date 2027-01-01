import { useText } from './i18n';
// 右键菜单和对话框（确认 / 输入名字）。
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { get, set, useStore, type DialogRequest, type MenuItem } from './store';

export function openMenu(e: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }, items: MenuItem[]) {
  e.preventDefault();
  e.stopPropagation();
  set({ ctxMenu: { x: e.clientX, y: e.clientY, items } });
}

// Drop actions that don't apply to this target without leaving empty menu groups.
export function availableItems(items:MenuItem[]):MenuItem[]{
  const result:MenuItem[]=[];
  let split=false;
  for(const item of items){
    if(item==='sep'){split=result.length>0;continue;}
    if(item.disabled)continue;
    if(split)result.push('sep');
    result.push(item);split=false;
  }
  return result;
}

/** 弹出对话框：确认返回 ''（或输入的文字），取消返回 null */
export function ask(req: Omit<DialogRequest, 'resolve'>): Promise<string | null> {
  return new Promise((resolve) => set({ dialog: { ...req, resolve } }));
}

export function ContextMenu() {
  const tx = useText();
  const m = useStore((s) => s.ctxMenu);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  useLayoutEffect(() => {
    if (!m || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({ x: Math.min(m.x, innerWidth - r.width - 4), y: Math.min(m.y, innerHeight - r.height - 4) });
  }, [m, tx]);
  useEffect(() => {
    if (!m) return;
    const close = (e: Event) => { if (!(e.target instanceof Node) || !ref.current?.contains(e.target)) set({ ctxMenu: null }); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); set({ ctxMenu: null }); } };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('wheel', close, true);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('pointerdown', close, true); window.removeEventListener('wheel', close, true); window.removeEventListener('blur', close); window.removeEventListener('keydown', key, true); };
  }, [m]);
  if (!m) return null;
  return (
    <div ref={ref} className="menu ctx" style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()}>
      {m.items.map((it, i) => it === 'sep'
        ? <div key={i} className="sep" />
        : <div key={i} className={'item' + (it.danger ? ' danger' : '') + (it.disabled ? ' disabled' : '')} onClick={() => { if (it.disabled) return; set({ ctxMenu: null }); it.onClick(); }}>
            <span>{tx.label(it.label)}</span>{it.hint && <span className="muted">{tx.label(it.hint)}</span>}
          </div>)}
    </div>
  );
}

export function Dialog() {
  const tx = useText();
  const d = useStore((s) => s.dialog);
  const [value, setValue] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!d) return;
    setValue(d.input ?? '');
    setTimeout(() => {
      const el = input.current;
      if (!el) return;
      el.focus();
      // 选中文件名，不选扩展名
      const v = el.value, dot = v.toLowerCase().endsWith('.material.json') ? v.length - 14 : v.lastIndexOf('.');
      el.setSelectionRange(0, dot > 0 ? dot : v.length);
    }, 0);
  }, [d]);
  if (!d) return null;
  const done = (v: string | null) => { set({ dialog: null }); d.resolve(v); };
  const ok = () => { if (d.input !== undefined && !value.trim()) return; done(d.input !== undefined ? value.trim() : ''); };
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) done(null); }}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') done(null); if (e.key === 'Enter') ok(); }}>
      <div className="dialog" tabIndex={-1} ref={(el) => { if (el && d.input === undefined) el.focus(); }}>
        <div className="dialog-title">{tx.label(d.title)}</div>
        {d.message && <div className="dialog-msg">{d.message}</div>}
        {d.details && d.details.length > 0 && <div className="dialog-details">{d.details.map((x, i) => <div key={i}>{x}</div>)}</div>}
        {d.input !== undefined && <input ref={input} className="dialog-input" value={value} onChange={(e) => setValue(e.target.value)} />}
        <div className="dialog-btns">
          <button onClick={() => done(null)}>{tx('取消')}</button>
          <button className={d.danger ? 'danger' : 'primary'} onClick={ok}>{tx.label(d.okLabel ?? '确定')}</button>
        </div>
      </div>
    </div>
  );
}

/** 有弹层时全局快捷键不响应 */
export const overlayOpen = () => !!(get().dialog || get().ctxMenu || get().viewer);
