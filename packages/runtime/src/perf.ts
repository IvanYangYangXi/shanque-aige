// 性能档位（docs/04 第 7.1 节）：档位表、首次运行自动检测、动态分辨率、持续掉帧自动降档、帧统计。
// 档位数值以 skills/aige-render-perf/references/tiers.md 为准（改那份文件后同步这里的 TIER_SETTINGS）。
// 这个文件不依赖 three / DOM 的具体对象（检测函数通过参数拿环境信息），可以在 Node 里单测。
import type { Tier } from '@aige/core';

export type { Tier };
export const TIERS: readonly Tier[] = ['T0', 'T1', 'T2', 'T3'];

export interface TierSettings {
  tier: Tier;
  targetFps: number;
  /** 动态分辨率范围（相对 DPR 的倍数） */
  resolution: [number, number];
  /** DPR 上限（null 表示用 2） */
  dprCap: number | null;
  shadow: { cascades: number; mapSize: number; /** 单级阴影的半径（米），级联时为最远距离 */ maxFar: number; contact: boolean };
  ao: 'off' | 'half' | 'full';
  aa: 'fxaa' | 'smaa' | 'taa';
  bloom: 'off' | 'low' | 'mid' | 'high';
  ssr: boolean;
  vegetationDensity: number;
  lodBias: number;
  budget: { drawCalls: number; triangles: number; textureMB: number; p99Ms: number };
  /** 材质降级（docs/04 第 7.2 节，由资产管线按档位生成变体） */
  material: { strip: string[]; maxTexture: number; maxTextureSmall: number };
}

/** 来自 tiers.md v0.1 */
export const TIER_SETTINGS: Record<Tier, TierSettings> = {
  T0: { tier: 'T0', targetFps: 30, resolution: [0.6, 1], dprCap: 1, shadow: { cascades: 1, mapSize: 1024, maxFar: 30, contact: false }, ao: 'off', aa: 'fxaa', bloom: 'off', ssr: false, vegetationDensity: 0.3, lodBias: 2,
    budget: { drawCalls: 150, triangles: 300_000, textureMB: 256, p99Ms: 40 }, material: { strip: ['clearcoat', 'transmission', 'sheen', 'iridescence', 'parallax', 'detailNormal'], maxTexture: 1024, maxTextureSmall: 512 } },
  T1: { tier: 'T1', targetFps: 30, resolution: [0.75, 1], dprCap: null, shadow: { cascades: 2, mapSize: 2048, maxFar: 60, contact: false }, ao: 'off', aa: 'fxaa', bloom: 'low', ssr: false, vegetationDensity: 0.5, lodBias: 1,
    budget: { drawCalls: 400, triangles: 1_000_000, textureMB: 512, p99Ms: 40 }, material: { strip: ['transmission', 'parallax', 'detailNormal'], maxTexture: 2048, maxTextureSmall: 1024 } },
  T2: { tier: 'T2', targetFps: 60, resolution: [1, 1], dprCap: null, shadow: { cascades: 3, mapSize: 2048, maxFar: 90, contact: false }, ao: 'half', aa: 'smaa', bloom: 'mid', ssr: false, vegetationDensity: 1, lodBias: 0,
    budget: { drawCalls: 1000, triangles: 3_000_000, textureMB: 1024, p99Ms: 20 }, material: { strip: ['parallax'], maxTexture: 2048, maxTextureSmall: 2048 } },
  T3: { tier: 'T3', targetFps: 60, resolution: [1, 1], dprCap: 1.5, shadow: { cascades: 4, mapSize: 4096, maxFar: 120, contact: true }, ao: 'full', aa: 'taa', bloom: 'high', ssr: true, vegetationDensity: 1, lodBias: 0,
    budget: { drawCalls: 2000, triangles: 6_000_000, textureMB: 2048, p99Ms: 20 }, material: { strip: [], maxTexture: 4096, maxTextureSmall: 4096 } },
};

