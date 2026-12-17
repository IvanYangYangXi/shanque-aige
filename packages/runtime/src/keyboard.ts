// 键盘鼠标 → 输入动作（docs/04 第 13.2.6 节）：只有运行中、游戏视口获得焦点时才接收键盘。
import type { InputState } from '@aige/core';

/** 把 DOM 事件接到 InputState；返回解除绑定的函数 */
export function bindKeyboard(target: HTMLElement, input: () => InputState | null, focused: () => boolean): () => void {
  const down = (e: KeyboardEvent) => {
    const inp = input();
    if (!inp || !focused() || e.repeat) return;
    if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.matches('input,textarea,select'))) return;
    inp.keyDown(e.code);
    if (/^(Arrow|Space|Tab)/.test(e.code)) e.preventDefault();
  };
  const up = (e: KeyboardEvent) => { input()?.keyUp(e.code); };
  const mdown = (e: PointerEvent) => { input()?.keyDown('Mouse' + e.button); };
  const mup = (e: PointerEvent) => { input()?.keyUp('Mouse' + e.button); };
  const blur = () => { input()?.releaseAll(); };
  // 鼠标位置（input.pointer / pointerRay / pointerGround）：相对游戏视口左上角的 CSS 像素
  const pmove = (e: PointerEvent) => { const r = target.getBoundingClientRect(); input()?.setPointer(e.clientX - r.left, e.clientY - r.top, r.width, r.height); };
  const pleave = () => { input()?.clearPointer(); };
  window.addEventListener('keydown', down, true);
  window.addEventListener('keyup', up, true);
  target.addEventListener('pointerdown', mdown);
  target.addEventListener('pointerdown', pmove);
  target.addEventListener('pointermove', pmove);
  target.addEventListener('pointerleave', pleave);
  window.addEventListener('pointerup', mup);
  window.addEventListener('blur', blur);
  return () => {
    target.removeEventListener('pointerdown', pmove);
    target.removeEventListener('pointermove', pmove);
    target.removeEventListener('pointerleave', pleave);
    window.removeEventListener('keydown', down, true);
    window.removeEventListener('keyup', up, true);
    target.removeEventListener('pointerdown', mdown);
    window.removeEventListener('pointerup', mup);
    window.removeEventListener('blur', blur);
  };
}