import { Monitor } from './monitor';
import { LanguageButton } from '../language-button';
import { labError } from './lab-error';
import { useText, initLocale } from '../i18n';
import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { bounds, cases, csv, defaults, duration, FramePacer, mjcf, preset, validate, type Scalar, type Setup, type Trace, type sweep, type verify } from '@aige/runtime/robotics';
import { buildRig } from './rig';
import { Scope } from './chart';
import { Continuous } from './continuous';
import { parseRecording, type Recording } from './record';
import './lab.css';

initLocale('lab');
const storageKey='shanque.robotics.v1.'+new URLSearchParams(location.search).get('project');
function restore() {
  try { return validate(JSON.parse(localStorage.getItem(storageKey)??'')); } catch { return defaults; }
}
function download(file:string,content:string){
  const link = document.createElement('a');
  link.href=URL.createObjectURL(new Blob([content],{type:'text/plain;charset=utf-8'}));
  link.download=file;link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),5000);
}
const fields:Record<Scalar,[string,string]>={
  grams:['头部质量','g'], target:['俯仰目标','°'], radius:['质心距离','mm'], torque:['力矩上限','N·m'],
  kp:['比例增益 Kp',''], kd:['微分增益 Kd',''], hz:['控制频率','Hz'], delay:['指令延迟','ms'], yaw:['转头目标','°'],
};
const icons={
  back:'M14 5l-7 7 7 7',play:'M6 4l13 8-13 8Z',pause:'M7 5v14M17 5v14',
  reset:'M4 10a8 8 0 1 1 2 8M4 4v6h6',next:'M5 5l10 7-10 7ZM19 5v14',prev:'M19 5L9 12l10 7ZM5 5v14',
  down:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',up:'M12 15V3m-5 5 5-5 5 5M4 16v5h16v-5',
  chart:'M2 12h5l3-8 4 16 3-8h5',cube:'M12 2 3 7v10l9 5 9-5V7ZM3 7l9 5 9-5M12 12v10',
  focus:'M4 9V4h5M15 4h5v5M4 15v5h5M20 15v5h-5M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  close:'M5 5l14 14M5 19L19 5',
};
function Icon({id}:{id:keyof typeof icons}){return <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={id==='pause'?3:1.7} strokeLinecap="round" strokeLinejoin="round" fill={id==='play'?'currentColor':'none'} aria-hidden="true"><path d={icons[id]}/></svg>}

function Field({id,value,change}:{id:Scalar;value:number;change:(n:number)=>void}){
  const tx = useText();
  const [min,max,step]=bounds[id];
  const [source,unit]=fields[id];
  const label = tx.label(source);
  const [draft,setDraft]=useState(String(value));
  useEffect(()=>setDraft(String(value)),[value]);
  return <div className="field">
    <div><label htmlFor={id}>{label}</label><div className="number">
      <input type="number" id={id} min={min} max={max} step={step} value={draft} onChange={e=>setDraft(e.target.value)}
      onBlur={()=>{
        const n=Number(draft);
        const v=draft!==''&&Number.isFinite(n)?Math.min(max,Math.max(min,(id==='hz'||id==='delay')?Math.round(n):n)):value;
        setDraft(String(v));if(v!==value)change(v);
      }} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}/>{unit}</div></div>
    <input type="range" aria-label={label+tx('滑块')} value={value} min={min} max={max} step={step} onChange={e=>change(e.target.valueAsNumber)}/>
  </div>
}
function Switch({name,value,change}:{name:string;value:boolean;change:()=>void}){
  return <button className="switch" role="switch" aria-checked={value} onClick={change}>{name}<i/></button>;
}

