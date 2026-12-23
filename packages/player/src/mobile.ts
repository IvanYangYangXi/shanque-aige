// 播放器的手机网页适配（docs/04 第 12.2 节）：全屏按钮、横竖屏提示、禁止双击缩放和长按菜单、页面后台时暂停、
// 设备模拟（?device=，桌面浏览器里按手机比例看）。触屏控件在运行时（PlayRuntime.touch），这里只管页面层面的事。
import { deviceView, type DeviceView } from '@aige/core';
import { isTouchDevice, layoutDeviceStage, type PlayRuntime } from '@aige/runtime';
import { needsRotate, type PlayerQuery } from './source';

export interface MobileHooks {
  stage: HTMLElement;
  mask: HTMLCanvasElement;
  runtime: () => PlayRuntime | null;
  /** 推荐方向（game.json 的 orientation） */
  orientation: () => string | undefined;
  /** Web 构建（静态模式）才在后台时暂停；Core 模式由 Core / agent 控制 */
  pauseInBackground: boolean;
  log: (msg: string) => void;
}

export interface MobileState { device: DeviceView | null; rotateHint: boolean; fullscreenButton: boolean; backgroundPaused: boolean }

export function installMobile(q: PlayerQuery, h: MobileHooks): { state(): MobileState; dpr(): number; layout(): void } {
  const dv = q.device ? deviceView(q.device, q.orientation ?? undefined) : null;
  if (q.device && !dv && q.device !== 'free') h.log('没有这个设备：' + q.device + '，按铺满显示');
  if (dv) document.body.classList.add('device-sim');

  // 页面手势：双击缩放、双指缩放（iOS 的 gesturestart）、长按菜单
  let lastTouchEnd = 0;
  document.addEventListener('touchend', (e) => { const now = Date.now(); if (now - lastTouchEnd < 300 && e.cancelable && !(e.target instanceof Element && e.target.closest('.aui-screen, button'))) e.preventDefault(); lastTouchEnd = now; }, { passive: false });
  document.addEventListener('dblclick', (e) => e.preventDefault());
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('contextmenu', (e) => e.preventDefault());

  // 布局：设备模拟时按设备比例居中；否则铺满（100dvh）
  const layout = () => {
    layoutDeviceStage(h.stage, h.mask, dv, { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight }, { mask: true, safeLines: false });
    checkRotate();
  };

  // 全屏按钮：触屏设备上显示（iPhone 的 Safari 不支持元素全屏，不显示）；进全屏后尝试锁定推荐方向
  const fs = document.getElementById('fs') as HTMLButtonElement | null;
  const canFs = !!document.fullscreenEnabled && !dv;
  const showFs = () => { if (fs) fs.style.display = canFs && (isTouchDevice() || q.touch) && !document.fullscreenElement ? 'block' : 'none'; };
  fs?.addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      const pref = h.orientation();
      const so = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
      if ((pref === 'landscape' || pref === 'portrait') && so?.lock) await so.lock(pref).catch(() => {});
    } catch (err) { h.log('进入全屏失败：' + (err as Error).message); }
  });
  document.addEventListener('fullscreenchange', () => { showFs(); layout(); });

  // 横竖屏提示：推荐横屏的游戏在竖着的手机上提示旋转（点“继续”可以不转；转过来后提示自动消失）
  const rotate = document.getElementById('rotate') as HTMLElement | null;
  const msg = document.getElementById('rotate-msg');
  let dismissed = false, hint = false;
  document.getElementById('rotate-ok')?.addEventListener('click', () => { dismissed = true; checkRotate(); });
  function checkRotate(): void {
    const pref = h.orientation();
    const w = dv ? dv.width : window.innerWidth, hh = dv ? dv.height : window.innerHeight;
    const relevant = !!dv || isTouchDevice() || q.touch;
    const need = relevant && needsRotate(pref, w, hh);
    if (!need) dismissed = false;
    hint = need && !dismissed;
    if (rotate) rotate.style.display = hint ? 'flex' : 'none';
    if (msg) msg.textContent = pref === 'portrait' ? '请把手机竖过来玩' : '请把手机横过来玩';
  }

  // 页面切到后台：暂停游戏和音频，回来继续（只暂停我们自己暂停的）
  let bgPaused = false;
  document.addEventListener('visibilitychange', () => {
    const rt = h.runtime();
    if (!rt || !h.pauseInBackground) return;
    if (document.visibilityState === 'hidden') {
      rt.audio.setBackground(true);
      if (!rt.paused) { rt.pause(true); bgPaused = true; }
    } else {
      rt.audio.setBackground(false);
      if (bgPaused) { rt.pause(false); bgPaused = false; }
    }
  });

  window.addEventListener('resize', layout);
  window.addEventListener('orientationchange', () => setTimeout(layout, 50));
  layout();
  showFs();
  return {
    state: () => ({ device: dv, rotateHint: hint, fullscreenButton: !!fs && fs.style.display === 'block', backgroundPaused: bgPaused }),
    /** 设备模拟时按设备 DPR；否则用真机的（运行时再受档位 DPR 上限约束） */
    dpr: () => dv?.dpr ?? (globalThis.devicePixelRatio || 1),
    layout,
  };
}