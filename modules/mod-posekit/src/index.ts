/** Seconds on the simulation clock. Each actor/layer owns its last returned frame. */
export interface BlendFrame {
  key: string | number;
  at: number;
  start: number;
  duration: number;
  capture: boolean;
  phase: number;
  weight: number;
}

export interface BlendOptions {
  /** Hard sample, e.g. timeline scrubbing, teleport or a matched cut. */
  cut?: boolean;
  /** Initial phase for a responsive pose; 0 preserves the exact outgoing sample. */
  lead?: number;
  /** Larger intervals invalidate the outgoing pose. Defaults to 150 ms. */
  maxGap?: number;
}

export function blendPhase(now: number, start: number, duration: number): number {
  if (!Number.isFinite(now) || !Number.isFinite(start) || !Number.isFinite(duration) || duration < 0)
    throw new RangeError('Expected finite times and a non-negative duration');
  return duration === 0 ? 1 : Math.min(1, Math.max(0, (now - start) / duration));
}

export function smoothWeight(phase: number): number {
  if (!Number.isFinite(phase)) throw new RangeError('Expected a finite phase');
  const u = Math.min(1, Math.max(0, phase));
  return u * u * (3 - 2 * u);
}

/** On capture, snapshot the last DISPLAYED pose before sampling the new clip.
 * The clip clock is independent; duration and lead latch only at a change. */
export function sampleTransition(previous: BlendFrame | null | undefined, key: BlendFrame['key'],
  now: number, duration: number, options: BlendOptions = {}): BlendFrame {
  const { lead = 0, maxGap = .15, cut = false } = options;
  if (![now, duration, lead, maxGap].every(Number.isFinite) || duration < 0 ||
    maxGap < 0 || lead < 0 || lead > 1) throw new RangeError('Invalid blend timing');
  const reset = cut || !previous || now < previous.at || now - previous.at > maxGap;
  const changed = previous?.key !== key;
  const span = reset ? 0 : changed ? duration : previous.duration;
  const start = reset ? now : changed ? now - lead * span : previous.start;
  const phase = blendPhase(now, start, span);
  return { key, at: now, start, duration: phase < 1 ? span : 0,
    capture: changed && phase < 1, phase, weight: smoothWeight(phase) };
}

/** Local yaw to add beneath an instantly retargeted parent (radians). */
export function yawOffset(displayed: number, target: number): number {
  const delta = displayed - target;
  if (!Number.isFinite(delta)) throw new RangeError('Expected finite headings');
  return Math.atan2(Math.sin(delta), Math.cos(delta));
}
