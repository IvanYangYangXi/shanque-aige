// 2D 平台跳跃的玩法（docs/14）：角色跑跳（加速度、土狼时间、跳跃缓冲、松键减速）、单向平台（↓ + 跳 落下）、
// 收集金币（2D 碰撞事件 aige.collision2d.enter）、摆锤（转轴关节，碰到重生）、巡逻的史莱姆（踩头消灭，碰到重生）、尖刺和掉落重生、终点结算、HUD（ui/hud.ui.json 绑定 var:coins 等）。
// 手感参数在配表 tables/tuning（改表即时生效）。
import { camera2d, COLLISION2D_ENTER, defineComponent, defineSystem, events, input, metrics, net, physics2d, Replicated, sprites, t, tables, tilemap, ui, type Entity, type World } from '@aige/sdk';


export const PlayerControl = defineComponent('PlayerControl', {
  vx: t.number(0, { label: '横向速度' }),
  facing: t.number(1, { label: '朝向', description: '1 右，-1 左' }),
  coyote: t.number(0, { label: '土狼时间剩余' }),
  buffer: t.number(0, { label: '跳跃缓冲剩余' }),
  coins: t.number(0, { label: '金币' }),
  deaths: t.number(0, { label: '失误次数' }),
  time: t.number(0, { label: '用时（秒）' }),
  done: t.bool(false, { label: '已到终点' }),
  spawn: t.vec2([1, 0.5], { label: '重生点', description: '开始时取 SpawnPoint 的位置' }),
  total: t.number(0, { label: '金币总数' }),
  anim: t.string('idle', { label: '当前动画', description: '联机时同步给其他客户端（他们按这个播放远端角色的动画）' }),
}, { label: '玩家控制', category: '玩法', description: '读 move / jump 输入，用 physics2d 角色控制器移动。' });

export const Coin = defineComponent('Coin', { value: t.number(1, { label: '分值' }) }, { label: '金币', category: '玩法' });
export const Patrol = defineComponent('Patrol', {
  min: t.number(0, { label: '左端 x' }), max: t.number(4, { label: '右端 x' }), speed: t.number(2, { label: '速度' }), dir: t.number(1, { label: '方向' }),
}, { label: '巡逻', category: '玩法', description: '在 [min, max] 之间来回走；玩家从上面踩到就消灭，其他方向碰到玩家会让玩家重生。' });
export const Goal = defineComponent('Goal', { reached: t.bool(false, { label: '已到达' }) }, { label: '终点', category: '玩法' });

interface Tuning { runSpeed: number; accel: number; airAccel: number; jumpSpeed: number; jumpCut: number; coyoteTime: number; jumpBuffer: number; stompBounce: number; fallLimit: number }
const DEFAULT: Tuning = Object.freeze({ runSpeed: 7, accel: 60, airAccel: 40, jumpSpeed: 14, jumpCut: 0.45, coyoteTime: 0.1, jumpBuffer: 0.12, stompBounce: 10, fallLimit: -8 });
const tune = (): Tuning => ({ ...DEFAULT, ...(tables.get<Partial<Tuning>>('tuning', 'default') ?? {}) });
const LEVEL = 'Level';
const approach = (v: number, to: number, d: number) => (v < to ? Math.min(to, v + d) : Math.max(to, v - d));


/** 格子 (x, y) 上任意图层的图块是否带某个标签 */
function tileTagged(x: number, y: number, tag: string): boolean {
  for (const layer of ['ground', 'deco']) {
    const tile = tilemap.get(LEVEL, x, y, layer);
    if (tile >= 0 && tilemap.tags(LEVEL, tile).includes(tag)) return true;
  }
  return false;
}

function respawn(e: Entity, pc: { vx: number; deaths: number; spawn: [number, number] }, why: string): void {
  physics2d.setPosition(e, pc.spawn);
  pc.vx = 0;
  pc.deaths++;
  metrics.count('deaths', 1, why);
  events.emit('player.died', { why });
  camera2d.shake(0.25, 0.2);
}

