// Core 的 HTTP + WS（JSON-RPC 2.0）服务（docs/02 第 5 节）。只监听 127.0.0.1，所有请求都要带 token。
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import http from 'node:http';
import {privateAddress, readDuck} from './duck-status';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { describeComponents, describeMaterials, ENGINE_VERSION, queryScene, type AssetType, type EditOp, type SceneQuery } from '@aige/core';
import { openGameService } from '@aige/shanque-cloud/server';
import { cloudInfo } from './product/cloud';
import { INBOX } from './assets';
import { CoreError } from './errors';
import { atomicWrite, resolveInside } from './fsutil';
import { ProjectService, toCoreError, type CoreEvent } from './project';
import { removeSession, writeSession, SESSION_FORMAT, type SessionInfo } from './session';
import { assetPipelineMethods } from './handlers/assets';
import { CACHE_DIR } from './pipeline/key';
import type { TxnSource } from './history';
import { scriptHandlers, ScriptService } from './handlers/scripts';
import { tablesHandlers, tablesStatus } from './handlers/tables';
import { attachCrossChecks, crossMethods } from './handlers/cross';
import { JobManager } from './jobs';
import { jobHandlers } from './handlers/jobs';
import { simHandlers } from './handlers/sim';
import { perfHandlers } from './handlers/perf';
import { worldHandlers } from './handlers/world';
import { renderHandlers } from './handlers/render';
import { editorExtHandlers } from './handlers/editor-ext';
import { withProductMethods } from './handlers/product';
import { uiHandlers } from './handlers/ui';
import { launcherHandlers } from './handlers/launcher';
import { clearLastExit, writeLastExit, type CoreExitReason } from './launcher-config';
import { twoDHandlers } from './handlers/two-d';
import { shareHandlers } from './handlers/share';

export type ClientRole = 'editor' | 'mcp' | 'runtime' | 'tool';

export interface Client {
  id: number;
  ws: WebSocket;
  role: ClientRole;
  name: string;
  /** 页面上报的最后交互时间（页面加载、点击、按键、获得焦点）；运行和截图发给最近交互过的可见页面 */
  lastActive: number;
  visible: boolean;
  /** WS 心跳：上一次 ping 是否收到 pong（false 时下一轮 terminate，剔除半开连接） */
  alive: boolean;
  /** 最近一次收到 pong 的时间（project.status 的 editorPages 可诊断页面是否挂起） */
  lastPongAt: number;
  /** 编辑器页面上报的性能诊断（editor.stats） */
  stats?: Record<string, unknown>;
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>;
}

export interface LogEntry {
  seq: number;
  level: 'log' | 'info' | 'warn' | 'error';
  msg: string;
  at: string;
  source: string;
  /** 脚本和构建日志的位置（docs/07 第 8.5 节）：行列从 1 开始，路径相对项目根目录 */
  file?: string;
  line?: number;
  col?: number;
  system?: string;
  buildId?: number;
  count?: number;
  stack?: string[];
}

export interface CoreServerOptions {
  uiDir: string;
  /** 首选端口；被占用时改用系统分配的端口 */
  port?: number;
  /** 固定 token；不传则随机生成 */
  token?: string;
  /** 没有任何客户端连接超过这么多秒就退出；0 表示不自动退出 */
  idleExitSec?: number;
  writeSessionFile?: boolean;
  /** 引擎根目录（找 TypeScript 和 SDK 类型声明）；不传时从 uiDir 往上三级推出 */
  engineHome?: string;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.wasm': 'application/wasm',
  '.ktx2': 'image/ktx2', '.hdr': 'application/octet-stream', '.map': 'application/json',
};

export type Method = (params: Record<string, unknown>, client: Client) => Promise<unknown>;

export class CoreServer {
  readonly token: string;
  readonly pid = process.pid;
  port = 0;
  private http: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private clients = new Set<Client>();
  private clientSeq = 0;
  private reqSeq = 0;
  logs: LogEntry[] = [];
  logSeq = 0;
  readonly scripts: ScriptService;
  running: { scene: string; since: string } | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  /** WS 心跳（10 秒一轮）：浏览器会自动回 pong，页面挂起/半开连接两轮没回就剔除，让编辑器自动重连 */
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private methods: Record<string, Method>;
  private stopped = false;
  onRestart: (() => void) | null = null;
  onStop: (() => void) | null = null;
  /** 启动时间（core.info 显示运行时长） */
  readonly startedAt = new Date().toISOString();
  /** 退出原因（stop 时设置；编辑器页面断线遮罩显示它） */
  exitReason: CoreExitReason | null = null;
  /** 长任务（烘焙、模拟、性能测试、批量导入），docs/07 第 2 节 */
  readonly jobs = new JobManager();

