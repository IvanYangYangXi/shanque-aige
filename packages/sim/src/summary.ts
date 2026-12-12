// 多局结果汇总（docs/04 第 11.2 节）：均值、标准差、分位数、分布；结局比例；细分键占比。
import type { SimRunResult, SimScriptError } from './run';

export interface Stats { n: number; mean: number; std: number; min: number; p10: number; p50: number; p90: number; p99: number; max: number }
export interface Histogram { min: number; max: number; width: number; counts: number[] }

const r3 = (x: number) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : x);

/** 分位数（线性插值，q 取 0～1） */
export function quantile(sorted: readonly number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export function stats(values: readonly number[]): Stats {
  const s = [...values].filter(Number.isFinite).sort((a, b) => a - b);
  const n = s.length;
  if (!n) return { n: 0, mean: 0, std: 0, min: 0, p10: 0, p50: 0, p90: 0, p99: 0, max: 0 };
  const mean = s.reduce((a, b) => a + b, 0) / n;
  const std = Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
  return { n, mean: r3(mean), std: r3(std), min: r3(s[0]!), p10: r3(quantile(s, 0.1)), p50: r3(quantile(s, 0.5)), p90: r3(quantile(s, 0.9)), p99: r3(quantile(s, 0.99)), max: r3(s[n - 1]!) };
}

export function histogram(values: readonly number[], bins = 10): Histogram {
  const s = values.filter(Number.isFinite);
  if (!s.length) return { min: 0, max: 0, width: 0, counts: [] };
  let min = Infinity, max = -Infinity;
  for (const v of s) { if (v < min) min = v; if (v > max) max = v; }
  if (min === max) return { min: r3(min), max: r3(max), width: 0, counts: [s.length] };
  const width = (max - min) / bins;
  const counts = new Array<number>(bins).fill(0);
  for (const v of s) counts[Math.min(bins - 1, Math.floor((v - min) / width))]!++;
  return { min: r3(min), max: r3(max), width: r3(width), counts };
}

export interface SimSummary {
  runs: number;
  /** 结局 → 次数、比例、本局用时分布 */
  outcomes: Record<string, { count: number; rate: number; duration: Stats }>;
  /** 本局游戏秒数（全部结局） */
  duration: Stats;
  /** metrics.count / sum 的每局累计值（没上报的局记 0） */
  totals: Record<string, Stats>;
  /** 细分键：每个键的全部局合计、占该指标合计的比例、每局均值 */
  shares: Record<string, Record<string, { total: number; share: number; perRun: number }>>;
  /** metrics.set 的最后值（只统计上报过的局） */
  values: Record<string, Stats>;
  /** metrics.observe 的全部样本（所有局合在一起） */
  samples: Record<string, Stats & { histogram: Histogram }>;
  /** 结束时 debug.watch 的数字值 */
  watches: Record<string, Stats>;
  /** Bot 的动作次数（每局） */
  botActions: Record<string, Stats>;
  /** 倍速：每局 游戏时间 / 推进固定步的真实时间 */
  speed: Stats;
  /** 每局准备耗时（毫秒） */
  setupMs: Stats;
  /** 脚本运行时错误（按系统 + 消息合并） */
  scriptErrors: Array<Omit<SimScriptError, 'frame'> & { runs: number; firstSeed: number }>;
  errors: Array<{ seed: number; error: string }>;
}

export function summarize(results: readonly SimRunResult[]): SimSummary {
  const n = results.length;
  const keys = <K extends 'totals' | 'values' | 'samples' | 'botActions'>(k: K) => [...new Set(results.flatMap((r) => Object.keys(r[k])))].sort();
  const outcomes: SimSummary['outcomes'] = {};
  for (const o of [...new Set(results.map((r) => r.outcome))].sort()) {
    const list = results.filter((r) => r.outcome === o);
    outcomes[o] = { count: list.length, rate: r3(list.length / Math.max(n, 1)), duration: stats(list.map((r) => r.duration)) };
  }
  const totals: SimSummary['totals'] = {};
  for (const k of keys('totals')) totals[k] = stats(results.map((r) => r.totals[k] ?? 0));
  const shares: SimSummary['shares'] = {};
  for (const name of [...new Set(results.flatMap((r) => Object.keys(r.by)))].sort()) {
    const sum: Record<string, number> = {};
    for (const r of results) for (const [k, v] of Object.entries(r.by[name] ?? {})) sum[k] = (sum[k] ?? 0) + v;
    const all = Object.values(sum).reduce((a, b) => a + b, 0);
    shares[name] = Object.fromEntries(Object.entries(sum).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, { total: r3(v), share: r3(all ? v / all : 0), perRun: r3(v / Math.max(n, 1)) }]));
  }
  const values: SimSummary['values'] = {};
  for (const k of keys('values')) values[k] = stats(results.filter((r) => k in r.values).map((r) => r.values[k]!));
  const samples: SimSummary['samples'] = {};
  for (const k of keys('samples')) { const all = results.flatMap((r) => r.samples[k] ?? []); samples[k] = { ...stats(all), histogram: histogram(all) }; }
  const watches: SimSummary['watches'] = {};
  for (const k of [...new Set(results.flatMap((r) => Object.keys(r.watches)))].sort()) {
    const nums = results.map((r) => r.watches[k]).filter((v): v is number => typeof v === 'number');
    if (nums.length) watches[k] = stats(nums);
  }
  const botActions: SimSummary['botActions'] = {};
  for (const k of keys('botActions')) botActions[k] = stats(results.map((r) => r.botActions[k] ?? 0));
  const se = new Map<string, SimSummary['scriptErrors'][number]>();
  for (const r of results) for (const e of r.scriptErrors) {
    const key = e.system + '|' + e.message;
    const prev = se.get(key);
    if (prev) { prev.count += e.count; prev.runs++; }
    else se.set(key, { system: e.system, phase: e.phase, message: e.message, stack: e.stack, buildId: e.buildId, count: e.count, runs: 1, firstSeed: r.seed });
  }
  return {
    runs: n, outcomes, duration: stats(results.map((r) => r.duration)), totals, shares, values, samples, watches, botActions,
    speed: stats(results.map((r) => r.speed)),
    setupMs: stats(results.map((r) => r.setupMs)),
    scriptErrors: [...se.values()],
    errors: results.filter((r) => r.error).map((r) => ({ seed: r.seed, error: r.error!.split('\n').slice(0, 4).join('\n') })),
  };
}

/** 两次结果是否完全相同（确定性检查：除真实耗时外的全部字段） */
export function sameResult(a: SimRunResult, b: SimRunResult): boolean {
  const strip = (r: SimRunResult) => JSON.stringify({ ...r, wallMs: 0, setupMs: 0, speed: 0 });
  return strip(a) === strip(b);
}