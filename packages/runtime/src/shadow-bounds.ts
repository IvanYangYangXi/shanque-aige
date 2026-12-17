import type { Box3, Matrix4 } from 'three/webgpu';

/**
 * 级联共用的投影缓存。相机与灯光的世界逆矩阵都是仿射变换：
 * 以中心投影为基准，半径为三个坐标轴上半长的绝对投影之和。
 * 与逐个变换 AABB 八角点等价，但不为每个实体、每级阴影分配临时向量。
 */
export class ShadowBounds {
  private boxes = new Float64Array(0);
  private count = 0;
  minX = 0;
  maxX = 0;
  minY = 0;
  maxY = 0;

  get size(): number { return this.count; }

  setBoxes(boxes: readonly Box3[]): void {
    if (this.boxes.length < boxes.length * 8) this.boxes = new Float64Array(boxes.length * 8);
    let i = 0;
    const a = this.boxes;
    for (const box of boxes) {
      if (box.isEmpty()) continue;
      const { min, max } = box;
      a[i] = (min.x + max.x) * 0.5;
      a[i + 1] = (min.y + max.y) * 0.5;
      a[i + 2] = (min.z + max.z) * 0.5;
      a[i + 3] = (max.x - min.x) * 0.5;
      a[i + 4] = (max.y - min.y) * 0.5;
      a[i + 5] = (max.z - min.z) * 0.5;
      i += 8;
    }
    this.count = i / 8;
  }

  /** 每帧仅投影一次相机深度，供该帧所有级联共用。 */
  updateDepth(view: Matrix4): void {
    const a = this.boxes, m = view.elements;
    const x = -m[2], y = -m[6], z = -m[10];
    const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
    for (let i = 0; i < this.count * 8; i += 8) {
      const center = a[i] * x + a[i + 1] * y + a[i + 2] * z - m[14];
      const radius = a[i + 3] * ax + a[i + 4] * ay + a[i + 5] * az;
      a[i + 6] = center - radius;
      a[i + 7] = center + radius;
    }
  }

  /** 深度区间为闭区间：位于分割面或跨级的物体在两级都可投影。 */
  project(light: Matrix4, near: number, far: number): boolean {
    const a = this.boxes, m = light.elements;
    const xx = Math.abs(m[0]), xy = Math.abs(m[4]), xz = Math.abs(m[8]);
    const yx = Math.abs(m[1]), yy = Math.abs(m[5]), yz = Math.abs(m[9]);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < this.count * 8; i += 8) {
      if (a[i + 7] < near || a[i + 6] > far) continue;
      const x = m[0] * a[i] + m[4] * a[i + 1] + m[8] * a[i + 2] + m[12];
      const y = m[1] * a[i] + m[5] * a[i + 1] + m[9] * a[i + 2] + m[13];
      const rx = xx * a[i + 3] + xy * a[i + 4] + xz * a[i + 5];
      const ry = yx * a[i + 3] + yy * a[i + 4] + yz * a[i + 5];
      minX = Math.min(minX, x - rx); maxX = Math.max(maxX, x + rx);
      minY = Math.min(minY, y - ry); maxY = Math.max(maxY, y + ry);
    }
    this.minX = minX; this.maxX = maxX; this.minY = minY; this.maxY = maxY;
    return minX <= maxX;
  }
}
