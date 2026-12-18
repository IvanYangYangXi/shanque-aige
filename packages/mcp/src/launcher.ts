// 山雀启动器（docs/02 第 2.1 节）：固定端口（默认 127.0.0.1:7210）的小 HTTP 服务，不用终端就能启动 / 停止项目的 Core。
// - 页面 /：最近项目、后台是否在运行、启动并打开编辑器、停止后台、按路径打开项目文件夹；
// - API：GET /api/ping（不要 token）、GET /api/projects、GET /api/status?project=、POST /api/start|stop|restart {project}；
// - 安全：只监听 127.0.0.1；Host 必须是 127.0.0.1/localhost:端口（防 DNS 重绑定）；带 Origin 的请求只接受本机来源，
//   CORS 也只对本机来源开放（编辑器页面在 127.0.0.1:<Core 端口>，跨端口调用）；/api/*（除 ping）要带 launcher.json 里的 token。
// - 托管：每个 aige mcp 进程启动时尝试占用端口，第一个成功的托管，其他的每 5 秒重试一次（托管者退出后接手）；
//   也可以单独运行 aige launcher；桌面版主进程拉起一个 aige launcher --standby。
import http from 'node:http';
import { existsSync, promises as fs, realpathSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { engineFingerprint, addRecentProject, CoreError, isLocalOrigin, LAUNCHER_NAME, launcherUrl, loadLauncherConfig, pidAlive, probeSession, projectDisplayName, readLastExit, readRecentProjects, readSession, writeLastExit, type LauncherConfig } from '@aige/editor-core';
import { Hub, cliFor, projectLock, requiredVersion } from './hub';
import { CoreClient, ensureCoreSession, verifyEngine } from './core-client';
import { OnlineEngines } from './hub-online';
import { ProjectHistory } from './hub-history';
import { publishWorkshop } from './workshop-publish';
import { launcherPage } from './launcher-page';

export type LauncherHost = 'mcp' | 'cli' | 'desktop';
export interface LauncherOptions {
  /** 拉起 Core 用的 aige.mjs */
  cliPath: string;
  host: LauncherHost;
  version: string;
  /** 不传用 launcher.json / AIGE_LAUNCHER_PORT */
  port?: number;
  log?: (msg: string) => void;
}
export interface LauncherPing { hub?:boolean; name: string; pid: number; host: LauncherHost; version: string; port: number }
export type HostResult = 'hosting' | 'other-launcher' | 'port-busy';

/** 端口上是不是山雀启动器（是的话返回它的信息） */
export async function pingLauncher(port: number, timeoutMs = 800): Promise<LauncherPing | null> {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    const r = await fetch('http://127.0.0.1:' + port + '/api/ping', { signal: ctl.signal });
    clearTimeout(t);
    const j = (await r.json()) as LauncherPing;
    return j?.name === LAUNCHER_NAME ? j : null;
  } catch { return null; }
}

interface ProjectState { path: string; name: string; openedAt?: string; exists: boolean; running: boolean; pid: number | null; url: string | null; lastExit: string | null }

async function projectState(dir: string, name?: string, openedAt?: string): Promise<ProjectState> {
  const root = path.resolve(dir);
  const exists = existsSync(path.join(root, 'project.json'));
  const s = exists ? await readSession(root) : null;
  const running = !!s && (await probeSession(s, 1000));
  return { path: root, name: name ?? (exists ? projectDisplayName(root) : path.basename(root)), openedAt, exists, running, pid: running ? s!.pid : null, url: running ? s!.url : null, lastExit: running ? null : readLastExit(root)?.reason ?? null };
}

/** 停止项目的 Core：先请它自己退出（页面会收到原因），10 秒内没退出就结束进程。返回是否真的停了一个 Core。 */
export async function stopCore(projectDir: string, reason: 'stopped' | 'restart' = 'stopped'): Promise<boolean> {
  const root = path.resolve(projectDir);
  const s = await readSession(root);
  if (!s || !pidAlive(s.pid)) return false;
  try {
    const c = await CoreClient.connect(s);
    await c.call('core.shutdown', { reason }, 5000).catch(() => {});
    c.close();
  } catch { /* 连不上：下面直接结束进程 */ }
  const deadline = Date.now() + 10000;
  while (pidAlive(s.pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 150));
  if (pidAlive(s.pid)) {
    try { process.kill(s.pid); } catch { /* 已退出 */ }
    writeLastExit(root, reason, s.pid);
  }
  return true;
}

class HttpError extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message); } }

