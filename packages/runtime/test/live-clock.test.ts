import {expect,it} from 'vitest';
import init from '@mujoco/mujoco';
import {createSimulation,clockDefaults,defaults,WallClock,simulate,validateClock,FramePacer} from '../src/robotics';
const engine=init();

it('不整除的时钟独立累计，历史仅保留最近两秒，重置从零开始',async()=>{
  const sim=createSimulation(await engine,defaults,{...clockDefaults,physicsHz:2000,motorHz:333,policyHz:47});
  try{
    sim.advance(6000);
    expect(sim.sample()).toMatchObject({steps:6000,seconds:3,updates:999,decisions:141});
    const history=sim.history();
    expect(history.length).toBe(4001);
    expect(history[0].seconds).toBe(1);
    expect(history.at(-1)?.seconds).toBe(3);
    expect(sim.exportWindow().split('\r\n')[1].split(',')[0]).toBe('0');
    sim.advance(1);
    expect(sim.sample().seconds).toBe(3.0005);
  }finally{sim.dispose()}
  expect(()=>sim.advance(1)).toThrow();
});
it('策略使用观测返回真实的电机目标，在决策间隔内保持',async()=>{
  const seen:number[]=[];
  const sim=createSimulation(await engine,defaults,{...clockDefaults,policyHz:20},o=>{
    seen.push(o.pitch);
    return o.seconds<.05?10:-10;
  });
  try{
    sim.advance(50);
    expect(sim.sample().target).toBe(10);
    sim.advance(1);
    expect(sim.sample().target).toBe(-10);
    expect(sim.sample().torque).toBeCloseTo(-.1);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBeGreaterThan(0);
  }finally{sim.dispose()}
});
it('不同显示频率、分批大小和无渲染不改变结果',async()=>{
  const mj=await engine;
  const reference=simulate(mj,defaults);
  for(const fps of [1,15,144,null]){
    const sim=createSimulation(mj,defaults,{...clockDefaults,motorHz:1000,policy:'hold'});
    const gate=new FramePacer();
    try{
      let total=0;
      while(total<2000){
        const n=Math.min(2000-total,fps??91);
        sim.advance(n);total+=n;
        if(fps&&gate.due(total,fps))sim.history(401);
      }
      expect(sim.arrays.angle).toEqual(reference.angle);
      expect(sim.arrays.torque).toEqual(reference.torque);
    }finally{sim.dispose()}
  }
});
it('限速保留零头，变速和暂停不补过期步，0 为全速',()=>{
  const timer=new WallClock(2000);
  for(const multiplier of [.1,1,10,100]){
    timer.sync(1000,multiplier);
    let total=0;
    for(let i=1;i<=1000;i++){
      const n=timer.due(1000+i);timer.consume(n);total+=n;
    }
    expect(total).toBe(2000*multiplier);
  }
  timer.sync(50000,1);
  expect(timer.due(50000)).toBe(0);
  timer.sync(50000,0);
  expect(timer.due(50000)).toBe(Infinity);
  expect(()=>timer.sync(1,-1)).toThrow();
  for(const c of [{motorHz:1001},{policyHz:0},{policyHz:1.5},{physicsHz:0},{physicsHz:Infinity}])
    expect(()=>validateClock({...clockDefaults,...c})).toThrow();
});
