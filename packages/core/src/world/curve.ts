import type { Vec3 } from '../schema';

export interface CurveData {
  points: Vec3[];
  roll?: number[];
  incoming?: Vec3[];
  outgoing?: Vec3[];
  tension?: number;
  closed?: boolean;
}
export const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0]+b[0], a[1]+b[1], a[2]+b[2]];
export const diff3 = (a: Vec3, b: Vec3): Vec3 => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
export const times3 = (a: Vec3, t: number): Vec3 => [a[0]*t,a[1]*t,a[2]*t];

/** 偏移量相对锚点。未指定时精确转换旧 Catmull-Rom 的切线。 */
export function splineHandles(s: CurveData) {
  const p = s.points, n = p.length;
  const auto = p.map((v,i) => {
    const a = p[i-1] ?? (s.closed ? p[n-1]! : diff3(times3(v,2), p[1] ?? v));
    const b = p[i+1] ?? (s.closed ? p[0]! : diff3(times3(v,2), p[n-2] ?? v));
    return times3(diff3(b,a), (s.tension ?? 0.5)/3);
  });
  return { incoming: auto.map((v,i) => s.incoming?.[i] ?? times3(v,-1)),
    outgoing: auto.map((v,i) => s.outgoing?.[i] ?? v) };
}

/** 按段号和段内参数取样，供编辑器、道路和轨迹脚本共用。 */
export function splinePoint(s: CurveData, segment: number, t: number, h = splineHandles(s)): Vec3 {
  const j = (segment + 1) % s.points.length, a = s.points[segment], b = s.points[j];
  if (!a || !b || (!s.closed && j === 0)) throw new RangeError('无效的曲线段');
  t = Math.max(0, Math.min(1,t));
  const u = 1-t;
  return add3(add3(times3(a,u*u*(1+2*t)), times3(b,t*t*(1+2*u))),
    add3(times3(h.outgoing[segment]!,3*u*u*t), times3(h.incoming[j]!,3*u*t*t)));
}

/** de Casteljau 对半切分，插入点时保持原曲线。 */
export function splitSpline(s: CurveData, i: number) {
  const j = (i+1)%s.points.length, h = splineHandles(s), points = s.points.slice();
  const mid = (a: Vec3,b: Vec3) => times3(add3(a,b),0.5);
  const a = points[i]!, b = points[j]!, c = add3(a,h.outgoing[i]!), d = add3(b,h.incoming[j]!);
  const l = mid(mid(a,c),mid(c,d)), r = mid(mid(c,d),mid(d,b)), p = mid(l,r);
  h.outgoing[i] = times3(h.outgoing[i]!,0.5);
  h.incoming[j] = times3(h.incoming[j]!,0.5);
  points.splice(i+1,0,p);
  h.incoming.splice(i+1,0,diff3(l,p));
  h.outgoing.splice(i+1,0,diff3(r,p));
  const roll=s.points.map((_,k)=>s.roll?.[k]??0);
  roll.splice(i+1,0,(roll[i]!+roll[j]!)/2);
  return { points, roll, ...h };
}
