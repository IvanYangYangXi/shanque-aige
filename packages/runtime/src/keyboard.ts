// 键盘鼠标 → 输入动作（docs/04 第 13.2.6 节）：只有运行中、游戏视口获得焦点时才接收键盘。
import type { InputState } from '@aige/core';

/** 把 DOM 事件接到 InputState；返回解除绑定的函数 */
export function bindKeyboard(target: HTMLElement, input: () => InputState | null, focused: () => boolean): () => void {
  const down = (e: KeyboardEvent) => {
    const inp = input();
    if (!inp || !focused() || e.repeat) return;
    inp.keyDown(e.code);
    if (/^(Arrow|Space|Tab)/.test(e.code)) e.preventDefault();
  };
  const up = (e: KeyboardEvent) => { input()?.keyUp(e.code); };
  const mdown = (e: PointerEvent) => { input()?.keyDown('Mouse' + e.button); };
  const mup = (e: PointerEvent) => { input()?.keyUp('Mouse' + e.button); };
  const blur = () => { input()?.releaseAll(); };
  window.addEventListener('keydown', down, true);
  window.addEventListener('keyup', up, true);
  target.addEventListener('pointerdown', mdown);
  window.addEventListener('pointerup', mup);
  window.addEventListener('blur', blur);
  return () => {
    window.removeEventListener('keydown', down, true);
    window.removeEventListener('keyup', up, true);
    target.removeEventListener('pointerdown', mdown);
    window.removeEventListener('pointerup', mup);
    window.removeEventListener('blur', blur);
  };
}
