import { expect, test, vi } from 'vitest';
import { X509Certificate } from 'node:crypto';
import postgres from 'postgres';
import { databaseTls, supabaseRoot } from '../src/supabase-tls';
import { databaseFailure, databaseTarget, openCloudSetup } from '../src/environment';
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

test('the actual pg driver verifies the Supabase host and trusts its production CA only on Supabase',async()=>{
  const root=new X509Certificate(supabaseRoot);
  expect(root.ca&&root.verify(root.publicKey)).toBe(true);
  expect(root.fingerprint256).toBe('80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA');
  for(const host of ['aws-1-ap-southeast-1.pooler.supabase.com','db.'+ref+'.supabase.co']){
    const address=(h:string)=>'postgresql://postgres@'+h+':5432/postgres?sslmode=verify-full';
    const url=address(host),sql=postgres(url,{...databaseTls(url),prepare:false});
    try{
      expect(sql.options.ssl).toMatchObject({rejectUnauthorized:true,servername:host,ca:expect.arrayContaining([supabaseRoot])});
      expect(databaseTls(address(host+'.example.org'))).toEqual({});
    }finally{await sql.end();}
  }
});
test('database diagnostics separate certificate, network, password and project failures without exposing server details',()=>{
  for(const [code,detail,expected] of [
    ['SELF_SIGNED_CERT_IN_CHAIN','','DB_TLS'],['ERR_TLS_CERT_ALTNAME_INVALID','','DB_TLS'],
    ['28P01','','DB_PASSWORD'],['ENOTFOUND','','DB_DNS'],['ETIMEDOUT','','DB_NETWORK'],
    ['XX000','Tenant or user not found','DB_POOL'],['XX000','','DB_UNKNOWN']
  ]){
    const error=databaseFailure({code,message:detail+' private account details'});
    expect(error.message).toContain('['+expected+']');
    expect(error.message).not.toContain('private account details');
  }
});
