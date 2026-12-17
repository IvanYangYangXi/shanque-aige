import { expect, test, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { detectPlatform, connectionPlan, platforms } from '../src/connect';
import { migration } from '../src/deployment';
import { pgStatement } from '../src/schema';
import type { Authenticate } from '../src/email';
import { edgeHandler } from '../src/edge';
import { deployWithMcp } from '../src/oauth';

const ref='abcdefghijklmnopqrst',origin='https://play.example.org';
const opts={ref,games:[{gameId:'first'},{gameId:'second'}],origins:[origin],name:'test',code:'example'};
test('platform detection uses the host client, with explicit project scope and read-only support',()=>{
  expect(detectPlatform('Light AI Desktop')).toBe('lightai');
  expect(detectPlatform('WorkBuddy/1.0')).toBe('workbuddy');
  expect(detectPlatform('custom')).toBe('other');
  for(const p of platforms){
    const plan=connectionPlan(ref,p,true);
    const query=new URL(plan.url).searchParams;
    expect(query.get('project_ref')).toBe(ref);
    expect(query.get('read_only')).toBe('true');
  }
  expect(()=>connectionPlan(ref+'&x=1')).toThrow();
  expect(()=>migration(ref,opts.games,[origin+'/game'])).toThrow();
});
test('a different project, read-only mode or existing custom function cannot trigger deployment',async()=>{
  const invoke=vi.fn(async(name:string):Promise<unknown>=>name==='get_project_url'?{url:'https://other.supabase.co'}:[]);
  await expect(deployWithMcp(opts,invoke)).rejects.toThrow('目标不符');
  expect(invoke).toHaveBeenCalledTimes(1);
  invoke.mockImplementation(async name=>name==='get_project_url'?{url:connectionPlan(ref).api}:name==='list_edge_functions'?[{slug:'shanque-cloud'}]:[]);
  await expect(deployWithMcp(opts,invoke)).rejects.toThrow('同名');
  expect(await deployWithMcp({...opts,readOnly:true},invoke)).toMatchObject({readOnly:true});
  expect(invoke.mock.calls.map(call=>call[0])).not.toContain('apply_migration');
  expect(invoke.mock.calls.map(call=>call[0])).not.toContain('deploy_edge_function');
});
test('Supabase migration and Edge HTTP contract with a PostgreSQL database and simulated email identity',async()=>{
  const pg=new PGlite();
  try{
    const query=migration(ref,opts.games,[origin]);
    await pg.exec(query);await pg.exec(query);
    const auth=vi.fn<Authenticate>(async mode=>mode==='resend'?null:({id:crypto.randomUUID(),name:'player@example.org',guest:false}));
    const handler=edgeHandler({query:async(text,args)=>(await pg.query<Record<string,unknown>>(pgStatement(text),args)).rows,close:()=>pg.close()},ref,auth);
    let cookie='';
    const req=async (path:string,body?:unknown,source=origin)=>{
      const result=await handler(new Request(connectionPlan(ref).endpoint+'/api/game/'+path,{
        headers:{origin:source,cookie,'content-type':'application/json'},method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,
      }));
      const set=result.headers.get('set-cookie');
      if(set)cookie=set.split(';')[0];
      return {status:result.status,data:await result.json(),origin:result.headers.get('access-control-allow-origin')};
    };
    expect((await req('first/health')).origin).toBe(origin);
    expect((await req('first/health',undefined,'https://other.example.org')).status).toBe(403);
    expect((await req('first/register',{name:'12345678900'})).status).toBe(400);
    expect(auth).not.toHaveBeenCalled();
    const resend = {name:' Player@example.org ',confirmPath:'/games/confirm/'};
    expect((await req('first/resend',resend,'https://other.example.org')).status).toBe(403);
    expect((await req('first/resend',{name:'invalid'})).status).toBe(400);
    expect(auth).not.toHaveBeenCalled();
    const accepted = await req('first/resend',resend);
    expect(accepted.status).toBe(200);
    expect(accepted.data).toEqual({ok:true});
    expect(auth).toHaveBeenCalledTimes(1);
    expect(auth).toHaveBeenCalledWith('resend','player@example.org','',origin+'/games/confirm/');
    expect(cookie).toBe('');
    expect((await req('first/me')).data.user).toBeNull();
    const user=await req('first/login',{name:'player@example.org',password:crypto.randomUUID()});
    expect(user.status).toBe(200);
    expect((await req('second/me')).data.user).toEqual(user.data);
    expect((await req('first/save/main',{revision:0,data:{coins:42}})).status).toBe(200);
    expect((await req('second/save/main')).data.data).toBeNull();
    expect((await req('first/save/main')).data.data).toEqual({coins:42});
    expect((await req('first/save/main',{revision:0,data:{coins:11}})).status).toBe(409);
    expect((await req('first/rank/submit',{board:'wealth',score:42})).data.entry.rank).toBe(1);
    expect((await req('second/rank/top',{board:'wealth'})).data).toEqual([]);
    await req('first/logout',{});
    expect((await req('second/save/main')).status).toBe(401);
    expect((await req('first/guest',{})).data.guest).toBe(true);
  }finally{await pg.close();}
});
