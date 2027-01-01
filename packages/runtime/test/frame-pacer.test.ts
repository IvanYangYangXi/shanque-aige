import { describe, expect, it } from 'vitest';
import { World } from '@aige/core';
import { FramePacer } from '../src/frame-pacer';

describe('渲染帧率上限', () => {
  it.each([[144, 60], [120, 30], [240, 144], [144, 0], [60, 120], [165, 120], [60, 60]])(
    '设备 %i Hz，上限 %i FPS', (hz, cap) => {
      const p = new FramePacer();
      const w = new World();
      expect(w.maxFps).toBe(60);
      w.maxFps = cap;
      let draws = 0;
      for (let i = 0; i < hz * 10; i++) {
        w.frame(1 / hz);
        if (p.due(Math.round(i * 10000 / hz) / 10, w.maxFps)) draws++;
      }
      expect(draws).toBe(Math.min(hz, cap || hz) * 10);
      expect(Math.abs(w.time.fixedFrame - 600)).toBeLessThanOrEqual(1);
    });
  it('限帧切换立即生效，恢复前台不补画旧帧', () => {
    const p = new FramePacer();
    expect([p.due(0, 30), p.due(8, 30), p.due(16, 144), p.due(17, 0)]).toEqual([true, false, true, true]);
    expect([p.due(20, 30), p.due(6000, 30), p.due(6001, 30)]).toEqual([true, true, false]);
  });
  it('无效值保留原设置', () => {
    const w = new World();
    for (const n of [-1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => { w.maxFps = n; }).toThrow(RangeError);
    }
    expect(w.maxFps).toBe(60);
  });
});
