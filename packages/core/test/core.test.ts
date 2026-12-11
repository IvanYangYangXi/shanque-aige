import { describe, expect, it } from 'vitest';
import { applyChanges, applyEdit, createScene, diffScenes, EditError, parseScene, queryScene, serializeScene, World, defineSystem, ulid, isId } from '@aige/core';

describe('ids', () => {
  it('ULID 单调且格式正确', () => {
    const a = ulid(1000), b = ulid(1000);
    expect(a < b).toBe(true);
    expect(isId('e_' + a, 'e')).toBe(true);
  });
});

describe('scene edit / undo', () => {
  it('create → update → undo → redo', () => {
    const doc = createScene();
    const r1 = applyEdit(doc, [
      { op: 'create', ref: 'a', name: 'Box', components: { Primitive: { shape: 'box', color: '#FF0000' } } },
      { op: 'create', name: 'Child', parent: 'a' },
    ]);
    expect(doc.entities.length).toBe(2);
    const id = r1.refs.a!;
    expect(doc.entities[1]!.parent).toBe(id);
    expect((doc.entities[0]!.components.Primitive as { color: string }).color).toBe('#ff0000');
    expect((doc.entities[0]!.components.Transform as { scale: number[] }).scale).toEqual([1, 1, 1]);

    const r2 = applyEdit(doc, [{ op: 'update', id, set: { 'components.Transform.pos': [1, 2, 3] } }]);
    expect(r2.changes.length).toBe(1);
    applyChanges(doc, r2.changes, 'undo');
    expect((doc.entities[0]!.components.Transform as { pos: number[] }).pos).toEqual([0, 0, 0]);
    applyChanges(doc, r2.changes, 'redo');
    expect((doc.entities[0]!.components.Transform as { pos: number[] }).pos).toEqual([1, 2, 3]);

    const r3 = applyEdit(doc, [{ op: 'delete', id }]);
    expect(doc.entities.length).toBe(0);
    expect(r3.changes.length).toBe(2);
    applyChanges(doc, r3.changes, 'undo');
    expect(doc.entities.map((e) => e.name)).toEqual(['Box', 'Child']);
  });

  it('校验失败时整批不生效，并给出路径', () => {
    const doc = createScene();
    try {
      applyEdit(doc, [{ op: 'create', name: 'ok' }, { op: 'create', components: { Light: { intensity: -1, foo: 1 } } }]);
      throw new Error('应当失败');
    } catch (e) {
      expect(e).toBeInstanceOf(EditError);
      const err = e as EditError;
      expect(err.code).toBe('VALIDATION_FAILED');
      expect(err.details.map((d) => d.path)).toEqual(['ops[1].components.Light.intensity', 'ops[1].components.Light.foo']);
    }
    expect(doc.entities.length).toBe(0);
  });

  it('不存在的 id 返回 NOT_FOUND', () => {
    const doc = createScene();
    expect(() => applyEdit(doc, [{ op: 'delete', id: 'e_nope' }])).toThrowError(/实体不存在/);
  });

  it('reparent 禁止成环', () => {
    const doc = createScene();
    const r = applyEdit(doc, [{ op: 'create', ref: 'a' }, { op: 'create', ref: 'b', parent: 'a' }]);
    expect(() => applyEdit(doc, [{ op: 'reparent', id: r.refs.a!, parent: r.refs.b! }])).toThrow(EditError);
  });
});

describe('serialize', () => {
  it('稳定输出、4 位小数、数组单行', () => {
    const doc = createScene();
    applyEdit(doc, [{ op: 'create', name: 'A', components: { Transform: { pos: [0.123456, -0.00001, 2] } } }]);
    const text = serializeScene(doc);
    expect(text).toContain('"pos": [0.1235, 0, 2]');
    expect(text.endsWith('\n')).toBe(true);
    expect(serializeScene(parseScene(text))).toBe(text);
  });

  it('diffScenes 识别增删改', () => {
    const a = createScene();
    applyEdit(a, [{ op: 'create', ref: 'x', name: 'X' }, { op: 'create', name: 'Y' }]);
    const b = parseScene(serializeScene(a));
    b.entities[0]!.name = 'X2';
    b.entities.splice(1, 1);
    const ch = diffScenes(a, b);
    expect(ch.map((c) => [c.before?.name ?? null, c.after?.name ?? null])).toEqual([['X', 'X2'], ['Y', null]]);
  });
});

