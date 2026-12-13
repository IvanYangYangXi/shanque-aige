// 联机协议和快照编解码（docs/15 第 5 节）：服务器按客户端记住“上次发过的值”，只发变化的组件字段（增量），
// 数字量化到 1/1000（位置毫米级、角度 0.001 度），兴趣范围外的实体不发。传输用 JSON 文本（WebSocket 开 permessage-deflate 压缩）。
import type { EntityRecord, World } from '../ecs';
import type { NetInputFrame, NetPlayer, NetSettings, ReplicatedValue } from './context';

export const NET_PROTOCOL = 1;

/** 新出现的实体：完整组件 */
export interface EntityCreate { id: string; name: string; parent: string | null; tags: string[]; components: Record<string, Record<string, unknown>> }
/** 组件字段的增量：组件名 → 字段 → 新值 */
export type StateDelta = Record<string, Record<string, unknown>>;

export interface SnapshotMsg {
  t: 'snap';
  /** 服务器固定步序号 */
  f: number;
  /** 服务器游戏时间（秒） */
  tm: number;
  /** 服务器已经处理到的、这个客户端的输入帧序号（本地预测校正用） */
  ack: number;
  /** 全量快照（加入 / 重连后的第一份）：客户端删掉这份里没有的网络实体 */
  full?: 1;
  c?: EntityCreate[];
  u?: Array<[string, StateDelta]>;
  r?: string[];
}

export type ServerMsg =
  | { t: 'welcome'; protocol: number; code: string; you: string; token: string; players: NetPlayer[]; settings: NetSettings; f: number; tm: number; transport: string }
  | SnapshotMsg
  | { t: 'players'; players: NetPlayer[] }
  | { t: 'ev'; type: string; from: string; data: unknown }
  | { t: 'pong'; c: number; tm: number }
  | { t: 'error'; code: string; message: string };

export type ClientMsg =
  | { t: 'hello'; protocol: number; code?: string | null; token?: string | null; name?: string | null }
  /** 输入帧：[seq, 动作值, 按下过的按钮] */
  | { t: 'in'; frames: Array<[number, NetInputFrame['values'], string[]?]> }
  | { t: 'ev'; type: string; data: unknown }
  | { t: 'ping'; c: number }
  | { t: 'bye' };

/** 数字量化到 1/1000；数组和对象递归 */
export function quantize(v: unknown): unknown {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 0;
  if (Array.isArray(v)) return v.map(quantize);
  if (v && typeof v === 'object') { const o: Record<string, unknown> = {}; for (const [k, x] of Object.entries(v)) o[k] = quantize(x); return o; }
  return v;
}

/** "Transform,Sprite.flipX" → { Transform: null（整个组件）, Sprite: ['flipX'] }；总是包含 Replicated 本身（归属会变） */
export function parseSync(s: string | undefined | null): Map<string, string[] | null> {
  const m = new Map<string, string[] | null>();
  for (const raw of String(s ?? 'Transform').split(',')) {
    const item = raw.trim();
    if (!item) continue;
    const i = item.indexOf('.');
    if (i < 0) { m.set(item, null); continue; }
    const c = item.slice(0, i), f = item.slice(i + 1);
    const cur = m.get(c);
    if (cur === null) continue;
    m.set(c, [...(cur ?? []), f]);
  }
  m.set('Replicated', null);
  return m;
}

const syncCache = new Map<string, Map<string, string[] | null>>();
function syncOf(rep: Partial<ReplicatedValue>): Map<string, string[] | null> {
  const key = rep.sync ?? 'Transform';
  let m = syncCache.get(key);
  if (!m) { m = parseSync(key); if (syncCache.size > 200) syncCache.clear(); syncCache.set(key, m); }
  return m;
}

