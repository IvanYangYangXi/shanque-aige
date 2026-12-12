import { describe, expect, it } from 'vitest';
import { assetUrlFor, bridgeUrl, parsePlayerQuery } from '@aige/player';

describe('播放器参数', () => {
  it('带 token 是 Core 模式，否则是静态模式', () => {
    const q = parsePlayerQuery('?token=abc&scene=scenes%2Fmain.scene.json&run=r_1&seed=7&timeScale=2&backend=webgl2');
    expect(q).toMatchObject({ mode: 'core', token: 'abc', scene: 'scenes/main.scene.json', run: 'r_1', seed: 7, timeScale: 2, forceWebGL: true });
    expect(parsePlayerQuery('')).toMatchObject({ mode: 'static', seed: 1, timeScale: 1, forceWebGL: false, windowed: false });
    expect(parsePlayerQuery('?token=t&mode=window').windowed).toBe(true);
  });
  it('资产地址按路径分段编码并带版本', () => {
    expect(assetUrlFor('project/', { path: 'assets/贴图 1.png', version: 'v 2' })).toBe('project/assets/%E8%B4%B4%E5%9B%BE%201.png?v=v%202');
  });
  it('调试桥地址', () => {
    expect(bridgeUrl({ protocol: 'http:', host: '127.0.0.1:5000' }, 't')).toBe('ws://127.0.0.1:5000/ws?role=runtime&token=t');
  });
});
