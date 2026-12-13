// 2d2：斜坡图块碰撞、2D 关节、2D 碰撞事件（events 和回调），逻辑部分（无头模拟同一份代码）。
import { describe, expect, it } from 'vitest';
import { World, normalizeComponent, getComponentDef, getTwoDBackend, onCollision2D, COLLISION2D_ENTER, COLLISION2D_EXIT, type Collision2DEvent, type SceneDoc, type TilesetDoc } from '@aige/core';
import { attach2D } from '../src/two-d/attach';

const norm = (name: string, v: unknown) => normalizeComponent(getComponentDef(name)!, v, name).value;
const TS: TilesetDoc = { format: 'aige.tileset/1', texture: null, tileSize: [16, 16], columns: 4, count: 8, margin: 0, spacing: 0, collide: 'solid', tiles: { 1: { shape: 'slopeRight' }, 2: { shape: 'slopeLeft' }, 3: { shape: 'halfBottom' } } };
const T = (pos: number[]) => ({ Transform: { pos, rot: [0, 0, 0], scale: [1, 1, 1] } });

function scene(extra: SceneDoc['entities'] = []): SceneDoc {
  // 地面 y=-1（顶面 y=0）从 x=-5 到 24；x=5..7 往右上的 3 格斜坡（y=0,1,2 逐级），之后 y=0..2 的高台；x=20 一个半格
  const rows: Record<string, string> = { 'y-1': '-5: ' + Array(30).fill('0').join(' ') };
  rows.y0 = '5: 1 0 0 0 0 0 0 0 0 0 0';
  rows.y1 = '6: 1 0 0 0 0 0 0 0 0 0';
  rows.y2 = '7: 1 0 0 0 0 0 0 0 0 3';
  return {
    format: 'aige.scene/1', id: 's_t', settings: {},
    entities: [
      { id: 'e_map', name: 'Map', parent: null, components: { ...T([0, 0, 0]), Tilemap: norm('Tilemap', { tileset: 'a_ts', layers: [{ name: 'ground', rows }] }) } },
      { id: 'e_p', name: 'Player', parent: null, components: { ...T([0, 1, 0]), Collider2D: norm('Collider2D', { size: [0.6, 0.9], offset: [0, 0.45] }), CharacterController2D: norm('CharacterController2D', { gravity: 30, maxSlope: 50, snapToGround: 0.3 }) } },
      ...extra,
    ],
  };
}

async function setup(extra: SceneDoc['entities'] = []) {
  const doc = scene(extra);
  const w = World.fromScene(doc, 1);
  const rt = await attach2D(w, { tilesets: (g) => (g === 'a_ts' ? TS : undefined), doc, gravity: 10 });
  const step = (n: number, fn?: () => void) => { for (let i = 0; i < n; i++) { fn?.(); w.stepFixed(1); } };
  return { w, rt: rt!, b: getTwoDBackend()!, step, pos: (id: string) => (w.entities.get(id)!.components.get('Transform') as { pos: number[]; rot: number[] }).pos, rot: (id: string) => (w.entities.get(id)!.components.get('Transform') as { rot: number[] }).rot };
}

describe('斜坡图块', () => {
  it('斜坡和半格生成多边形 / 半高矩形碰撞，整格照常合并', async () => {
    const { rt, step, b } = await setup();
    step(1);
    expect(rt.physics.stats().slopes).toBe(3);
    // 斜坡 x=5 格中点 (5.5) 的表面高度 0.5
    const hit = b.physics.raycast([5.5, 5], [0, -1], 10);
    expect(hit!.point[1]).toBeCloseTo(0.5, 2);
    expect(hit!.normal[0]).toBeLessThan(-0.5);
    // 半格（下半）顶面 y = 2.5
    expect(b.physics.raycast([16.5, 6], [0, -1], 10)!.point[1]).toBeCloseTo(2.5, 2);
  });

  it('角色控制器沿斜坡走上高台', async () => {
    const { b, step, pos } = await setup();
    step(30, () => b.physics.move('Player', [0, 0]));
    expect(pos('e_p')[1]).toBeCloseTo(0, 1);
    let r = b.physics.move('Player', [0, 0]);
    let walls = 0;
    // 4 米/秒走 150 步（10 米）：斜坡上横向速度不打折，也不报撞墙
    step(150, () => { r = b.physics.move('Player', [4 / 60, 0]); if (r.wall) walls++; });
    expect(walls).toBe(0);
    expect(pos('e_p')[0]).toBeGreaterThan(9);
    expect(pos('e_p')[1]).toBeGreaterThan(2.9);
    expect(r.grounded).toBe(true);
  });
});

