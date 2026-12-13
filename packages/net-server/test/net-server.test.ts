// 联机服务器：对局生命周期（创建 / 加入 / 满员 / 掉线保留 / 重连 / 超时移除 / 空对局回收）、输入归属、快照里有对方的角色。
import { describe, expect, it } from 'vitest';
import { DEFAULT_INPUT_CONFIG, netSettingsOf, type SceneDoc, type ServerMsg } from '@aige/core';
import { Lobby, type GameSpec } from '../src';

const scene: SceneDoc = { format: 'aige.scene/1', id: 's_1', settings: {}, entities: [
  { id: 'e_spawn', name: 'SpawnPoint', parent: null, tags: [], components: { Transform: { pos: [0, 0.9, 0], rot: [0, 0, 0], scale: [1, 1, 1] } } },
] };
const game = (): GameSpec => ({ name: 't', displayName: '测试', sceneRel: 'scenes/main.scene.json', scene, scripts: null, input: DEFAULT_INPUT_CONFIG, tables: null, tilesets: {}, settings: netSettingsOf({ maxPlayers: 2, reconnectSeconds: 30, emptySeconds: 60, avatar: { speed: 6 } }) });

class FakeConn {
  transport = 'ws' as const;
  bytesOut = 0;
  msgs: ServerMsg[] = [];
  closed = false;
  send(m: ServerMsg) { this.msgs.push(m); }
  close() { this.closed = true; }
  last<T extends ServerMsg['t']>(t: T) { return [...this.msgs].reverse().find((m) => m.t === t) as Extract<ServerMsg, { t: T }> | undefined; }
}

describe('联机服务器对局', () => {
  it('创建、加入、满员、输入归属、快照、掉线保留、重连、超时移除、空对局回收', async () => {
    let now = 1000;
    const lobby = new Lobby(game(), { now: () => now });
    const a = new FakeConn(), b = new FakeConn(), c = new FakeConn();
    const ra = await lobby.hello(a, { t: 'hello', protocol: 1, name: 'A' });
    expect(ra.ok).toBe(true);
    const code = a.last('welcome')!.code;
    expect(code).toMatch(/^[A-Z0-9]{4}$/);
    const rb = await lobby.hello(b, { t: 'hello', protocol: 1, code: code.toLowerCase() });
    expect(rb.ok && rb.match.code === code).toBe(true);
    const rc = await lobby.hello(c, { t: 'hello', protocol: 1, code });
    expect(rc).toMatchObject({ ok: false, code: 'FULL' });
    expect((await lobby.hello(new FakeConn(), { t: 'hello', protocol: 1, code: 'no!' })).ok).toBe(false);
    const m = lobby.matches.get(code)!;
    const [ida, idb] = [a.last('welcome')!.you, b.last('welcome')!.you];
    expect(m.players().map((p) => [p.id, p.host])).toEqual([[ida, true], [idb, false]]);

    // 各自的输入只动自己的角色（默认联机角色 avatar）
    m.stepNow(3);
    const avatars = () => Object.fromEntries(m.world.query(['NetAvatar']).map((e) => [e.get<{ owner: string }>('Replicated').owner, [...e.get<{ pos: number[] }>('Transform').pos]]));
    const p0 = avatars();
    expect(Object.keys(p0).sort()).toEqual([ida, idb].sort());
    m.onMessage(a, { t: 'in', frames: Array.from({ length: 4 }, (_, i) => [i + 1, { move: [1, 0] }] as [number, Record<string, [number, number]>]) });
    m.stepNow(60);
    const p1 = avatars();
    expect(p1[ida]![0]! - p0[ida]![0]!).toBeGreaterThan(5); // 6 米/秒 × 1 秒（没有新输入时沿用按住状态）
    expect(p1[idb]![0]).toBeCloseTo(p0[idb]![0]!);
    // B 收到的快照里有 A 的角色，ack 是 B 自己的输入序号
    const snaps = b.msgs.filter((x) => x.t === 'snap');
    expect(snaps.some((s) => s.t === 'snap' && s.c?.some((e) => (e.components.Replicated as { owner: string }).owner === ida))).toBe(true);
    expect(a.last('snap')!.ack).toBe(4);

    // B 掉线：角色保留，房主不变；30 秒内凭 token 重连，身份和角色不变，下一份快照是全量
    m.lost(b);
    expect(m.players().find((p) => p.id === idb)!.connected).toBe(false);
    now += 20000;
    lobby.tick(now);
    expect(m.players().length).toBe(2);
    const b2 = new FakeConn();
    const rr = await lobby.hello(b2, { t: 'hello', protocol: 1, code, token: b.last('welcome')!.token });
    expect(rr.ok && rr.playerId === idb).toBe(true);
    m.stepNow(3);
    expect(b2.last('snap')!.full).toBe(1);
    expect(Object.keys(avatars())).toContain(idb);

    // 房主 A 掉线超过 30 秒：移除（离开事件 → 角色被销毁），B 成为房主
    m.lost(a);
    now += 31000;
    lobby.tick(now);
    m.stepNow(2);
    expect(m.players().map((p) => [p.id, p.host])).toEqual([[idb, true]]);
    expect(Object.keys(avatars())).toEqual([idb]);
    // B 主动离开：没人在线 60 秒后回收对局
    m.onMessage(b2, { t: 'bye' });
    expect(m.slots.size).toBe(0);
    now += 59000; lobby.tick(now);
    expect(lobby.matches.has(code)).toBe(true);
    now += 2000; lobby.tick(now);
    expect(lobby.matches.has(code)).toBe(false);
    lobby.dispose();
  });

  it('客户端不能发引擎保留的事件；远程事件按目标发给客户端', async () => {
    const lobby = new Lobby(game());
    const a = new FakeConn(), b = new FakeConn();
    await lobby.hello(a, { t: 'hello', protocol: 1 });
    const code = a.last('welcome')!.code;
    await lobby.hello(b, { t: 'hello', protocol: 1, code });
    const m = lobby.matches.get(code)!;
    m.onMessage(a, { t: 'ev', type: 'aige.net.join', data: {} });
    m.onMessage(a, { t: 'ev', type: 'chat', data: 'hi' });
    expect(m.world.events.read('t', 'chat', m.world.time.fixedFrame)).toEqual([{ from: a.last('welcome')!.you, data: 'hi' }]);
    expect(m.world.events.read('t', 'aige.net.join', m.world.time.fixedFrame).length).toBe(2); // 只有两次真正的加入
    m.host.ctx.send('ping', 1, b.last('welcome')!.you);
    m.stepNow(1);
    expect(b.last('ev')).toEqual({ t: 'ev', type: 'ping', from: 'server', data: 1 });
    expect(a.last('ev')).toBeUndefined();
    lobby.dispose();
  });
});
