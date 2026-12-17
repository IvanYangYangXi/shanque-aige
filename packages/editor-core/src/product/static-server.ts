// 静态文件服务（aige build web --serve、aige serve、编辑器“分享 → 本机试玩”）：默认只监听 127.0.0.1，用来本机试玩 Web 构建产物；
// 分享的“手机扫码试玩”显式传 host=0.0.0.0 才监听局域网。
import { createReadStream, promises as fs } from 'node:fs';
import http from 'node:http';
import { cloudLobby } from './cloud-lobby';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { openGameService, type Registration, type ScorePolicy } from '@aige/shanque-cloud/server';
import { parseSettings, endpointOf } from '@aige/shanque-cloud/config';
import path from 'node:path';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm', '.ktx2': 'image/ktx2', '.hdr': 'application/octet-stream', '.exr': 'application/octet-stream',
  '.mp3': 'audio/mpeg', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.map': 'application/json',
};

export interface StaticServer { url: string; port: number; close(): Promise<void> }

export async function serveStatic(dir: string, port = 0, host = '127.0.0.1'): Promise<StaticServer> {
  return start([dir],port,host);
}

export interface Hosting {
  dataDir?: string;
  origins?: Record<string,string[]>;
  validateScore?: ScorePolicy;
}
export async function serveCloud(dirs:string[], port=7390, host='127.0.0.1', opts:Hosting={}) {
  if(!dirs.length)throw new Error('请指定至少一个已启用山雀云的 Web 构建目录');
  return start(dirs,port,host,opts);
}

async function start(dirs:string[],port:number,host:string,opts?:Hosting) {
  const names = new Map<string,string>();
  const sites = new Map<string,string>(), games:Registration[]=[];
  let legacy=false;
  for (const dir of dirs) {
    const root = await fs.realpath(dir);
    const file = opts ? 'game.json' : 'game-services.json';
    const manifest = await fs.readFile(path.join(root,file),'utf8').then(s=>JSON.parse(s),()=>null);
    const cloud=manifest?.cloud;
    if (opts && !cloud) throw new Error('目录未启用山雀云：'+root);
    if (cloud) {
      const {gameId,features,emailOnly}=parseSettings(cloud,'');
      if (sites.has(gameId)) throw new Error('游戏 ID 重复：'+gameId);
      const origins=(opts?.origins?.[gameId]??[]).map(value=>{
        if(!endpointOf(value) || new URL(value).origin!==value)throw new Error('请只填写站点来源，不含路径');
        return value;
      });
      games.push({gameId,features,emailOnly,endpoint:'',origins,validateScore:opts?.validateScore});
      sites.set(gameId,root);
      names.set(gameId, String(manifest.displayName || manifest.name || gameId));
    } else {
      legacy=manifest?.accounts===true;
      sites.set('',root);
    }
  }
  const single=[...sites.values()][0];
  const id = opts ? 'shared' : createHash('sha256').update(single).digest('hex').slice(0,24);
  const dataDir=path.resolve(opts?.dataDir || process.env.AIGE_DATA_DIR || path.join(homedir(),'.aige','game-data',id));
  if(legacy||games.length)for (const root of sites.values()) {
    const relative=path.relative(root,dataDir);
    if (!(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))) throw new Error('存档目录必须放在站点外');
  }
  const service = (legacy||games.length) ? await openGameService(dataDir,legacy?undefined:games,process.env.AIGE_DATABASE_URL) : null;
  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url ?? '/', 'http://x');
      if (service && u.pathname.startsWith('/api/game/')) return await service.handle(req, res, u.pathname);
      let rel = decodeURIComponent(u.pathname), root=single;
      if(opts) {
        if(rel==='/'){
          res.writeHead(200,{'content-type':'text/html; charset=utf-8'});
          res.end(cloudLobby(names));
          return;
        }
        const match=/^\/g\/([\w-]+)(\/.*)$/.exec(rel);
        if (!match||!sites.has(match[1]))throw new Error('Unknown site');
        root=sites.get(match[1])!;rel=match[2];
      }
      if (rel.endsWith('/')) rel += 'index.html';
      const abs = await fs.realpath(path.resolve(root, '.' + rel));
      if (abs !== root && !abs.startsWith(root + path.sep)) { res.writeHead(403); res.end(); return; }
      const st = await fs.stat(abs);
      if (!st.isFile()) throw new Error('not a file');
      res.writeHead(200, { 'content-type': MIME[path.extname(abs).toLowerCase()] ?? 'application/octet-stream', 'content-length': String(st.size), 'cache-control': 'no-cache' });
      createReadStream(abs).pipe(res);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
    }
  });

  try { await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => resolve()); }); }
  catch (e) { await service?.close(); throw e; }
  const p = (server.address() as { port: number }).port;
  return { url: 'http://127.0.0.1:' + p + '/', port: p, gameIds: games.map(g=>g.gameId), close: async () => { await new Promise<void>(r=>server.close(()=>r())); await service?.close(); } };
}