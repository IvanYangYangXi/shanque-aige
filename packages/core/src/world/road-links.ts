import type { EntityData } from '../scene';
import type { Vec3 } from '../schema';
import { invert, multiply, transformPoint, worldMatrixOf, type TRS } from '../transform';
import { diff3, splineHandles, times3, type CurveData } from './curve';

export function roadOwner(e?:EntityData|null) {
  return !!(e?.components.RoadJunction || (e?.components.Spline as {road?:boolean})?.road);
}

export const junctionShapes = { tee:'丁字', fork:'Y 形', cross:'十字' };
export type JunctionShape = keyof typeof junctionShapes;
export function junctionPorts(shape:JunctionShape):Vec3[] {
  if (shape==='fork') return [[5.196,4,-3],[0,4,6],[-5.196,4,-3]];
  const ports:Vec3[]=[[6,4,0],[0,4,6],[-6,4,0]];
  if (shape==='cross') ports.push([0,4,-6]);
  return ports;
}
export function inferJunction(ports:Vec3[]):JunctionShape {
  if (ports.length===4) return 'cross';
  return ports.some(([x,,z],i)=>ports.slice(i+1).some(([u,,v])=>
    x*u+z*v < -.94*Math.hypot(x,z)*Math.hypot(u,v))) ? 'tee' : 'fork';
}
export type RoadData = CurveData & {road?:boolean; startJunction?:string|null; endJunction?:string|null;
  startPort?:number; endPort?:number; startWidth?:number; endWidth?:number};

export function entityMatrices(entities:EntityData[]) {
  const lookup=new Map(entities.map(e=>[e.id,e]));
  return (id:string)=>worldMatrixOf(key=>{
    const e=lookup.get(key);
    return e ? {parent:e.parent,tr:e.components.Transform as Partial<TRS>} : undefined;
  },id)!;
}

/** 路口约束和编辑一起进入历史，避免通过第二次 RPC 写回形成循环。 */
export function syncRoadLinks(work:EntityData[],touch:(id:string)=>void) {
  if (!work.some(e=>{
    const s=e.components.Spline as RoadData|undefined;
    return s?.startJunction || s?.endJunction;
  })) return;
  const matrix=entityMatrices(work);
  const ports=new Map(work.filter(e=>e.components.RoadJunction).map(e=>
    [e.id,(e.components.RoadJunction as {ports?:Vec3[]}).ports ?? junctionPorts('cross')]));
  const occupied=new Set<string>();
  work.forEach((e,index)=>{
    const s=e.components.Spline as RoadData|undefined;
    if (!s?.startJunction && !s?.endJunction) return;
    const next={...s,points:s.points.slice()};
    for (const end of ['start','end'] as const) {
      const ref=`${end}Junction` as const, slot=`${end}Port` as const, width=`${end}Width` as const;
      const id=s[ref];
      if (!id) continue;
      const port=s[slot] ?? 0, key=id+'/'+port, p=ports.get(id)?.[port];
      if (!p || !s.road || s.closed || occupied.has(key) || s.points.length<2) {
        next[ref]=null;
        continue;
      }
      occupied.add(key);
      const [x,w,z]=p, length=Math.hypot(x,z);
      if (!length) continue;
      const m=multiply(invert(matrix(e.id)),matrix(id));
      const at=transformPoint(m,[x,0,z]), edge=transformPoint(m,[x-z*w/length,0,z+x*w/length]);
      const j=end==='start'?0:s.points.length-1;
      next.points[j]=at;
      if (next.roll?.[j]) { next.roll=next.roll.slice(); next.roll[j]=0; }
      next[width]=Math.hypot(...diff3(edge,at));
    }
    const h=splineHandles(next);
    for (const end of ['start','end'] as const) {
      const id=next[`${end}Junction`];
      if (!id) continue;
      const j=end==='start'?0:s.points.length-1, side=j?'incoming':'outgoing';
      const center=transformPoint(multiply(invert(matrix(e.id)),matrix(id)),[0,0,0]);
      const dir=diff3(next.points[j]!,center), distance=Math.hypot(...diff3(next.points[j]!,next.points[j?j-1:1]!));
      h[side][j]=times3(dir,Math.min(5,distance/3)/Math.max(1e-8,Math.hypot(...dir)));
      next[side]=h[side];
    }
    if (JSON.stringify(next)===JSON.stringify(s)) return;
    touch(e.id);
    work[index]={...e,components:{...e.components,Spline:next}};
  });
}
