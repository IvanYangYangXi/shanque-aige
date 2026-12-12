import { describe, expect, it } from 'vitest';
import { AnimGraphState, defineAnimGraph, getAnimGraph, validateAnimGraph, type AnimGraphDef } from '../src/anim-graph';

const def: AnimGraphDef = {
  name: 'Locomotion',
  params: { speed: 0, grounded: true, attack: 'trigger' },
  initial: 'move',
  states: {
    move: { blend: { param: 'speed', clips: [{ clip: 'Idle', at: 0 }, { clip: 'Walk', at: 1 }, { clip: 'Run', at: 3 }] } },
    jump: { clip: 'Jump', loop: false },
    act: { clip: 'Attack', loop: false, events: [{ time: 0.5, name: 'hit' }] },
  },
  transitions: [
    { from: '*', to: 'jump', when: [{ param: 'grounded', op: 'false' }], duration: 0.1 },
    { from: 'jump', to: 'move', when: [{ param: 'grounded', op: 'true' }] },
    { from: 'move', to: 'act', when: [{ param: 'attack', op: 'trigger' }], duration: 0 },
    { from: 'act', to: 'move', exitTime: 1 },
  ],
};
const durations: Record<string, number> = { Idle: 2, Walk: 1, Run: 0.6, Jump: 0.8, Attack: 1 };

describe('动画图', () => {
  it('校验：引用不存在的状态和参数会报错', () => {
    expect(validateAnimGraph(def)).toEqual([]);
    expect(validateAnimGraph({ name: 'x', initial: 'a', states: { a: { clip: 'A' } }, transitions: [{ from: 'a', to: 'b', when: [{ param: 'p', op: 'true' }] }] }).length).toBe(2);
    expect(() => defineAnimGraph({ name: 'bad', initial: 'none', states: {} })).toThrow(/initial/);
    defineAnimGraph(def);
    expect(getAnimGraph('Locomotion')).toBe(def);
  });

  it('一维混合按参数插值权重', () => {
    const g = new AnimGraphState(def, (c) => durations[c] ?? 1);
    expect(g.weights()).toEqual([expect.objectContaining({ clip: 'Idle', weight: 1 })]);
    g.setParam('speed', 2);
    const w = Object.fromEntries(g.weights().map((x) => [x.clip, x.weight]));
    expect(w.Walk).toBeCloseTo(0.5);
    expect(w.Run).toBeCloseTo(0.5);
    expect(() => g.setParam('nope', 1)).toThrow(/没有参数/);
  });

  it('条件过渡、淡入淡出、触发器消耗、exitTime 和动画事件', () => {
    const g = new AnimGraphState(def, (c) => durations[c] ?? 1);
    g.setParam('grounded', false);
    g.update(1 / 60);
    expect(g.current.state).toBe('jump');
    // 淡入 0.1 秒：中途两边都有权重
    g.update(0.05);
    const mid = Object.fromEntries(g.weights().map((x) => [x.clip, x.weight]));
    expect(mid.Jump).toBeGreaterThan(0.3);
    expect(mid.Idle).toBeGreaterThan(0.1);
    g.update(0.1);
    expect(g.weights().map((x) => x.clip)).toEqual(['Jump']);
    g.setParam('grounded', true);
    g.update(1 / 60);
    expect(g.current.state).toBe('move');
    g.trigger('attack');
    g.update(1 / 60);
    expect(g.current.state).toBe('act');
    expect(g.getParam('attack')).toBeUndefined(); // 触发器已消耗
    const events: string[] = [];
    for (let i = 0; i < 50; i++) events.push(...g.update(1 / 60));
    expect(events).toEqual(['hit']);
    for (let i = 0; i < 20; i++) g.update(1 / 60);
    expect(g.current.state).toBe('move'); // exitTime = 1 后回到 move
  });

  it('play 直接切状态，速度倍率影响时间', () => {
    const g = new AnimGraphState(def, (c) => durations[c] ?? 1);
    g.play('act', 0);
    g.update(0.25, 2);
    expect(g.normalizedTime()).toBeCloseTo(0.5);
    expect(() => g.play('nope')).toThrow();
  });
});