/** HUD：金币是全队合计（单机就是自己的）；到达终点后显示结算 */
function hud(world: World, pc: { coins: number; time: number; deaths: number; total: number; done: boolean }): void {
  const team = world.query([PlayerControl]).reduce((s, p) => s + p.get(PlayerControl)!.coins, 0);
  ui.screen('hud').set({ coins: team, total: pc.total, time: pc.time, deaths: pc.deaths });
  if (pc.done) ui.screen('hud').set({ ended: true, endText: '到达终点！\n金币 ' + team + ' / ' + pc.total + '　用时 ' + pc.time.toFixed(1) + ' 秒' });
}

/** 联机同步的内容：位置、朝向、动画名和计分字段（vx、土狼时间这些只在推进它的一端用，不同步） */
const SYNC = 'Transform,Sprite.flipX,PlayerControl.coins,PlayerControl.deaths,PlayerControl.done,PlayerControl.time,PlayerControl.total,PlayerControl.anim';
/** 每个玩家一个颜色。写成函数而不是模块级数组：热重载后模块状态会重置（lint aige/no-module-state） */
const playerTint = (index: number): string => ['#ffffff', '#9ee7ff', '#ffb3d1', '#c9ff9e'][index % 4] ?? '#ffffff';

/** 玩家加入 / 离开（只在服务器和单机上处理；客户端的角色由服务器快照生成） */
export const PlayersSystem = defineSystem({
  name: 'players',
  phase: 'logic',
  before: ['player'],
  init(world: World) {
    // 巡逻的史莱姆由服务器推进，联机时同步位置和朝向给客户端（单机时这个组件不起作用）
    for (const e of world.query([Patrol])) if (!e.has(Replicated)) e.add(Replicated, { sync: 'Transform,Sprite.flipX', predict: false });
    const p = world.find('Player');
    if (p && !p.has(Replicated)) p.add(Replicated, { sync: SYNC });
  },
  update({ world }) {
    const joins = net.joins();
    const leaves = net.leaves();
    // 客户端：相机跟随自己的角色
    if (net.isClient) { const me = world.query([PlayerControl]).find((e) => net.isLocal(e)); if (me) camera2d.follow(me); return; }
    const base = world.find('Player');
    if (!base) return;
    for (const j of joins) {
      if (net.entityOf(j.playerId)) continue; // 重连：角色还在
      const free = world.query([PlayerControl]).find((e) => !net.ownerOf(e));
      if (free) { net.setOwner(free, j.playerId); continue; }
      // 复制场景里的 Player（换个颜色），从出生点旁边出来
      const pc = base.get(PlayerControl)!;
      const comps: Record<string, Record<string, unknown>> = {};
      for (const c of ['Sprite', 'SpriteAnimator', 'Collider2D', 'CharacterController2D', 'RigidBody2D']) { const v = base.get<Record<string, unknown>>(c); if (v) comps[c] = JSON.parse(JSON.stringify(v)) as Record<string, unknown>; }
      comps.Sprite = { ...comps.Sprite, color: playerTint(j.index) };
      comps.Transform = { pos: [pc.spawn[0] + 0.6 * (j.index % 4), pc.spawn[1], 0], rot: [0, 0, 0], scale: [1, 1, 1] };
      comps.PlayerControl = { spawn: pc.spawn, total: pc.total };
      comps.Replicated = { owner: j.playerId, sync: SYNC };
      world.spawn({ name: 'Player ' + (j.index + 1), tags: ['player'], components: comps });
    }
    for (const l of leaves) {
      const e = net.entityOf(l.playerId);
      if (!e) continue;
      if (e.id === base.id) { net.setOwner(e, null); physics2d.setPosition(e, e.get(PlayerControl)!.spawn); } // 场景里的 Player 留着给下一个加入的人
      else e.destroy();
    }
  },
});

