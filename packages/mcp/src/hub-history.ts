import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CoreError, pidAlive, readSession, atomicWrite, maintenancePath, aigeUserDir } from '@aige/editor-core';
import { cliFor, projectLock, requiredVersion, type Engine, type Hub } from './hub';
import { CoreClient, ensureCoreSession } from './core-client';
import { setTimeout as delay } from 'node:timers/promises';

type Reason = 'manual' | 'upgrade' | 'restore';
interface Snapshot {
  id:string; at:string; root:string; reason:Reason; pinned:boolean; version?:string; build?:string;
  digest:string; files:number; bytes:number;
}
function fail(message:string):never { throw new CoreError('VALIDATION_FAILED',message); }
const storeFor=(root:string)=>path.join(path.dirname(root),'.'+path.basename(root)+'.shanque-backups');
const json=(data:unknown)=>JSON.stringify(data,null,2)+'\n';
const idPattern=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
async function plainDir(dir:string){
  const s=await lstat(dir);
  if(!s.isDirectory() || s.isSymbolicLink()) fail('需要真实目录，不支持链接：'+dir);
}

// 路径、文件边界与空目录均进入摘要；大资源按流读取。
async function inspect(root:string){
  const hash=createHash('sha256');
  let files=0,bytes=0;
  async function walk(dir:string){
    await plainDir(dir);
    for(const name of (await readdir(dir)).sort()){
      const file=path.join(dir,name);
      const s=await lstat(file);
      const rel=path.relative(root,file).split(path.sep).join('/');
      if(s.isDirectory()){
        hash.update(JSON.stringify(['dir',rel]));
        await walk(file);
      }else if(s.isFile()){
        const content=createHash('sha256');
        for await(const chunk of createReadStream(file)) content.update(chunk);
        hash.update(JSON.stringify(['file',rel,s.size,content.digest('hex')]));
        files++; bytes+=s.size;
      }else fail('工程含链接或特殊文件，无法完整备份：'+rel);
    }
  }
  await walk(root);
  return {digest:hash.digest('hex'),files,bytes};
}
async function checkedCopy(src:string,dst:string,digest:string){
  await cp(src,dst,{recursive:true,preserveTimestamps:true,force:false,errorOnExist:true,verbatimSymlinks:true});
  if((await inspect(dst)).digest!==digest) fail('副本校验失败，文件可能已变化');
}
async function stopped(root:string){
  const s=await readSession(root);
  if(s && pidAlive(s.pid)) fail('请先保存工程并停止后台，再执行此操作');
}
async function validateCopy(dir:string,engine:Engine){
  // 仅在临时副本启动目标版本，避免复用原工程的会话或固定端口。
  for(const name of ['session.json','editor.json']) await rm(path.join(dir,'.aige',name),{force:true});
  const {session}=await ensureCoreSession(dir,{cliPath:cliFor(engine.home),hosted:true,engineHome:engine.home,
    expectedBuild:engine.build,idleExitSec:30,timeoutMs:60000});
  const c=await CoreClient.connect(session);
  try {
    const info=await c.call('core.info');
    if(info.engineVersion!==engine.version) fail('目标引擎版本与登记信息不符');
    const report=await c.call('project.validate',{limit:20},120000);
    if(!report.validators?.length || report.errors!==0 || report.validators.some((v:{failed?:string})=>v.failed)){
      const issue=report.issues?.find((i:{severity:string})=>i.severity==='error');
      fail('目标引擎校验未通过：'+(issue?issue.file+' '+issue.reason:'请检查工程校验报告'));
    }
    return Number(report.warnings)||0;
  } finally {
    await c.call('core.shutdown',{}).catch(()=>{});
    c.close();
    for(let i=0;i<100 && pidAlive(session.pid);i++) await delay(100);
    if(pidAlive(session.pid)) fail('验证后台未退出，请稍后重试');
  }
}
export class ProjectHistory {
  constructor(private hub:Hub, private validate=validateCopy){}
  async list(root:string){
    root=await realpath(root);
    const store=storeFor(root);
    if(!existsSync(store)) return [];
    await plainDir(store);
    const snapshots:Snapshot[]=[];
    for(const id of await readdir(store)){
      if(!idPattern.test(id)) continue;
      try {
        const dir=path.join(store,id);
        await plainDir(dir);
        await plainDir(path.join(dir,'files'));
        const meta=JSON.parse(await readFile(path.join(dir,'snapshot.json'),'utf8'));
        if(meta.root===root && meta.id===id && typeof meta.at==='string' && /^[0-9a-f]{64}$/.test(meta.digest))
          snapshots.push(meta);
      }catch{ /* 不显示未完成或损坏的记录。 */ }
    }
    return snapshots.sort((a,b)=>b.at.localeCompare(a.at));
  }
  async operate(root:string,reason:Reason,value=''){
    await plainDir(root);
    root=await realpath(root);
    const inside=(dir:string)=>{const rel=path.relative(root,dir);return !rel || (!path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep));};
    if(inside(aigeUserDir()) || this.hub.engines().some(e=>inside(e.home))) fail('不能在引擎或 Hub 的上级目录执行工程维护');
    const lock=maintenancePath(root);
    try { await writeFile(lock,String(process.pid),{flag:'wx'}); }
    catch { return fail('工程正在维护或目录不可写：'+lock); }
    try {
      await stopped(root);
      if(reason!=='restore') requiredVersion(root);
      if(reason==='upgrade' && !value) fail('请选择目标构建');
      const target=reason==='upgrade'?this.hub.select(value):undefined;
      if(target){
        const before=projectLock(root);
        if(before?.build===target.build) fail('工程已绑定此构建');
        let old=before?.version ?? requiredVersion(root).replace(/^[~^]/,'');
        if(!before){
          try { old=this.hub.resolve(root).version; } catch { /* 旧构建不可用时按工程声明检查 */ }
        }
        if(!/^\d+\.\d+\.\d+$/.test(target.version) || (/^\d+\.\d+\.\d+$/.test(old) && target.version.localeCompare(old,'en',{numeric:true})<0))
          fail('升级需要相同或更高版本；恢复旧版本请使用回退');
      }
      const store=storeFor(root);
      await mkdir(store,{recursive:true,mode:0o700});
      await plainDir(store);
      const source=reason==='restore'?(await this.list(root)).find(s=>s.id===value):undefined;
      if(reason==='restore' && !source) fail('找不到本工程的备份');
      const id=randomUUID(),dir=path.join(store,id);
      const state=await inspect(root);
      let previous,pinned=false;
      try {
        const lock=projectLock(root);
        pinned=!!lock;
        previous=lock ?? this.hub.resolve(root);
      } catch { /* 允许备份已损坏的锁 */ }
      const snapshot:Snapshot={id,root,at:new Date().toISOString(),reason,pinned,version:previous?.version,build:previous?.build,...state};
      const meta=path.join(dir,'snapshot.json'), files=path.join(dir,'files');
      if(source){
        const from=path.join(store,source.id,'files');
        if((await inspect(from)).digest!==source.digest) fail('备份已损坏，已取消回退');
        await mkdir(dir);
        const stage=path.join(dir,'restore');
        await checkedCopy(from,stage,source.digest);
        await stopped(root);
        if((await inspect(root)).digest!==state.digest) fail('工程已变化，请重新回退');
        // 原目录直接成为回退前的备份。第二次改名失败时立即放回原位。
        await writeFile(path.join(dir,'pending.json'),json(snapshot),{flag:'wx'});
        await rename(root,files);
        try {
          await rename(path.join(dir,'pending.json'),meta);
          await rename(stage,root);
        }
        catch(e){ await rename(files,root); throw e; }
        return {snapshot,restored:source.id};
      }
      await mkdir(dir);
      try {
        await checkedCopy(root,files,state.digest);
        if((await inspect(root)).digest!==state.digest) fail('备份期间工程已变化，请重试');
        await writeFile(meta,json(snapshot),{flag:'wx'});
      } catch(e){
        await rm(dir,{recursive:true,force:true,maxRetries:3});
        throw e;
      }
      if(!target) return {snapshot};
      const scratch=await mkdtemp(path.join(store,'.verify-'));
      try {
        const candidate=path.join(scratch,'project');
        await checkedCopy(files,candidate,state.digest);
        const manifest='project.json',pin='shanque.engine.json';
        const doc=JSON.parse((await readFile(path.join(candidate,manifest),'utf8')).replace(/^\uFEFF/,''));
        doc.engine={...doc.engine,version:target.version};
        const next=json(doc);
        const nextLock=json({format:'shanque.engine/1',version:target.version,build:target.build});
        await atomicWrite(path.join(candidate,manifest),next);
        await atomicWrite(path.join(candidate,pin),nextLock);
        const warnings=await this.validate(candidate,target);
        await stopped(root);
        this.hub.select(target.build);
        if((await inspect(root)).digest!==state.digest) fail('校验期间工程已变化，请重新升级');
        await atomicWrite(path.join(root,manifest),next);
        try { await atomicWrite(path.join(root,pin),nextLock); }
        catch(e){ await atomicWrite(path.join(root,manifest),await readFile(path.join(files,manifest),'utf8'));throw e; }
        return {snapshot,engine:target,warnings};
      } finally { await rm(scratch,{force:true,recursive:true,maxRetries:3}); }
    } finally { await rm(lock,{force:true}); }
  }
}
