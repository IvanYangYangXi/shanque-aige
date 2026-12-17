import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { connectionPlan, type Platform } from '@aige/shanque-cloud/connect';
import { checkHealth, migration, functionInput, type GameBinding } from '@aige/shanque-cloud/deployment';
import { openCloudSetup as launchSetup, type SetupOptions } from '@aige/shanque-cloud/environment';
export { checkDatabaseEnvironment } from '@aige/shanque-cloud/environment';
import { startSupabaseOAuth, runSupabaseEnv } from '@aige/shanque-cloud/oauth';
import { cloudInfo } from './cloud';
export { connectionPlan, detectPlatform, platforms } from '@aige/shanque-cloud/connect';

export async function setupProjectRef(dirs:string[]){
  const refs=new Set<string>();
  for(const dir of dirs){
    const data=await fs.readFile(path.resolve(dir,'game.json'),'utf8').catch(e=>{if(e.code!=='ENOENT')throw e;});
    const endpoint=data===undefined?(await cloudInfo(path.resolve(dir))).runtime?.endpoint:JSON.parse(data).cloud?.endpoint;
    const ref=typeof endpoint==='string'?/^https:\/\/([a-z0-9]{20})\.supabase\.co(?:\/|$)/.exec(endpoint)?.[1]:undefined;
    if(ref)refs.add(ref);
  }
  if(refs.size>1)throw new Error('游戏绑定了不同的 Supabase 项目，请分别打开。');
  return [...refs][0];
}

export async function openCloudSetup(home:string,input:Omit<SetupOptions,'ref'|'origin'>&{ref?:string;origin?:string},wait=false){
  const ref=input.ref||await setupProjectRef(input.dirs);
  if(!ref)throw new Error('未识别到 Supabase 项目，请指定项目编号。');
  const origin=input.origin||(input.returnUrl?new URL(input.returnUrl).origin:'');
  return launchSetup(home,{...input,ref,origin},wait);
}

export interface SupabaseRequest {
  action:'connect'|'migration'|'function'|'verify';
  ref:string; platform?:Platform; readOnly?:boolean; games?:GameBinding[]; origins?:string[];
}
export async function supabaseTask(engineHome:string, input:SupabaseRequest, root?:string) {
  const {ref,action,platform,readOnly}=input;
  const plan=connectionPlan(ref,platform,readOnly);
  if(action==='connect')return plan;
  if(action==='function'){
    const code=await fs.readFile(path.join(engineHome,'packages/cli/dist/shanque-edge.js'),'utf8');
    return functionInput(code);
  }
  let games=input.games;
  if(!games?.length&&root){
    const {project}=await cloudInfo(root);
    if(!project.enabled)throw new Error('请先在当前项目启用山雀云，或传入明确的游戏 ID');
    games=[project];
  }
  if(!games?.length)throw new Error('缺少游戏 ID');
  const origins=input.origins??[];
  const query=migration(ref,games,origins);
  if(action==='migration')return {name:'shanque_cloud_'+createHash('sha256').update(query).digest('hex').slice(0,12),query};
  if(action!=='verify')throw new Error('未知操作');
  const checks=await Promise.all(games.flatMap(g=>origins.map(async origin=>{
    try{return {origin,...await checkHealth(ref,g.gameId,origin)};}
    catch{return {origin,gameId:g.gameId,healthy:false,status:0};}
  })));
  return {endpoint:plan.endpoint,healthy:checks.every(c=>c.healthy),checks};
}

/** Read public settings from either a game distribution or a source project. */
export async function gameBinding(dir:string):Promise<GameBinding>{
  const file=path.join(dir,'game.json');
  const manifest=await fs.readFile(file,'utf8').catch(e=>{if(e.code==='ENOENT')return null;throw e;});
  if(manifest!==null){
    const c=JSON.parse(manifest).cloud;
    if(!c?.gameId)throw new Error('构建未启用山雀云：'+dir);
    return {gameId:c.gameId,features:c.features};
  }
  const info=await cloudInfo(dir);
  if(!info.project.enabled||info.legacy)throw new Error('缺少启用山雀云的项目：'+dir);
  return {gameId:info.project.gameId,features:info.project.features};
}

async function deploymentOptions(home:string,ref:string,games:GameBinding[],origins:string[],readOnly=false,previousSha256?:string){
  if(readOnly&&!origins.length)return {ref,games,origins,readOnly,previousSha256,name:'',code:''};
  const sql=await supabaseTask(home,{action:'migration',ref,games,origins});
  const fn=await supabaseTask(home,{action:'function',ref});
  if(!('query' in sql)||!sql.name||!('files' in fn)||!fn.files)throw new Error('无法准备部署材料');
  return {ref,games,origins,readOnly,previousSha256,name:sql.name,code:fn.files[0].content};
}
export async function authorizeSupabase(...args:Parameters<typeof deploymentOptions>){
  return startSupabaseOAuth(await deploymentOptions(...args));
}
export async function deploySupabaseEnv(...args:Parameters<typeof deploymentOptions>){
  return runSupabaseEnv(await deploymentOptions(...args));
}
