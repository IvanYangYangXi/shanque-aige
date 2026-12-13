import { describe, expect, it } from 'vitest';
import { World, normalizeComponent, getComponentDef, type SceneDoc, type TilesetDoc } from '@aige/core';
import { attach2D } from '../src/two-d/attach';
import { getTwoDBackend } from '@aige/core';

const norm = (name: string, v: unknown) => normalizeComponent(getComponentDef(name)!, v, name).value;
const TS: TilesetDoc = { format: 'aige.tileset/1', texture: null, tileSize: [16, 16], columns: 4, count: 8, margin: 0, spacing: 0, collide: 'solid', tiles: { 2: { collide: 'oneway' }, 3: { collide: 'none', tags: ['coin'] } } };

function scene(): SceneDoc {
  const ground: Record<string, string> = { y0: '-5: ' + Array(30).fill('0').join(' ') };
  ground.y3 = '4: 2 2 2'; // 单向平台
  ground.y1 = '10: 0 0'; // 小台阶（2 格宽）
  return {
    format: 'aige.scene/1', id: 's_t', settings: {},
    entities: [
      { id: 'e_map', name: 'Map', parent: null, components: { Transform: { pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, Tilemap: norm('Tilemap', { tileset: 'a_ts', layers: [{ name: 'ground', rows: ground }, { name: 'deco', collide: true, rows: { y5: '0: 3 3' } }] }) } },
      { id: 'e_p', name: 'Player', parent: null, components: { Transform: { pos: [0, 2, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, Collider2D: norm('Collider2D', { size: [0.8, 0.9], offset: [0, 0.45] }), CharacterController2D: norm('CharacterController2D', { gravity: 30 }) } },
      { id: 'e_box', name: 'Box', parent: null, components: { Transform: { pos: [-3, 5, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, RigidBody2D: norm('RigidBody2D', {}), Collider2D: norm('Collider2D', {}) } },
    ],
  };
}

async function setup() {
  const doc = scene();
  const w = World.fromScene(doc, 1);
  const rt = await attach2D(w, { tilesets: (g) => (g === 'a_ts' ? TS : undefined), doc, gravity: 20 });
  const step = (n: number, fn?: () => void) => { for (let i = 0; i < n; i++) { fn?.(); w.stepFixed(1); } };
  return { w, rt: rt!, b: getTwoDBackend()!, step, pos: (id: string) => (w.entities.get(id)!.components.get('Transform') as { pos: number[] }).pos };
}

describe('2D 物理', () => {
  it('Tilemap 合并碰撞：地面一整条，单向平台单独，collide=none 的图块不碰撞', async () => {
    const { rt, step } = await setup();
    step(1);
    // 地面 1 个矩形 + 台阶 1 个 + 单向平台 1 个（deco 的图块 3 是 none）
    expect(rt.physics.stats().tileColliders).toBe(3);
    expect(rt.physics.stats().oneWay).toBe(1);
  });

  it('角色控制器：落地、横向移动被台阶挡住、起跳穿过单向平台并站在上面、dropThrough 落下', async () => {
    const { b, step, pos } = await setup();
    let res = b.physics.move('Player', [0, 0]);
    step(60, () => { res = b.physics.move('Player', [0, 0]); });
    expect(res.grounded).toBe(true);
    expect(pos('e_p')[1]).toBeCloseTo(1, 1); // 地面顶面 y=1
    // 向右走，被 x=10 的台阶（高 1 格）挡住
    step(120, () => { res = b.physics.move('Player', [6 / 60, 0]); });
    expect(pos('e_p')[0]).toBeLessThan(10);
    expect(pos('e_p')[0]).toBeGreaterThan(9);
    // 回到单向平台下方（x≈5.5），起跳穿过平台（底面 y=3，顶面 y=4）后站在上面
    b.physics.setPosition('Player', [5.5, 1]);
    step(5, () => { res = b.physics.move('Player', [0, 0]); });
    b.physics.jump('Player', 15);
    step(90, () => { res = b.physics.move('Player', [0, 0]); });
    expect(res.grounded).toBe(true);
    expect(pos('e_p')[1]).toBeCloseTo(4, 1);
    // 按下 + 跳：从单向平台落下
    b.physics.dropThrough('Player', 0.3);
    step(60, () => { res = b.physics.move('Player', [0, 0]); });
    expect(pos('e_p')[1]).toBeCloseTo(1, 1);
  });

  it('射线、重叠、运行中改图块即时更新碰撞', async () => {
    const { b, step, rt } = await setup();
    step(1);
    const hit = b.physics.raycast([2.5, 10], [0, -1], 20);
    expect(hit?.entity).toBe('e_map');
    expect(hit!.point[1]).toBeCloseTo(1, 3);
    expect(b.physics.overlapCircle([2.5, 0.5], 0.2)).toContain('e_map');
    // 挖掉 x=0 的地面：射线打到更下面（没有东西）
    b.tilemap.set('Map', 0, 0, -1);
    expect(b.tilemap.get('Map', 0, 0)).toBe(-1);
    step(1);
    const hit2 = b.physics.raycast([0.5, 10], [0, -1], 20);
    expect(hit2).toBeNull();
    // 组件数据已经写回（run_eval 能读到）
    const layers = (rt.store.maps.get('e_map')!.grid.toLayers());
    expect(layers[0]!.rows.y0).toContain(' . ');
    expect(b.tilemap.find('Map', 'coin')).toEqual([[0, 5, 3], [1, 5, 3]]);
    expect(b.tilemap.cellAt('Map', [2.5, 0.5])).toEqual([2, 0]);
  });

  it('动态刚体落在 Tilemap 上；运行中 destroy 的实体刚体被移除', async () => {
    const { w, step, pos, rt } = await setup();
    step(120);
    expect(pos('e_box')[1]).toBeCloseTo(1.5, 1);
    const before = rt.physics.stats().bodies;
    w.entities.get('e_box')!.alive = false;
    w.entities.delete('e_box');
    step(1);
    expect(rt.physics.stats().bodies).toBe(before - 1);
  });
});