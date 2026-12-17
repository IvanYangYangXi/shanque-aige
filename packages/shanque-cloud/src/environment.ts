import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { ADDRCONFIG } from 'node:dns';
import { lookup } from 'node:dns/promises';
import path from 'node:path';
import postgres from 'postgres';
import { connectionPlan } from './connect';

export function databaseTarget(ref:string, value:string){
  connectionPlan(ref);
  let u:URL;
  try{u=new URL(value);}catch{throw new Error('请填写有效的数据库连接。');}
  const direct=u.hostname==='db.'+ref+'.supabase.co'&&u.username==='postgres';
  const pool=/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(u.hostname)&&u.username==='postgres.'+ref;
  if(!['postgres:','postgresql:'].includes(u.protocol)||(!direct&&!pool)||!u.password||
     u.port!=='5432'||u.pathname!=='/postgres'||u.hash||u.search!=='?sslmode=verify-full')
    throw new Error('请使用当前项目的直连或 Session pooler（5432）和 verify-full。');
  return u.href;
}
export async function checkDatabaseEnvironment(ref:string){
  const url=databaseTarget(ref,process.env.AIGE_DATABASE_URL??'');
  try{
    const sql=postgres(url,{max:1,connect_timeout:10,prepare:false,ssl:'verify-full',onnotice:()=>{}});
    try{await sql.unsafe('SELECT 1');}finally{await sql.end({timeout:1});}
  }catch(e){
    const code=(e as {code?:string}).code;
    if(code==='28P01')throw new Error('数据库密码不正确。');
    if(code&&['ENOTFOUND','EAI_AGAIN','ENETUNREACH','EHOSTUNREACH','ETIMEDOUT','CONNECT_TIMEOUT','ECONNREFUSED'].includes(code))
      throw new Error('数据库地址不可达。');
    throw new Error('未能连接数据库，请检查主机、密码、网络和 TLS 证书。');
  }
}

export interface SetupOptions {
  ref:string; origin:string; dirs:string[]; readOnly?:boolean; returnUrl?:string;
}
export async function openCloudSetup(home:string,options:SetupOptions,waitForClose=false){
  const {ref,origin,returnUrl,dirs}=options;
  if(!dirs.length)throw new Error('请指定至少一个游戏工程或 Web 构建目录。');
  const plan=connectionPlan(ref,'other',!!options.readOnly);
  if(origin){
    const u=new URL(origin);
    if(u.origin!==origin||!(u.protocol==='https:'||u.protocol==='http:'&&['localhost','127.0.0.1'].includes(u.hostname)))
      throw new Error('请填写站点来源（协议和域名，不含路径）。');
  }
  if(returnUrl&&(!returnUrl.startsWith(origin+'/')||new URL(returnUrl).origin!==origin||!/^\/[a-zA-Z0-9_/-]+$/.test(returnUrl.slice(origin.length))))
    throw new Error('请填写同一站点的确认页地址，不含参数。');
  if(process.platform!=='win32')throw new Error('原生配置窗口目前支持 Windows。其他平台可使用 cloud authorize --env 或浏览器 OAuth。');
  const dist=path.resolve(home,'packages/cli/dist'), script=path.join(dist,'cloud-setup.ps1');
  await access(script);
  // Use the local resolver's configured address families; never try passwords against guessed regions.
  const direct=await Promise.race([
    lookup('db.'+ref+'.supabase.co',{hints:ADDRCONFIG}).then(()=>true,()=>false),
    new Promise<boolean>(resolve=>setTimeout(()=>resolve(false),1800).unref()),
  ]);
  const config={ref,origin,returnUrl,direct,dirs:dirs.map(d=>path.resolve(d)),readOnly:!!options.readOnly,
    mcp:plan.url,node:process.execPath,cli:path.join(dist,'aige.mjs')};
  const shell=path.join(process.env.SystemRoot??'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
  await new Promise<void>((resolve,reject)=>{
    const child=spawn(shell,['-NoProfile','-NonInteractive','-STA','-WindowStyle','Hidden','-File',script],{
      windowsHide:true,stdio:['ignore','pipe','ignore'],
      env:{...process.env,AIGE_SETUP_OPTIONS:JSON.stringify(config)}
    });
    const fail=()=>reject(new Error('无法启动配置窗口，请检查 Windows PowerShell 和脚本执行策略。'));
    child.once('error',fail);
    child.once('exit',fail);
    child.stdout.once('data',data=>{
      if(String(data).trim()!=='ready')return fail();
      child.off('exit',fail);
      child.stdout.destroy();
      if(waitForClose)child.once('exit',()=>resolve());
      else{child.unref();resolve();}
    });
  });
  return {opened:true,ref};
}
