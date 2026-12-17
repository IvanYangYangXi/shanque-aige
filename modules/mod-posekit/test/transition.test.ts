import { describe, expect, it } from 'vitest';
import { blendPhase, sampleTransition, smoothWeight, yawOffset } from '../src/index';

describe('PoseKit', () => {
  it('captures once, holds simulation time and finishes on the incoming pose', () => {
    const initial = sampleTransition(null, 'rest', 0, .1);
    expect(initial).toMatchObject({ capture: false, weight: 1 });
    const a = sampleTransition(initial, 'walk', .05, .125);
    expect(a).toMatchObject({ capture: true, weight: 0 });
    const b = sampleTransition(a, 'walk', .1125, .3);
    expect(b).toMatchObject({ capture: false, weight: .5 });
    expect(sampleTransition(b, 'walk', b.at, .3)).toEqual(b);
    expect(sampleTransition(b, 'walk', .18, .3)).toMatchObject({ weight: 1, duration: 0 });
  });
  it('restarts from the visible sample on interruption, including responsive poses', () => {
    const a = sampleTransition(null, 0, 1, .1);
    const b = sampleTransition(a, 1, 1.01, .1, { lead: .25 });
    expect(b.weight).toBeCloseTo(.15625);
    expect(sampleTransition(b, 2, b.at, .1)).toMatchObject({ weight: 0, capture: true });
    expect(sampleTransition(b, 3, b.at, 0)).toMatchObject({ weight: 1, capture: false });
  });
  it('invalidates history on seeks and discontinuities even when the key is unchanged', () => {
    const a = sampleTransition(null, 0, 0, .1);
    const b = sampleTransition(a, 1, .1, 1);
    for (const frame of [sampleTransition(b, 1, .05, .1), sampleTransition(b, 1, .3, 1),
      sampleTransition(b, 1, .11, .1, { cut: true })])
      expect(frame).toMatchObject({ weight: 1, duration: 0, capture: false });
  });
  it('uses the short way across the seam and clamps both ends', () => {
    expect(yawOffset(Math.PI - .1, -Math.PI + .1)).toBeCloseTo(-.2);
    expect(blendPhase(-1, 0, 1)).toBe(0);
    expect(smoothWeight(1.1)).toBe(1);
  });
  it('rejects invalid times, phases and headings', () => {
    for (const test of [() => sampleTransition(null, 0, NaN, 1),
      () => sampleTransition(null, 0, 0, -1), () => sampleTransition(null, 0, 1, 1, { lead: 1.1 }),
      () => blendPhase(1, 1, Infinity), () => yawOffset(0, NaN), () => smoothWeight(NaN)])
      expect(test).toThrow(RangeError);
  });
});
