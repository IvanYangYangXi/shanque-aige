// 收集物、终点和计时：第一次操作开始计时，吃完全部收集物后走进终点圈停止计时；HUD 显示用时和收集数。
import { defineComponent, defineSystem, input, t, Transform, events, ui } from '@aige/sdk';
import { ThirdPersonPlayer } from './player';

export const Collectible = defineComponent('Collectible', {
  radius: t.number(0.9, { label: '拾取半径', min: 0.1 }),
  spin: t.number(120, { label: '旋转速度', description: '度/秒' }),
}, { label: '收集物' });

export const Goal = defineComponent('Goal', {
  radius: t.number(1.5, { label: '触发半径', min: 0.1 }),
}, { label: '终点' });

export const RunStats = defineComponent('RunStats', {
  collected: t.number(0, { label: '已收集' }),
  total: t.number(0, { label: '总数', description: '运行开始时自动统计' }),
  started: t.bool(false, { label: '已开始', description: '第一次移动或跳跃时开始计时' }),
  time: t.number(0, { label: '用时（秒）' }),
  finished: t.bool(false, { label: '已完成' }),
}, { label: '本局统计' });

defineSystem({
  name: 'Collect',
  phase: 'logic',
  after: ['PlayerControl'],
  query: [Collectible, Transform],
  update({ world, entities, dt }) {
    const player = world.findAll({ components: [ThirdPersonPlayer] })[0];
    if (!player) return;
    const pp = player.get(Transform)!.pos;
    const stats = player.get(RunStats);
    for (const c of entities) {
      const tr = c.get(Transform)!;
      tr.rot = [0, (tr.rot[1] + c.get(Collectible)!.spin * dt) % 360, 0];
      const d = Math.hypot(pp[0] - tr.pos[0], pp[1] - tr.pos[1], pp[2] - tr.pos[2]);
      if (d < c.get(Collectible)!.radius + 0.4) {
        if (stats) stats.collected += 1;
        events.emit('collect.picked', { name: c.name, collected: stats?.collected ?? 0 });
        world.destroy(c);
      }
    }
  },
});

defineSystem({
  name: 'Course',
  phase: 'logic',
  after: ['Collect'],
  query: [RunStats, Transform],
  update({ world, entities, dt }) {
    const goal = world.findAll({ components: [Goal] })[0];
    for (const e of entities) {
      const s = e.get(RunStats)!;
      if (s.total === 0) s.total = s.collected + world.query([Collectible]).length;
      if (!s.started) {
        const [mx, my] = input.axis2('move');
        s.started = mx !== 0 || my !== 0 || input.pressed('jump');
      }
      if (s.started && !s.finished) s.time += dt;
      if (goal && !s.finished) {
        const gp = goal.get(Transform)!.pos, pp = e.get(Transform)!.pos;
        const inside = Math.hypot(gp[0] - pp[0], gp[2] - pp[2]) < goal.get(Goal)!.radius && Math.abs(gp[1] - pp[1]) < 2.5;
        if (inside && s.collected >= s.total) {
          s.finished = true;
          events.emit('course.finished', { time: Math.round(s.time * 100) / 100, collected: s.collected });
          ui.toast('到达终点！用时 ' + s.time.toFixed(2) + ' 秒', 4);
        } else if (inside) {
          ui.text('hud.hint', '还差 ' + (s.total - s.collected) + ' 个收集物', { x: 50, y: 20, size: 20, color: '#ffd166' });
        } else ui.remove('hud.hint');
      }
      // 左上角留出编辑器运行工具栏的位置（独立运行时没有工具栏）
      ui.text('hud.time', (s.finished ? '完成 ' : '用时 ') + s.time.toFixed(1) + ' 秒', { x: 3, y: 14, size: 22, align: 'left' });
      ui.text('hud.count', '收集 ' + s.collected + ' / ' + s.total, { x: 3, y: 20, size: 22, align: 'left', color: '#ffd400' });
    }
  },
});