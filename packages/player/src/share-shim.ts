// 分享版网页的适配脚本（docs/16 第 3 节）：在 player.js 之前以普通脚本加载（project_share 把它插进 index.html）。
// - 微信内置浏览器（含小程序 web-view）：地址没有指定 backend 时改用 WebGL2（微信的 WebView 没有稳定的 WebGPU）；
// - 音频解锁：记录页面创建的 AudioContext，第一次触摸 / 点击 / 按键时 resume 并播放一帧静音；微信里 WeixinJSBridgeReady 时也解锁；切回前台时恢复；
// - 微信里第一次打开时提示“点右上角 ··· 发送给朋友”（小程序 web-view 里不提示，分享由小程序负责）。
// window.__aigeShare.info() 返回当前状态（自动化测试用）。

interface ShareInfo { wechat: boolean; miniProgram: boolean; backendForced: boolean; contexts: number; unlocked: boolean; tip: boolean }

(() => {
  const w = window as unknown as Record<string, any>;
  if (w.__aigeShare) return;
  const ua = navigator.userAgent;
  const wechat = /MicroMessenger/i.test(ua);
  const miniProgram = w.__wxjs_environment === 'miniprogram' || /miniProgram/i.test(ua);
  let backendForced = false;
  if (wechat) {
    try {
      const u = new URL(location.href);
      if (!u.searchParams.has('backend')) { u.searchParams.set('backend', 'webgl2'); history.replaceState(history.state, '', u.toString()); backendForced = true; }
    } catch { /* 地址不能改时保持默认 */ }
  }

  const contexts: AudioContext[] = [];
  let unlocked = false;
  const Base = (w.AudioContext || w.webkitAudioContext) as typeof AudioContext | undefined;
  const wake = (c: AudioContext) => {
    if (c.state === 'suspended') void c.resume().catch(() => {});
    try {
      const b = c.createBuffer(1, 1, 22050);
      const s = c.createBufferSource();
      s.buffer = b; s.connect(c.destination); s.start(0);
    } catch { /* 已关闭的上下文 */ }
  };
  if (Base) {
    class Tracked extends Base {
      constructor(opts?: AudioContextOptions) { super(opts); contexts.push(this); if (unlocked) wake(this); }
    }
    w.AudioContext = Tracked;
    if (w.webkitAudioContext) w.webkitAudioContext = Tracked;
  }
  const unlock = () => {
    unlocked = true;
    for (const c of contexts) wake(c);
  };
  for (const ev of ['touchend', 'pointerdown', 'mousedown', 'keydown', 'click']) document.addEventListener(ev, unlock, { capture: true, passive: true });
  document.addEventListener('WeixinJSBridgeReady', unlock, false);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && unlocked) for (const c of contexts) if (c.state === 'suspended') void c.resume().catch(() => {}); });

  let tip = false;
  const showTip = () => {
    try { if (sessionStorage.getItem('aige.share.tip')) return; sessionStorage.setItem('aige.share.tip', '1'); } catch { /* 隐私模式 */ }
    const el = document.createElement('div');
    el.id = 'aige-share-tip';
    el.textContent = '点右上角 ··· 可以发送给朋友';
    el.setAttribute('style', 'position:fixed;top:8px;right:10px;z-index:99;background:rgba(0,0,0,.72);color:#fff;font:13px/1.4 system-ui,sans-serif;padding:6px 10px;border-radius:6px;pointer-events:auto');
    el.onclick = () => el.remove();
    document.body.appendChild(el);
    tip = true;
    setTimeout(() => el.remove(), 5000);
  };
  if (wechat && !miniProgram) {
    if (document.body) showTip();
    else document.addEventListener('DOMContentLoaded', showTip);
  }

  w.__aigeShare = { info: (): ShareInfo => ({ wechat, miniProgram, backendForced, contexts: contexts.length, unlocked, tip }), unlock };
})();
