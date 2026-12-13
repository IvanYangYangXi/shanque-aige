// 联机上下文（docs/15）：每个 World 一个，记录运行模式（单机 / 服务器 / 客户端）、玩家列表、每个玩家的输入。
// 纯逻辑，Node 和浏览器都能跑。SDK 的 net、input.of 读它；服务器（@aige/net-server）和客户端（播放器）负责填充。
import { defineComponent, t } from '../schema';
import { InputState, type ActionValue, type InputConfig } from '../input';
import type { EntityHandle, EntityRecord, World } from '../ecs';

export type NetMode = 'offline' | 'server' | 'client';

/** 加入 / 离开事件（脚本用 events.read 或 net.joins() / net.leaves() 读） */
export const NET_JOIN = 'aige.net.join';
export const NET_LEAVE = 'aige.net.leave';
/** 单机模式下唯一的本地玩家 ID */
export const LOCAL_PLAYER = 'local';

/** project.json 的 multiplayer（docs/03 第 4.1 节、docs/15 第 3 节） */
export interface NetSettings {
  /** 开启后 Web 构建输出联机服务器（server.mjs） */
  enabled?: boolean;
  /** 每个对局最多几个玩家（默认 4） */
  maxPlayers?: number;
  /** 快照下发频率（Hz，默认 20，范围 5～30） */
  snapshotRate?: number;
  /** 兴趣范围（米）：只下发离玩家自己的实体这么近的网络实体；0 表示全部下发（默认 0） */
  interestRadius?: number;
  /** 掉线后保留角色的秒数（默认 30） */
  reconnectSeconds?: number;
  /** 对局没有在线玩家多少秒后回收（默认 60） */
  emptySeconds?: number;
  /** 远端实体插值延迟（毫秒，默认 100） */
  interpDelayMs?: number;
  /** 默认联机角色（见 avatar.ts）：没写联机脚本的 3D 项目也能多人移动；null / 不写表示不用 */
  avatar?: import('./avatar').NetAvatarSettings | null;
}

export const DEFAULT_NET_SETTINGS: Required<NetSettings> = Object.freeze({ enabled: false, maxPlayers: 4, snapshotRate: 20, interestRadius: 0, reconnectSeconds: 30, emptySeconds: 60, interpDelayMs: 100, avatar: null });

export function netSettingsOf(raw: NetSettings | null | undefined): Required<NetSettings> {
  const r = { ...DEFAULT_NET_SETTINGS, ...(raw ?? {}) };
  r.maxPlayers = Math.max(1, Math.min(16, Math.round(r.maxPlayers)));
  r.snapshotRate = Math.max(5, Math.min(30, Math.round(r.snapshotRate)));
  r.interestRadius = Math.max(0, r.interestRadius);
  return r;
}

export interface NetPlayer {
  id: string;
  name: string;
  /** 加入顺序（0 开始，空出来的序号会被后来者复用） */
  index: number;
  /** 房主（最早加入且在线的玩家） */
  host: boolean;
  /** 掉线等待重连时为 false */
  connected: boolean;
}

export interface NetJoinEvent { playerId: string; name: string; index: number; host: boolean }
export interface NetLeaveEvent { playerId: string; reason: 'left' | 'timeout' | 'kicked' }
/** 远程事件（net.send 发来的）：作为同名游戏事件发出，data 里是发送者和内容 */
export interface NetMessageEvent<T = unknown> { from: string; data: T }

/** 网络同步组件：标记实体要由服务器下发给客户端（docs/15 第 4 节） */
export const Replicated = defineComponent('Replicated', {
  owner: t.string('', { label: '归属玩家', description: '玩家 ID；为空表示归服务器。归属玩家的客户端会本地预测这个实体' }),
  sync: t.string('Transform', { label: '同步内容', description: '逗号分隔：组件名（整个组件）或 组件.字段，例如 "Transform,Sprite.flipX,Score.value"' }),
  rate: t.number(20, { label: '频率', min: 1, max: 30, description: '每秒最多下发几次（受项目的快照频率限制）' }),
  predict: t.bool(true, { label: '本地预测', description: '归属玩家的客户端先在本地按输入移动，再按服务器结果平滑校正' }),
  interest: t.number(-1, { label: '兴趣范围', description: '米；-1 用项目设置，0 表示总是下发' }),
}, { label: '网络同步', category: '联机', description: '联机时由服务器下发给客户端的实体：同步哪些组件 / 字段、频率、归属哪个玩家。单机运行时没有作用。' }, true);

