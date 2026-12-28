import { describe, expect, it } from 'vitest';
import { bounded, fromHSV, toHSV } from '../src/input-values';

describe('numeric and HSV inputs', () => {
  it('honors either endpoint without imposing a second limit', () => {
    expect(bounded(-1, 0)).toBe(0);
    expect(bounded(3, undefined, 1)).toBe(1);
    expect(bounded(-42, undefined, 1)).toBe(-42);
    expect(bounded(1.65, 0, 10, true)).toBe(2);
    expect(bounded(.337, 0, 1)).toBe(.337);
  });
  it('uses degrees and percentages, with red at both hue endpoints', () => {
    expect(fromHSV([360,100,100])).toBe('#ff0000');
    expect(fromHSV([120,100,100])).toBe('#00ff00');
    expect(fromHSV([240,100,100])).toBe('#0000ff');
    expect(fromHSV([215,0,50])).toBe('#808080');
    expect(fromHSV([75,88,0])).toBe('#000000');
  });
  it('round trips full precision sRGB colors', () => {
    for (const color of ['#000000','#ffffff','#808080','#123456','#d19865','#f812cd','#0efafe']) {
      expect(fromHSV(toHSV(color))).toBe(color);
    }
  });
});
