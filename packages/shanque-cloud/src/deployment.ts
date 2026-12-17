import { connectionPlan } from './connect';
import { parseSettings } from './config';
import { pgStatement, schema } from './schema';

export type GameBinding={gameId:string;features?:Record<string,boolean>};
const str=(value:string)=>"'"+value.replaceAll("'","''")+"'";
export function migration(ref:string,games:GameBinding[],origins:string[]){
  const {api}=connectionPlan(ref);
  if(!games.length||new Set(games.map(g=>g.gameId)).size!==games.length) throw new Error('请提供不同的游戏 ID');
  const allowed=[...new Set(origins)].map(value=>{
    const u=new URL(value);
    if (u.origin!==value || (u.protocol!=='https:' && !(u.protocol==='http:'&&['127.0.0.1','localhost'].includes(u.hostname))))
      throw new Error('来源必须是完整 HTTPS origin，不含路径，本机可使用 HTTP');
    return value;
  });
  if(!allowed.length)throw new Error('至少登记一个游戏站点来源');
  const statements=[
    '-- Shanque Cloud 1 / '+api,
    'CREATE SCHEMA IF NOT EXISTS shanque;',
    'REVOKE ALL ON SCHEMA shanque FROM PUBLIC;',
    ...schema.map(fields=>pgStatement('CREATE TABLE IF NOT EXISTS '+fields+';')),
    'CREATE INDEX IF NOT EXISTS scores_by_game ON shanque.scores(game,board,score DESC,uid);',
    'CREATE INDEX IF NOT EXISTS sessions_by_expiry ON shanque.sessions(expires);',
    'CREATE TABLE IF NOT EXISTS shanque.games (id text PRIMARY KEY, config jsonb NOT NULL);',
    'CREATE TABLE IF NOT EXISTS shanque.origins (game text REFERENCES shanque.games(id), origin text, PRIMARY KEY(game,origin));',
  ];
  for(const g of games){
    const {gameId,features}=parseSettings(g,'');
    const config=JSON.stringify({gameId,features,emailOnly:true,endpoint:''});
    statements.push('INSERT INTO shanque.games(id,config) VALUES('+str(gameId)+','+str(config)+'::jsonb) ON CONFLICT(id) DO UPDATE SET config=excluded.config;');
    for(const origin of allowed)statements.push('INSERT INTO shanque.origins VALUES('+str(gameId)+','+str(origin)+') ON CONFLICT DO NOTHING;');
  }
  return statements.join('\n')+'\n';
}
export const functionSlug='shanque-cloud';
export const functionInput=(code:string)=>({
  name:functionSlug, entrypoint_path:'index.js', verify_jwt:false, files:[{name:'index.js',content:code}],
});
export async function checkHealth(ref:string,gameId:string,origin?:string) {
  const {endpoint}=connectionPlan(ref);
  parseSettings({gameId},'');
  const response=await fetch(endpoint+'/api/game/'+gameId+'/health',{redirect:'error',signal:AbortSignal.timeout(10000),
    headers:origin?{Origin:origin}:{}});
  const data=await response.json().catch(()=>null) as {gameId?:string; provider?:string; project?:string}|null;
  const healthy=response.ok && data?.provider==='shanque-cloud-v1' && data.gameId===gameId && data.project===ref &&
    (!origin || (response.headers.get('access-control-allow-origin')===origin && response.headers.get('access-control-allow-credentials')==='true'));
  return {healthy,gameId,status:response.status,endpoint};
}
