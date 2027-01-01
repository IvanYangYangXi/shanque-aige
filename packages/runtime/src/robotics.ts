// 山雀机器人实验内核。MuJoCo 按固定步长积分，采样按仿真时间索引，与 rAF 无关。
import type init from '@mujoco/mujoco';
export { FramePacer } from './frame-pacer';
export { rates, WallClock } from './live-clock';
export type Physics = Awaited<ReturnType<typeof init>>;
export const defaults = {
  grams: 100, target: 20, radius: 40, kp: 0.8, kd: 0.023, torque: 0.1,
  powered: true, compensate: false, hz: 1000, delay: 0, dual: false, yaw: 30,
};
export type Setup = typeof defaults;
export const bounds = {
  grams: [50, 500, 5], target: [-45, 45, 1], radius: [5, 65, 1],
  kp: [0, 3, 0.05], kd: [0, 0.1, 0.001], torque: [0.01, 0.3, 0.005],
  hz: [1, 1000, 1], delay: [0, 100, 1], yaw: [-75, 75, 1],
} as const;
export type Scalar = keyof typeof bounds;
export const duration = 2000;
export const rad = Math.PI / 180;
export const cases = [
  { name: '标准负载', grams: 100, powered: true, expected: 17.31703 },
  { name: '接近上限', grams: 250, powered: true, expected: 13.15858 },
  { name: '负载过重', grams: 400, powered: true, expected: -45.02085 },
  { name: '断电下垂', grams: 100, powered: false, expected: -45.11233 },
];
export const preset = (i: number): Setup => ({...defaults, grams: cases[i].grams, powered: cases[i].powered});

export function validate(input: unknown): Setup {
  if (!input || typeof input !== 'object') throw Error('缺少机器人参数');
  const s = input as Setup;
  const out = {...defaults};
  for (const key of Object.keys(bounds) as Scalar[]) {
    const [min,max] = bounds[key];
    if (!Number.isFinite(s[key]) || s[key] < min || s[key] > max ||
        ((key === 'hz' || key === 'delay') && !Number.isInteger(s[key]))) throw Error(key+' 超出允许范围 '+min+'～'+max);
    out[key] = s[key];
  }
  for (const key of ['dual','powered','compensate'] as const) {
    if (typeof s[key] !== 'boolean') throw Error('参数格式错误 '+key);
    out[key] = s[key];
  }
  return out;
}

// 与单轴实验使用相同的惯量、局部转轴与阻尼。双轴模式增加带惯量的竖直转台。
export function mjcf(input: Setup, physicsHz=1000): string {
  if(!Number.isInteger(physicsHz)||physicsHz<100||physicsHz>10000)throw Error('物理频率越界');
  const s = validate(input), m = s.grams/1000, inertia = m * 0.035 ** 2;
  return `<mujoco model="ShanQue Duck">
  <option timestep="${1/physicsHz}" gravity="0 0 -9.81"/>
  <default><geom contype="0" conaffinity="0" rgba=".14 .2 .25 1"/></default>
  <worldbody>
    <geom type="cylinder" pos="0 0 .009" size=".075 .009"/>
    <geom type="cylinder" pos="0 0 .063" size=".016 .048"/>
    ${s.dual ? `<body name="turntable">
      <joint name="yaw" type="hinge" axis="0 0 1" range="-75 75" damping=".004"/>
      <inertial pos="0 0 .11" mass=".08" diaginertia=".0001 .0001 .00015"/>
      <geom type="cylinder" pos="0 0 .108" size=".023 .01"/>` : ''}
    <body name="head" pos="0 0 .13">
      <joint name="pitch" type="hinge" axis="0 -1 0" range="-45 45" damping=".003"/>
      <inertial pos="${s.radius/1000} 0 0" mass="${m}" diaginertia="${inertia} ${inertia} ${inertia}"/>
      <geom type="ellipsoid" pos=".032 0 .009" size=".07 .062 .06" rgba="1 .65 .08 1"/>
      <geom type="ellipsoid" pos=".089 0 -.008" size=".041 .042 .009" rgba="1 .25 .035 1"/>
      <geom type="ellipsoid" pos=".088 0 -.019" size=".037 .038 .006" rgba="1 .25 .035 1"/>
      <geom type="sphere" pos=".07 -.048 .026" size=".011" rgba=".02 .02 .02 1"/>
      <geom type="sphere" pos=".07 .048 .026" size=".011" rgba=".02 .02 .02 1"/>
    </body>${s.dual ? '</body>' : ''}
  </worldbody>
  <actuator>
    <motor name="neck" joint="pitch" ctrllimited="true" ctrlrange="-${s.torque} ${s.torque}"/>
    ${s.dual ? '<motor name="turn" joint="yaw" ctrllimited="true" ctrlrange="-.12 .12"/>' : ''}
  </actuator>
</mujoco>`;
}

