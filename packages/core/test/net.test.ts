import { describe, expect, it } from 'vitest';
import { InputQueue, InterpBuffer, lerpAngle, NET_JOIN, NetContext, bindNet, netOf, parseSync, quantize, Reconciler, ServerClock, SnapshotWriter, World, type SceneDoc } from '../src';

const scene = (): SceneDoc => ({ format: 'aige.scene/1', id: 's_1', settings: {}, entities: [
  { id: 'e_ground', name: 'Ground', parent: null, tags: [], components: { Transform: { pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] } } },
  { id: 'e_coin', name: 'Coin', parent: null, tags: [], components: { Transform: { pos: [3, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] } } },
] });

describe('快照编解码', () => {
  it('parseSync 和量化', () => {
    const m = parseSync('Transform, Sprite.flipX,Score.value,Score.best');
    expect(m.get('Transform')).toBeNull();
    expect(m.get('Sprite')).toEqual(['flipX']);
    expect(m.get('Score')).toEqual(['value', 'best']);
    expect(m.get('Replicated')).toBeNull();
    expect(quantize({ a: [1.23456, 2], b: 0.00049 })).toEqual({ a: [1.235, 2], b: 0 });
  });

  it('新实体完整下发、之后只发变化的字段、销毁和场景实体移除', () => {
    const w = World.fromScene(scene());
    const wr = new SnapshotWriter({ sceneIds: ['e_ground', 'e_coin'] });
    const p = w.spawn({ name: 'P', components: { Transform: { pos: [1, 0, 0] }, Replicated: { owner: 'p1', sync: 'Transform,Score.value', rate: 20, predict: true, interest: -1 }, Score: { value: 0, secret: 9 } } });
    const s1 = wr.build(w, 'p1', { frame: 3, time: 0.05, ack: 0, interestRadius: 0, snapshotRate: 20 })!;
    expect(s1.full).toBe(1);
    expect(s1.c?.map((c) => c.id)).toEqual([p.id]);
    expect(s1.c![0]!.components.Score).toEqual({ value: 0, secret: 9 }); // 新实体带全部组件（客户端要能显示）
    // 没变化：空快照
    const s2 = wr.build(w, 'p1', { frame: 6, time: 0.1, ack: 2, interestRadius: 0, snapshotRate: 20 })!;
    expect(s2.c ?? s2.u ?? s2.r).toBeUndefined();
    // 只改 x：只发 Transform.pos；secret 不在同步列表里，不发
    p.get<{ pos: number[] }>('Transform').pos = [2.0004, 0, 0];
    p.get<{ secret: number }>('Score').secret = 1;
    const s3 = wr.build(w, 'p1', { frame: 9, time: 0.15, ack: 5, interestRadius: 0, snapshotRate: 20 })!;
    expect(s3.u).toEqual([[p.id, { Transform: { pos: [2, 0, 0] } }]]);
    expect(s3.ack).toBe(5);
    // 场景里的普通实体被销毁：发 r
    w.destroy('e_coin'); w.flushRemoved();
    w.destroy(p); w.flushRemoved();
    const s4 = wr.build(w, 'p1', { frame: 12, time: 0.2, ack: 5, interestRadius: 0, snapshotRate: 20 })!;
    expect(new Set(s4.r)).toEqual(new Set(['e_coin', p.id]));
  });

  it('兴趣范围：离玩家自己的实体太远的不发，走近了再发完整组件', () => {
    const w = World.fromScene(scene());
    const wr = new SnapshotWriter({ sceneIds: [] });
    w.spawn({ name: 'Me', components: { Transform: { pos: [0, 0, 0] }, Replicated: { owner: 'p1' } } });
    const far = w.spawn({ name: 'Far', components: { Transform: { pos: [50, 0, 0] }, Replicated: { owner: 'p2' } } });
    const a = wr.build(w, 'p1', { frame: 3, time: 0, ack: 0, interestRadius: 20, snapshotRate: 20 })!;
    expect(a.c?.map((c) => c.name)).toEqual(['Me']);
    far.get<{ pos: number[] }>('Transform').pos = [10, 0, 0];
    const b = wr.build(w, 'p1', { frame: 6, time: 0.05, ack: 0, interestRadius: 20, snapshotRate: 20 })!;
    expect(b.c?.map((c) => c.name)).toEqual(['Far']);
    far.get<{ pos: number[] }>('Transform').pos = [60, 0, 0];
    const c = wr.build(w, 'p1', { frame: 9, time: 0.1, ack: 0, interestRadius: 20, snapshotRate: 20 })!;
    expect(c.r).toEqual([far.id]);
  });

  it('按 Replicated.rate 限频，重连后全量', () => {
    const w = World.fromScene(scene());
    const wr = new SnapshotWriter({ sceneIds: [] });
    const e = w.spawn({ name: 'Slow', components: { Transform: { pos: [0, 0, 0] }, Replicated: { owner: '', rate: 5 } } });
    wr.build(w, 'p1', { frame: 3, time: 0, ack: 0, interestRadius: 0, snapshotRate: 20 });
    e.get<{ pos: number[] }>('Transform').pos = [1, 0, 0];
    expect(wr.build(w, 'p1', { frame: 6, time: 0, ack: 0, interestRadius: 0, snapshotRate: 20 })!.u).toBeUndefined();
    expect(wr.build(w, 'p1', { frame: 15, time: 0, ack: 0, interestRadius: 0, snapshotRate: 20 })!.u?.length).toBe(1);
    wr.reset();
    const full = wr.build(w, 'p1', { frame: 18, time: 0, ack: 0, interestRadius: 0, snapshotRate: 20 })!;
    expect(full.full).toBe(1);
    expect(full.c?.length).toBe(1);
  });
});