export const PlayerSystem = defineSystem({
  name: 'player',
  phase: 'logic',
  query: [PlayerControl],
  init(world: World) {
    const sp = world.findAll({ components: ['SpawnPoint'] })[0]?.get<{ pos: number[] }>('Transform');
    for (const p of world.query([PlayerControl])) {
      const pc = p.get(PlayerControl)!;
      if (sp) pc.spawn = [sp.pos[0]!, sp.pos[1]!];
      pc.total = world.query([Coin]).length;
    }
  },
  update({ world, entities, dt }) {
    for (const e of entities) {
      const pc = e.get(PlayerControl)!;
      const pos = e.get<{ pos: number[] }>('Transform')!.pos;
      // 联机客户端上别人的角色：位置由服务器快照插值，这里只按同步来的动画名播放
      if (!net.controls(e)) { sprites.play(e, pc.anim, false); if (net.isLocal(e)) hud(world, pc); continue; }
      if (net.isLocal(e)) hud(world, pc);
      if (pc.done) { physics2d.move(e, 0, dt); sprites.play(e, 'idle'); pc.anim = 'idle'; continue; }
      const inp = input.of(net.ownerOf(e));
      const tu = tune();
      pc.time += dt;
      const ax = inp.axis2('move');
      const grounded = physics2d.grounded(e);
      pc.vx = approach(pc.vx, ax[0] * tu.runSpeed, (grounded ? tu.accel : tu.airAccel) * dt);
      pc.coyote = grounded ? tu.coyoteTime : Math.max(0, pc.coyote - dt);
      pc.buffer = inp.pressed('jump') ? tu.jumpBuffer : Math.max(0, pc.buffer - dt);
      if (pc.buffer > 0 && pc.coyote > 0) {
        const feet = tilemap.cellAt(LEVEL, [pos[0]!, pos[1]! - 0.1]);
        if (ax[1] < -0.5 && tileTagged(feet[0], feet[1], 'platform')) physics2d.dropThrough(e, 0.3);
        else { physics2d.jump(e, tu.jumpSpeed); events.emit('player.jump'); metrics.count('jumps'); }
        pc.buffer = 0; pc.coyote = 0;
      }
      // 松开跳跃键：上升速度打折（短按小跳，长按大跳）
      if (inp.released('jump')) { const v = physics2d.velocity(e); if (v[1] > 0) physics2d.setVelocity(e, [v[0], v[1] * tu.jumpCut]); }
      const r = physics2d.move(e, pc.vx * dt, dt);
      if (r.wall) pc.vx = 0;
      if (ax[0] !== 0) pc.facing = Math.sign(ax[0]);
      sprites.flip(e, pc.facing < 0);
      pc.anim = !r.grounded ? (r.vy > 0 ? 'jump' : 'fall') : Math.abs(pc.vx) > 0.5 ? 'run' : 'idle';
      sprites.play(e, pc.anim);
      // 尖刺（图块标签 hazard）、掉出地图、按 R
      const cell = tilemap.cellAt(LEVEL, [pos[0]!, pos[1]! + 0.2]);
      if (pos[1]! < tu.fallLimit) respawn(e, pc, 'fall');
      else if (tileTagged(cell[0], cell[1], 'hazard')) respawn(e, pc, 'spikes');
      else if (inp.pressed('restart')) respawn(e, pc, 'restart');
    }
  },
});

interface Hit2D { a: { id: string; name: string }; b: { id: string; name: string }; sensor: boolean }

/** 碰撞事件里和玩家相碰的另一个实体（不是玩家相关的碰撞返回 undefined） */
function otherThanPlayer(world: World, h: Hit2D, playerId: string): Entity | undefined {
  const other = h.a.id === playerId ? h.b.id : h.b.id === playerId ? h.a.id : null;
  return other ? world.find(other) : undefined;
}

