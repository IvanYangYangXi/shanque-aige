// 2D 平台跳跃的 Bot（docs/04 第 11.3 节 defineBot；sim_run 的 bot.name = "runner"）。只通过动作层操作：move、jump。
// 规则：一直向右跑；着地时遇到这些情况就起跳（按住跳跃键 params.hold 秒，跳满高度）：
//   1. 前方有墙或台阶（向前的射线打到 Level）；
//   2. 前方是坑（前方脚下向下的射线打不到地面）或尖刺（图块标签 hazard）；
//   3. 前方 params.enemyRange 米内有巡逻的史莱姆。
import { defineBot, physics2d, tilemap } from '@aige/sdk';

const DEFAULTS = Object.freeze({ hold: 0.3, enemyRange: 2.6, lookAhead: 1.2 });
const num = (p: Readonly<Record<string, unknown>>, k: keyof typeof DEFAULTS) => (typeof p[k] === 'number' ? (p[k] as number) : DEFAULTS[k]);

export const runner = defineBot({
  name: 'runner',
  description: '一直向右跑，遇到墙、坑、尖刺、史莱姆就跳',
  params: { hold: { default: 0.3, description: '每次起跳按住跳跃键的秒数' }, enemyRange: { default: 2.6, description: '离史莱姆多近时起跳（米）' }, lookAhead: { default: 1.2, description: '向前探测坑的距离（米）' } },
  think(bot) {
    const self = bot.self();
    const p = bot.position();
    if (!self || !p) return;
    const m = bot.memory as { jumpUntil?: number };
    bot.hold('move', [1, 0]);
    if ((m.jumpUntil ?? 0) > bot.time.elapsed) { bot.hold('jump'); return; }
    if (!physics2d.grounded(self)) return;
    const ex = { exclude: [self.id] };
    const wall = physics2d.raycast([p[0], p[1] + 0.3], [1, 0], 0.9, ex);
    const ahead = p[0] + num(bot.params, 'lookAhead');
    const floor = physics2d.raycast([ahead, p[1] + 0.5], [0, -1], 2.5, ex);
    const cell = tilemap.cellAt('Level', [ahead, p[1] - 0.5]);
    const spikes = [0, 1].some((d) => { const t = tilemap.get('Level', cell[0] + d, cell[1]); return t >= 0 && tilemap.tags('Level', t).includes('hazard'); });
    const slime = bot.all({ components: ['Patrol'] }).some((e) => { const q = bot.positionOf(e); return !!q && q[0] > p[0] && q[0] - p[0] < num(bot.params, 'enemyRange') && Math.abs(q[1] - p[1]) < 1; });
    if ((wall && wall.entity !== null) || !floor || spikes || slime) {
      m.jumpUntil = bot.time.elapsed + num(bot.params, 'hold');
      bot.hold('jump');
    }
  },
});