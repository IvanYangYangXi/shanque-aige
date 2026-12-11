import { Euler, MathUtils, Quaternion } from 'three';
import type { Vec3 } from '@aige/core';

const e = new Euler();
const q = new Quaternion();

/** 欧拉角（度，XYZ）→ 四元数 [x, y, z, w] */
export function eulerDegToQuat(rot: Vec3): [number, number, number, number] {
  e.set(rot[0] * MathUtils.DEG2RAD, rot[1] * MathUtils.DEG2RAD, rot[2] * MathUtils.DEG2RAD, 'XYZ');
  q.setFromEuler(e);
  return [q.x, q.y, q.z, q.w];
}

/** 四元数 → 欧拉角（度，XYZ） */
export function quatToEulerDeg(x: number, y: number, z: number, w: number): Vec3 {
  q.set(x, y, z, w);
  e.setFromQuaternion(q, 'XYZ');
  return [e.x * MathUtils.RAD2DEG, e.y * MathUtils.RAD2DEG, e.z * MathUtils.RAD2DEG];
}
