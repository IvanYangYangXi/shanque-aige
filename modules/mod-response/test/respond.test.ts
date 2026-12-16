import { it, expect } from 'vitest';
import { respond } from '../src';
it('evading does not add guard stacks; heavy guard can finish an elite or a primed boss', () => {
  expect(respond(3, 1, 2, true)).toMatchObject({ count: 1, stun: 0 });
  expect(respond(3, 0, 2, false).stun).toBe(0);
  expect(respond(3, 1, 2, false).stun).toBeGreaterThan(0);
  expect(respond(2, 0, 2, false).count).toBe(0);
});
