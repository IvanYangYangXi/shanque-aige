// 联机服务器的 HTTP 部分（docs/15 第 5 节）：一个端口同时提供
// - 网页静态文件（Web 构建目录：index.html、player.js、game.json、project/…）；
// - WebSocket：/net/ws（首选，permessage-deflate 压缩）；
// - HTTP 降级通道（托管环境不支持 WebSocket 时）：POST /net/open 建立连接 → GET /net/sse（服务器推送，SSE）或 GET /net/poll（长轮询）收消息 → POST /net/send 发消息；
// - GET /net/info：服务器信息（对局数、设置）。
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { promises as fs, createReadStream } from 'node:fs';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { NET_PROTOCOL, type ClientMsg, type NetSettings, type ServerMsg } from '@aige/core';
import { tableStore } from '@aige/tables';
import { loadGame, type GameSpec } from './game';
import type { LogFn } from './host';
import { Lobby } from './lobby';
import type { Conn, Match } from './match';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream', '.ktx2': 'image/ktx2',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.txt': 'text/plain; charset=utf-8',
};

export interface NetServerOptions {
  /** Web 构建目录（含 game.json） */
  dir: string;
  port?: number;
  host?: string;
  /** 覆盖 game.json 的联机设置（测试用，例如缩短重连时限） */
  overrides?: NetSettings;
  /** 关掉 WebSocket（测试降级通道用） */
  noWebSocket?: boolean;
  log?: LogFn;
  /** 推进间隔（毫秒，默认 4） */
  tickMs?: number;
  /** 已经读好的游戏（不传就读 dir/game.json） */
  game?: GameSpec;
}

export interface NetServerHandle {
  url: string;
  port: number;
  lobby: Lobby;
  server: Server;
  close(): Promise<void>;
}

const LONG_POLL_MS = 20000;

/** HTTP 降级通道的连接：消息排队，SSE 流或长轮询取走 */
class HttpConn implements Conn {
  transport: 'sse' | 'poll' = 'poll';
  bytesOut = 0;
  queue: string[] = [];
  sse: ServerResponse | null = null;
  poll: ServerResponse | null = null;
  pollTimer: NodeJS.Timeout | null = null;
  lastSeen = Date.now();
  closed = false;
  match: Match | null = null;
  constructor(readonly sid: string, private onClose: (c: HttpConn) => void) {}
  send(msg: ServerMsg): void {
    if (this.closed) return;
    const s = JSON.stringify(msg);
    this.bytesOut += s.length;
    if (this.sse) { this.sse.write('data: ' + s + '\n\n'); return; }
    this.queue.push(s);
    if (this.queue.length > 600) this.queue.splice(0, this.queue.length - 600);
    this.flushPoll();
  }
  flushPoll(): void {
    if (!this.poll || !this.queue.length) return;
    const res = this.poll;
    this.poll = null;
    if (this.pollTimer) { clearTimeout(this.pollTimer); this.pollTimer = null; }
    const body = '[' + this.queue.splice(0).join(',') + ']';
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body);
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    try { this.sse?.end(); } catch { /* 已断开 */ }
    if (this.poll) { try { this.poll.writeHead(410).end(); } catch { /* 已断开 */ } this.poll = null; }
    this.onClose(this);
  }
}

class WsConn implements Conn {
  readonly transport = 'ws' as const;
  bytesOut = 0;
  match: Match | null = null;
  constructor(readonly ws: WebSocket) {}
  send(msg: ServerMsg): void {
    if (this.ws.readyState !== 1) return;
    const s = JSON.stringify(msg);
    this.bytesOut += s.length;
    this.ws.send(s);
  }
  close(reason?: string): void { try { this.ws.close(4000, reason?.slice(0, 100)); } catch { /* 已断开 */ } }
}

async function readBody(req: IncomingMessage, limit = 256 * 1024): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) { size += (c as Buffer).length; if (size > limit) throw new Error('请求太大'); chunks.push(c as Buffer); }
  return Buffer.concat(chunks).toString('utf8');
}

