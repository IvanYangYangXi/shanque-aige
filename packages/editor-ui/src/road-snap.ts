import { add3, diff3, entityMatrices, invert, splineHandles, times3, transformPoint,
  type EditOp, type EntityData, type RoadData, type Vec3 } from '@aige/core';

type Road = RoadData & {width?:number; material?:string|null; edgeMaterial?:string|null; color?:string; worldUV?:boolean};
export const SNAP_RADIUS = 1;
const EPS = 1e-5;
const length = (v:Vec3)=>Math.hypot(...v);
const distance = (a:Vec3,b:Vec3)=>length(diff3(a,b));
const unit = (v:Vec3)=>times3(v,1/Math.max(1e-9,length(v)));
const side = (i:number)=>i ? 'incoming' : 'outgoing';
const widthKey = (i:number)=>i ? 'endWidth' : 'startWidth';
function inward(s:Road,i:number) {
  const h=splineHandles(s)[side(i)][i]!;
  return unit(length(h)>EPS ? h : diff3(s.points[i?i-1:1]!,s.points[i]!));
}
function update(id:string,patch:Record<string,unknown>):EditOp {
  return {op:'update',id,set:Object.fromEntries(Object.entries(patch).map(([k,v])=>['components.Spline.'+k,v]))};
}

// Index once per gesture. Endpoints are compared in world metres, including elevation.
export function roadEnds(entities:EntityData[]) {
  const matrix=entityMatrices(entities);
  return entities.flatMap(e=>{
    const s=e.components.Spline as Road|undefined;
    if(!s?.road || s.closed || !s.points || s.points.length<2 || s.width===0 || e.hidden || e.fromInstance) return [];
    const m=matrix(e.id);
    return [0,s.points.length-1].flatMap(i=>{
      if(i?s.endJunction:s.startJunction) return [];
      const p=s.points[i]!, at=transformPoint(m,p), dir=inward(s,i);
      if(length(dir)<EPS) return [];
      const width=s[widthKey(i)] || s.width || 2;
      const across=times3(unit([-dir[2],0,dir[0]]),width);
      return [{id:e.id,name:e.name,i,s,m,at,dir,width,
        inside:transformPoint(m,add3(p,dir)), edge:transformPoint(m,add3(p,across))}];
    });
  });
}
type End=ReturnType<typeof roadEnds>[number];
export function mate(ends:End[],id:string,i:number) {
  const a=ends.find(t=>t.id===id && t.i===i);
  if(!a) return;
  const others=ends.filter(t=>t.id!==id && distance(t.at,a.at)<EPS);
  return others.length===1 ? others[0] : undefined;
}
export function candidates(ends:End[],id:string) {
  // A third road needs a junction. Do not stack it on a shared seam.
  const ordered=ends.slice().sort((a,b)=>a.at[0]-b.at[0]);
  const occupied=new Set<End>();
  for(let i=0;i<ordered.length;i++){
    const a=ordered[i]!;
    for(let j=i+1;j<ordered.length;j++){
      const b=ordered[j]!;
      if(b.at[0]-a.at[0]>=EPS) break;
      if(distance(a.at,b.at)<EPS) { occupied.add(a); occupied.add(b); }
    }
  }
  return ends.filter(t=>t.id!==id && !occupied.has(t));
}
export function nearest(pool:End[],at:Vec3,neighbor:Vec3) {
  let best:End|undefined, limit=SNAP_RADIUS;
  for(const t of pool) {
    const d=distance(t.at,at);
    if(d>limit || distance(t.at,neighbor)<.05) continue;
    best=t; limit=d;
  }
  return best;
}
export function snapOp(id:string,s:Road,i:number,m:number[],target:End):EditOp {
  const inv=invert(m), p=transformPoint(inv,target.at);
  const points=s.points.slice(); points[i]=p;
  const dir=unit(diff3(p,transformPoint(inv,target.inside)));
  const handles=splineHandles({...s,points})[side(i)];
  handles[i]=times3(dir,Math.min(5,distance(p,points[i?i-1:1]!)/3));
  const roll=points.map((_,j)=>s.roll?.[j]??0);
  roll[i]=(target.s.roll?.[target.i]??0)*(!!i===!!target.i ? -1 : 1);
  return update(id,{points,[side(i)]:handles,roll,
    [widthKey(i)]:distance(p,transformPoint(inv,target.edge))});
}
export function moveSeam(a:End,b:End,at:Vec3):EditOp[] {
  return [a,b].map(t=>{
    const points=t.s.points.slice();
    points[t.i]=transformPoint(invert(t.m),at);
    const handles=splineHandles(t.s)[side(t.i)];
    return update(t.id,{points,[side(t.i)]:handles});
  });
}
export function extendRoad(e:EntityData,t:End):EditOp {
  const s=t.s, tr=e.components.Transform as {pos?:Vec3;rot?:Vec3;scale?:Vec3};
  const step=times3(t.dir,-5/Math.max(EPS,distance(t.at,t.inside)));
  const roll=(s.roll?.[t.i]??0)*(t.i?1:-1);
  const pos=transformPoint(entityMatrices([{...e,parent:null}])(e.id),s.points[t.i]!);
  return {op:'create',ref:'n',name:'道路续段',parent:e.parent,components:{
    Transform:{...tr,pos},Spline:{road:true,width:t.width,points:[[0,0,0],step,times3(step,2)],
      roll:[roll,roll,roll],material:s.material??null,edgeMaterial:s.edgeMaterial??null,
      worldUV:s.worldUV!==false,color:s.color??'#ffcc33'}
  }};
}
