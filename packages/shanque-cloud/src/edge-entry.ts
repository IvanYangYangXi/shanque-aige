// Built for Supabase Edge Runtime. Only the server reads the platform's built-in environment.
import postgres from 'postgres';
import { edgeHandler } from './edge';
import { pgStatement } from './schema';
import { CloudError } from './features';
import type { Store } from './database';
declare const Deno:{env:{get(k:string):string|undefined};serve(handler:(req:Request)=>Promise<Response>):unknown};
const url=Deno.env.get('SUPABASE_URL')!;
const sql=postgres(Deno.env.get('SUPABASE_DB_URL')!,{prepare:false,max:1,idle_timeout:15,connect_timeout:8,onnotice:()=>{}});
const store:Store={
  query:async (text,params=[])=>Array.from(await sql.unsafe(pgStatement(text),params)),
  close:()=>sql.end({timeout:1}),
};
Deno.serve(edgeHandler(store,new URL(url).hostname.split('.')[0],async(mode,email,password)=>{
  const path=mode==='register'?'signup':'token?grant_type=password';
  const response=await fetch(url+'/auth/v1/'+path,{
    method:'POST',headers:{apikey:Deno.env.get('SUPABASE_ANON_KEY')!,'Content-Type':'application/json'},
    body:JSON.stringify({email,password}),signal:AbortSignal.timeout(9000),
  });
  if(response.status===429)throw new CloudError(429,'请求次数过多，请稍后重试');
  if(!response.ok)throw new CloudError(400,mode==='register'?'注册失败，请检查邮箱、密码或邮件配置':'请检查邮箱、密码和邮箱确认状态');
  const data=await response.json();
  if(mode==='register'&&!data.access_token)throw new CloudError(403,'请先在邮箱中确认注册，再回来登录');
  if(!data.access_token||!data.user?.id||data.user.email?.toLowerCase()!==email)throw new CloudError(401,'无法确认账号');
  return {id:data.user.id,name:email,guest:false};
}));
