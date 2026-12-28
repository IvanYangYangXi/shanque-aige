import { expect, it } from 'vitest';
import { applyChanges,applyEdit,createScene,restKey,sampleMotion,scalarAt,type Motion } from '@aige/core';
import { PlaySession } from '../src/play';

it('samples tangent slopes in normalized clip time',()=>{
  const clip:Motion={duration:2,mode:'once',ease:'smooth',keys:[{...restKey,outgoing:{x:4}},{...restKey,t:1,x:2}]};
  expect(sampleMotion(clip,.5).x).toBeCloseTo(1.5);
  expect(scalarAt([{t:0,value:0,outgoing:4},{t:1,value:2}],.5,'smooth')).toBeCloseTo(1.5);
});
it('cuts between animated lenses, then restores cuts on undo',async()=>{
  const doc=createScene();
  const clip:Motion={duration:1,mode:'once',ease:'linear',keys:[restKey,{...restKey,t:1,x:3}],
    properties:{'Camera.fov':[{t:0,value:40},{t:1,value:70}]}};
  const {refs}=applyEdit(doc,[
    {op:'create',ref:'a',components:{Camera:{main:true,fov:55}}},
    {op:'create',ref:'b',components:{Camera:{main:false},KeyframeMotion:{clip:JSON.stringify(clip)}}},
  ]);
  const cuts=[{time:0,camera:refs.a!},{time:.5,camera:refs.b!}];
  applyEdit(doc,[{op:'cameraCuts',cuts}]);
  const play=await PlaySession.start(doc);
  try {
    expect(play.cutCamera()?.fov).toBe(55);
    for(let i=0;i<45;i++)play.frame(1/60);
    expect(play.cutCamera()?.fov).toBeCloseTo(62.5,4);
    expect(play.cutCamera()?.parent?.position.x).toBeCloseTo(2.25,4);
  } finally {play.stop();}
  const deletion=applyEdit(doc,[{op:'delete',id:refs.b!}]);
  expect(doc.settings.cameraCuts).toEqual(cuts.slice(0,1));
  applyChanges(doc,deletion.changes,'undo',deletion.settings);
  expect(doc.settings.cameraCuts).toEqual(cuts);
});

import * as THREE from 'three/webgpu';
import {sequenceCamera,SequencePlayer} from '../src/sequence-player';
import {SceneView} from '../src/scene-view';
import type {AudioEngine} from '../src/audio';
import type {SequenceClip} from '@aige/core';

