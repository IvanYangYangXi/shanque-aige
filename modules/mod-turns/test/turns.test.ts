import { expect, it } from 'vitest';
import { turnRules, createMachine } from '../src/index';

it('单阶段单轮只结算一次', () => {
  const m = createMachine(turnRules(['act'], 1));
  expect(m.send('next').emitted).toEqual(['round.end', 'turns.done']);
  expect(m.send('next').emitted).toEqual([]);
});

it('多轮可组合自己的选择、资源和通知', () => {
  const book = turnRules(['plan', 'act'], 2);
  book.values!.score = 0;
  book.rules.push({ from: 'act', on: 'choose', to: 'act', add: { score: 3 }, queue: ['next'] });
  const m = createMachine(book);
  m.send('next');
  expect(m.send('choose').values).toEqual({ round: 2, score: 3 });
  m.send('next');
  expect(m.send('choose')).toMatchObject({ state: 'done', values: { round: 2, score: 6 } });
});

it('拒绝空阶段、重复名称、保留名和非法轮数', () => {
  for (const phases of [[], ['done'], ['plan', 'plan']]) expect(() => turnRules(phases, 1)).toThrow();
  for (const n of [0, -1, 0.1, Infinity]) expect(() => turnRules(['act'], n)).toThrow();
});
