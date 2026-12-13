// 播放器的联机客户端（docs/15 第 6 节）：连服务器（WebSocket，不通时降级为 SSE / 长轮询 + POST）、加入对局、
// 每个固定步把本地输入发给服务器、应用服务器快照（新建 / 更新 / 删除实体）、远端实体插值、自己的实体本地预测 + 平滑校正、掉线自动重连。
import { applyDelta, getTwoDBackend, InterpBuffer, NET_PROTOCOL, NetContext, peekNet, bindNet, prepareNet, Reconciler, ServerClock, services, defineSystem, netAvatarSystem, type ClientMsg, type EntityRecord, type NetPlayer, type NetSettings, type ReplicatedValue, type ServerMsg, type SnapshotMsg, type StateDelta, type World } from '@aige/core';

export type NetTransportKind = 'ws' | 'sse' | 'poll';

export interface NetClientOptions {
  /** 对局码（邀请链接 ?join=XXXX）；没有时新建对局 */
  code: string | null;
  name?: string | null;
  settings: NetSettings;
  /** 强制使用的通道；默认先试 WebSocket，不通时用 SSE，再不通用长轮询 */
  transport?: NetTransportKind | null;
  /** 模拟网络延迟：每个方向额外延迟的毫秒数（测试用，?lag=150） */
  lag?: number;
  /** 服务器地址（默认和网页同一个地址） */
  base?: string;
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void;
  onStatus?: (s: NetStatus) => void;
}

export interface NetStatus { state: 'connecting' | 'connected' | 'reconnecting' | 'failed'; code: string | null; you: string | null; players: NetPlayer[]; transport: NetTransportKind | null; message?: string }

interface Transport {
  kind: NetTransportKind;
  send(msg: ClientMsg): void;
  close(): void;
  onMessage: (m: ServerMsg) => void;
  onClose: (reason: string) => void;
  bytesIn: number;
  /** 收到 onMessage 之前到的消息（useTransport 接上之后补发） */
  early?: ServerMsg[];
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

function wsTransport(base: string, hello: ClientMsg, timeoutMs: number): Promise<Transport> {
  return new Promise((resolve, reject) => {
    if (typeof WebSocket === 'undefined') { reject(new Error('浏览器不支持 WebSocket')); return; }
    const u = new URL('net/ws', base);
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
    let ws: WebSocket;
    try { ws = new WebSocket(u.href); } catch (e) { reject(e as Error); return; }
    let settled = false;
    const t: Transport = { kind: 'ws', bytesIn: 0, send: (m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); }, close: () => { try { ws.close(); } catch { /* 已断开 */ } }, onMessage: () => {}, onClose: () => {} };
    const timer = setTimeout(() => { if (!settled) { settled = true; try { ws.close(); } catch { /* 忽略 */ } reject(new Error('WebSocket 连接超时')); } }, timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify(hello));
    ws.onmessage = (ev) => {
      const s = String(ev.data);
      t.bytesIn += s.length;
      let m: ServerMsg;
      try { m = JSON.parse(s) as ServerMsg; } catch { return; }
      if (!settled) {
        settled = true; clearTimeout(timer);
        if (m.t === 'error') { reject(Object.assign(new Error(m.message), { code: m.code })); return; }
        t.early = [m];
        resolve(t);
        return;
      }
      if (t.early) t.early.push(m); else t.onMessage(m);
    };
    ws.onclose = (ev) => { if (!settled) { settled = true; clearTimeout(timer); reject(new Error('WebSocket 连接失败（' + ev.code + '）')); return; } t.onClose('WebSocket 断开（' + ev.code + '）'); };
    ws.onerror = () => { /* onclose 会接着触发 */ };
  });
}

