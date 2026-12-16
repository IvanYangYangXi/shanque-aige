/** ParticleKit 1 · CPU simulation, Y up, metres and seconds. */
export const stages = Object.freeze(['systemSpawn','systemUpdate','emitterSpawn','emitterUpdate','particleSpawn','particleUpdate','render'] as const);
export type Stage = typeof stages[number];
export type FXModule = { id:string; enabled:boolean; params:Record<string,number> };
export type FXEmitter = { name:string; enabled:boolean; stack:FXModule[] };
export interface FXSystem {
  format:'aige.fx/1'; name:string; seed:number; budget:number; duration:number; loop:boolean;
  stack:FXModule[]; emitters:FXEmitter[];
}
export const shapes = Object.freeze(['glow','spark','ring','star'] as const);
export interface Particle {
  x:number; y:number; z:number; vx:number; vy:number; vz:number;
  age:number; life:number; size:number; baseSize:number; color:string; alpha:number;
  emitter:number; shape:typeof shapes[number]; phase:number;
}
type Origin = {x:number; y:number; z:number};
export interface FXContext {
  readonly dt:number; readonly time:number; readonly cycleTime:number;
  readonly random:()=>number;
  system:Origin & {density:number};
  emitter:Origin & {spawn:number};
  particle:Particle;
}
export type Field = {
  label:string; min:number; max:number; step:number; initial:number;
  kind?:'color'|'integer'; options?:readonly string[];
};
export type FXDefinition = {
  id:string; label:string; hint:string; stage:Stage; fields:Record<string,Field>;
  compile:(params:Readonly<Record<string,number>>)=>(ctx:FXContext)=>void;
};
export type FXRegistry = ReadonlyMap<string,FXDefinition>;
const dt=1/60, tau=Math.PI*2;
const num=(label:string,initial:number,min:number,max:number,step=.1):Field=>({label,initial,min,max,step});
const rgb=(label:string,initial:number):Field=>({...num(label,initial,0,0xffffff,1),kind:'color'});
const axis=(label:string,y=0)=>({x:num('X '+label,0,-40,40),y:num('Y '+label,y,-40,40),z:num('Z '+label,0,-40,40)});
function setOrigin(a:Origin,v:Record<string,number>){a.x=v.x;a.y=v.y;a.z=v.z;}
function palette(start:number,end:number){
  return Array.from({length:64},(_,i)=>{
    let n=0;
    for(const shift of [16,8,0]){
      const a=(start>>shift)&255,b=(end>>shift)&255;
      n=n*256+Math.round(a+(b-a)*i/63);
    }
    return '#'+n.toString(16).padStart(6,'0');
  });
}
function builtins():FXDefinition[] {
  return [
    {id:'origin',label:'系统原点',hint:'所有发射器共享的局部坐标偏移。',stage:'systemSpawn',fields:axis('m'),
      compile:v=>c=>setOrigin(c.system,v)},
    {id:'density',label:'发射密度',hint:'整体调节下一步的生成量，同样影响瞬发。',stage:'systemUpdate',
      fields:{gain:num('倍率',1,0,4,.05),depth:num('脉动幅度',0,0,1,.05),hz:num('频率 Hz',1,0,8,.05)},
      compile:v=>c=>{c.system.density*=v.gain*(1+v.depth*Math.sin(c.time*tau*v.hz));}},
    {id:'offset',label:'发射位置',hint:'发射器相对系统原点的位置。',stage:'emitterSpawn',fields:axis('m'),
      compile:v=>c=>setOrigin(c.emitter,v)},
    {id:'burst',label:'瞬发',hint:'每个周期开始时一次生成。',stage:'emitterSpawn',
      fields:{count:{...num('数量',40,0,4096,1),kind:'integer'}},compile:v=>c=>{c.emitter.spawn+=v.count;}},
    {id:'rate',label:'持续发射',hint:'不足一颗的余量累计到下一帧。',stage:'emitterUpdate',fields:{rate:num('数量 / 秒',80,0,3000,1)},
      compile:v=>c=>{c.emitter.spawn+=v.rate*c.dt;}},
    {id:'orbit',label:'绕轴发射',hint:'发射点在 XZ 平面移动，离开发射器的粒子留在原处。',stage:'emitterUpdate',
      fields:{radius:num('半径 m',1,0,15),speed:num('转速 °/s',135,-720,720,1),phase:num('初相 °',0,-360,360,1)},
      compile:v=>c=>{const a=(v.phase+v.speed*c.time)*tau/360;c.emitter.x+=v.radius*Math.cos(a);c.emitter.z+=v.radius*Math.sin(a);}},
    {id:'initialize',label:'初始化粒子',hint:'寿命、初始直径与同批粒子的随机差异。',stage:'particleSpawn',
      fields:{life:num('寿命 s',2,.05,12,.05),size:num('直径 m',.12,.005,8,.005),jitter:num('随机差异',.35,0,.9,.01)},
      compile:v=>c=>{const p=c.particle;p.life=v.life*(1+v.jitter*(2*c.random()-1));p.size=p.baseSize=v.size*(1+v.jitter*(2*c.random()-1));}},
    {id:'annulus',label:'圆环分布',hint:'在 XZ 圆环上生成；宽度为零时落在圆周。',stage:'particleSpawn',
      fields:{radius:num('外半径 m',1,0,30),width:num('环宽占比',.15,0,1,.01),height:num('高度范围 m',.1,0,30)},
      compile:v=>c=>{const p=c.particle,a=tau*c.random(),r=v.radius*Math.sqrt(1-c.random()*(2-v.width)*v.width);
        p.x+=Math.cos(a)*r;p.z+=Math.sin(a)*r;p.y+=v.height*(c.random()-.5);}},
    {id:'box',label:'盒形分布',hint:'在发射点周围的长方体内均匀采样。',stage:'particleSpawn',
      fields:{x:num('宽 m',4,0,60),y:num('高 m',.1,0,60),z:num('深 m',4,0,60)},
      compile:v=>c=>{const p=c.particle;p.x+=(c.random()-.5)*v.x;p.y+=(c.random()-.5)*v.y;p.z+=(c.random()-.5)*v.z;}},
    {id:'velocity',label:'初始速度',hint:'设置基准速度，再叠加球面散射。',stage:'particleSpawn',
      fields:{...axis('m/s',1.5),spread:num('球面散射 m/s',.5,0,35)},
      compile:v=>c=>{const p=c.particle,a=tau*c.random(),y=c.random()*2-1,s=v.spread*Math.sqrt(c.random()),r=s*Math.sqrt(1-y*y);
        p.vx=v.x+r*Math.cos(a);p.vy=v.y+s*y;p.vz=v.z+r*Math.sin(a);}},
    {id:'force',label:'恒力',hint:'逐步改变速度。沿负 Y 可模拟重力。',stage:'particleUpdate',fields:axis('m/s²',-2),
      compile:v=>c=>{const p=c.particle;p.vx+=v.x*c.dt;p.vy+=v.y*c.dt;p.vz+=v.z*c.dt;}},
    {id:'drag',label:'空气阻力',hint:'以指数衰减线速度。',stage:'particleUpdate',fields:{drag:num('衰减 / s',.8,0,15)},
      compile:v=>{const d=Math.exp(-v.drag*dt);return c=>{const p=c.particle;p.vx*=d;p.vy*=d;p.vz*=d;};}},
    {id:'swirl',label:'涡旋',hint:'位置和水平速度围绕系统的 Y 轴一起旋转。',stage:'particleUpdate',
      fields:{speed:num('转速 °/s',90,-720,720,1)},compile:v=>{
        const a=v.speed*tau/360*dt,s=Math.sin(a),k=Math.cos(a);
        return c=>{const p=c.particle,x=p.x-c.system.x,z=p.z-c.system.z,vx=p.vx;
          p.x=c.system.x+x*k-z*s;p.z=c.system.z+x*s+z*k;p.vx=vx*k-p.vz*s;p.vz=vx*s+p.vz*k;};
      }},
    {id:'noise',label:'流场扰动',hint:'根据粒子的随机相位和高度扰动水平速度。',stage:'particleUpdate',
      fields:{strength:num('强度 m/s²',1.4,0,30),hz:num('频率 Hz',.6,0,10,.05)},compile:v=>c=>{
        const p=c.particle,a=c.time*v.hz*tau+p.phase+p.y,s=v.strength*c.dt;
        p.vx+=Math.sin(a)*s;p.vz+=Math.cos(a)*s;
      }},
    {id:'solve',label:'积分位移',hint:'将速度写入位置。放在力和阻力之后、碰撞之前。',stage:'particleUpdate',fields:{},
      compile:()=>c=>{const p=c.particle;p.x+=p.vx*c.dt;p.y+=p.vy*c.dt;p.z+=p.vz*c.dt;}},
    {id:'floor',label:'地面碰撞',hint:'限制最低位置并反弹；回弹为零时接触即消亡。',stage:'particleUpdate',
      fields:{level:num('地面 Y · m',0,-40,40),bounce:num('回弹',.5,0,1,.05)},compile:v=>c=>{
        const p=c.particle;if(p.y<v.level&&p.vy<0){p.y=v.level;p.vy*=-v.bounce;if(!v.bounce)p.age=p.life;}
      }},
    {id:'sprite',label:'精灵渲染',hint:'朝向相机的形状，颜色按寿命插值。后一个精灵覆盖前一个。',stage:'render',
      fields:{shape:{...num('样式',0,0,3,1),kind:'integer',options:['辉光','流线','光环','星芒']},
        start:rgb('初始颜色',0xb8fff0),end:rgb('消散颜色',0x2680f6),alpha:num('不透明度',.92,0,1,.01)},
      compile:v=>{const colors=palette(v.start,v.end);return c=>{const p=c.particle;
        p.shape=shapes[v.shape];p.alpha=v.alpha;p.color=colors[Math.min(63,Math.floor(64*p.age/p.life))];};}},
    {id:'envelope',label:'生命周期曲线',hint:'控制淡入淡出和末端尺寸；放在精灵之后。',stage:'render',
      fields:{fadeIn:num('淡入占比',.08,0,1,.01),fadeOut:num('淡出占比',.6,0,1,.01),endScale:num('末端倍率',.1,0,6,.05)},
      compile:v=>c=>{const p=c.particle,t=p.age/p.life;
        p.size=p.baseSize*(1+(v.endScale-1)*t);
        p.alpha*=Math.min(1,v.fadeIn?t/v.fadeIn:1,v.fadeOut?(1-t)/v.fadeOut:1);}},
  ];
}

