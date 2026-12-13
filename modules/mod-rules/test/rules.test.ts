import { describe, expect, it } from 'vitest';
import { createMachine, previewRules, type RuleBook } from '../src/index';

function book(): RuleBook {
  return {
    initial: 'ready', states: ['ready', 'end'], values: { coins: 1 },
    rules: [
      { from: 'ready', on: 'buy', to: 'ready', when: [{ key: 'coins', min: 2 }], add: { coins: -2 }, queue: ['a', 'b'] },
      { from: 'ready', on: 'earn', to: 'ready', add: { coins: 1 } },
      { from: 'ready', on: 'a', to: 'ready', queue: ['c'], emit: ['paid'] },
      { from: 'ready', on: 'b', to: 'ready', emit: ['saved'] },
      { from: 'ready', on: 'c', to: 'end', emit: ['closed'] },
    ],
  };
}

describe('玩法规则', () => {
  it('条件未满足不会扣费，边界可达，内部事件按先进先出处理', () => {
    const out = previewRules(book(), ['buy', 'earn', 'buy', 'buy']);
    expect(out.steps[0]?.trace[0]).toMatchObject({ rule: null, blocked: [0] });
    expect(out.steps[0]?.values.coins).toBe(1);
    expect(out.steps[2]?.trace.map((r) => r.event)).toEqual(['buy', 'a', 'b', 'c']);
    expect(out.steps[2]?.emitted).toEqual(['paid', 'saved', 'closed']);
    expect(out.steps[3]?.emitted).toEqual([]);
    expect(out.values.coins).toBe(0);
  });

  it('实例、返回值和原始声明互相隔离', () => {
    const def = book();
    const a = createMachine(def), b = createMachine(def);
    def.rules.length = 0;
    a.send('earn').values.coins = 99;
    expect(a.snapshot().values.coins).toBe(2);
    expect(b.snapshot().values.coins).toBe(1);
  });

  it('内部事件有两个匹配项时，整个输入回滚并标出冲突规则', () => {
    const def = book();
    def.rules.push({ from: 'ready', on: 'c', to: 'ready' });
    const m = createMachine(def);
    m.send('earn');
    expect(() => m.send('buy')).toThrow(/rules\[5\].*rules\[4\]/);
    expect(m.snapshot()).toEqual({ state: 'ready', values: { coins: 2 } });
  });

  it('循环与整数溢出不污染状态', () => {
    const def = book();
    def.rules[1]!.queue = ['earn'];
    const m = createMachine(def);
    expect(() => m.send('earn')).toThrow(/64/);
    expect(m.snapshot().values.coins).toBe(1);
    const high = createMachine({ ...book(), values: { coins: Number.MAX_SAFE_INTEGER } });
    expect(() => high.send('earn')).toThrow(/安全整数/);
    expect(high.snapshot().values.coins).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('未知状态、事件、字段、计数器和无效区间都指向具体输入', () => {
    const make = (rule: object) => createMachine({ ...book(), rules: [{ ...book().rules[1]!, ...rule }] });
    expect(() => make({ to: 'missing' })).toThrow(/rules\[0\].to/);
    expect(() => make({ adds: {} })).toThrow(/adds/);
    expect(() => make({ add: { cash: 1 } })).toThrow(/cash/);
    expect(() => make({ when: [{ key: 'coins', min: 2, max: 1 }] })).toThrow(/when/);
    expect(() => make({ queue: ['absent'] })).toThrow(/queue/);
    expect(() => previewRules(book(), ['earn', 'typo'])).toThrow(/events\[1\]/);
    expect(() => previewRules(book(), Array(65).fill('earn'))).toThrow(/64/);
  });
});
