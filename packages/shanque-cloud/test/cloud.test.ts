import { afterEach, expect, test } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase, postgresStore, type Store } from '../src/database';
import { action } from '../src/features';
import { parseSettings } from '../src/config';

let store:Store|undefined, folder:string|undefined;
afterEach(async()=>{
  await store?.close();
  if(folder) await rm(folder,{recursive:true,force:true});
  store=undefined;folder=undefined;
});
test.each(['postgres','sqlite'])('%s: shared identity, game-specific data, ties and daily claims',async(driver)=>{
  if(driver==='postgres'){
    const pg=new PGlite();
    store=await postgresStore(async(sql,args)=>(await pg.query<Record<string,unknown>>(sql,args)).rows,()=>pg.close());
  } else {
    folder=await mkdtemp(path.join(tmpdir(),'sq-cloud-'));
    store=await openDatabase(folder);
  }
  const a=crypto.randomUUID(),b=crypto.randomUUID(),c=crypto.randomUUID();
  for(const uid of [a,b,c])await store.query('INSERT INTO users VALUES(?,?,0,NULL,NULL)',[uid,'private-'+uid]);
  const call=(game:string,route:string,body?:Record<string,unknown>,uid:string=a)=>
    action(store!,parseSettings({enabled:true},game),uid,route,!!body,body??{});
  await call('one','save/main',{data:{coins:51},revision:0});
  expect(await call('two','save/main')).toMatchObject({revision:0,data:null});
  expect(await call('one','save/main',undefined,b)).toMatchObject({revision:0,data:null});
  await expect(call('one','save/main',{data:{coins:10},revision:0})).rejects.toMatchObject({status:409});
  expect(await call('one','profile',{nickname:'小雀',avatar:'🐦'})).toMatchObject({nickname:'小雀'});
  expect(await call('two','profile')).toMatchObject({nickname:'小雀'});
  await call('one','friends',{id:b});
  expect(await call('two','friends',undefined,b)).toMatchObject([{status:'received'}]);
  expect(await call('two','friends',{id:a},b)).toMatchObject([{status:'friend'}]);
  expect(await call('one','friends',{id:b,remove:true})).toEqual([]);
  const board='fast';
  for(const [uid,score] of [[a,110],[a,2],[b,110],[c,28]] as const)await call('one','rank/submit',{board,score},uid);
  const top=await call('one','rank/top',{board});
  expect(top).toMatchObject([{rank:1,score:110},{rank:1,score:110},{rank:3,score:28}]);
  expect(JSON.stringify(top)).not.toContain('private-');
  expect(await call('two','rank/top',{board})).toEqual([]);
  expect(await call('one','rank/me',{board},c)).toMatchObject({entry:{rank:3}});
  await expect(action(store!,parseSettings({},'one'),a,'rank/submit',true,{board,score:900},()=>false)).rejects.toMatchObject({status:422});
  await expect(action(store!,parseSettings({features:{leaderboard:false}},'one'),a,'rank/top',true,{board})).rejects.toMatchObject({status:403});
  expect(await call('one','checkin',{})).toMatchObject({claimed:true,days:1});
  expect(await call('one','checkin',{})).toMatchObject({claimed:false,days:1});
  expect(await call('two','checkin',{})).toMatchObject({claimed:true,days:1});
  expect(await call('one','stats',{metric:'plays',amount:2})).toEqual({plays:2});
  expect(await call('one','stats',{metric:'plays'})).toEqual({plays:3});
  expect(await call('two','stats')).toEqual({});
  await call('one','achievements',{badge:'first'});
  expect(await call('one','achievements',{badge:'first'})).toHaveLength(1);
  expect(await call('two','achievements')).toHaveLength(0);
},30000);
