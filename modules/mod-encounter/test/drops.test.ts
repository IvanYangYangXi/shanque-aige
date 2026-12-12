// mod-encounter 的掉落：击杀发生在 Encounter.Drops 之前或之后的系统里都能拿到金币（docs/09 第 11.5 节）
import { describe, expect, it } from 'vitest';
import { defineSystem, setProjectComponents, World, type ComponentDef, type SystemDef } from '../../../packages/core/src/index';
import { beginCollect, bindWorld, endCollect } from '../../../packages/sdk/src/host';
import { tableStore } from '../../../packages/tables/src/index';

// 模块只执行一次：第一次导入时收集组件和系统定义
const comps: ComponentDef[] = [];
const systems: SystemDef[] = [];
beginCollect({ component: (d) => comps.push(d), system: (d) => systems.push(d) });
const combat = await import('@aige/mod-combat');
const enc = await import('@aige/mod-encounter');
endCollect();

async function setup(killerOrder: 'before' | 'after') {
  setProjectComponents(comps);
  tableStore().replace({ enemies: [{ id: 'grunt', name: '步兵', hp: 10, gold: 7 }] }, false);
  const w = new World(1);
  bindWorld(w);
  const pick = (n: string) => systems.find((s) => s.name === n)!;
  const gold: number[] = [];
  const killer = defineSystem({ name: 'Test.Kill', phase: 'logic', [killerOrder]: ['Encounter.Drops'], query: [], update: ({ world }) => {
    for (const e of world.query(['EnemyTag'])) if (world.time.fixedFrame === 2) combat.dealDamage(world, e, { amount: 100, pure: true, hitstop: 0 } as never);
  } });
  const reader = defineSystem({ name: 'Test.Gold', phase: 'logic', after: ['Encounter.Drops', 'Test.Kill'], query: [], update: () => {
    for (const ev of (w.events.read('Test.Gold', 'reward.gold', w.time.fixedFrame) as { amount: number }[])) gold.push(ev.amount);
  } });
  w.addSystems([pick('Encounter.Drops'), pick('Combat.Death'), killer, reader]);
  const e = enc.spawnEnemy(w as never, 'grunt', [0, 0, 0], null)!;
  return { w, e, gold };
}

describe('mod-encounter 击杀掉落', () => {
  for (const order of ['before', 'after'] as const) {
    it('击杀系统排在 Encounter.Drops ' + (order === 'before' ? '之前' : '之后') + '：掉落 7 金币，只掉一次', async () => {
      const { w, e, gold } = await setup(order);
      for (let i = 0; i < 6; i++) w.stepFixed(1);
      expect(w.entities.has(e.id)).toBe(false);
      expect(gold).toEqual([7]);
      bindWorld(null);
      setProjectComponents([]);
    });
  }
});