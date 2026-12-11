// MCP 进程连接 Core：读 session.json；Core 没启动时以无头方式拉起（docs/02 第 2 节）。
import { spawn } from 'node:child_process';
import path from 'node:path';
import WebSocket from 'ws';
import { CoreError, probeSession, readSession, type SessionInfo } from '@aige/editor-core';

export interface CoreCallError { code: string; message: string; details: { path: string; reason: string }[]; hints: string[] }

export class CoreClient {
  private seq = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: unknown) => void; timer: NodeJS.Timeout }>();
  closed = false;

  private constructor(readonly ws: WebSocket, readonly session: SessionInfo) {
    ws.on('message', (d) => {
      let m: any;
      try { m = JSON.parse(d.toString()); } catch { return; }
      if (m.id === undefined || m.method) return;
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject({ code: m.error.data?.code ?? 'INTERNAL', message: m.error.message, details: m.error.data?.details ?? [], hints: m.error.data?.hints ?? [] } satisfies CoreCallError);
      else p.resolve(m.result);
    });
    ws.on('close', () => {
      this.closed = true;
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject({ code: 'EDITOR_UNAVAILABLE', message: 'Core 连接已断开', details: [], hints: ['重试一次；仍失败就让用户检查 AIGE 是否在运行'] }); }
      this.pending.clear();
    });
  }

  static async connect(s: SessionInfo): Promise<CoreClient> {
    const ws = new WebSocket('ws://127.0.0.1:' + s.port + '/ws?role=mcp&token=' + s.token);
    await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
    const c = new CoreClient(ws, s);
    await c.call('hello', { role: 'mcp', name: 'aige-mcp' });
    return c;
  }

  call<T = any>(method: string, params: unknown = {}, timeoutMs = 30000): Promise<T> {
    if (this.closed) return Promise.reject({ code: 'EDITOR_UNAVAILABLE', message: 'Core 连接已断开', details: [], hints: [] } satisfies CoreCallError);
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject({ code: 'BUSY', message: 'Core 响应超时（' + method + '）', details: [], hints: ['稍后重试'] } satisfies CoreCallError); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  close(): void { this.ws.close(); }
}

export interface EnsureOptions {
  /** 用来拉起 Core 的命令行入口（aige.mjs） */
  cliPath: string;
  idleExitSec?: number;
  timeoutMs?: number;
}

/** 确保项目的 Core 在运行并返回连接。 */
export async function ensureCore(projectDir: string, o: EnsureOptions): Promise<CoreClient> {
  const root = path.resolve(projectDir);
  let s = await readSession(root);
  if (!s || !(await probeSession(s))) s = await launchCore(root, o);
  return CoreClient.connect(s);
}

/** 当前 Core 是否在运行（不连接、不拉起）。 */
export async function coreAlive(projectDir: string): Promise<boolean> {
  const s = await readSession(path.resolve(projectDir));
  return !!s && (await probeSession(s));
}

/**
 * 拉起 Core。经过一个立即退出的中间进程（aige core --detach）再启动真正的 Core，
 * 这样 Core 不在调用方的进程树里：MCP 进程或终端被关掉时，Core 不会被一起杀掉。
 */
async function launchCore(root: string, o: EnsureOptions): Promise<SessionInfo> {
  const t0 = Date.now();
  const child = spawn(process.execPath, [o.cliPath, 'core', '--project', root, '--idle-exit', String(o.idleExitSec ?? 900), '--log-file', '--detach'], {
    detached: true, stdio: 'ignore', windowsHide: true,
  });
  child.unref();
  const deadline = t0 + (o.timeoutMs ?? 15000);
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
    const cand = await readSession(root);
    if (cand && Date.parse(cand.startedAt) >= t0 - 1000 && (await probeSession(cand))) return cand;
  }
  throw new CoreError('EDITOR_UNAVAILABLE', 'Core 启动失败：' + root, [], ['查看 ' + path.join(root, '.aige', 'core.log'), '请用户确认 AIGE 已安装（命令行 aige 可用）']);
}