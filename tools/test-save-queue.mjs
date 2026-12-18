import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {saveQueue,recoverDraft} from '../packages/sdk/src/save-queue.ts';

const win={};
vm.runInNewContext(readFileSync(new URL('../packages/shanque-cloud/browser/workshop.js',import.meta.url),'utf8'),{window:win});
for(const [name,api] of Object.entries({sdk:{saveQueue,recoverDraft},browser:win.ShanQueWorkshop})){
  function setup(send){
    const store=new Map(),tasks=new Map(),states=[];
    const journal={key:'game:user:slot',storage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)}};
    const queue=api.saveQueue({n:0},3,{journal,send,onState:s=>states.push(s),
      after(ms,fn){tasks.set(fn,ms);return ()=>tasks.delete(fn)}});
    const fire=async()=>{for(const fn of [...tasks.keys()])fn();await new Promise(r=>setImmediate(r))};
    return {store,journal,states,tasks,queue,fire};
  }
  test(name+' coalesces unchanged edits and serializes snapshots',async()=>{
    const sent=[];let release;
    const {queue:q,tasks,store}=setup(async(data,rev)=>{
      sent.push([data.n,rev]);if(rev===3) await new Promise(r=>release=r);return {revision:rev+1};
    });
    q.changed();assert.equal(tasks.size,0);
    q.data.n=1;q.changed();q.data.n=2;q.changed();assert.equal(tasks.size,1);
    const wait=q.flush();q.data.n=3;q.changed();release();assert.equal(await wait,true);
    assert.deepEqual(sent,[[2,3],[3,4]]);assert.equal(store.size,0);
  });
  test(name+' bounds retries, restores draft and supports manual recovery',async()=>{
    let count=0;
    const {queue:q,fire,tasks,journal,store}=setup(async()=>{if(++count<4)throw Error('offline');return {revision:4}});
    q.data.n=1;q.changed();await fire();assert.deepEqual([...tasks.values()],[5000]);
    await fire();assert.deepEqual([...tasks.values()],[30000]);await fire();q.data.n=2;q.changed();
    assert.equal(tasks.size,0);assert.equal(count,3);
    assert.equal(api.recoverDraft({revision:3,data:null},journal,()=>true).data.n,2);
    assert.equal(await q.flush(),true);assert.equal(store.size,0);
  });
  test(name+' conflict retains draft without overwriting cloud',async()=>{
    const {queue:q,states,journal,store,tasks}=setup(async()=>{throw {status:409}});
    q.data.n=4;q.changed();assert.equal(await q.flush(),false);
    assert.equal(states.at(-1),'conflict');assert.equal(tasks.size,0);
    q.data.n=5;q.changed();assert.equal(await q.flush(),false);
    assert.equal(api.recoverDraft({revision:4,data:{n:7}},journal,()=>true).conflict,true);
    assert.equal(store.has(journal.key),false);assert.equal(JSON.parse([...store.values()][0]).data.n,5);
  });
  test(name+' disposal cancels scheduled writes',async()=>{
    const {queue:q,tasks}=setup(()=>assert.fail());
    q.data.n=7;q.changed();q.dispose();assert.equal(tasks.size,0);assert.equal(await q.flush(),false);
  });
}