  constructor(readonly project: ProjectService, readonly opts: CoreServerOptions) {
    this.token = opts.token ?? randomBytes(16).toString('hex');
    this.scripts = new ScriptService(this, opts.engineHome ?? path.resolve(opts.uiDir, '..', '..', '..'));
    const methods = { ...this.buildMethods(), ...assetPipelineMethods(project) };
    Object.assign(methods, crossMethods(this, methods));
    // 产品化包装在最外层：独立运行时（window / browser 模式）的 run.* 转给播放器
    this.methods = withProductMethods(methods, { server: this, clients: () => [...this.clients], request: (c, m, p, t) => this.request(c, m, p, t), pushLog: (l, m, s) => this.pushLog(l, m, s), saveScreenshot: (d) => this.saveScreenshot(d), recentLogs: () => this.logs });
    project.assets.pipeline.log = (level, msg) => { this.pushLog(level, msg, 'assets'); };
    project.on((e) => this.broadcast(e));
    attachCrossChecks(this);
  }

  get url(): string {
    return 'http://127.0.0.1:' + this.port + '/editor/?token=' + this.token;
  }

  private gameService?: Awaited<ReturnType<typeof openGameService>>;
  private activeCloud = '';
  async updateCloud() {
    const info = await cloudInfo(this.project.root);
    const { legacy, runtime } = info;
    const key = JSON.stringify({legacy,runtime});
    if (this.activeCloud !== key) {
      const previous = this.gameService;
      this.gameService = legacy || (runtime && !runtime.endpoint)
        ? await openGameService(path.join(this.project.root,'.aige','game-data'),runtime?[runtime]:undefined) : undefined;
      this.activeCloud = key;
      await previous?.close();
    }
    return info;
  }
  async start(): Promise<void> {
    await this.updateCloud();
    this.http = http.createServer((req, res) => { void this.handleHttp(req, res); });
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
    this.http.on('upgrade', (req, socket, head) => {
      const u = new URL(req.url ?? '/', 'http://x');
      if (u.pathname !== '/ws' || !this.authorized(req, u)) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
      this.wss!.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws, (u.searchParams.get('role') as ClientRole) || 'tool'));
    });
    const listen = (port: number) => new Promise<void>((resolve, reject) => {
      const onErr = (e: Error) => { this.http!.off('listening', onOk); reject(e); };
      const onOk = () => { this.http!.off('error', onErr); resolve(); };
      this.http!.once('error', onErr);
      this.http!.once('listening', onOk);
      this.http!.listen(port, '127.0.0.1');
    });
    try {
      await listen(this.opts.port ?? 0);
    } catch (e) {
      if (!this.opts.port || (e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
      await listen(0); // 首选端口被别的程序占用：换一个端口，编辑器地址会变
    }
    this.port = (this.http.address() as { port: number }).port;
    this.project.startWatching();
    if (this.opts.writeSessionFile !== false) clearLastExit(this.project.root);
    await this.scripts.start();
    if (this.opts.writeSessionFile !== false) {
      const s: SessionInfo = { format: SESSION_FORMAT, pid: this.pid, port: this.port, token: this.token, url: this.url, project: this.project.root, engineVersion: ENGINE_VERSION, startedAt: new Date().toISOString() };
      await writeSession(this.project.root, s);
    }
    this.armIdle();
    this.heartbeatTimer = setInterval(() => this.heartbeat(), 10_000);
    this.heartbeatTimer.unref?.();
  }

  /** 一轮 WS ping：上一轮没回 pong 的连接直接 terminate（触发 onclose 清理 pending / running），页面恢复后 Rpc 自动重连 */
  private heartbeat(): void {
    for (const c of [...this.clients]) {
      if (c.ws.readyState !== c.ws.OPEN) continue;
      if (!c.alive) {
        this.pushLog('warn', '页面 ' + c.name + ' 心跳超时，已断开（编辑器会自动重连）', 'core');
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      try { c.ws.ping(); } catch { c.ws.terminate(); }
    }
  }

  /** 停止 Core。reason：idle 空闲退出、stopped 被停止（启动器 / 命令）、restart 重启、shutdown 收到结束信号。退出前通知页面原因。 */
  async stop(reason: CoreExitReason = 'stopped'): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.exitReason = reason;
    this.jobs.cancelAll();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.heartbeatTimer) { clearInterval(this.heartbeatTimer); this.heartbeatTimer = null; }
    this.broadcast({ type: 'core.exit', reason, pid: this.pid } as unknown as CoreEvent);
    if (this.opts.writeSessionFile !== false) writeLastExit(this.project.root, reason, this.pid);
    for (const c of this.clients) c.ws.close(1001, 'core ' + reason);
    await this.scripts.stop();
    await this.project.close();
    await new Promise<void>((r) => (this.http ? this.http.close(() => r()) : r()));
    await this.gameService?.close();
    this.wss?.close();
    if (this.opts.writeSessionFile !== false) await removeSession(this.project.root, this.pid);
    this.onStop?.();
  }

  private armIdle(): void {
    if (!this.opts.idleExitSec) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.clients.size > 0) return;
    this.idleTimer = setTimeout(() => { void this.stop('idle'); }, this.opts.idleExitSec * 1000);
  }

  private authorized(req: http.IncomingMessage, u: URL): boolean {
    if (u.searchParams.get('token') === this.token) return true;
    if (req.headers['x-aige-token'] === this.token) return true;
    const cookie = req.headers.cookie ?? '';
    return cookie.split(/;\s*/).some((c) => c === 'aige_token=' + this.token);
  }

  // ---------------- HTTP ----------------
  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const u = new URL(req.url ?? '/', 'http://x');
    if (u.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    if (!this.authorized(req, u)) { res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' }); res.end('需要 token：请从 aige / MCP 返回的编辑器地址打开'); return; }
    const headers: Record<string, string> = { 'cache-control': 'no-store' };
    if (u.searchParams.get('token') === this.token) headers['set-cookie'] = 'aige_token=' + this.token + '; Path=/; HttpOnly; SameSite=Strict';
    try {
      if (u.pathname === '/') { res.writeHead(302, { ...headers, location: '/editor/' }); res.end(); return; }
      if (this.gameService && u.pathname.startsWith('/api/game/')) return this.gameService.handle(req, res, u.pathname);
      if (u.pathname === '/api/robotics/status') {
        const ip=u.searchParams.get('ip') ?? '';
        if(req.method!=='GET' || req.headers['x-shanque-monitor']!=='1' || !privateAddress(ip)){
          this.json(res,400,{ok:false},headers);return;
        }
        const abort=new AbortController();
        res.once('close',()=>abort.abort());
        try {
          const sample=await readDuck(ip,abort.signal);
          if(!res.destroyed)this.json(res,200,sample,headers);
        } catch {
          if(!res.destroyed)this.json(res,502,{ok:false},headers);
        }
        return;
      }
      if (u.pathname === '/api/health') { this.json(res, 200, { ok: true, name: 'aige-core', project: this.project.manifest.name, pid: this.pid, engineVersion: ENGINE_VERSION }, headers); return; }
      if (u.pathname === '/api/upload' && req.method === 'POST') { await this.handleUpload(req, res, u, headers); return; }
      if (u.pathname === '/editor' ) { res.writeHead(302, { ...headers, location: '/editor/' + u.search }); res.end(); return; }
      if (u.pathname.startsWith('/editor/')) {
        const rel = decodeURIComponent(u.pathname.slice('/editor/'.length)) || 'index.html';
        return this.serveFile(res, resolveInside(this.opts.uiDir, rel), headers);
      }
      if (u.pathname.startsWith('/project/')) {
        const rel = decodeURIComponent(u.pathname.slice('/project/'.length));
        if (rel.startsWith('.aige/')) { this.json(res, 403, { ok: false }, headers); return; }
        return this.serveFile(res, resolveInside(this.project.root, rel), headers);
      }
      // 资产产物（优化 glb、KTX2）：.aige/cache/assets/<guid>/<文件>
      if (u.pathname.startsWith('/cache/')) return this.serveFile(res, resolveInside(path.join(this.project.root, CACHE_DIR), decodeURIComponent(u.pathname.slice('/cache/'.length))), headers);
      this.json(res, 404, { ok: false, error: 'not found' }, headers);
    } catch (e) {
      this.json(res, 400, { ok: false, error: (e as Error).message }, headers);
    }
  }

  /** 编辑器拖放上传：只能写到 assets/_inbox/ 下，写完由编辑器调用 asset.processInbox 入库 */
  private async handleUpload(req: http.IncomingMessage, res: http.ServerResponse, u: URL, headers: Record<string, string>): Promise<void> {
    const rel = (u.searchParams.get('path') ?? '').replace(/\\/g, '/');
    if (!rel.startsWith(INBOX + '/') || rel.split('/').some((x) => x === '..' || x === '')) { this.json(res, 400, { ok: false, error: '只能上传到 ' + INBOX + '/ 下' }, headers); return; }
    const abs = resolveInside(this.project.root, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    const tmp = abs + '.tmp-' + process.pid + '-' + Date.now();
    try {
      await pipeline(req, createWriteStream(tmp));
      await fs.rename(tmp, abs);
      this.json(res, 200, { ok: true, path: rel }, headers);
    } catch (e) {
      await fs.rm(tmp, { force: true });
      this.json(res, 500, { ok: false, error: (e as Error).message }, headers);
    }
  }

  private async serveFile(res: http.ServerResponse, abs: string, headers: Record<string, string>): Promise<void> {
    try {
      const st = await fs.stat(abs);
      if (!st.isFile()) throw new Error('not a file');
      res.writeHead(200, { ...headers, 'content-type': MIME[path.extname(abs).toLowerCase()] ?? 'application/octet-stream', 'content-length': String(st.size) });
      createReadStream(abs).pipe(res);
    } catch {
      this.json(res, 404, { ok: false, error: 'not found' }, headers);
    }
  }

  private json(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    res.writeHead(status, { ...headers, 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  }

  // ---------------- WS / JSON-RPC ----------------
  private onConnection(ws: WebSocket, role: ClientRole): void {
    const c: Client = { id: ++this.clientSeq, ws, role, name: role, lastActive: 0, visible: true, alive: true, lastPongAt: Date.now(), pending: new Map() };
    this.clients.add(c);
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    ws.on('pong', () => { c.alive = true; c.lastPongAt = Date.now(); });
    ws.on('message', (data) => { void this.onMessage(c, data.toString()); });
    ws.on('close', () => {
      this.clients.delete(c);
      for (const p of c.pending.values()) { clearTimeout(p.timer); p.reject(new CoreError('EDITOR_UNAVAILABLE', '编辑器页面已断开')); }
      if (c.role === 'editor' && this.running && !this.editors().length) this.running = null;
      this.armIdle();
    });
  }

  editors(): Client[] {
    return [...this.clients].filter((c) => c.role === 'editor').sort((a, b) => Number(b.visible) - Number(a.visible) || b.lastActive - a.lastActive);
  }

  private async onMessage(c: Client, text: string): Promise<void> {
    let msg: { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message: string; data?: { code?: string } } };
    try { msg = JSON.parse(text); } catch { return; }
    if (msg.method === undefined && msg.id !== undefined) {
      const p = c.pending.get(Number(msg.id));
      if (!p) return;
      c.pending.delete(Number(msg.id));
      clearTimeout(p.timer);
      if (msg.error) p.reject(new CoreError((msg.error.data?.code as never) ?? 'INTERNAL', msg.error.message));
      else p.resolve(msg.result);
      return;
    }
    if (!msg.method) return;
    const fn = this.methods[msg.method];
    if (msg.id === undefined) { if (fn) fn(msg.params ?? {}, c).catch(() => {}); return; }
    if (!fn) { this.send(c, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: '未知方法：' + msg.method } }); return; }
    try {
      const result = await fn(msg.params ?? {}, c);
      this.send(c, { jsonrpc: '2.0', id: msg.id, result: result ?? null });
    } catch (e) {
      const ce = toCoreError(e);
      this.send(c, { jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: ce.message, data: { code: ce.code, details: ce.details, hints: ce.hints } } });
    }
  }

  private send(c: Client, obj: unknown): void {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(obj));
  }

  broadcast(e: CoreEvent): void {
    const s = JSON.stringify({ jsonrpc: '2.0', method: 'event', params: e });
    for (const c of this.clients) if (c.ws.readyState === c.ws.OPEN) c.ws.send(s);
  }

  /** Core → 编辑器页面的请求（截图、运行、视图）。 */
  request(c: Client, method: string, params: unknown, timeoutMs = 15000): Promise<unknown> {
    const id = ++this.reqSeq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { c.pending.delete(id); reject(new CoreError('EDITOR_UNAVAILABLE', '编辑器页面没有响应（' + method + '）')); }, timeoutMs);
      c.pending.set(id, { resolve, reject, timer });
      this.send(c, { jsonrpc: '2.0', id, method, params });
    });
  }

  /** 在 Core 内部按名字调用一个 RPC 方法（组合流程用，例如 perf_profile 依次调用 run.start / run.control / run.perf） */
  invoke(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const fn = this.methods[method];
    if (!fn) return Promise.reject(new CoreError('NOT_FOUND', '未知方法：' + method));
    return fn(params, { role: 'core', pending: new Map() } as unknown as Client);
  }

  /** 独立运行时（run_start mode=window / browser）接管运行时由产品化模块设置：返回播放器连接，还没连上时返回 null */
  externalRunTarget: (() => Client | null) | null = null;

  /** 运行中的游戏所在的页面：独立运行时是播放器，否则是编辑器页面（run_input / run_eval / 状态快照 / 帧时间 / run_control 都发给它） */
  runTarget(): Client {
    if (this.externalRunTarget) {
      const c = this.externalRunTarget();
      if (!c) throw new CoreError('EDITOR_UNAVAILABLE', '独立运行时的播放器页面还没有连上 Core', [], ['mode=browser 时先打开 run_start 返回的 url', 'mode=window 的窗口可能被关掉了，重新 run_start']);
      return c;
    }
    return this.requireEditor();
  }

  /** 同 runTarget，取不到时返回 undefined（不抛错） */
  runTargetOrNull(): Client | undefined {
    try { return this.runTarget(); } catch { return undefined; }
  }

  requireEditor(): Client {
    const ed = this.editors()[0];
    if (!ed) throw new CoreError('EDITOR_UNAVAILABLE', '没有打开的编辑器页面，运行和截图需要编辑器', [], ['调用 project_open 拿到编辑器地址，并在预览面板中打开', '打开后再重试']);
    return ed;
  }

  /** 最近的日志（扩展模块用，例如工作流检查“运行 0 报错”） */
  recentLogs(): LogEntry[] { return this.logs; }

  pushLog(level: LogEntry['level'], msg: string, source: string, extra: Partial<LogEntry> = {}): LogEntry {
    const entry: LogEntry = { seq: ++this.logSeq, level, msg: msg.slice(0, 4000), at: new Date().toISOString(), source, ...extra };
    this.logs.push(entry);
    if (this.logs.length > 1000) this.logs.splice(0, this.logs.length - 1000);
    // 脚本和构建日志推给编辑器页面（日志面板显示“文件:行”）
    if (source === 'script' || source === 'build') this.broadcast({ type: 'log', entry });
    return entry;
  }

  async saveScreenshot(dataUrl: string): Promise<string> {
    const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(dataUrl);
    if (!m) throw new CoreError('INTERNAL', '截图数据格式错误');
    const rel = '.aige/screenshots/shot-' + new Date().toISOString().replace(/[:.]/g, '-') + '.' + (m[1] === 'png' ? 'png' : 'jpg');
    const abs = resolveInside(this.project.root, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, Buffer.from(m[2]!, 'base64'));
    return rel;
  }

  private async projectInfo() {
    const p = this.project;
    return {
      name: p.manifest.name, displayName: p.manifest.displayName ?? p.manifest.name, root: p.root,
      startScene: p.manifest.startScene, activeScene: p.activeScene, scenes: await p.listScenes(),
      url: this.url, engineVersion: ENGINE_VERSION, orientation: p.manifest.orientation ?? 'any',
    };
  }

  private buildMethods(): Record<string, Method> {
    const base = this.baseMethods();
    // 脚本闭环（docs/07 第 8 节）：新增 script.check / run.input / run.eval，并增强 run.start / run.observe / project.status / docs
    return { ...base, ...scriptHandlers(this, base), ...launcherHandlers(this, base) };
  }

  private baseMethods(): Record<string, Method> {
    const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : []);
    const p = this.project;
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    return {
      hello: async (params, c) => {
        c.role = (str(params.role) as ClientRole) ?? c.role;
        c.name = str(params.name) ?? c.role;
        c.lastActive = Number(params.activeAt) || 0; // 没有上报交互时间的页面（旧版本脚本）优先级最低
        if (typeof params.visible === 'boolean') c.visible = params.visible;
        return { project: await this.projectInfo(), running: this.running };
      },
      'project.info': async () => this.projectInfo(),
      'project.status': async () => {
        const st = await p.getScene();
        const problems = [...p.problems.values()];
        const editors = this.editors().length;
        const hints: string[] = [];
        if (problems.some((x) => x.kind === 'conflict')) hints.push('存在文件冲突：用 project_resolve_conflict 或在编辑器里选择保留哪一份');
        if (!editors) hints.push('编辑器页面没有打开。制作游戏时，除非用户要求无头运行，请主动在用户可见的预览区或浏览器打开 project_open 返回的 url，展示制作过程。');
        else if (this.editors().every(c => !c.visible)) hints.push('工程页面已连接但当前不可见。交付游戏前复用已有页面展示最新场景，避免重复开窗或反复抢焦点。');
        if (this.editors().some((c) => c.stats?.software)) hints.unshift('编辑器页面在用软件渲染（没有用到显卡，' + String(this.editors().find((c) => c.stats?.software)?.stats?.gpu ?? '') + '），阴影贴图已按后端能力降尺寸，编辑视图静止时不重画；用户可以在工具栏「视口 ▾ → 画质」里切换画质');
        if (st.doc.entities.length <= 3) hints.push('场景几乎是空的：用 scene_edit 摆放物体');
        hints.push('摆放后可用 run_start 运行，再用 run_observe 截图检查');
        const lane = await tablesStatus(p);
        hints.unshift(...lane.hints);
        return {
          project: await this.projectInfo(),
          activeScene: { path: st.rel, entities: st.doc.entities.length, dirty: st.dirty },
          workflow: lane.workflow, tables: lane.tables, prefabs: lane.prefabs,
          assets: { total: p.assets.index.size, warnings: p.assets.warnings.slice(-10) },
          problems, editors, running: this.running,
          editorPages: this.editors().map((c) => ({ name: c.name, visible: c.visible, stats: c.stats ?? null, lastPongAt: c.lastPongAt })),
          history: p.history.list(5),
          hints,
        };
      },
      'project.resolveConflict': async (params) => {
        const keep = params.keep === 'memory' ? 'memory' : params.keep === 'disk' ? 'disk' : null;
        if (!keep) throw new CoreError('VALIDATION_FAILED', 'keep 必须是 disk 或 memory');
        await p.resolveConflict(String(params.scene ?? p.activeScene), keep);
        return { resolved: true };
      },
      'scene.get': async (params) => {
        const st = await p.getScene(str(params.scene));
        // 编辑器拿到的是展开了预制体实例的场景（存储不展开）
        return { scene: st.rel, doc: p.docView ? p.docView(st.rel, st.doc) : st.doc };
      },
      'scene.setActive': async (params) => {
        await p.setActiveScene(String(params.scene));
        return { activeScene: p.activeScene };
      },
      'scene.query': async (params) => {
        const st = await p.getScene(str(params.scene));
        // expandPrefabs=true：按展开后的实体查询（预制体实例的子实体也能查到，组件是覆盖后的值）
        const doc = params.expandPrefabs === true && p.docView ? p.docView(st.rel, st.doc) : st.doc;
        return { scene: st.rel, ...queryScene(doc, params as SceneQuery) };
      },
      'scene.edit': async (params, c) => {
        const source: TxnSource = c.role === 'mcp' ? 'ai' : params.source === 'ai' ? 'ai' : 'user';
        const label = str(params.label) ?? '编辑场景';
        const r = await p.edit(str(params.scene), params.ops as EditOp[], label, source);
        // 运行中的是场景副本：改动要重新 run_start 才会出现在运行画面里
        return { scene: str(params.scene) ?? p.activeScene, ...r, running: !!this.running };
      },
      'history.list': async (params) => ({ items: p.history.list(Number(params.limit) || 50) }),
      'history.undo': async (params) => ({ undone: (await p.undo(str(params.txn))).map((t) => ({ id: t.id, label: t.label })) }),
      'history.redo': async (params) => ({ redone: (await p.redo(str(params.txn))).map((t) => ({ id: t.id, label: t.label })) }),
      'file.flush': async () => { await p.flush(); return { flushed: true }; },
      'docs.components': async () => ({ markdown: describeComponents() }),
      'docs.materials': async () => ({ markdown: describeMaterials() }),
      'asset.list': async (params) => p.assets.list({ type: str(params.type) as AssetType | undefined, query: str(params.query), dir: str(params.dir), limit: Number(params.limit) || undefined, cursor: str(params.cursor) }),
      'asset.folders': async () => ({ folders: await p.assets.folders() }),
      'asset.mkdir': async (params, c) => p.mkdir(String(params.path ?? ''), c.role === 'mcp' ? 'ai' : 'user'),
      'asset.move': async (params, c) => p.moveItems(strList(params.items), String(params.to ?? ''), c.role === 'mcp' ? 'ai' : 'user'),
      'asset.rename': async (params, c) => p.renameItem(String(params.item ?? ''), String(params.name ?? ''), c.role === 'mcp' ? 'ai' : 'user'),
      'asset.delete': async (params, c) => p.deleteItems(strList(params.items), params.confirm === true, params.dryRun === true, c.role === 'mcp' ? 'ai' : 'user'),
      'asset.reveal': async (params, c) => {
        // 只给编辑器页面用：在系统文件管理器里显示（本机进程，路径限制在项目内）
        if (c.role !== 'editor') throw new CoreError('VALIDATION_FAILED', '只有编辑器页面可以调用');
        const { path: rel, dir } = await p.resolveItem(String(params.item ?? ''));
        const abs = path.join(p.root, rel);
        const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', dir ? [abs] : ['/select,', abs]] : process.platform === 'darwin' ? ['open', dir ? [abs] : ['-R', abs]] : ['xdg-open', [dir ? abs : path.dirname(abs)]];
        spawn(cmd as string, args as string[], { detached: true, stdio: 'ignore' }).unref();
        return { revealed: rel };
      },
      'asset.info': async (params) => {
        const rec = p.assets.get(String(params.guid ?? params.path ?? ''));
        const usedBy = await p.referencesOf(rec.guid);
        const materials = rec.type === 'texture' ? await p.materialsUsing(rec.guid) : [];
        // 模型的材质槽要靠编辑器页面解析模型才能拿到；没有打开编辑器时不返回
        let slots: unknown = undefined;
        if (rec.type === 'model' && params.slots !== false) {
          const ed = this.editors()[0];
          slots = ed ? await this.request(ed, 'ui.modelInfo', { guid: rec.guid }, 20000).catch((e) => ({ error: (e as Error).message })) : { error: '编辑器页面没有打开，无法解析模型的材质槽' };
        }
        return { ...rec, url: '/project/' + rec.path, usedBy, usedByMaterials: materials, ...(slots ? { model: slots } : {}) };
      },
      'asset.processInbox': async (params) => {
        const r = await p.assets.processInbox(str(params.folder), undefined, str(params.targetDir));
        return { imported: r.imported, skipped: r.skipped, ...(r.extImported.length ? { extImported: r.extImported } : {}), warnings: p.assets.warnings.splice(0) };
      },
      'asset.import': async (params) => {
        const files = Array.isArray(params.paths) ? params.paths.map(String) : [];
        if (!files.length) throw new CoreError('VALIDATION_FAILED', 'paths 不能为空');
        const r = await p.assets.importLocal(files, (params.source as Record<string, string>) ?? undefined, str(params.dir));
        return { imported: r.imported, skipped: r.skipped, ...(r.extImported.length ? { extImported: r.extImported } : {}), warnings: p.assets.warnings.splice(0) };
      },
      'asset.createMaterial': async (params, c) => p.createMaterial(String(params.name ?? 'NewMaterial'), params.material as Record<string, unknown> | undefined, c.role === 'mcp' ? 'ai' : 'user', str(params.dir)),
      'asset.editMaterial': async (params, c) => p.editMaterial(String(params.guid), (params.set as Record<string, unknown>) ?? {}, (params.unset as string[]) ?? [], str(params.label), c.role === 'mcp' ? 'ai' : 'user'),
      'asset.updateMeta': async (params, c) => p.updateMeta(String(params.guid), (params.set as Record<string, unknown>) ?? {}, c.role === 'mcp' ? 'ai' : 'user'),
      'asset.readMaterial': async (params) => { const r = await p.assets.readMaterial(String(params.guid)); return { asset: r.rec, doc: r.doc }; },
      'run.start': async (params) => {
        const ed = this.requireEditor();
        const scene = str(params.scene) ?? p.activeScene;
        await p.getScene(scene);
        const r = await this.request(ed, 'ui.run', { action: 'start', scene, seed: params.seed ?? 1, timeScale: params.timeScale ?? 1, paused: params.paused === true });
        this.running = { scene, since: new Date().toISOString() };
        this.pushLog('info', '运行开始：' + scene, 'core');
        return { running: true, scene, editor: ed.name, ...(r as object) };
      },
      'run.stop': async (_params, c) => {
        // 同 run.start：编辑器页面的 ■ 走 Core 时，把 ui.run 发回它自己
        const ed = c.role === 'editor' ? c : this.editors()[0];
        if (ed) await this.request(ed, 'ui.run', { action: 'stop' });
        this.running = null;
        this.pushLog('info', '运行停止', 'core');
        return { running: false };
      },
      'run.observe': async (params) => {
        const out: Record<string, unknown> = { running: this.running };
        if (params.screenshot) {
          const ed = this.requireEditor();
          const shot = (await this.request(ed, 'ui.screenshot', { maxSize: Number(params.maxSize) || 1280 })) as { dataUrl: string; width: number; height: number; view: string };
          out.screenshot = { path: await this.saveScreenshot(shot.dataUrl), width: shot.width, height: shot.height, view: shot.view, dataUrl: shot.dataUrl };
        }
        if (params.state) {
          const ed = this.requireEditor();
          out.state = await this.request(ed, 'ui.state', params.state);
        }
        const since = Number(params.logsSince) || 0;
        const logs = this.logs.filter((l) => l.seq > since);
        out.logs = logs.slice(-(Number(params.logLimit) || 100));
        out.logCursor = this.logSeq;
        out.errors = logs.filter((l) => l.level === 'error').length;
        // 运行时帧时间（docs/05 第 9 节）：编辑器页面在运行时才有；取不到时不返回这个字段
        const fed = this.running ? this.runTargetOrNull() : undefined;
        if (fed) out.frameTime = await this.request(fed, 'ui.perf', { brief: true }, 3000).catch(() => undefined);
        return out;
      },
      'editor.view': async (params) => {
        const ed = this.requireEditor();
        const r = (await this.request(ed, 'ui.view', params)) as { screenshot?: { dataUrl: string; width: number; height: number; view: string } };
        if (r?.screenshot) (r.screenshot as Record<string, unknown>).path = await this.saveScreenshot(r.screenshot.dataUrl);
        return r;
      },
      'editor.stats': async (params, c) => {
        c.stats = { ...params, at: new Date().toISOString() };
        // 页面自己停了运行（含断线重连后 stopPlay），Core 却还记着 running：按页面上上报的状态自愈。
        // 独立运行时运行目标在播放器上，编辑器页面的 playing=false 是正常的，不能清。
        if (params.playing === false && this.running && !this.externalRunTarget) {
          this.running = null;
          this.pushLog('info', '编辑器页面已停止运行，Core 运行状态同步清除', 'core');
        }
        return null;
      },
      'editor.active': async (params, c) => {
        c.lastActive = Number(params.activeAt) || Date.now();
        if (typeof params.visible === 'boolean') c.visible = params.visible;
        return null;
      },
      'runtime.log': async (params) => {
        const level = (['log', 'info', 'warn', 'error'] as const).find((x) => x === params.level) ?? 'log';
        this.pushLog(level, String(params.msg ?? ''), String(params.source ?? 'runtime'));
        return null;
      },
      'runtime.status': async (params) => {
        this.running = params.running ? { scene: String(params.scene ?? p.activeScene), since: new Date().toISOString() } : null;
        return null;
      },
      'core.restart': async () => {
        if (!this.onRestart) throw new CoreError('VALIDATION_FAILED', '当前宿主需要由启动器重启');
        await p.flush();
        const restart = this.onRestart;
        this.onRestart = null;
        this.onStop = restart;
        setTimeout(() => { void this.stop('restart'); }, 50);
        return { restarting: true };
      },
      'core.shutdown': async (params) => {
        const reason: CoreExitReason = params.reason === 'restart' ? 'restart' : params.reason === 'idle' ? 'idle' : 'stopped';
        setTimeout(() => { void this.stop(reason); }, 50);
        return { stopping: true, reason };
      },
      ...tablesHandlers(this),
      ...jobHandlers(this),
      ...worldHandlers(this),
      ...renderHandlers({ editor: () => this.runTarget(), request: (c, m, prm, t) => this.request(c as Client, m, prm, t), running: () => this.running }),
      ...simHandlers(this),
      ...perfHandlers(this),
      ...editorExtHandlers(this),
      ...uiHandlers(this),
      ...twoDHandlers(this),
      ...shareHandlers(this),
    };
  }
}

export { atomicWrite };