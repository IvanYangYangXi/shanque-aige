import { expect, test, vi } from 'vitest';
import { databaseTarget, openCloudSetup } from '../src/environment';
import { runSupabaseEnv } from '../src/oauth';

const ref='abcdefghijklmnopqrst',origin='https://games.example.org';
const options={ref,origin,dirs:['game']};
test('only supported TLS database addresses for the selected project are accepted',()=>{
  const target=(host:string,user='postgres')=>'postgresql://'+user+':test%40only@'+host+':5432/postgres?sslmode=verify-full';
  const pool=target('aws-1-example.pooler.supabase.com','postgres.'+ref);
  const direct=target('db.'+ref+'.supabase.co');
  expect(databaseTarget(ref,pool)).toBe(pool);
  expect(databaseTarget(ref,direct)).toBe(direct);
  for(const value of [direct.replace(ref,'other'),pool.replace(ref,'other'),pool.replace('5432','6543'),
      pool.replace('verify-full','disable'),pool+'&host=example.org',pool.replace('.com:','.com.example.org:'),'not-a-url']){
    expect(()=>databaseTarget(ref,value)).toThrow();
    expect(()=>databaseTarget(ref,value)).not.toThrow(/test%40only/);
  }
});
test('reject invalid public wizard parameters before opening any window',async()=>{
  await expect(openCloudSetup('',{...options,dirs:[]})).rejects.toThrow('游戏');
  await expect(openCloudSetup('',{...options,origin:origin+'/path'})).rejects.toThrow('来源');
  for(const returnUrl of ['https://other.example.org/',origin+'/confirm/?code=x',origin+'/a/../b']){
    await expect(openCloudSetup('',{...options,returnUrl})).rejects.toThrow('确认页');
  }
});
test('environment mode never silently opens OAuth or sends a request when unconfigured',async()=>{
  const send=vi.fn();
  vi.stubGlobal('fetch',send);
  vi.stubEnv('SUPABASE_ACCESS_TOKEN','');
  try{
    await expect(runSupabaseEnv({ref,origins:[origin],games:[{gameId:'game'}],code:'',name:'test',readOnly:true})).rejects.toThrow('SUPABASE_ACCESS_TOKEN');
    expect(send).not.toHaveBeenCalled();
  }finally{vi.unstubAllEnvs();vi.unstubAllGlobals();}
});

test('environment mode uses the scoped remote MCP and only reads metadata in read-only mode',async()=>{
  const invoked:string[]=[];
  const auth='sbp_'+crypto.randomUUID();
  const responses:Record<string,unknown>={get_project_url:{url:'https://'+ref+'.supabase.co'},list_migrations:[],list_edge_functions:[]};
  let scoped=true;
  vi.stubEnv('SUPABASE_ACCESS_TOKEN',auth);
  vi.stubGlobal('fetch',async(input:URL|string,init:RequestInit)=>{
    const url=new URL(input);
    scoped &&= url.origin==='https://mcp.supabase.com' && url.searchParams.get('project_ref')===ref &&
      url.searchParams.get('read_only')==='true' && new Headers(init.headers).get('authorization')==='Bearer '+auth;
    if(init.method!=='POST')return new Response(null,{status:405});
    const {id,method,params}=JSON.parse(String(init.body));
    if(id===undefined)return new Response(null,{status:202});
    let result;
    if(method==='initialize')result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'test',version:'1'}};
    else if(method==='tools/list')result={tools:Object.keys(responses).map(name=>({name,inputSchema:{type:'object'}}))};
    else if(method==='tools/call'){
      invoked.push(params.name);
      result={content:[{type:'text',text:JSON.stringify(responses[params.name])}]};
    }
    return Response.json({jsonrpc:'2.0',id,result});
  });
  try{
    const result=await runSupabaseEnv({ref,origins:[origin],games:[{gameId:'game'}],code:'',name:'test',readOnly:true});
    expect(result.readOnly).toBe(true);
    expect(scoped).toBe(true);
    expect(invoked).toEqual(Object.keys(responses));
  }finally{vi.unstubAllEnvs();vi.unstubAllGlobals();}
});