type Work = 'simulate'|'verify'|'sweep';
type Series = 'angle'|'speed'|'torque'|'yaw';
function closeLab(){
  if(parent!==window)parent.postMessage('shanque.robotics.close',location.origin);
  else location.assign('../');
}
function Lab({openClock,initial}:{openClock:(s:Setup)=>void;initial:Setup}){
  const tx = useText();
  const [setup,setSetup]=useState(initial);
  const [trace,setTrace]=useState<Trace|null>(null);
  const [record,setRecord]=useState<Recording|null>(null);
  const [follow,setFollow]=useState(false);
  const [time,setTime]=useState(duration);
  const [playing,setPlaying]=useState(false);
  const [rate,setRate]=useState(.5);
  const [fps,setFps]=useState(60);
  const [zoom,setZoom]=useState(false);
  const [series,setSeries]=useState<Series>('angle');
  const [guides,setGuides]=useState(true);
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState('');
  const [tab,setTab]=useState<'setup'|'test'>('setup');
  const [checks,setChecks]=useState<ReturnType<typeof verify>>([]);
  const [list,setList]=useState<ReturnType<typeof sweep>>([]);
  const [monitor,setMonitor]=useState(false);
  const [menu,setMenu]=useState(false);
  const [bake,setBake]=useState(false);
  const [writing,setWriting]=useState(false);
  const [plotError,setPlotError]=useState(false);
  const host=useRef<HTMLDivElement>(null);
  const rig=useRef<ReturnType<typeof buildRig>|null>(null);
  const worker=useRef<Worker|null>(null);
  const file=useRef<HTMLInputElement>(null);
  const counter=useRef(0);
  const first=useRef(true);
  const t=trace?.setup??setup;
  const viewTime=zoom?200:duration;
  function seek(n:number){setPlaying(false);setTime(Math.max(0,Math.min(viewTime,n)))}
  function toggle(){
    if(!trace||busy)return;
    if(time>=viewTime)setTime(0);
    setPlaying(!playing);
  }
  function run(task:Work){
    setError('');setBusy(true);setPlaying(false);
    worker.current?.postMessage({id:++counter.current,task,setup});
  }
  function change(next:Setup){
    if(!next.dual && series==='yaw')setSeries('angle');
    setBusy(true);setPlaying(false);setList([]);setSetup({...next});
    setFollow(false);setZoom(false);setTab('setup');counter.current++;
  }
  function field(key:Scalar){return <Field key={key} id={key} value={setup[key]} change={v=>change({...setup,[key]:v})}/>}
  useEffect(()=>{
    const onReply=(e:MessageEvent)=>{
      if(e.origin!==location.origin || e.source!==parent || e.data?.kind!=='shanque.robotics.error')return;
      setError(e.data.message);setWriting(false);setBake(false);
    };
    window.addEventListener('message',onReply);
    return ()=>window.removeEventListener('message',onReply);
  },[]);
  useEffect(()=>{
    const w=new Worker(new URL('./worker.js',location.href),{type:'module'});
    worker.current=w;
    w.onerror=()=>{setBusy(false);setError('无法启动物理引擎，请重新打开工作台。')};
    w.onmessage=({data})=>{
      if(data.id!==counter.current)return;
      setBusy(false);
      if(data.error){
        if(data.task==='simulate') setTrace(null);
        setError(data.error);return;
      }
      if(data.task==='simulate'){
        setTrace(data.result);
        if(!first.current){setTime(0);setPlaying(true)}
        first.current=false;
        try{localStorage.setItem(storageKey,JSON.stringify(data.result.setup))}catch{setError('浏览器未保存配置，请导出参数文件')}
      }else if(data.task==='verify')setChecks(data.result);
      else setList(data.result);
    };
    return ()=>w.terminate();
  },[]);
  useEffect(()=>{
    const timer=setTimeout(()=>run('simulate'),55);
    return ()=>clearTimeout(timer);
  },[setup]);
  useLayoutEffect(()=>{
    try{rig.current=buildRig(host.current!)}catch{setPlotError(true)}
    return ()=>rig.current?.dispose();
  },[]);
  const recorded=record?.angle[time];
  const replay=follow&&record&&Number.isFinite(recorded);
  const angle=replay?recorded!:trace?.angle[time]??0;
  const yaw=replay&&Number.isFinite(record.yaw[time])?record.yaw[time]:trace?.yaw[time]??0;
  useLayoutEffect(()=>rig.current?.pose(angle,yaw,t.target,t.radius,guides),[angle,yaw,t,guides]);
  useEffect(()=>{
    if(!playing)return;
    let frame=0;
    const pacer=new FramePacer();
    const start=performance.now(),base=time;
    const tick=(now:number)=>{
      const n=Math.min(viewTime,base+Math.max(0,Math.round((now-start)*rate)));
      if(pacer.due(now,fps)||n>=viewTime)setTime(n);
      if(n>=viewTime)setPlaying(false);
      else frame=requestAnimationFrame(tick);
    };
    frame=requestAnimationFrame(tick);
    return ()=>cancelAnimationFrame(frame);
  },[playing,rate,viewTime,fps]);
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      if(e.key==='Escape'){if(bake){if(!writing)setBake(false)}else if(menu)setMenu(false);else closeLab();return}
      if(bake)return;
      if((e.target as HTMLElement).matches('input,select,button'))return;
      if(e.code==='Space'){e.preventDefault();toggle()}
      if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();seek(time+(e.key==='ArrowLeft'?-1:1))}
    };
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  });
  async function read(e:ChangeEvent<HTMLInputElement>){
    const f=e.target.files?.[0]; e.target.value='';if(!f)return;
    setPlaying(false);setError('');
    try{
      if(f.size>8*1024*1024)throw Error('记录文件需小于 8 MB');
      const text=await f.text();
      if(f.name.toLowerCase().endsWith('.csv')){
        setRecord(parseRecording(f.name,text));setFollow(false);setSeries('angle');setZoom(false);seek(0);
      }else{
        const doc=JSON.parse(text);
        if(doc?.format!=='shanque.duck/1')throw Error('请选择山雀鸭头实验 JSON 或 CSV 记录');
        change(validate(doc.setup));
      }
    }catch(e){setError(String(e))}
  }
  const torque=trace?.torque[time]??0;
  const limited=Math.abs(torque)>=t.torque-1e-8;
  const passCount=checks.filter(r=>r.pass).length;
  return <main onClick={()=>menu&&setMenu(false)}>
    {monitor&&<Monitor close={()=>setMonitor(false)}/>}
    <header>
      <button className="quiet" onClick={closeLab}><Icon id="back"/>{tx('返回编辑器')}</button>
      <div className="brand"><img src="../shanque-128.png" alt=""/>{tx('机器人实验室')}</div>
      <span className="badge">MuJoCo 4.2</span>
      <button className="clockEntry" disabled={!trace||busy} onClick={()=>openClock(t)}>{tx('持续仿真')}</button>
      <button aria-haspopup="dialog" onClick={()=>{setPlaying(false);setMonitor(true)}}>{tx('实体设备')}</button>
      <span className="spacer"/>
      <LanguageButton />
      <span className="status"><b className={busy?'wait':''}/>{busy?tx('计算中'):error?tx('检查输入'):tx('本地仿真')}</span>
      {parent!==window&&<button className="bake" disabled={!trace||busy||!!error} onClick={()=>{setPlaying(false);setBake(true)}}><Icon id="cube"/>{tx('写入场景')}</button>}
      <input hidden type="file" accept=".json,.csv" ref={file} onChange={read}/>
      <button title={tx('导入实验 JSON 或 CSV 对照记录')} onClick={()=>file.current?.click()}><Icon id="up"/>{tx('导入实验')}</button>
      <div className="pop"><button disabled={!trace||busy} onClick={e=>{e.stopPropagation();setMenu(!menu)}}><Icon id="down"/>{tx('导出 ▾')}</button>
        {menu&&trace&&<div className="options">
          <button onClick={()=>download('duck-run.csv',csv(trace))}>{tx('仿真数据 · CSV')}</button>
          <button onClick={()=>download('duck-setup.json',JSON.stringify({format:'shanque.duck/1',setup:t},null,2))}>{tx('实验参数 · JSON')}</button>
          <button title={tx('模型文件不包含外部 PD 控制器')} onClick={()=>download('duck.xml',mjcf(t))}>{tx('物理模型 · MJCF')}</button>
          {checks.length>0&&<button onClick={()=>download('verification.json',JSON.stringify(checks,null,2))}>{tx('验收结果 · JSON')}</button>}
          {list.length>0&&<button onClick={()=>download('sweep.json',JSON.stringify(list,null,2))}>{tx('扫描结果 · JSON')}</button>}
        </div>}
      </div>
    </header>
    {bake&&trace&&<div className="shade" role="dialog" aria-label={tx('写入场景确认')}>
      <div><h2>{tx('写入鸭头动画')}</h2><p>{tx('将在当前 3D 场景原点新增一个等比例的简化鸭头和 2 秒关节关键帧。使用本次仿真数据，忽略 CSV 对照。可在动画面板编辑，也可以一次撤销。')}</p>
      <button disabled={writing} onClick={()=>setBake(false)}>{tx('取消')}</button>
      <button className="primary" disabled={writing} onClick={()=>{
        setWriting(true);
        parent.postMessage({kind:'shanque.robotics.bake',angle:trace.angle,yaw:t.dual?trace.yaw:undefined},location.origin);
      }}>{writing?tx('正在写入…'):tx('新增到场景')}</button></div>
    </div>}
    {error&&<div className="alert" role="alert">{labError(error, tx)}<button onClick={()=>setError('')}>{tx('关闭')}</button></div>}
    <section className="stage">
      <div className="viewport" ref={host} data-testid="rig"/>
      {plotError&&<div className="hint">{tx('无法初始化 WebGL 2，仍可查看下方仿真数据')}</div>}
      <div className="sceneTitle"><small>MICRODUCK　/　{t.dual?'02':'01'} DOF</small><h1>{t.dual?tx('头颈双轴'):tx('鸭头俯仰')}<span>{replay?tx('记录回放'):playing?tx('播放中'):time===viewTime?tx('已完成'):tx('已暂停')}</span></h1></div>
      <div className="camera">
        <button aria-pressed={guides} onClick={()=>setGuides(!guides)}>{tx('辅助线')}</button>
        <button title={tx('侧视图')} onClick={()=>rig.current?.orient(true)}><Icon id="cube"/>{tx('侧视')}</button>
        <button title={tx('复位视角')} aria-label={tx('复位视角')} onClick={()=>rig.current?.orient()}><Icon id="focus"/></button>
      </div>
      <div className="values">
        <small>{replay?tx('记录俯仰'):tx('俯仰角')}</small><strong data-testid="angle">{angle.toFixed(2)}°</strong>
        <small>{tx('目标偏差')}</small><b>{(t.target-angle).toFixed(2)}°</b>
        <small>{tx('仿真力矩')}</small><b>{torque.toFixed(4)} <em>N·m</em></b>
        <div className="meter"><i style={{width:Math.min(100,100*Math.abs(torque)/t.torque)+'%',background:limited?'var(--gold)':'var(--mint)'}}/></div>
        <span className={limited?'gold':''}>{!t.powered?tx('电机断电'):limited?tx('达到上限'):tx('力矩利用率')+' '+Math.round(100*Math.abs(torque)/t.torque)+'%'}</span>
        {t.dual&&<><small>{tx('转头角')}</small><b>{yaw.toFixed(2)}°</b></>}
      </div>
      <div className="viewfoot"><span>{tx('拖动旋转　滚轮缩放')}　{guides&&<span className="mint">{tx('● 质心')}</span>}</span><span>{tx('积分 1 ms　·　控制')} {t.hz} Hz</span></div>
      {record&&<div className="compare"><span title={record.name}>{record.name}</span>
        <button aria-pressed={!!replay} onClick={()=>setFollow(!follow)}>{follow?tx('切回仿真'):tx('跟随记录')}</button>
        {follow&&!replay&&tx('当前无记录，显示仿真')}<button aria-label={tx('移除记录')} onClick={()=>{setRecord(null);setFollow(false)}}><Icon id="close"/></button>
      </div>}
    </section>
    <aside>
      <nav><button aria-pressed={tab==='setup'} onClick={()=>setTab('setup')}>{tx('实验参数')}</button>
      <button aria-pressed={tab==='test'} onClick={()=>setTab('test')}>{tx('批量测试')}</button></nav>
      <article>
      {tab==='setup'?<>
        <div className="group">
          <div className="label">{tx('实验模型')}<button className="text" onClick={()=>change(defaults)}>{tx('恢复默认')}</button></div>
          <select aria-label={tx('实验模型')} value={setup.dual?'dual':'single'} onChange={e=>change({...setup,dual:e.target.value==='dual'})}>
            <option value="single">{tx('单轴 · 俯仰')}</option><option value="dual">{tx('双轴 · 俯仰 + 转头')}</option>
          </select>
          <div className="scenarios">{cases.map((c,i)=><button key={c.name} title={tx.label(c.name)+tx('，载入标准参数')} aria-pressed={Object.entries(preset(i)).every(([k,v])=>setup[k as keyof Setup]===v)} onClick={()=>change(preset(i))}>{c.powered?c.grams+' g':tx('断电')}</button>)}</div>
        </div>
        <div className="group">
          <div className="label">{tx('关节设置')}<Switch name={tx('电机')} value={setup.powered} change={()=>change({...setup,powered:!setup.powered})}/></div>
          {field('target')}{setup.dual&&field('yaw')}{field('grams')}{field('radius')}{field('torque')}
        </div>
        <div className="group">
          <div className="label">{tx('PD 控制器')}<Switch name={tx('重力补偿')} value={setup.compensate} change={()=>change({...setup,compensate:!setup.compensate})}/></div>
          {field('kp')}{field('kd')}
          <label className="line">{tx('控制频率')}<select value={setup.hz} onChange={e=>change({...setup,hz:+e.target.value})}>
            {Array.from(new Set([50,60,100,200,500,1000,setup.hz])).map(n=><option key={n} value={n}>{n} Hz</option>)}
          </select></label>
          {field('delay')}
          <p>{tx('关节参数与增益作用于俯仰轴。每次修改从水平静止开始，计算 2 秒。教学模型不含零件碰撞。')}</p>
        </div>
      </>:<>
        <div className="group">
          <div className="label">{tx('基准验收')}{checks.length>0&&<span className="mint">{passCount} {tx('/ 4 通过')}</span>}</div>
          <p>{tx('标准单轴，目标 20°。核对第 2 秒的角度与全程力矩上限，允许角差 0.01°。')}</p>
          <button className="primary full" disabled={busy} onClick={()=>run('verify')}>{tx('运行四组验收')}</button>
          {checks.length>0&&<table><thead><tr><th>{tx('工况')}</th><th>{tx('预期 °')}</th><th>{tx('实测 °')}</th><th>{tx('回放')}</th></tr></thead>
          <tbody>{checks.map(c=><tr key={c.name}><td>{c.powered?c.grams+' g':tx('断电')}</td><td>{c.expected.toFixed(3)}</td><td>{c.final.toFixed(3)}</td><td><button className={c.pass?'mint':'gold'} onClick={()=>change(c.setup)}>{c.pass?tx('通过'):tx('失败')}</button></td></tr>)}</tbody></table>}
        </div>
        <div className="group">
          <div className="label">{tx('比例增益扫描')}</div>
          <p>{tx('使用当前参数，改变 Kp。按全程俯仰均方根误差升序排列。点击数值应用并回放。')}</p>
          <button className="full" onClick={()=>run('sweep')} disabled={busy||!setup.powered}>{setup.powered?tx('扫描 Kp'):tx('请先打开电机')}</button>
          {list.length>0&&<table><thead><tr><th>Kp</th><th>RMS °</th><th>{tx('终值 °')}</th><th>{tx('饱和 ms')}</th></tr></thead>
          <tbody>{list.map(c=><tr key={c.setup.kp}><td><button className="mint" onClick={()=>change(c.setup)}>{c.setup.kp}</button></td><td>{c.rms.toFixed(2)}</td><td>{c.final.toFixed(2)}</td><td>{c.saturation}</td></tr>)}</tbody></table>}
        </div>
      </>}
      </article>
    </aside>
    <section className="timeline">
      <div className="transport">
        <button aria-label={tx('回到起点')} title={tx('回到起点')} onClick={()=>seek(0)}><Icon id="reset"/></button>
        <button aria-label={tx('后退 1 ms')} title={tx('后退 1 ms')} onClick={()=>seek(time-1)}><Icon id="prev"/></button>
        <button className="primary" disabled={!trace||busy} aria-label={playing?tx('暂停'):tx('播放')} title={tx('播放 / 暂停')} onClick={toggle}><Icon id={playing?'pause':'play'}/></button>
        <button aria-label={tx('前进 1 ms')} title={tx('前进 1 ms')} onClick={()=>seek(time+1)}><Icon id="next"/></button>
        <output>{(time/1000).toFixed(3)} <em>s</em></output>
        <input aria-label={tx('时间轴')} type="range" min={0} max={viewTime} step={1} value={time} onChange={e=>seek(e.target.valueAsNumber)}/>
        <span>{viewTime/1000} s</span>
        <select aria-label={tx('回放速度')} value={rate} onChange={e=>setRate(+e.target.value)}>{[.05,.1,.25,.5,1,2].map(n=><option key={n} value={n}>{n}×</option>)}</select>
        <select aria-label={tx('回放帧率')} title={tx('回放显示帧率，不改变仿真步长')} value={fps} onChange={e=>setFps(+e.target.value)}>{[30,60,90,120,144,165,240,0].map(n=><option key={n} value={n}>{n?n+' FPS':tx('不限帧')}</option>)}</select>
      </div>
      <div className="chartTitle"><b><Icon id="chart"/>{tx('示波器')}</b>
        {(['angle','torque','speed',...(t.dual?['yaw']:[])] as Series[]).map(k=><button aria-pressed={series===k} key={k} onClick={()=>setSeries(k)}>{{angle:tx('俯仰角'),speed:tx('角速度'),torque:tx('力矩'),yaw:tx('转头角')}[k]}</button>)}
        <span className="spacer"/><button aria-pressed={zoom} onClick={()=>{setZoom(!zoom);seek(zoom?time:Math.min(200,time))}}>{zoom?tx('全程 2 s'):tx('放大前 200 ms')}</button>
      </div>
      {trace?<Scope trace={trace} time={time} seek={seek} view={series} zoom={zoom} record={record}/>:<p className="loading">{busy?tx('正在初始化 MuJoCo…'):tx('未获得仿真数据')}</p>}
    </section>
  </main>
}
function Workspace(){
  const [setup,setSetup]=useState(restore);
  const [live,setLive]=useState(()=>new URLSearchParams(location.search).get('mode')==='live');
  return live
    ? <Continuous setup={setup} save={download} exit={closeLab} back={()=>setLive(false)}/>
    : <Lab initial={setup} openClock={s=>{setSetup(s);setLive(true)}}/>;
}
createRoot(document.getElementById('root')!).render(<Workspace/>);
