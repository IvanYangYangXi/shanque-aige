import { describe, expect, it } from 'vitest';
import { assetUrlFor, bridgeUrl, parsePlayerQuery } from '@aige/player';

describe('播放器参数', () => {
  it('默认 60，允许高刷或不限帧', () => {
    expect(['', '144', '0', '-1', '0.5', 'NaN'].map(v => parsePlayerQuery('?maxFps=' + v).maxFps))
      .toEqual([60, 144, 0, 60, 60, 60]);
  });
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
describe('手机网页（mobile 车道）', () => {
  it('设备模拟参数和旋转提示', async () => {
    const { parsePlayerQuery, needsRotate } = await import('../src/source');
    const q = parsePlayerQuery('?device=iphone-15&orientation=portrait&touch=1');
    expect([q.device, q.orientation, q.touch]).toEqual(['iphone-15', 'portrait', true]);
    expect(parsePlayerQuery('').device).toBeNull();
    expect(needsRotate('landscape', 390, 844)).toBe(true);
    expect(needsRotate('landscape', 844, 390)).toBe(false);
    expect(needsRotate('portrait', 844, 390)).toBe(true);
    expect(needsRotate('any', 390, 844)).toBe(false);
    expect(needsRotate('landscape', 1000, 950)).toBe(false);
  });
});