async function httpTransport(base: string, hello: ClientMsg, kind: 'sse' | 'poll', timeoutMs: number): Promise<Transport> {
  const r = await fetch(new URL('net/open', base), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(hello) });
  if (!r.ok) throw new Error('联机服务器不可用（HTTP ' + r.status + '）');
  const o = (await r.json()) as { sid: string | null; msgs: ServerMsg[] };
  const err = o.msgs.find((m) => m.t === 'error') as Extract<ServerMsg, { t: 'error' }> | undefined;
  if (!o.sid) throw Object.assign(new Error(err?.message ?? '加入失败'), { code: err?.code });
  const sid = o.sid;
  let closed = false;
  let outbox: ClientMsg[] = [];
  let sending = false;
  const flush = async () => {
    if (sending || !outbox.length || closed) return;
    sending = true;
    const msgs = outbox; outbox = [];
    try {
      const res = await fetch(new URL('net/send', base), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sid, msgs }) });
      if (res.status === 410) { closed = true; t.onClose('服务器已断开'); }
    } catch { /* 下一批再发 */ }
    sending = false;
    if (outbox.length) setTimeout(flush, 0);
  };
  const t: Transport = {
    kind, bytesIn: 0,
    send: (m) => { outbox.push(m); if (outbox.length === 1) setTimeout(flush, 16); },
    close: () => { if (closed) return; closed = true; es?.close(); void fetch(new URL('net/send', base), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sid, msgs: [{ t: 'bye' }] }) }).catch(() => {}); },
    onMessage: () => {}, onClose: () => {},
  };
  let es: EventSource | null = null;
  let first: ((ok: boolean) => void) | null = null;
  const gotFirst = new Promise<boolean>((res) => { first = res; setTimeout(() => res(false), timeoutMs); });
  const deliver = (m: ServerMsg) => { if (first) { first(true); first = null; } if (t.early) t.early.push(m); else t.onMessage(m); };
  t.early = [];
  if (kind === 'sse') {
    es = new EventSource(new URL('net/sse?sid=' + encodeURIComponent(sid), base).href);
    es.onmessage = (ev) => { t.bytesIn += String(ev.data).length; try { deliver(JSON.parse(String(ev.data)) as ServerMsg); } catch { /* 忽略坏消息 */ } };
    es.onerror = () => { if (es && es.readyState === 2 && !closed) { closed = true; t.onClose('SSE 断开'); } };
  } else {
    void (async () => {
      while (!closed) {
        try {
          const res = await fetch(new URL('net/poll?sid=' + encodeURIComponent(sid), base), { cache: 'no-store' });
          if (res.status === 410) { if (!closed) { closed = true; t.onClose('服务器已断开'); } break; }
          const s = await res.text();
          t.bytesIn += s.length;
          for (const m of JSON.parse(s) as ServerMsg[]) deliver(m);
        } catch { await delay(500); }
      }
    })();
  }
  if (!(await gotFirst)) { t.close(); throw new Error((kind === 'sse' ? 'SSE' : '长轮询') + ' 没有收到服务器消息'); }
  return t;
}

const BODY_COMPONENTS = ['RigidBody2D', 'CharacterController2D', 'Collider2D', 'RigidBody', 'Collider', 'CharacterController'];

export class NetClient {
  you: string | null = null;
  code: string | null;
  token: string | null = null;
  players: NetPlayer[] = [];
  settings: NetSettings;
  ctx: NetContext | null = null;
  world: World | null = null;
  transport: Transport | null = null;
  status: NetStatus['state'] = 'connecting';
  private clock = new ServerClock();
  private interp = new Map<string, InterpBuffer>();
  private recon = new Map<string, Reconciler>();
  /** 服务器上一次给的 Transform（合并增量后） */
  private serverTr = new Map<string, { pos: number[]; rot: number[] }>();
  /** 由网络新建或更新过的实体（全量快照时删掉不在快照里的） */
  private netIds = new Set<string>();
  private inbox: ServerMsg[] = [];
  private inputFrames: Array<[number, Record<string, unknown>, string[]?]> = [];
  private lastAck = 0;
  private closing = false;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  readonly stats = { rtt: 0, snapshots: 0, bytesIn: 0, corrections: 0, snaps: 0, maxError: 0, reconnects: 0, created: 0, removed: 0 };

