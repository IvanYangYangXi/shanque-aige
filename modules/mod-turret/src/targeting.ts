// 索敌和数值合成的纯函数（单元测试用）。
export type Strategy = 'nearest' | 'first' | 'strongest' | 'weakest';
export const STRATEGIES: readonly Strategy[] = Object.freeze(['nearest', 'first', 'strongest', 'weakest'] as Strategy[]);

export interface Candidate { id: string; dist: number; hp: number; maxHp: number; progress: number }

/** 按策略挑目标：nearest 最近；first 最接近终点（progress 最大）；strongest 当前生命最高；weakest 当前生命最低。
 *  平局时取更近的，再按 id，结果确定 */
export function pickTarget<T extends Candidate>(cands: readonly T[], strategy: Strategy): T | undefined {
  const key = (c: T): number => (strategy === 'nearest' ? c.dist : strategy === 'first' ? -c.progress : strategy === 'strongest' ? -c.hp : c.hp);
  let best: T | undefined;
  for (const c of cands) {
    if (!best) { best = c; continue; }
    const a = key(c), b = key(best);
    if (a < b - 1e-9 || (Math.abs(a - b) <= 1e-9 && (c.dist < best.dist - 1e-9 || (Math.abs(c.dist - best.dist) <= 1e-9 && c.id < best.id)))) best = c;
  }
  return best;
}

export interface TurretRow {
  id: string; name?: string; cost?: number; damage: number; range: number; fireRate: number;
  mode?: 'projectile' | 'hitscan'; projectileSpeed?: number; splash?: number; pierce?: number; status?: string | null;
  strategy?: Strategy; color?: string; projectileColor?: string;
}
export interface TurretUpgrade { level: number; damage?: number; range?: number; fireRate?: number; splash?: number; pierce?: number; status?: string | null; projectileSpeed?: number }
export type TurretStats = Required<Pick<TurretRow, 'damage' | 'range' | 'fireRate' | 'mode' | 'projectileSpeed' | 'splash' | 'pierce'>> & { status: string | null };

/** 基础行 + 不超过 level 的升级行（按 level 顺序覆盖）→ 这一级的数值 */
export function statsAt(row: TurretRow, ups: readonly TurretUpgrade[], level: number): TurretStats {
  const out: TurretStats = { damage: row.damage, range: row.range, fireRate: row.fireRate, mode: row.mode ?? 'projectile', projectileSpeed: row.projectileSpeed ?? 18, splash: row.splash ?? 0, pierce: row.pierce ?? 0, status: row.status ?? null };
  for (const u of [...ups].filter((x) => x.level <= level).sort((a, b) => a.level - b.level)) {
    if (u.damage !== undefined) out.damage = u.damage;
    if (u.range !== undefined) out.range = u.range;
    if (u.fireRate !== undefined) out.fireRate = u.fireRate;
    if (u.splash !== undefined) out.splash = u.splash;
    if (u.pierce !== undefined) out.pierce = u.pierce;
    if (u.projectileSpeed !== undefined) out.projectileSpeed = u.projectileSpeed;
    if (u.status !== undefined) out.status = u.status;
  }
  return out;
}

/** 预判提前量：目标以 vel 移动，弹速 speed，返回瞄准点（解不出时瞄当前位置） */
export function leadPoint(from: [number, number], pos: [number, number], vel: [number, number], speed: number): [number, number] {
  const dx = pos[0] - from[0], dz = pos[1] - from[1];
  const a = vel[0] * vel[0] + vel[1] * vel[1] - speed * speed;
  const b = 2 * (dx * vel[0] + dz * vel[1]);
  const c = dx * dx + dz * dz;
  let tHit = -1;
  if (Math.abs(a) < 1e-6) tHit = b !== 0 ? -c / b : -1;
  else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const s = Math.sqrt(disc), t1 = (-b - s) / (2 * a), t2 = (-b + s) / (2 * a);
      tHit = Math.min(t1, t2) > 0 ? Math.min(t1, t2) : Math.max(t1, t2);
    }
  }
  if (!(tHit > 0) || tHit > 3) return pos;
  return [pos[0] + vel[0] * tHit, pos[1] + vel[1] * tHit];
}
