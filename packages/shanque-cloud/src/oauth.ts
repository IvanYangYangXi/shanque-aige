import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { connectionPlan } from './connect';
import { checkHealth, functionInput, migration, type GameBinding } from './deployment';

export interface DeployOptions {
  previousSha256?:string; ref:string; games:GameBinding[]; origins:string[]; code:string; name:string; readOnly?:boolean;
}
export type Invoke=(tool:string,args:Record<string,unknown>)=>Promise<unknown>;
export async function deployWithMcp(opts:DeployOptions,invoke:Invoke) {
  const plan=connectionPlan(opts.ref);
  const info=await invoke('get_project_url',{});
  const address=typeof info==='string'?info:(info as {url?:string})?.url;
  if(address?.replace(/\/$/,'')!==plan.api)throw new Error('授权项目与目标不符，未写入。');
  const items=(r:unknown,key:string):Record<string,unknown>[]=>{
    const data=Array.isArray(r)?r:(r as Record<string,unknown>)?.[key];
    if(!Array.isArray(data))throw new Error('无法确认云端资源列表，已停止。');
    return data;
  };
  const history=items(await invoke('list_migrations',{}),'migrations');
  const functions=items(await invoke('list_edge_functions',{}),'functions');
  const fn=functionInput(opts.code);
  const existing=functions.find(x=>x.slug===fn.name||x.name===fn.name);
  const applied=history.some(x=>x.name===opts.name);
  if(opts.readOnly)return {ref:opts.ref,readOnly:true,applied,hasFunction:!!existing};
  const query=migration(opts.ref,opts.games,opts.origins);
  // An upgrade is allowed only when the operator provided an exact hash of the previously deployed file.
  let deploy=!existing;
  if(existing){
    const old=await invoke('get_edge_function',{function_slug:fn.name}) as {files?:Array<{content?:string}>;verify_jwt?:boolean};
    const current=old?.files?.length===1?old.files[0].content:undefined;
    if(old?.verify_jwt!==false||!current)throw new Error('已有同名函数且无法核对入口，未覆盖。');
    if(current.trim()!==opts.code.trim()){
      const hash=createHash('sha256').update(current).digest('hex');
      if(!opts.previousSha256||hash!==opts.previousSha256)throw new Error('已有同名函数且代码与预期版本不符，未覆盖。');
      deploy=true;
    }
  }
  if(!applied)await invoke('apply_migration',{name:opts.name,query});
  if(deploy)await invoke('deploy_edge_function',fn);
  for(const game of opts.games)for(const origin of opts.origins){
    const result=await checkHealth(opts.ref,game.gameId,origin);
    if(!result.healthy)throw new Error('已提交部署，但健康检查未通过。请稍后执行 cloud verify，不要重复提交。');
  }
  return {ref:opts.ref,healthy:true,endpoint:plan.endpoint};
}

/** Explicit opt-in for operator-managed environments; never fall back from OAuth silently. */
export async function runSupabaseEnv(opts:DeployOptions){
  const token=process.env.SUPABASE_ACCESS_TOKEN?.trim();
  if(!token||!/^sbp_[a-zA-Z0-9_-]+$/.test(token))
    throw new Error('请在本机环境变量 SUPABASE_ACCESS_TOKEN 设置 Supabase 个人访问令牌。');
  if(!opts.readOnly)migration(opts.ref,opts.games,opts.origins);
  try{
    return await runClient(opts,{requestInit:{headers:{Authorization:'Bearer '+token},redirect:'error'}});
  }catch(e){
    const msg=(e as Error).message??'';
    if(/^(已有同名函数|已提交部署|当前授权没有工具|授权项目与目标不符|无法确认云端资源列表)/.test(msg))throw e;
    throw new Error('Supabase 环境授权未完成，请检查令牌有效期、项目权限、网络及云端部署状态。');
  }
}

