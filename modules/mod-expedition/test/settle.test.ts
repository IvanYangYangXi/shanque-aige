import { it, expect } from 'vitest';
import { settleCargo } from '../src';
it('bank only on return; lose worn cargo only on failure', () => {
  const s = { cash: 5, ore: 1, bag: ['safe'], kit: [['worn', null], [], []] };
  const run = { cash: 10, ore: 2, stash: ['new'], kills: 3, stations: 1, d: 1 };
  expect(settleCargo(s, run, false)).toMatchObject({ losses: 1, next: { ...s, kit: [[], [], []] } });
  expect(settleCargo(s, run, true).next).toEqual({ ...s, cash: 98, ore: 3, bag: ['safe', 'new'] });
  expect(s.bag).toEqual(['safe']);
});
