import { describe, expect, it } from 'vitest';
import { leadPoint, pickTarget, statsAt, type TurretRow } from '../src/targeting';

const C = [
  { id: 'a', dist: 3, hp: 50, maxHp: 50, progress: 10 },
  { id: 'b', dist: 1, hp: 80, maxHp: 100, progress: 5 },
  { id: 'c', dist: 5, hp: 20, maxHp: 40, progress: 30 },
];

describe('mod-turret 索敌', () => {
  it('四种策略', () => {
    expect(pickTarget(C, 'nearest')?.id).toBe('b');
    expect(pickTarget(C, 'first')?.id).toBe('c');
    expect(pickTarget(C, 'strongest')?.id).toBe('b');
    expect(pickTarget(C, 'weakest')?.id).toBe('c');
    expect(pickTarget([], 'first')).toBeUndefined();
  });
  it('平局取更近的，再按 id（结果确定）', () => {
    const tie = [{ id: 'y', dist: 2, hp: 10, maxHp: 10, progress: 1 }, { id: 'x', dist: 2, hp: 10, maxHp: 10, progress: 1 }, { id: 'z', dist: 1, hp: 10, maxHp: 10, progress: 1 }];
    expect(pickTarget(tie, 'weakest')?.id).toBe('z');
    expect(pickTarget(tie.slice(0, 2), 'first')?.id).toBe('x');
  });
  it('升级按等级覆盖数值', () => {
    const row: TurretRow = { id: 'arrow', damage: 8, range: 6, fireRate: 1.5, mode: 'projectile' };
    const ups = [{ level: 3, damage: 18, range: 7 }, { level: 2, damage: 12, status: 'slow' }];
    expect(statsAt(row, ups, 1)).toMatchObject({ damage: 8, range: 6, status: null, splash: 0, pierce: 0 });
    expect(statsAt(row, ups, 2)).toMatchObject({ damage: 12, range: 6, status: 'slow' });
    expect(statsAt(row, ups, 3)).toMatchObject({ damage: 18, range: 7, status: 'slow' });
  });
  it('弹道提前量：静止目标瞄当前位置，移动目标瞄前方', () => {
    expect(leadPoint([0, 0], [10, 0], [0, 0], 20)).toEqual([10, 0]);
    const p = leadPoint([0, 0], [10, 0], [0, 5], 20);
    expect(p[1]).toBeGreaterThan(0);
    // 弹丸 t 时刻到达 p，目标 t 时刻也在 p
    const t = Math.hypot(p[0], p[1]) / 20;
    expect(Math.abs(p[1] - 5 * t)).toBeLessThan(1e-6);
  });
});
