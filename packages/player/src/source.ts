// 播放器的数据来源：Core 模式（独立窗口 / 浏览器，经 WS 调试桥）和静态模式（Web 构建的 game.json）。
// 这里只放纯函数，方便单元测试；DOM 和渲染在 main.ts。
import type { GameAsset } from '@aige/core';

export type PlayerMode = 'core' | 'static';

export interface PlayerQuery {
  mode: PlayerMode;
  token: string | null;
  scene: string | null;
  run: string | null;
  seed: number;
  timeScale: number;
  forceWebGL: boolean;
  /** run_start mode=window 打开的窗口：停止运行时自己关掉 */
  windowed: boolean;
}

/** 解析播放器地址参数：带 token 就是 Core 模式，否则是静态模式（Web 构建） */
export function parsePlayerQuery(search: string): PlayerQuery {
  const q = new URLSearchParams(search);
  const token = q.get('token');
  const num = (k: string, d: number) => { const v = Number(q.get(k)); return Number.isFinite(v) && q.get(k) !== null && q.get(k) !== '' ? v : d; };
  return {
    mode: token ? 'core' : 'static',
    token,
    scene: q.get('scene'),
    run: q.get('run'),
    seed: num('seed', 1),
    timeScale: num('timeScale', 1),
    forceWebGL: q.get('backend') === 'webgl2',
    windowed: q.get('mode') === 'window',
  };
}

/** 资产 URL：按路径分段编码，带版本参数。base 是资源根（静态模式 'project/'，Core 模式 '/project/'） */
export function assetUrlFor(base: string, a: Pick<GameAsset, 'path' | 'version'>): string {
  return base + a.path.split('/').map(encodeURIComponent).join('/') + '?v=' + encodeURIComponent(a.version);
}

/** WS 调试桥地址（和编辑器同一个 /ws，role=runtime） */
export function bridgeUrl(loc: { protocol: string; host: string }, token: string): string {
  return (loc.protocol === 'https:' ? 'wss://' : 'ws://') + loc.host + '/ws?role=runtime&token=' + encodeURIComponent(token);
}
