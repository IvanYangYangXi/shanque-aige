// 联机竞技场（docs/15 第 9 节的示例）：同一份脚本单机和联机都能跑。
// - 加入 / 离开（net.joins / net.leaves）：服务器（或单机）给每个玩家生成一个胶囊角色，归属这个玩家（Replicated.owner）；
// - 移动：读 input.of(归属玩家)；net.controls(e) 为 true 时才推进（服务器推进全部，客户端只预测自己的）；
// - 推挤、冲刺撞人、金币生成和拾取、计分：只在 net.authority 为 true 时做（服务器或单机）；
// - HUD：每个客户端显示自己的金币和排行（net.isLocal 找自己的角色）。
import { defineComponent, defineSystem, input, metrics, net, rng, t, ui, type Entity, type World } from '@aige/sdk';

export const Brawler = defineComponent('Brawler', {
  index: t.number(0, { label: '玩家序号' }),
  coins: t.number(0, { label: '金币' }),
  vx: t.number(0, { label: '速度 x' }),
  vz: t.number(0, { label: '速度 z' }),
  dash: t.number(0, { label: '冲刺剩余（秒）' }),
  cooldown: t.number(0, { label: '冲刺冷却（秒）' }),
  kx: t.number(0, { label: '被撞速度 x' }),
  kz: t.number(0, { label: '被撞速度 z' }),
}, { label: '竞技者', category: '玩法', description: '一个玩家的胶囊角色：移动、冲刺、被撞开、金币数。' });

export const Arena = defineComponent('Arena', {
  gold: t.number(6, { label: '场上金币数' }),
  total: t.number(0, { label: '已被拿走的金币' }),
  roundTime: t.number(0, { label: '已进行秒数' }),
}, { label: '竞技场', category: '玩法' });

export const Gold = defineComponent('Gold', { value: t.number(1, { label: '分值' }) }, { label: '金币', category: '玩法' });

const HALF = 11.3;
const RADIUS = 0.55;
const SPEED = 6;
const playerColor = (index: number): string => ['#4cc9f0', '#f72585', '#ffd166', '#06d6a0'][index % 4] ?? '#4cc9f0';
const SPAWNS: [number, number][] = [[-6, -6], [6, 6], [6, -6], [-6, 6]];

const pos = (e: Entity) => e.get<{ pos: number[] }>('Transform')!.pos;

export const Lobby = defineSystem({
  name: 'arena.players',
  phase: 'logic',
  before: ['arena.move'],
  update({ world }) {
    // 服务器和单机：加入就生成角色，离开就移除；客户端只读，角色由服务器快照生成
    const joins = net.joins();
    const leaves = net.leaves();
    if (!net.authority) return;
    for (const j of joins) {
      if (net.entityOf(j.playerId)) continue; // 重连：角色还在
      const s = SPAWNS[j.index % SPAWNS.length]!;
      world.spawn({
        name: 'Brawler ' + (j.index + 1),
        components: {
          Transform: { pos: [s[0], 0.9, s[1]], rot: [0, 0, 0], scale: [1, 1, 1] },
          Primitive: { shape: 'capsule', size: [RADIUS * 2, 1.8, RADIUS * 2], color: playerColor(j.index), roughness: 0.5, metallic: 0, castShadow: true, material: null },
          Brawler: { index: j.index },
          Replicated: { owner: j.playerId, sync: 'Transform,Brawler.coins,Brawler.dash,Brawler.index', rate: 20, predict: true, interest: -1 },
        },
      });
    }
    for (const l of leaves) net.entityOf(l.playerId)?.destroy();
  },
});

export const Move = defineSystem({
  name: 'arena.move',
  phase: 'logic',
  query: [Brawler],
  update({ entities, dt }) {
    for (const e of entities) {
      if (!net.controls(e)) continue; // 客户端：只推进自己的角色（本地预测），别人的由服务器快照插值
      const b = e.get(Brawler)!;
      const inp = input.of(net.ownerOf(e));
      const m = inp.axis2('move');
      const tx = m[0] * SPEED, tz = -m[1] * SPEED;
      const k = Math.min(1, dt * 12);
      b.vx += (tx - b.vx) * k;
      b.vz += (tz - b.vz) * k;
      b.cooldown = Math.max(0, b.cooldown - dt);
      if (inp.pressed('dash') && b.cooldown <= 0) {
        const len = Math.hypot(b.vx, b.vz) || 1;
        b.vx = (b.vx / len) * SPEED * 2.6;
        b.vz = (b.vz / len) * SPEED * 2.6;
        b.dash = 0.25;
        b.cooldown = 1;
        if (net.authority) metrics.count('dashes');
      }
      b.dash = Math.max(0, b.dash - dt);
      const p = pos(e);
      p[0] = Math.max(-HALF, Math.min(HALF, p[0]! + (b.vx + b.kx) * dt));
      p[2] = Math.max(-HALF, Math.min(HALF, p[2]! + (b.vz + b.kz) * dt));
      const decay = Math.exp(-dt * 5);
      b.kx *= decay; b.kz *= decay;
      if (Math.hypot(b.vx, b.vz) > 0.3) e.get<{ rot: number[] }>('Transform')!.rot = [0, (Math.atan2(b.vx, b.vz) * 180) / Math.PI, 0];
    }
  },
});

