// 合并交叉点：区域进入/离开同时走 SDK 回调和脚本事件 aige.region.enter / exit（docs/04 第 6 节）。
import { describe, expect, it } from 'vitest';
import { createScene, defineSystem, onRegionEvent, World, type RegionEvent } from '@aige/core';
import { createRegionSystem } from '@aige/runtime';

describe('区域事件', () => {
  it('进入和离开发出 aige.region.enter / exit 事件，系统用 events 读得到', () => {
    const doc = createScene();
    doc.entities.push(
      { id: 'reg', name: 'Goal', parent: null, components: { Transform: { pos: [4, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, RegionVolume: { shape: 'box', size: [2, 2, 2], points: [], kind: 'trigger', label: 'goal', filterTag: '', color: '#fff' } } },
      { id: 'mov', name: 'Mover', parent: null, tags: ['player'], components: { Transform: { pos: [0, 0.5, 0], rot: [0, 0, 0], scale: [1, 1, 1] } } },
    );
    const w = World.fromScene(doc, 1);
    const seen: { type: string; label: string }[] = [];
    const cb: RegionEvent[] = [];
    const off = onRegionEvent((e) => cb.push(e));
    w.addSystem(defineSystem({
      name: 'Reader', phase: 'logic', query: [],
      update: ({ world }) => {
        for (const t of ['aige.region.enter', 'aige.region.exit']) for (const e of world.events.read('Reader', t, world.time.fixedFrame) as { region: { label: string } }[]) seen.push({ type: t, label: e.region.label });
      },
    }));
    w.addSystem(createRegionSystem());
    const tr = w.entities.get('mov')!.components.get('Transform') as { pos: number[] };
    for (let i = 0; i < 3; i++) w.frame(w.fixedDt);
    tr.pos[0] = 4;
    for (let i = 0; i < 3; i++) w.frame(w.fixedDt);
    tr.pos[0] = 9;
    for (let i = 0; i < 3; i++) w.frame(w.fixedDt);
    off();
    expect(seen).toEqual([{ type: 'aige.region.enter', label: 'goal' }, { type: 'aige.region.exit', label: 'goal' }]);
    expect(cb.map((e) => e.type)).toEqual(['enter', 'exit']);
  });
});