/** 实体要同步的状态（已量化） */
export function extractSync(r: EntityRecord): StateDelta {
  const rep = r.components.get('Replicated') as Partial<ReplicatedValue> | undefined;
  const out: StateDelta = {};
  if (!rep) return out;
  for (const [c, fields] of syncOf(rep)) {
    const v = r.components.get(c);
    if (!v) continue;
    const o: Record<string, unknown> = {};
    for (const k of fields ?? Object.keys(v)) if (k in v) o[k] = quantize(v[k]);
    out[c] = o;
  }
  return out;
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** prev → next 的增量；没有变化返回 null */
export function diffState(prev: StateDelta | undefined, next: StateDelta): StateDelta | null {
  let d: StateDelta | null = null;
  for (const [c, fields] of Object.entries(next)) {
    const p = prev?.[c];
    for (const [k, v] of Object.entries(fields)) {
      if (p && k in p && same(p[k], v)) continue;
      (d ??= {})[c] ??= {};
      d[c]![k] = v;
    }
  }
  return d;
}

/** 把增量写进实体（组件不存在时新建） */
export function applyDelta(r: EntityRecord, d: StateDelta, skip?: (comp: string, field: string) => boolean): void {
  for (const [c, fields] of Object.entries(d)) {
    let cur = r.components.get(c);
    if (!cur) { cur = {}; r.components.set(c, cur); }
    for (const [k, v] of Object.entries(fields)) {
      if (skip?.(c, k)) continue;
      cur[k] = Array.isArray(v) ? [...v] : v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v;
    }
  }
}

export interface SnapshotWriterOptions {
  /** 客户端加载场景时就有的实体（场景文件里的实体 ID） */
  sceneIds: Iterable<string>;
}

interface Known { state: StateDelta | undefined; sentFrame: number }

const posOf = (r: EntityRecord): number[] | null => (r.components.get('Transform') as { pos?: number[] } | undefined)?.pos ?? null;
const dist = (a: number[], b: number[]) => Math.hypot((a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0), (a[2] ?? 0) - (b[2] ?? 0));

/**
 * 服务器上每个客户端一个：记住客户端知道哪些实体、上次发过的值，生成增量快照。
 * - 网络实体（带 Replicated）在兴趣范围内：客户端不知道 → c（完整组件）；知道 → u（只发变化的字段，按 Replicated.rate 限频）；
 * - 客户端知道但已经销毁、或离开兴趣范围的网络实体 → r；场景里的普通实体被销毁也发 r（例如被拿走的收集物）。
 */
export class SnapshotWriter {
  private known = new Map<string, Known>();
  private sceneIds: string[];
  constructor(o: SnapshotWriterOptions) { this.sceneIds = [...o.sceneIds]; this.reset(); }

  /** 重新开始（加入、重连）：下一份是全量快照 */
  reset(): void {
    this.known.clear();
    for (const id of this.sceneIds) this.known.set(id, { state: undefined, sentFrame: -1e9 });
    this.needFull = true;
  }
  needFull = true;

  build(world: World, viewer: string, o: { frame: number; time: number; ack: number; interestRadius: number; snapshotRate: number }): SnapshotMsg | null {
    const full = this.needFull;
    this.needFull = false;
    const c: EntityCreate[] = [], u: Array<[string, StateDelta]> = [], r: string[] = [];
    // 兴趣中心：这个玩家拥有的实体位置
    const centers: number[][] = [];
    if (o.interestRadius > 0) for (const e of world.entities.values()) {
      if (e.alive === false) continue;
      const rep = e.components.get('Replicated') as Partial<ReplicatedValue> | undefined;
      const p = rep?.owner === viewer ? posOf(e) : null;
      if (p) centers.push(p);
    }
    const seen = new Set<string>();
    for (const e of world.entities.values()) {
      if (e.alive === false) continue;
      const rep = e.components.get('Replicated') as Partial<ReplicatedValue> | undefined;
      if (!rep) continue;
      const radius = rep.interest !== undefined && rep.interest >= 0 ? rep.interest : o.interestRadius;
      const p = posOf(e);
      const inside = rep.owner === viewer || radius <= 0 || !centers.length || !p || centers.some((q) => dist(p, q) <= radius);
      if (!inside) continue;
      seen.add(e.id);
      const k = this.known.get(e.id);
      const state = extractSync(e);
      if (!k) {
        const comps: Record<string, Record<string, unknown>> = {};
        for (const [name, v] of e.components) comps[name] = quantize(v) as Record<string, unknown>;
        c.push({ id: e.id, name: e.name, parent: e.parent, tags: [...e.tags], components: comps });
        this.known.set(e.id, { state, sentFrame: o.frame });
        continue;
      }
      const rate = Math.max(1, Math.min(o.snapshotRate, rep.rate ?? o.snapshotRate));
      if (!full && k.state !== undefined && o.frame - k.sentFrame < Math.round(60 / rate) - 0.5) continue;
      const d = diffState(k.state, state);
      if (d) { u.push([e.id, d]); k.sentFrame = o.frame; }
      k.state = state;
    }
    for (const [id, k] of [...this.known]) {
      const rec = world.entities.get(id);
      const alive = !!rec && rec.alive !== false;
      if (alive && (seen.has(id) || (k.state === undefined && !rec!.components.has('Replicated')))) continue;
      // 已销毁，或网络实体离开兴趣范围
      r.push(id);
      this.known.delete(id);
    }
    if (!full && !c.length && !u.length && !r.length) return { t: 'snap', f: o.frame, tm: o.time, ack: o.ack };
    const msg: SnapshotMsg = { t: 'snap', f: o.frame, tm: o.time, ack: o.ack };
    if (full) msg.full = 1;
    if (c.length) msg.c = c;
    if (u.length) msg.u = u;
    if (r.length) msg.r = r;
    return msg;
  }
}
