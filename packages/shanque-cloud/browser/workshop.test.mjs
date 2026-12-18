import {readFileSync} from 'node:fs';
import {test} from 'node:test';
async function check(src){
const assert=(v)=>{if(!v)throw Error('invalid account state')};
const data=new Map(),storage={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
let id='123456',nick='山雀',alias='';
const ok=data=>({data});
const w={cloudbase:{init:()=>({rdb:()=>({rpc:(fn,{player,g,k,op,v,expected})=>{
  assert(fn==='sq_play_v1');
  if(id!==player)return ok({status:401});
  const key=player+':'+(k==='profile'?'workshop':g)+':'+k;
  const prev=data.get(key)||{revision:0,data:null};
  if(op==='load')return ok(prev);
  if(expected!==prev.revision)return ok({status:409});
  const row={revision:expected+1,data:v};data.set(key,row);return ok(row)
}}),auth:()=>({getSession:()=>ok({session:true}),getUser:()=>ok({user:{id,nickname:nick}}),updateUser:x=>{nick=x.nickname;return ok({})}})})},ShanqueCloud:{createGameClient:()=>({auth:{current:async()=>({id})},profile:{get:()=>({id,nickname:nick}),set:n=>nick=n},cloud:{load:()=>({data:{alias},revision:1}),save:d=>alias=d.alias}})}};
new Function('window','location','localStorage','URL',src)(w,{origin:'https://test.org'},storage,URL);
const make=(env,game='a')=>w.ShanQueWorkshop.create({home:'https://test.org/',env,game});
const guest=make('env'), init=w.cloudbase.init;
w.cloudbase.init=()=>({...init(),auth:()=>({getSession:()=>({error:{message:'credentials not found'}})})});
assert(await guest.current()===null); w.cloudbase.init=init;
for(const env of [null,'env']){
const a=make(env);let u=await a.current();assert(u.name===nick);
u=await a.rename(u,'工坊');assert(u.name==='工坊');
u=await a.rename(u,'小鸟',true);assert(u.name==='小鸟');
if(env){
const cloud=a.servicesFor(id).cloud;
await cloud.save({coins:5},0);
assert((await cloud.load()).data.coins===5);
assert(!(await make(env,'b').servicesFor(id).cloud.load()).data);
await cloud.save({coins:6},0).then(()=>assert(false),e=>assert(e.status===409));
id='654321';await cloud.load().then(()=>assert(false),e=>assert(e.status===401));id='123456';
assert((await make(env,'b').current()).name==='工坊');const s=a.localSave(id);await s.save('ok',0);assert((await s.load()).data==='ok');assert(!(await make(env,'b').localSave(id).load()).data)}
u=await a.rename(u,'',true);assert(u.name==='工坊');
id='654321';let failed=false;try{await a.rename(u,'错误')}catch{failed=true}assert(failed);id='123456'
}
}
test('Workshop names, game aliases and account isolation',()=>check(readFileSync(new URL('./workshop.js',import.meta.url),'utf8')));
