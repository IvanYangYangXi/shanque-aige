/** Load once per versioned key. Never evict in-flight or pinned entries. */
export function createAssetCache<T>(options:{
  limit:number;
  dispose?:(value:T,key:string)=>void;
  log?:(key:string,event:string,ms:number)=>void;
}) {
  type Item={promise:Promise<T>;ready:boolean;value?:T};
  const items=new Map<string,Item>();
  const limit=Math.max(1,Math.floor(options.limit)||1);
  let pinned=new Set<string>();
  function drop(key:string){
    const item=items.get(key);
    if(!item)return;
    items.delete(key);
    if(item.ready)options.dispose?.(item.value as T,key);
    options.log?.(key,'evict',0);
  }
  function trim(){
    let count=[...items.values()].filter(v=>v.ready).length;
    for(const [key,item] of items){
      if(count<=limit)break;
      if(item.ready&&!pinned.has(key)){drop(key);count--;}
    }
  }
  function load(key:string,loader:()=>Promise<T>){
    const old=items.get(key);
    if(old){
      items.delete(key);items.set(key,old);
      options.log?.(key,old.ready?'hit':'joined',0);
      return old.promise;
    }
    const start=Date.now();
    const promise:Promise<T>=Promise.resolve().then(loader).then(value=>{
      if(items.get(key)!==item){
        options.dispose?.(value,key);
        throw new Error('Asset invalidated during load');
      }
      item.value=value;item.ready=true;
      options.log?.(key,'loaded',Date.now()-start);
      trim();
      if(!items.has(key))throw new Error('Asset evicted during load');
      return value;
    },err=>{
      if(items.get(key)===item)items.delete(key);
      options.log?.(key,'error',Date.now()-start);
      throw err;
    });
    const item:Item={promise,ready:false};
    items.set(key,item);return promise;
  }
  return {load,pin(keys:string[]){pinned=new Set(keys);trim()},drop,
    clear(){for(const k of [...items.keys()])drop(k)},size:()=>items.size};
}