describe('query', () => {
  it('按组件、区域过滤，按字段投影，分页', () => {
    const doc = createScene();
    const ops = Array.from({ length: 10 }, (_, i) => ({ op: 'create' as const, name: 'Box' + i, components: { Transform: { pos: [i, 0, 0] as [number, number, number] }, Primitive: {} } }));
    applyEdit(doc, ops);
    const r = queryScene(doc, { components: ['Primitive'], region: { min: [2, -1, -1], max: [5, 1, 1] }, fields: ['name', 'components.Transform.pos'], limit: 3 });
    expect(r.total).toBe(4);
    expect(r.items.length).toBe(3);
    expect(r.items[0]).toEqual({ id: r.items[0]!.id, name: 'Box2', components: { Transform: { pos: [2, 0, 0] } } });
    expect(r.nextCursor).toBe('3');
  });
});

describe('ecs', () => {
  it('固定步长与拓扑排序', () => {
    const doc = createScene();
    applyEdit(doc, [{ op: 'create', name: 'A' }]);
    const w = World.fromScene(doc);
    const order: string[] = [];
    w.addSystem(defineSystem({ name: 'b', phase: 'logic', after: ['a'], update: () => order.push('b') }));
    w.addSystem(defineSystem({ name: 'a', phase: 'logic', query: ['Transform'], update: ({ entities }) => { order.push('a'); expect(entities.length).toBe(1); } }));
    const steps = w.frame(1 / 30);
    expect(steps).toBe(2);
    expect(order).toEqual(['a', 'b', 'a', 'b']);
  });
});
describe('assetMap 与迁移', () => {
  it('Model.slots 按槽设置、null 删除', () => {
    const doc = createScene();
    const r = applyEdit(doc, [{ op: 'create', ref: 'm', components: { Model: { slots: { Body: 'a_01', Glass: 'a_02' } } } }]);
    const id = r.refs.m!;
    applyEdit(doc, [{ op: 'update', id, set: { 'components.Model.slots.Glass': null, 'components.Model.slots.Wheel': 'a_03' } }]);
    expect((doc.entities[0]!.components.Model as { slots: object }).slots).toEqual({ Body: 'a_01', Wheel: 'a_03' });
    expect(() => applyEdit(doc, [{ op: 'update', id, set: { 'components.Model.slots': [1] } }])).toThrow(EditError);
    // 旧数据里没有 slots 字段时也能按槽写入
    delete (doc.entities[0]!.components.Model as { slots?: object }).slots;
    applyEdit(doc, [{ op: 'update', id, set: { 'components.Model.slots.Body': 'a_09' } }]);
    expect((doc.entities[0]!.components.Model as { slots: object }).slots).toEqual({ Body: 'a_09' });
  });

  it('SkyLight.rotation 迁移到 Transform.rot', () => {
    const doc = parseScene(JSON.stringify({ format: 'aige.scene/1', id: 's_1', settings: {}, entities: [{ id: 'e_1', name: 'Sky', parent: null, components: { Transform: { pos: [0, 0, 0], rot: [0, 10, 0], scale: [1, 1, 1] }, SkyLight: { mode: 'colors', rotation: 30 } } }] }));
    expect((doc.entities[0]!.components.SkyLight as object)).not.toHaveProperty('rotation');
    expect((doc.entities[0]!.components.Transform as { rot: number[] }).rot).toEqual([0, 40, 0]);
  });
});