/** 金币：玩家碰到金币的触发器（Collider2D sensor）时收集 */
export const CoinSystem = defineSystem({
  name: 'coins',
  phase: 'post-logic',
  update({ world }) {
    if (!net.authority) return; // 拾取只在服务器 / 单机上判定，客户端看到的金币消失和计数来自服务器快照
    const hits = events.read<Hit2D>(COLLISION2D_ENTER);
    const players = world.query([PlayerControl]);
    for (const h of hits) {
      const p = players.find((x) => h.a.id === x.id || h.b.id === x.id);
      const pc = p?.get(PlayerControl);
      const c = p ? otherThanPlayer(world, h, p.id) : undefined;
      const coin = c?.get(Coin);
      if (!p || !pc || !c || !coin) continue;
      pc.coins += coin.value;

      metrics.count('coins');
      events.emit('coin.collected', { coin: c.name, coins: pc.coins });
      world.destroy(c);
    }
  },
});

/** 带 hazard 标签、有碰撞体的东西（摆锤）：碰到玩家就让玩家重生 */
export const HazardSystem = defineSystem({
  name: 'hazards',
  phase: 'post-logic',
  update({ world }) {
    const hits = events.read<Hit2D>(COLLISION2D_ENTER);
    const p = world.find('Player');
    const pc = p?.get(PlayerControl);
    if (!p || !pc || pc.done) return;
    for (const h of hits) {
      const o = otherThanPlayer(world, h, p.id);
      if (o?.tags.includes('hazard')) { respawn(p, pc, o.name); return; }
    }
  },
});

export const PatrolSystem = defineSystem({
  name: 'patrol',
  phase: 'logic',
  query: [Patrol],
  update({ world, entities, dt }) {
    if (!net.authority) return; // 史莱姆由服务器推进，客户端按快照插值
    const players = world.query([PlayerControl]);
    for (const e of entities) {
      const pa = e.get(Patrol)!;
      const pos = e.get<{ pos: number[] }>('Transform')!.pos;
      pos[0] = pos[0]! + pa.dir * pa.speed * dt;
      if (pos[0]! > pa.max) { pos[0] = pa.max; pa.dir = -1; }
      if (pos[0]! < pa.min) { pos[0] = pa.min; pa.dir = 1; }
      sprites.flip(e, pa.dir < 0);
      for (const p of players) {
        const pc = p.get(PlayerControl)!;
        const pp = p.get<{ pos: number[] }>('Transform')!.pos;
        if (pc.done) continue;
        const dx = pp[0]! - pos[0]!, dy = pp[1]! - pos[1]!;
        if (Math.abs(dx) > 0.75 || dy < -0.6 || dy > 0.8) continue;
        // 从上面落下来踩到：消灭并弹起；否则玩家重生
        if (physics2d.velocity(p)[1] < 0 && dy > 0.3) {
          physics2d.jump(p, tune().stompBounce);
          metrics.count('stomps');
          events.emit('enemy.stomped', { name: e.name });
          world.destroy(e);
          break;
        } else respawn(p, pc, 'slime');
      }
    }
  },
});

export const GoalSystem = defineSystem({
  name: 'goal',
  phase: 'post-logic',
  query: [Goal],
  update({ world, entities }) {
    if (!net.authority) return;
    const players = world.query([PlayerControl]);
    for (const p of players) {
      const pc = p.get(PlayerControl)!;
      const pp = p.get<{ pos: number[] }>('Transform')!.pos;
      if (pc.done || (net.isServer && !net.ownerOf(p))) continue;
      for (const g of entities) {
        const gp = g.get<{ pos: number[] }>('Transform')!.pos;
        if (Math.abs(pp[0]! - gp[0]!) > 0.8 || Math.abs(pp[1]! - gp[1]!) > 2) continue;
        g.get(Goal)!.reached = true;
        pc.done = true;
        pc.vx = 0;
        hud(world, pc);
        events.emit('level.complete', { coins: pc.coins, time: pc.time, deaths: pc.deaths });
        // 所有（有人控制的）角色都到终点才算通关；单机只有一个角色
        if (players.every((x) => x.get(PlayerControl)!.done || (net.isServer && !net.ownerOf(x)))) {
          const team = players.reduce((s, x) => s + x.get(PlayerControl)!.coins, 0);
          metrics.set('time', pc.time);
          metrics.finish('win', { coins: team, total: pc.total, time: pc.time, deaths: pc.deaths });
        }
      }
    }
  },
});