import { registerCommand, registerPanel } from '@aige/editor-sdk';
import { createFX, createFXRegistry, parseFX, presetFX, presetNames, type FXPreset } from '../src/index';
import { mountParticleKit } from './studio';

registerCommand({
  id:'particlekit.inspect',label:'粒子堆栈检查',description:'只读，{system} 或 {preset}，返回校验后的系统与当前模块目录、参数范围。',
  run(_ctx,args){
    const key=(args?.preset??'aurora') as FXPreset;
    const system=args?.system===undefined?presetFX(key):parseFX(args.system);
    return {system,presets:presetNames,catalog:Array.from(createFXRegistry().values(),({compile,...meta})=>meta)};
  }
});
registerCommand({
  id:'particlekit.sample',label:'粒子模拟采样',description:'只读，{system,seconds}，0–10 秒，返回粒子数、丢弃量和前 16 颗粒子的状态。',
  run(_ctx,args){
    const seconds=args?.seconds;
    if(typeof seconds!=='number'||!Number.isFinite(seconds)||seconds<0||seconds>10)throw Error('需要 0–10 秒的采样时间');
    const sim=createFX(parseFX(args?.system));
    for(let frames=Math.round(seconds*60);frames>0;frames-=15)sim.step(Math.min(15,frames)/60);
    return {time:sim.time,alive:sim.particles.length,capacity:sim.capacity,dropped:sim.dropped,done:sim.done,particles:sim.particles.slice(0,16)};
  }
});
registerPanel({id:'particlekit.studio',title:'粒子工坊',render(host){return mountParticleKit(host);}});