export class Launcher {
  private server: http.Server | null = null;
  private busy = new Map<string, Promise<unknown>>();
  readonly cfg: LauncherConfig;
  readonly port: number;
  hosting = false;

  readonly hub:Hub;
  private online:OnlineEngines;
  private history:ProjectHistory;
  constructor(readonly o: LauncherOptions) {
    this.hub=new Hub(process.env.AIGE_HOME || path.resolve(path.dirname(o.cliPath),'../../..'),o.version);
    this.online=new OnlineEngines(this.hub);
    this.history=new ProjectHistory(this.hub);
    this.cfg = loadLauncherConfig();
    this.port = o.port ?? this.cfg.port;
  }

  get url(): string { return launcherUrl(this.port); }

  /** 尝试占用端口。端口被另一个山雀启动器占用返回 other-launcher，被别的程序占用返回 port-busy。 */
  async tryHost(): Promise<HostResult> {
    if (this.hosting) return 'hosting';
    const srv = http.createServer((req, res) => { void this.handle(req, res); });
    srv.keepAliveTimeout = 2000;
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      srv.once('error', (e) => resolve(e as NodeJS.ErrnoException));
      srv.listen({ port: this.port, host: '127.0.0.1', exclusive: true }, () => resolve(null));
    });
    if (err) {
      srv.close();
      if (err.code !== 'EADDRINUSE' && err.code !== 'EACCES') this.o.log?.('启动器监听失败：' + err.message);
      return (await pingLauncher(this.port)) ? 'other-launcher' : 'port-busy';
    }
    srv.unref(); // 托管它的进程（aige mcp）该退出时不因为启动器而留着
    this.server = srv;
    this.hosting = true;
    this.o.log?.('启动器已启动：' + this.url + '（' + this.o.host + ' pid ' + process.pid + '）');
    return 'hosting';
  }

  close(): void {
    if (!this.server) return;
    this.server.closeAllConnections?.();
    this.server.close();
    this.server = null;
    this.hosting = false;
  }

  // ---------------- HTTP ----------------
  private send(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string>): void {
    res.writeHead(status, { ...headers, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const u = new URL(req.url ?? '/', 'http://x');
    const headers: Record<string, string> = {};
    try {
      // 防 DNS 重绑定：Host 必须是本机地址加启动器端口
      const host = String(req.headers.host ?? '');
      if (host !== '127.0.0.1:' + this.port && host !== 'localhost:' + this.port) throw new HttpError(403, 'FORBIDDEN', 'Host 不允许：' + host);
      const origin = req.headers.origin;
      if (origin !== undefined) {
        if (!isLocalOrigin(String(origin))) throw new HttpError(403, 'FORBIDDEN', '来源不允许：' + origin + '（启动器只接受本机页面调用）');
        Object.assign(headers, { 'access-control-allow-origin': String(origin), vary: 'Origin', 'access-control-allow-headers': 'content-type, x-aige-launcher-token', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-max-age': '600' });
      }
      if (req.method === 'OPTIONS') { res.writeHead(204, headers); res.end(); return; }
      if (u.pathname === '/shanque.png') {
        const icon=path.join(this.hub.home,'packages/editor-ui/dist/shanque.png');
        if(!existsSync(icon)){res.writeHead(204);res.end();return;}
        const bytes=readFileSync(icon);
        res.writeHead(200,{'content-type':'image/png','cache-control':'no-cache'});res.end(bytes);return;
      }
      if (u.pathname === '/favicon.ico' || u.pathname === '/shanque-128.png') {
        const icon = path.resolve(path.dirname(this.o.cliPath), '../../editor-ui/dist/shanque-128.png');
        const png = await fs.readFile(icon).catch(() => null);
        if (!png) { res.writeHead(404, headers); res.end(); return; }
        res.writeHead(200, { ...headers, 'content-type': 'image/png' });
        res.end(png);
        return;
      }
      if (u.pathname === '/api/ping') { this.send(res, 200, { hub:true, name: LAUNCHER_NAME, pid: process.pid, host: this.o.host, version: this.o.version, port: this.port } satisfies LauncherPing, headers); return; }
      if (u.pathname === '/' || u.pathname === '/index.html') {
        if (req.method !== 'GET') throw new HttpError(405, 'VALIDATION_FAILED', '只支持 GET');
        res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(launcherPage({ token: this.cfg.token, version: this.o.version, host: this.o.host, project: u.searchParams.get('project') ?? '' }));
        return;
      }
      if (!u.pathname.startsWith('/api/')) throw new HttpError(404, 'NOT_FOUND', '没有这个地址');
      if (req.headers['x-aige-launcher-token'] !== this.cfg.token) throw new HttpError(401, 'UNAUTHORIZED', '需要启动器 token（请求头 x-aige-launcher-token）');
      const body = req.method === 'POST' ? await readJson(req) : {};
      const project = (): string => {
        const p = String(body.project ?? u.searchParams.get('project') ?? '').trim().replace(/^"(.*)"$/, '$1');
        if (!p || !path.isAbsolute(p)) throw new HttpError(400, 'VALIDATION_FAILED', 'project 必须是项目目录的绝对路径');
        const root = existsSync(p) ? realpathSync(p) : path.resolve(p);
        if (!existsSync(path.join(root, 'project.json')) && !(['/api/hub/history','/api/hub/restore'].includes(u.pathname) && this.hub.projects().includes(root))) throw new HttpError(404, 'NOT_FOUND', '不是山雀项目（目录里没有 project.json）：' + root);
        return root;
      };
      if (u.pathname.startsWith('/api/hub/') && origin && origin!=='http://'+host)
        throw new HttpError(403,'FORBIDDEN','请在本机 Hub 中管理引擎');
      if(u.pathname==='/api/hub/workshop' && origin!=='http://'+host)throw new HttpError(403,'FORBIDDEN','请从 Hub 页面发布');
      const r = await this.route(req.method ?? 'GET', u.pathname, project,body,u);
      this.send(res, 200, { ok: true, ...r }, headers);
    } catch (e) {
      if (e instanceof CoreError) { this.send(res, e.code === 'NOT_FOUND' ? 404 : e.code === 'VALIDATION_FAILED' ? 400 : 503, { ok: false, error: { code: e.code, message: e.message, hints: e.hints } }, headers); return; }
      const he = e instanceof HttpError ? e : new HttpError(500, 'INTERNAL', (e as Error)?.message ?? String(e));
      this.send(res, he.status, { ok: false, error: { code: he.code, message: he.message } }, headers);
    }
  }

  private async route(method: string, p: string, project: () => string, body:Record<string,unknown>, u:URL): Promise<Record<string, unknown>> {
    const hub=this.hub;
    const source=()=> {
      const kind=body.source??u.searchParams.get('source')??'git';
      if(kind!=='git' && kind!=='zip') throw new HttpError(400,'VALIDATION_FAILED','请选择 Git 源码或预编译 ZIP');
      return kind as 'git'|'zip';
    };
    if(method==='POST' && p==='/api/hub/workshop')return publishWorkshop(body);
    if(method==='GET' && p==='/api/hub/online') return {versions:await this.online.catalog(source())};
    if(method==='GET' && p==='/api/hub/progress') return {progress:this.online.progress};
    if(method==='GET' && p==='/api/hub/history') return {snapshots:await this.history.list(project())};
    if(method==='GET' && p==='/api/hub/state'){
      const roots=new Set([...hub.projects(),...readRecentProjects().map(r=>r.path)]);
      if(u.searchParams.has('project') && !roots.has(u.searchParams.get('project')!)) roots.add(project());
      const projects=await Promise.all([...roots].map(async root=>{
        const state=await projectState(root);
        try{
          const lock=projectLock(root);
          return {...state,lock,range:requiredVersion(root)};
        }catch(e){return {...state,error:(e as Error).message};}
      }));
      return {engines:hub.engines(),projects};
    }
    if(method==='POST' && p.startsWith('/api/hub/')){
      const build=String(body.build??'');
      if(p==='/api/hub/install') return {engine:await this.online.install(String(body.ref),String(body.commit??''),source())};
      if(p==='/api/hub/backup' || p==='/api/hub/upgrade' || p==='/api/hub/restore'){
        const dir=project();
        const mode=p==='/api/hub/backup'?'manual':p==='/api/hub/upgrade'?'upgrade':'restore';
        if(mode!=='manual' && body.confirm!==true) throw new HttpError(400,'VALIDATION_FAILED','请先确认工程变更');
        if(mode==='upgrade' && !build) throw new HttpError(400,'VALIDATION_FAILED','请选择目标版本');
        return this.exclusive(dir,async()=>{
          if(mode!=='restore') hub.track(dir);
          return this.history.operate(dir,mode,mode==='restore'?String(body.id):build);
        });
      }
      if(p==='/api/hub/register') return {engine:hub.register(String(body.home??''),String(body.name??''))};
      if(p==='/api/hub/default'){hub.prefer(build);return {};}
      if(p==='/api/hub/remove'){hub.remove(build);return {};}
      if(p==='/api/hub/add'){hub.track(project());return {};}
      if(p==='/api/hub/bind'){
        const dir=project();
        return this.exclusive(dir,async()=>{
          const live=await readSession(dir);
          if(live && await probeSession(live)) await verifyEngine(live,build);
          hub.bind(dir,build);hub.track(dir);return {};
        });
      }
    }
    if (method === 'GET' && p === '/api/build') {
      if(u.searchParams.has('project')) return {build:hub.resolve(project()).build};
      const home=process.env.AIGE_HOME || path.resolve(path.dirname(this.o.cliPath),'../../..');
      return {build:engineFingerprint(path.join(home,'packages/editor-ui/dist'))};
    }
    if (method === 'GET' && p === '/api/projects') {
      const list = readRecentProjects();
      return { projects: await Promise.all(list.map((r) => projectState(r.path, r.name, r.openedAt))), launcher: { pid: process.pid, host: this.o.host, port: this.port } };
    }
    if (method === 'GET' && p === '/api/status') return { project: await projectState(project()) };
    if (method !== 'POST') throw new HttpError(405, 'VALIDATION_FAILED', '请用 POST');
    const root = project();
    const selected=()=>{
      const engine=hub.resolve(root);
      return {cliPath:cliFor(engine.home),hosted:true,engineHome:engine.home,expectedBuild:engine.build};
    };
    if (p === '/api/start') return this.exclusive(root, async () => {
      const { session, reused } = await ensureCoreSession(root, selected());
      addRecentProject(root);
      this.o.log?.((reused ? '复用' : '启动') + ' Core：' + root + '（pid ' + session.pid + '）');
      return { project: root, url: session.url, pid: session.pid, reused };
    });
    if (p === '/api/stop') return this.exclusive(root, async () => {
      const stopped = await stopCore(root, 'stopped');
      this.o.log?.('停止 Core：' + root + (stopped ? '' : '（本来就没在运行）'));
      return { project: root, stopped };
    });
    if (p === '/api/restart') return this.exclusive(root, async () => {
      const options=selected();
      const live=await readSession(root);
      if(live && await probeSession(live)) await verifyEngine(live,options.expectedBuild);
      await stopCore(root, 'restart');
      const { session } = await ensureCoreSession(root, options);
      this.o.log?.('重启 Core：' + root + '（pid ' + session.pid + '）');
      return { project: root, url: session.url, pid: session.pid, reused: false };
    });
    throw new HttpError(404, 'NOT_FOUND', '没有这个接口：' + p);
  }

  /** 同一个项目的启动 / 停止串行执行（连点两次不会拉起两个 Core） */
  private async exclusive<T>(root: string, fn: () => Promise<T>): Promise<T> {
    const key = process.platform === 'win32' ? root.toLowerCase() : root;
    const prev = this.busy.get(key) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.busy.set(key, next);
    try { return await next; } finally { if (this.busy.get(key) === next) this.busy.delete(key); }
  }
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 65536) throw new HttpError(413, 'VALIDATION_FAILED', '请求太大');
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try { const o = JSON.parse(text); return o && typeof o === 'object' ? o as Record<string, unknown> : {}; } catch { throw new HttpError(400, 'VALIDATION_FAILED', '请求体不是 JSON'); }
}

/**
 * 托管启动器：立即尝试一次，没占到端口就每 retryMs 重试（托管者退出后接手）。
 * 返回句柄；stop() 停止重试并关闭（如果正在托管）。
 */
export function hostLauncher(o: LauncherOptions, retryMs = 5000): { launcher: Launcher; first: Promise<HostResult>; stop: () => void } {
  const launcher = new Launcher(o);
  let warned = false;
  const attempt = async (): Promise<HostResult> => {
    const r = await launcher.tryHost().catch(() => 'port-busy' as HostResult);
    if (r === 'port-busy' && !warned) { warned = true; o.log?.('启动器端口 ' + launcher.port + ' 被别的程序占用：改 ' + path.join('~', '.aige', 'launcher.json') + ' 的 port，或设置 AIGE_LAUNCHER_PORT'); }
    return r;
  };
  const first = attempt();
  const timer = setInterval(() => { if (!launcher.hosting) void attempt(); }, retryMs);
  timer.unref();
  return { launcher, first, stop: () => { clearInterval(timer); launcher.close(); } };
}