/** This sample is registered via exactly the same interface as project code. */
export function pulseModule():FXDefinition {
  return {id:'sample.pulse',label:'星光闪烁',hint:'代码模块示例 · 用独立相位调制透明度。',stage:'render',
    fields:{hz:num('闪烁 Hz',1.6,0,12,.1),depth:num('深度',.55,0,1,.01)},
    compile:v=>c=>{const p=c.particle;p.alpha*=1-v.depth*(.5+.5*Math.sin(p.phase+p.age*tau*v.hz));}};
}
export function createFXRegistry(extra:readonly FXDefinition[]=[]):FXRegistry {
  const catalog=new Map<string,FXDefinition>();
  for(const def of [...builtins(),pulseModule(),...extra]){
    if(!/^[a-z][a-z0-9.-]{0,47}$/.test(def.id)||catalog.has(def.id)||!stages.includes(def.stage))throw Error('模块名重复或定义无效：'+def.id);
    catalog.set(def.id,def);
  }
  return catalog;
}
function bounded(n:number,min:number,max:number,label:string,integer=false){
  if(!Number.isFinite(n)||n<min||n>max||(integer&&!Number.isInteger(n)))throw Error(label+' 应为 '+min+' 至 '+max+' 的'+(integer?'整数':'数值'));
  return n;
}
function title(s:string){
  if(typeof s!=='string'||!s.trim()||s.length>48)throw Error('名称需为 1–48 个字符');
  return s;
}
function flag(v:boolean){if(typeof v!=='boolean')throw Error('开关应为布尔值');return v;}
function definition(reg:FXRegistry,id:string){
  const d=reg.get(id);if(!d)throw Error('未注册模块：'+String(id));return d;
}
export function fxModule(id:string,params:Record<string,number>={},reg=createFXRegistry()):FXModule {
  const d=definition(reg,id);
  if(!params||typeof params!=='object'||Array.isArray(params))throw Error('参数需要是对象');
  for(const key of Object.keys(params))if(!Object.hasOwn(d.fields,key))throw Error(d.label+' 未知参数：'+key);
  const entries=Object.entries(d.fields).map(([key,f])=>[key,bounded(Object.hasOwn(params,key)?params[key]:f.initial,f.min,f.max,d.label+' · '+f.label,!!f.kind)]);
  return {id,enabled:true,params:Object.fromEntries(entries)};
}
export function parseFX(raw:unknown,reg=createFXRegistry()):FXSystem {
  const a=raw as FXSystem;
  if(a?.format!=='aige.fx/1'||!Array.isArray(a.emitters)||!a.emitters.length||a.emitters.length>8)throw Error('需要 aige.fx/1 格式和 1–8 个发射器');
  function stack(list:FXModule[],system:boolean){
    if(!Array.isArray(list)||list.length>32)throw Error('每个堆栈最多 32 个模块');
    let prev=-1;
    return Array.from(list,m=>{
      const stage=stages.indexOf(definition(reg,m?.id).stage);
      if((stage<2)!==system||stage<prev)throw Error('模块所处的阶段或顺序无效：'+m.id);
      prev=stage;
      if(!m.params)throw Error('模块缺少参数：'+m.id);
      return {...fxModule(m.id,m.params,reg),enabled:flag(m.enabled)};
    });
  }
  return {format:a.format,name:title(a.name),seed:bounded(a.seed,0,0xffffffff,'种子',true),budget:bounded(a.budget,1,4096,'粒子预算',true),
    duration:bounded(a.duration,.05,60,'持续时间'),loop:flag(a.loop),stack:stack(a.stack,true),
    emitters:Array.from(a.emitters,e=>({name:title(e?.name),enabled:flag(e.enabled),stack:stack(e.stack,false)}))};
}
function particle():Particle {
  return {x:0,y:0,z:0,vx:0,vy:0,vz:0,life:1,age:0,size:.1,baseSize:.1,color:'#ffffff',alpha:1,emitter:0,shape:'glow',phase:0};
}
function emitter(){return {x:0,y:0,z:0,spawn:0};}
function system(){return {x:0,y:0,z:0,density:1};}
function compileStack(stack:FXModule[],reg:FXRegistry){
  const run=stages.map(stage=>stack.filter(m=>m.enabled&&definition(reg,m.id).stage===stage)
    .map(m=>definition(reg,m.id).compile(m.params)));
  return (stage:number,ctx:FXContext)=>{for(const fn of run[stage])fn(ctx);};
}
/** One instance owns the pool, emitter accumulators and RNG. No global registry or clock. */
export function createFX(input:FXSystem,budgetOverride?:number,reg=createFXRegistry()){
  const fx=parseFX(input,reg),capacity=Math.min(fx.budget,bounded(budgetOverride??fx.budget,1,4096,'宿主预算',true));
  const free=Array.from({length:capacity},particle),live:Particle[]=[];
  const runSystem=compileStack(fx.stack,reg);
  const emitters=fx.emitters.map(e=>({run:compileStack(e.stack,reg),enabled:e.enabled,base:emitter(),frame:emitter(),carry:0}));
  const period=Math.round(fx.duration*60);
  let ticks=0,seed=fx.seed,remainder=0,dropped=0;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const ctx={dt,time:0,cycleTime:0,random,system:system(),emitter:emitter(),particle:particle()};
  const reset=()=>{
    while(live.length)free.push(live.pop()!);
    ticks=remainder=dropped=0;seed=fx.seed;
    ctx.time=ctx.cycleTime=0;ctx.system=system();ctx.emitter=emitter();ctx.particle=particle();
    runSystem(0,ctx);
    for(const e of emitters){e.base=emitter();e.frame=emitter();e.carry=0;}
  };
  function tick(){
    const index=ticks%period;
    ctx.time=ticks*dt;ctx.cycleTime=index*dt;ctx.system.density=1;
    runSystem(1,ctx);
    if(ticks<period||fx.loop)for(const e of emitters){
      if(!e.enabled)continue;
      if(index===0){
        e.base=emitter();ctx.emitter=e.base;e.run(2,ctx);
        e.carry+=ctx.emitter.spawn*ctx.system.density;
      }
      ctx.emitter=e.frame;
      setOrigin(e.frame,e.base);e.frame.spawn=0;e.run(3,ctx);
      e.carry+=e.frame.spawn*ctx.system.density;
      if(!Number.isFinite(e.carry))throw Error('模块生成量必须有限');
    }
    let n=0;
    for(const p of live){
      p.age+=dt;
      if(p.age+1e-10<p.life){
        const {run,frame}=emitters[p.emitter];ctx.emitter=frame;
        ctx.particle=p;run(5,ctx);
        if(p.age<p.life){p.alpha=0;p.size=p.baseSize;run(6,ctx);live[n++]=p;continue;}
      }
      free.push(p);
    }
    live.length=n;
    if(ticks<period||fx.loop)for(let i=0;i<emitters.length;i++){
      const e=emitters[i];if(!e.enabled)continue;
      ctx.emitter=e.frame;
      const requested=Math.max(0,Math.floor(e.carry+1e-10));
      e.carry-=requested;
      const count=Math.min(requested,free.length);
      dropped+=requested-count;
      for(let j=0;j<count;j++){
        const p=free.pop()!;
        p.x=ctx.system.x+ctx.emitter.x;p.y=ctx.system.y+ctx.emitter.y;p.z=ctx.system.z+ctx.emitter.z;
        p.vx=p.vy=p.vz=p.age=0;p.size=p.baseSize=.1;p.life=1;p.alpha=0;p.color='#ffffff';p.shape='glow';p.emitter=i;p.phase=tau*random();
        ctx.particle=p;e.run(4,ctx);e.run(6,ctx);live.push(p);
      }
    }
    ticks++;
  }
  reset();
  return {capacity,particles:live as readonly Readonly<Particle>[],reset,
    get time(){return ticks*dt;},get dropped(){return dropped;},get done(){return !fx.loop&&ticks>=period&&!live.length;},
    step(seconds:number){
      if(!Number.isFinite(seconds)||seconds<0)throw Error('时间步需为非负有限数值');
      remainder+=Math.min(.25,seconds)*60;
      while(remainder>=1-1e-9){tick();remainder--;}
    }};
}
export type FXSimulation=ReturnType<typeof createFX>;

