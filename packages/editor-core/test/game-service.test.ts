import { afterEach, expect, test, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { serveStatic, serveCloud, type StaticServer } from '../src/product/static-server';

let server: StaticServer | undefined, root: string;
afterEach(async () => {
  await server?.close(); vi.unstubAllEnvs();
  if (root) await rm(root,{recursive:true,force:true});
});

test('accounts survive restart; saves belong to one player and reject stale revisions',async()=>{
  root=await mkdtemp(path.join(tmpdir(),'aige-accounts-'));
  const site=path.join(root,'web');
  await mkdir(site);
  await writeFile(path.join(site,'game-services.json'),'{"accounts":true}');
  vi.stubEnv('AIGE_DATABASE_URL','');
  vi.stubEnv('AIGE_DATA_DIR',path.join(root,'db'));
  server=await serveStatic(site);
  function client(){
    let cookie='';
    return async (url:string, body?:unknown, status=200)=>{
      const res=await fetch(server!.url+'api/game/'+url,{
        method:body?'POST':'GET',headers:{cookie,'content-type':'application/json'},
        body:body?JSON.stringify(body):undefined,
      });
      expect(res.status).toBe(status);
      const update=res.headers.get('set-cookie');
      if(update) {expect(update.includes('HttpOnly')).toBe(true);cookie=update.split(';')[0];}
      return await res.json() as any;
    };
  }
  const a=client(),b=client(),credentials={name:'山雀01',password:randomUUID()};
  const first=await a('register',credentials);
  expect(Object.keys(first).sort()).toEqual(['guest','id','name']);
  const save={revision:0,data:{coins:202},owner:first.id};
  const {revision}=await a('save/main',save);
  expect(revision).toBe(1);
  await a('save/main',save,409);
  await b('register',credentials,409);
  const guest=await b('guest',{});
  expect(guest.guest).toBe(true);
  expect((await b('save/main')).data).toBeNull();
  await b('save/main',save,409);
  await a('logout',{});
  expect((await a('me')).user).toBeNull();
  await a('save/main',undefined,401);
  await server.close();server=await serveStatic(site);
  await a('login',{...credentials,password:randomUUID()},401);
  await a('login',credentials);
  expect((await a('save/main')).data).toEqual({coins:202});
  expect((await a('save/main',{...save,revision})).revision).toBe(2);
  expect((await b('save/main')).data).toBeNull();
});

test('shared host routes only registered games and enforces per-game switches',async()=>{
  root=await mkdtemp(path.join(tmpdir(),'aige-shared-'));
  vi.stubEnv('AIGE_DATABASE_URL','');
  const sites=[];
  for(const gameId of ['first','second']){
    const site=path.join(root,gameId);
    await mkdir(site);sites.push(site);
    await writeFile(path.join(site,'game.json'),JSON.stringify({displayName:gameId,cloud:{gameId,features:{leaderboard:gameId==='first'}}}));
    await writeFile(path.join(site,'index.html'),gameId);
  }
  const opts={dataDir:path.join(root,'data'),origins:{first:['https://play.example.org']}};
  await expect(serveCloud([sites[0],sites[0]],0,'127.0.0.1',opts)).rejects.toThrow('重复');
  server=await serveCloud(sites,0,'127.0.0.1',opts);
  const api=server.url+'api/game/';
  expect(await (await fetch(server.url+'g/second/')).text()).toBe('second');
  const login=await fetch(api+'first/guest',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
  const user=await login.json();
  const cookie=login.headers.get('set-cookie')!.split(';')[0];
  const request=(route:string,body?:unknown)=>fetch(api+route,{method:body?'POST':'GET',headers:{cookie,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
  expect(await (await request('second/me')).json()).toEqual({user});
  expect((await request('other/me')).status).toBe(404);
  expect((await request('first/save/main',{gameId:'second',revision:0,data:1})).status).toBe(200);
  expect(await (await request('second/save/main')).json()).toMatchObject({revision:0,data:null});
  expect((await request('second/rank/top',{board:'points'})).status).toBe(403);
  const preflight={method:'OPTIONS',headers:{origin:'https://play.example.org'}};
  expect((await fetch(api+'first/me',preflight)).status).toBe(204);
  expect((await fetch(api+'second/me',preflight)).status).toBe(403);
});
