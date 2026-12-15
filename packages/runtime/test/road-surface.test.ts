import { expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { normalizeMaterial } from '@aige/core';
import { roadVariants } from '../src/road-material';
import { MaterialHandle } from '../src/materials';
import { makeJunction, makeRoad } from '../src/world/gizmos';

function render(mesh: THREE.Mesh) {
  mesh.updateWorldMatrix(true, false);
  Reflect.apply(mesh.onBeforeRender, mesh, []);
}

it('legacy roads and rotated junctions use a common world scale, including after moving', () => {
  const junction = makeJunction({ ports:[[6,3,0],[0,4,6],[-6,5,0]], radius:2, color:'#987958' }, 'j')!;
  junction.rotation.y = Math.PI/2;
  junction.position.set(8,1,2);
  const data = { points:[[0,0,0],[0,0,-8]] as [number,number,number][], road:true, width:2,
    startWidth:3, closed:false, tension:.5, color:'#987958' };
  const road = makeRoad(data, 'r')!;
  road.position.set(8,1,-4);
  for (const x of [8, 11.25]) {
    road.position.x = junction.position.x = x;
    for (const mesh of [road,junction]) {
      render(mesh);
      const uv = mesh.geometry.getAttribute('uv'), pos = mesh.geometry.getAttribute('position');
      for (let i=0;i<pos.count;i++) {
        const p = new THREE.Vector3().fromBufferAttribute(pos,i).applyMatrix4(mesh.matrixWorld);
        expect(uv.getX(i)).toBeCloseTo(p.x/4,5);
        expect(uv.getY(i)).toBeCloseTo(p.z/4,5);
      }
    }
  }
  const local = makeRoad({...data, worldUV:false}, 'local')!;
  local.position.x = 17;
  render(local);
  expect(local.geometry.getAttribute('uv').getX(0)).toBe(0);
  expect(local.geometry.getAttribute('uv').getX(1)).toBe(1);
});

it('base color and normal keep distinct GPU bindings before image loading', async () => {
  const base = new THREE.Texture(), normal = new THREE.Texture();
  const h = new MaterialHandle({ texture: async (_,srgb) => srgb ? base : normal },
    {textures:{baseColor:'a_01M9SGKAYV4CD06MJSDAWCGCPH',normal:'a_01M9SGKAZ67W6R41N88AVCPC6Q'}});
  const a = h['texNodes'].get('baseColor'), b = h['texNodes'].get('normal');
  expect(a.getUniformHash()).not.toBe(b.getUniformHash());
  expect(Array.from(b.value.image.data)).toEqual([128,128,255,255]);
  await Promise.resolve();
  expect(a.value).toBe(base);
  expect(b.value).toBe(normal);
  h.dispose();
});

it('方向 UV 按弧长计米，切分后的路缘与路口在连接处保持一致', () => {
  const h = new MaterialHandle({texture:async()=>new THREE.Texture()},{
    features:{roadSurface:{enabled:true,edgeWidth:.3}},
    textures:{roadOverlay:'a_01M9SGKAYV4CD06MJSDAWCAAAA',roadMask:'a_01M9SGKAYV4CD06MJSDAWCBBBB'}
  });
  const data={points:[[6,0,0],[14,0,0],[19,1,6]] as [number,number,number][],road:true,
    width:3,startJunction:'j',startWidth:4,closed:false,tension:.5,color:'#999999'};
  const road=makeRoad(data,'r',h.material)!;
  const junction=makeJunction({ports:[[6,4,0],[0,4,6],[-6,4,0]],radius:2,color:'#999999'},'j',h.material)!;
  for(const mesh of [road,junction]){
    render(mesh);
    const g=mesh.geometry;
    expect(g.groups).toHaveLength(2);
    expect(g.groups[0].count+g.groups[1].count).toBe(g.index!.count);
    const [inside,edge]=mesh.material as THREE.Material[];
    expect(inside.depthWrite).toBe(true);
    expect(edge.transparent).toBe(false);
    expect(edge.depthWrite).toBe(true);
    const normal=g.getAttribute('normal');
    for(let i=0;i<normal.count;i++) expect(normal.getY(i)).toBeGreaterThan(.8);
  }
  const g=road.geometry,uv=g.getAttribute('uv1'),pos=g.getAttribute('position');
  expect(uv.getX(1)).toBeCloseTo(.075);
  expect(uv.getY(uv.count-1)).toBeGreaterThan(15);
  const jp=junction.geometry.getAttribute('position');
  for(let i=0;i<4;i++){
    const p=new THREE.Vector3().fromBufferAttribute(pos,i);
    const k=Array.from({length:jp.count},(_,j)=>j).find(j=>p.distanceTo(new THREE.Vector3().fromBufferAttribute(jp,j))<.0001)!;
    expect(k).toBeDefined();
    expect(g.getAttribute('uv2').getY(i)).toBe(junction.geometry.getAttribute('uv2').getY(k));
  }
  makeRoad({...data,width:4},'r',undefined,road);
  expect(g.getAttribute('uv1')).toBe(uv);
  const before=h.material;
  h.preview({features:{roadSurface:{enabled:true,edgeWidth:0}}});
  expect(h.material).not.toBe(before);
  expect(makeRoad(data,'r',h.material)!.geometry.groups).toHaveLength(0);
  h.dispose();
});

it('independent edge slots preserve the shared source, width and inheritance',()=>{
  const provider={texture:async()=>new THREE.Texture()};
  const base=new MaterialHandle(provider,{parent:'road',features:{roadSurface:{edgeWidth:.32}}});
  const other=new MaterialHandle(provider,{parent:'road'});
  const standard=new MaterialHandle(provider,{parent:'standard'});
  const s={road:true,points:[[0,0,0],[5,0,0]] as [number,number,number][],width:3,closed:false,tension:.5,color:'#888888'};
  const j={ports:[[6,3,0],[-6,3,0],[0,3,6]] as [number,number,number][],radius:2,color:s.color};
  const road=makeRoad(s,'r',base.material,undefined,other.material)!;
  expect(road.userData.edgeWidth).toBe(.32);
  expect((road.material as THREE.Material[])[0]).toBe(roadVariants.get(base.material)!.center);
  expect((road.material as THREE.Material[])[1]).toBe(roadVariants.get(other.material)!.edge);
  expect((makeJunction(j,'j',base.material,other.material)!.material as THREE.Material[])[1]).toBe(roadVariants.get(other.material)!.junctionEdge);
  expect((makeRoad(s,'r',base.material)!.material as THREE.Material[])[1]).toBe(roadVariants.get(base.material)!.edge);
  const strip=(makeJunction(j,'j',base.material,standard.material)!.material as THREE.Material[])[1];
  expect(strip).toBe(standard.material);
  expect(strip.transparent).toBe(false);
  expect(strip.depthWrite).toBe(true);
  expect(standard.material.transparent).toBe(false);
  expect(makeRoad(s,'r',undefined,undefined,standard.material)!.userData.edgeWidth).toBe(.25);
  base.update({parent:'road',features:{roadSurface:{edgeWidth:0}}});
  expect(makeRoad(s,'r',base.material,undefined,other.material)!.geometry.groups).toHaveLength(0);
  for(const h of [base,other,standard]) h.dispose();
});

it('road and junction edges follow the selected material alpha mode',()=>{
  const provider={texture:async()=>new THREE.Texture()};
  const base=new MaterialHandle(provider,{parent:'road'});
  const s={road:true,points:[[0,0,0],[5,0,0]] as [number,number,number][],width:3,closed:false,tension:.5,color:'#888888'};
  const j={ports:[[6,3,0],[-6,3,0],[0,3,6]] as [number,number,number][],radius:2,color:s.color};
  for(const parent of ['standard','road']) for(const mode of ['opaque','mask','dither','blend']){
    const h=new MaterialHandle(provider,{parent,alpha:{mode,cutoff:.35}});
    const source=h.material;
    for(const mesh of [makeRoad(s,'r',base.material,undefined,source)!,makeJunction(j,'j',base.material,source)!]){
      const [center,edge]=mesh.material as THREE.NodeMaterial[];
      expect(center.transparent).toBe(false);
      expect(edge.transparent).toBe(mode==='blend');
      expect(edge.depthWrite).toBe(mode!=='blend');
      expect(edge.maskNode).toBe(source.maskNode);
      expect(edge.alphaTestNode).toBe(source.alphaTestNode);
      if(parent==='road' && mode==='blend') expect(edge.opacityNode).not.toBe(source.opacityNode);
      else expect(edge.opacityNode).toBe(source.opacityNode);
      mesh.geometry.dispose();
    }
    h.dispose();
  }
  base.dispose();
});

it('parent selection preserves settings and shared shader switches across variants',()=>{
  const old=normalizeMaterial({features:{roadSurface:{enabled:true,edgeWidth:.41},rim:{enabled:true}}});
  expect(old.doc.parent).toBe('road');
  expect(normalizeMaterial({}).doc.parent).toBe('standard');
  expect(normalizeMaterial({parent:'unregistered'}).issues[0].path).toBe('parent');
  const h=new MaterialHandle({texture:async()=>new THREE.Texture()},old.doc);
  const road=roadVariants.get(h.material)!;
  for(const m of [h.material,road.center,road.edge,road.junctionEdge]){
    expect(m.defines?.AIGE_USE_rim).toBe(1);
    expect(m.defines?.AIGE_USE_roadSurface).toBeUndefined();
  }
  h.update({...h.doc,parent:'standard'});
  expect(roadVariants.has(h.material)).toBe(false);
  expect(h.material.defines?.AIGE_USE_rim).toBe(1);
  h.update({...h.doc,parent:'road',features:{...h.doc.features,rim:{enabled:false}}});
  expect(roadVariants.get(h.material)?.width).toBe(.41);
  expect(h.material.defines?.AIGE_USE_rim).toBeUndefined();
  h.dispose();
});
