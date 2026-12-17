// 真实 GitHub 安装、升级与回退。仅使用临时配置和临时工程；先 pnpm build。
import { spawn, execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
const home=fileURLToPath(new URL('../',import.meta.url));
const cli=path.join(home,'packages/cli/dist/aige.mjs');
const dir=mkdtempSync(path.join(tmpdir(),'shanque-e2e-'));
const project=path.join(dir,'demo'),port=18000+Math.floor(Math.random()*12000);
const env={...process.env,AIGE_HOME:home,AIGE_USER_DIR:path.join(dir,'profile'),AIGE_LAUNCHER_PORT:String(port)};
const child=spawn(process.execPath,[cli,'launcher','--port',String(port)],{env,windowsHide:true,stdio:'ignore'});
const url='http://127.0.0.1:'+port+'/api/';
try {
  const config=path.join(env.AIGE_USER_DIR,'launcher.json');
  for(let i=0;i<100;i++){
    if(existsSync(config) && await fetch(url+'ping').then(r=>r.ok).catch(()=>false)) break;
    await delay(100);
  }
  const {token}=JSON.parse(readFileSync(config,'utf8'));
  async function api(route,data){
    const r=await fetch(url+route,{method:data?'POST':'GET',headers:{'x-aige-launcher-token':token,'content-type':'application/json'},body:JSON.stringify(data)});
    const result=await r.json();
    if(!result.ok) throw Error(route+': '+result.error.message);
    return result;
  }
  const main=(await api('hub/online')).versions.find(v=>v.ref==='main');
  assert(main);
  console.log('GitHub main',main.commit);
  const timer=setInterval(()=>api('hub/progress').then(x=>console.log(x.progress)).catch(()=>{}),5000);
  let engine;
  try { ({engine}=await api('hub/install',main)); } finally { clearInterval(timer); }
  assert.equal(engine.commit,main.commit);
  assert.equal((await api('hub/install',main)).engine.build,engine.build);
  const host=(await api('hub/state')).engines.find(e=>e.host);
  execFileSync(process.execPath,[cli,'new','demo','--dir',dir],{env,windowsHide:true});
  await api('hub/add',{project});
  const file=path.join(project,'untracked.bin');
  writeFileSync(file,Buffer.from([0,255,6]));
  const {snapshot}=await api('hub/backup',{project});
  assert.equal(snapshot.pinned,false);
  await assert.rejects(api('hub/upgrade',{project,build:engine.build}),/确认/);
  const upgraded=await api('hub/upgrade',{project,build:engine.build,confirm:true});
  assert.equal(upgraded.engine.build,engine.build);
  assert.equal((await api('build?project='+encodeURIComponent(project))).build,engine.build);
  console.log('升级验证通过',engine.version,engine.build.slice(0,10));
  try {
    await api('start',{project});
    await assert.rejects(api('hub/backup',{project}),/停止后台/);
  } finally { await api('stop',{project}); }
  writeFileSync(file,'changed');
  await api('hub/restore',{project,id:snapshot.id,confirm:true});
  assert.deepEqual(readFileSync(file),Buffer.from([0,255,6]));
  assert.equal((await api('build?project='+encodeURIComponent(project))).build,host.build);
  assert.equal((await api('hub/history?project='+encodeURIComponent(project))).snapshots.length,3);
  await api('hub/default',{build:engine.build});
  assert.equal((await api('build?project='+encodeURIComponent(project))).build,engine.build);
  console.log('安装、重复安装、备份、升级、启动、运行保护、回退和默认引擎切换通过');
} finally {
  if(child.exitCode===null){const closed=once(child,'exit');child.kill();await closed;}
  rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:300});
}
