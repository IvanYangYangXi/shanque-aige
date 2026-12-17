import { it, expect } from 'vitest';
import { respond, reactionReward, cueWindow, defenseWindow } from '../src';
it('retains cues at every tier and keeps the precision window inside evade protection', () => {
  expect(defenseWindow()).toEqual(defenseWindow(2));
  expect(cueWindow(true)).toBe(.255);
  expect(cueWindow(false)).toBe(.32);
  for (const tier of [0, 1, 2]) {
    const w = defenseWindow(tier);
    expect(w.perfect).toBeLessThanOrEqual(w.evade);
    expect(cueWindow(true, tier)).toBeGreaterThan(0);
    expect(cueWindow(true, tier)).toBeLessThanOrEqual(w.guard);
    if (tier) {
      expect(w.guard).toBeLessThan(defenseWindow(tier - 1).guard);
      expect(w.perfect).toBeLessThan(defenseWindow(tier - 1).perfect);
    }
  }
});
it('reserves higher rewards for guards and doubles them on a team assist', () => {
  const evasion = reactionReward('dodge'), guard = reactionReward('guard'), pair = reactionReward('assist');
  expect(evasion.stacks).toBe(0);
  expect(evasion.counterScale).toBeLessThan(guard.counterScale);
  expect(pair.energy).toBe(guard.energy * 2);
  expect(pair.counterScale).toBe(guard.counterScale * 2);
  expect(respond(2, 0, pair.stacks, false).stun).toBeGreaterThan(0);
  expect(cueWindow(true)).toBeLessThan(cueWindow(false));
});
it('evading does not add guard stacks; heavy guard can finish an elite or a primed boss', () => {
  expect(respond(3, 1, 2, true)).toMatchObject({ count: 1, stun: 0 });
  expect(respond(3, 0, 2, false).stun).toBe(0);
  expect(respond(3, 1, 2, false).stun).toBeGreaterThan(0);
  expect(respond(2, 0, 2, false).count).toBe(0);
});
