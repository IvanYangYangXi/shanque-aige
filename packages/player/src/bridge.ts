// 播放器 ↔ Core 的 WS 调试桥（JSON-RPC 2.0），协议和编辑器视口内 Play 相同：
// 上报 runtime.log / runtime.status / runtime.scriptError / runtime.scriptLog，响应 Core 发来的 ui.run / ui.screenshot / ui.state / ui.input / ui.eval / ui.watches / ui.perf / ui.runControl。
type Handler = (params: any) => unknown | Promise<unknown>;

export class Bridge {
  private ws: WebSocket | null = null;
  private seq = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private handlers = new Map<string, Handler>();
  private retry = 500;
  private closedByUser = false;
  onOpen: (() => Promise<void>) | null = null;
  /** Core 广播的事件（scripts.built、tables.changed、input.changed 等） */
  onEvent: ((e: { type: string; [k: string]: unknown }) => void) | null = null;

  constructor(private url: string) {}

  connect(): Promise<void> {
    return new Promise((resolve) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.onopen = () => { this.retry = 500; void (this.onOpen?.() ?? Promise.resolve()).finally(resolve); };
      ws.onmessage = (ev) => { void this.onMessage(String(ev.data)); };
      ws.onclose = () => {
        for (const p of this.pending.values()) p.reject(new Error('与 Core 的连接已断开'));
        this.pending.clear();
        if (this.closedByUser) return;
        setTimeout(() => { void this.connect(); }, this.retry);
        this.retry = Math.min(this.retry * 2, 5000);
      };
    });
  }

  close(): void { this.closedByUser = true; this.ws?.close(); }

  handle(method: string, fn: Handler): void { this.handlers.set(method, fn); }

  call<T = any>(method: string, params: unknown = {}): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('没有连接到 Core'));
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws!.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  notify(method: string, params: unknown = {}): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ jsonrpc: '2.0', method, params }));
  }

  private async onMessage(text: string): Promise<void> {
    let m: any;
    try { m = JSON.parse(text); } catch { return; }
    if (m.method === 'event') { try { this.onEvent?.(m.params ?? {}); } catch { /* 事件处理异常不影响连接 */ } return; }
    if (m.method && m.id !== undefined) {
      const fn = this.handlers.get(m.method);
      try {
        if (!fn) throw new Error('播放器不支持：' + m.method);
        const result = await fn(m.params ?? {});
        this.ws?.send(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: result ?? null }));
      } catch (e) {
        this.ws?.send(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: (e as Error).message, data: { code: 'INTERNAL' } } }));
      }
      return;
    }
    if (m.id !== undefined) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(Object.assign(new Error(m.error.message), { code: m.error.data?.code }));
      else p.resolve(m.result);
    }
  }
}