export const presetNames=Object.freeze({aurora:'潮汐星环',impact:'碎光迸发',embers:'飞火余烬',rain:'银线微雨'});
export type FXPreset=keyof typeof presetNames;
export function presetFX(key:FXPreset='aurora'):FXSystem{
  if(!Object.hasOwn(presetNames,key))throw Error('未知预设');
  const reg=createFXRegistry(),m=(id:string,p?:Record<string,number>)=>fxModule(id,p,reg);
  const emit=(name:string,...stack:FXModule[])=>({name,enabled:true,stack});
  const look=(shape:number,start:number,end:number,alpha=1)=>m('sprite',{shape,start,end,alpha});
  const init=(life:number,size:number,jitter=.35)=>m('initialize',{life,size,jitter});
  const fade=(fadeIn=.05,fadeOut=.6,endScale=.1)=>m('envelope',{fadeIn,fadeOut,endScale});
  const rate=(rate:number)=>m('rate',{rate}),burst=(count:number)=>m('burst',{count}),solve=()=>m('solve');
  const up=(y:number,spread:number)=>m('velocity',{y,spread});
  const helix=(phase:number,start:number,end:number)=>emit(phase?'金砂螺旋':'青蓝螺旋',
    rate(270),m('orbit',{radius:1.28,speed:153,phase}),init(2.55,.086,.26),
    m('annulus',{radius:.08,width:1}),up(1.2,.14),m('swirl',{speed:-60}),solve(),look(0,start,end,.4),fade(.02,.7,.34));
  const sets:Record<FXPreset,()=>FXEmitter[]>={
    aurora:()=>[
      helix(0,0xb8fff9,0x205efa),helix(180,0xffedb5,0xff603c),
      emit('星屑',rate(86),init(3,.073,.58),m('annulus',{radius:1.86,width:.4}),up(1.1,.32),
        m('swirl',{speed:65}),solve(),look(3,0xfff5ce,0x51bfff),fade(.1,.66,.5),m('sample.pulse')),
      emit('底部光晕',rate(205),init(1.35,.081),m('annulus',{radius:1.48,width:.22}),up(.08,.14),
        m('swirl',{speed:110}),solve(),look(0,0x7dffff,0x4066fc,.8),fade(.1,.85,.5))
    ],
    impact:()=>[
      emit('迸发流星',burst(138),init(.8,.096,.52),up(2,6.8),m('force',{y:-6}),m('drag',{drag:1.7}),solve(),look(1,0xfff4c6,0xff511c),fade(0,.8,.24)),
      emit('闪光核',burst(32),init(.39,.64),up(1,1.5),m('drag'),solve(),look(0,0xfff9e4,0xff4e0f,.87),fade(0,1,.01)),
      emit('扩散环',burst(2),init(.52,.98,.1),up(.5,0),solve(),look(2,0xfff4d7,0xff762e,.8),fade(0,.9,5.5))
    ],
    embers:()=>[
      emit('炽焰',rate(280),init(1.35,.35,.55),m('annulus',{radius:.62,width:1}),up(1.3,.32),m('noise'),solve(),
        look(0,0xff8526,0xb50523,.38),fade(.08,.8,.1)),
      emit('上升火星',rate(83),init(2.35,.058,.6),m('annulus',{radius:.67,width:1}),up(2,.85),m('noise',{strength:2.4}),solve(),
        look(1,0xffed97,0xff4c16),fade(.1,.47,.32),m('sample.pulse'))
    ],
    rain:()=>[
      emit('幕雨',m('offset',{y:5}),rate(1050),init(1.2,.052),m('box',{x:7,y:1.7,z:6}),m('velocity',{x:-1.5,y:-6,z:.2,spread:.3}),
        solve(),m('floor',{bounce:0}),look(1,0x719ff2,0xc6f2ff,.67),fade(.04,.06,1)),
      emit('水面涟漪',rate(100),init(.51,.073),m('box',{x:6,y:.015,z:5}),look(2,0xacfcff,0x2c7398,.75),fade(0,.95,5))
    ]
  };
  return {format:'aige.fx/1',name:presetNames[key],seed:2173,budget:key==='aurora'?2304:1152,duration:key==='impact'?1.3:6,
    loop:key!=='impact',stack:[m('origin'),m('density')],emitters:sets[key]()};
}