describe('插值', () => {
  it('两个样本之间线性插值，角度走最短路径，超出最多外推 0.1 秒', () => {
    const b = new InterpBuffer();
    b.push({ t: 1, pos: [0, 0, 0], rot: [0, 350, 0] });
    b.push({ t: 1.1, pos: [1, 0, 0], rot: [0, 10, 0] });
    const s = b.sample(1.05)!;
    expect(s.pos[0]).toBeCloseTo(0.5);
    expect(((s.rot[1]! % 360) + 360) % 360).toBeCloseTo(0);
    expect(b.sample(0.5)!.pos[0]).toBe(0);
    expect(b.sample(5)!.pos[0]).toBeCloseTo(2); // 外推 0.1 秒（速度 10 米/秒）
    expect(lerpAngle(170, -170, 0.5)).toBeCloseTo(180);
  });
  it('服务器时钟：包早到立刻跟上，晚到慢慢跟', () => {
    const c = new ServerClock();
    c.observe(10, 1);
    expect(c.now(2)).toBeCloseTo(11);
    c.observe(10.5, 2); // 晚到 0.5 秒
    expect(c.now(2)).toBeGreaterThan(10.9);
    c.observe(12.5, 2); // 早到
    expect(c.now(2)).toBeCloseTo(12.5);
  });
});

