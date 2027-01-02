// MCP 进程连接 Core：读 session.json；Core 没启动时以无头方式拉起（docs/02 第 2 节）。
import { Hub, cliFor, projectLock } from './hub';
import { existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import WebSocket from 'ws';
import { aigeUserDir, CoreError, loadLauncherConfig, probeSession, readSession, type SessionInfo } from '@aige/editor-core';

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

  static async connect(s: SessionInfo, timeoutMs = 30000): Promise<CoreClient> {
    const ws = new WebSocket('ws://127.0.0.1:' + s.port + '/ws?role=mcp&token=' + s.token, { handshakeTimeout: timeoutMs });
    await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
    const c = new CoreClient(ws, s);
    try { await c.call('hello', { role: 'mcp', name: 'aige-mcp' }, timeoutMs); }
    catch (error) { c.close(); throw error; }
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
  /** 空闲退出秒数；不传用 ~/.aige/launcher.json 的 idleExitSec（默认 900） */
  idleExitSec?: number;
  timeoutMs?: number;
  /** 常驻启动器直接创建 Core，不经一次性中间进程。 */
  hosted?: boolean;
  engineHome?: string;
  expectedBuild?: string;
}

/** 确保项目的 Core 在运行并返回连接。 */
export async function ensureCore(projectDir: string, o: EnsureOptions): Promise<CoreClient> {
  return CoreClient.connect((await ensureCoreSession(projectDir, o)).session);
}

// Keep document resolution and Core launch on the same Hub build, including unpinned projects.
export function projectEngine(root: string, home: string) {
  const lock = projectLock(root);
  if (!lock && !existsSync(path.join(aigeUserDir(), 'hub-v1.json'))) return;
  const pkg = path.join(home, 'package.json');
  const version = existsSync(pkg) ? JSON.parse(readFileSync(pkg, 'utf8')).version : lock?.version ?? '';
  return new Hub(home, version).resolve(root);
}

/** 确保项目的 Core 在运行（不连接），返回会话信息和是否复用了已有的 Core。启动器用。 */
export async function ensureCoreSession(projectDir: string, o: EnsureOptions): Promise<{ session: SessionInfo; reused: boolean }> {
  const root = path.resolve(projectDir);
  const s = await readSession(root);
  const home = o.engineHome ?? process.env.AIGE_HOME ?? path.resolve(path.dirname(o.cliPath),'../../..');
  const engine = !o.expectedBuild && projectEngine(root, home);
  if(engine){
    o={...o,cliPath:cliFor(engine.home),engineHome:engine.home,expectedBuild:engine.build};
  }
  const reused=!!s && await probeSession(s);
  const session=reused && s ? s : await launchCore(root,o);
  if(o.expectedBuild) await verifyEngine(session,o.expectedBuild);
  return {session,reused};
}

/** 当前 Core 是否在运行（不连接、不拉起）。 */
export async function verifyEngine(session:SessionInfo,build:string){
  const client=await CoreClient.connect(session);
  try{
    const info=await client.call('core.info',{},4000);
    if(info.launcher?.build!==build) throw new CoreError('VALIDATION_FAILED','运行中的后台与所选构建不同或无法验证。请先保存并停止原后台。');
  } finally { client.close(); }
}

export async function coreAlive(projectDir: string): Promise<boolean> {
  const s = await readSession(path.resolve(projectDir));
  return !!s && (await probeSession(s));
}

/**
 * 拉起 Core。经过一个立即退出的中间进程（aige core --detach）再启动真正的 Core，
 * 宿主可能回收整个进程树，因此常驻启动器直接启动 Core。
 */
async function launchCore(root: string, o: EnsureOptions): Promise<SessionInfo> {
  const t0 = Date.now();
  let idle = o.idleExitSec;
  if (idle === undefined) { try { idle = loadLauncherConfig().idleExitSec; } catch { idle = 900; } }
  const child = spawn(process.execPath, [o.cliPath, 'core', '--project', root, '--idle-exit', String(idle), '--log-file', ...(o.hosted ? [] : ['--detach'])], {
    env:o.engineHome ? {...process.env,AIGE_HOME:o.engineHome} : process.env,
    detached: !o.hosted, stdio: 'ignore', windowsHide: true,
  });
  let launchError: Error | undefined;
  child.once('error', error => { launchError = error; });
  child.unref();
  const deadline = t0 + (o.timeoutMs ?? 15000);
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
    if (launchError) throw new CoreError('EDITOR_UNAVAILABLE', '无法创建 Core 进程：' + launchError.message);
    if (o.hosted && child.exitCode !== null) throw new CoreError('EDITOR_UNAVAILABLE', 'Core 在启动时退出，请检查项目 .aige/core.log');
    const cand = await readSession(root);
    if (cand && Date.parse(cand.startedAt) >= t0 - 1000 && (await probeSession(cand))) return cand;
  }
  throw new CoreError('EDITOR_UNAVAILABLE', 'Core 启动失败：' + root, [], ['查看 ' + path.join(root, '.aige', 'core.log'), '请用户确认 AIGE 已安装（命令行 aige 可用）']);
}
