// 一个对局（docs/15 第 3 节，文档里叫“房间”）：玩家（加入 / 掉线保留 / 重连 / 离开）、房主、输入队列、按固定步推进世界、按频率下发增量快照。
import { InputQueue, NET_PROTOCOL, SnapshotWriter, type ClientMsg, type NetInputFrame, type NetPlayer, type ServerMsg } from '@aige/core';
import type { GameSpec } from './game';
import { MatchWorld, type LogFn } from './host';

/** 一条到客户端的连接（WebSocket 或 HTTP 降级通道） */
export interface Conn {
  readonly transport: 'ws' | 'sse' | 'poll';
  send(msg: ServerMsg): void;
  close(reason?: string): void;
  /** 已发送字节数（统计） */
  bytesOut: number;
}

interface Slot {
  id: string;
  token: string;
  name: string;
  index: number;
  joinedAt: number;
  conn: Conn | null;
  /** 掉线时刻（毫秒）；在线时为 null */
  lostAt: number | null;
  writer: SnapshotWriter;
  queue: InputQueue<NetInputFrame>;
}

export interface MatchOptions {
  now?: () => number;
  log?: LogFn;
  seed?: number;
}

const randomToken = () => Array.from({ length: 24 }, () => 'abcdefghijkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 32)]).join('');

export class Match {
  readonly slots = new Map<string, Slot>();
  host!: MatchWorld;
  private acc = 0;
  private lastTick: number | null = null;
  private nextPlayer = 1;
  /** 最后一个在线玩家离开（或掉线）的时刻；有人在线时为 null */
  emptySince: number | null;
  readonly createdAt: number;
  stats = { steps: 0, snapshots: 0, bytesOut: 0, inputFrames: 0, dropped: 0, starved: 0 };
  private now: () => number;
  private log: LogFn;
  disposed = false;

  private constructor(readonly code: string, readonly game: GameSpec, o: MatchOptions) {
    this.now = o.now ?? (() => Date.now());
    this.log = o.log ?? (() => {});
    this.createdAt = this.now();
    this.emptySince = this.createdAt;
  }

  static async create(code: string, game: GameSpec, o: MatchOptions = {}): Promise<Match> {
    const m = new Match(code, game, o);
    m.host = await MatchWorld.create(game, o.seed ?? ((Math.random() * 0x7fffffff) | 0), (l, msg) => m.log(l, '[' + code + '] ' + msg));
    m.host.world.beforeStep.push(() => m.applyInputs());
    return m;
  }

  get settings() { return this.game.settings; }
  get world() { return this.host.world; }

  players(): NetPlayer[] {
    const hostId = this.hostId();
    return [...this.slots.values()].sort((a, b) => a.index - b.index).map((s) => ({ id: s.id, name: s.name, index: s.index, host: s.id === hostId, connected: !!s.conn }));
  }
  /** 房主：最早加入且在线的玩家（都掉线时是最早加入的） */
  hostId(): string | null {
    const list = [...this.slots.values()].sort((a, b) => a.joinedAt - b.joinedAt || a.index - b.index);
    return (list.find((s) => s.conn) ?? list[0])?.id ?? null;
  }
  get connectedCount(): number { let n = 0; for (const s of this.slots.values()) if (s.conn) n++; return n; }

  private freeIndex(): number {
    const used = new Set([...this.slots.values()].map((s) => s.index));
    let i = 0;
    while (used.has(i)) i++;
    return i;
  }

  /** 新玩家加入；满员返回 null */
  join(conn: Conn, name?: string | null): Slot | null {
    if (this.slots.size >= this.settings.maxPlayers) return null;
    const index = this.freeIndex();
    const s: Slot = {
      id: 'p' + this.nextPlayer++, token: randomToken(), name: (name && String(name).slice(0, 24)) || '玩家 ' + (index + 1), index,
      joinedAt: this.now(), conn, lostAt: null,
      writer: new SnapshotWriter({ sceneIds: this.game.scene.entities.map((e) => e.id) }),
      queue: new InputQueue<NetInputFrame>(),
    };
    this.slots.set(s.id, s);
    this.emptySince = null;
    const ctx = this.host.ctx;
    ctx.playerInput(s.id);
    ctx.join(this.players().find((p) => p.id === s.id)!);
    this.welcome(s);
    this.broadcastPlayers();
    this.log('info', '[' + this.code + '] ' + s.name + '（' + s.id + '）加入，' + this.slots.size + ' 人');
    return s;
  }

  /** 掉线后重连（凭 token）；找不到返回 null */
  rejoin(conn: Conn, token: string): Slot | null {
    const s = [...this.slots.values()].find((x) => x.token === token);
    if (!s) return null;
    if (s.conn && s.conn !== conn) s.conn.close('同一个玩家在别处重新连接');
    s.conn = conn;
    s.lostAt = null;
    s.writer.reset();
    s.queue.clear();
    this.emptySince = null;
    this.welcome(s);
    this.host.ctx.update(this.players().find((p) => p.id === s.id)!);
    this.broadcastPlayers();
    this.log('info', '[' + this.code + '] ' + s.name + ' 重连');
    return s;
  }

  private welcome(s: Slot): void {
    s.conn?.send({ t: 'welcome', protocol: NET_PROTOCOL, code: this.code, you: s.id, token: s.token, players: this.players(), settings: this.settings, f: this.world.time.fixedFrame, tm: this.world.time.elapsed, transport: s.conn.transport });
  }

  /** 连接断开：保留角色 reconnectSeconds 秒 */
  lost(conn: Conn): void {
    for (const s of this.slots.values()) {
      if (s.conn !== conn) continue;
      s.conn = null;
      s.lostAt = this.now();
      s.queue.clear();
      this.host.ctx.playerInput(s.id).clearInjected();
      this.host.ctx.update(this.players().find((p) => p.id === s.id)!);
      this.broadcastPlayers();
      this.log('info', '[' + this.code + '] ' + s.name + ' 掉线，保留 ' + this.settings.reconnectSeconds + ' 秒');
    }
    if (!this.connectedCount && this.emptySince === null) this.emptySince = this.now();
  }

  /** 玩家主动离开（或超时）：从世界里移除 */
  remove(id: string, reason: 'left' | 'timeout' | 'kicked'): void {
    const s = this.slots.get(id);
    if (!s) return;
    this.slots.delete(id);
    if (s.conn) s.conn.close('已离开');
    this.host.ctx.leave(id, reason);
    this.broadcastPlayers();
    this.log('info', '[' + this.code + '] ' + s.name + ' 离开（' + reason + '），剩 ' + this.slots.size + ' 人');
    if (!this.connectedCount && this.emptySince === null) this.emptySince = this.now();
  }

  slotOf(conn: Conn): Slot | undefined { for (const s of this.slots.values()) if (s.conn === conn) return s; return undefined; }

  onMessage(conn: Conn, msg: ClientMsg): void {
    const s = this.slotOf(conn);
    if (!s) return;
    if (msg.t === 'in') {
      if (!Array.isArray(msg.frames)) return;
      const frames: NetInputFrame[] = [];
      for (const f of msg.frames.slice(-120)) if (Array.isArray(f) && typeof f[0] === 'number' && f[1] && typeof f[1] === 'object') frames.push({ seq: f[0], values: f[1], pressed: Array.isArray(f[2]) ? f[2] : undefined });
      this.stats.inputFrames += frames.length;
      s.queue.push(frames);
    } else if (msg.t === 'ev') {
      if (typeof msg.type !== 'string' || !msg.type || msg.type.startsWith('aige.')) return;
      this.host.ctx.receive(msg.type, s.id, msg.data ?? null);
    } else if (msg.t === 'ping') {
      conn.send({ t: 'pong', c: msg.c, tm: this.world.time.elapsed });
    } else if (msg.t === 'bye') {
      this.remove(s.id, 'left');
    }
  }

  /** 每个固定步开始前：每个玩家取一帧输入写进他的输入状态 */
  private applyInputs(): void {
    const ctx = this.host.ctx;
    for (const s of this.slots.values()) {
      const st = ctx.playerInput(s.id);
      const f = s.conn ? s.queue.pop() : null;
      if (f) {
        st.clearInjected();
        for (const [k, v] of Object.entries(f.values)) {
          const pressed = f.pressed?.includes(k);
          try { st.inject(k, pressed && v === false ? true : v); } catch { /* 输入配置里没有这个动作 */ }
        }
      }
      st.step();
    }
  }

  /** 推进到 now：按 60Hz 固定步补齐（一次最多 6 步），每 60/snapshotRate 步下发一次快照 */
  tick(now = this.now()): number {
    if (this.disposed) return 0;
    const last = this.lastTick ?? now;
    this.lastTick = now;
    this.acc = Math.min(this.acc + (now - last) / 1000, 0.1);
    const dt = this.world.fixedDt;
    let steps = 0;
    const snapEvery = Math.max(1, Math.round(60 / this.settings.snapshotRate));
    const restore = this.host.activate();
    try {
      while (this.acc >= dt && steps < 6) {
        this.acc -= dt;
        try { this.world.stepFixed(1); } catch (e) { this.log('error', '[' + this.code + '] 推进出错：' + ((e as Error).stack ?? e)); }
        steps++;
        this.stats.steps++;
        this.flushOutbox();
        if (this.world.time.fixedFrame % snapEvery === 0) this.sendSnapshots();
      }
    } finally { restore(); }
    this.expire(now);
    return steps;
  }

  /** 立刻推进 n 个固定步（测试用） */
  stepNow(n: number): void {
    const snapEvery = Math.max(1, Math.round(60 / this.settings.snapshotRate));
    const restore = this.host.activate();
    try {
      for (let i = 0; i < n; i++) { this.world.stepFixed(1); this.stats.steps++; this.flushOutbox(); if (this.world.time.fixedFrame % snapEvery === 0) this.sendSnapshots(); }
    } finally { restore(); }
  }

  private flushOutbox(): void {
    const box = this.host.ctx.outbox;
    while (box.length) {
      const m = box.shift()!;
      for (const s of this.slots.values()) if (s.conn && (m.to === null || m.to === s.id)) s.conn.send({ t: 'ev', type: m.type, from: 'server', data: m.data });
    }
  }

  sendSnapshots(): void {
    const w = this.world;
    for (const s of this.slots.values()) {
      if (!s.conn) continue;
      const msg = s.writer.build(w, s.id, { frame: w.time.fixedFrame, time: w.time.elapsed, ack: s.queue.lastSeq, interestRadius: this.settings.interestRadius, snapshotRate: this.settings.snapshotRate });
      if (!msg) continue;
      s.conn.send(msg);
      this.stats.snapshots++;
    }
    let dropped = 0, starved = 0;
    for (const s of this.slots.values()) { dropped += s.queue.dropped; starved += s.queue.starved; }
    this.stats.dropped = dropped; this.stats.starved = starved;
  }

  /** 掉线超过时限的玩家移除 */
  expire(now = this.now()): void {
    for (const s of [...this.slots.values()]) if (!s.conn && s.lostAt !== null && now - s.lostAt >= this.settings.reconnectSeconds * 1000) this.remove(s.id, 'timeout');
  }

  /** 没有在线玩家超过 emptySeconds：可以回收 */
  idle(now = this.now()): boolean { return this.emptySince !== null && now - this.emptySince >= this.settings.emptySeconds * 1000; }

  broadcastPlayers(): void {
    const players = this.players();
    for (const s of this.slots.values()) s.conn?.send({ t: 'players', players });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const s of this.slots.values()) s.conn?.close('对局已结束');
    this.host.dispose();
  }
}
