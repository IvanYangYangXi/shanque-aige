import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { aigeUserDir, CoreError, engineFingerprint, maintenancePath } from '@aige/editor-core';

export interface Engine { home:string; name:string; version:string; build:string; ref?:string; commit?:string; source?:'git'|'zip' }
interface Registry { engines:Engine[]; projects:string[]; preferred?:string }
export const cliFor=(home:string)=>path.join(home,'packages/cli/dist/aige.mjs');
const registryFile=()=>path.join(aigeUserDir(),'hub-v1.json');
const lockFile=(root:string)=>path.join(root,'shanque.engine.json');
const invalid=(message:string):never=>{ throw new CoreError('VALIDATION_FAILED',message); };
const read=(file:string)=>JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
function save(file:string,value:unknown){
  mkdirSync(path.dirname(file),{recursive:true});
  const tmp=file+'.tmp-'+randomUUID();
  writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
  renameSync(tmp,file);
}
function registry():Registry {
  if(!existsSync(registryFile())) return {engines:[],projects:[]};
  const state=read(registryFile());
  if(!Array.isArray(state.engines)||!Array.isArray(state.projects)) invalid('Hub 配置损坏，请检查 hub-v1.json');
  return state;
}
const cache=new Map<string,{stamp:string;build:string}>();
export function identify(home:string,force=false){
  const ui=path.join(home,'packages/editor-ui/dist');
  try{
    const stamp=[cliFor(home),path.join(ui,'editor.js'),path.join(ui,'index.html')].map(f=>{
      const s=statSync(f,{bigint:true});
      if(!s.isFile() || !s.size) invalid('构建文件为空');
      return [s.size,s.mtimeNs,s.ctimeNs].join('/');
    }).join(':');
    const prev=cache.get(home);
    if(!force && prev?.stamp===stamp) return prev.build;
    const build=engineFingerprint(ui);
    if(build) cache.set(home,{stamp,build});
    return build;
  }catch{return undefined;}
}
export function projectLock(root:string):{build:string;version:string}|undefined{
  if(!existsSync(lockFile(root))) return;
  try{
    const l=read(lockFile(root));
    if(l?.format==='shanque.engine/1' && /^[0-9a-f]{64}$/.test(l.build) && typeof l.version==='string')
      return {build:l.build,version:l.version};
  }catch{ /* Refuse to fall back to the default engine. */ }
  return invalid('工程版本锁无效，请检查 shanque.engine.json');
}
export function requiredVersion(root:string):string {
  const doc=read(path.join(root,'project.json'));
  if(doc?.format!=='aige.project/1') invalid('不是有效的山雀工程');
  return typeof doc.engine?.version==='string'?doc.engine.version:'';
}
export function compatible(range:string,version:string){
  if(!range || range==='*' || range===version) return true;
  const m=/^([~^])(\d+)\.(\d+)\.(\d+)$/.exec(range);
  if(!m || !/^\d+\.\d+\.\d+$/.test(version)) return false;
  const [a,b,c]=version.split('.').map(Number), [x,y,z]=m.slice(2).map(Number);
  if(a!==x || b<y || (b===y && c<z)) return false;
  if(m[1]==='~') return b===y;
  return x>0 || (b===y && (y>0 || c===z));
}

export class Hub {
  constructor(readonly home:string,readonly version:string){}
  engines(){
    const db=registry(), build=identify(this.home);
    const host:Engine|undefined=build?{...db.engines.find(e=>e.build===build),home:this.home,name:'当前引擎',version:this.version,build}:undefined;
    const all=host?[host,...db.engines.filter(e=>e.build!==host.build)]:db.engines;
    return all.map(e=>({...e,host:e===host,available:identify(e.home)===e.build,
      preferred:e.build===(db.preferred??host?.build)}));
  }
  register(dir:string,label:string,source?:{ref:string;commit:string;source:'git'|'zip'}){
    if(!path.isAbsolute(dir) || !existsSync(dir)) invalid('请输入已构建引擎的绝对目录');
    const home=realpathSync(dir),build=identify(home,true);
    if(!build) return invalid('找不到完整的 CLI 和编辑器构建，请先构建引擎');
    const manifest=path.join(home,'package.json');
    const version=existsSync(manifest)?read(manifest).version:undefined;
    if(typeof version!=='string' || !version) invalid('引擎根目录的 package.json 缺少版本号');
    const db=registry();
    const engine={home,build,version,...source,name:label.trim().slice(0,60)||path.basename(home)};
    db.engines=[engine,...db.engines.filter(e=>e.build!==build)];
    save(registryFile(),db);
    return engine;
  }
  select(build?:string){
    const engine=this.engines().find(e=>build?e.build===build:e.preferred);
    if(!engine || identify(engine.home,true)!==engine.build)
      return invalid('指定引擎缺失或文件已改变，请重新登记对应构建。');
    return engine;
  }
  prefer(build:string){ this.select(build);save(registryFile(),{...registry(),preferred:build}); }
  remove(build:string){
    const db=registry();
    if(this.engines().some(e=>e.build===build && (e.host || e.preferred))) invalid('无法移除当前或默认引擎');
    save(registryFile(),{...db,engines:db.engines.filter(e=>e.build!==build)});
  }
  projects(){return registry().projects;}
  track(root:string){
    requiredVersion(root);
    const db=registry();
    db.projects=[root,...db.projects.filter(p=>p!==root)];
    save(registryFile(),db);
  }
  bind(root:string,build:string){
    if(existsSync(maintenancePath(root))) invalid('工程正在启动或维护，请稍后重试');
    const engine=this.select(build);
    const range=requiredVersion(root);
    if(!compatible(range,engine.version)) invalid('工程要求 '+range+'，所选版本为 '+engine.version+'。请使用“升级工程”备份并校验。');
    const previous=projectLock(root);
    if(previous?.build===build) return;
    if(previous) save(lockFile(root)+'.bak',{format:'shanque.engine/1',...previous});
    save(lockFile(root),{format:'shanque.engine/1',version:engine.version,build:engine.build});
  }
  resolve(root:string){
    const lock=projectLock(root),engine=this.select(lock?.build);
    const range=requiredVersion(root);
    if(lock && lock.version!==engine.version) invalid('版本锁与引擎版本号不匹配');
    if(!compatible(range,engine.version)) invalid('工程需要 '+range+'，请绑定匹配的引擎。');
    return engine;
  }
}
