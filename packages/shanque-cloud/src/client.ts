import { createLocalUsage } from './local-usage';
export { createLocalUsage };
export type PublicProfile = { id:string; nickname:string; avatar:string };
export type Friend = PublicProfile & { status:'sent'|'received'|'friend' };
export type Ranking = PublicProfile & { score:number; rank:number };
export type Badge = {id:string; at:number};
export type CheckIn = {day:string; claimed:boolean; days:number};
export type Counters = Record<string,number>;
export type Request = <T>(route:string,body?:unknown,keepalive?:boolean)=>Promise<T>;

export function cloudModules(request: Request) {
  return {
    leaderboard: {
      submit: async (board:string, score:number) => (await request<{entry:Ranking}>('rank/submit',{board,score})).entry,
      top: (board:string,limit=20) => request<Ranking[]>('rank/top',{board,limit}),
      me: async (board:string) => (await request<{entry:Ranking|null}>('rank/me',{board})).entry,
    },
    rewards: { checkIn: () => request<CheckIn>('checkin',{}) },
    profile: {
      get: () => request<PublicProfile>('profile'),
      set: (nickname:string,avatar='🐦') => request<PublicProfile>('profile',{nickname,avatar}),
    },
    friends: {
      list: () => request<Friend[]>('friends'),
      add: (id:string) => request<Friend[]>('friends',{id}),
      remove: (id:string) => request<Friend[]>('friends',{id,remove:true}),
    },
    achievements: {
      list: () => request<Badge[]>('achievements'),
      unlock: (badge:string) => request<Badge[]>('achievements',{badge}),
    },
    stats: {
      get: () => request<Counters>('stats'),
      track: (metric:string,amount=1) => request<Counters>('stats',{metric,amount}),
    },
  };
}

export interface GameUser { id: string; name: string; guest: boolean }
export interface CloudSlot<T> { revision: number; updatedAt: number; data: T | null }
export class ServiceError extends Error {
  constructor(readonly status: number, message: string, readonly code?:string) { super(message); }
}

/** Default service uses same-origin HttpOnly sessions. Provide a different base for a compatible backend. */
export function createGameClient(resolveBase: string | (() => string), getWindow: () => Window & typeof globalThis = () => window) {
  let owner: string | undefined;
  async function request<T>(route: string, body?: unknown, keepalive = false): Promise<T> {
    const usage=(getWindow() as Window & {SQUsage?: ReturnType<typeof createLocalUsage>}).SQUsage;
    if (!usage) return send<T>(route,body,keepalive);
    const name=route.startsWith('save/')?(body?'save':'load'):route.replaceAll('/','.');
    return usage.measure('game-api',name,()=>send<T>(route,body,keepalive));
  }
  async function send<T>(route:string,body:unknown,keepalive:boolean):Promise<T> {
    const prefix = typeof resolveBase === 'string' ? resolveBase : resolveBase();
    const w = getWindow();
    if (owner && body && !['login','register','verify','resend','guest','logout'].includes(route)) body = { ...body, owner };
    const res = await w.fetch(prefix + '/' + route, {
      credentials: 'include', cache: 'no-store', keepalive,
      signal: w.AbortSignal.timeout(12000),
      ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json) throw new ServiceError(res.status, json?.error ?? '账号服务不可用',json?.code);
    if (route === 'me') owner = json.user?.id;
    if (['login', 'register', 'verify', 'guest'].includes(route)) owner = json.id;
    if (route === 'logout') owner = undefined;
    return json as T;
  }
  return {
    ...cloudModules(request),
    auth: {
      current: () => request<{ user: GameUser | null }>('me').then(r => r.user),
      register: (name: string, password: string, confirmPath?:string) => request<GameUser>('register', { name, password, confirmPath }),
      verifySignup: (name:string, otp:string) => request<GameUser>('verify',{name,otp:otp.trim()}),
      resendSignup: (name:string, confirmPath?:string) => request<{ok:boolean}>('resend',{name,confirmPath}),
      login: (name: string, password: string) => request<GameUser>('login', { name, password }),
      guest: () => request<GameUser>('guest', {}),
      logout: () => request<{ ok: boolean }>('logout', {}),
    },
    cloud: {
      load: <T>(slot = 'main') => request<CloudSlot<T>>('save/' + encodeURIComponent(slot)),
      save: <T>(data: T, revision: number, slot = 'main', keepalive = false) =>
        request<{ revision: number; updatedAt: number }>('save/' + encodeURIComponent(slot), { data, revision, owner }, keepalive),
    },
  };
}
