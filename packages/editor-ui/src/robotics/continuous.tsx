import { LanguageButton } from '../language-button';
import { labError } from './lab-error';
import { useText } from '../i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clockDefaults, FramePacer, rates, validateClock, type ClockConfig, type Sample, type Setup, type Simulation } from '@aige/runtime/robotics';
import { buildRig } from './rig';

type Points=ReturnType<Simulation['history']>;
type Options={config:ClockConfig; fps:number; rate:number; render:boolean};
const storageKey='shanque.clock.v1.'+new URLSearchParams(location.search).get('project');
function restore():Options{
  try{
    const o=JSON.parse(localStorage.getItem(storageKey)??'');
    if(rates.includes(o.rate)&&Number.isInteger(o.fps)&&o.fps>=0&&o.fps<=1000&&typeof o.render==='boolean')
      return {...o,config:validateClock(o.config)};
  }catch{ /* Fresh project. */ }
  return {config:clockDefaults,fps:60,rate:1,render:true};
}

function LivePlot({points}:{points:Points}){
  const tx = useText();
  const now=points.at(-1)?.seconds??0;
  const start=Math.max(0,now-2);
  const path=(key:'target'|'angle')=>points.map((p,i)=>
    (i?'L':'M')+((p.seconds-start)*500).toFixed(2)+' '+(50-p[key]).toFixed(2)).join('');
  return <div className="plot rolling">
    {[-45,0,45].map(d=><div key={d} className="grid-y" style={{top:(50-d)+'%'}}><span>{d}°</span></div>)}
    {[0,.5,1,1.5,2].map(d=><div className="grid-x" key={d} style={{left:d*50+'%'}}><span>{(start+d).toFixed(2)} s</span></div>)}
    <svg viewBox="0 0 1000 100" preserveAspectRatio="none" fill="none" aria-label={tx('过去两秒的目标与实际角度')}>
      <path stroke="#ffc370" strokeWidth="1.6" strokeDasharray="5 4" d={path('target')}/>
      <path stroke="#69e4c0" strokeWidth="2" d={path('angle')}/>
    </svg>
  </div>
}

