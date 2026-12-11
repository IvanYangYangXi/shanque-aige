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

  it('SkyLight 每个方向的方向是 vec2，校验长度', () => {
    const doc = createScene();
    const r = applyEdit(doc, [{ op: 'create', ref: 's', components: { SkyLight: { eastDir: [45, 30], eastIntensity: 2 } } }]);
    const sky = doc.entities[0]!.components.SkyLight as Record<string, unknown>;
    expect(sky.eastDir).toEqual([45, 30]);
    expect(sky.upDir).toEqual([0, 90]);
    expect(() => applyEdit(doc, [{ op: 'update', id: r.refs.s!, set: { 'components.SkyLight.eastDir': [1, 2, 3] } }])).toThrow(EditError);
  });
});
describe('大纲：文件夹、隐藏、打组', () => {
  const pos = (doc: ReturnType<typeof createScene>, id: string) => (doc.entities.find((e) => e.id === id)!.components.Transform as { pos: number[] }).pos;
  it('folder 只对根实体有效，hidden 写盘', () => {
    const doc = createScene();
    const r = applyEdit(doc, [{ op: 'create', ref: 'a', folder: '/道具//石头/' }, { op: 'create', ref: 'b', parent: 'a' }]);
    expect(doc.entities[0]!.folder).toBe('道具/石头');
    expect(() => applyEdit(doc, [{ op: 'update', id: r.refs.b!, folder: 'x' }])).toThrow(EditError);
    applyEdit(doc, [{ op: 'update', id: r.refs.a!, hidden: true }]);
    expect(serializeScene(doc)).toContain('"hidden": true');
    applyEdit(doc, [{ op: 'reparent', id: r.refs.a!, parent: null, folder: null }, { op: 'update', id: r.refs.a!, hidden: false }]);
    expect(doc.entities[0]).not.toHaveProperty('folder');
    expect(doc.entities[0]).not.toHaveProperty('hidden');
  });

  it('打组保持世界位置，解组还原', () => {
    const doc = createScene();
    const r = applyEdit(doc, [
      { op: 'create', ref: 'p', name: 'P', components: { Transform: { pos: [10, 0, 0], rot: [0, 90, 0], scale: [2, 2, 2] } } },
      { op: 'create', ref: 'a', name: 'A', parent: 'p', components: { Transform: { pos: [1, 0, 0] } } },
      { op: 'create', ref: 'b', name: 'B', parent: 'p', components: { Transform: { pos: [3, 0, 0] } } },
    ]);
    const g = applyEdit(doc, [{ op: 'group', ids: [r.refs.a!, r.refs.b!], ref: 'g', name: 'G' }]).refs.g!;
    // A 世界位置 = P 的世界变换作用在 (1,0,0)：绕 Y 转 90° 后 x→-z，缩放 2 → (10,0,-2)
    const gp = pos(doc, g);
    expect(gp[0]).toBeCloseTo(2, 6); // 组的本地坐标在 P 下是 A、B 的中点 (2,0,0)
    expect(doc.entities.find((e) => e.id === r.refs.a)!.parent).toBe(g);
    expect(pos(doc, r.refs.a!)[0]).toBeCloseTo(-1, 6);
    applyEdit(doc, [{ op: 'ungroup', id: g }]);
    expect(doc.entities.some((e) => e.id === g)).toBe(false);
    expect(pos(doc, r.refs.a!)[0]).toBeCloseTo(1, 6);
    expect(doc.entities.find((e) => e.id === r.refs.b)!.parent).toBe(r.refs.p);
    expect(() => applyEdit(doc, [{ op: 'ungroup', id: r.refs.p! }])).not.toThrow(); // P 只有 Transform，可以解组
  });

  it('大纲文件夹：新建空文件夹、重命名、删除，可撤销', () => {
    const doc = createScene();
    const r = applyEdit(doc, [{ op: 'folder', action: 'create', path: '环境/树' }, { op: 'create', ref: 'a', folder: '环境/树' }, { op: 'create', ref: 'b', folder: '环境' }]);
    expect(doc.settings.outlinerFolders).toEqual(['环境', '环境/树']);
    const rn = applyEdit(doc, [{ op: 'folder', action: 'rename', path: '环境', to: '场景/环境' }]);
    expect(doc.entities.map((e) => e.folder)).toEqual(['场景/环境/树', '场景/环境']);
    expect(doc.settings.outlinerFolders).toEqual(['场景', '场景/环境', '场景/环境/树']);
    applyEdit(doc, [{ op: 'folder', action: 'delete', path: '场景/环境/树' }]);
    expect(doc.entities[0]!.folder).toBe('场景/环境');
    applyChanges(doc, rn.changes, 'undo', rn.settings); // 只撤销重命名（删除那步的实体变化在这里不还原，仅验证 settings 可回退）
    expect(doc.settings.outlinerFolders).toEqual(['环境', '环境/树']);
    expect(r.settings).toBeTruthy();
  });

  it('reparent keepWorld', () => {
    const doc = createScene();
    const r = applyEdit(doc, [
      { op: 'create', ref: 'p', components: { Transform: { pos: [5, 0, 0], scale: [2, 2, 2] } } },
      { op: 'create', ref: 'c', components: { Transform: { pos: [1, 1, 1] } } },
    ]);
    applyEdit(doc, [{ op: 'reparent', id: r.refs.c!, parent: r.refs.p!, keepWorld: true }]);
    expect(pos(doc, r.refs.c!)).toEqual([-2, 0.5, 0.5]);
  });
});