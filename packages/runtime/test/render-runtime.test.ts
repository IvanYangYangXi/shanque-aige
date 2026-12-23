// 渲染车道的单元测试：档位检测、调速器（动态分辨率、自动降档）、帧时间统计、物理查询和角色控制器、服务注入。
import { describe, expect, it } from 'vitest';
import { applyEdit, createScene, provideServices, services, World } from '@aige/core';
import { createPhysicsSystem, initPhysics } from '../src/physics';
import { detectTier, FrameTimes, PerfGovernor, TIER_SETTINGS } from '../src/perf';

describe('性能档位', () => {
  it('按 GPU 名称、后端、内存、触屏判断档位', () => {
    expect(detectTier({ backend: 'WebGPU', gpu: 'nvidia / blackwell / NVIDIA GeForce RTX 5080', touch: false }).tier).toBe('T3');
    expect(detectTier({ backend: 'WebGPU', gpu: 'NVIDIA GeForce RTX 3060', touch: false }).tier).toBe('T2');
    expect(detectTier({ backend: 'WebGPU', gpu: 'NVIDIA GeForce GTX 1660 SUPER', touch: false }).tier).toBe('T2');
    expect(detectTier({ backend: 'WebGPU', gpu: 'intel / xe-lp / Intel(R) Iris(R) Xe Graphics', touch: false }).tier).toBe('T1');
    expect(detectTier({ backend: 'WebGL2', gpu: 'ANGLE (Qualcomm, Adreno (TM) 650, OpenGL ES 3.2)', touch: true }).tier).toBe('T0');
    // WebGL2 最高 T1；内存 ≤4GB 最高 T1；触屏最高 T0
    const gl = detectTier({ backend: 'WebGL2', gpu: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11)', touch: false });
    expect(gl.tier).toBe('T1');
    expect(gl.reasons.join()).toContain('WebGL2');
    expect(detectTier({ backend: 'WebGPU', gpu: 'NVIDIA GeForce RTX 4080', memoryGB: 4, touch: false }).tier).toBe('T1');
    expect(detectTier({ backend: 'WebGPU', gpu: 'NVIDIA GeForce RTX 4080', touch: true }).tier).toBe('T0');
  });

  it('基准测试太慢时逐档下调', () => {
    // T3 目标 60fps：16.7ms × 1.25 ≈ 20.8ms；T1 目标 30fps：41.7ms
    expect(detectTier({ backend: 'WebGPU', gpu: 'NVIDIA GeForce RTX 4080', touch: false, benchMs: 16 }).tier).toBe('T3');
    expect(detectTier({ backend: 'WebGPU', gpu: 'NVIDIA GeForce RTX 4080', touch: false, benchMs: 30 }).tier).toBe('T1');
    expect(detectTier({ backend: 'WebGPU', gpu: 'NVIDIA GeForce RTX 4080', touch: false, benchMs: 60 }).tier).toBe('T0');
  });

  it('档位表和 tiers.md 一致（抽查）', () => {
    expect(TIER_SETTINGS.T0.resolution).toEqual([0.6, 1]);
    expect(TIER_SETTINGS.T1.shadow.cascades).toBe(2);
    expect(TIER_SETTINGS.T3.shadow.mapSize).toBe(4096);
    expect(TIER_SETTINGS.T2.budget.drawCalls).toBe(1000);
    expect(TIER_SETTINGS.T0.vegetationDensity).toBe(0.3);
  });

  it('动态分辨率：慢帧降分辨率，快帧回升，不超出档位范围', () => {
    const g = new PerfGovernor(TIER_SETTINGS.T0);
    g.autoDowngrade = false;
    for (let i = 0; i < 200; i++) g.tick(50); // 20fps，目标 30
    expect(g.scale).toBe(0.6);
    for (let i = 0; i < 400; i++) g.tick(16);
    expect(g.scale).toBe(1);
  });

  it('强制档位不降级，切回自动后重新累计低帧时间', () => {
    const g = new PerfGovernor(TIER_SETTINGS.T2, {}, false);
    for (let i = 0; i < 400; i++) g.tick(30);
    expect(g.settings.tier).toBe('T2');
    g.autoDowngrade = true;
    g.setTier(TIER_SETTINGS.T2);
    for (let i = 0; i < 120; i++) g.tick(30);
    expect(g.settings.tier).toBe('T2');
    for (let i = 0; i < 60; i++) g.tick(30);
    expect(g.settings.tier).toBe('T1');
  });

  it('连续 5 秒低于目标 80% 时降一档，并通知', () => {
    const events: string[] = [];
    const g = new PerfGovernor(TIER_SETTINGS.T2, { onDowngrade: (f, t, r) => events.push(f + '>' + t + ':' + r) });
    for (let i = 0; i < 100; i++) g.tick(25); // 2.5 秒 40fps（低于 48）
    expect(events).toEqual([]);
    for (let i = 0; i < 120; i++) g.tick(25); // 累计 5.5 秒
    expect(events.length).toBe(1);
    expect(events[0]).toMatch(/^T2>T1:连续 5 秒/);
    expect(g.settings.tier).toBe('T1');
    // T1 目标 30fps，40fps 已满足：不再继续降
    for (let i = 0; i < 400; i++) g.tick(25);
    expect(events.length).toBe(1);
  });

  it('帧时间统计：平均和 P99', () => {
    const f = new FrameTimes(100);
    for (let i = 0; i < 99; i++) f.push(10);
    f.push(50);
    const s = f.summary();
    expect(s.samples).toBe(100);
    expect(s.p99).toBe(10);
    expect(s.max).toBe(50);
    expect(s.avg).toBeCloseTo(10.4, 5);
    for (let i = 0; i < 50; i++) f.push(20); // 环形覆盖
    expect(f.summary().samples).toBe(100);
  });
});

describe('物理查询和角色控制器（无头）', () => {
  async function setup() {
    const R = await initPhysics();
    const doc = createScene();
    const r = applyEdit(doc, [
      { op: 'create', name: 'Ground', components: { Transform: { pos: [0, -0.5, 0] }, Primitive: { size: [40, 1, 40] }, RigidBody: { type: 'fixed' }, Collider: {} } },
      { op: 'create', ref: 'wall', name: 'Wall', components: { Transform: { pos: [5, 1, 0] }, Primitive: { size: [1, 2, 10] }, Collider: {} } },
      { op: 'create', ref: 'zone', name: 'Zone', components: { Transform: { pos: [-5, 1, 0] }, Primitive: { size: [2, 2, 2] }, Collider: { sensor: true } } },
      { op: 'create', ref: 'hero', name: 'Hero', components: { Transform: { pos: [0, 1, 0] }, Collider: { shape: 'capsule', size: [0.8, 1.8, 0.8] }, CharacterController: {} } },
    ]);
    const w = World.fromScene(doc);
    const ph = createPhysicsSystem(R);
    w.addSystem(ph);
    w.stepFixed(2);
    return { w, ph, refs: r.refs };
  }

  it('射线和重叠查询返回实体，默认排除仅触发碰撞体', async () => {
    const { w, ph, refs } = await setup();
    const hit = ph.api.raycast([0, 1, 0], [1, 0, 0], 50, { exclude: ['Hero'] });
    expect(hit?.entity).toBe(refs.wall);
    expect(hit!.distance).toBeCloseTo(4.5, 1);
    expect(hit!.normal[0]).toBeCloseTo(-1, 3);
    expect(ph.api.raycast([0, 1, 0], [-1, 0, 0], 50, { exclude: ['Hero'] })).toBeNull();
    expect(ph.api.raycast([0, 1, 0], [-1, 0, 0], 50, { exclude: ['Hero'], sensors: true })?.entity).toBe(refs.zone);
    expect(ph.api.overlapSphere([-5, 1, 0], 0.5, { sensors: true })).toEqual([refs.zone]);
    expect(ph.api.overlapBox([5, 1, 0], [1, 1, 1])).toContain(refs.wall);
    w.dispose();
  });

  it('角色控制器：受重力落地、被墙挡住', async () => {
    const { w, ph, refs } = await setup();
    let grounded = false;
    for (let i = 0; i < 90; i++) { grounded = ph.api.move('Hero', [0, 0, 0]).grounded; w.stepFixed(1); }
    expect(grounded).toBe(true);
    const tr = () => w.handle(refs.hero!)!.get<{ pos: number[] }>('Transform').pos;
    expect(tr()[1]).toBeGreaterThan(0.85); // 胶囊中心在实体原点，高 1.8：站在地面上时 y ≈ 0.9
    expect(tr()[1]).toBeLessThan(1);
    let hits: string[] = [];
    for (let i = 0; i < 120; i++) { const m = ph.api.move('Hero', [0.1, 0, 0]); hits = [...new Set([...hits, ...m.hits])]; w.stepFixed(1); }
    expect(tr()[0]).toBeLessThan(4.2); // 墙在 x=4.5，胶囊半径 0.4
    expect(tr()[0]).toBeGreaterThan(3.5);
    expect(hits).toContain(refs.wall);
    ph.api.setPosition('Hero', [0, 3, 0]);
    expect(tr()).toEqual([0, 3, 0]);
    w.dispose();
  });

  it('角色控制器：jump 设置竖直速度，按重力升到 v²/2g 后落回地面', async () => {
    const { w, ph, refs } = await setup();
    for (let i = 0; i < 90; i++) { ph.api.move('Hero', [0, 0, 0]); w.stepFixed(1); }
    const tr = () => w.handle(refs.hero!)!.get<{ pos: number[] }>('Transform').pos;
    const y0 = tr()[1]!;
    expect(ph.api.jump('Hero', Math.sqrt(2 * 20 * 1.5))).toBe(true); // 默认重力 20，期望跳 1.5 米
    let top = y0, grounded = true, airFrames = 0;
    for (let i = 0; i < 120; i++) { const m = ph.api.move('Hero', [0, 0, 0]); grounded = m.grounded; if (!grounded) airFrames++; top = Math.max(top, tr()[1]!); w.stepFixed(1); }
    expect(top - y0).toBeGreaterThan(1.35);
    expect(top - y0).toBeLessThan(1.6);
    expect(airFrames).toBeGreaterThan(40);
    expect(grounded).toBe(true);
    expect(Math.abs(tr()[1]! - y0)).toBeLessThan(0.05);
    expect(ph.api.jump('Wall', 5)).toBe(false);
    w.dispose();
  });
});

describe('运行时服务注入', () => {
  it('没有注入时用无头实现；注入后转到实现，恢复后回到无头', async () => {
    await services.save.set('k', { a: 1 });
    expect(await services.save.get('k')).toEqual({ a: 1 });
    expect(services.physics.raycast([0, 0, 0], [1, 0, 0])).toBeNull();
    const calls: string[] = [];
    const restore = provideServices({ audio: { ...services.audio, play: (c) => { calls.push(c); return { id: 1, stop() {}, setVolume() {}, playing: true }; } } });
    services.audio.play('a_test');
    expect(calls).toEqual(['a_test']);
    restore();
    services.audio.play('a_test2');
    expect(calls).toEqual(['a_test']);
  });

  it('无头实现：camera.yaw 累加 orbit，physics.jump 返回 false', () => {
    const y0 = services.camera.yaw();
    services.camera.orbit(30, 0);
    expect(services.camera.yaw()).toBe(y0 + 30);
    services.camera.orbit(-30, 0);
    expect(services.physics.jump('Hero', 5)).toBe(false);
  });
});
