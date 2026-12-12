// run_input 的 also / moveTo space / 世界坐标、run_eval 的 camera、Bot 的 space（docs/07 第 8.2、8.3 节，docs/04 第 11.3 节）
import { afterEach, describe, expect, it } from 'vitest';
import { defineSystem, moveInputFor, provideServices, services, World } from '@aige/core';
import { InputDriver, validateSteps } from '../src/inject';
import { evaluateExpr } from '../src/evaluate';
import { cameraState } from '../src/camera-state';
import { checkEvalExpr } from '../../scripting/src/evalcheck';
import { BotRunner } from '../../sim/src/bot';

interface Rec { frame: number; move: [number, number]; jump: boolean; dash: boolean }

function recorder(w: World): Rec[] {
  const out: Rec[] = [];
  w.addSystem(defineSystem({ name: 'Rec', phase: 'logic', query: [], update: () => { out.push({ frame: w.time.fixedFrame, move: w.input.axis2('move'), jump: w.input.pressed('jump'), dash: w.input.held('dash') }); } }));
  return out;
}
const run = (w: World, d: InputDriver) => { for (let i = 0; i < 2000 && !d.completed; i++) w.stepFixed(1); };

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });

describe('run_input 同时注入多个动作（also）', () => {
  it('hold move 的同时第一个固定步按下 jump：jump 只 pressed 一次，move 整段保持', () => {
    const w = new World(1);
    const rec = recorder(w);
    const d = new InputDriver(w, [{ do: 'hold', action: 'move', value: [0, 1], seconds: 0.5, also: { jump: true, dash: 'hold' } }]);
    run(w, d);
    expect(d.results[0]).toMatchObject({ status: 'done', frames: 30 });
    // 第 31 步是序列结束后的那一步（注入已撤销）
    const held = rec.slice(0, 30);
    expect(held[0]).toMatchObject({ move: [0, 1], jump: true, dash: true });
    expect(rec.filter((r) => r.jump)).toHaveLength(1);
    expect(held.every((r) => r.move[1] === 1 && r.dash)).toBe(true);
    expect(rec[30]).toMatchObject({ move: [0, 0], dash: false });
  });

  it('settle：无头推进时 wait 0.5 秒正好 30 个固定步（不为“发现结束”多跑一步）', () => {
    const w = new World(1);
    const d = new InputDriver(w, [{ do: 'hold', action: 'move', value: [1, 0], seconds: 0.25 }, { do: 'wait', seconds: 0.25 }]);
    for (let i = 0; i < 100; i++) { d.settle(); if (d.completed) break; w.stepFixed(1); }
    expect(d.completed).toBe(true);
    expect(w.time.fixedFrame).toBe(30);
    expect(d.results.map((r) => r.frames)).toEqual([15, 15]);
  });

  it('串行 hold → press 时起跳那一步 move 为 0（also 解决的问题）', () => {
    const w = new World(1);
    const rec = recorder(w);
    run(w, new InputDriver(w, [{ do: 'hold', action: 'move', value: [0, 1], seconds: 0.1 }, { do: 'press', action: 'jump' }]));
    const j = rec.find((r) => r.jump)!;
    expect(j.move).toEqual([0, 0]);
  });

  it('校验 also：动作不存在、值类型不对、和主动作重复', () => {
    const w = new World(1);
    const issues = validateSteps(w, [
      { do: 'hold', action: 'move', value: [0, 1], seconds: 1, also: { fly: true, jump: 2 as never, move: [1, 0] } },
      { do: 'moveTo', entity: 'nobody', to: [0, 0, 0], space: 'screen' as never },
    ]);
    const paths = issues.map((i) => i.path);
    expect(paths).toContain('steps[0].also.fly');
    expect(paths).toContain('steps[0].also.jump');
    expect(paths).toContain('steps[0].also.move');
    expect(paths).toContain('steps[1].space');
  });
});