  constructor(readonly o: NetClientOptions) {
    this.code = o.code;
    this.settings = o.settings;
    if (this.code) this.token = this.loadToken(this.code);
  }

  private base(): string { return this.o.base ?? location.href; }
  private log(level: 'info' | 'warn' | 'error', msg: string) { this.o.log?.(level, msg); }
  private loadToken(code: string): string | null { try { return sessionStorage.getItem('aige.net.' + code); } catch { return null; } }
  private saveToken(): void { try { if (this.code && this.token) sessionStorage.setItem('aige.net.' + this.code, this.token); } catch { /* 隐私模式 */ } }
  private emitStatus(message?: string) { this.o.onStatus?.({ state: this.status, code: this.code, you: this.you, players: this.players, transport: this.transport?.kind ?? null, message }); }

  /** 连接并加入；收到 welcome 后返回 */
  async connect(): Promise<void> {
    const hello: ClientMsg = { t: 'hello', protocol: NET_PROTOCOL, code: this.code, token: this.token, name: this.o.name ?? null };
    const order: NetTransportKind[] = this.o.transport ? [this.o.transport] : ['ws', 'sse', 'poll'];
    let lastErr: Error | null = null;
    for (const kind of order) {
      try {
        const t = kind === 'ws' ? await wsTransport(this.base(), hello, 4000) : await httpTransport(this.base(), hello, kind, 5000);
        this.useTransport(t);
        return;
      } catch (e) {
        lastErr = e as Error;
        const code = (e as { code?: string }).code;
        if (code === 'FULL' || code === 'BAD_CODE' || code === 'BAD_PROTOCOL') break;
        this.log('warn', '联机通道 ' + kind + ' 不可用：' + lastErr.message + (kind !== order[order.length - 1] ? '，改用下一种' : ''));
      }
    }
    this.status = 'failed';
    this.emitStatus(lastErr?.message);
    throw lastErr ?? new Error('连不上联机服务器');
  }

  private useTransport(t: Transport): void {
    this.transport = t;
    const lag = Math.max(0, this.o.lag ?? 0);
    t.onMessage = (m) => { if (lag) setTimeout(() => this.receive(m), lag); else this.receive(m); };
    t.onClose = (reason) => { if (this.transport === t && !this.closing) void this.reconnect(reason); };
    const early = t.early ?? [];
    t.early = undefined;
    for (const m of early) t.onMessage(m);
    if (!this.pingTimer) this.pingTimer = setInterval(() => this.sendMsg({ t: 'ping', c: performance.now() }), 1000);
  }

  private sendMsg(m: ClientMsg): void {
    const t = this.transport;
    if (!t) return;
    const lag = Math.max(0, this.o.lag ?? 0);
    if (lag) setTimeout(() => t.send(m), lag); else t.send(m);
  }

  private async reconnect(reason: string): Promise<void> {
    this.status = 'reconnecting';
    this.transport = null;
    this.emitStatus(reason);
    this.log('warn', '联机连接断开（' + reason + '），正在重连…');
    const until = performance.now() + (this.settings.reconnectSeconds ?? 30) * 1000;
    while (!this.closing && performance.now() < until) {
      await delay(1000);
      const hello: ClientMsg = { t: 'hello', protocol: NET_PROTOCOL, code: this.code, token: this.token, name: this.o.name ?? null };
      for (const kind of (this.o.transport ? [this.o.transport] : ['ws', 'sse', 'poll']) as NetTransportKind[]) {
        try {
          const t = kind === 'ws' ? await wsTransport(this.base(), hello, 3000) : await httpTransport(this.base(), hello, kind, 4000);
          this.stats.reconnects++;
          this.useTransport(t);
          return;
        } catch { /* 试下一种 */ }
      }
    }
    if (!this.closing) { this.status = 'failed'; this.emitStatus('重连失败'); }
  }

  /** 手动断开（测试“掉线重连”用：不发 bye，服务器按掉线处理） */
  drop(): void { this.transport?.close(); }