/** Bloom 只让 HDR 亮部（线性亮度 > 阈值）泛光，避免整个画面发灰 */
export const BLOOM_LEVELS = { off: null, low: { strength: 0.15, radius: 0.2, threshold: 1.2 }, mid: { strength: 0.22, radius: 0.3, threshold: 1.05 }, high: { strength: 0.3, radius: 0.4, threshold: 1.0 } } as const;

export const lowerTier = (t: Tier): Tier => TIERS[Math.max(0, TIERS.indexOf(t) - 1)]!;

export interface DeviceInfo {
  backend: 'WebGPU' | 'WebGL2';
  gpu: string;
  /** navigator.deviceMemory（GB），不支持时为 undefined */
  memoryGB?: number;
  touch: boolean;
  /** 1.5 秒基准测试的平均帧时间（毫秒）；没有跑基准时为 undefined */
  benchMs?: number;
}

export interface TierDecision { tier: Tier; reasons: string[] }

/** 按 GPU 名称、后端、内存、触屏和基准结果判断档位（docs/04 第 7.1 节） */
export function detectTier(d: DeviceInfo): TierDecision {
  const g = d.gpu.toLowerCase();
  const reasons: string[] = [];
  let t: Tier;
  if (/adreno|mali|powervr|apple gpu|apple m\d|sgx|videocore|swiftshader|llvmpipe|software/.test(g)) { t = 'T0'; reasons.push('移动或软件 GPU：' + d.gpu); }
  else if (/rtx\s*(40[789]0|50[6-9]0)|rx\s*(79\d0|9070)|radeon pro w7/.test(g)) { t = 'T3'; reasons.push('高端独显：' + d.gpu); }
  else if (/rtx|gtx\s*(16|10[6-8])|rx\s*[5-7]\d00|arc\s*a[57]/.test(g)) { t = 'T2'; reasons.push('主流独显：' + d.gpu); }
  else if (/intel|iris|uhd|radeon\(tm\)\s*graphics|radeon graphics|vega|6[89]0m|7[48]0m/.test(g)) { t = 'T1'; reasons.push('集显：' + d.gpu); }
  else if (/nvidia|geforce|radeon|amd/.test(g)) { t = 'T2'; reasons.push('独显（型号未识别）：' + d.gpu); }
  else { t = d.backend === 'WebGPU' ? 'T1' : 'T1'; reasons.push('GPU 未识别（' + (d.gpu || '无信息') + '），按集显处理'); }
  const cap = (c: Tier, why: string) => { if (TIERS.indexOf(t) > TIERS.indexOf(c)) { t = c; reasons.push(why); } };
  if (d.touch) cap('T0', '触屏设备');
  if (d.memoryGB !== undefined && d.memoryGB <= 4) cap('T1', '设备内存 ' + d.memoryGB + 'GB');
  if (d.backend === 'WebGL2') cap('T1', 'WebGL2 后端最高 T1');
  if (d.benchMs !== undefined) {
    // 基准：在候选档位的目标帧时间之上再留 25% 余量，不够就逐档下调
    while (t !== 'T0' && d.benchMs > (1000 / TIER_SETTINGS[t].targetFps) * 1.25) {
      const from = t; t = lowerTier(t);
      reasons.push('基准 ' + d.benchMs.toFixed(1) + 'ms 达不到 ' + from + '，降到 ' + t);
    }
  }
  return { tier: t, reasons };
}

/** 帧时间环形缓冲：平均、P99、最大 */
export class FrameTimes {
  private buf: Float64Array;
  private n = 0;
  private i = 0;
  constructor(readonly capacity = 600) { this.buf = new Float64Array(capacity); }
  push(ms: number): void { this.buf[this.i] = ms; this.i = (this.i + 1) % this.capacity; this.n = Math.min(this.n + 1, this.capacity); }
  get count() { return this.n; }
  values(): number[] { const out: number[] = []; for (let k = 0; k < this.n; k++) out.push(this.buf[(this.i - this.n + k + this.capacity) % this.capacity]!); return out; }
  summary(): { avg: number; p50: number; p99: number; max: number; fps: number; samples: number } {
    const v = this.values();
    if (!v.length) return { avg: 0, p50: 0, p99: 0, max: 0, fps: 0, samples: 0 };
    const s = [...v].sort((a, b) => a - b);
    const avg = v.reduce((a, b) => a + b, 0) / v.length;
    const q = (p: number) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!;
    const r = (x: number) => Math.round(x * 100) / 100;
    return { avg: r(avg), p50: r(q(0.5)), p99: r(q(0.99)), max: r(s.at(-1)!), fps: r(1000 / avg), samples: v.length };
  }
  clear(): void { this.n = 0; this.i = 0; }
}

