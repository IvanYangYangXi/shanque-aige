// 在 pnpm build 后运行。无浏览器、无 GPU，复用编辑器同一份模型和 WASM。
import init from '../packages/editor-ui/dist/robotics/mujoco.js';
import { defaults, validate, simulate, sweep, verify, csv, mjcf, createSimulation, clockDefaults, validateClock, WallClock } from '../packages/editor-ui/dist/robotics/kernel.js';
import {readFileSync} from 'node:fs';
const [task='verify', file] = process.argv.slice(2);
const config = file ? JSON.parse(readFileSync(file,'utf8')) : defaults;
const s = validate(config.setup ?? (task==='live'?defaults:config));
const mj = await init();
if(task==='live'){
  const clock=validateClock({...clockDefaults,...config.clock});
  const seconds=config.seconds??Infinity;
  if(typeof seconds!=='number'||!(seconds>0)) throw Error('seconds 须为正数，省略时持续运行');
  const count=Math.round(seconds*clock.physicsHz);
  const timer=new WallClock(clock.physicsHz);
  const rate=config.rate??1;
  const sim=createSimulation(mj,s,clock);
  const begin=performance.now();
  let stopped=false, last=begin;
  process.once('SIGINT',()=>{stopped=true});
  try{
    timer.sync(begin,rate);
    while(!stopped){
      const now=performance.now();
      let budget=timer.due(now);
      while(budget>0 && performance.now()-now<8){
        const n=Math.min(budget,128,count-sim.sample().steps);
        if(n<=0)break;
        sim.advance(n);
        timer.consume(n);
        budget-=n;
      }
      const sample=sim.sample();
      if(sample.steps>=count)break;
      if(now-last>=1000){console.log(JSON.stringify(sample));last=now}
      await new Promise(resolve=>setTimeout(resolve,budget>0?0:2));
    }
    const result=sim.sample();
    console.log(JSON.stringify({...result,actualRate:result.seconds*1000/(performance.now()-begin)}));
  }finally{sim.dispose()}
}else if (task === 'verify') {
  const rows = verify(mj);
  console.log(JSON.stringify(rows,null,2));
  if (!rows.every(row=>row.pass)) process.exitCode=1;
} else if (task==='sweep') console.log(JSON.stringify(sweep(mj,s),null,2));
else if (task==='csv') process.stdout.write(csv(simulate(mj,s)));
else if (task==='xml') console.log(mjcf(s));
else if (task==='run') console.log(JSON.stringify(simulate(mj,s).metrics,null,2));
else throw Error('node tools/robotics.mjs [verify|sweep|run|csv|xml|live] [实验参数.json]');
