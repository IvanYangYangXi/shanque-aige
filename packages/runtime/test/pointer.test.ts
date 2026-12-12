// 鼠标指向的世界坐标（input.pointer / pointerRay / pointerGround）和 run_input 的 pointer 注入（docs/04 第 13.2.6 节、docs/07 第 8.2 节）
import { describe, expect, it } from 'vitest';
import { defineSystem, rayGround, screenToRay, worldToScreen, World, type PointerCamera, type Vec3 } from '@aige/core';
import { InputDriver, validateSteps } from '../src/inject';

/** 相机在 (0, 10, 10)，绕 X 轴俯视 45°，垂直视野 60° */
function withCamera(w: World): void {
  w.entities.set('cam', { id: 'cam', name: 'Cam', parent: null, tags: [], components: new Map<string, Record<string, unknown>>([['Transform', { pos: [0, 10, 10], rot: [-45, 0, 0], scale: [1, 1, 1] }], ['Camera', { fov: 60, near: 0.1, far: 500, main: true }]]) });
}
const close = (a: Vec3 | null, b: Vec3, eps = 1e-6) => { expect(a).not.toBeNull(); for (let i = 0; i < 3; i++) expect(Math.abs(a![i]! - b[i]!)).toBeLessThan(eps); };

describe('指针数学', () => {
  const cam: PointerCamera = { matrix: [1, 0, 0, 0, 0, Math.SQRT1_2, -Math.SQRT1_2, 0, 0, Math.SQRT1_2, Math.SQRT1_2, 0, 0, 10, 10, 1], fov: 60 };
  it('视口中心的射线沿相机前方，和地面交在 (0, 0, 0)', () => {
    const r = screenToRay(cam, 400, 300, 800, 600)!;
    close(r.dir, [0, -Math.SQRT1_2, -Math.SQRT1_2]);
    close(rayGround(r, 0), [0, 0, 0]);
  });
  it('世界 → 屏幕 → 射线 → 地面 往返一致；相机后面的点投影为 null', () => {
    const p: Vec3 = [3.5, 0, -2];
    const s = worldToScreen(cam, p, 800, 600)!;
    close(rayGround(screenToRay(cam, s[0], s[1], 800, 600)!, 0), p, 1e-6);
    expect(worldToScreen(cam, [0, 10, 30], 800, 600)).toBeNull();
  });
  it('平行或背向平面时没有交点', () => {
    expect(rayGround({ origin: [0, 5, 0], dir: [1, 0, 0] }, 0)).toBeNull();
    expect(rayGround({ origin: [0, 5, 0], dir: [0, 1, 0] }, 0)).toBeNull();
  });
});

describe('InputState 指针', () => {
  it('无头（没有鼠标、没有注入）：pointer / pointerRay / pointerGround 都是 null', () => {
    const w = new World(1);
    withCamera(w);
    w.stepFixed(1);
    expect(w.input.pointer()).toBeNull();
    expect(w.input.pointerRay()).toBeNull();
    expect(w.input.pointerGround()).toBeNull();
  });
  it('真实鼠标：按主相机算射线，下一个固定步生效；离开视口后为 null', () => {
    const w = new World(1);
    withCamera(w);
    w.input.setPointer(400, 300, 800, 600);
    expect(w.input.pointerGround()).toBeNull(); // 还没到下一步
    w.stepFixed(1);
    expect(w.input.pointer()).toEqual([400, 300]);
    close(w.input.pointerGround(0), [0, 0, 0]);
    w.input.clearPointer();
    w.stepFixed(1);
    expect(w.input.pointer()).toBeNull();
  });
  it('没有主相机时只有屏幕坐标', () => {
    const w = new World(1);
    w.input.setPointer(10, 20, 800, 600);
    w.stepFixed(1);
    expect(w.input.pointer()).toEqual([10, 20]);
    expect(w.input.pointerGround()).toBeNull();
  });
});

describe('run_input 的 pointer', () => {
  const rec = (w: World) => {
    const out: Array<{ g: Vec3 | null; place: boolean }> = [];
    w.input.setConfig({ format: 'aige.input/1', actions: { move: { type: 'axis2', keys: [] }, place: { type: 'button', keys: ['Mouse0'] } } });
    w.addSystem(defineSystem({ name: 'Rec', phase: 'logic', query: [], update: () => { out.push({ g: w.input.pointerGround(0), place: w.input.pressed('place') }); } }));
    return out;
  };
  it('{ do: "pointer", world } 之后 press 在同一点点击；有相机时射线从相机出发、交点就是这一点', () => {
    const w = new World(1);
    withCamera(w);
    const out = rec(w);
    const d = new InputDriver(w, [{ do: 'pointer', world: [2, 0, -3] }, { do: 'press', action: 'place' }, { do: 'wait', seconds: 0.05 }]);
    for (let i = 0; i < 20 && !d.completed; i++) { d.settle(); if (d.completed) break; w.stepFixed(1); }
    const click = out.find((r) => r.place)!;
    close(click.g, [2, 0, -3], 1e-6);
    expect(w.input.pointerRay()?.origin).toEqual([0, 10, 10]);
    // 指针在整段里保持
    expect(out.every((r) => r.g !== null)).toBe(true);
  });
  it('步骤上的 pointer 字段；没有相机（无头）时竖直向下穿过这一点；序列结束后清除', () => {
    const w = new World(1);
    const out = rec(w);
    const d = new InputDriver(w, [{ do: 'press', action: 'place', pointer: [5, 0, 1] }, { do: 'hold', action: 'move', value: [0, 0], seconds: 0.05, pointer: [-1, 0, 4] }]);
    for (let i = 0; i < 20 && !d.completed; i++) w.stepFixed(1);
    close(out[0]!.g, [5, 0, 1]);
    expect(out[0]!.place).toBe(true);
    close(out[out.length - 2]!.g, [-1, 0, 4]);
    w.stepFixed(1);
    expect(w.input.pointerGround()).toBeNull();
  });
  it('校验：pointer 步骤要 world，pointer 字段必须是 [x, y, z]', () => {
    const w = new World(1);
    expect(validateSteps(w, [{ do: 'pointer' } as never]).map((i) => i.path)).toEqual(['steps[0].world']);
    expect(validateSteps(w, [{ do: 'wait', seconds: 0.1, pointer: [1, 2] as never }]).map((i) => i.path)).toEqual(['steps[0].pointer']);
    expect(validateSteps(w, [{ do: 'pointer', world: null }, { do: 'pointer', world: [0, 0, 0], seconds: 0.5 }])).toEqual([]);
  });
});
