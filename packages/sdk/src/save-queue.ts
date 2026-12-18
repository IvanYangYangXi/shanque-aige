/** Single-writer save queue. No work is scheduled while clean or suspended. */
export type SyncState = 'pending' | 'saved' | 'offline' | 'conflict' | 'expired' | 'rejected';
export interface ManagedSave<T> {
  data:T;
  changed():void;
  flush(keepalive?:boolean):Promise<boolean>;
  dispose():void;
}

export function saveQueue<T>(data:T, revision:number, options:{
  send:(snapshot:T, expected:number, keepalive:boolean)=>Promise<{revision:number}>;
  after:(ms:number, fn:()=>void)=>()=>void;
  delayMs?:number;
  onState?:(value:SyncState)=>void;
  journal?:{key:string;storage:Storage};
  onLocalError?:()=>void;
  restored?:boolean;
}): ManagedSave<T> {
  const journal=options.journal;
  let pending:string|null=null, stopped=false, blocked=false, failures=0;
  let writing:Promise<boolean>|null=null, cancel=()=>{}, previous=JSON.stringify(data);
  let token='';
  function state(value:SyncState) { if(!stopped) options.onState?.(value); }
  function checkpoint() {
    if (!journal) return;
    const {storage,key}=journal;
    try {
      const old=storage.getItem(key);
      // A different tab may have saved a newer draft. Never erase that draft.
      if (pending!==null && old && old!==token && !options.restored) storage.setItem(key+':backup:'+Date.now(),old);
      if (pending===null) {
        if (old===token) storage.removeItem(key);
        token='';
      } else {
        token=JSON.stringify({revision,data:JSON.parse(pending)});
        storage.setItem(key,token);
      }
      options.restored=false;
    } catch { options.onLocalError?.(); }
  }
  function schedule(ms:number) {
    cancel();
    cancel=options.after(ms,()=>{void flush();});
  }
  function flush(keepalive=false):Promise<boolean> {
    cancel();
    if(stopped||blocked) return Promise.resolve(false);
    if(writing) return writing;
    if(pending===null) return Promise.resolve(true);
    writing=(async()=>{
      while(pending!==null&&!stopped) {
        const sent:string=pending;
        try {
          const result=await options.send(JSON.parse(sent),revision,keepalive);
          if(!Number.isSafeInteger(result.revision)||result.revision<=revision) throw Error('Invalid save revision');
          revision=result.revision;
        } catch(err) {
          if(stopped) return false;
          const code=Number((err as {status?:number})?.status);
          if(code>=400&&code<500&&code!==429&&code!==408) {
            blocked=true;
            state(code===409?'conflict':code===401?'expired':'rejected');
          } else {
            failures++;
            state('offline');
            if(failures<=2 && !stopped) schedule(failures===1?5000:30000);
          }
          return false;
        }
        failures=0;
        if(pending===sent) pending=null;
        if(!stopped) checkpoint();
      }
      state('saved');
      return pending===null;
    })().finally(()=>{writing=null;});
    return writing;
  }
  function changed() {
    if(stopped) return;
    const next=JSON.stringify(data);
    if(next===previous) return;
    previous=pending=next;
    checkpoint();
    if(blocked||failures) return;
    state('pending');
    if(!writing) schedule(options.delayMs??1200);
  }
  if(options.restored) {
    pending=previous;
    checkpoint();
    state('pending');
    schedule(options.delayMs??1200);
  }
  return {data,changed,flush,dispose(){ stopped=true; cancel(); }};
}

/** Only replay drafts against their exact cloud revision. Preserve diverged copies. */
export function recoverDraft<T>(loaded:{revision:number;data:T|null},journal:{key:string;storage:Storage},validate:(data:unknown)=>boolean) {
  const {key,storage}=journal;
  const raw=storage.getItem(key);
  if(!raw) return null;
  const draft=JSON.parse(raw);
  if(!draft || !Number.isSafeInteger(draft.revision)||!validate(draft.data)) throw Error('Invalid local draft');
  if(JSON.stringify(loaded.data)===JSON.stringify(draft.data)){
    storage.removeItem(key);
    return null;
  }
  if(draft.revision!==loaded.revision) {
    storage.setItem(key+':backup:'+Date.now(),raw);
    storage.removeItem(key);
    return {conflict:true as const};
  }
  return {conflict:false as const,data:draft.data as T};
}
