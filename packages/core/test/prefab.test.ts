import { describe, expect, it } from 'vitest';
import { applyEdit, applyChanges, createScene, expandScene, makePrefab, parsePrefab, serializePrefab, type PrefabDoc, type SceneDoc } from '@aige/core';

function sceneWithBox(): SceneDoc {
  const doc = createScene();
  applyEdit(doc, [
    { op: 'create', ref: 'r', name: 'Lamp', components: { Transform: { pos: [3, 0, 2], rot: [0, 90, 0] }, Primitive: { shape: 'cylinder', color: '#888888' } } },
    { op: 'create', name: 'Bulb', parent: 'r', components: { Transform: { pos: [0, 2, 0] }, Light: { type: 'point', intensity: 3 } } },
  ]);
  return doc;
}

describe('预制体', () => {
  it('从实体生成预制体：新 id、根 Transform 归零、可以写盘再读回', () => {
    const doc = sceneWithBox();
    const { prefab, rootTransform } = makePrefab(doc.entities, doc.entities[0]!.id, 'Lamp');
    expect(prefab.entities).toHaveLength(2);
    expect(prefab.entities[0]!.components.Transform).toEqual({ pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] });
    expect(rootTransform).toMatchObject({ pos: [3, 0, 2] });
    expect(prefab.entities[1]!.parent).toBe(prefab.entities[0]!.id);
    const back = parsePrefab(serializePrefab(prefab));
    expect(back.id).toBe(prefab.id);
  });

  it('instantiate + 覆盖：场景只存 prefab 和 overrides；展开后子实体 id 带实例前缀', () => {
    const src = sceneWithBox();
    const { prefab } = makePrefab(src.entities, src.entities[0]!.id, 'Lamp');
    const resolve = (ref: string): PrefabDoc | null => (ref === prefab.id || ref === 'prefabs/lamp.prefab.json' ? prefab : null);
    const doc = createScene();
    const r = applyEdit(doc, [{ op: 'instantiate', ref: 'i', prefab: 'prefabs/lamp.prefab.json', at: { pos: [5, 0, 0] }, overrides: [{ path: 'components.Primitive.color', value: '#ff0000' }] }], { prefab: resolve });
    const inst = doc.entities[0]!;
    expect(inst.prefab).toBe(prefab.id);
    expect(Object.keys(inst.components)).toEqual(['Transform']);
    const view = expandScene(doc, resolve);
    expect(view.entities).toHaveLength(2);
    expect((view.entities[0]!.components.Primitive as { color: string }).color).toBe('#ff0000');
    expect(view.entities[1]!.id).toBe(r.refs.i + '~' + prefab.entities[1]!.id);
    expect(view.entities[1]!.parent).toBe(r.refs.i);

    // 修改实例：组件字段记成覆盖；子实体也可以覆盖；Transform 直接改实例
    const childId = view.entities[1]!.id;
    const e2 = applyEdit(doc, [
      { op: 'update', id: inst.id, set: { 'components.Primitive.size': [2, 2, 2], 'components.Transform.pos': [1, 0, 1] } },
      { op: 'update', id: childId, set: { 'components.Light.intensity': 9 } },
    ], { prefab: resolve });
    const after = doc.entities[0]!;
    expect((after.components.Transform as { pos: number[] }).pos).toEqual([1, 0, 1]);
    expect(after.overrides!.map((o) => o.path).sort()).toEqual(['components.Light.intensity', 'components.Primitive.color', 'components.Primitive.size']);
    expect(after.overrides!.find((o) => o.path === 'components.Light.intensity')!.entity).toBe(prefab.entities[1]!.id);
    // 非法覆盖整批拒绝
    expect(() => applyEdit(doc, [{ op: 'update', id: childId, set: { 'components.Light.intensity': -1 } }], { prefab: resolve })).toThrow(/校验失败/);
    // 子实体不能单独删除
    expect(() => applyEdit(doc, [{ op: 'delete', id: childId }], { prefab: resolve })).toThrow(/子实体/);
    // 还原覆盖
    applyEdit(doc, [{ op: 'update', id: inst.id, unset: ['components.Primitive.color'] }], { prefab: resolve });
    expect(doc.entities[0]!.overrides!.some((o) => o.path === 'components.Primitive.color')).toBe(false);
    // 撤销
    applyChanges(doc, e2.changes, 'undo');
    expect((doc.entities[0]!.components.Transform as { pos: number[] }).pos).toEqual([5, 0, 0]);
  });

  it('预制体不存在时报错', () => {
    const doc = createScene();
    expect(() => applyEdit(doc, [{ op: 'instantiate', prefab: 'prefabs/none.prefab.json' }], { prefab: () => null })).toThrow(/校验失败/);
  });
});
