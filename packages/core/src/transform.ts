// 变换矩阵（不依赖 three，Node 和浏览器都能用）。约定和 three 一致：列主序 4×4；欧拉角单位度、顺序 XYZ（R = Rx·Ry·Rz）。
import type { Vec3 } from './schema';

export type Mat4 = number[]; // 16 个数，列主序：m[col*4+row]

export interface TRS { pos: Vec3; rot: Vec3; scale: Vec3 }

const DEG = Math.PI / 180;

export function compose(t: Partial<TRS>): Mat4 {
  const [px, py, pz] = t.pos ?? [0, 0, 0];
  const [rx, ry, rz] = (t.rot ?? [0, 0, 0]).map((d) => d * DEG) as Vec3;
  const [sx, sy, sz] = t.scale ?? [1, 1, 1];
  const a = Math.cos(rx), b = Math.sin(rx), c = Math.cos(ry), d = Math.sin(ry), e = Math.cos(rz), f = Math.sin(rz);
  const ae = a * e, af = a * f, be = b * e, bf = b * f;
  // three Matrix4.makeRotationFromEuler, order XYZ
  const r11 = c * e, r12 = -c * f, r13 = d;
  const r21 = af + be * d, r22 = ae - bf * d, r23 = -b * c;
  const r31 = bf - ae * d, r32 = be + af * d, r33 = a * c;
  return [
    r11 * sx, r21 * sx, r31 * sx, 0,
    r12 * sy, r22 * sy, r32 * sy, 0,
    r13 * sz, r23 * sz, r33 * sz, 0,
    px, py, pz, 1,
  ];
}

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const o = new Array<number>(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    o[c * 4 + r] = a[r]! * b[c * 4]! + a[4 + r]! * b[c * 4 + 1]! + a[8 + r]! * b[c * 4 + 2]! + a[12 + r]! * b[c * 4 + 3]!;
  }
  return o;
}

/** 仿射矩阵求逆 */
export function invert(m: Mat4): Mat4 {
  const [a, b, c, , d, e, f, , g, h, i, , tx, ty, tz] = m as [number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number];
  // 3×3 部分（列主序：第一列 a b c，第二列 d e f，第三列 g h i）
  const A = e * i - f * h, B = -(b * i - c * h), C = b * f - c * e;
  const det = a * A + d * B + g * C;
  if (Math.abs(det) < 1e-12) return compose({}); // 缩放为 0 时退化，返回单位矩阵
  const k = 1 / det;
  const n00 = A * k, n01 = B * k, n02 = C * k;
  const n10 = -(d * i - f * g) * k, n11 = (a * i - c * g) * k, n12 = -(a * f - c * d) * k;
  const n20 = (d * h - e * g) * k, n21 = -(a * h - b * g) * k, n22 = (a * e - b * d) * k;
  // 逆矩阵的列：col0 = (n00, n01, n02)…注意 n{行}{列} 这里按“逆矩阵的列 = 余子式的行”排列
  const inv = [n00, n01, n02, 0, n10, n11, n12, 0, n20, n21, n22, 0, 0, 0, 0, 1];
  inv[12] = -(inv[0]! * tx + inv[4]! * ty + inv[8]! * tz);
  inv[13] = -(inv[1]! * tx + inv[5]! * ty + inv[9]! * tz);
  inv[14] = -(inv[2]! * tx + inv[6]! * ty + inv[10]! * tz);
  return inv;
}

/** 分解成位置、欧拉角（度，XYZ）、缩放。有切变（父级非均匀缩放 + 旋转）时结果是近似值 */
export function decompose(m: Mat4): TRS {
  let sx = Math.hypot(m[0]!, m[1]!, m[2]!);
  const sy = Math.hypot(m[4]!, m[5]!, m[6]!), sz = Math.hypot(m[8]!, m[9]!, m[10]!);
  // 行列式为负：有镜像，记在 x 上
  const det = m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) + m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!);
  if (det < 0) sx = -sx;
  const r = (col: number, row: number, s: number) => (s === 0 ? 0 : m[col * 4 + row]! / s);
  const m11 = r(0, 0, sx), m12 = r(1, 0, sy), m13 = r(2, 0, sz);
  const m22 = r(1, 1, sy), m23 = r(2, 1, sz);
  const m32 = r(1, 2, sy), m33 = r(2, 2, sz);
  const y = Math.asin(Math.max(-1, Math.min(1, m13)));
  let x: number, z: number;
  if (Math.abs(m13) < 0.9999999) { x = Math.atan2(-m23, m33); z = Math.atan2(-m12, m11); }
  else { x = Math.atan2(m32, m22); z = 0; }
  return { pos: [m[12]!, m[13]!, m[14]!], rot: [x / DEG, y / DEG, z / DEG], scale: [sx, sy, sz] };
}

export function transformPoint(m: Mat4, p: Vec3): Vec3 {
  return [
    m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!,
    m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!,
    m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!,
  ];
}

/** 实体的世界矩阵：沿 parent 链把 Transform 乘起来（lookup 返回父 ID 和本地 Transform；最多 64 层，防环） */
export function worldMatrixOf(lookup: (id: string) => { parent: string | null; tr?: Partial<TRS> } | undefined, id: string): Mat4 | null {
  let n = lookup(id);
  if (!n) return null;
  let m = compose(n.tr ?? {});
  for (let i = 0; n.parent && i < 64; i++) {
    const p = lookup(n.parent);
    if (!p) break;
    m = multiply(compose(p.tr ?? {}), m);
    n = p;
  }
  return m;
}
