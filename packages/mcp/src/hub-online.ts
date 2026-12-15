import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { aigeUserDir, CoreError } from '@aige/editor-core';
import { cliFor, type Hub } from './hub';

const exec = promisify(execFile);
const remote = 'https://github.com/IvanYangYangXi/shanque-aige.git';
const fail = (message:string):never => { throw new CoreError('VALIDATION_FAILED', message); };
const semver = /^v?(\d+)\.(\d+)\.(\d+)$/;
export function parseRefs(output:string) {
  const refs = new Map<string,string>();
  for (const line of output.split(/\r?\n/)) {
    const [sha, ref] = line.split(/\s+/);
    if (!/^[0-9a-f]{40}$/.test(sha) || !ref) continue;
    if (ref === 'refs/heads/main') refs.set('main',sha);
    if (!ref.startsWith('refs/tags/')) continue;
    const tag = ref.slice(10).replace(/\^\{\}$/, '');
    if (semver.test(tag) && (!refs.has(tag) || ref.endsWith('^{}'))) refs.set(tag,sha);
  }
  return [...refs].map(([ref,commit])=>({ref,commit})).sort((a,b)=>
    a.ref==='main' ? -1 : b.ref==='main' ? 1 : b.ref.replace(/^v/,'').localeCompare(a.ref.replace(/^v/,''),'en',{numeric:true}));
}

async function run(cwd:string, command:string, args:string[], step:string, timeout=120000){
  const env = {...process.env, GIT_TERMINAL_PROMPT:'0', GCM_INTERACTIVE:'never',
    ELECTRON_SKIP_BINARY_DOWNLOAD:'1', CI:'true', AIGE_HOME:cwd,
    PATH:path.dirname(process.execPath)+path.delimiter+process.env.PATH};
  // Windows 只把固定的 pnpm 命令交给 cmd；分支名、路径等均不拼进 shell。
  if(command==='pnpm' && process.platform==='win32'){
    command='cmd.exe'; args=['/d','/c','pnpm.cmd',...args];
  }
  try {
    const r=await exec(command,args,{cwd,env,timeout,windowsHide:true,maxBuffer:8*1024*1024,encoding:'utf8'});
    return r.stdout.trim();
  } catch (e) {
    const err=e as NodeJS.ErrnoException & {killed?:boolean};
    return fail(step+'失败：'+(err.killed?'操作超时':err.code==='ENOENT'?'未找到 '+command:
      command==='git'?'请检查 Git、网络与仓库访问权限':'请检查 Node.js 24+、pnpm 12、依赖源与磁盘空间'));
  }
}

export class OnlineEngines {
  progress='';
  private installing=false;
  constructor(private hub:Hub){}
  async catalog(){
    const refs=parseRefs(await run(this.hub.home,'git',['ls-remote',remote,'refs/heads/main','refs/tags/*'],'查询 GitHub',30000));
    if(!refs.length) fail('GitHub 没有可用的版本');
    const engines=this.hub.engines();
    return refs.map(r=>({...r,installed:engines.find(e=>e.commit===r.commit && e.available)?.build}));
  }
  async install(ref:string,commit:string){
    if(this.installing) return fail('已有引擎正在安装，请稍后再试');
    this.installing=true;
    let dir:string|undefined;
    try {
      this.progress='核对 GitHub 版本';
      const item=(await this.catalog()).find(r=>r.ref===ref && r.commit===commit);
      if(!item) return fail('远端版本已变化，请重新检查更新');
      if(item.installed) return this.hub.select(item.installed);
      if(Number(process.versions.node.split('.')[0])<24) fail('在线安装需要 Node.js 24 或更高版本');
      const dest=path.join(aigeUserDir(),'engines');
      await mkdir(dest,{recursive:true});
      // pnpm 在 Windows 上可能创建绝对路径的目录联接，直接在独立的最终目录构建。
      dir=await mkdtemp(path.join(dest,commit.slice(0,12)+'-'));
      this.progress='下载源码 · '+commit.slice(0,10);
      await run(dir,'git',['init','--quiet'],this.progress);
      await run(dir,'git',['fetch','--quiet','--no-tags','--depth=1',remote,commit],this.progress);
      if(await run(dir,'git',['rev-parse','FETCH_HEAD'],this.progress)!==commit) fail('下载的提交与所选版本不符');
      await run(dir,'git',['checkout','--quiet','--detach',commit],this.progress);
      const pkg=JSON.parse(await readFile(path.join(dir,'package.json'),'utf8'));
      if(pkg.name!=='aige' || typeof pkg.version!=='string' || !/^\d+\.\d+\.\d+$/.test(pkg.version) || (ref!=='main' && ref.replace(/^v/,'')!==pkg.version)) fail('引擎清单不正确');
      this.progress='按锁文件安装依赖';
      await run(dir,'pnpm',['install','--frozen-lockfile','--ignore-scripts','--prefer-offline'],this.progress,600000);
      this.progress='构建 CLI 与编辑器';
      await run(dir,process.execPath,['tools/build.mjs'],this.progress,300000);
      this.progress='验证引擎';
      if(await run(dir,process.execPath,[cliFor(dir),'version'],this.progress)!==pkg.version) fail('CLI 版本与引擎清单不符');
      const engine=this.hub.register(dir,'GitHub · '+ref+' · '+commit.slice(0,8),{ref,commit});
      dir=undefined;
      return engine;
    } finally {
      try { if(dir) await rm(dir,{recursive:true,force:true,maxRetries:3}); }
      finally { this.installing=false;this.progress=''; }
    }
  }
}
