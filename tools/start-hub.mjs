import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import path from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const profile=path.join(root,'.aige','hub');
const cli=path.join(root,'packages/cli/dist/aige.mjs');
const ui=path.join(root,'packages/editor-ui/dist/editor.js');
const port=Number(process.env.SHANQUE_HUB_PORT || 7274);
if(!Number.isInteger(port)||port<1024||port>65535) throw Error('Invalid SHANQUE_HUB_PORT');
if(Number(process.versions.node.split('.')[0])<24) throw Error('Node.js 24+ required');
if(!existsSync(cli)||!existsSync(ui)){
  if(!existsSync(path.join(root,'node_modules','esbuild'))) throw Error('Run pnpm install and pnpm build in '+root);
  const result=spawnSync(process.execPath,['tools/build.mjs'],{cwd:root,stdio:'inherit',windowsHide:true});
  if(result.status!==0)throw result.error??Error('Engine build failed');
}
const url='http://127.0.0.1:'+port+'/';
const ping=async()=>fetch(url+'api/ping',{signal:AbortSignal.timeout(1000)}).then(r=>r.json()).catch(()=>null);
let info=await ping();
if(!info){
  const child=spawn(process.execPath,[cli,'launcher','--port',String(port)],{
    cwd:root,env:{...process.env,AIGE_HOME:root,AIGE_USER_DIR:profile,AIGE_LAUNCHER_PORT:String(port),AIGE_IDLE_EXIT_SEC:'0'},
    windowsHide:true,detached:true,stdio:'ignore'
  });
  child.unref();
  for(let n=0;n<60 && !info;n++){await sleep(200);info=await ping();}
}
if(info?.name!=='aige-launcher'||!info.hub) throw Error('No matching Hub on '+url+' Check SHANQUE_HUB_PORT.');
const token=JSON.parse(readFileSync(path.join(profile,'launcher.json'),'utf8')).token;
const expected=createHash('sha256').update(readFileSync(cli)).update(readFileSync(ui)).digest('hex');
const r=await fetch(url+'api/build',{headers:{'x-aige-launcher-token':token}});
if(!r.ok || (await r.json()).build!==expected)throw Error('Another Hub is using '+url+' Choose a different SHANQUE_HUB_PORT.');
console.log('Shanque Hub  '+url);
if(!process.argv.includes('--check')){
  const cmd=process.platform==='win32'?'explorer.exe':process.platform==='darwin'?'open':'xdg-open';
  spawn(cmd,[url],{stdio:'ignore',windowsHide:true}).unref();
}
