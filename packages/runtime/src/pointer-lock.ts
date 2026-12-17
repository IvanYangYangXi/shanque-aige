import type { InputState } from '@aige/core';

/** 一个场景一个绑定。锁定意图仅在变化时提交；Esc、失焦或被拒后等待视口内的手势。 */
export function bindPointerLock(target: HTMLElement, input: InputState, playing: () => boolean): () => void {
  if (typeof target.requestPointerLock !== 'function') return () => {};
  const doc = target.ownerDocument;
  const win = doc.defaultView!;
  let wanted = false, owned = false, pending = false, suspended = false, disposed = false;
  let releasing = false;
  const canLock = () => wanted && !disposed && !suspended && !input.injecting && !doc.hidden && playing();
  const center = () => {
    const { width, height } = target.getBoundingClientRect();
    input.setPointer(width / 2, height / 2, width, height);
  };
  const release = () => {
    if (!owned) return;
    owned = false;
    input.reportPointerLock(false);
    if (doc.pointerLockElement === target) { releasing = true; doc.exitPointerLock(); }
  };
  const suspend = () => {
    if (!wanted && !pending && !owned) return;
    suspended = true;
    release();
  };
  const visibility = () => { if (doc.hidden) suspend(); };
  const offRequest = () => {
    doc.removeEventListener('pointerlockchange', changed);
    doc.removeEventListener('pointerlockerror', failed);
  };
  const failed = () => {
    pending = false;
    if (disposed) offRequest();
  };
  const changed = () => {
    if (releasing && doc.pointerLockElement !== target) {
      releasing = false;
      // Alt 快速点按：解锁完成前已经收到新的锁定意图。
      if (wanted && !suspended) acquire();
      return;
    }
    if (doc.pointerLockElement === target && pending) {
      pending = false;
      owned = true;
      // Alt、失焦或场景销毁可能发生在浏览器响应请求之前。
      if (canLock()) { input.reportPointerLock(true); center(); }
      else release();
      if (disposed) offRequest();
    } else if (doc.pointerLockElement !== target && owned) {
      // 玩家按 Esc 退出，或锁转给了其它元素。不主动重试、不解除别人的锁。
      suspend();
    }
  };
  const acquire = () => {
    if (!canLock() || pending || owned || releasing || doc.pointerLockElement || !doc.hasFocus()) return;
    pending = true;
    try {
      // 老版浏览器只发事件；新版被拒时还会返回 rejected Promise。
      target.requestPointerLock()?.catch(failed);
    } catch { failed(); }
  };
  const resume = (e: PointerEvent) => {
    if (!wanted || owned || input.injecting || !playing() || e.button !== 0 || (e.pointerType && e.pointerType !== 'mouse')) return;
    suspended = false;
    acquire();
    // 仅用来重新获取鼠标的点击不可同时触发 Mouse0 动作。
    e.stopImmediatePropagation();
  };
  const move = (e: MouseEvent) => {
    if (owned && doc.pointerLockElement === target && canLock()) input.addPointerDelta(e.movementX, e.movementY);
  };
  const resize = () => { if (owned) center(); };
  doc.addEventListener('pointerlockchange', changed);
  doc.addEventListener('pointerlockerror', failed);
  doc.addEventListener('visibilitychange', visibility);
  doc.addEventListener('mousemove', move);
  win.addEventListener('blur', suspend);
  win.addEventListener('resize', resize);
  target.addEventListener('pointerdown', resume, true);
  input.bindPointerLock((on) => {
    wanted = on;
    if (on) acquire(); else release();
  });
  return () => {
    disposed = true;
    input.bindPointerLock(null);
    release();
    // 等待未决请求的最后一次回调，防止旧场景销毁后才获得锁。
    if (!pending) offRequest();
    doc.removeEventListener('visibilitychange', visibility);
    doc.removeEventListener('mousemove', move);
    win.removeEventListener('blur', suspend);
    win.removeEventListener('resize', resize);
    target.removeEventListener('pointerdown', resume, true);
  };
}
