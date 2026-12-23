import { expect, test, vi } from 'vitest';
import { bindWorld } from '../src/host';
import { openSave, web, type WebHost } from '../src/web';

test('a managed slot serializes edits during a slow write and stops on conflict', async()=>{
  expect(web.current()).toBeNull();
  bindWorld(null,{ log() {}, web: {window:globalThis} as unknown as WebHost });
  const writes: number[][]=[];
  let release!: () => void;
  const hold=new Promise<void>(resolve=>{release=resolve;});
  const onState=vi.fn();
  try{
    const file=await openSave(()=>({coins:159}),{onState,service:{
      load:async()=>({revision:0,updatedAt:0,data:null}),
      async save(data,revision){
        writes.push([(data as {coins:number}).coins,revision]);
        if(!revision)await hold;
        if(revision===2)throw {status:409};
        return {revision:revision+1,updatedAt:0};
      },
    }});
    file.changed();
    expect(await file.flush()).toBe(true);
    expect(writes).toEqual([]);
    file.data.coins=160;file.changed();
    const first=file.flush();
    file.data.coins+=42;file.changed();
    release();expect(await first).toBe(true);
    expect(writes).toEqual([[160,0],[202,1]]);
    file.data.coins++;file.changed();expect(await file.flush()).toBe(false);
    expect(onState).toHaveBeenLastCalledWith('conflict');
    file.data.coins++;file.changed();await file.flush();expect(writes.length).toBe(3);
    file.dispose();
  }finally{bindWorld(null);}
});
