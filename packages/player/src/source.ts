// 播放器的数据来源：Core 模式（独立窗口 / 浏览器，经 WS 调试桥）和静态模式（Web 构建的 game.json）。
// 这里只放纯函数，方便单元测试；DOM 和渲染在 main.ts。
import { isMaxFps, type GameAsset } from '@aige/core';

export type PlayerMode = 'core' | 'static';

export interface PlayerQuery {
  mode: PlayerMode;
  token: string | null;
  scene: string | null;
  run: string | null;
  seed: number;
  timeScale: number;
  maxFps: number;
  forceWebGL: boolean;
  /** run_start mode=window 打开的窗口：停止运行时自己关掉 */
  windowed: boolean;
  /** 设备模拟（docs/05 第 3.2 节）：?device=iphone-15&orientation=portrait，按设备比例留黑边、叠加安全区遮罩 */
  device: string | null;
  orientation: 'portrait' | 'landscape' | null;
  /** ?touch=1：一直显示触屏控件（桌面浏览器里试手机操作） */
  touch: boolean;
}

/** 解析播放器地址参数：带 token 就是 Core 模式，否则是静态模式（Web 构建） */
export function parsePlayerQuery(search: string): PlayerQuery {
  const q = new URLSearchParams(search);
  const token = q.get('token');
  const num = (k: string, d: number) => { const v = Number(q.get(k)); return Number.isFinite(v) && q.get(k) !== null && q.get(k) !== '' ? v : d; };
  const fps = num('maxFps', 60);
  return {
    mode: token ? 'core' : 'static',
    token,
    scene: q.get('scene'),
    run: q.get('run'),
    seed: num('seed', 1),
    timeScale: num('timeScale', 1),
    maxFps: isMaxFps(fps) ? fps : 60,
    forceWebGL: q.get('backend') === 'webgl2',
    windowed: q.get('mode') === 'window',
    device: q.get('device') || null,
    orientation: q.get('orientation') === 'portrait' || q.get('orientation') === 'landscape' ? (q.get('orientation') as 'portrait' | 'landscape') : null,
    touch: q.get('touch') === '1',
  };
}

/** 当前方向和推荐方向不一致时要不要提示旋转（any 不提示；接近正方形的屏幕不提示） */
export function needsRotate(pref: string | undefined, w: number, h: number): boolean {
  if (pref !== 'landscape' && pref !== 'portrait') return false;
  if (Math.max(w, h) / Math.max(1, Math.min(w, h)) < 1.15) return false;
  return (w > h ? 'landscape' : 'portrait') !== pref;
}

/** 资产 URL：按路径分段编码，带版本参数。base 是资源根（静态模式 'project/'，Core 模式 '/project/'） */
export function assetUrlFor(base: string, a: Pick<GameAsset, 'path' | 'version'>): string {
  return base + a.path.split('/').map(encodeURIComponent).join('/') + '?v=' + encodeURIComponent(a.version);
}

/** WS 调试桥地址（和编辑器同一个 /ws，role=runtime） */
export function bridgeUrl(loc: { protocol: string; host: string }, token: string): string {
  return (loc.protocol === 'https:' ? 'wss://' : 'ws://') + loc.host + '/ws?role=runtime&token=' + encodeURIComponent(token);
}
