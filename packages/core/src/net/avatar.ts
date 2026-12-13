// 默认联机角色（docs/15 第 7 节）：project.json 的 multiplayer.avatar 打开时，联机运行（服务器 / 客户端）里引擎给每个加入的玩家
// 生成一个胶囊体，按 move 动作在地面（XZ）上移动——没写任何联机脚本的 3D 项目（例如 blank-3d）也能多人进同一个场景互相看到。
// 单机运行不生成（单机行为不变）。项目自己处理加入事件（生成自己的角色）时把 avatar 关掉。
import { defineSystem, type World } from '../ecs';
import { NET_JOIN, NET_LEAVE, netOf, type NetJoinEvent, type NetLeaveEvent } from './context';

export interface NetAvatarSettings {
  /** 移动速度（米/秒，默认 5） */
  speed?: number;
  /** 出生点：实体名（默认找名字是 SpawnPoint 或带 SpawnPoint 组件的实体，没有就在原点附近） */
  spawn?: string;
  /** 每个玩家的颜色（按加入序号循环） */
  colors?: string[];
}

const COLORS = ['#4cc9f0', '#f72585', '#ffd166', '#06d6a0', '#b388ff', '#ff8c42'];

export function netAvatarSystem(o: NetAvatarSettings) {
  const speed = o.speed ?? 5;
  const colors = o.colors?.length ? o.colors : COLORS;
  return defineSystem({
    name: 'aige.net.avatar',
    phase: 'logic',
    update({ world, dt }) {
      const ctx = netOf(world);
      if (ctx.mode === 'offline') return;
      if (ctx.authority) {
        for (const j of world.events.read('aige.net.avatar', NET_JOIN, world.time.fixedFrame) as NetJoinEvent[]) {
          if (world.query(['Replicated']).some((h) => h.get<{ owner: string }>('Replicated').owner === j.playerId && h.has('NetAvatar'))) continue;
          const base = spawnPos(world, o.spawn);
          const a = (j.index * 2.399) % (Math.PI * 2);
          world.spawn({
            name: 'Player ' + (j.index + 1),
            components: {
              Transform: { pos: [base[0] + Math.cos(a) * 1.5 * Math.min(1, j.index), base[1], base[2] + Math.sin(a) * 1.5 * Math.min(1, j.index)], rot: [0, 0, 0], scale: [1, 1, 1] },
              Primitive: { shape: 'capsule', size: [0.8, 1.8, 0.8], color: colors[j.index % colors.length]!, roughness: 0.6, metallic: 0, castShadow: true, material: null },
              Replicated: { owner: j.playerId, sync: 'Transform', rate: 20, predict: true, interest: -1 },
              NetAvatar: { index: j.index },
            },
          });
        }
        for (const l of world.events.read('aige.net.avatar', NET_LEAVE, world.time.fixedFrame) as NetLeaveEvent[]) {
          for (const h of world.query(['NetAvatar', 'Replicated'])) if (h.get<{ owner: string }>('Replicated').owner === l.playerId) world.destroy(h);
        }
      }
      for (const h of world.query(['NetAvatar', 'Replicated', 'Transform'])) {
        if (!ctx.controls(h.record)) continue;
        const inp = ctx.inputOf(h.get<{ owner: string }>('Replicated').owner);
        let m: [number, number] = [0, 0];
        try { m = inp.axis2('move'); } catch { /* 没有 move 动作 */ }
        const tr = h.get<{ pos: number[]; rot: number[] }>('Transform');
        if (m[0] || m[1]) {
          tr.pos = [tr.pos[0]! + m[0] * speed * dt, tr.pos[1]!, tr.pos[2]! - m[1] * speed * dt];
          tr.rot = [0, (Math.atan2(m[0], m[1]) * 180) / Math.PI, 0];
        }
      }
    },
  });
}

function spawnPos(world: World, name?: string): [number, number, number] {
  const e = (name ? world.find(name) : undefined) ?? world.find('SpawnPoint') ?? world.query(['SpawnPoint'])[0];
  const p = e?.get<{ pos: number[] }>('Transform')?.pos;
  return p ? [p[0]!, p[1]!, p[2]!] : [0, 0.9, 0];
}