it('inverts time on a weighted Bézier, and preserves unweighted clips',()=>{
  // At parameter 1/2, x controls [0,.6,.8,1] yield .65 and y controls [0,0,1,1] yield .5.
  const keys=[{t:0,value:0,outWeight:.6,outgoing:0},{t:1,value:1,inWeight:.2,incoming:0}];
  expect(scalarAt(keys,.65,'linear')).toBeCloseTo(.5,6);
  const clip:Motion={duration:1,mode:'once',ease:'smooth',keys:[
    {...restKey,outWeight:{x:.6}},{...restKey,t:1,x:1,y:1,inWeight:{x:.2}}]};
  expect(sampleMotion(clip,.65).x).toBeCloseTo(.5,6);
  expect(sampleMotion(clip,.65).y).toBeCloseTo(.71825);
});
it('hard cuts even when a legacy sequence contains a blend duration',()=>{
  const doc=createScene();
  const {refs}=applyEdit(doc,[
    {op:'create',ref:'a',components:{Camera:{fov:40}}},
    {op:'create',ref:'b',components:{Camera:{fov:80},Transform:{pos:[8,0,0],rot:[0,90,0]}}}
  ]);
  const view=new SceneView({editor:false});
  view.load(doc);
  const cuts=[{time:0,camera:refs.a!},{time:1,camera:refs.b!,blend:2}];
  expect(sequenceCamera(view,cuts,.999)?.fov).toBe(40);
  expect(sequenceCamera(view,cuts,1)?.fov).toBe(80);
  expect(sequenceCamera(view,cuts,2)?.fov).toBe(80);
  view.dispose();
});
it('scrubs a bone, releases pose, and starts and stops audio at section offsets',()=>{
  const doc=createScene();
  const id=applyEdit(doc,[{op:'create',ref:'rig',components:{}}]).refs.rig!;
  const view=new SceneView({editor:false});view.load(doc);
  const root=new THREE.Group(),bone=new THREE.Bone();
  bone.name='Joint';root.userData.attachment='model';root.add(bone);
  root.animations=[new THREE.AnimationClip('Sway',1,[new THREE.NumberKeyframeTrack('Joint.position[x]',[0,1],[0,4])])];
  view.nodes.get(id)!.node.add(root);
  const player=new SequencePlayer();
  const clips:SequenceClip[]=[
    {kind:'skeleton',id:'anim',entity:id,clip:'Sway',start:1,length:3,offset:.25,speed:1,loop:true},
    {kind:'audio',id:'audio',guid:'sound',start:1,length:3,offset:.1,speed:2,loop:false,volume:.6}
  ];
  const starts:number[]=[];let stops=0;
  const audio={play:(_id:string,opts:{offset:number})=>{starts.push(opts.offset);return {stop(){stops++;}};}} as unknown as AudioEngine;
  player.update(view,clips,1.25,audio);
  expect(bone.position.x).toBeCloseTo(2);
  expect(starts).toEqual([.6]);
  player.update(view,clips,1.25);
  expect(stops).toBe(1);
  player.update(view,clips,2.5,audio);
  expect(bone.position.x).toBeCloseTo(3);
  player.update(view,clips,0);
  expect(stops).toBe(2);
  expect(bone.position.x).toBe(0);
  player.dispose();view.dispose();
});

it('blends two overlapping takes of one skeleton and crossfades only same-lane sounds',()=>{
  const doc=createScene();
  const id=applyEdit(doc,[{op:'create',ref:'rig',components:{}}]).refs.rig!;
  const view=new SceneView({editor:false});view.load(doc);
  const root=new THREE.Group(),bone=new THREE.Bone();
  bone.name='Joint';root.userData.attachment='model';root.add(bone);
  root.animations=[new THREE.AnimationClip('Move',3,[new THREE.NumberKeyframeTrack('Joint.position[x]',[0,3],[0,6])])];
  view.nodes.get(id)!.node.add(root);
  const player=new SequencePlayer();
  const timing={start:0,length:2,offset:0,speed:1,loop:false};
  const clips:SequenceClip[]=[
    {...timing,kind:'skeleton',id:'a',entity:id,clip:'Move'},
    {...timing,kind:'skeleton',id:'b',entity:id,clip:'Move',start:1},
    {...timing,kind:'audio',id:'s1',guid:'one',volume:1},
    {...timing,kind:'audio',id:'s2',guid:'two',volume:.6,start:1},
    {...timing,kind:'audio',id:'s3',guid:'voice',volume:.7,lane:2}
  ];
  const levels:Record<string,number>={};
  const audio={play:(guid:string,opts:{volume:number})=>{
    levels[guid]=opts.volume;
    return {stop(){delete levels[guid];},setVolume(v:number){levels[guid]=v;}};
  }} as unknown as AudioEngine;
  player.update(view,clips,1.25,audio);
  player.update(view,clips,1.5,audio);
  expect(bone.position.x).toBeCloseTo(2);
  expect(levels).toEqual({one:.5,two:.3,voice:.7});
  player.update(view,clips,2,audio);
  expect(bone.position.x).toBeCloseTo(2);
  expect(levels).toEqual({two:.6});
  player.dispose();view.dispose();
});

