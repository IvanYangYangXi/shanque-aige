import { useText } from './i18n';
import { useStore } from './store';
import { useLayoutEffect, useRef } from 'react';

const sizes = {left:220,right:300,bottom:250,folders:190,mobile:0};
export function Divider({panel}:{panel:keyof typeof sizes}) {
  const tx = useText();
  const ref = useRef<HTMLDivElement>(null);
  const horizontal = panel==='bottom' || panel==='mobile';
  const reverse = panel==='right' || panel==='bottom';
  const animation=useStore(s=>panel==='bottom' && s.bottomTab==='animation');
  const initial=animation?370:sizes[panel];
  const key = 'shanque.layout.' + (animation?'animation':panel);
  const target = () => (reverse ? ref.current!.nextElementSibling : ref.current!.previousElementSibling) as HTMLElement;
  const size = () => horizontal ? target().offsetHeight : target().offsetWidth;
  function apply(value:number) {
    const el=target();
    const max = horizontal ? innerHeight*.65 : panel==='folders' ? innerWidth*.55 : innerWidth*.36;
    const px = Math.round(Math.min(max,Math.max(panel==='folders'?100:140,value)));
    el.style.flexBasis = value ? px+'px' : '';
    ref.current!.setAttribute('aria-valuenow',String(size()));
  }
  useLayoutEffect(()=>{apply(Number(localStorage.getItem(key)) || initial);},[key]);
  const save = () => localStorage.setItem(key,String(size()));
  const start = useRef(0);
  const label = {left:tx('大纲宽度'),right:tx('属性宽度'),bottom:tx('底栏高度'),mobile:tx('视口高度'),folders:tx('文件夹宽度')}[panel];
  return <div ref={ref} className={'divider '+(horizontal?'horizontal':'vertical')} tabIndex={0}
    role="separator" aria-orientation={horizontal?'horizontal':'vertical'} aria-label={label}
    title={tx('拖动调整')+label+tx('，双击恢复默认')}
    onDoubleClick={()=>{localStorage.removeItem(key);apply(initial);}}
    onKeyDown={e=>{
      const delta=horizontal ? (e.key==='ArrowDown'?1:e.key==='ArrowUp'?-1:0) : (e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:0);
      if(delta){e.preventDefault();apply(size()+delta*(reverse?-10:10));save();}
    }}
    onPointerDown={e=>{
      if(e.button!==0)return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      start.current=size()-(horizontal?e.clientY:e.clientX)*(reverse?-1:1);
    }}
    onPointerMove={e=>{
      if(e.currentTarget.hasPointerCapture(e.pointerId))apply(start.current+(horizontal?e.clientY:e.clientX)*(reverse?-1:1));
    }}
    onPointerUp={e=>{
      if(e.currentTarget.hasPointerCapture(e.pointerId))apply(start.current+(horizontal?e.clientY:e.clientX)*(reverse?-1:1));
    }}
    onLostPointerCapture={save}/>;
}
