import { describe,it,expect } from 'vitest';
import { createRegistry,setActiveSdk,type EditorContext } from '@aige/editor-sdk';
import { createFX,createFXRegistry,fxModule as m,parseFX,presetFX,presetNames,type FXPreset,type FXModule,type FXDefinition } from '../src/index';
import { replayTime,sameSimulation,timelineEnd } from '../editor/timeline';

const {sdk,registry}=createRegistry();
setActiveSdk(sdk);
try{await import('../editor/index');}finally{setActiveSdk(null);}
function testFX(...stack:FXModule[]){
  const system=presetFX('impact');
  system.emitters=[{name:'test',enabled:true,stack}];
  return system;
}
describe('ParticleKit · CPU stacks',()=>{
  it('keeps the second loop intact when editing, and recognizes names as metadata',()=>{
    const fx=presetFX('aurora'),copy=parseFX(fx);
    copy.name='renamed';copy.emitters[0].name='renamed emitter';
    expect(sameSimulation(fx,copy)).toBe(true);
    expect(timelineEnd(copy,7)).toBe(12);
    const sim=createFX(copy);
    for(let i=0;i<replayTime(copy,7)*4;i++)sim.step(.25);
    expect(sim.time).toBe(7);expect(sim.particles.length).toBe(1927);
    copy.emitters[0].stack[0].params.rate=20;
    expect(sameSimulation(fx,copy)).toBe(false);
    const bounded=replayTime(copy,3601);
    expect(bounded%6).toBe(1);expect(bounded).toBeGreaterThan(6);expect(bounded).toBeLessThanOrEqual(30);
  });
  it('allows non-looping scrubs past the last spawn through the final death frame',()=>{
    const fx=testFX(m('burst',{count:1}),m('initialize',{life:12,jitter:0}),m('sprite'));
    fx.duration=.05;
    const end=timelineEnd(fx,0),sim=createFX(fx);
    expect(end).toBeCloseTo(12+1/60);expect(replayTime(fx,11)).toBe(11);
    for(let i=0;i<48;i++)sim.step(.25);
    expect(sim.done).toBe(false);sim.step(1/60);expect(sim.done).toBe(true);expect(sim.time).toBeCloseTo(end);
    fx.emitters[0].stack[1].params.jitter=.9;
    expect(timelineEnd(fx,0)).toBeCloseTo(22.8+1/60);
  });
  it('round-trips every preset and isolates parsed settings',()=>{
    for(const k of Object.keys(presetNames) as FXPreset[]){
      const fx=presetFX(k),copy=parseFX(JSON.parse(JSON.stringify(fx)));
      expect(copy).toEqual(fx);
      copy.emitters[0].stack[0].enabled=false;
      expect(fx.emitters[0].stack[0].enabled).toBe(true);
    }
  });
  it('replays bit for bit across frame partitions and resets, without sharing state',()=>{
    const s=presetFX('embers'),a=createFX(s,128),b=createFX(s,128);
    for(let i=0;i<120;i++)a.step(1/120);
    const reference=structuredClone(a.particles);
    for(let i=0;i<4;i++)b.step(.25);
    expect(reference.length).toBe(128);expect(b.particles).toEqual(reference);
    expect(b.dropped).toBe(a.dropped);expect(a.dropped).toBeGreaterThan(0);
    a.reset();expect(a.particles).toHaveLength(0);expect(a.dropped).toBe(0);
    for(let i=0;i<30;i++)a.step(1/30);
    expect(a.particles).toEqual(reference);
    const c=createFX({...s,seed:s.seed+1},128);c.step(.25);
    expect(c.particles[0].phase).not.toBe(a.particles[0].phase);
  });
  it('caps the pool, drops excess instead of queuing debt, and reuses expired slots',()=>{
    const fx=testFX(m('burst',{count:10}),m('initialize',{life:.05,jitter:0}));
    fx.loop=true;fx.duration=.05;fx.budget=2;
    const sim=createFX(fx,30);sim.step(1/60);
    expect(sim.capacity).toBe(2);expect(sim.dropped).toBe(8);
    const slots=new Set(sim.particles);sim.step(.05);
    expect(sim.dropped).toBe(16);expect(sim.particles.every(p=>slots.has(p)&&p.age===0)).toBe(true);
    expect(createFX(fx,1).capacity).toBe(1);
  });
  it('runs update modules in list order and skips disabled render and emitter stages',()=>{
    const s=testFX(m('burst',{count:1}),m('force',{y:36}),m('solve'),m('sprite'));
    const sample=()=>{const sim=createFX(s);sim.step(2/60);return sim.particles[0];};
    expect(sample().y).toBeCloseTo(.01);
    const stack=s.emitters[0].stack;
    [stack[1],stack[2]]=[stack[2],stack[1]];
    expect(sample().y).toBe(0);
    stack[3].enabled=false;expect(sample().alpha).toBe(0);
    s.emitters[0].enabled=false;expect(sample()).toBeUndefined();
  });
  it('keeps fractional rates, stops spawning at the period boundary and lets living particles die',()=>{
    const s=testFX(m('rate',{rate:7}));s.duration=1;
    const sim=createFX(s);sim.step(10);expect(sim.time).toBe(.25);
    for(let i=0;i<3;i++)sim.step(.25);
    expect(sim.particles).toHaveLength(7);expect(sim.done).toBe(false);
    for(let i=0;i<4;i++)sim.step(.25);
    expect(sim.done).toBe(true);expect(sim.particles).toHaveLength(0);
  });
  it('dispatches local code with the correct emitter, without accepting unregistered JSON code',()=>{
    const def:FXDefinition={id:'local.snap',label:'吸附',stage:'particleUpdate',hint:'',fields:{},
      compile:()=>c=>{c.particle.x=c.emitter.x;}};
    const reg=createFXRegistry([def]),custom=m(def.id,{},reg);
    const fx=testFX(m('offset',{x:4}),m('burst',{count:1}),custom);
    fx.emitters.push({name:'second',enabled:true,stack:[m('offset',{x:8}),m('burst',{count:1}),custom]});
    expect(()=>parseFX(fx)).toThrow(/未注册/);
    expect(()=>createFXRegistry([def,def])).toThrow(/重复/);
    const sim=createFX(fx,2,reg);sim.step(2/60);
    expect(sim.particles.map(p=>p.x)).toEqual([4,8]);
  });
  it('rejects malformed stacks, unsupported versions, fractional counts and unsafe parameter ranges',()=>{
    const fx=presetFX();
    for(const bad of [{format:'aige.fx/2'},{loop:1},{budget:4097},{seed:NaN},{duration:0},{emitters:[]},
      {emitters:Array(9).fill(fx.emitters[0])},{stack:[m('rate')]},{stack:Array(33).fill(m('origin'))}]){
      expect(()=>parseFX({...fx,...bad})).toThrow();
    }
    expect(()=>parseFX(testFX(m('solve'),m('initialize')))).toThrow();
    expect(()=>m('burst',{count:.5})).toThrow();
    expect(()=>m('velocity',{x:Infinity})).toThrow();
    expect(()=>m('sprite',{start:-1})).toThrow();
    expect(()=>m('sprite',{code:123})).toThrow();
    const sim=createFX(fx);for(const value of [-.1,NaN,Infinity])expect(()=>sim.step(value)).toThrow();
  });
  it('registers the docked editor and samples the same live states as the runtime',()=>{
    const ctx={} as EditorContext;
    expect(registry.panels.has('particlekit.studio')).toBe(true);
    const inspect=registry.commands.get('particlekit.inspect')!.run(ctx,{preset:'impact'}) as {system:unknown};
    const fx=parseFX(inspect.system),sim=createFX(fx);sim.step(.2);
    const sample=registry.commands.get('particlekit.sample')!;
    expect(sample.run(ctx,{system:fx,seconds:.2})).toMatchObject({alive:172,particles:sim.particles.slice(0,16)});
    expect(()=>sample.run(ctx,{system:fx,seconds:11})).toThrow();
  });
});