export function Continuous({setup,back,exit,save}:{setup:Setup;back:()=>void;exit:()=>void;save:(name:string,data:string)=>void}){
  const tx = useText();
  const [initial]=useState(restore);
  const [config,setConfig]=useState(initial.config);
  const [draft,setDraft]=useState(initial.config);
  const [render,setRender]=useState(initial.render);
  const [fps,setFps]=useState(initial.fps);
  const [rate,setRate]=useState(initial.rate);
  const [active,setActive]=useState(false);
  const [ready,setReady]=useState(false);
  const [error,setError]=useState('');
  const [sample,setSample]=useState<Sample>();
  const [points,setPoints]=useState<Points>([]);
  const [speed,setSpeed]=useState(0);
  const [drawRate,setDrawRate]=useState(0);
  const [guides,setGuides]=useState(true);
  const worker=useRef<Worker|null>(null);
  const host=useRef<HTMLDivElement>(null);
  const rig=useRef<ReturnType<typeof buildRig>|null>(null);
  const generation=useRef(0);
  const waiting=useRef(false);
  const latest=useRef<Sample|undefined>(undefined);
  const stamp=useRef(0);
  const rendering=useRef(render);
  rendering.current=render;
  const draws=useRef(0);
  const changed=(Object.keys(config) as (keyof ClockConfig)[]).some(k=>draft[k]!==config[k]);
  const send=(task:string,opts:object={})=>worker.current?.postMessage({id:generation.current,task,graph:render,...opts});
  function reset(next:ClockConfig){
    try{validateClock(next)}catch(e){setError((e as Error).message);return}
    generation.current++;
    waiting.current=false;latest.current=undefined;
    setActive(false);setSample(undefined);setPoints([]);setReady(false);setError('');
    setSpeed(0);setDrawRate(0);setConfig(next);
    send('create',{config:next,setup,rate});
  }

  useEffect(()=>{
    const w=new Worker(new URL('./worker.js',location.href),{type:'module'});
    worker.current=w;
    w.onerror=()=>{setActive(false);setReady(false);setError('工作线程无法启动，请退出并重新进入持续仿真')};
    w.onmessage=({data})=>{
      if(data.id!==generation.current)return;
      if(data.reply)waiting.current=false;
      if(data.error){setActive(false);setReady(false);setError(data.error);return}
      if(data.task==='csv'){save('duck-window.csv',data.text);return}
      latest.current=data.sample;
      stamp.current=data.stamp;
      if(data.points)setPoints(data.points);
      if(!rendering.current||!data.reply||!data.active)setSample(data.sample);
      setReady(true);setActive(data.active);
    };
    reset(initial.config);
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape')exit()};
    window.addEventListener('keydown',key);
    return ()=>{window.removeEventListener('keydown',key);w.terminate();worker.current=null};
  },[]);
  useEffect(()=>{
    try{localStorage.setItem(storageKey,JSON.stringify({config,rate,fps,render}))}catch{}
  },[config,rate,fps,render]);

  useLayoutEffect(()=>{
    if(!render||!host.current)return;
    try{rig.current=buildRig(host.current)}
    catch{setRender(false);setError('WebGL 初始化失败，已关闭视口，仿真仍可运行。')}
    return ()=>{rig.current?.dispose();rig.current=null};
  },[render]);
  useLayoutEffect(()=>{
    if(render&&sample){
      rig.current?.pose(sample.angle,sample.yaw,sample.target,setup.radius,guides);
      draws.current++;
    }
  },[sample,render,guides,setup]);

  useEffect(()=>{
    if(!ready)return;
    if(!active){send('sample');return}
    // Pull data independently from the solver. Keep at most one outstanding snapshot.
    const request=(graph:boolean)=>{
      if(waiting.current)return;
      waiting.current=true;send('sample',{graph});
    };
    let lastTime=performance.now(), lastSim=latest.current?.seconds??0, lastDraw=draws.current, lastStamp=stamp.current;
    const stats=setInterval(()=>{
      const now=performance.now(),s=latest.current;
      if(!s)return;
      const elapsed=stamp.current-lastStamp;
      setSpeed(elapsed>0?(s.seconds-lastSim)*1000/elapsed:0);
      lastStamp=stamp.current;
      setDrawRate((draws.current-lastDraw)*1000/(now-lastTime));
      lastTime=now;lastSim=s.seconds;lastDraw=draws.current;
    },750);
    if(!render){
      // No rAF, plot, WebGL context or history transfers when the viewport is disabled.
      const monitor=setInterval(()=>request(false),200);
      return ()=>{clearInterval(monitor);clearInterval(stats)};
    }
    const gate=new FramePacer();
    let raf=0, lastGraph=-Infinity;
    const tick=(now:number)=>{
      if(gate.due(now,fps)){
        setSample(latest.current);
        const graph=now-lastGraph>=80;
        request(graph);
        if(graph)lastGraph=now;
      }else if(now-lastGraph>=100){
        request(true);
        lastGraph=now;
      }
      raf=requestAnimationFrame(tick);
    };
    raf=requestAnimationFrame(tick);
    return ()=>{cancelAnimationFrame(raf);clearInterval(stats)};
  },[active,render,ready,fps]);
  const s=sample;
  function frequency(label:string,key:'physicsHz'|'motorHz'|'policyHz'){
    return <label className="line">{label}
      <span className="number"><input aria-label={label} type="number" min={key==='physicsHz'?100:1}
        max={key==='physicsHz'?10000:draft.physicsHz} value={draft[key]||''}
        onChange={e=>{setError('');setDraft({...draft,[key]:Number(e.target.value)})}}/>Hz</span>
    </label>
  }
  const format=(n:number|undefined)=>n?.toLocaleString('en-US')??'—';
  const time=(s?.seconds??0).toFixed(4);
  return <main className="live">
    <header>
      <button className="quiet" onClick={exit}>{tx('‹ 返回编辑器')}</button>
      <div className="brand"><img src="../shanque-128.png" alt=""/>{tx('机器人实验室')}</div>
      <button onClick={back} title={tx('结束当前仿真并返回两秒实验')}>{tx('两秒实验')}</button>
      <span className="badge">{tx('持续仿真')}</span>
      <span className="spacer"/>
      <LanguageButton />
      <span className="status"><b className={active?'':'wait'}/>{active?tx('运行中'):ready?tx('已暂停'):error?tx('异常'):tx('正在初始化')}</span>
      <button disabled={!ready||!s?.steps} onClick={()=>send('export')}>{tx('导出最近 2 秒')}</button>
    </header>
    {error&&<div className="alert" role="alert">{labError(error, tx)} <button onClick={()=>setError('')}>{tx('关闭')}</button></div>}
    <section className="stage">
      {render?<div className="viewport" data-testid="live-viewport" ref={host}/>:<div className="noRender">
        <small>HEADLESS</small><h2>{tx('视口已关闭')}</h2>
        <p>{active?tx('仿真继续运行，仅更新数值。'):tx('当前未绘制三维画面和曲线。')}</p>
        <button onClick={()=>setRender(true)}>{tx('恢复渲染')}</button>
      </div>}
      <div className="sceneTitle"><small>MICRODUCK　/　{setup.dual?'02':'01'} DOF</small>
        <h1>{tx('持续仿真')}<span>{setup.grams} g · {setup.powered?tx('通电'):tx('断电')}</span></h1>
      </div>
      {render&&<div className="camera"><button aria-pressed={guides} onClick={()=>setGuides(!guides)}>{tx('辅助线')}</button>
        <button onClick={()=>rig.current?.orient(true)}>{tx('侧视')}</button><button onClick={()=>rig.current?.orient()}>{tx('复位视角')}</button></div>}
      <div className="values">
        <small>{tx('俯仰角')}</small><strong>{s?.angle.toFixed(2)??'—'}°</strong>
        <small>{tx('决策目标')}</small><b>{s?.target.toFixed(2)??'—'}°</b>
        <small>{tx('电机力矩')}</small><b>{s?.torque.toFixed(4)??'—'} <em>N·m</em></b>
        {setup.dual&&<><small>{tx('转头角')}</small><b>{s?.yaw.toFixed(2)??'—'}°</b></>}
      </div>
      <div className="viewfoot"><span>{render?tx('拖动旋转　滚轮缩放'):tx('无视口渲染')}</span><span>{tx('物理步长')} {(1000/config.physicsHz).toFixed(3)} ms</span></div>
    </section>
    <aside><article>
      <div className="group">
        <div className="label">{tx('仿真时钟')}<button className="text" onClick={()=>setDraft(clockDefaults)}>{tx('默认值')}</button></div>
        {frequency(tx('物理仿真'),'physicsHz')}
        {frequency(tx('电机控制'),'motorHz')}
        {frequency(tx('AI 决策'),'policyHz')}
        <label className="line">{tx('决策策略')}<select aria-label={tx('决策策略')} value={draft.policy} onChange={e=>setDraft({...draft,policy:e.target.value as ClockConfig['policy']})}>
          <option value="hold">{tx('保持目标')}</option><option value="nod">{tx('周期点头')}</option><option value="feedback">{tx('反馈换向')}</option>
        </select></label>
        <p>{tx('物理支持 100～10000 Hz。电机与决策频率独立设置，均不高于物理频率。内置策略使用规则。')}</p>
        {changed&&<div className="pending"><button className="primary" onClick={()=>reset(draft)}>{tx('应用并归零')}</button><button onClick={()=>{setDraft(config);setError('')}}>{tx('取消修改')}</button></div>}
      </div>
      <div className="group">
        <div className="label">{tx('视口显示')}<button className="switch" role="switch" aria-checked={render} aria-label={tx('视口渲染')} onClick={()=>setRender(!render)}>{render?tx('开启'):tx('关闭（禁用）')}<i/></button></div>
        <label className="line">{tx('渲染上限')}<select aria-label={tx('渲染上限')} value={fps} disabled={!render} onChange={e=>setFps(+e.target.value)}>
          {[1,5,10,15,24,30,60,90,120,144,165,240,0].map(n=><option key={n} value={n}>{n?n+' FPS':tx('不限帧')}</option>)}
        </select></label>
        <label className="line">{tx('仿真倍速')}<select aria-label={tx('仿真倍速')} value={rate} onChange={e=>{const rate=+e.target.value;setRate(rate);send('speed',{rate})}}>
          {rates.map(n=><option key={n} value={n}>{n?n+'×':tx('全速')}</option>)}
        </select></label>
        <p>{tx('倍速和渲染可随时切换。全速会持续占用一个工作线程，实际速度取决于设备负载。')}</p>
      </div>
      <div className="group">
        <div className="label">{tx('累计执行次数')}</div>
        {([[tx('物理步'),config.physicsHz,s?.steps,'steps'],[tx('电机更新'),config.motorHz,s?.updates,'updates'],[tx('AI 决策'),config.policyHz,s?.decisions,'decisions']] as const).map(([name,hz,count,key])=>
          <div className="clockCount" key={key}><span>{name} <em>{hz} Hz</em></span><b data-testid={key}>{format(count)}</b></div>)}
        <p>{tx('沿用两秒实验中的模型、增益和供电。切换回两秒实验将结束本次仿真。')}</p>
      </div>
    </article></aside>
    <section className="timeline">
      <div className="transport">
        <button className="primary" disabled={!ready} onClick={()=>send(active?'pause':'play')}>{active?tx('暂停'):s?.steps?tx('继续'):tx('开始仿真')}</button>
        <button disabled={!ready||active} onClick={()=>send('step')}>{tx('单步')}</button>
        <button onClick={()=>reset(config)}>{tx('归零')}</button>
        <output data-testid="clock-time">{time} <em>s</em></output>
        <span className="spacer"/>
        <span>{tx('实测')} <b className="mint">{active?speed.toFixed(2):'0.00'}×</b></span>
        <span>{render&&active?drawRate.toFixed(1):'0'} FPS</span>
      </div>
      {render?<><div className="chartTitle"><b>{tx('俯仰角 · 最近 2 秒')}</b><span className="spacer"/><span className="mint">{tx('实算')}</span><span className="gold">{tx('目标')}</span></div>
        <LivePlot points={points}/></>:<div className="noGraph">
        <div>{tx('累计饱和时间')}<b>{((s?.saturationMs??0)/1000).toFixed(3)} s</b></div>
        <div>{tx('力矩峰值')}<b>{s?.peak.toFixed(4)} N·m</b></div>
        <div>{tx('均方根误差')}<b>{s?.rms.toFixed(2)}°</b></div>
      </div>}
    </section>
  </main>
}
