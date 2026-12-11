import { describe, expect, it } from 'vitest';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { compose, decompose, invert, multiply } from '@aige/core';

const DEG = Math.PI / 180;
const three = (pos: number[], rot: number[], s: number[]) => new Matrix4().compose(new Vector3(...pos), new Quaternion().setFromEuler(new Euler(rot[0]! * DEG, rot[1]! * DEG, rot[2]! * DEG, 'XYZ')), new Vector3(...s));

describe('core 变换矩阵与 three 一致', () => {
  const cases = [
    [[1, 2, 3], [10, 20, 30], [1, 2, 3]],
    [[-4, 0.5, 7], [-80, 45, 170], [0.5, 0.5, 0.5]],
    [[0, 0, 0], [0, 90, 0], [2, 1, 1]],
  ] as const;
  it('compose', () => {
    for (const [p, r, s] of cases) {
      const a = compose({ pos: [...p], rot: [...r], scale: [...s] });
      three([...p], [...r], [...s]).elements.forEach((v, i) => expect(a[i]).toBeCloseTo(v, 9));
    }
  });
  it('invert、multiply、decompose 往返', () => {
    for (const [p, r, s] of cases) {
      const m = compose({ pos: [...p], rot: [...r], scale: [...s] });
      const id = multiply(m, invert(m));
      [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1].forEach((v, i) => expect(id[i]).toBeCloseTo(v, 9));
      const d = decompose(m);
      const back = compose(d);
      m.forEach((v, i) => expect(back[i]).toBeCloseTo(v, 9));
    }
  });
});
