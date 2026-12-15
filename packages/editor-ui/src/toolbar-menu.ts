import { useLayoutEffect, useRef, useState } from 'react';

/** 同一组按钮共用弹层。按 Esc 先关菜单，避免同时清掉场景选择。 */
export function useToolbarMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const group = ref.current;
    if (!open || !group) return;
    const outside = (e: Event) => { if (!group.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      group.querySelector<HTMLElement>('[aria-expanded]')?.focus();
    };
    const fit = () => {
      const menu = group.querySelector<HTMLElement>(':scope > .menu');
      if (!menu) return;
      const rect = group.getBoundingClientRect();
      menu.style.left = Math.max(6 - rect.left, Math.min(0, innerWidth - 6 - rect.left - menu.offsetWidth)) + 'px';
      menu.style.maxHeight = Math.max(60, innerHeight - rect.bottom - 10) + 'px';
    };
    fit();
    window.addEventListener('resize', fit);
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('focusin', outside, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('resize', fit);
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('focusin', outside, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [open]);
  return {open, setOpen, ref};
}