describe('预测校正和输入队列', () => {
  it('偏差小于阈值不校正；中等偏差分几帧补上并平移之后的历史；太大直接瞬移', () => {
    const r = new Reconciler({ threshold: 0.05, snapDistance: 2, smoothing: 0.5 });
    for (let s = 1; s <= 5; s++) r.record(s, [s, 0, 0]);
    expect(r.reconcile(2, [2.01, 0, 0], [5, 0, 0])).toBeNull();
    const c = r.reconcile(3, [3.4, 0, 0], [5, 0, 0])!;
    expect(c.snap).toBe(false);
    expect(c.offset[0]).toBeCloseTo(0.4);
    expect(r.take()![0]).toBeCloseTo(0.2);
    expect(r.take()![0]).toBeCloseTo(0.1);
    // 历史已经按校正平移：同一个偏差不会再算一次
    expect(r.reconcile(4, [4.4, 0, 0], [5, 0, 0])).toBeNull();
    expect(r.reconcile(5, [9, 0, 0], [5.4, 0, 0])!.snap).toBe(true);
    expect(r.corrections).toBe(1);
    expect(r.snaps).toBe(1);
  });
  it('输入队列：按序号去重排序，积压太多丢旧帧，没有新帧记一次饥饿', () => {
    const q = new InputQueue<{ seq: number }>(4, 2);
    q.push([{ seq: 2 }, { seq: 1 }, { seq: 2 }]);
    expect(q.pop()!.seq).toBe(1);
    q.push([{ seq: 1 }, { seq: 3 }, { seq: 4 }, { seq: 5 }, { seq: 6 }, { seq: 7 }]);
    expect(q.pop()!.seq).toBe(6); // 积压 6 帧（> 4）：丢到剩 2 帧
    expect(q.dropped).toBe(4);
    expect(q.pop()!.seq).toBe(7);
    expect(q.pop()).toBeNull();
    expect(q.starved).toBe(1);
    expect(q.lastSeq).toBe(7);
  });
});

describe('联机上下文', () => {
  it('单机：只有本地玩家 local，加入事件、输入就是本地输入、远程事件在本地发出', () => {
    const w = new World();
    const ctx = netOf(w);
    expect(ctx.mode).toBe('offline');
    expect(ctx.authority).toBe(true);
    expect([...ctx.players.keys()]).toEqual(['local']);
    expect(w.events.read('t', NET_JOIN, 0)).toEqual([{ playerId: 'local', name: '玩家 1', index: 0, host: true }]);
    expect(ctx.inputOf('anyone')).toBe(w.input);
    ctx.send('hello', { x: 1 });
    expect(w.events.read('t', 'hello', 0)).toEqual([{ from: 'local', data: { x: 1 } }]);
  });
  it('输入归属：服务器上每个玩家一份输入，互不影响；客户端只推进归自己的实体', () => {
    const w = new World();
    const ctx = new NetContext(w, 'server', null);
    bindNet(w, ctx);
    ctx.join({ id: 'p1', name: 'A', index: 0, host: true, connected: true });
    ctx.join({ id: 'p2', name: 'B', index: 1, host: false, connected: true });
    ctx.playerInput('p1').inject('move', [1, 0]);
    ctx.playerInput('p1').step();
    ctx.playerInput('p2').inject('jump', true);
    ctx.playerInput('p2').step();
    expect(ctx.inputOf('p1').axis2('move')).toEqual([1, 0]);
    expect(ctx.inputOf('p1').held('jump')).toBe(false);
    expect(ctx.inputOf('p2').axis2('move')).toEqual([0, 0]);
    expect(ctx.inputOf('p2').pressed('jump')).toBe(true);
    expect(ctx.inputOf('nobody').axis2('move')).toEqual([0, 0]);
    ctx.leave('p2');
    expect(w.events.read('t', 'aige.net.leave', 0)).toEqual([{ playerId: 'p2', reason: 'left' }]);

    const cw = new World();
    const cc = new NetContext(cw, 'client', 'p1');
    const mine = cw.spawn({ components: { Replicated: { owner: 'p1', predict: true } } });
    const other = cw.spawn({ components: { Replicated: { owner: 'p2', predict: true } } });
    const server = cw.spawn({ components: { Replicated: { owner: '' } } });
    expect([cc.controls(mine.record), cc.controls(other.record), cc.controls(server.record)]).toEqual([true, false, false]);
    expect(cc.inputOf('p1')).toBe(cw.input);
    expect(cc.inputOf('p2')).not.toBe(cw.input);
    expect(cc.isLocal(mine.record)).toBe(true);
    cc.send('chat', 'hi');
    expect(cc.outbox).toEqual([{ type: 'chat', data: 'hi', to: null }]);
  });
});
