// 键盘鼠标 → 输入动作（docs/04 第 13.2.6 节）：只有运行中、游戏视口获得焦点时才接收键盘。
import type { InputState } from '@aige/core';

/** 把 DOM 事件接到 InputState；返回解除绑定的函数 */
export function bindKeyboard(target: HTMLElement, input: () => InputState | null, focused: () => boolean): () => void {
  const down = (e: KeyboardEvent) => {
    const inp = input();
    if (!inp || !focused() || e.repeat) return;
    if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.matches('input,textarea,select'))) return;
    inp.keyDown(e.code);
    if (/^(Arrow|Space|Tab)/.test(e.code) || (/^Alt(Left|Right)$/.test(e.code) && Object.values(inp.getConfig().actions).some(a => a.keys.includes(e.code)))) e.preventDefault();
  };
  const up = (e: KeyboardEvent) => { input()?.keyUp(e.code); };
  const mdown = (e: PointerEvent) => { input()?.keyDown('Mouse' + e.button); };
  // Only the first down and final up are pointerdown/up. The intervening
  // mouse chords arrive as pointermove(button, buttons), including outside
  // the viewport. Only accept new presses inside, but always accept releases.
  const masks = [1, 4, 2, 8, 16];
  const mup = (e: PointerEvent) => {
    const inp = input();
    if (!inp) return;
    inp.keyUp('Mouse' + e.button);
    if (e.buttons === 0) for (let i = 0; i < masks.length; i++) inp.keyUp('Mouse' + i);
  };
  const chord = (e: PointerEvent) => {
    const mask = masks[e.button];
    if (!mask || e.buttons == null) return;
    if (!(e.buttons & mask)) input()?.keyUp('Mouse' + e.button);
    else if (e.composedPath().includes(target)) mdown(e);
  };
  // InputCancel is an opt-in, one-step edge. Consumers can distinguish
  // forced releases from intentional releases (e.g. release-to-cast).
  const cancel = (e: Event) => {
    const inp = input();
    if (!inp) return;
    if (e.type === 'pointercancel') {
      for (let i = 0; i < 5; i++) inp.keyUp('Mouse' + i);
    } else inp.releaseAll();
    inp.keyDown('InputCancel');
    inp.keyUp('InputCancel');
  };
  const visibility = (e: Event) => { if (document.hidden) cancel(e); };
  // 鼠标位置（input.pointer / pointerRay / pointerGround）：相对游戏视口左上角的 CSS 像素
  const pmove = (e: PointerEvent) => { const r = target.getBoundingClientRect(); input()?.setPointer(e.clientX - r.left, e.clientY - r.top, r.width, r.height); };
  const pleave = () => { input()?.clearPointer(); };
  window.addEventListener('keydown', down, { capture: true });
  window.addEventListener('keyup', up, { capture: true });
  target.addEventListener('pointerdown', mdown);
  target.addEventListener('pointerdown', pmove);
  target.addEventListener('pointermove', pmove);
  target.addEventListener('pointerleave', pleave);
  window.addEventListener('pointermove', chord, { capture: true });
  window.addEventListener('pointerup', mup);
  target.addEventListener('pointercancel', cancel);
  window.addEventListener('blur', cancel);
  document.addEventListener('visibilitychange', visibility);
  return () => {
    target.removeEventListener('pointerdown', pmove);
    target.removeEventListener('pointermove', pmove);
    target.removeEventListener('pointerleave', pleave);
    window.removeEventListener('keydown', down, { capture: true });
    window.removeEventListener('keyup', up, { capture: true });
    target.removeEventListener('pointerdown', mdown);
    window.removeEventListener('pointermove', chord, { capture: true });
    window.removeEventListener('pointerup', mup);
    target.removeEventListener('pointercancel', cancel);
    window.removeEventListener('blur', cancel);
    document.removeEventListener('visibilitychange', visibility);
  };
}
