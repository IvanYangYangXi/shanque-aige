import init from '@mujoco/mujoco';
import {createSimulation, simulate, sweep, verify, WallClock, type ClockConfig, type Simulation, type Setup} from './robotics';

const physics=init();
type Command = {id:number; task:'simulate'|'verify'|'sweep'|'create'|'play'|'pause'|'speed'|'step'|'sample'|'export';
  setup:Setup; config:ClockConfig; rate:number; graph:boolean};
let sim:Simulation|undefined;
let clock:WallClock;
let active=false, id=0, rate=1;
let timer:ReturnType<typeof setTimeout>|undefined;
function halt(){
  active=false;
  clearTimeout(timer);
}
function report(graph:boolean, reply=false){
  if(sim)self.postMessage({id,task:'state',stamp:performance.now(),sample:sim.sample(),active,reply,points:graph?sim.history(401):undefined});
}
function fail(error:unknown){
  halt();
  sim?.dispose();
  sim=undefined;
  self.postMessage({id,task:'failure',error:String(error)});
}
function pump(){
  if(!sim||!active)return;
  try{
    const start=performance.now();
    let due=clock.due(start);
    while(due>0){
      const n=Math.min(64,due);
      sim.advance(n);
      clock.consume(n);
      due-=n;
      if(performance.now()-start>=6)break;
    }
    timer=setTimeout(pump,due>0?0:2);
  }catch(e){fail(e)}
}

// The UI pulls snapshots with one outstanding request. No render callback drives physics.
self.onmessage=async ({data}:MessageEvent<Command>)=>{
  try{
    const mj=await physics;
    switch(data.task){
      case 'simulate': case 'verify': case 'sweep': {
        const {task,setup,id}=data;
        const result=task==='verify'?verify(mj):task==='sweep'?sweep(mj,setup):simulate(mj,setup);
        self.postMessage({id,task,result});
        return;
      }
      case 'create':
        halt();sim?.dispose();id=data.id;
        sim=createSimulation(mj,data.setup,data.config);
        clock=new WallClock(data.config.physicsHz);
        rate=data.rate;
        clock.sync(performance.now(),rate);
        report(data.graph);
        return;
    }
    if(data.id!==id||!sim)return;
    switch(data.task){
      case 'play':
        if(!active){
          clock.sync(performance.now(),rate);
          active=true;pump();
        }
        break;
      case 'speed':
        rate=data.rate;
        clock.sync(performance.now(),rate);
        break;
      case 'pause': halt();break;
      case 'step': halt();sim.advance(1);break;
      case 'sample': report(data.graph,true);return;
      case 'export': self.postMessage({id,task:'csv',text:sim.exportWindow()});return;
    }
    report(data.graph);
  }catch(error){
    id=data.id;fail(error);
  }
};
