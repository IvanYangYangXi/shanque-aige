import { parseArgs } from 'node:util';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { cloudInfo, configureCloud, serveCloud, CoreError } from '@aige/editor-core';

export async function cloudCommand(args:string[]) {
  const {positionals:[action,...dirs],values:v}=parseArgs({args,allowPositionals:true,options:{
    data:{type:'string'},port:{type:'string'},host:{type:'string'},endpoint:{type:'string'},
    origin:{type:'string',multiple:true},
  }});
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
