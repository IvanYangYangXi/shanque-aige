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