/** 推挤和冲刺撞人：只在服务器 / 单机上算（客户端被撞开时靠服务器校正） */
export const Push = defineSystem({
  name: 'arena.push',
  phase: 'post-logic',
  query: [Brawler],
  update({ entities }) {
    if (!net.authority) return;
    for (let i = 0; i < entities.length; i++) for (let j = i + 1; j < entities.length; j++) {
      const a = entities[i]!, c = entities[j]!;
      const pa = pos(a), pc = pos(c);
      const dx = pc[0]! - pa[0]!, dz = pc[2]! - pa[2]!;
      const d = Math.hypot(dx, dz);
      if (d >= RADIUS * 2 || d < 1e-6) continue;
      const nx = dx / d, nz = dz / d, over = RADIUS * 2 - d;
      pa[0] = pa[0]! - nx * over / 2; pa[2] = pa[2]! - nz * over / 2;
      pc[0] = pc[0]! + nx * over / 2; pc[2] = pc[2]! + nz * over / 2;
      const ba = a.get(Brawler)!, bc = c.get(Brawler)!;
      if (ba.dash > 0) { bc.kx += nx * 14; bc.kz += nz * 14; }
      if (bc.dash > 0) { ba.kx -= nx * 14; ba.kz -= nz * 14; }
    }
  },
});

export const GoldSystem = defineSystem({
  name: 'arena.gold',
  phase: 'post-logic',
  after: ['arena.push'],
  update({ world, dt }) {
    const arena = world.find('Arena')?.get(Arena);
    if (!arena) return;
    if (!net.authority) return;
    arena.roundTime += dt;
    const golds = world.query([Gold]);
    // 补满金币（位置用 rng，确定性）
    for (let n = golds.length; n < arena.gold; n++) spawnGold(world);
    const players = world.query([Brawler]);
    for (const g of golds) {
      const gp = pos(g);
      const who = players.find((p) => Math.hypot(pos(p)[0]! - gp[0]!, pos(p)[2]! - gp[2]!) < 1.1);
      if (!who) continue;
      who.get(Brawler)!.coins += g.get(Gold)!.value;
      arena.total += g.get(Gold)!.value;
      metrics.count('gold.picked', 1, net.ownerOf(who) ?? 'local');
      world.destroy(g);
    }
  },
});

function spawnGold(world: World): void {
  world.spawn({
    name: 'Gold',
    components: {
      Transform: { pos: [rng.range(-10, 10), 0.5, rng.range(-10, 10)], rot: [0, 0, 0], scale: [1, 1, 1] },
      Primitive: { shape: 'sphere', size: [0.6, 0.6, 0.6], color: '#ffd700', roughness: 0.3, metallic: 0.8, castShadow: true, material: null },
      Gold: { value: 1 },
      Replicated: { owner: '', sync: 'Transform', rate: 2, predict: false, interest: -1 },
    },
  });
}

/** HUD：自己的金币和排行（服务器上 ui 是空实现，调用无害） */
export const Hud = defineSystem({
  name: 'arena.hud',
  phase: 'post-logic',
  query: [Brawler],
  update({ entities }) {
    const mine = entities.find((e) => net.isLocal(e));
    const rows = entities.map((e) => e.get(Brawler)!).sort((a, b) => b.coins - a.coins).map((b) => '玩家 ' + (b.index + 1) + '：' + b.coins);
    ui.text('arena.me', mine ? '我的金币：' + mine.get(Brawler)!.coins : '等待加入…', { x: 2, y: 4, size: 22, color: '#ffd166', align: 'left' });
    ui.text('arena.board', rows.join('\n'), { x: 2, y: 12, size: 15, color: '#e8ecf2', align: 'left' });
  },
});
