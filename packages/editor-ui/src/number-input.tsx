import { useText } from './i18n';
import { useLayoutEffect, useRef, useState } from 'react';
import { bounded } from './input-values';

interface Props {
  value: number;
  onCommit: (n: number) => void;
  onPreview?: (n: number | undefined) => void;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  positive?: boolean;
  axis?: string;
  label?: string;
  testId?: string;
  track?: string;
}

const fmt = (n: number) => Number.isFinite(n) ? String(n!==0 && Math.abs(n)<.000001 ? n : +n.toFixed(6)) : '';

export function NumberInput({value,onCommit,onPreview,min,max,integer,positive,step,axis,label,testId,track}: Props) {
  const tx = useText();
  const [text,setText] = useState(fmt(value));
  const editing = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<{id:number; x:number; start:number; next:number; middle:boolean; moved:boolean; width:number} | null>(null);
  useLayoutEffect(() => { if (!drag.current && !editing.current) setText(fmt(value)); }, [value]);
  const range = min !== undefined && max !== undefined && min < max;
  const increment = integer ? 1 : step ?? (range ? Math.min(.1, 10 ** Math.floor(Math.log10((max-min)/100))) : .1);
  const limits = positive ? '> 0' : range ? fmt(min)+' – '+fmt(max) : min !== undefined ? '≥ '+fmt(min) : max !== undefined ? '≤ '+fmt(max) : '';
  const adjust = (n:number) => bounded(n,min,max,integer);
  const commit = (n:number) => {
    if (positive && n <= 0) { setText(fmt(value)); return; }
    const next = adjust(n);
    setText(fmt(next));
    if (next !== value) onCommit(next);
    else onPreview?.(undefined);
  };
  const finish = (cancel:boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (!d.moved && !cancel && !d.middle) {
      input.current?.focus();
      input.current?.select();
    } else if (cancel || d.next === value) {
      setText(fmt(value));
      onPreview?.(undefined);
    } else commit(d.next);
  };
  const percent = range ? bounded((Number(text)-min)/(max-min),0,1)*100 : 0;
  const hint = range ? tx('左右拖动调整，单击输入，Shift 微调') : tx('按住鼠标中键左右拖动调整，Shift 微调');
  return <span className={'num'+(range?' bounded':'')} title={[label,limits,hint].filter(Boolean).join(' · ')}
    onPointerDown={e=>{
      const middle = e.button === 1;
      if (!middle && (e.button !== 0 || !range || document.activeElement === input.current)) return;
      e.preventDefault();
      e.stopPropagation();
      if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
      e.currentTarget.setPointerCapture(e.pointerId);
      const start = Number.isFinite(value) ? value : 0;
      drag.current = {id:e.pointerId,x:e.clientX,start,next:start,middle,moved:false,width:e.currentTarget.offsetWidth};
    }}
    onPointerMove={e=>{
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      const dx = e.clientX-d.x;
      if (!d.moved && Math.abs(dx)<3) return;
      d.moved = true;
      const fine = e.shiftKey && !integer ? .1 : 1;
      const delta = range && !d.middle ? dx*(max-min)/d.width : dx*increment/3;
      const raw = d.start + Math.round(delta/increment)*increment*fine;
      const n = adjust(+raw.toPrecision(12));
      if (n===d.next || (positive && n<=0)) return;
      d.next = n;
      setText(fmt(n));
      onPreview?.(n);
    }}
    onPointerUp={e=>{if (drag.current?.id===e.pointerId) finish(false);}}
    onPointerCancel={()=>finish(true)} onLostPointerCapture={()=>finish(true)}
    onAuxClick={e=>{if(e.button===1)e.preventDefault();}}>
    {axis && <i className={'axis '+axis}>{axis}</i>}
    <span className="num-line">
      {range && <span className="num-fill" style={{width:percent+'%'}}/>}
      {track && <span className="num-track" style={{background:track}}/>}
      <input ref={input} type="number" data-testid={testId} aria-label={label ?? axis} value={text} min={min} max={max}
        step={increment} inputMode="decimal" onChange={e=>{ editing.current=true; setText(e.target.value); }}
        onBlur={()=>{
          editing.current=false;
          if (drag.current || text === fmt(value)) return;
          if (!text.trim() || !Number.isFinite(+text)) setText(fmt(value));
          else commit(+text);
        }}
        onKeyDown={e=>{
          if (e.key==='Enter') { e.preventDefault(); e.currentTarget.blur(); }
          if (e.key==='Escape') { e.stopPropagation(); editing.current=false; finish(true); setText(fmt(value)); }
        }}/>
      {limits && <small>{limits}</small>}
    </span>
  </span>;
}