async function runClient(opts:DeployOptions,transportOptions:ConstructorParameters<typeof StreamableHTTPClientTransport>[1]){
  const plan=connectionPlan(opts.ref,'other',opts.readOnly);
  const client=new Client({name:'Shanque Cloud',version:'0.2.0'});
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(plan.url),transportOptions));
    const {tools}=await client.listTools();
    return await deployWithMcp(opts,async(name,args)=>{
      const tool=tools.find(t=>t.name===name);
      if(!tool)throw new Error('当前授权没有工具 '+name+'。请核对授权范围。');
      if(tool.inputSchema.properties?.project_id)args.project_id=opts.ref;
      if(name==='get_edge_function'&&tool.inputSchema.properties?.slug){
        args.slug=args.function_slug;delete args.function_slug;
      }
      const result=await client.callTool({name,arguments:args},undefined,{timeout:60000});
      if(result.isError)throw new Error(name+' 未成功。请核对项目权限和已部署状态。');
      const first=(result.content as {text?:string}[])?.[0]?.text;
      if(!first)return result.structuredContent;
      try{return JSON.parse(first);}catch{return first;}
    });
  }finally{await client.close().catch(()=>{});}
}

// A single in-memory OAuth session. The platform's connector is preferred when available.
export async function startSupabaseOAuth(opts:DeployOptions) {
  const plan=connectionPlan(opts.ref,'other',!!opts.readOnly);
  if(!opts.readOnly)migration(opts.ref,opts.games,opts.origins);
  const state=randomBytes(32).toString('hex');
  let metadata:Awaited<ReturnType<OAuthClientProvider['clientInformation']>>;
  let tokens:Awaited<ReturnType<OAuthClientProvider['tokens']>>;
  let verifier='',redirect='',base='',started=false,finished=false;
  let complete!:(value:{ok:boolean;message:string})=>void;
  const done=new Promise<{ok:boolean;message:string}>(r=>{complete=r;});
  const provider:OAuthClientProvider={
    get redirectUrl(){return base+'/callback';},
    get clientMetadata(){return {client_name:'Shanque Cloud · 山雀云',redirect_uris:[base+'/callback'],
      grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'none'};},
    state:()=>state,clientInformation:()=>metadata,saveClientInformation:value=>{metadata=value;},
    tokens:()=>tokens,saveTokens:value=>{tokens=value;},
    codeVerifier:()=>verifier, saveCodeVerifier:value=>{verifier=value;},
    redirectToAuthorization:url=>{
      if(url.protocol!=='https:'||!['api.supabase.com','supabase.com','mcp.supabase.com'].includes(url.hostname))
        throw new Error('授权地址不是 Supabase 官方站点');
      redirect=url.href;
    },
  };
  const server=http.createServer(async(req,res)=>{
    const end=(status:number,text:string)=>{
      res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
      res.end(text);
    };
    if('http://'+req.headers.host!==base||req.method!=='GET')return end(403,'无效请求');
    const u=new URL(req.url??'/',base);
    if(u.pathname==='/start'&&!started&&redirect){
      res.writeHead(302,{Location:redirect,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});res.end();return;
    }
    if(u.pathname!=='/callback'||started||u.searchParams.get('state')!==state)return end(400,'授权流程无效或已结束');
    started=true;clearTimeout(expire);
    const code=u.searchParams.get('code');
    let ok=false,message='未完成授权，没有提交部署。';
    if(code){
      let stage='授权';
      try{
        const result=await auth(provider,{serverUrl:plan.url,authorizationCode:code});
        if(result!=='AUTHORIZED')throw new Error();
        redirect='';verifier='';stage='MCP';
        const status=await runClient(opts,{authProvider:provider});
        ok=true;
        message='山雀云 · '+opts.ref+(status.readOnly?' 已完成只读核对。':' 服务已部署并通过健康检查：'+plan.endpoint);
      }catch(e){
        const msg=(e as Error).message??'';
        message=stage==='MCP'&&/^(已有同名函数|已提交部署|当前授权没有工具|授权项目与目标不符|无法确认云端资源列表)/.test(msg)
          ?msg:stage+' 未完成。请在当前平台核对 Supabase 授权、迁移历史和函数状态。';
      }
    }
    end(ok?200:400,message);
    finish(ok,message);
  });
  function finish(ok:boolean,message:string){
    if(finished)return;
    finished=true;clearTimeout(expire);tokens=undefined;metadata=undefined;verifier='';redirect='';
    server.close();complete({ok,message});
  }
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  base='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const expire=setTimeout(()=>finish(false,'授权已超时，请重新发起。'),10*60*1000);
  try{
    await auth(provider,{serverUrl:plan.url});
    if(!redirect)throw new Error();
  }catch{
    finish(false,'无法启动 Supabase MCP OAuth');
    throw new Error('无法启动 Supabase MCP OAuth，请检查网络或改用当前 Agent 的官方连接器。');
  }
  return {url:base+'/start',done,close:()=>{if(!started)finish(false,'已取消授权');}};
}
