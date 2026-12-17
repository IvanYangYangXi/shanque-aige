import { parseArgs } from 'node:util';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { existsSync } from 'node:fs';
import { openInBrowser } from './launcher-cli';
import { openCloudSetup, checkDatabaseEnvironment, deploySupabaseEnv, authorizeSupabase, gameBinding, supabaseTask, platforms, cloudInfo, configureCloud, serveCloud, CoreError } from '@aige/editor-core';

export async function cloudCommand(args:string[],home:string) {
  const {positionals:[action,...dirs],values:v}=parseArgs({args,allowPositionals:true,options:{
    env:{type:'boolean'},'return-url':{type:'string'},
    'previous-sha256':{type:'string'},'no-open':{type:'boolean'},ref:{type:'string'},platform:{type:'string'},'read-only':{type:'boolean'},out:{type:'string'},
    data:{type:'string'},port:{type:'string'},host:{type:'string'},endpoint:{type:'string'},
    origin:{type:'string',multiple:true},
  }});
  if(action==='setup'){
    await openCloudSetup(home,{ref:v.ref??'',origin:v.origin?.[0]??'',dirs,readOnly:v['read-only'],returnUrl:v['return-url'],poolHost:v.host},true);
    return;
  }
  if(action==='db-check'){
    await checkDatabaseEnvironment(v.ref??'');
    console.log('数据库连接正常（只读检查）');
    return;
  }
  if(action==='connect'||action==='prepare'||action==='verify'||action==='authorize'){
    const ref=v.ref??'', platform=platforms.find(p=>p===v.platform)??'other';
    const plan=await supabaseTask(home,{action:'connect',ref,platform,readOnly:v['read-only']});
    if(action==='connect'){console.log(JSON.stringify(plan,null,2));return;}
    const games=await Promise.all(dirs.map(d=>gameBinding(path.resolve(d))));
    const options={ref,platform,games,origins:v.origin};
    if(action==='authorize'){
      if(v.env){
        const result=await deploySupabaseEnv(home,ref,games,v.origin??[],!!v['read-only'],v['previous-sha256']);
        console.log(result.readOnly?'已完成只读核对：'+ref:'已通过部署健康检查：'+ref);
        return;
      }
      const flow=await authorizeSupabase(home,ref,games,v.origin??[],!!v['read-only'],v['previous-sha256']);
      console.log('Supabase 官方授权入口（10 分钟有效）：'+flow.url);
      if(!v['no-open'])openInBrowser(flow.url);
      const result=await flow.done;
      console.log(result.message);
      if(!result.ok)process.exitCode=1;
      return;
    }
    if(action==='verify'){
      const result=await supabaseTask(home,{...options,action:'verify'});
      console.log(JSON.stringify(result,null,2));
      if(!('healthy' in result && result.healthy))process.exitCode=1;
      return;
    }
    const sql=await supabaseTask(home,{...options,action:'migration'});
    const fn=await supabaseTask(home,{...options,action:'function'});
    if(!('query' in sql) || !sql.query || !sql.name || !('files' in fn) || !fn.files)throw new Error('无法准备部署材料');
    const dest=path.resolve(v.out??path.join('build','supabase',ref,sql.name));
    for(const d of dirs){
      const rel=path.relative(path.resolve(d),dest);
      if(existsSync(path.resolve(d,'game.json'))&&!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep))throw new Error('部署材料放在静态网站目录外');
    }
    await fs.mkdir(dest,{recursive:true});
    await fs.writeFile(path.join(dest,sql.name+'.sql'),sql.query);
    await fs.writeFile(path.join(dest,'index.js'),fn.files[0].content);
    await fs.writeFile(path.join(dest,'plan.json'),JSON.stringify({...plan,games,origins:v.origin,migration:sql.name,slug:fn.name,verify_jwt:fn.verify_jwt},null,2));
    console.log('已准备，尚未部署：'+dest);
    return;
  }
  if(action==='serve'){
    const origins:Record<string,string[]>=Object.create(null);
    for(const entry of v.origin??[]){
      const [id,origin]=entry.split('=');
      if(!id||!origin)throw new Error('--origin 格式为 gameId=https://站点');
      (origins[id]??=[]).push(origin);
    }
    const server=await serveCloud(dirs,Number(v.port??process.env.PORT??7390),v.host??'127.0.0.1',{dataDir:v.data,origins});
    console.log('山雀云 · Shanque Cloud ('+(process.env.AIGE_DATABASE_URL?'PostgreSQL':'SQLite')+')');
    for(const id of server.gameIds) console.log(id+'  '+server.url+'g/'+id+'/');
    for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{void server.close();});
    return;
  }
  const root=path.resolve(dirs[0]??'.');
  if(!['info','enable','disable'].includes(action)||!existsSync(path.join(root,'project.json')))
    throw new CoreError('VALIDATION_FAILED','aige cloud info|enable|disable [项目目录] 或 aige cloud serve <Web 目录...>');
  const info=await cloudInfo(root);
  const result=action==='info'?info:await configureCloud(root,{project:{
    ...info.project,enabled:action==='enable',
    ...(v.endpoint!==undefined?{mode:v.endpoint?'remote':'inherit',endpoint:v.endpoint}:{}),
  }});
  console.log(JSON.stringify(result,null,2));
}
