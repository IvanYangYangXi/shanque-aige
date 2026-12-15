import { it, expect } from 'vitest';
import { applyChanges, applyEdit, createScene, transformPoint, type EntityData, type Vec3 } from '@aige/core';
import { makeRoad, type SplineData } from '../../runtime/src/world/gizmos';
import { roadEnds, mate, nearest, candidates, snapOp, moveSeam, extendRoad } from '../src/road-snap';

function road(x:number,y=0,angle=0,width=4) {
  return {op:'create' as const,components:{Transform:{pos:[x,y,0],rot:[0,angle,0]},
    Spline:{road:true,width,points:[[0,0,0],[5,0,0],[10,0,0]],roll:[7,7,7]}}};
}
function edges(entities:EntityData[],id:string,i:number){
  const end=roadEnds(entities).find(t=>t.id===id && t.i===i)!;
  const g=makeRoad(end.s as SplineData,id)!.geometry;
  const p=g.getAttribute('position');
  const result=[0,1].map(k=>{
    const j=i?p.count-2+k:k;
    return transformPoint(end.m,[p.getX(j),p.getY(j),p.getZ(j)]);
  });
  g.dispose();
  return result;
}
function matches(a:Vec3[],b:Vec3[]){
  for(const p of a) expect(b.some(q=>Math.hypot(p[0]-q[0],p[1]-q[1],p[2]-q[2])<1e-4)).toBe(true);
}
it('selects the closest free 3D endpoint within a metre and rejects collapsed segments',()=>{
  const d=createScene();
  applyEdit(d,[road(0),road(10,3),road(10.6),road(10.3)]);
  const pool=candidates(roadEnds(d.entities),d.entities[0]!.id);
  expect(nearest(pool,[10,0,0],[5,0,0])?.id).toBe(d.entities[3]!.id);
  expect(nearest(pool,[8,0,0],[5,0,0])).toBeUndefined();
  expect(nearest(pool,[10,0,0],[10.3,0,0])?.id).toBe(d.entities[2]!.id);
});
it('skips closed curves, hidden roads, non-roads and junction-bound ends',()=>{
  const e=(s:object,hidden=false)=>({id:'e',parent:null,name:'r',hidden,components:{Transform:{},Spline:{...road(0).components.Spline,...s}}});
  expect(roadEnds([e({closed:true}),e({road:false}),e({},true)])).toHaveLength(0);
  expect(roadEnds([e({startJunction:'j'})]).map(t=>t.i)).toEqual([2]);
});
for(const i of [0,2]) for(const j of [0,2]) it('matches mesh edges '+i+' to '+j+' and undoes moving the seam',()=>{
  const d=createScene();
  applyEdit(d,[road(0,0,0,2),road((i?10:0)+(j?10:0),.2,i===j?180:0,5)]);
  const [a,b]=d.entities.map(e=>e.id);
  const ends=roadEnds(d.entities);
  const src=ends.find(t=>t.id===a && t.i===i)!, dst=ends.find(t=>t.id===b && t.i===j)!;
  applyEdit(d,[snapOp(a!,src.s,i,src.m,dst)]);
  matches(edges(d.entities,a!,i),edges(d.entities,b!,j));
  const linked=roadEnds(d.entities), peer=mate(linked,a!,i)!;
  expect(peer.id).toBe(b);
  expect(candidates(linked,'third').some(t=>t.id===a && t.i===i)).toBe(false);
  const before=JSON.stringify(d.entities);
  const r=applyEdit(d,moveSeam(linked.find(t=>t.id===a && t.i===i)!,peer,[3,1,4]));
  expect(r.changes).toHaveLength(2);
  matches(edges(d.entities,a!,i),edges(d.entities,b!,j));
  applyChanges(d,r.changes,'undo');
  expect(JSON.stringify(d.entities)).toBe(before);
});
it('extends multiple independent segments from a rotated road, preserving both seams',()=>{
  const d=createScene(); applyEdit(d,[road(3,1,34)]);
  for(let k=0;k<3;k++){
    const e=d.entities.at(-1)!, end=roadEnds(d.entities).find(t=>t.id===e.id && t.i===2)!;
    const r=applyEdit(d,[extendRoad(e,end)]);
    matches(edges(d.entities,e.id,2),edges(d.entities,r.refs.n!,0));
  }
  expect(d.entities).toHaveLength(4);
});
