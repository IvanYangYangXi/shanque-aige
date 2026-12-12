// rng（docs/04 第 13.2.5 节）：主种子就是 run_start 的 seed；热重载不会重新播种。
import type { Rng } from '@aige/core';
import { activeWorld } from './host';

const r = (api: string): Rng => activeWorld(api).rng;

export const rng = {
  next: (): number => r('rng.next').next(),
  range: (min: number, max: number): number => r('rng.range').range(min, max),
  int: (min: number, max: number): number => r('rng.int').int(min, max),
  chance: (p: number): boolean => r('rng.chance').chance(p),
  pick: <T>(arr: readonly T[]): T | undefined => r('rng.pick').pick(arr),
  fork: (label: string): Rng => r('rng.fork').fork(label),
};