function json(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** 启动联机服务器 */
export async function startNetServer(o: NetServerOptions): Promise<NetServerHandle> {
  const log: LogFn = o.log ?? ((l, m) => (l === 'error' ? console.error : console.log)('[aige-net] ' + m));
  const dir = path.resolve(o.dir);
  const game = o.game ?? (await loadGame(dir, o.overrides));
  if (game.tables) tableStore().replace(game.tables as never);
  const lobby = new Lobby(game, { log });
  const httpConns = new Map<string, HttpConn>();
  let sidSeq = 0;

  const dropHttp = (c: HttpConn) => { httpConns.delete(c.sid); c.match?.lost(c); };

  const handleHello = async (conn: Conn & { match: Match | null }, msg: ClientMsg): Promise<boolean> => {
    if (msg.t !== 'hello') { conn.send({ t: 'error', code: 'NO_HELLO', message: '先发 hello' }); return false; }
    if (msg.protocol !== NET_PROTOCOL) { conn.send({ t: 'error', code: 'BAD_PROTOCOL', message: '客户端和服务器版本不一致，请刷新页面' }); return false; }
    const r = await lobby.hello(conn, msg);
    if (!r.ok) { conn.send({ t: 'error', code: r.code, message: r.message }); return false; }
    conn.match = r.match;
    return true;
  };

  const serveFile = async (req: IncomingMessage, res: ServerResponse, pathname: string) => {
    let rel = decodeURIComponent(pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.resolve(dir, '.' + rel);
    if (!file.startsWith(dir + path.sep) && file !== dir) { res.writeHead(403).end(); return; }
    // 服务器自己的文件不对外提供
    const base = path.relative(dir, file).split(path.sep).join('/');
    if (base === 'server.mjs' || base === 'package.json' || base.startsWith('node_modules/')) { res.writeHead(404).end(); return; }
    const st = await fs.stat(file).catch(() => null);
    if (!st?.isFile()) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('没有这个文件：' + rel); return; }
    const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
    res.writeHead(200, { 'content-type': type, 'content-length': st.size, 'cache-control': /\.(html|json)$/.test(file) ? 'no-cache' : 'public, max-age=3600' });
    if (req.method === 'HEAD') { res.end(); return; }
    createReadStream(file).pipe(res);
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://x');
      const p = url.pathname;
      if (p === '/net/info') {
        json(res, 200, { name: game.name, displayName: game.displayName, protocol: NET_PROTOCOL, matches: lobby.matches.size, players: [...lobby.matches.values()].reduce((n, m) => n + m.slots.size, 0), settings: game.settings, transports: o.noWebSocket ? ['sse', 'poll'] : ['ws', 'sse', 'poll'] });
        return;
      }
      if (p === '/net/open' && req.method === 'POST') {
        const msg = JSON.parse(await readBody(req)) as ClientMsg;
        const c = new HttpConn('s' + (++sidSeq) + '_' + Math.random().toString(36).slice(2, 10), dropHttp);
        httpConns.set(c.sid, c);
        const ok = await handleHello(c, msg);
        if (!ok) { const body = c.queue.splice(0); httpConns.delete(c.sid); json(res, 200, { sid: null, msgs: body.map((x) => JSON.parse(x)) }); return; }
        json(res, 200, { sid: c.sid, msgs: [] });
        return;
      }
      if (p === '/net/sse') {
        const c = httpConns.get(url.searchParams.get('sid') ?? '');
        if (!c) { res.writeHead(410).end(); return; }
        c.transport = 'sse';
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        res.write(': aige\n\n');
        c.sse = res;
        for (const s of c.queue.splice(0)) res.write('data: ' + s + '\n\n');
        const hb = setInterval(() => { try { res.write(': hb\n\n'); } catch { /* 已断开 */ } }, 15000);
        req.on('close', () => { clearInterval(hb); if (c.sse === res) { c.sse = null; c.close(); } });
        return;
      }
      if (p === '/net/poll') {
        const c = httpConns.get(url.searchParams.get('sid') ?? '');
        if (!c) { res.writeHead(410).end(); return; }
        c.transport = 'poll';
        c.lastSeen = Date.now();
        if (c.poll) { c.poll.writeHead(200, { 'content-type': 'application/json' }).end('[]'); }
        c.poll = res;
        if (c.queue.length) { c.flushPoll(); return; }
        c.pollTimer = setTimeout(() => { if (c.poll === res) { c.poll = null; res.writeHead(200, { 'content-type': 'application/json' }).end('[]'); } }, LONG_POLL_MS);
        return;
      }
      if (p === '/net/send' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req)) as { sid: string; msgs: ClientMsg[] };
        const c = httpConns.get(body.sid);
        if (!c) { res.writeHead(410).end(); return; }
        c.lastSeen = Date.now();
        for (const m of Array.isArray(body.msgs) ? body.msgs : []) c.match?.onMessage(c, m);
        if (body.msgs?.some((m) => m.t === 'bye')) c.close();
        res.writeHead(204).end();
        return;
      }
      if (p.startsWith('/net/')) { res.writeHead(404).end(); return; }
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
      await serveFile(req, res, p);
    } catch (e) {
      try { json(res, 400, { error: (e as Error).message }); } catch { /* 已经开始响应 */ }
    }
  });

  // WebSocket（同一个端口）
  const wss = o.noWebSocket ? null : new WebSocketServer({ noServer: true, perMessageDeflate: { threshold: 256 }, maxPayload: 256 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const p = new URL(req.url ?? '/', 'http://x').pathname;
    if (!wss || p !== '/net/ws') { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const c = new WsConn(ws);
      let ready: Promise<boolean> | null = null;
      ws.on('message', async (data) => {
        let msg: ClientMsg;
        try { msg = JSON.parse(String(data)) as ClientMsg; } catch { return; }
        if (!ready) { ready = handleHello(c, msg); if (!(await ready)) ws.close(4001, 'hello 失败'); return; }
        if (!(await ready)) return;
        c.match?.onMessage(c, msg);
      });
      ws.on('close', () => { c.match?.lost(c); });
      ws.on('error', () => { /* close 会接着触发 */ });
    });
  });

  // HTTP 降级通道：长轮询 45 秒没来取消息算掉线
  const timer = setInterval(() => {
    lobby.tick();
    const now = Date.now();
    for (const c of [...httpConns.values()]) if (c.transport === 'poll' && !c.poll && now - c.lastSeen > 45000) c.close();
  }, o.tickMs ?? 4);

  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(o.port ?? 0, o.host ?? '0.0.0.0', () => resolve()); });
  const port = (server.address() as { port: number }).port;
  const url = 'http://127.0.0.1:' + port + '/';
  log('info', game.displayName + ' 联机服务器已启动：' + url + (o.noWebSocket ? '（WebSocket 已关闭）' : ''));
  return {
    url, port, lobby, server,
    close: async () => {
      clearInterval(timer);
      for (const c of [...httpConns.values()]) c.close();
      wss?.clients.forEach((ws) => ws.terminate());
      wss?.close();
      lobby.dispose();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
