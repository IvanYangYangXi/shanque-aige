// Optional, same-origin game services. No project code or game-specific schemas on the server.
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { openDatabase, type Store } from './database';
import { action, CloudError, type ScorePolicy } from './features';
import { parseSettings, type ClientConfig } from './config';
export type { ScorePolicy } from './features';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
// Validate both account creation and restored sessions at the game boundary.
export function validEmail(name: string) {
  const [local, domain, extra] = name.split('@');
  return extra === undefined && !!local && local.length <= 64 && name.length <= 254 &&
    /^[a-z0-9_+.-]+$/i.test(local) && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') &&
    !!domain && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain);
}
const lifetime = 30 * 86400;
type User = { id: string; name: string; guest: number };
const profile = ({ id, name, guest }: User) => ({ id, name, guest: !!guest });

export type Registration = ClientConfig & { origins?: string[]; validateScore?: ScorePolicy };
export async function openGameService(dir: string, games?: Registration[], connection?: string) {
  const db = await openDatabase(dir, connection);
  return createService(db, dir, games);
}

export function createService(db: Store, dir: string, games?: Registration[]) {
  const registry = new Map(games?.map(g => [g.gameId,g]));
  const legacy = { ...parseSettings({enabled:true},'default'), gameId:'' };
  if (games && registry.size !== games.length) throw new Error('山雀云游戏 ID 重复');
  const cookie = 'aige_play_' + digest(path.resolve(dir)).slice(0, 14);
  const limits = new Map<string, { until: number; count: number }>();
  let deriving = 0;
  async function handle(req: IncomingMessage, res: ServerResponse, pathname: string) {
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    const fail = (status: number, error: string) => send(status, { error });
    try {
      const path = pathname.slice('/api/game/'.length);
      const game = games ? registry.get(path.split('/')[0]) : legacy as Registration;
      if (!game) return fail(404,'游戏未在服务端注册');
      const route = games ? path.slice(game.gameId.length+1) : path;
      const post = req.method === 'POST', origin = req.headers.origin;
      const remote = !!origin && new URL(origin).host !== req.headers.host;
      if (remote) {
        if (!game.origins?.includes(origin!)) return fail(403,'该游戏未登记此站点');
        res.setHeader('Access-Control-Allow-Origin', origin!);
        res.setHeader('Access-Control-Allow-Credentials','true');
        res.setHeader('Access-Control-Allow-Headers','Content-Type');
        res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
        res.setHeader('Vary','Origin');
        if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      } else if(req.headers['sec-fetch-site']==='cross-site') return fail(403,'需要已登记的来源');
      if (!post && req.method !== 'GET') return fail(405, '方法不支持');
      if (!post && route === 'health') return send(200,{gameId:game.gameId,features:game.features});
      const now = Date.now();
      const sid = req.headers.cookie?.split(/;\s*/).find(c => c.startsWith(cookie + '='))?.slice(cookie.length + 1) ?? '';
      const hash = digest(sid);
      const [user] = await db.query('SELECT u.id,u.name,u.guest FROM users u JOIN sessions s ON u.id=s.uid WHERE s.hash=? AND s.expires>?',[hash,now]) as User[];
      const active = user && (user.guest ? game.features.guests : !game.emailOnly || validEmail(user.name)) ? user : undefined;
      if (!post && route === 'me') return send(200, { user: active ? profile(active) : null });
      if (!post) {
        if(!active)return fail(401,'请先登录');
        return send(200,await action(db,game,active.id,route,false,{}));
      }
      const slot=route.startsWith('save/');
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') return fail(415, '需要 JSON');
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > (slot ? 524288 : 2048)) return fail(413, '数据太大');
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return fail(400, '无效数据'); }
      if (!body || typeof body !== 'object') return fail(400, '无效数据');
      if (!['login','register','guest','logout'].includes(route)) {
        if(!active)return fail(401,'请先登录');
        if(body.owner!==undefined && body.owner!==active.id)return fail(409,'当前账号已切换，请重新载入');
        return send(200,await action(db,game,active.id,route,true,body,game.validateScore));
      }
      if (route==='guest' && !game.features.guests) return fail(403,'此游戏未开放游客');
      const setCookie = (value: string) => {
        const secure = req.headers['x-forwarded-proto'] === 'https' || req.headers.origin?.startsWith('https://');
        res.setHeader('set-cookie', cookie + '=' + value + '; Path=/api/game/; HttpOnly; SameSite=' + (remote ? 'None; Secure; Partitioned' : 'Lax') + '; Max-Age=' + (value ? lifetime : 0) + (secure ? '; Secure' : ''));
      };
      if (route === 'logout') {
        await db.query('DELETE FROM sessions WHERE hash=?',[hash]);
        setCookie('');
        return send(200, { ok: true });
      }

      for (const [key,v] of limits) if (v.until < now) limits.delete(key);
      const ip = req.socket.remoteAddress ?? '';
      const rate = limits.get(ip) ?? { until: now + 60000, count: 0 };
      limits.set(ip, rate);
      if (++rate.count > 40 || deriving >= 8) return fail(429, '操作频繁，请稍后再试');
      let account: User;
      if (route === 'guest') {
        const id = randomUUID();
        account = { id, name: 'cozyguest-' + id.slice(0,8), guest: 1 };
        await db.query('INSERT INTO users VALUES(?,?,1,NULL,NULL)',[id,account.name]);
      } else {
        const name = typeof body.name === 'string' ? body.name.trim().normalize('NFKC').toLowerCase() : '';
        if (game.emailOnly && !validEmail(name)) return fail(400,'请输入有效的邮箱地址');
        if (!game.emailOnly && (!/^[\p{L}\p{N}_.+@-]{2,80}$/u.test(name) || name.startsWith('cozyguest-'))) return fail(400, '请输入 2–80 位账号，可用汉字、字母、数字和 ._+@-');
        if (typeof body.password !== 'string' || body.password.length < 6 || body.password.length > 128) return fail(400, '密码长度应为 6–128 位');
        const [found] = await db.query('SELECT * FROM users WHERE name=? AND guest=0',[name]) as (User & { salt: string; verifier: Uint8Array | string })[];
        const salt = found?.salt ?? randomBytes(16).toString('hex');
        deriving++;
        let key: Buffer;
        try { key = await derive(body.password, salt, 64) as Buffer; } finally { deriving--; }
        if (route === 'register') {
          account = { id: randomUUID(), name, guest: 0 };
          if (!(await db.query('INSERT INTO users VALUES(?,?,0,?,?) ON CONFLICT DO NOTHING RETURNING id',[account.id,name,salt,key.toString('hex')])).length) return fail(409, '账号已注册，请登录');
        } else {
          if (!found || !timingSafeEqual(key,typeof found.verifier === 'string' ? Buffer.from(found.verifier,'hex') : found.verifier)) return fail(401, '账号或密码不正确');
          account = found;
        }
      }
      const token = randomBytes(32).toString('hex');
      await db.query('DELETE FROM sessions WHERE hash=? OR expires<=?',[hash,now]);
      await db.query('INSERT INTO sessions VALUES(?,?,?)',[digest(token), account.id, now + lifetime*1000]);
      setCookie(token);
      send(200, profile(account));
    } catch (err) { if (!res.headersSent) { if (err instanceof CloudError) fail(err.status,err.message); else fail(500, '服务暂时不可用'); } }
  }
  return { handle, close: () => db.close() };
}
