import { useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';

type View = { scale: number; x: number; y: number };
const clamp = (v: number, limit: number) => Math.max(-limit, Math.min(limit, v));

/** Offsets are in host pixels relative to the centered device frame. */
export function zoomAt(view: View, scale: number, x: number, y: number): View {
  const ratio = scale / view.scale;
  return { scale, x: x + (view.x - x) * ratio, y: y + (view.y - y) * ratio };
}

export function useUiNavigation(host: RefObject<HTMLDivElement | null>, box: {w:number; h:number},
  width: number, height: number, preset: string, dragging: RefObject<unknown>) {
  const fit = Math.max(.001, Math.min((box.w - 40) / width, (box.h - 40) / height));
  const min = Math.min(.1, fit), max = Math.max(4, fit);
  const [manual, setManual] = useState<View | null>(null);
  const pan = useRef<{id:number; x:number; y:number} | null>(null);
  const space = useRef(false);
  const center = { scale: fit, x: 0, y: 0 };
  const constrain = (v: View): View => ({
    scale: v.scale,
    x: clamp(v.x, Math.max(0, (box.w + width * v.scale) / 2 - Math.min(48, width * v.scale))),
    y: clamp(v.y, Math.max(0, (box.h + height * v.scale) / 2 - Math.min(48, height * v.scale))),
  });
  const view = manual ? constrain(manual) : center;
  const reset = () => setManual(null);
  const change = (factor: number, x = 0, y = 0) => {
    if (dragging.current || pan.current) return;
    setManual(old => {
      const v = old ? constrain(old) : center;
      const scale = Math.min(max, Math.max(min, v.scale * factor));
      return constrain(zoomAt(v, scale, x, y));
    });
  };
  useLayoutEffect(reset, [preset]);
  useLayoutEffect(() => {
    const el = host.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (!e.deltaY) return;
      const r = el.getBoundingClientRect();
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? r.height : 1);
      change(Math.exp(-clamp(delta, 240) * .002), e.clientX - r.left - r.width/2, e.clientY - r.top - r.height/2);
    };
    el.addEventListener('wheel', wheel, {passive:false});
    return () => el.removeEventListener('wheel', wheel);
  }, [box.w, box.h, width, height, fit]);
  useLayoutEffect(() => {
    const el = host.current!;
    const key = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.type === 'keydown') {
        if (!el.matches(':hover') && document.activeElement !== el) return;
        if (e.target instanceof HTMLElement && (e.target.matches('input,textarea,select') || e.target.isContentEditable)) return;
        e.preventDefault();
        space.current = true;
      } else space.current = false;
      el.classList.toggle('hand', space.current);
    };
    const clear = () => {
      pan.current = null;
      space.current = false;
      el.classList.remove('hand','panning');
    };
    window.addEventListener('keydown',key);
    window.addEventListener('keyup',key);
    window.addEventListener('blur',clear);
    return () => {
      window.removeEventListener('keydown',key);
      window.removeEventListener('keyup',key);
      window.removeEventListener('blur',clear);
    };
  }, [host]);
  const begin = (e: PointerEvent) => {
    if (pan.current) return true;
    if (dragging.current || !(e.button === 1 || (space.current && e.button === 0))) return false;
    e.preventDefault();
    const el = host.current!;
    el.focus({preventScroll:true});
    el.setPointerCapture(e.pointerId);
    el.classList.add('panning');
    pan.current = {id:e.pointerId, x:e.clientX-view.x, y:e.clientY-view.y};
    return true;
  };
  const move = (e: PointerEvent) => {
    const p = pan.current;
    if (!p) return false;
    if (e.pointerId === p.id) setManual(constrain({scale:view.scale, x:e.clientX-p.x, y:e.clientY-p.y}));
    return true;
  };
  const end = (e: PointerEvent) => {
    if (!pan.current) return false;
    if (e.pointerId === pan.current.id) {
      pan.current = null;
      host.current?.classList.remove('panning');
    }
    return true;
  };
  return { ...view, fit, min, max, begin, move, end, change, reset, actual: () => setManual({scale:1,x:0,y:0}) };
}