  /** 离开对局 */
  leave(): void {
    this.closing = true;
    this.sendMsg({ t: 'bye' });
    setTimeout(() => this.transport?.close(), 50);
    if (this.pingTimer) clearInterval(this.pingTimer);
  }

  private receive(m: ServerMsg): void {
    if (m.t === 'welcome') {
      this.you = m.you; this.code = m.code; this.token = m.token; this.settings = m.settings;
      this.saveToken();
      this.status = 'connected';
      this.clock.observe(m.tm, performance.now() / 1000);
      this.setPlayers(m.players);
      if (this.ctx) this.ctx.localPlayer = m.you;
      this.emitStatus();
      return;
    }
    if (m.t === 'pong') { this.stats.rtt = Math.round(performance.now() - m.c); return; }
    if (m.t === 'players') { this.setPlayers(m.players); this.emitStatus(); return; }
    if (m.t === 'error') { this.log('error', '联机：' + m.message); return; }
    if (m.t === 'snap') { this.clock.observe(m.tm, performance.now() / 1000); this.stats.snapshots++; }
    this.inbox.push(m);
  }

  private setPlayers(list: NetPlayer[]): void {
    const ctx = this.ctx;
    if (ctx) {
      const ids = new Set(list.map((p) => p.id));
      for (const id of [...ctx.players.keys()]) if (!ids.has(id)) ctx.leave(id, 'left');
      for (const p of list) { if (ctx.players.has(p.id)) ctx.update(p); else ctx.join(p); }
    }
    this.players = list;
  }

  /** 播放器创建运行世界之前调用：让脚本从第一帧起就看到客户端模式 */
  prepare(): void {
    prepareNet((w) => this.makeContext(w));
  }

  private makeContext(w: World): NetContext {
    const ctx = new NetContext(w, 'client', this.you, this.settings);
    this.ctx = ctx;
    for (const p of this.players) ctx.join(p);
    return ctx;
  }

  /** 运行世界建好之后调用：挂上收发和插值 */
  attach(world: World): void {
    prepareNet(null);
    this.world = world;
    let ctx = peekNet(world);
    if (!ctx || ctx.mode !== 'client') { ctx = this.makeContext(world); bindNet(world, ctx); }
    this.ctx = ctx;
    ctx.stats = this.stats as unknown as Record<string, number>;
    // 固定步开始前：应用收到的消息、补上预测校正
    world.beforeStep.push(() => this.beforeStep());
    // 固定步末尾：记录本步的输入帧和自己实体的位置（排在所有系统之后登记，所以最后执行）
    if (this.settings.avatar) world.addSystem(netAvatarSystem(this.settings.avatar));
    world.addSystem(defineSystem({ name: 'aige.net.record', phase: 'post-logic', update: () => this.afterStep() }));
    // 每帧：没有固定步时也应用消息；远端实体插值；把攒下的输入发出去
    world.addSystem(defineSystem({ name: 'aige.net.view', phase: 'render-sync', before: ['aige.render-sync', 'aige.render2d'], update: () => this.renderFrame() }));
  }

  private beforeStep(): void {
    this.applyInbox();
    const w = this.world!;
    for (const [id, r] of this.recon) {
      const d = r.take();
      if (!d) continue;
      const rec = w.entities.get(id);
      const pos = (rec?.components.get('Transform') as { pos?: number[] } | undefined)?.pos;
      if (!rec || !pos) continue;
      this.setPos(rec, [pos[0]! + d[0]!, pos[1]! + d[1]!, pos[2]! + d[2]!], true);
    }
  }

