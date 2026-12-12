import { describe, expect, it } from 'vitest';
import { rollOffer, type RewardRow } from '@aige/mod-reward';
import { computeStats } from '@aige/mod-status';
import { scoreOptions } from '@aige/mod-ai';
import { seeded } from '@aige/mod-combat';
import { scoreReward } from '@aige/mod-bot';

const rows: RewardRow[] = [
  { id: 'a', name: 'A', rarity: 'common', kind: 'stat', stat: 'damageMul', value: 0.1, maxPicks: 2 },
  { id: 'b', name: 'B', rarity: 'rare', kind: 'heal', value: 10 },
  { id: 'c', name: 'C', rarity: 'epic', kind: 'stat', stat: 'critMult', value: 0.5, requires: ['a'] },
  { id: 'd', name: 'D', rarity: 'common', kind: 'gold', value: 10, excludes: ['b'] },
  { id: 'e', name: 'E', rarity: 'legendary', kind: 'stat', stat: 'speedMul', value: 0.2, minDepth: 3 },
];

describe('奖励三选一（mod-reward）', () => {
  it('不重复、满足前置条件、次数上限和深度', () => {
    for (let s = 1; s < 40; s++) {
      const o = rollOffer(rows, [], 0, seeded(s));
      expect(new Set(o).size).toBe(o.length);
      expect(o).not.toContain('c'); // 需要先拿 a
      expect(o).not.toContain('e'); // 深度不够
    }
    expect(rollOffer(rows, ['a', 'a', 'b'], 5, seeded(1), 5).sort()).toEqual(['c', 'e']); // a 拿满 2 次，b 拿过，d 被 b 排除
  });
  it('同一个随机序列得到同样的选项', () => {
    expect(rollOffer(rows, [], 4, seeded(9))).toEqual(rollOffer(rows, [], 4, seeded(9)));
  });
});

describe('属性修饰（mod-status）', () => {
  it('基础值 + 状态层数叠加，下限保护', () => {
    const def = (id: string) => (id === 'rage' ? { id, duration: 0, modifiers: { damageMul: 0.12 } } : id === 'chill' ? { id, duration: 2, modifiers: { speedMul: -0.4 } } : undefined);
    const s = computeStats({ damageMul: 0.1 }, [{ id: 'rage', stacks: 3, left: 1, source: null, tick: 1 }, { id: 'chill', stacks: 1, left: 1, source: null, tick: 1 }], def);
    expect(s.damageMul).toBeCloseTo(1 + 0.1 + 0.36);
    expect(s.speedMul).toBeCloseTo(0.6);
    expect(computeStats({ speedMul: -5 }, [], def).speedMul).toBe(0.1);
  });
});

describe('效用 AI（mod-ai）', () => {
  const b = { behavior: 'ranged', attackRange: 9, preferredDistance: 7, aggression: 1 };
  it('远程：太近时后退，距离合适时射击', () => {
    expect(scoreOptions(b, 2, [1, 0], 1, { attack: true, special: false, cast: false }, 1)[0]!.name).toBe('retreat');
    expect(scoreOptions(b, 7.5, [1, 0], 1, { attack: true, special: false, cast: false }, 1)[0]!.slot).toBe('attack');
  });
  it('近战：远了追击，进入攻击距离就攻击', () => {
    const m = { behavior: 'melee', attackRange: 1.8, preferredDistance: 0, aggression: 1 };
    expect(scoreOptions(m, 8, [0, 1], 1, { attack: true, special: false, cast: false }, 1)[0]!.name).toBe('chase');
    expect(scoreOptions(m, 1.2, [0, 1], 1, { attack: true, special: false, cast: false }, 1)[0]!.name).toBe('attack');
  });
  it('Boss：血量越低越倾向施法', () => {
    const boss = { behavior: 'boss', attackRange: 3, preferredDistance: 0, aggression: 1 };
    expect(scoreOptions(boss, 8, [1, 0], 0.2, { attack: false, special: false, cast: true }, 1)[0]!.name).toBe('cast');
  });
});

describe('Bot 选奖励（mod-bot）', () => {
  it('贪心：稀有度优先，低血量时治疗优先', () => {
    expect(scoreReward(rows[2], 1)).toBeGreaterThan(scoreReward(rows[0], 1));
    expect(scoreReward(rows[1], 0.2)).toBeGreaterThan(scoreReward(rows[2], 0.2));
  });
});