export const clockDefaults = {physicsHz:1000, motorHz:500, policyHz:50, policy:'nod' as 'hold'|'nod'|'feedback'};
export type ClockConfig = typeof clockDefaults;
export type Observation = {seconds:number; pitch:number; velocity:number; yaw:number; target:number};
export type Decision = (obs:Observation)=>number;

export function validateClock(c:ClockConfig):ClockConfig {
  if(!Number.isInteger(c.physicsHz)||c.physicsHz<100||c.physicsHz>10000)throw Error('物理频率需要 100～10000 Hz 整数');
  for(const n of [c.motorHz,c.policyHz])if(!Number.isInteger(n)||n<1||n>c.physicsHz)
    throw Error('电机和决策频率须为正整数，且不超过物理频率');
  if(!['hold','nod','feedback'].includes(c.policy))throw Error('未知决策策略');
  return {...c};
}

export function decisionRule(kind:ClockConfig['policy'], target:number):Decision {
  const amplitude=Math.min(15,45-Math.abs(target));
  if(kind==='hold')return ()=>target;
  // For targets at an end stop, move the centre inward so the command still varies.
  const span=Math.max(8,amplitude), centre=Math.max(-45+span,Math.min(45-span,target));
  if(kind==='nod')return o=>centre+span*Math.sin(Math.PI*o.seconds);
  let direction=1;
  return o=>{
    if(o.pitch>=centre+span*.55)direction=-1;
    if(o.pitch<=centre-span*.55)direction=1;
    return centre+direction*span;
  };
}

export type Simulation = ReturnType<typeof createSimulation>;
export type Sample = ReturnType<Simulation['sample']>;

