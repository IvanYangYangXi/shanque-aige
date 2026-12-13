// 远端实体插值（docs/15 第 6 节）：按服务器时间缓存最近的 Transform，渲染时取“现在 − 插值延迟”时刻的值。
export interface InterpSample { t: number; pos: number[]; rot: number[] }

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
/** 角度插值走最短路径（度） */
export function lerpAngle(a: number, b: number, k: number): number {
  let d = ((b - a) % 360 + 540) % 360 - 180;
  return a + d * k;
}

export class InterpBuffer {
  private samples: InterpSample[] = [];
  constructor(readonly keepSeconds = 1.5) {}

  push(s: InterpSample): void {
    const last = this.samples[this.samples.length - 1];
    if (last && s.t < last.t) return; // 乱序丢弃
    if (last && s.t === last.t) this.samples[this.samples.length - 1] = s; else this.samples.push(s);
    const cut = s.t - this.keepSeconds;
    while (this.samples.length > 2 && this.samples[0]!.t < cut) this.samples.shift();
  }

  get size(): number { return this.samples.length; }
  latest(): InterpSample | undefined { return this.samples[this.samples.length - 1]; }

  /** t 时刻的位置和旋转：在两个样本之间线性插值；早于第一个取第一个；晚于最后一个最多外推 maxExtrapolate 秒 */
  sample(t: number, maxExtrapolate = 0.1): InterpSample | null {
    const s = this.samples;
    if (!s.length) return null;
    if (t <= s[0]!.t) return s[0]!;
    for (let i = s.length - 1; i > 0; i--) {
      const a = s[i - 1]!, b = s[i]!;
      if (t >= a.t && t <= b.t) {
        const k = b.t > a.t ? (t - a.t) / (b.t - a.t) : 1;
        return { t, pos: b.pos.map((v, j) => lerp(a.pos[j] ?? v, v, k)), rot: b.rot.map((v, j) => lerpAngle(a.rot[j] ?? v, v, k)) };
      }
    }
    const b = s[s.length - 1]!, a = s[s.length - 2];
    if (!a || b.t <= a.t) return b;
    const k = 1 + Math.min(t - b.t, maxExtrapolate) / (b.t - a.t);
    return { t, pos: b.pos.map((v, j) => lerp(a.pos[j] ?? v, v, k)), rot: b.rot };
  }
}

/** 服务器时间估计：取“服务器时间 − 本地收到时间”的平滑值（快照按到达顺序喂进来） */
export class ServerClock {
  private offset: number | null = null;
  /** 本地时间（秒）→ 估计的服务器时间 */
  now(local: number): number { return local + (this.offset ?? 0); }
  observe(serverTime: number, local: number): void {
    const o = serverTime - local;
    if (this.offset === null || Math.abs(o - this.offset) > 1) this.offset = o;
    // 偏移变大（包来得早）立刻跟上，变小（包晚到）慢慢跟：网络抖动时插值时间不会来回跳
    else this.offset = o > this.offset ? o : this.offset + (o - this.offset) * 0.05;
  }
  get ready(): boolean { return this.offset !== null; }
}
