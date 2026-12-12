// run_eval：在两帧之间对运行中的世界求值一个只读表达式（docs/07 第 8.3 节）。
// 静态检查在 Core 里做；这里只提供能用的名字，并把结果按 JSON 序列化（深度 ≤ 6、长度 ≤ 20000）。
import { metricsOf, type EntityRecord, type World } from '@aige/core';
import { tables } from '@aige/sdk';
import { cameraState } from './camera-state';

const clone = (v: unknown) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function entityCopy(r: EntityRecord): Record<string, unknown> {
  const out: Record<string, unknown> = { id: r.id, name: r.name, tags: [...r.tags], alive: r.alive !== false };
  for (const [k, v] of r.components) out[k] = clone(v);
  return out;
}

export interface EvalResult { value: unknown; type: string; truncated: boolean; frame: number; time: number }

/** 按深度和长度限制序列化 */
export function limitJson(v: unknown, maxDepth = 6, maxLen = 20000): { value: unknown; truncated: boolean } {
  let truncated = false;
  const seen = new WeakSet<object>();
  const walk = (x: unknown, d: number): unknown => {
    if (x === undefined || typeof x === 'function' || typeof x === 'symbol') return null;
    if (typeof x === 'number') return Number.isFinite(x) ? x : String(x);
    if (typeof x === 'bigint') return String(x);
    if (x === null || typeof x !== 'object') return x;
    if (seen.has(x)) return '[Circular]';
    if (d >= maxDepth) { truncated = true; return Array.isArray(x) ? '[Array]' : '[Object]'; }
    seen.add(x);
    const r = Array.isArray(x) ? x.map((y) => walk(y, d + 1)) : Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y, d + 1)]));
    seen.delete(x);
    return r;
  };
  let value = walk(v, 0);
  let text = JSON.stringify(value) ?? 'null';
  if (text.length > maxLen) { truncated = true; value = text.slice(0, maxLen); text = value as string; }
  return { value, truncated };
}

export function evaluateExpr(w: World, expr: string): EvalResult {
  const alive = () => [...w.entities.values()].filter((r) => r.alive !== false);
  const names = (cs: unknown[]) => cs.map((c) => (typeof c === 'string' ? c : (c as { name?: string })?.name ?? String(c)));
  const env = {
    find: (n: string) => { const e = w.find(String(n)); return e ? entityCopy(e.record) : null; },
    get: (n: string, c: string) => { const e = w.find(String(n)); const v = e?.record.components.get(String(c)); return v === undefined ? null : clone(v); },
    query: (...cs: unknown[]) => { const ks = names(cs); return alive().filter((r) => ks.every((k) => r.components.has(k))).slice(0, 500).map(entityCopy); },
    count: (...cs: unknown[]) => { const ks = names(cs); return alive().filter((r) => ks.every((k) => r.components.has(k))).length; },
    time: { elapsed: w.time.elapsed, frame: w.time.fixedFrame },
    input: w.input.values(),
    events: (type?: string) => w.events.recent(type, 100),
    watches: clone(w.watches),
    // metrics.* 上报的指标（docs/04 第 11.2 节）：编辑器里运行时也能看到当前这局的累计值
    metrics: metricsOf(w).snapshot(),
    // 运行中的配表数据（配表热更新后就是新值）
    // 运行时相机（只读）：yaw = camera.yaw()（脚本看到的值），pitch / position / forward 来自主相机实体
    camera: Object.freeze(cameraState(w)),
    tables: Object.freeze({ get: (t: string, id: string) => clone(tables.get(String(t), String(id)) ?? null), rows: (t: string) => clone(tables.rows(String(t))), version: tables.version }),
  };
  const m: Record<string, unknown> = {};
  for (const k of Object.getOwnPropertyNames(Math)) if (k !== 'random') m[k] = (Math as unknown as Record<string, unknown>)[k];
  const fn = new Function(...Object.keys(env), 'Math', '"use strict"; return (' + expr + '\n);');
  const raw = fn(...Object.values(env), Object.freeze(m));
  const { value, truncated } = limitJson(raw);
  return { value: raw === undefined ? null : value, type: raw === null ? 'null' : Array.isArray(raw) ? 'array' : typeof raw, truncated, frame: w.time.fixedFrame, time: Math.round(w.time.elapsed * 1000) / 1000 };
}