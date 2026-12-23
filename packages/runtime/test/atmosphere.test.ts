import { describe, expect, it, vi } from 'vitest';
import { applyEdit, chunkOfRootEntity, createScene, normalizeWorldSettings } from '@aige/core';
import * as THREE from 'three/webgpu';
import { SceneView } from '../src/scene-view';

function setup() {
  const doc = createScene();
  const result = applyEdit(doc, ['HeightFog', 'LocalFog', 'WaterSurface'].map(kind => ({
    op: 'create' as const, name: kind, components: { Transform: { pos: [15, 2, 21] }, [kind]: {} },
  })));
  expect(result.warnings).toHaveLength(0);
  return doc;
}

describe('场景大气与水面', () => {
  it('补全默认值，环境实体常驻', () => {
    const doc = setup();
    expect(doc.entities).toHaveLength(3);
    const settings = normalizeWorldSettings({});
    for (const e of doc.entities) expect(chunkOfRootEntity(settings, e)).toBeNull();
    expect(doc.entities[0]!.components.HeightFog).toMatchObject({ start: 8, density: .012 });
    expect(doc.entities[1]!.components.LocalFog).toMatchObject({ radii: [12, 2, 8] });
  });

  it('相同雾层结构只刷新 uniform。隐藏、移除和切场景都不会残留', () => {
    const view = new SceneView({ editor: true });
    const [height, local] = setup().entities;
    view.upsert(height!);
    const shader = view.scene.fogNode;
    expect(shader).toBeTruthy();
    view.upsert({ ...height!, components: { ...height!.components, HeightFog: { density: 0 } } });
    expect(view.scene.fogNode).toBe(shader);
    view.upsert(local!);
    expect(view.scene.fogNode).not.toBe(shader);
    view.remove(height!.id);
    expect(view.scene.fogNode).toBeTruthy();
    view.upsert({ ...local!, hidden: true });
    expect(view.scene.fogNode).toBeNull();
    view.upsert(local!);
    view.load(createScene());
    expect(view.scene.fogNode).toBeNull();
    view.dispose();
  });

  it('四个局部雾之后复用着色器，忽略缩放为零的雾体', () => {
    const view = new SceneView();
    const local = setup().entities[1]!;
    for (let i = 0; i < 4; i++) view.upsert({ ...local, id: String(i) });
    const four = view.scene.fogNode;
    view.upsert({ ...local, id: '4' });
    expect(view.scene.fogNode).toBe(four);
    view.remove('4');
    view.upsert({ ...local, id: '3', components: { LocalFog: {}, Transform: { scale: [1, 0, 1] } } });
    expect(view.scene.fogNode).not.toBe(four);
    view.dispose();
  });

  it('重建和卸载水面时释放几何体和材质', () => {
    const view = new SceneView();
    const water = setup().entities[2]!;
    view.upsert(water);
    const surface = () => view.nodes.get(water.id)!.node.children[0] as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardNodeMaterial>;
    const mesh = surface();
    expect(mesh.geometry.parameters.width).toBe(32);
    expect(mesh.material.transparent).toBe(true);
    const released = vi.spyOn(mesh.material, 'dispose');
    view.upsert({ ...water, components: { WaterSurface: { size: [90, 60], reflection: .6, glint: 1 } } });
    expect(released).toHaveBeenCalledOnce();
    expect(surface().geometry.parameters.width).toBe(90);
    expect(surface().children).toHaveLength(1);
    const removed = vi.spyOn(surface().geometry, 'dispose');
    view.remove(water.id);
    expect(removed).toHaveBeenCalledOnce();
    view.dispose();
  });
});