/** 默认联机角色的标记（avatar.ts 生成） */
export const NetAvatar = defineComponent('NetAvatar', { index: t.number(0, { label: '玩家序号' }) }, { label: '默认联机角色', category: '联机', description: '引擎给加入的玩家生成的默认角色（project.json 的 multiplayer.avatar）。' }, true);

export interface ReplicatedValue { owner: string; sync: string; rate: number; predict: boolean; interest: number }

/** 一个玩家的输入：输入帧（客户端每个固定步一帧）排队，服务器每个固定步取一帧 */
export interface NetInputFrame {
  /** 客户端的固定步序号 */
  seq: number;
  /** 动作值（button 为是否按住） */
  values: Record<string, ActionValue>;
  /** 这一步里按下过的按钮（按下又松开在一步之内时 values 里是 false） */
  pressed?: string[];
}

export class NetContext {
  readonly players = new Map<string, NetPlayer>();
  private inputs = new Map<string, InputState>();
  private neutral: InputState | null = null;
  /** 要发出去的远程事件（服务器 / 客户端每步取走） */
  readonly outbox: Array<{ type: string; data: unknown; to: string | null }> = [];
  settings: Required<NetSettings>;
  /** 客户端统计（播放器写入，net.stats() 读） */
  stats: Record<string, number> = {};

  constructor(readonly world: World, readonly mode: NetMode, public localPlayer: string | null, settings?: NetSettings | null) {
    this.settings = netSettingsOf(settings);
  }

  /** 服务器或单机：这个世界里的结果算数（生成实体、加分、判定胜负都只在 authority 为 true 时做） */
  get authority(): boolean { return this.mode !== 'client'; }

  /** 玩家的输入。单机：总是本地输入；客户端：自己是本地输入，别人是空输入；服务器：客户端发来的输入 */
  inputOf(playerId: string | null | undefined): InputState {
    if (this.mode === 'offline') return this.world.input;
    if (this.mode === 'client') return playerId && playerId === this.localPlayer ? this.world.input : this.empty();
    return (playerId && this.inputs.get(playerId)) || this.empty();
  }

  /** 服务器：取得（没有就建）玩家的输入状态 */
  playerInput(playerId: string): InputState {
    let s = this.inputs.get(playerId);
    if (!s) { s = new InputState(this.world.input.getConfig()); s.beginInject(); this.inputs.set(playerId, s); }
    return s;
  }
  dropInput(playerId: string): void { this.inputs.delete(playerId); }
  setInputConfig(c: InputConfig): void { for (const s of this.inputs.values()) s.setConfig(c); this.neutral?.setConfig(c); }

  private empty(): InputState {
    if (!this.neutral) { this.neutral = new InputState(this.world.input.getConfig()); this.neutral.beginInject(); }
    return this.neutral;
  }

  /** 这个世界是否推进这个实体：服务器和单机推进全部；客户端只推进归自己且开了本地预测的实体 */
  controls(r: EntityRecord): boolean {
    if (this.authority) return true;
    const rep = r.components.get('Replicated') as Partial<ReplicatedValue> | undefined;
    return !!rep && !!this.localPlayer && rep.owner === this.localPlayer && rep.predict !== false;
  }

  ownerOf(r: EntityRecord): string | null {
    const rep = r.components.get('Replicated') as Partial<ReplicatedValue> | undefined;
    return rep?.owner ? rep.owner : null;
  }

