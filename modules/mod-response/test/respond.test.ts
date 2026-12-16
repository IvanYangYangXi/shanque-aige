import { it, expect } from 'vitest';
import { respond, reactionReward, cueWindow } from '../src';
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