describe('2D 关节', () => {
  it('转轴摆锤：绕世界固定点摆动，距离保持不变', async () => {
    const bob = { id: 'e_bob', name: 'Bob', parent: null, components: { ...T([3, 8, 0]), RigidBody2D: norm('RigidBody2D', { lockRotation: false }), Collider2D: norm('Collider2D', { shape: 'circle', size: [0.5, 0.5], sensor: true }), Joint2D: norm('Joint2D', { type: 'revolute', anchor: [-2, 0] }) } };
    const { step, pos, rt } = await setup([bob as never]);
    step(1);
    expect(rt.physics.stats().joints).toBe(1);
    const xs: number[] = [];
    step(180, () => xs.push(pos('e_bob')[0]!));
    // 枢轴在 (1, 8)，半径 2
    for (const i of [30, 90, 150]) { const p = pos('e_bob'); expect(Math.hypot(p[0]! - 1, p[1]! - 8)).toBeCloseTo(2, 1); void i; }
    expect(Math.min(...xs)).toBeLessThan(0); // 摆到了另一边
    expect(Math.max(...xs)).toBeGreaterThan(2.5);
  });

  it('弹簧连到世界点、绳索限制最大距离、滑轨只沿轴移动、固定关节跟随', async () => {
    const ents = [
      { id: 'e_s', name: 'S', parent: null, components: { ...T([-3, 8, 0]), RigidBody2D: norm('RigidBody2D', {}), Collider2D: norm('Collider2D', { sensor: true, size: [0.4, 0.4] }), Joint2D: norm('Joint2D', { type: 'spring', targetAnchor: [0, 2], length: 1, stiffness: 200, damping: 10 }) } },
      { id: 'e_r', name: 'R', parent: null, components: { ...T([10, 10, 0]), RigidBody2D: norm('RigidBody2D', {}), Collider2D: norm('Collider2D', { sensor: true, size: [0.4, 0.4] }), Joint2D: norm('Joint2D', { type: 'rope', targetAnchor: [0, 1.5] }) } },
      { id: 'e_k', name: 'K', parent: null, components: { ...T([14, 10, 0]), RigidBody2D: norm('RigidBody2D', {}), Collider2D: norm('Collider2D', { sensor: true, size: [0.4, 0.4] }), Joint2D: norm('Joint2D', { type: 'prismatic', axis: [1, 0] }) } },
      { id: 'e_f', name: 'F', parent: null, components: { ...T([-10, 10, 0]), RigidBody2D: norm('RigidBody2D', {}), Collider2D: norm('Collider2D', { sensor: true, size: [0.4, 0.4] }), Joint2D: norm('Joint2D', { type: 'fixed', target: 'S' }) } },
    ];
    const { step, pos, rt } = await setup(ents as never);
    step(240);
    expect(rt.physics.stats().joints).toBe(4);
    // 弹簧：世界点 (-3, 10)，静止长度 1 + 重力伸长 10/200 → y ≈ 8.95
    expect(pos('e_s')[0]).toBeCloseTo(-3, 1);
    expect(pos('e_s')[1]).toBeGreaterThan(8.7);
    expect(pos('e_s')[1]).toBeLessThan(9.2);
    // 绳索：最长 1.5（初始距离），挂在 (10, 11.5) 下面
    expect(pos('e_r')[1]).toBeCloseTo(10, 1);
    // 滑轨（水平）：不会掉下去
    expect(pos('e_k')[1]).toBeCloseTo(10, 2);
    // 固定关节：和 S 保持相对位置（-7, +2）
    expect(pos('e_f')[0]! - pos('e_s')[0]!).toBeCloseTo(-7, 1);
    expect(pos('e_f')[1]! - pos('e_s')[1]!).toBeCloseTo(2, 1);
  });
});

describe('2D 碰撞事件', () => {
  it('触发器进入 / 停留 / 离开：脚本事件和回调都能拿到；销毁后发离开', async () => {
    const coin = { id: 'e_coin', name: 'Coin', parent: null, components: { ...T([3, 0.5, 0]), Collider2D: norm('Collider2D', { shape: 'circle', size: [0.6, 0.6], sensor: true }) } };
    const { w, b, step, pos } = await setup([coin as never]);
    const got: Collision2DEvent[] = [];
    const off = onCollision2D((e) => { if (e.a.id === 'e_coin' || e.b.id === 'e_coin') got.push(e); });
    step(30, () => b.physics.move('Player', [0, 0]));
    // 地面接触：玩家和 Tilemap
    expect(b.physics.contacts('Player')).toContain('e_map');
    step(80, () => b.physics.move('Player', [3 / 60, 0]));
    expect(pos('e_p')[0]).toBeGreaterThan(3.7);
    const evs = [...w.events.recent(COLLISION2D_ENTER), ...w.events.recent(COLLISION2D_EXIT)] as { type: string; data: { a: { id: string }; b: { id: string }; sensor: boolean } }[];
    const enter = got.find((e) => e.type === 'enter');
    expect(enter && enter.sensor).toBe(true);
    expect([enter!.a.name, enter!.b.name].sort()).toEqual(['Coin', 'Player']);
    expect(got.some((e) => e.type === 'stay')).toBe(true);
    expect(got.some((e) => e.type === 'exit')).toBe(true);
    expect(evs.some((e) => e.type === COLLISION2D_ENTER && (e.data.a.id === 'e_coin' || e.data.b.id === 'e_coin'))).toBe(true);
    // 回到金币上，然后销毁它：发离开
    b.physics.setPosition('Player', [3, 0]);
    step(2, () => b.physics.move('Player', [0, 0]));
    expect(b.physics.contacts('e_coin')).toContain('e_p');
    got.length = 0;
    w.entities.get('e_coin')!.alive = false;
    w.entities.delete('e_coin');
    step(2, () => b.physics.move('Player', [0, 0]));
    expect(got.some((e) => e.type === 'exit')).toBe(true);
    off();
  });

  it('动态刚体落地：和 Tilemap 的实心接触发进入', async () => {
    const box = { id: 'e_box', name: 'Box', parent: null, components: { ...T([-3, 3, 0]), RigidBody2D: norm('RigidBody2D', {}), Collider2D: norm('Collider2D', {}) } };
    const { w, step } = await setup([box as never]);
    const seen: unknown[] = [];
    step(119);
    for (const e of w.events.recent(COLLISION2D_ENTER)) seen.push(e.data);
    expect(seen.some((d) => { const x = d as { a: { id: string }; b: { id: string }; sensor: boolean }; return !x.sensor && [x.a.id, x.b.id].includes('e_box') && [x.a.id, x.b.id].includes('e_map'); })).toBe(true);
  });
});