  /** 实体是否属于本机玩家。单机：没有归属或归属 local 的都算；服务器：总是 false */
  isLocal(r: EntityRecord): boolean {
    const o = this.ownerOf(r);
    if (this.mode === 'offline') return o === null || o === LOCAL_PLAYER;
    return this.mode === 'client' && !!o && o === this.localPlayer;
  }

  hostId(): string | null {
    for (const p of this.players.values()) if (p.host) return p.id;
    return null;
  }

  /** 玩家加入：登记并发出 aige.net.join 事件 */
  join(p: NetPlayer): void {
    this.players.set(p.id, { ...p });
    const ev: NetJoinEvent = { playerId: p.id, name: p.name, index: p.index, host: p.host };
    this.world.events.emit(NET_JOIN, ev, this.world.time.fixedFrame);
  }

  /** 玩家离开：移除并发出 aige.net.leave 事件 */
  leave(playerId: string, reason: NetLeaveEvent['reason'] = 'left'): void {
    if (!this.players.delete(playerId)) return;
    this.inputs.delete(playerId);
    const ev: NetLeaveEvent = { playerId, reason };
    this.world.events.emit(NET_LEAVE, ev, this.world.time.fixedFrame);
  }

  /** 更新玩家信息（在线状态、房主），不发事件 */
  update(p: NetPlayer): void { if (this.players.has(p.id)) this.players.set(p.id, { ...p }); }

  /** 远程事件：单机直接在本地发出；服务器发给客户端（to 为空表示所有人）；客户端发给服务器 */
  send(type: string, data: unknown, to: string | null = null): void {
    if (typeof type !== 'string' || !type) throw new Error('net.send 的 type 必须是非空字符串');
    if (this.mode === 'offline') { const ev: NetMessageEvent = { from: LOCAL_PLAYER, data: data ?? null }; this.world.events.emit(type, ev, this.world.time.fixedFrame); return; }
    let copy: unknown = null;
    try { copy = data === undefined ? null : JSON.parse(JSON.stringify(data)); } catch { throw new Error('net.send 的 data 必须能 JSON 序列化（' + type + '）'); }
    this.outbox.push({ type, data: copy, to });
  }

  /** 收到远程事件：作为游戏事件发出 */
  receive(type: string, from: string, data: unknown): void {
    const ev: NetMessageEvent = { from, data };
    this.world.events.emit(type, ev, this.world.time.fixedFrame);
  }
}

const contexts = new WeakMap<World, NetContext>();
let pending: ((w: World) => NetContext) | null = null;

/**
 * 世界的联机上下文。没有绑定过时：如果有 prepareNet 准备好的工厂就用它（播放器在创建世界之前调用），
 * 否则是单机模式（一个本地玩家 local，并马上发出它的加入事件）。
 */
export function netOf(world: World): NetContext {
  let c = contexts.get(world);
  if (c) return c;
  if (pending) { c = pending(world); pending = null; }
  else {
    c = new NetContext(world, 'offline', LOCAL_PLAYER);
    contexts.set(world, c);
    c.join({ id: LOCAL_PLAYER, name: '玩家 1', index: 0, host: true, connected: true });
    return c;
  }
  contexts.set(world, c);
  return c;
}

/** 给世界绑定联机上下文（服务器创建世界后、加载脚本前调用） */
export function bindNet(world: World, ctx: NetContext): void { contexts.set(world, ctx); }
/** 下一个第一次访问 netOf 的世界使用这个工厂（播放器创建运行世界之前调用；传 null 取消） */
export function prepareNet(factory: ((w: World) => NetContext) | null): void { pending = factory; }
/** 已经绑定的上下文（不创建） */
export function peekNet(world: World): NetContext | undefined { return contexts.get(world); }

/** 实体参数：名字 / ID / 句柄 → 记录 */
export function netRecord(world: World, e: string | EntityHandle | EntityRecord): EntityRecord | undefined {
  if (typeof e === 'string') return world.find(e)?.record;
  return 'record' in e ? e.record : e;
}
