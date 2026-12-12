// 通用长任务（docs/07 第 2 节）：烘焙、无头模拟、性能测试、批量导入都用它。返回 job_id，用 job_status 查询进度、结果和错误，可以取消。
import { CoreError, type CoreErrorCode } from './errors';

export type JobStatus = 'running' | 'done' | 'failed' | 'cancelled';

export interface JobInfo {
  id: string;
  kind: string;
  label: string;
  status: JobStatus;
  /** 0～100 */
  progress: number;
  message: string;
  result?: unknown;
  error?: { code: string; message: string; details?: unknown[] };
  /** 互斥键：同一个键同时只能有一个运行中的任务（例如 navmesh:scenes/wild/scene.json） */
  key?: string;
  createdAt: string;
  finishedAt?: string;
  durationMs?: number;
}

export interface JobContext {
  readonly id: string;
  readonly signal: AbortSignal;
  /** 更新进度（0～100）和说明 */
  progress(pct: number, message?: string): void;
  /** 已取消时抛出 CANCELLED */
  check(): void;
}

export class JobCancelled extends Error {
  constructor() { super('任务已取消'); this.name = 'JobCancelled'; }
}

interface Entry { info: JobInfo; ctl: AbortController; promise: Promise<void>; started: number }

export class JobManager {
  private jobs = new Map<string, Entry>();
  private seq = 0;
  private listeners = new Set<(j: JobInfo) => void>();
  /** 结束的任务最多保留多少个 */
  constructor(readonly keep = 50) {}

  on(fn: (j: JobInfo) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: Entry): void {
    for (const fn of this.listeners) { try { fn({ ...e.info }); } catch { /* 忽略 */ } }
  }

  /** 启动任务。key 相同的任务正在运行时抛 BUSY */
  start(kind: string, label: string, fn: (ctx: JobContext) => Promise<unknown>, opts: { key?: string } = {}): JobInfo {
    if (opts.key) {
      const running = [...this.jobs.values()].find((e) => e.info.key === opts.key && e.info.status === 'running');
      if (running) throw new CoreError('BUSY', '同样的任务正在运行：' + running.info.label + '（' + running.info.id + '）', [], ['用 job_status(job_id="' + running.info.id + '") 查看进度，或带 cancel=true 取消']);
    }
    const id = 'j_' + ++this.seq;
    const ctl = new AbortController();
    const info: JobInfo = { id, kind, label, status: 'running', progress: 0, message: '开始', key: opts.key, createdAt: new Date().toISOString() };
    const entry: Entry = { info, ctl, promise: Promise.resolve(), started: Date.now() };
    let lastEmit = 0;
    const ctx: JobContext = {
      id,
      signal: ctl.signal,
      progress: (pct, message) => {
        if (info.status !== 'running') return;
        info.progress = Math.max(info.progress, Math.min(99, Math.round(pct)));
        if (message) info.message = message;
        const now = Date.now();
        if (now - lastEmit > 200) { lastEmit = now; this.emit(entry); }
      },
      check: () => { if (ctl.signal.aborted) throw new JobCancelled(); },
    };
    this.jobs.set(id, entry);
    entry.promise = (async () => {
      try {
        // 让调用方先拿到 job id 再开始执行
        await new Promise((r) => setTimeout(r, 0));
        ctx.check();
        const result = await fn(ctx);
        ctx.check();
        info.status = 'done';
        info.progress = 100;
        info.message = '完成';
        info.result = result;
      } catch (e) {
        if (e instanceof JobCancelled || ctl.signal.aborted) { info.status = 'cancelled'; info.message = '已取消'; }
        else {
          info.status = 'failed';
          const ce = e as { code?: CoreErrorCode; message?: string; details?: unknown[] };
          info.error = { code: ce.code ?? 'INTERNAL', message: ce.message ?? String(e), details: ce.details?.length ? ce.details : undefined };
          info.message = '失败：' + info.error.message;
        }
      } finally {
        info.finishedAt = new Date().toISOString();
        info.durationMs = Date.now() - entry.started;
        this.emit(entry);
        this.prune();
      }
    })();
    this.emit(entry);
    return { ...info };
  }

  get(id: string): JobInfo {
    const e = this.jobs.get(id);
    if (!e) throw new CoreError('NOT_FOUND', '任务不存在：' + id, [], ['用 job_status 不带 job_id 列出最近的任务']);
    return { ...e.info };
  }

  list(limit = 20): JobInfo[] {
    return [...this.jobs.values()].slice(-limit).reverse().map((e) => { const { result, ...rest } = e.info; void result; return rest as JobInfo; });
  }

  cancel(id: string): JobInfo {
    const e = this.jobs.get(id);
    if (!e) throw new CoreError('NOT_FOUND', '任务不存在：' + id);
    if (e.info.status === 'running') e.ctl.abort();
    return { ...e.info };
  }

  /** 等任务结束（或超时）后返回当前状态 */
  async wait(id: string, timeoutMs = 0): Promise<JobInfo> {
    const e = this.jobs.get(id);
    if (!e) throw new CoreError('NOT_FOUND', '任务不存在：' + id);
    if (timeoutMs > 0) await Promise.race([e.promise, new Promise((r) => setTimeout(r, timeoutMs))]);
    else await e.promise;
    return { ...e.info };
  }

  cancelAll(): void {
    for (const e of this.jobs.values()) if (e.info.status === 'running') e.ctl.abort();
  }

  private prune(): void {
    const done = [...this.jobs.values()].filter((e) => e.info.status !== 'running');
    for (const e of done.slice(0, Math.max(0, done.length - this.keep))) this.jobs.delete(e.info.id);
  }
}