// One trajectory, two independent control schedules, no dependency on wall or render time.
// All history including delayed commands is bounded even in an indefinite run.
export function createSimulation(mj:Physics, input:Setup, config:ClockConfig, decide?:Decision){
  const s=validate(input), c=validateClock(config);
  const {physicsHz:hz,motorHz,policyHz}=c;
  const policy=decide??decisionRule(c.policy,s.target);
  const model=mj.MjModel.from_xml_string(mjcf(s,hz));
  try{
    const data=new mj.MjData(model);
    try{
      const joint=(name:string)=>mj.mj_name2id(model,mj.mjtObj.mjOBJ_JOINT.value,name);
      const motor=(name:string)=>mj.mj_name2id(model,mj.mjtObj.mjOBJ_ACTUATOR.value,name);
      const pitch=joint('pitch'),turn=s.dual?joint('yaw'):-1;
      const drive=motor('neck'),swivel=s.dual?motor('turn'):-1;
      if(pitch<0||drive<0||(s.dual&&(turn<0||swivel<0)))throw Error('关节映射失败');
      const capacity=hz*2+1;
      const buffer=()=>new Float64Array(capacity);
      const angle=buffer(), speed=buffer(), torque=buffer(), demand=buffer(), yaw=buffer(), yawTorque=buffer(), targets=buffer();
      const delay=Math.round(s.delay*hz/1000);
      const commands=new Float64Array(delay+1), turns=new Float64Array(delay+1);
      const weight=s.grams*s.radius*9.81e-6;
      let steps=0,updates=0,decisions=0,nextMotor=0,nextAI=0;
      let saturation=0,peak=0,sumSq=0,u=0,v=0,target=s.target,closed=false;
      targets[0]=target;
      mj.mj_forward(model,data);
      function advance(count:number){
        if(closed)throw Error('仿真已释放');
        if(!Number.isSafeInteger(count)||count<0)throw Error('无效步数');
        for(let n=0;n<count;n++){
          const i=steps, j=(i+1)%capacity;
          // Rebase deadlines each simulated second. No accumulated fractional-period drift.
          if(i===nextAI){
            target=policy({seconds:i/hz,pitch:data.qpos[pitch]/rad,velocity:data.qvel[pitch]/rad,
              yaw:s.dual?data.qpos[turn]/rad:0,target});
            if(!Number.isFinite(target)||Math.abs(target)>45)throw Error('策略返回了超限目标角度');
            decisions++;
            nextAI=Math.floor(decisions/policyHz)*hz+Math.floor((decisions%policyHz)*hz/policyHz);
          }
          if(i===nextMotor){
            const q=data.qpos[pitch];
            u=s.kp*(target*rad-q)-s.kd*data.qvel[pitch]+(s.compensate?weight*Math.cos(q):0);
            if(s.dual)v=.6*(s.yaw*rad-data.qpos[turn])-.025*data.qvel[turn];
            updates++;
            nextMotor=Math.floor(updates/motorHz)*hz+Math.floor((updates%motorHz)*hz/motorHz);
          }
          commands[i%commands.length]=u;
          turns[i%turns.length]=v;
          const k=(i-delay)%commands.length;
          const req=s.powered&&i>=delay?commands[k]:0;
          data.ctrl[drive]=req;
          if(s.dual)data.ctrl[swivel]=s.powered&&i>=delay?turns[k]:0;
          const prior=data.time;
          mj.mj_step(model,data);
          angle[j]=data.qpos[pitch]/rad;
          speed[j]=data.qvel[pitch]/rad;
          torque[j]=data.actuator_force[drive];
          demand[j]=req;
          targets[j]=target;
          if(s.dual){yaw[j]=data.qpos[turn]/rad;yawTorque[j]=data.actuator_force[swivel]}
          if(!Number.isFinite(angle[j]+speed[j]+torque[j]+yaw[j]+yawTorque[j])||!(data.time>prior))
            throw Error('仿真不稳定，请减小增益或降低延时');
          if(Math.abs(req)>=s.torque)saturation++;
          peak=Math.max(peak,Math.abs(torque[j]));
          sumSq+=(target-angle[j])**2;
          steps++;
        }
      }
      function sample(){
        const j=steps%capacity;
        return {steps,seconds:steps/hz,updates,decisions,target:targets[j],angle:angle[j],yaw:yaw[j],torque:torque[j],
          speed:speed[j],saturationMs:saturation*1000/hz,peak,rms:Math.sqrt(sumSq/Math.max(1,steps))};
      }
      function history(limit=capacity){
        const first=Math.max(0,steps-capacity+1);
        const count=Math.min(limit,steps-first+1);
        if(!Number.isInteger(limit)||limit<2)throw Error('采样点数至少为 2');
        return Array.from({length:count},(_,idx)=>{
          const i=count===1?steps:first+Math.round((steps-first)*idx/(count-1)),j=i%capacity;
          return {seconds:i/hz,angle:angle[j],target:targets[j],yaw:yaw[j],torque:torque[j],speed:speed[j],demand:demand[j],yawTorque:yawTorque[j]};
        });
      }
      function exportWindow(){
        const rows=history(), start=rows[0].seconds;
        return ['time_s,target_deg,angle_deg,speed_deg_s,torque_Nm,request_Nm,yaw_deg,yaw_torque_Nm,powered,simulation_s',
          ...rows.map(r=>[+(r.seconds-start).toFixed(10),r.target,r.angle,r.speed,r.torque,r.demand,r.yaw,r.yawTorque,Number(s.powered),r.seconds].join(','))].join('\r\n')+'\r\n';
      }
      function dispose(){if(!closed){closed=true;data.delete();model.delete()}}
      return {advance,sample,history,exportWindow,dispose,arrays:{angle,speed,torque,demand,yaw,yawTorque}};
    }catch(e){data.delete();throw e}
  }catch(e){model.delete();throw e}
}

export type Trace = ReturnType<typeof simulate>;
export function simulate(mj:Physics,input:Setup){
  const setup=validate(input);
  const sim=createSimulation(mj,setup,{...clockDefaults,motorHz:setup.hz,policy:'hold'});
  try{
    sim.advance(duration);
    const {angle:final,peak,updates,rms,saturationMs:saturation}=sim.sample();
    return {setup,...sim.arrays,metrics:{final,error:setup.target-final,peak,saturation,updates,rms}};
  }finally{sim.dispose()}
}

export function verify(mj: Physics) {
  return cases.map((c,i) => {
    const setup = preset(i), {metrics} = simulate(mj,setup);
    const diff = Math.abs(metrics.final-c.expected);
    return { ...c, setup, ...metrics, diff, pass:diff < .01 && metrics.peak <= setup.torque + 1e-8 };
  });
}

export function sweep(mj: Physics, input: Setup) {
  const s = validate(input);
  return Array.from(new Set([.2,.4,.6,.8,1,1.2,1.5,2,2.5,3,s.kp])).map(kp => {
    const setup = {...s,kp};
    return {setup,...simulate(mj,setup).metrics};
  }).sort((a,b)=>a.rms-b.rms);
}

export function csv(t: Trace) {
  const lines = ['time_s,target_deg,angle_deg,speed_deg_s,torque_Nm,request_Nm,yaw_deg,yaw_torque_Nm,powered'];
  for(let i=0;i<=duration;i++) lines.push([i/1000,t.setup.target,t.angle[i],t.speed[i],t.torque[i],t.demand[i],t.yaw[i],t.yawTorque[i],Number(t.setup.powered)].join(','));
  return lines.join('\r\n')+'\r\n';
}
