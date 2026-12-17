import { describe, expect, it } from 'vitest';
import { Box3, Euler, Matrix4, Vector3 } from 'three/webgpu';
import { ShadowBounds } from '../src/shadow-bounds';

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

describe('级联投影范围', () => {
  it('旋转、偏移、跨级与极扁的投影盒均与八角点法一致', () => {
    const boxes = Array.from({ length: 64 }, (_, i) => {
      const min = v(i % 9 - 4, i % 7 - 2, -i * 1.43);
      return new Box3(min, min.clone().add(v(i % 3, i % 5, i % 2 ? 0.0001 : 9)));
    });
    const bounds = new ShadowBounds();
    bounds.setBoxes(boxes);
    for (let i = 0; i < 8; i++) {
      const view = new Matrix4().makeRotationFromEuler(new Euler(i * 0.045, i * 0.073, -0.23)).setPosition(-3, 2, -8);
      const light = new Matrix4().makeRotationFromEuler(new Euler(-0.5, i * 0.61, 1.1)).setPosition(4, 3, 1);
      bounds.updateDepth(view);
      for (const [near, far] of [[0, 8], [8, 29], [29, 80], [80, 100], [180, 240]]) {
        const reference = new Box3();
        for (const box of boxes) {
          const depth = box.clone().applyMatrix4(view);
          if (-depth.min.z >= near && -depth.max.z <= far) reference.union(box.clone().applyMatrix4(light));
        }
        expect(bounds.project(light, near, far)).toBe(!reference.isEmpty());
        if (reference.isEmpty()) continue;
        expect(bounds.minX).toBeCloseTo(reference.min.x, 9);
        expect(bounds.maxX).toBeCloseTo(reference.max.x, 9);
        expect(bounds.minY).toBeCloseTo(reference.min.y, 9);
        expect(bounds.maxY).toBeCloseTo(reference.max.y, 9);
      }
    }
  });

  it('恰好在分割面的物体进入两级；刷新后不会残留旧物体，也不引用调用方盒子', () => {
    const bounds = new ShadowBounds(), identity = new Matrix4();
    const point = new Box3(v(7, 5, -9), v(7, 5, -9));
    bounds.setBoxes([new Box3(), point]);
    point.translate(v(400, 0, 0));
    bounds.updateDepth(identity);
    expect(bounds.size).toBe(1);
    expect(bounds.project(identity, 0, 9)).toBe(true);
    expect(bounds.project(identity, 9, 10)).toBe(true);
    expect(bounds.minX).toBe(7);
    bounds.setBoxes([]);
    expect(bounds.project(identity, 0, 10)).toBe(false);
  });
});
