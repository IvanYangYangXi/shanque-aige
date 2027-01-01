import { translate } from './i18n';
// 编辑器页面 ↔ Core 的 WS JSON-RPC 客户端（自动重连）。
export type ConnState = 'connecting' | 'open' | 'closed';
type Handler = (params: any) => unknown | Promise<unknown>;

export class RpcError extends Error {
  constructor(message: string, readonly code: string, readonly details: { path: string; reason: string }[] = []) {
    super(message);
  }
}

export class Rpc {
  private ws: WebSocket | null = null;
  private seq = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private handlers = new Map<string, Handler>();
  private eventFns = new Set<(e: any) => void>();
  private stateFns = new Set<(s: ConnState) => void>();
  private retry = 500;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  state: ConnState = 'connecting';

  constructor(private url: string, private onOpen: () => Promise<void>) {}

  connect(): void {
    this.setState('connecting');
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 500;
      this.setState('open');
      this.onOpen().catch((e) => console.error(translate('[aige] 初始化失败'), e));
    };
    ws.onmessage = (ev) => { void this.onMessage(String(ev.data)); };
    ws.onclose = () => {
      for (const p of this.pending.values()) p.reject(new RpcError(translate('与 Core 的连接已断开'), 'EDITOR_UNAVAILABLE'));
      this.pending.clear();
      this.setState('closed');
      this.retryTimer = setTimeout(() => { this.retryTimer = null; this.connect(); }, this.retry);
      this.retry = Math.min(this.retry * 2, 5000);
    };
  }

  /** 断线时立即重连（启动器拉起 Core 之后调用，不等退避计时） */
  reconnectNow(): void {
    if (this.state !== 'closed' || !this.retryTimer) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retry = 500;
    this.connect();
  }

  private setState(s: ConnState) {
    this.state = s;
    for (const fn of this.stateFns) fn(s);
  }

  onState(fn: (s: ConnState) => void) { this.stateFns.add(fn); return () => this.stateFns.delete(fn); }
  onEvent(fn: (e: any) => void) { this.eventFns.add(fn); return () => this.eventFns.delete(fn); }
  handle(method: string, fn: Handler) { this.handlers.set(method, fn); }

  call<T = any>(method: string, params: unknown = {}): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new RpcError(translate('没有连接到 Core'), 'EDITOR_UNAVAILABLE'));
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws!.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  notify(method: string, params: unknown = {}): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ jsonrpc: '2.0', method, params }));
  }

  private async onMessage(text: string) {
    let m: any;
    try { m = JSON.parse(text); } catch { return; }
    if (m.method === 'event') { for (const fn of this.eventFns) fn(m.params); return; }
    if (m.method && m.id !== undefined) {
      const fn = this.handlers.get(m.method);
      try {
        if (!fn) throw new Error('编辑器不支持：' + m.method);
        const result = await fn(m.params ?? {});
        this.ws?.send(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: result ?? null }));
      } catch (e) {
        this.ws?.send(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: (e as Error).message, data: { code: (e as RpcError).code ?? 'INTERNAL' } } }));
      }
      return;
    }
    if (m.id !== undefined) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(new RpcError(m.error.message, m.error.data?.code ?? 'INTERNAL', m.error.data?.details ?? []));
      else p.resolve(m.result);
    }
  }
}
