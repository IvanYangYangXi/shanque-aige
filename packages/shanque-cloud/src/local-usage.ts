/** Local-only diagnostic samples. Never store requests, responses, credentials or account IDs. */
type Sample = {
  at:number; app:string; kind:'cloud'|'asset'|'cache'; name:string; ms:number;
  status:number; bytes:number|null; source:string;
};
export function createLocalUsage(w:Window & typeof globalThis, app:string) {
  const key='sq.usage.v1', limit=800, ttl=7*86400000;
  const pending:Sample[]=[];
  let volatile:Sample[]=[], timer:number|undefined, closed=false, persistent=true;
  const safe=(s:string)=>/^[a-zA-Z0-9._-]{1,80}$/.test(s)?s:'other';
  const now=()=>w.Date.now();
  function read():Sample[] {
    let rows:Sample[]=[];
    try {
      const raw=JSON.parse(w.localStorage.getItem(key)||'[]');
      if(Array.isArray(raw))rows=raw;
    } catch { persistent=false; }
    return [...rows,...volatile].filter(r=>r && r.at>now()-ttl).slice(-limit);
  }
  let enabled=true;
  try {enabled=w.localStorage.getItem(key+'.off')!=='1'}catch{persistent=false}
  function flush(){
    if(timer!==undefined)w.clearTimeout(timer);
    timer=undefined;
    if(!pending.length)return;
    const rows=[...read(),...pending].slice(-limit);
    try {
      if(w.localStorage.getItem(key+'.off')==='1'){pending.length=0;enabled=false;return}
      w.localStorage.setItem(key,JSON.stringify(rows));
      volatile=[];persistent=true;
    } catch {
      persistent=false;volatile=[...volatile,...pending].slice(-limit);
    }
    pending.length=0;
  }
  function record(kind:Sample['kind'],name:string,ms=0,status=200,bytes:number|null=null,source='local'){
    if(closed||!enabled)return;
    pending.push({at:now(),app:safe(app),kind,name:safe(name),ms:Math.max(0,Math.round(ms)),
      status:Number(status)||0,bytes,source:safe(source)});
    if(pending.length>=48)flush();
    else if(timer===undefined)timer=w.setTimeout(flush,1500);
  }
  async function measure<T>(source:string,name:string,fn:()=>Promise<T>):Promise<T>{
    const start=now();
    try {
      const value=await fn();
      record('cloud',name,now()-start,200,null,source);
      return value;
    } catch(err) {
      record('cloud',name,now()-start,Number((err as {status?:number})?.status)||0,null,source);
      throw err;
    }
  }
  function timing(entry:PerformanceResourceTiming) {
    if(!enabled||closed)return;
    let url:URL;
    try{url=new URL(entry.name)}catch{return}
    if(url.origin!==w.location.origin||!/^https?:$/.test(url.protocol))return;
    const name=url.pathname.split('/').pop()||'';
    if(!/^[a-z0-9._-]+\.(glb|gltf|webp|ktx2|png|jpe?g|ogg|mp3|wav|js|css|wasm|mp4)$/i.test(name))return;
    const bytes=Number.isFinite(entry.transferSize)?entry.transferSize:null;
    const source=bytes===0 && entry.decodedBodySize>0?'browser-cache':bytes?'network':'unknown';
    record('asset',name,entry.duration,entry.responseStatus||0,bytes,source);
  }
  let observer:PerformanceObserver|undefined;
  try {
    observer=new w.PerformanceObserver(list=>list.getEntries().forEach(e=>timing(e as PerformanceResourceTiming)));
    observer.observe({type:'resource',buffered:true});
  }catch{ /* Resource Timing is optional. */ }
  function hidden(){if(w.document.hidden)flush()}
  w.addEventListener('pagehide',flush);
  w.document.addEventListener('visibilitychange',hidden);
  function report(){
    flush();
    const rows=read(), cloud=rows.filter(r=>r.kind==='cloud'), assets=rows.filter(r=>r.kind==='asset');
    const windows=new Set(cloud.filter(r=>r.source==='cloudbase-rpc'&&r.status===200).map(r=>Math.floor(r.at/300000)));
    return {schema:1,generatedAt:now(),enabled,persistent,limit,
      summary:{calls:cloud.length,failed:cloud.filter(r=>r.status<200||r.status>=400).length,
        rpcFiveMinuteWindows:windows.size,observedBytes:assets.reduce((n,r)=>n+(r.bytes||0),0),
        browserHits:assets.filter(r=>r.source==='browser-cache').length,
        memoryHits:rows.filter(r=>r.kind==='cache'&&r.source==='hit').length,
        unknownTransfers:assets.filter(r=>r.source==='unknown').length},rows};
  }
  function clear(){
    pending.length=volatile.length=0;
    try{w.localStorage.removeItem(key)}catch{persistent=false}
  }
  function toggle(on:boolean){
    enabled=on;
    try{w.localStorage.setItem(key+'.off',on?'0':'1')}catch{persistent=false}
    if(!on){pending.length=0;volatile=[];}
  }
  function dispose(){
    closed=true;observer?.disconnect();flush();
    w.removeEventListener('pagehide',flush);w.document.removeEventListener('visibilitychange',hidden);
  }
  return {report,measure,clear,toggle,dispose,cache:(name:string,source:string,ms=0)=>record('cache',name,ms,source==='error'?0:200,null,source)};
}
