import { expect, it } from 'vitest';
import { applyEdit, createScene } from '@aige/core';
import * as T from 'three/webgpu';
import { ColorGrade, volumeSettings } from '../src/volume';
import { SceneView } from '../src/scene-view';

it('blends by priority and world distance from a rotated scaled box', () => {
  const camera = new T.PerspectiveCamera();
  const node = new T.Group();
  const parent = new T.Group();
  parent.add(node);
  node.scale.x = 2;
  node.rotation.y = Math.PI/2;
  const grade = new ColorGrade();
  const volumes = new Map([
    ['local', {node, settings:volumeSettings({unbound:false, radius:2, exposure:3, priority:2})}],
    ['global', {node:new T.Group(), settings:volumeSettings({exposure:2, weight:.5})}]
  ]);
  for (const [z, gain] of [[10,8],[11,4],[12,2]] as const) {
    camera.position.z = z;
    grade.update(volumes,camera);
    expect(grade.params.value.x).toBeCloseTo(gain);
  }
  parent.visible = false;
  camera.position.z = 0;
  grade.update(volumes,camera);
  expect(grade.params.value.x).toBe(2);
});

it('keeps range guides out of picking and player scenes', () => {
  const doc = createScene();
  applyEdit(doc,[{op:'create',name:'Spot',components:{Light:{type:'spot',range:12,angle:60}}}]);
  const view = new SceneView({editor:true});
  view.load(doc);
  expect(view.pickables()).toHaveLength(1);
  const guide = view.pickables()[0]!.parent!.userData.boundsGuide;
  expect(guide.visible).toBe(false);
  const p = new T.Vector3().fromBufferAttribute(guide.geometry.attributes.position,64*2+8);
  expect(p.length()).toBeCloseTo(12);
  expect(p.y).toBeCloseTo(-12*Math.cos(Math.PI/6));
  view.setEditorOnlyVisible(false);
  expect(view.pickables()).toHaveLength(0);
  const player = new SceneView({editor:false});
  player.load(doc);
  expect(player.pickables()).toHaveLength(0);
});

it('selects the shaft of a sun in screen pixels and respects hidden icons', () => {
  const doc = createScene();
  applyEdit(doc,[{op:'create',name:'Sun',components:{Light:{type:'directional'}}}]);
  const view = new SceneView({editor:true});
  view.load(doc);
  view.root.updateMatrixWorld(true);
  const camera = new T.PerspectiveCamera(90,1,.1,500);
  for(const z of [5,10]) {
    camera.position.z=z;
    camera.updateMatrixWorld();
    const y=500+500/z;
    expect(view.pickIcon(camera,1000,1000,505,y)).toBe(doc.entities[0]!.id);
    expect(view.pickIcon(camera,1000,1000,508,y)).toBe(null);
  }
  view.setEditorOnlyVisible(false);
  expect(view.pickIcon(camera,1000,1000,500,550)).toBe(null);
});

it('keeps the captured camera clear of the viewport until the eye moves away', () => {
  const doc = createScene();
  applyEdit(doc,[{op:'create',name:'Lens',components:{Camera:{sensorHeight:24,fov:27}}}]);
  const view = new SceneView({editor:true});
  view.load(doc);
  const camera = new T.PerspectiveCamera(50,2);
  view.updateCameraIcons(camera);
  expect(view.pickables()).toHaveLength(0);
  camera.position.z=4;
  view.updateCameraIcons(camera);
  expect(view.pickables()[0]!.parent!.userData.frame.scale.x).toBe(2);
});
