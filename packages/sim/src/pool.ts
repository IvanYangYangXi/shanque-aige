// 多个种子并行（docs/04 第 11.1 节）：Worker 池，每个 Worker 一次跑一局，跑完领下一个种子。
// 找不到 Worker 文件（开发时直接跑 TS 源码、单元测试）时在当前线程里依次运行。
import { existsSync } from 'node:fs';
import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { runOnce, type SimBatchSpec, type SimRunResult } from './run';

export interface BatchOptions {
  /** Worker 文件（构建产物 sim-worker.mjs）；不存在时在当前线程运行 */
  workerFile?: string | null;
  /** 并行数；默认 min(种子数, CPU 核数 - 1, 8) */
  workers?: number;
  signal?: AbortSignal;
  /** 每完成一局回调（进度） */
  onResult?: (r: SimRunResult, done: number, total: number) => void;
}

export interface BatchResult { results: SimRunResult[]; workers: number; inWorker: boolean; wallMs: number }

const failedResult = (seed: number, error: string): SimRunResult => ({ seed, outcome: 'error', duration: 0, frames: 0, wallMs: 0, setupMs: 0, speed: 0, totals: {}, by: {}, values: {}, samples: {}, finishData: null, botActions: {}, watches: {}, scriptErrors: [], logs: [], error });

export function defaultWorkers(runs: number): number {
  const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  return Math.max(1, Math.min(runs, Math.max(1, cpus - 1), 8));
}

export async function runBatch(spec: SimBatchSpec, seeds: readonly number[], opts: BatchOptions = {}): Promise<BatchResult> {
  const t0 = performance.now();
  const results: SimRunResult[] = new Array(seeds.length);
  let done = 0;
  const finish = (i: number, r: SimRunResult) => { results[i] = r; done++; opts.onResult?.(r, done, seeds.length); };
  const useWorker = !!opts.workerFile && existsSync(opts.workerFile) && seeds.length > 0;
  if (!useWorker) {
    for (let i = 0; i < seeds.length; i++) {
      if (opts.signal?.aborted) break;
      try { finish(i, await runOnce(spec, seeds[i]!, { cancelled: () => !!opts.signal?.aborted })); }
      catch (e) { finish(i, failedResult(seeds[i]!, (e as Error)?.stack ?? String(e))); }
    }
    return { results: results.filter(Boolean), workers: 1, inWorker: false, wallMs: performance.now() - t0 };
  }
  const n = Math.max(1, Math.min(opts.workers ?? defaultWorkers(seeds.length), seeds.length));
  let next = 0;
  const pool: Worker[] = [];
  await new Promise<void>((resolve, reject) => {
    let alive = n;
    const onAbort = () => { for (const w of pool) w.postMessage({ type: 'cancel' }); };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const retire = (w: Worker) => { void w.terminate(); if (--alive === 0) { opts.signal?.removeEventListener('abort', onAbort); resolve(); } };
    const current = new Map<Worker, number>();
    const feed = (w: Worker) => {
      current.delete(w);
      if (opts.signal?.aborted || next >= seeds.length) { retire(w); return; }
      const index = next++;
      current.set(w, index);
      w.postMessage({ type: 'run', seed: seeds[index], index });
    };
    for (let k = 0; k < n; k++) {
      const w = new Worker(opts.workerFile!);
      pool.push(w);
      w.on('message', (m: { type: string; index?: number; result?: SimRunResult; seed?: number; error?: string }) => {
        if (m.type === 'ready') { w.postMessage({ type: 'spec', spec }); feed(w); return; }
        if (m.type === 'result') { finish(m.index!, m.result!); feed(w); return; }
        if (m.type === 'failed') { finish(m.index!, failedResult(m.seed!, m.error ?? '失败')); feed(w); return; }
        if (m.type === 'fatal') reject(new Error(m.error));
      });
      w.on('error', (e: Error) => { const i = current.get(w); if (i !== undefined) finish(i, failedResult(seeds[i]!, e.stack ?? String(e))); reject(e); });
    }
  });
  return { results: results.filter(Boolean), workers: n, inWorker: true, wallMs: performance.now() - t0 };
}