// net（docs/15、docs/04 第 13.2.10 节）：联机。同一份脚本单机和联机都能跑：
// - 单机（编辑器里运行、无头模拟、没开联机的 Web 构建）：只有一个本地玩家 "local"，authority 为 true；
// - 服务器：权威模拟，authority 为 true，每个玩家的输入用 input.of(玩家 ID) 读；
// - 客户端：只推进归自己的实体（本地预测），其他实体由服务器快照驱动；authority 为 false。
import { NET_JOIN, NET_LEAVE, netOf, netRecord, type EntityHandle, type NetContext, type NetJoinEvent, type NetLeaveEvent, type NetMessageEvent, type NetMode, type NetPlayer } from '@aige/core';
import { activeWorld } from './host';

const ctx = (api: string): NetContext => netOf(activeWorld(api));
type EntityLike = string | EntityHandle;

export const net = {
  /** offline / server / client */
  get mode(): NetMode { return ctx('net.mode').mode; },
  get isServer(): boolean { return ctx('net.isServer').mode === 'server'; },
  get isClient(): boolean { return ctx('net.isClient').mode === 'client'; },
  get isOffline(): boolean { return ctx('net.isOffline').mode === 'offline'; },
  /** 服务器或单机：生成 / 销毁实体、加分、判胜负只在 authority 为 true 时做 */
  get authority(): boolean { return ctx('net.authority').authority; },
  /** 本机玩家 ID（单机为 "local"，服务器为 null） */
  get localPlayer(): string | null { return ctx('net.localPlayer').localPlayer; },
  /** 房主玩家 ID */
  get host(): string | null { return ctx('net.host').hostId(); },
  /** 当前玩家列表（含掉线等待重连的，connected 为 false） */
  players(): NetPlayer[] { return [...ctx('net.players').players.values()].map((p) => ({ ...p })); },
  player(id: string): NetPlayer | null { const p = ctx('net.player').players.get(id); return p ? { ...p } : null; },
  /** 本系统还没读过的加入事件（等于 events.read('aige.net.join')） */
  joins(): NetJoinEvent[] { const w = activeWorld('net.joins'); netOf(w); return w.events.read(w.currentSystem!, NET_JOIN, w.time.fixedFrame) as NetJoinEvent[]; },
  /** 本系统还没读过的离开事件（掉线超过重连时限也算离开） */
  leaves(): NetLeaveEvent[] { const w = activeWorld('net.leaves'); netOf(w); return w.events.read(w.currentSystem!, NET_LEAVE, w.time.fixedFrame) as NetLeaveEvent[]; },
  /** 这个世界是否推进这个实体（服务器、单机：全部；客户端：归自己且开了本地预测的） */
  controls(e: EntityLike): boolean { const w = activeWorld('net.controls'); const r = netRecord(w, e); return !!r && netOf(w).controls(r); },
  /** 实体的归属玩家（Replicated.owner；没有时为 null） */
  ownerOf(e: EntityLike): string | null { const w = activeWorld('net.ownerOf'); const r = netRecord(w, e); return r ? netOf(w).ownerOf(r) : null; },
  /** 实体是否属于本机玩家（单机：没有归属的也算；服务器：总是 false）——HUD、相机跟随用它挑“自己的角色” */
  isLocal(e: EntityLike): boolean { const w = activeWorld('net.isLocal'); const r = netRecord(w, e); return !!r && netOf(w).isLocal(r); },
  /** 归某个玩家的第一个实体（例如他的角色） */
  entityOf(playerId: string): EntityHandle | undefined {
    const w = activeWorld('net.entityOf');
    return w.query(['Replicated']).find((h) => (h.get<{ owner: string }>('Replicated')?.owner ?? '') === playerId);
  },
  /** 设置归属（没有 Replicated 组件时加上，sync 默认 Transform） */
  setOwner(e: EntityLike, playerId: string | null): void {
    const w = activeWorld('net.setOwner');
    const r = netRecord(w, e);
    if (!r) throw new Error('net.setOwner：实体不存在');
    const h = w.handle(r.id)!;
    h.add('Replicated', { owner: playerId ?? '' });
  },
  /**
   * 远程事件：客户端 → 服务器；服务器 → 客户端（to 为玩家 ID，不写表示所有人）；单机直接在本地发出。
   * 收到的一方用 net.messages(type) 或 events.read(type) 读到 { from, data }。
   */
  send(type: string, data?: unknown, to?: string): void { ctx('net.send').send(type, data, to ?? null); },
  messages<T = unknown>(type: string): NetMessageEvent<T>[] { const w = activeWorld('net.messages'); return w.events.read(w.currentSystem!, type, w.time.fixedFrame) as NetMessageEvent<T>[]; },
  /** 客户端网络统计：rtt（毫秒）、corrections（预测校正次数）、snaps（瞬移校正）、snapshots、bytesIn 等；单机为空对象 */
  stats(): Record<string, number> { return { ...ctx('net.stats').stats }; },
};
