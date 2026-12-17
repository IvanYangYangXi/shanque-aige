export function respond(kind: number, previous: number, weight: number, dodge: boolean) {
  const threshold = kind === 3 ? 3 : kind === 2 ? 2 : 1;
  const count = previous + (dodge ? 0 : weight);
  const stunned = !dodge && count >= threshold;
  return { count: stunned ? 0 : count, stun: stunned ? 2.3 : 0, counter: 1.46, immunity: 0.38 };
}
export function advantage(element: number, weak: number, resist: number): number {
  return element === weak ? 1.55 : element === resist ? 0.69 : 1;
}

// All values in seconds. Omitting the tier preserves the original plugin contract.
const timings = Object.freeze([
  Object.freeze({ guard: .520, perfect: .425, evade: .560, fast: .425, delayed: .425 }),
  Object.freeze({ guard: .430, perfect: .335, evade: .490, fast: .335, delayed: .335 }),
  Object.freeze({ guard: .320, perfect: .245, evade: .435, fast: .255, delayed: .320 }),
] as const);
export function defenseWindow(tier = 2) {
  return timings[tier] ?? timings[2];
}
export function cueWindow(instant: boolean, tier = 2): number {
  const timing = defenseWindow(tier);
  return instant ? timing.fast : timing.delayed;
}
export function reactionReward(mode: 'dodge' | 'guard' | 'assist') {
  const factor = mode === 'assist' ? 2 : 1;
  return { energy: mode === 'dodge' ? 6 : factor * 12, stacks: mode === 'dodge' ? 0 : factor,
    counterScale: mode === 'dodge' ? 2.5 : 3.6 * factor };
}
