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

// 沿曲线前进方向量取俯仰。端点只取实际使用的句柄，零切线退回邻点连线。
export function splineDirection(s:CurveData,i:number,h=splineHandles(s)):Vec3 {
  const n=s.points.length;
  const a=h.outgoing[i]!, b=h.incoming[i]!;
  const t=!s.closed && i===0?a:!s.closed && i===n-1?times3(b,-1):diff3(a,b);
  if(Math.hypot(...t)>1e-8) return t;
  const p=s.points[i]!, prev=s.points[i-1]??(s.closed?s.points[n-1]!:p);
  const next=s.points[i+1]??(s.closed?s.points[0]!:p);
  const line=diff3(next,prev);
  return Math.hypot(...line)>1e-8?line:[1,0,0];
}

export function splinePitch(s:CurveData,i:number,h=splineHandles(s)) {
  const [x,y,z]=splineDirection(s,i,h);
  return Math.atan2(y,Math.hypot(x,z))*180/Math.PI;
}

/** 在切线的竖直平面内旋转入/出句柄。保留各自的长度、夹角及锚点；不改变侧倾。 */
export function pitchHandles(s:CurveData,i:number,degrees:number) {
  const h=splineHandles(s);
  const dir=splineDirection(s,i,h), [x,y,z]=dir, run=Math.hypot(x,z);
  const dx=run>1e-8?x/run:1, dz=run>1e-8?z/run:0;
  const angle=Math.max(-89,Math.min(89,degrees))*Math.PI/180-Math.atan2(y,run);
  const cos=Math.cos(angle), sin=Math.sin(angle);
  const rotate=(v:Vec3):Vec3=>{
    const f=v[0]*dx+v[2]*dz, d=f*(cos-1)-v[1]*sin;
    return [v[0]+dx*d,f*sin+v[1]*cos,v[2]+dz*d];
  };
  const last=s.points.length-1;
  const useIn=!!s.closed||i>0, useOut=!!s.closed||i<last;
  const flat=(!useIn||Math.hypot(...h.incoming[i]!)<1e-8)&&(!useOut||Math.hypot(...h.outgoing[i]!)<1e-8);
  for(const side of ['incoming','outgoing'] as const){
    const incoming=side==='incoming';
    if(incoming ? !useIn : !useOut) continue;
    const neighbor=s.points[(i+(incoming?-1:1)+last+1)%(last+1)]!;
    const length=Math.hypot(...diff3(neighbor,s.points[i]!))/3;
    const v=flat?times3(dir,(incoming?-1:1)*length/Math.hypot(...dir)):h[side][i]!;
    h[side][i]=rotate(v);
  }
  return h;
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
