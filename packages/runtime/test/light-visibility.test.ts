import { describe, expect, it } from 'vitest';
import { applyEdit, createScene } from '@aige/core';
import * as THREE from 'three/webgpu';
import { SceneView } from '../src/scene-view';
import { ShadowController } from '../src/shadows';

function setup(editor = true) {
  const doc = createScene();
  applyEdit(doc, [
    { op: 'create', name: 'Rig', components: { Transform: {} } },
    ...['directional', 'spot', 'point'].map(type => ({
      op: 'create' as const, name: type, components: { Light: { type, castShadow: true, intensity: 3 } }
    })),
    { op: 'create', name: 'Sky', components: { SkyLight: { mode: 'colors', background: true } } }
  ]);
  const rig = doc.entities[0]!;
  for (const e of doc.entities.slice(1)) e.parent = rig.id;
  const view = new SceneView({ editor });
  view.load(doc);
  const shadows = new ShadowController(view.scene, view.root);
  const camera = new THREE.PerspectiveCamera();
  const update = () => {
    shadows.update(camera, { cascades: 2, mapSize: 512, maxFar: 40 }, () => {});
    const lights: string[] = [];
    view.scene.traverseVisible(o => { if (o instanceof THREE.Light && o.intensity > 0) lights.push(o.type); });
    return lights.sort();
  };
  return { view, shadows, update, rig, doc };
}

describe('大纲灯光可见性', () => {
  it('逐灯隐藏和恢复，太阳的场景级 CSM 代理同步移除', () => {
    const { view, shadows, update, doc } = setup();
    const all = ['DirectionalLight', 'PointLight', 'SpotLight'];
    expect(update()).toEqual(all);
    for (const e of doc.entities.slice(1,4)) {
      view.upsert({ ...e, hidden: true });
      expect(update()).toEqual(all.filter(t => t.toLowerCase() !== e.name + 'light'));
      if (e.name === 'directional') expect(shadows.mode).toBe('none');
      view.upsert(e);
      expect(update()).toEqual(all);
      expect(shadows.mode).toBe('csm');
    }
    shadows.dispose();
  });

  it('隐藏父级时移除环境贴图和所有灯，且不产生默认补光', () => {
    const { view, shadows, update, rig } = setup();
    update();
    expect(view.scene.environment).toBeTruthy();
    view.upsert({ ...rig, hidden: true });
    expect(update()).toEqual([]);
    expect(view.scene.environment).toBeNull();
    expect(view.scene.background).toBeInstanceOf(THREE.Color);
    view.upsert(rig);
    expect(update()).toHaveLength(3);
    expect(view.scene.environment).toBeTruthy();
    shadows.dispose();
  });

  it('编辑器眼睛不影响游戏运行时', () => {
    const { view, shadows, update, rig } = setup(false);
    view.upsert({ ...rig, hidden: true });
    expect(update()).toHaveLength(3);
    expect(view.scene.environment).toBeTruthy();
    shadows.dispose();
  });
});
