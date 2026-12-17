import { expect, test } from 'vitest';
import { createRequire } from 'node:module';
// Template tsconfigs inherit the generated project config only after "aige new".
// Node 24 can load the pure, erasable TS rules without generating files in templates/.
const { fresh, till, sleep, trade, mature, unlocked } = createRequire(import.meta.url)('../../../templates/farm-3d/scripts/rules.ts') as typeof import('../../../templates/farm-3d/scripts/rules');

test('only watered days count, and strawberries regrow after picking',()=>{
  const s=fresh();trade(s,'buy',3);
  till(s,0,0);till(s,0,1);sleep(s);
  expect(s.beds[0].age).toBe(0);
  for(let i=0;i<4;i++){till(s,0,2);sleep(s);}
  expect(mature(s.beds[0])).toBe(true);
  till(s,0,0);
  expect([s.bag[3],s.beds[0].age,s.beds[0].plant]).toEqual([1,2,3]);
});
test('construction, recipes and daily deliveries debit once',()=>{
  const s=fresh();
  expect(trade(s,'build',1)).toBeUndefined();
  expect(s.coins).toBe(160);
  s.coins=1100;s.wood=15;s.stone=12;
  for(const i of [1,2,3,4])trade(s,'build',i);
  expect(unlocked(s,18)).toBe(true);expect(unlocked(s,27)).toBe(false);
  s.bag[3]=1;s.bag[6]=1;expect(trade(s,'cook',3)).toBeUndefined();
  s.bag[3]++;trade(s,'cook',3);trade(s,'deliver',2);
  expect(trade(s,'deliver',2)).toBeUndefined();
  expect([s.bag[3],s.bag[6],s.bag[10],s.rating]).toEqual([0,0,0,435]);
  sleep(s);expect([s.eggs,s.honey,s.delivered[2]]).toEqual([1,1,false]);
});
