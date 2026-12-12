// 引擎内置的 Bot 策略（docs/04 第 11.3 节）。名字以 aige. 开头；没有同名项目 Bot 时也可以省略前缀。
// 只用通用概念（实体筛选、动作名），具体打什么、捡什么由 params 指定。
import type { BotContext, BotDef, BotFilter } from '@aige/core';

const filterOf = (p: Readonly<Record<string, unknown>>, key = 'target'): BotFilter => {
  const t = (p[key] ?? {}) as { components?: unknown; tag?: unknown; name?: unknown; maxDistance?: unknown };
  return {
    components: Array.isArray(t.components) ? t.components.map(String) : undefined,
    tag: typeof t.tag === 'string' ? t.tag : undefined,
    name: typeof t.name === 'string' ? t.name : undefined,
    maxDistance: typeof t.maxDistance === 'number' ? t.maxDistance : undefined,
  };
};
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown, d: string) => (typeof v === 'string' && v ? v : d);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? [v] : []);

const TARGET_DOC = { description: '目标筛选 { components?: string[], tag?: string, name?: string, maxDistance?: number }' };

export const BUILTIN_BOTS: BotDef[] = [
  {
    name: 'aige.idle',
    description: '什么都不做（基线：测“不操作会怎样”）',
    think() {},
  },
  {
    name: 'aige.wander',
    description: '随机游走，按概率随机按下 press 里的按钮',
    params: { interval: { default: 1.5, description: '换方向的间隔（秒）' }, press: { default: [], description: '随机按的按钮动作名' }, pressChance: { default: 0.05, description: '每步按下的概率' }, move: { default: 'move', description: 'axis2 移动动作名' } },
    think(b: BotContext) {
      if (!b.self()) return;
      b.wander({ action: str(b.params.move, 'move'), interval: num(b.params.interval, 1.5) });
      for (const a of strs(b.params.press)) if (b.rng.chance(num(b.params.pressChance, 0.05))) b.press(a);
    },
  },
  {
    name: 'aige.seek',
    description: '依次走向最近的目标（例如收集物）；到达范围内时按 interact（如果给了）；没有目标时原地不动或游走',
    params: { target: TARGET_DOC, tolerance: { default: 0.3, description: '到达距离' }, interact: { description: '到达后按下的按钮动作名（可选）' }, idle: { default: 'stay', description: '没有目标时：stay 或 wander' }, move: { default: 'move' } },
    think(b: BotContext) {
      if (!b.self()) return;
      const t = b.nearest(filterOf(b.params));
      const move = str(b.params.move, 'move');
      if (!t) { if (b.params.idle === 'wander') b.wander({ action: move }); return; }
      const arrived = b.moveTo(t, { action: move, tolerance: num(b.params.tolerance, 0.3) });
      if (arrived && typeof b.params.interact === 'string') b.press(b.params.interact);
    },
  },
  {
    name: 'aige.fight',
    description: '攻击最近的目标：范围内按 attack，否则靠近；kite=true 时攻击间隙拉开到 [min, max] 距离；dodge 给了时按概率闪避',
    params: {
      target: TARGET_DOC, range: { default: 1.5, description: '攻击距离' }, attack: { default: 'attack', description: '攻击按钮动作名' },
      kite: { default: false, description: '是否拉开距离' }, min: { default: 2, description: '拉开距离下限' }, max: { default: 5, description: '拉开距离上限' },
      dodge: { description: '闪避按钮动作名（可选）' }, dodgeChance: { default: 0.02, description: '每步闪避概率（目标在 range 以内时）' }, move: { default: 'move' },
    },
    think(b: BotContext) {
      if (!b.self()) return;
      const f = filterOf(b.params);
      const move = str(b.params.move, 'move');
      const range = num(b.params.range, 1.5);
      const t = b.nearest(f);
      if (!t) { b.wander({ action: move }); return; }
      const d = b.distanceTo(t);
      if (typeof b.params.dodge === 'string' && d <= range && b.rng.chance(num(b.params.dodgeChance, 0.02))) b.press(b.params.dodge);
      if (b.params.kite === true) {
        if (d <= range) b.press(str(b.params.attack, 'attack'));
        b.keepDistance(t, num(b.params.min, 2), num(b.params.max, 5), { action: move });
      } else {
        b.attackNearest({ ...f, range, action: str(b.params.attack, 'attack'), moveAction: move });
      }
    },
  },
];

/** 按名字找 Bot：先找项目 Bot，再找内置（可以省略 aige. 前缀） */
export function resolveBot(name: string, project: readonly BotDef[]): BotDef | undefined {
  return project.find((b) => b.name === name) ?? BUILTIN_BOTS.find((b) => b.name === name || b.name === 'aige.' + name);
}
