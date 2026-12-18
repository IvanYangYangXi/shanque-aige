import { test } from 'node:test';
import assert from 'node:assert/strict';
import {createLocalUsage} from '../packages/shanque-cloud/src/local-usage.ts';
import {createAssetCache} from '../packages/sdk/src/asset-cache.ts';
function fixture(denied=false){
  const values=new Map();
  let clock=1800000000000, emit;
  const noop=()=>{};
  const w={Date:{now:()=>clock},document:{addEventListener:noop,removeEventListener:noop},
    location:{origin:'https://example.org'},setTimeout:()=>1,clearTimeout:noop,addEventListener:noop,removeEventListener:noop,
    PerformanceObserver:class {constructor(fn){emit=e=>fn({getEntries:()=>[e]})}observe(){}disconnect(){}},
    localStorage:{getItem:k=>values.get(k),setItem(k,v){if(denied)throw Error();values.set(k,v)},removeItem:k=>values.delete(k)}};
  const stats=createLocalUsage(w,'test');
  return {stats,emit,advance:n=>clock+=n};
}
test('records transfers without query strings or private cloud payloads',async()=>{
 const {stats:s,advance,emit}=fixture();
 const hit=()=>s.measure('cloudbase-rpc','load',async()=>({email:'private@example.org'}));
 await hit();await hit();advance(300000);await hit();
 await assert.rejects(s.measure('cloudbase-rpc','save',async()=>{throw Object.assign(Error('private'),{status:409})}));
 emit({name:'https://example.org/private/port.webp?token=private',duration:7,transferSize:124,decodedBodySize:233});
 emit({name:'https://example.org/sui.glb',transferSize:0,decodedBodySize:233});
 emit({name:'https://example.org/images/x.webp',transferSize:0,decodedBodySize:0});
 emit({name:'https://other.example.org/private.js',transferSize:50});
 const report=s.report();
 assert.equal(report.summary.rpcFiveMinuteWindows,2);
 assert.equal(report.summary.failed,1);assert.equal(report.summary.calls,4);
 assert.equal(report.summary.observedBytes,124);assert.equal(report.summary.browserHits,1);
 assert.equal(report.summary.unknownTransfers,1);assert.ok(!JSON.stringify(report).includes('private'));
 s.toggle(false);await hit();assert.equal(s.report().rows.length,7);
 s.toggle(true);s.clear();assert.equal(s.report().rows.length,0);s.dispose();
});
test('bounded log and expiry when localStorage is full',()=>{
 const {stats:s,advance}=fixture(true);for(let i=0;i<860;i++)s.cache('map','hit');
 assert.equal(s.report().rows.length,800);assert.equal(s.report().persistent,false);
 advance(8*86400000);assert.equal(s.report().rows.length,0);
});
test('join pending work, reuse hits, evict unpinned items and retry errors',async()=>{
 const deleted=[];let count=0;
 const c=createAssetCache({limit:2,dispose:v=>deleted.push(v)});
 const load=k=>c.load(k,async()=>{count++;return k});
 const p=load('A');assert.equal(load('A'),p);await p;await load('A');assert.equal(count,1);
 c.pin(['A']);await load('B');await load('C');assert.deepEqual(deleted,['B']);
 await assert.rejects(c.load('D',async()=>{throw Error('missing')}));
 await load('D');assert.equal(c.size(),2);assert.deepEqual(deleted,['B','C']);
 c.clear();assert.equal(c.size(),0);
});
test('old failed request cannot delete replacement',async()=>{
 const c=createAssetCache({limit:1});const old=c.load('x',async()=>{throw Error('old')});
 c.drop('x');const replacement=c.load('x',async()=>42);
 await assert.rejects(old);assert.equal(await replacement,42);assert.equal(c.load('x',()=>0),replacement);
});