  private afterStep(): void {
    const w = this.world!, ctx = this.ctx!;
    const seq = w.time.fixedFrame;
    // 输入帧：动作值 + 本步按下过的按钮
    const values = w.input.values();
    const pressed: string[] = [];
    for (const name of w.input.actionNames()) if (w.input.actionType(name) === 'button' && w.input.pressed(name)) pressed.push(name);
    if (this.you && this.status === 'connected') this.inputFrames.push(pressed.length ? [seq, values, pressed] : [seq, values]);
    if (this.inputFrames.length > 120) this.inputFrames.splice(0, this.inputFrames.length - 120);
    for (const rec of w.entities.values()) {
      if (rec.alive === false || !ctx.controls(rec)) continue;
      const pos = (rec.components.get('Transform') as { pos?: number[] } | undefined)?.pos;
      if (!pos) continue;
      let r = this.recon.get(rec.id);
      if (!r) { r = new Reconciler({ snapDistance: 2.5 }); this.recon.set(rec.id, r); }
      r.record(seq, pos);
    }
    // 脚本 net.send 的远程事件
    while (ctx.outbox.length) { const m = ctx.outbox.shift()!; this.sendMsg({ t: 'ev', type: m.type, data: m.data }); }
  }

  private renderFrame(): void {
    const w = this.world!;
    if (w) this.applyInbox();
    if (this.inputFrames.length) { this.sendMsg({ t: 'in', frames: this.inputFrames.splice(0) as never }); }
    if (!this.clock.ready) return;
    const t = this.clock.now(performance.now() / 1000) - (this.settings.interpDelayMs ?? 100) / 1000;
    for (const [id, buf] of this.interp) {
      const rec = w.entities.get(id);
      if (!rec || rec.alive === false) { this.interp.delete(id); continue; }
      if (this.ctx!.controls(rec)) continue;
      const s = buf.sample(t);
      if (!s) continue;
      const tr = rec.components.get('Transform') as { pos: number[]; rot: number[] } | undefined;
      if (!tr) continue;
      tr.rot = [s.rot[0] ?? 0, s.rot[1] ?? 0, s.rot[2] ?? 0];
      this.setPos(rec, s.pos, false);
    }
    this.stats.bytesIn = this.transport?.bytesIn ?? this.stats.bytesIn;
    let c = 0, sn = 0, mx = 0;
    for (const r of this.recon.values()) { c += r.corrections; sn += r.snaps; mx = Math.max(mx, r.maxError); }
    this.stats.corrections = c; this.stats.snaps = sn; this.stats.maxError = Math.round(mx * 1000) / 1000;
  }

  /** 移动实体：有刚体 / 角色控制器时连物理一起移（keepVelocity：保留竖直速度，校正时不打断跳跃） */
  private setPos(rec: EntityRecord, pos: number[], keepVelocity: boolean): void {
    const tr = rec.components.get('Transform') as { pos: number[] } | undefined;
    if (!tr) return;
    const p: [number, number, number] = [pos[0] ?? 0, pos[1] ?? 0, pos[2] ?? tr.pos[2] ?? 0];
    if (BODY_COMPONENTS.some((c) => rec.components.has(c))) {
      const two = getTwoDBackend();
      if (two && (rec.components.has('RigidBody2D') || rec.components.has('CharacterController2D') || rec.components.has('Collider2D'))) {
        const v = keepVelocity ? two.physics.velocity(rec.id) : null;
        two.physics.setPosition(rec.id, [p[0], p[1]]);
        if (v) two.physics.setVelocity(rec.id, v);
      } else {
        try { services.physics.setPosition(rec.id, p); } catch { /* 没有物理 */ }
      }
    }
    tr.pos = p;
  }

  private applyInbox(): void {
    const w = this.world;
    if (!w) return;
    while (this.inbox.length) {
      const m = this.inbox.shift()!;
      if (m.t === 'snap') this.applySnapshot(w, m);
      else if (m.t === 'ev') this.ctx?.receive(m.type, m.from, m.data);
    }
  }

