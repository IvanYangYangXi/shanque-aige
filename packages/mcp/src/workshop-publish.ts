import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, readFile, readdir, mkdir, copyFile } from 'node:fs/promises';

const exec=promisify(execFile);
let publishing=false;
export function publicationTarget(body:Record<string,unknown>){
  const {repo,env,site}=body;
  if(typeof repo!=='string'||!/^([a-zA-Z0-9][a-zA-Z0-9-]{0,38})\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,79})$/.test(repo))throw Error('请输入 GitHub 所有者/静态网站仓库名');
  if(site!=='pages'&&site!=='cloudbase')throw Error('发布目标无效');
  if(site==='cloudbase'&&(typeof env!=='string'||!/^[-a-z0-9]{4,64}$/.test(env)))throw Error('请检查 CloudBase 环境 ID');
  const [owner,dir]=repo.split('/');
  return {site,repo,env:site==='cloudbase'?String(env):'',dir,url:'https://github.com/'+repo+'.git',target:site==='pages'?'https://'+owner!.toLowerCase()+'.github.io/'+dir+'/':String(env)+' /'+dir+'/'};
}
async function stage(src:string,dst:string){
  await mkdir(dst,{recursive:true});
  for(const item of await readdir(src,{withFileTypes:true})){
    if(item.name==='.git'||item.name==='.github'||item.name==='.nojekyll'||item.name==='.gitattributes')continue;
    if(item.name.startsWith('.')||/^(node_modules|cloudbaserc.*|package(-lock)?\.json|.*\.(?:pem|key|pfx|sql))$/i.test(item.name))throw Error('请选择仅含静态发布文件的仓库');
    const from=path.join(src,item.name),to=path.join(dst,item.name);
    if(item.isDirectory())await stage(from,to);
    else if(item.isFile())await copyFile(from,to);
    else throw Error('发布目录中不能含符号链接');
  }
}
export async function publishWorkshop(body:Record<string,unknown>){
  const t=publicationTarget(body);
  if(publishing)throw Error('已有发布任务正在进行');
  publishing=true;
  let temp:string|undefined;
  try{
    temp=await mkdtemp(path.join(tmpdir(),'shanque-site-'));
    const opts={cwd:temp,windowsHide:true,timeout:240000,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}};
    const git=async(...args:string[])=>{try{return (await exec('git',args,opts)).stdout.trim()}catch{throw Error('Git 操作失败，请检查 GitHub 权限、网络与分支状态')}};
    const sha=(await git('ls-remote','--exit-code',t.url,'refs/heads/main')).split(/\s/)[0];
    if(!sha||!/^[0-9a-f]{40}$/.test(sha))throw Error('无法确认主分支版本');
    if(body.action==='preview')return {sha,target:t.target};
    if(body.action!=='deploy'||body.sha!==sha||body.target!==t.target)throw Error('发布版本或目标已变化，请重新预览');
    const cli=process.env.SHANQUE_TCB_CLI;
    if(t.site==='cloudbase'&&process.env.SHANQUE_TCB_TARGET!==t.env+'/'+t.repo)throw Error('启动 Hub 前请将 SHANQUE_TCB_TARGET 设为 环境ID/所有者/仓库名');
    await git('clone',...(t.site==='pages'?[]:['--depth','1']),'--single-branch','--branch','main',t.url,'site');
    if(await git('-C','site','rev-parse','HEAD')!==sha)throw Error('仓库已更新，请重新确认');
    const site=path.join(temp,'site'),out=path.join(temp,'web');
    await stage(site,out);
    const config=await readFile(path.join(out,'setup.js'),'utf8');
    if(!(await readFile(path.join(out,'index.html'),'utf8')).includes('workshop.js'))throw Error('入口缺少工坊 SDK');
    if(t.site==='pages'){
      if(!config.includes(t.target.split('/')[2]!))throw Error('站点与工坊配置不符');
      await git('-C','site','fetch','origin','refs/heads/gh-pages:refs/remotes/origin/gh-pages');
      await git('-C','site','push','origin',sha+':refs/heads/gh-pages');
    }else{
      if(!config.includes("'"+t.env+"'"))throw Error('环境 ID 与工坊配置不符');
      if(!cli||!path.isAbsolute(cli)||!/[.]m?js$/i.test(cli))throw Error('请设置 SHANQUE_TCB_CLI 为已登录的 CloudBase CLI JavaScript 入口绝对路径');
      try{await exec(process.execPath,[cli,'hosting','deploy',out,'/'+t.dir+'/', '-e',t.env],opts)}
      catch{throw Error('上传未确认，请检查托管文件、CLI 授权及配额')}
    }
    return {sha,target:t.target};
  }finally{
    publishing=false;
    if(temp)await rm(temp,{recursive:true,force:true}).catch(()=>{});
  }
}
