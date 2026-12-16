export function respond(kind: number, previous: number, weight: number, dodge: boolean) {
  const threshold = kind === 3 ? 3 : kind === 2 ? 2 : 1;
  const count = previous + (dodge ? 0 : weight);
  const stunned = !dodge && count >= threshold;
  return { count: stunned ? 0 : count, stun: stunned ? 2.3 : 0, counter: 1.46, immunity: 0.38 };
}
export function advantage(element: number, weak: number, resist: number): number {
  return element === weak ? 1.55 : element === resist ? 0.69 : 1;
}

/** A contact cue must never appear before a fast attack's actionable window. */
export function cueWindow(instant: boolean): number { return instant ? .255 : .32; }
export function reactionReward(mode: 'dodge' | 'guard' | 'assist') {
  const factor = mode === 'assist' ? 2 : 1;
  return { energy: mode === 'dodge' ? 6 : factor * 12, stacks: mode === 'dodge' ? 0 : factor,
    counterScale: mode === 'dodge' ? 2.5 : 3.6 * factor };
}