  private applySnapshot(w: World, m: SnapshotMsg): void {
    const ctx = this.ctx!;
    this.lastAck = m.ack;
    const mentioned = new Set<string>();
    for (const c of m.c ?? []) {
      mentioned.add(c.id);
      const cur = w.entities.get(c.id);
      if (cur && cur.alive !== false) applyDelta(cur, c.components);
      else {
        const rec: EntityRecord = { id: c.id, name: c.name, parent: c.parent, tags: [...c.tags], components: new Map(Object.entries(JSON.parse(JSON.stringify(c.components)) as Record<string, Record<string, unknown>>)), alive: true };
        w.entities.set(rec.id, rec);
        for (const fn of w.onSpawn) fn(rec);
        this.stats.created++;
      }
      this.netIds.add(c.id);
      this.noteTransform(c.id, c.components, m.tm);
    }
    for (const [id, d] of m.u ?? []) {
      mentioned.add(id);
      const rec = w.entities.get(id);
      if (!rec || rec.alive === false) continue;
      this.netIds.add(id);
      const own = ctx.controls(rec) || this.isOwnPredicted(rec, d);
      applyDelta(rec, d, (comp) => comp === 'Transform');
      this.noteTransform(id, d, m.tm);
      if (!own && d.Transform && !this.interp.has(id)) {
        // 第一次收到：直接放到服务器位置
        const s = this.serverTr.get(id)!;
        this.setPos(rec, s.pos, false);
      }
    }
    for (const id of m.r ?? []) { if (w.entities.get(id)) { w.destroy(id); this.stats.removed++; } this.interp.delete(id); this.recon.delete(id); this.serverTr.delete(id); this.netIds.delete(id); }
    if (m.full) for (const id of [...this.netIds]) if (!mentioned.has(id)) { w.destroy(id); this.netIds.delete(id); this.interp.delete(id); this.recon.delete(id); this.serverTr.delete(id); }
    // 自己的实体：和服务器在 ack 那一帧的位置比较，偏差平滑补上
    for (const [id, r] of this.recon) {
      const rec = w.entities.get(id);
      const s = this.serverTr.get(id);
      if (!rec || !s || !ctx.controls(rec)) continue;
      const cur = (rec.components.get('Transform') as { pos: number[] }).pos;
      const c = r.reconcile(m.ack, s.pos, cur);
      if (c?.snap) this.setPos(rec, [cur[0]! + c.offset[0]!, cur[1]! + c.offset[1]!, cur[2]! + c.offset[2]!], false);
    }
  }

  private isOwnPredicted(rec: EntityRecord, d: StateDelta): boolean {
    const rep = (d.Replicated ?? rec.components.get('Replicated')) as Partial<ReplicatedValue> | undefined;
    return !!rep && rep.owner === this.you && rep.predict !== false;
  }

  /** 记下服务器的 Transform（合并增量），远端实体放进插值缓冲 */
  private noteTransform(id: string, d: StateDelta, tm: number): void {
    const tr = d.Transform as { pos?: number[]; rot?: number[] } | undefined;
    const prev = this.serverTr.get(id);
    if (!tr && !prev) return;
    const s = { pos: tr?.pos ? [...tr.pos] : prev?.pos ?? [0, 0, 0], rot: tr?.rot ? [...tr.rot] : prev?.rot ?? [0, 0, 0] };
    this.serverTr.set(id, s);
    const rec = this.world?.entities.get(id);
    if (rec && this.ctx?.controls(rec)) return;
    let b = this.interp.get(id);
    if (!b) { b = new InterpBuffer(); this.interp.set(id, b); }
    b.push({ t: tm, pos: s.pos, rot: s.rot });
  }

  /** 调试 / 自动化测试用的只读状态 */
  info(): Record<string, unknown> {
    return { state: this.status, code: this.code, you: this.you, players: this.players, transport: this.transport?.kind ?? null, ack: this.lastAck, stats: { ...this.stats } };
  }
}

/** 邀请链接：当前地址加上 ?join=对局码（去掉 lag、transport、name 这些测试参数） */
export function inviteLink(href: string, code: string): string {
  const u = new URL(href);
  for (const k of ['lag', 'transport', 'name', 'seed']) u.searchParams.delete(k);
  u.searchParams.set('join', code);
  return u.href;
}
