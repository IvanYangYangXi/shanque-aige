// 本地预测 + 服务器校正（docs/15 第 6 节，简单版）：客户端按输入先移动自己的实体，记下每个输入帧之后的位置；
// 快照带回服务器处理到的输入帧序号 ack 和那一刻的权威位置，二者有偏差就把偏差分几帧平滑补上（偏差太大直接瞬移）。
export interface Correction { offset: number[]; snap: boolean; error: number }

export class Reconciler {
  private history: Array<{ seq: number; pos: number[] }> = [];
  /** 还没补完的偏差 */
  pending: number[] = [0, 0, 0];
  corrections = 0;
  snaps = 0;
  maxError = 0;
  constructor(readonly o: { threshold?: number; snapDistance?: number; smoothing?: number; keep?: number } = {}) {}

  /** 记录本地第 seq 个输入帧处理完之后的位置 */
  record(seq: number, pos: number[]): void {
    this.history.push({ seq, pos: [pos[0] ?? 0, pos[1] ?? 0, pos[2] ?? 0] });
    const keep = this.o.keep ?? 240;
    if (this.history.length > keep) this.history.splice(0, this.history.length - keep);
  }

  /**
   * 服务器说：处理完第 ack 个输入帧后实体在 serverPos。返回需要的校正（null 表示不用校正）。
   * current 是实体现在的位置（没有 ack 对应的历史时用它比较）。
   */
  reconcile(ack: number, serverPos: number[], current: number[]): Correction | null {
    while (this.history.length && this.history[0]!.seq < ack) this.history.shift();
    const h = this.history[0]?.seq === ack ? this.history[0]!.pos : null;
    const base = h ?? current;
    const e = [0, 1, 2].map((i) => (serverPos[i] ?? 0) - (base[i] ?? 0));
    const err = Math.hypot(e[0]!, e[1]!, e[2]!);
    const threshold = this.o.threshold ?? 0.05;
    if (err < threshold) return null;
    this.maxError = Math.max(this.maxError, err);
    // 之后的历史都按校正后的轨迹算，下一份快照不会把同一个偏差再算一遍
    for (const x of this.history) for (let i = 0; i < 3; i++) x.pos[i] = x.pos[i]! + e[i]!;
    if (err >= (this.o.snapDistance ?? 2) || !h) {
      this.snaps++;
      this.pending = [0, 0, 0];
      return { offset: e, snap: true, error: err };
    }
    this.corrections++;
    for (let i = 0; i < 3; i++) this.pending[i] = this.pending[i]! + e[i]!;
    return { offset: e, snap: false, error: err };
  }

  /** 每个固定步取出这一步要补的偏差（剩余量的 smoothing 比例，默认 25%） */
  take(): number[] | null {
    const p = this.pending;
    if (Math.abs(p[0]!) + Math.abs(p[1]!) + Math.abs(p[2]!) < 1e-4) { this.pending = [0, 0, 0]; return null; }
    const k = this.o.smoothing ?? 0.25;
    const d = p.map((v) => v * k);
    this.pending = p.map((v, i) => v - d[i]!);
    return d;
  }

  reset(): void { this.history = []; this.pending = [0, 0, 0]; }
}

/** 服务器上一个玩家的输入帧队列：每个固定步取一帧；积压太多时丢掉旧帧追上（网络抖动后不会一直延迟） */
export class InputQueue<F extends { seq: number }> {
  private q: F[] = [];
  lastSeq = 0;
  dropped = 0;
  starved = 0;
  constructor(readonly maxBuffer = 6, readonly target = 2) {}
  push(frames: F[]): void {
    for (const f of frames) if (f.seq > this.lastSeq && !this.q.some((x) => x.seq === f.seq)) this.q.push(f);
    this.q.sort((a, b) => a.seq - b.seq);
  }
  /** 取这一步用的输入帧（没有新帧时返回 null，调用方沿用上一帧的按住状态） */
  pop(): F | null {
    if (this.q.length > this.maxBuffer) { const n = this.q.length - this.target; this.dropped += n; this.q.splice(0, n); }
    const f = this.q.shift() ?? null;
    if (f) this.lastSeq = f.seq; else this.starved++;
    return f;
  }
  get length(): number { return this.q.length; }
  clear(): void { this.q = []; }
}
