import type { FXSystem } from '../src/index';

/** Labels are metadata. Renaming (including undo/redo) must not reset a running RNG. */
export function sameSimulation(a:FXSystem,b:FXSystem){
  const content=({name,emitters,...rest}:FXSystem)=>JSON.stringify({
    ...rest,emitters:emitters.map(({name,...e})=>e)
  });
  return content(a)===content(b);
}
const frames=(seconds:number)=>Math.round(seconds*60);
function cycle(fx:FXSystem){return frames(fx.duration);}

/** Keep the actual cycle history on a normal edit. Long-running loops replay a
 * bounded whole number of previous cycles, plus the current phase. */
export function replayTime(fx:FXSystem,seconds:number){
  const ticks=frames(seconds),period=cycle(fx);
  if(!fx.loop)return Math.min(ticks/60,timelineEnd(fx,0));
  const history=Math.max(1,Math.ceil(24*60/period))*period;
  return Math.min(ticks,history+ticks%period)/60;
}

/** In non-looping effects duration stops emission, not the remaining particles.
 * Include the last spawn frame and the longest possible randomized lifetime. */
export function timelineEnd(fx:FXSystem,seconds:number){
  const period=cycle(fx);
  if(fx.loop)return Math.max(1,Math.ceil(frames(seconds)/period))*period/60;
  let end=period;
  for(const e of fx.emitters){
    if(!e.enabled)continue;
    let life=1,last=0;
    for(const m of e.stack){
      if(!m.enabled)continue;
      if(m.id==='burst'&&m.params.count>0)last=Math.max(last,1);
      if(m.id==='rate'&&m.params.rate>0)last=period;
      if(m.id==='initialize')life=m.params.life*(1+m.params.jitter);
    }
    if(last)end=Math.max(end,last+Math.ceil(life*60-1e-8));
  }
  return end/60;
}
