// 场景里项目 / 模块组件缺的字段按 Schema 补默认值（docs/03 第 3 节、docs/04 第 13.4 节）：
// 加载场景（Core 和编辑器页面）、World.fromScene（运行时 / 无头模拟）、scene_edit 写入都补齐，模板场景文件可以只写和默认值不同的字段。
import { afterEach, describe, expect, it } from 'vitest';
import { applyEdit, fillSceneDefaults, makeComponentDef, parseScene, setProjectComponents, t, World, type ComponentDef } from '../src';

const Mover = makeComponentDef('TestMover', { move: t.vec2([0, 0]), speed: t.number(4), mode: t.enum(['walk', 'run'] as const, 'walk') });
const sceneText = JSON.stringify({ format: 'aige.scene/1', id: 's', settings: {}, entities: [
  { id: 'e1', name: 'A', parent: null, components: { Transform: { pos: [1, 0, 0] }, TestMover: { speed: 9 } } },
  { id: 'e2', name: 'B', parent: null, components: { TestMover: {} } },
] });

afterEach(() => setProjectComponents([]));

describe('项目 / 模块组件补默认值', () => {
  it('组件登记后 parseScene 补齐缺的字段，已有值不变；内置组件不动', () => {
    setProjectComponents([Mover as unknown as ComponentDef]);
    const doc = parseScene(sceneText);
    expect(doc.entities[0]!.components.TestMover).toEqual({ speed: 9, move: [0, 0], mode: 'walk' });
    expect(doc.entities[1]!.components.TestMover).toEqual({ move: [0, 0], speed: 4, mode: 'walk' });
    expect(doc.entities[0]!.components.Transform).toEqual({ pos: [1, 0, 0] });
  });
  it('组件还没登记时跳过；登记后 fillSceneDefaults 再补（返回补的字段数）', () => {
    const doc = parseScene(sceneText);
    expect(doc.entities[1]!.components.TestMover).toEqual({});
    setProjectComponents([Mover as unknown as ComponentDef]);
    expect(fillSceneDefaults(doc)).toBe(5);
    expect(fillSceneDefaults(doc)).toBe(0);
  });
  it('World.fromScene 和 world.fillComponentDefaults（脚本组件登记之后）补齐，默认值互不共享', () => {
    const raw = JSON.parse(sceneText);
    const w0 = World.fromScene(raw);
    expect(w0.entities.get('e2')!.components.get('TestMover')).toEqual({});
    setProjectComponents([Mover as unknown as ComponentDef]);
    expect(w0.fillComponentDefaults()).toBe(5);
    const w = World.fromScene(raw);
    const a = w.entities.get('e1')!.components.get('TestMover') as { move: number[] };
    const b = w.entities.get('e2')!.components.get('TestMover') as { move: number[] };
    expect(a).toEqual({ speed: 9, move: [0, 0], mode: 'walk' });
    a.move[0] = 5;
    expect(b.move).toEqual([0, 0]);
    expect(raw.entities[1].components.TestMover).toEqual({});
  });
  it('scene_edit：update 改别的组件时，没写全的项目组件也补齐', () => {
    const doc = parseScene(sceneText); // 解析时还没登记
    setProjectComponents([Mover as unknown as ComponentDef]);
    const r = applyEdit(doc, [{ op: 'update', id: 'e2', set: { 'components.Transform.pos': [0, 1, 0] } }]);
    const after = r.changes.find((c) => c.id === 'e2')!.after!;
    expect(after.components.TestMover).toEqual({ move: [0, 0], speed: 4, mode: 'walk' });
  });
});