import {ColorGrade,volumeSettings} from '../src/volume';
it('composites arbitrary colors by priority and respects underlying grading and local bounds',()=>{
  const grade=new ColorGrade(),camera=new THREE.PerspectiveCamera();
  const node=new THREE.Group();
  const volumes=new Map([
    ['red',{node,settings:volumeSettings({priority:20,overlayOnly:true,overlayColor:'#ff0000',overlayOpacity:1,weight:.5})}],
    ['blue',{node,settings:volumeSettings({priority:10,overlayOnly:true,overlayColor:'#0000ff',overlayOpacity:1})}],
    ['grade',{node,settings:volumeSettings({exposure:2})}]
  ]);
  grade.update(volumes,camera);
  expect(grade.params.value.x).toBe(4);
  expect(grade.overlay.value.toArray()).toEqual([.5,0,.5,1]);
  volumes.get('red')!.settings.unbound=false;
  camera.position.x=20;
  grade.update(volumes,camera);
  expect(grade.overlay.value.toArray()).toEqual([0,0,1,1]);
  grade.update(new Map(),camera);
  expect(grade.overlay.value.w).toBe(0);
});

import {MaterialHandle} from '../src/materials';
import type {AssetLibrary} from '../src/assets';

it('shared material playback drives all references except animated local slots, and restores on stop',async()=>{
  const shared=new MaterialHandle({texture:async()=>new THREE.Texture()},{params:{roughness:.5}});
  const assets={material:()=>shared,materialReady:async()=>shared} as unknown as AssetLibrary;
  const doc=createScene();
  function motion(path:string,value:number){
    return {clip:JSON.stringify({duration:1,mode:'once',ease:'linear',keys:[restKey,{...restKey,t:1}],
      properties:{[path]:[{t:0,value:.5},{t:1,value}]}})};
  }
  const primitive={material:'material_1'};
  const {refs}=applyEdit(doc,[
    {op:'create',ref:'one',components:{Primitive:primitive}},
    {op:'create',ref:'two',components:{Primitive:primitive}},
    {op:'create',ref:'local',components:{Primitive:primitive,KeyframeMotion:motion('Material.图元.roughness',0)}},
    {op:'create',ref:'all',components:{MaterialTrack:{asset:'material_1'},KeyframeMotion:motion('Material.共享.roughness',1)}}
  ]);
  const play=await PlaySession.start(doc,{assets});
  try{
    for(let i=0;i<30;i++)play.frame(1/60);
    const rough=(id:string)=>play.view.materialValues(id)['Material.图元.roughness'];
    expect(rough(refs.one!)).toBeCloseTo(.75);
    expect(rough(refs.two!)).toBeCloseTo(.75);
    expect(rough(refs.local!)).toBeCloseTo(.25);
    expect(shared.doc.params.roughness).toBe(.5);
  }finally{play.stop();}
  expect(shared.animationUniforms.roughness.value).toBe(.5);
  shared.dispose();
});

it('isolates scene sources from global sound and supports additive and crossfade sections',()=>{
  const doc=createScene();
  const source=applyEdit(doc,[{op:'create',ref:'speaker',components:{AudioSource:{volume:.5,pitch:2,spatial:true,bus:'music'}}}]).refs.speaker!;
  const view=new SceneView({editor:false});view.load(doc);
  const player=new SequencePlayer();
  const timing={kind:'audio' as const,start:0,length:2,offset:0,speed:1,loop:false,volume:1};
  const clips:SequenceClip[]=[
    {...timing,id:'a',guid:'one',entity:source},
    {...timing,id:'b',guid:'two',entity:source,start:1,mix:'add'},
    {...timing,id:'c',guid:'global',start:1,mix:'crossfade'}
  ];
  const played:Record<string,any>={};
  const audio={play:(guid:string,opts:object)=>{played[guid]=opts;return {stop(){},setVolume(){}};}} as unknown as AudioEngine;
  player.update(view,clips,1.5,audio);
  expect(played.one).toMatchObject({volume:.5,at:source,bus:'music',pitch:2});
  expect(played.two.volume).toBe(.5);
  expect(played.global.volume).toBe(1);
  player.dispose();
  player.update(view,[clips[0]!,{...timing,id:'b',guid:'two',entity:source,start:1,mix:'crossfade'}],1.5,audio);
  expect(played.one.volume).toBe(.25);
  expect(played.two.volume).toBe(.25);
  player.dispose();view.dispose();
});
