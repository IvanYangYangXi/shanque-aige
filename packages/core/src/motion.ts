import type { Vec3 } from './schema';

export interface MotionKey {
  t: number; // normalized time
  x: number; y: number; z: number;
  rx: number; ry: number; rz: number;
  scale: number; alpha: number;
}
export interface Motion {
  duration: number;
  mode: 'once' | 'loop' | 'pingpong';
  ease: 'linear' | 'smooth';
  keys: MotionKey[];
}
export const restKey: MotionKey = { t: 0, x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, scale: 1, alpha: 1 };

export function validMotion(value: unknown): value is Motion {
  const m = value as Motion;
  return !!m && Number.isFinite(m.duration) && m.duration >= .05 && m.duration <= 600 &&
    ['once','loop','pingpong'].includes(m.mode) && ['linear','smooth'].includes(m.ease) &&
    Array.isArray(m.keys) && m.keys.length >= 2 && m.keys.length <= 256 &&
    m.keys[0]?.t === 0 && m.keys.at(-1)?.t === 1 &&
    m.keys.every((k,i) => k && Object.keys(restKey).every(p => Number.isFinite(k[p as keyof MotionKey])) &&
      k.scale >= 0 && k.alpha >= 0 && k.alpha <= 1 && (!i || k.t > m.keys[i-1]!.t));
}
export function decodeMotion(raw: string): Motion | null {
  try { const m: unknown = JSON.parse(raw); return validMotion(m) ? m : null; }
  catch { return null; }
}

export function motionTime(m: Motion, seconds: number) {
  const t = Math.max(0, seconds) / m.duration;
  return m.mode === 'once' ? Math.min(t, 1) : m.mode === 'loop' ? t % 1 : 1 - Math.abs(t % 2 - 1);
}
export function sampleMotion(m: Motion, t: number): MotionKey {
  t = Math.max(0, Math.min(1, t));
  const i = Math.max(1, m.keys.findIndex(k => k.t >= t));
  const a = m.keys[i-1]!, b = m.keys[i]!;
  const u = (t-a.t)/(b.t-a.t);
  const v = m.ease === 'linear' ? u : u*u*(3-2*u);
  const lerp = (p: keyof MotionKey) => a[p] + (b[p]-a[p])*v;
  return { t, x: lerp('x'), y: lerp('y'), z: lerp('z'), rx: lerp('rx'), ry: lerp('ry'), rz: lerp('rz'), scale: lerp('scale'), alpha: lerp('alpha') };
}
type Pose = { pos: Vec3; rot: Vec3; scale: Vec3 };
export function motionPose({pos,rot,scale}: Pose, k: MotionKey): Pose {
  return {pos:[pos[0]+k.x,pos[1]+k.y,pos[2]+k.z], rot:[rot[0]+k.rx,rot[1]+k.ry,rot[2]+k.rz],
    scale:[scale[0]*k.scale,scale[1]*k.scale,scale[2]*k.scale]};
}