export interface GovernorEvents {
  /** 动态分辨率变化 */
  onScale?(scale: number): void;
  /** 自动降档 */
  onDowngrade?(from: Tier, to: Tier, reason: string): void;
}

/**
 * 运行时调速器：每帧喂真实帧时间。
 * - 动态分辨率：平滑帧时间高于目标 5% 时降 0.05，低于目标 85% 时升 0.025（在档位范围内）；
 * - 自动降档：连续 5 秒平均帧率低于目标的 80% 时降一档（每次降档后重新计时）。
 */
export class PerfGovernor {
  scale = 1;
  autoDowngrade: boolean;
  private smooth = 0;
  private lowSince: number | null = null;
  private clock = 0;
  private lastAdjust = 0;
  constructor(public settings: TierSettings, private ev: GovernorEvents = {}, autoDowngrade = true) {
    this.scale = settings.resolution[1];
    this.autoDowngrade = autoDowngrade;
  }

  setTier(s: TierSettings): void { this.settings = s; this.scale = s.resolution[1]; this.lowSince = null; this.smooth = 0; this.ev.onScale?.(this.scale); }

  /** dtMs：这一帧的真实时长；返回当前分辨率倍数 */
  tick(dtMs: number): number {
    this.clock += dtMs;
    const target = 1000 / this.settings.targetFps;
    this.smooth = this.smooth ? this.smooth * 0.9 + dtMs * 0.1 : dtMs;
    const [lo, hi] = this.settings.resolution;
    if (this.clock - this.lastAdjust > 250) {
      let next = this.scale;
      if (this.smooth > target * 1.05) next = Math.max(lo, this.scale - 0.05);
      else if (this.smooth < target * 0.85) next = Math.min(hi, this.scale + 0.025);
      if (Math.abs(next - this.scale) > 1e-6) { this.scale = Math.round(next * 1000) / 1000; this.lastAdjust = this.clock; this.ev.onScale?.(this.scale); }
    }
    const fps = 1000 / this.smooth;
    if (fps < this.settings.targetFps * 0.8) {
      this.lowSince ??= this.clock;
      if (this.autoDowngrade && this.clock - this.lowSince >= 5000 && this.settings.tier !== 'T0') {
        const from = this.settings.tier, to = lowerTier(from);
        const reason = '连续 5 秒帧率约 ' + Math.round(fps) + '，低于目标 ' + this.settings.targetFps + ' 的 80%';
        this.setTier(TIER_SETTINGS[to]);
        this.ev.onDowngrade?.(from, to, reason);
      }
    } else this.lowSince = null;
    return this.scale;
  }
}

/** 档位持久化（浏览器 localStorage；不可用时只存内存） */
export interface StoredTier { tier: Tier; auto: Tier; gpu: string; backend: string; reasons: string[]; at: string; override?: boolean }
const KEY = 'aige.perf.tier';
let memStore: StoredTier | null = null;
export function loadStoredTier(): StoredTier | null {
  try { const s = globalThis.localStorage?.getItem(KEY); if (s) return JSON.parse(s) as StoredTier; } catch { /* 隐私模式等 */ }
  return memStore;
}
export function saveStoredTier(s: StoredTier | null): void {
  memStore = s;
  try { if (s) globalThis.localStorage?.setItem(KEY, JSON.stringify(s)); else globalThis.localStorage?.removeItem(KEY); } catch { /* 忽略 */ }
}