describe('moveTo 的坐标空间和世界坐标', () => {
  it('moveInputFor 是第三人称移动公式的逆运算；yaw = 0 时等于俯视映射', () => {
    for (const [dx, dz, yaw] of [[1, 0, 0], [0, -1, 0], [3, 4, 37], [-2, 1, -120], [0.5, -0.2, 200]] as const) {
      const [ix, iy] = moveInputFor(dx, dz, yaw);
      const r = (yaw * Math.PI) / 180;
      const wx = Math.cos(r) * ix - Math.sin(r) * iy, wz = -Math.sin(r) * ix - Math.cos(r) * iy;
      const len = Math.hypot(dx, dz);
      expect(wx).toBeCloseTo(dx / len, 9);
      expect(wz).toBeCloseTo(dz / len, 9);
    }
    expect(moveInputFor(0, -2)).toEqual([0, 1]);
    expect(moveInputFor(0, 0, 45)).toEqual([0, 0]);
  });

  it('space=camera 按 camera.yaw() 换算；默认 world', () => {
    restore = provideServices({ camera: { ...services.camera, yaw: () => 90 } });
    const w = new World(1);
    w.spawn({ name: 'P', components: { Transform: { pos: [0, 0, 0] } } });
    const rec = recorder(w);
    const dc = new InputDriver(w, [{ do: 'moveTo', entity: 'P', to: [0, 0, -5], timeout: 0.05 }]);
    w.stepFixed(1);
    dc.abort();
    expect(rec[0]!.move[0]).toBeCloseTo(0, 9);
    expect(rec[0]!.move[1]).toBeCloseTo(1, 9);
    const dd = new InputDriver(w, [{ do: 'moveTo', entity: 'P', to: [0, 0, -5], timeout: 0.05, space: 'camera', also: { jump: true } }]);
    w.stepFixed(1);
    dd.abort();
    // yaw 90：前方 = 世界 -X，右方 = 世界 -Z → 朝 -Z 走就是向右推
    expect(rec[1]!.move[0]).toBeCloseTo(1, 9);
    expect(rec[1]!.move[1]).toBeCloseTo(0, 9);
    expect(rec[1]!.jump).toBe(true);
  });

  it('子实体按世界坐标判断到达（预制体实例里的门）', () => {
    const w = new World(1);
    const parent = w.spawn({ name: 'Room', components: { Transform: { pos: [10, 0, 0], rot: [0, 90, 0] } } });
    w.spawn({ name: 'Door', parent, components: { Transform: { pos: [0, 0, -2] } } });
    w.spawn({ name: 'P', components: { Transform: { pos: [8, 0, 0] } } });
    const d = new InputDriver(w, [{ do: 'moveTo', entity: 'P', to: 'Door', tolerance: 0.3, timeout: 1 }]);
    w.stepFixed(1);
    // Room 绕 Y 转 90°：本地 -Z 指向世界 -X，所以门在世界 [8, 0, 0]，已经到达
    expect(d.results[0]).toMatchObject({ status: 'done', finalDistance: 0 });
  });
});

describe('run_eval 的 camera 和 Bot 的 space', () => {
  it('camera：yaw 来自 camera.yaw()，pitch / position / forward 来自主相机实体', () => {
    restore = provideServices({ camera: { ...services.camera, yaw: () => 30 } });
    const w = new World(1);
    w.spawn({ name: 'MainCamera', components: { Transform: { pos: [0, 5, 10], rot: [-30, 0, 0] }, Camera: { main: true } } });
    const c = cameraState(w);
    expect(c.entity).toBe('MainCamera');
    expect(c.yaw).toBe(30);
    expect(c.pitch).toBeCloseTo(30, 3);
    expect(c.position).toEqual([0, 5, 10]);
    expect(c.forward![1]).toBeCloseTo(-0.5, 3);
    expect(checkEvalExpr('camera.yaw + camera.pitch')).toEqual([]);
    expect(evaluateExpr(w, '[camera.yaw, camera.position[1]]').value).toEqual([30, 5]);
    expect(evaluateExpr(new World(2), 'camera').value).toMatchObject({ entity: null, position: null });
  });

  it('Bot.moveTo(space=camera) 和 run_input 用同一个公式', () => {
    restore = provideServices({ camera: { ...services.camera, yaw: () => 90 } });
    const w = new World(1);
    w.spawn({ name: 'Player', components: { Transform: { pos: [0, 0, 0] } } });
    const rec = recorder(w);
    const bot = new BotRunner(w, { name: 't', think: (b) => { b.moveTo([0, 0, -5], { space: 'camera' }); } });
    w.stepFixed(1);
    bot.detach();
    expect(rec[0]!.move[0]).toBeCloseTo(1, 9);
    expect(rec[0]!.move[1]).toBeCloseTo(0, 9);
  });
});