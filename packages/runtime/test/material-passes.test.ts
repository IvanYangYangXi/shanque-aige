import { applyMaterialPartitions } from '../src/material-partitions';
import { it, expect, vi } from 'vitest';
import * as T from 'three/webgpu';
import { MaterialHandle } from '../src/materials';
import { bindMaterialPasses, installMaterialPasses } from '../src/material-passes';
import { makeRoad } from '../src/world/gizmos';

function capture() {
  const calls: Parameters<T.WebGPURenderer['renderObject']>[]=[];
  let submit!: NonNullable<Parameters<T.WebGPURenderer['setRenderObjectFunction']>[0]>;
  const renderer={
    getRenderObjectFunction:()=>null,
    setRenderObjectFunction:(f:typeof submit)=>{submit=f;},
    renderObject:(...args:Parameters<T.WebGPURenderer['renderObject']>)=>calls.push(args),
  };
  installMaterialPasses(renderer as unknown as T.WebGPURenderer);
  const scene=new T.Scene();
  return {scene,draw(mesh:T.Mesh) {
    calls.length=0;
    const mats=mesh.material;
    const groups=Array.isArray(mats)?mesh.geometry.groups:[null];
    for(const group of groups) submit(mesh,scene,new T.Camera(),mesh.geometry,
      Array.isArray(mats)?mats[group!.materialIndex!] : mats,group,null!,null!,null);
    return calls;
  }};
}
const provider={texture:async()=>new T.Texture()};

it('passes run in phase order and skip override rendering',()=>{
  const c=capture(), mesh=new T.Mesh(new T.SphereGeometry(),new T.MeshBasicNodeMaterial());
  bindMaterialPasses(mesh.material,['last','first','middle'].map((id,i)=>({
    id,material:new T.MeshBasicNodeMaterial(),order:3-i,phase:i===1?'before':'after'
  })));
  expect(c.draw(mesh).map(a=>a[8])).toEqual(['aige:first',null,'aige:middle','aige:last']);
  c.scene.overrideMaterial=new T.MeshBasicNodeMaterial();
  expect(c.draw(mesh)).toHaveLength(1);
});

it('outline uses original mesh and normals, updates without rebuilding, releases on disable',()=>{
  const c=capture();
  const doc=(width:number)=>({features:{outline:{enabled:true,width}}});
  const h=new MaterialHandle(provider,doc(.02));
  const mesh=new T.Mesh(new T.SphereGeometry(),h.material);
  const calls=c.draw(mesh);
  expect(calls).toHaveLength(2);
  expect(calls[1][0]).toBe(mesh);
  const shell=calls[1][4] as T.MeshBasicNodeMaterial;
  expect(shell.side).toBe(T.BackSide);
  expect(shell.positionNode).toBeTruthy();
  const released=vi.fn();
  shell.addEventListener('dispose',released);
  h.update(doc(0));
  expect(c.draw(mesh)).toHaveLength(1);
  h.update(doc(.08));
  expect(c.draw(mesh)[1][4]).toBe(shell);
  h.update({});
  expect(released).toHaveBeenCalledOnce();
  expect(c.draw(mesh)).toHaveLength(1);
  h.dispose();
});

it('road groups partition the index buffer, both opaque slots receive an outline',()=>{
  const c=capture();
  const h=new MaterialHandle(provider,{parent:'road',features:{outline:{enabled:true}}});
  const road=makeRoad({points:[[0,0,0],[6,0,0]],road:true,width:4,tension:.5,closed:false,color:'#888888'},'r',h.material)!;
  const calls=c.draw(road);
  expect(calls.map(a=>a[8])).toEqual([null,'aige:outline',null,'aige:outline']);
  const [center,shell,edge,edgeShell]=calls.map(a=>a[5]!);
  expect(edgeShell).toBe(edge);
  expect(shell).toBe(center);
  expect(center.start).toBe(0);
  expect(center.count).toBe(edge.start);
  expect(edge.start+edge.count).toBe(road.geometry.index!.count);
  expect([center.count/3,edge.count/3]).toEqual([32,64]);
  h.dispose();
});

it('keeps material slots independent of geometric ranges and filters additional passes',()=>{
  const c=capture();
  const mesh=new T.Mesh<T.BufferGeometry,T.Material|T.Material[]>(new T.BoxGeometry(),new T.MeshBasicNodeMaterial());
  const a=new T.MeshBasicNodeMaterial(), b=new T.MeshBasicNodeMaterial();
  applyMaterialPartitions(mesh,[{count:6,material:a},{count:6,material:a},{count:12,material:b},{count:12,material:a}]);
  expect(mesh.geometry.groups.map(g=>[g.start,g.count,g.materialIndex])).toEqual([[0,12,0],[12,12,1],[24,12,0]]);
  bindMaterialPasses(a,[{id:'onlyB',material:new T.MeshBasicNodeMaterial(),slots:[1],phase:'before'}],[b]);
  expect(c.draw(mesh).map(x=>[x[5]?.materialIndex,x[8]])).toEqual([[0,null],[1,'aige:onlyB'],[1,null],[0,null]]);
  expect(()=>applyMaterialPartitions(mesh,[{count:39,material:a}])).toThrow();
  expect(()=>applyMaterialPartitions(mesh,[{count:2,material:a}])).toThrow();
  expect(mesh.geometry.groups).toHaveLength(3);
  applyMaterialPartitions(mesh,[{count:36,material:a}]);
  expect(c.draw(mesh)).toHaveLength(1);
});

it('outline phase and selected material ID survive instance edits',()=>{
  const c=capture();
  const h=new MaterialHandle(provider,{features:{outline:{enabled:true,phase:'before',slot:0}}});
  const mesh=new T.Mesh(new T.SphereGeometry(),h.material);
  expect(c.draw(mesh).map(x=>x[8])).toEqual(['aige:outline',null]);
  h.update({features:{outline:{enabled:true,slot:1}}});
  mesh.material=h.material;
  expect(c.draw(mesh)).toHaveLength(1);
  h.dispose();
});
