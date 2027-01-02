import { useEffect, useRef, useState } from 'react';
import { useText } from '../i18n';
import './monitor.css';

type Vector = number[] | null;
type Sample = {
  seq:number; age:number; hz:number|null; voltage:number|null; enabled:boolean|null;
  online:boolean; raw:number|null; calibrated:boolean; angle:number|null;
  imuSeq:number|null; imuHz:number|null; acc:Vector; gyro:Vector; gravity:Vector;
};
type Frame = {time:number; sample:Sample; imu:boolean};
const colors=['#69e4c0','#ffc370','#95bdff'];
const fmt=(v:number|null|undefined,d=2)=>v==null?'—':v.toFixed(d);
const key='shanque.robotics.duck.ip';
const windowMs=10000;

function Plot({frames,field,title}:{frames:Frame[];field:'raw'|'acc'|'gyro';title:string}){
  const tx=useText();
  const raw=field==='raw';
  const points=frames.map(({time,sample,imu})=>({time,v:raw?[sample.raw]:imu?sample[field]:null}));
  const end=points.at(-1)?.time??0;
  const values=points.flatMap(p=>p.v??[]).filter((v):v is number=>v!=null);
  const low=Math.min(...values),high=Math.max(...values);
  const mid=values.length?(low+high)/2:0;
  const span=values.length?Math.max(raw?4:0.1,(high-low)*.6):1;
  return <div className="dm-plot">
    <div className="dm-line"><strong>{title}</strong><span>{tx('最近十秒')}</span></div>
    <svg viewBox="0 0 460 126" role="img" aria-label={title}>
      {[0,1,2].map(i=><g key={i}>
        <path d={'M55 '+(10+52*i)+'h400'} stroke="#34434f" strokeDasharray="3 3"/>
        <text x="0" y={14+52*i} fill="#a9b7c7" fontSize="11">{values.length?fmt(mid+(1-i)*span,raw?0:2):'—'}</text>
      </g>)}
      {(raw?[0]:[0,1,2]).map(j=>{
        let line='',last=-Infinity;
        for(const p of points){
          const value=p.v?.[j];
          if(value==null){last=-Infinity;continue}
          const x=455-(end-p.time)*400/windowMs;
          const y=62-(value-mid)*52/span;
          line+=(p.time-last>500?'M':'L')+x+' '+y+' ';
          last=p.time;
        }
        return <path key={j} d={line} stroke={colors[j]} strokeWidth="2" fill="none"/>;
      })}
    </svg>
    {!raw&&<div className="dm-xyz">{['X','Y','Z'].map((axis,i)=><span key={axis} style={{color:colors[i]}}>{axis}　{fmt(points.at(-1)?.v?.[i],3)}</span>)}</div>}
  </div>
}

export function Monitor({close}:{close:()=>void}){
  const tx=useText();
  const dialog=useRef<HTMLDialogElement>(null);
  const [ip,setIp]=useState(()=>localStorage.getItem(key)??'');
  const [host,setHost]=useState('');
  const [frames,setFrames]=useState<Frame[]>([]);
  const [state,setState]=useState<'未连接'|'正在连接'|'实时反馈'|'反馈过期'|'连接失败，自动重试中'|'地址无效'>('未连接');
  useEffect(()=>{dialog.current?.showModal()},[]);
  useEffect(()=>{
    if(!host)return;
    const abort=new AbortController();
    let pending=0,seq=-1,imuSeq:number|null=null,changed=0,imuChanged=0,received=performance.now();
    const stale=()=>{setFrames([]);setState('反馈过期')};
    const watchdog=window.setInterval(()=>{
      if(performance.now()-received>1000){
        setState(old=>old==='实时反馈'?'反馈过期':old);
        setFrames(old=>old.length?[]:old);
      }
    },250);
    async function poll(){
      let delay=100;
      try {
        const token=new URL(window.parent.location.href).searchParams.get('token');
        const r=await fetch('/api/robotics/status?ip='+encodeURIComponent(host),{
          headers:{'x-shanque-monitor':'1',...(token?{'x-aige-token':token}:{})},
          cache:'no-store',signal:abort.signal});
        if(!r.ok)throw Error();
        const sample:Sample=await r.json();
        if(abort.signal.aborted)return;
        const time=performance.now();
        received=time;
        if(seq!==sample.seq){changed=time;seq=sample.seq}
        if(imuSeq!==sample.imuSeq){imuChanged=time;imuSeq=sample.imuSeq}
        if(sample.age>500||time-changed>500){stale()}
        else{
          const imu=imuSeq!==null&&time-imuChanged<=500&&!!sample.acc&&!!sample.gyro;
          setFrames(old=>[...old.filter(p=>time-p.time<windowMs),{time,sample,imu}]);
          setState('实时反馈');
        }
      }catch{
        if(abort.signal.aborted)return;
        setFrames([]);setState('连接失败，自动重试中');delay=1500;
      }
      pending=window.setTimeout(poll,delay);
    }
    void poll();
    return ()=>{abort.abort();clearTimeout(pending);clearInterval(watchdog)};
  },[host]);
  const frame=frames.at(-1),s=frame?.sample;
  return <dialog className="dm" ref={dialog} onCancel={close} onKeyDown={e=>e.stopPropagation()} aria-label={tx('实体设备')}>
    <div className="dm-line"><h2>{tx('实体设备')}　<small>XGO-Duck · {tx('只读监控')}</small></h2>
      <button onClick={close}>{tx('返回实验室')}</button></div>
    <form onSubmit={e=>{
      e.preventDefault();
      if(host){setHost('');setFrames([]);setState('未连接');return}
      const address=ip.trim();
      if(!/^(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(address)||
         address.split('.').some(x=>Number(x)>255||String(Number(x))!==x)){setState('地址无效');return}
      localStorage.setItem(key,address);setHost(address);setState('正在连接');
    }}>
      <input aria-label="IPv4" placeholder={tx('开发板局域网 IP')} value={ip} readOnly={!!host} onChange={e=>setIp(e.target.value)}/>
      <button className={host?'':'primary'}>{host?tx('断开连接'):tx('连接设备')}</button>
      <strong role="status" style={{color:s?'var(--mint)':'var(--gold)'}}>{tx(state)}</strong>
      <span className="spacer"/><span>MCU {fmt(s?.hz,1)} Hz　{tx('反馈年龄')} {fmt(s?.age,0)} ms　{fmt(s?.voltage,1)} V</span>
    </form>
    <div className="dm-grid">
      <div className="dm-card">
        <div className="dm-line"><h3>31 · {tx('头部点头')}</h3><b>{!s?'—':!s.online?tx('设备离线'):s.raw==null?tx('无有效反馈'):tx('设备在线')}</b></div>
        <div className="dm-value">{fmt(s?.raw,0)} <small>{tx('编码器读数')}</small></div>
        <Plot frames={frames} field="raw" title={tx('位置原始值')}/>
        <p>{tx('板载角度')}　{fmt(s?.angle)}°　{s?.raw!=null&&(s.calibrated?tx('已标定'):tx('未标定，仅供参考'))}</p>
        <p>{tx('驱动使能')}　{s?.enabled==null?'—':s.enabled?tx('已使能'):tx('未使能')}</p>
        <p>MCU # {s?.seq??'—'}</p>
      </div>
      <div className="dm-card">
        <div className="dm-line"><h3>IMU · {tx('惯性测量单元')}</h3><b>{!s?'—':frame?.imu?fmt(s.imuHz,1)+' Hz':tx('无有效反馈')}</b></div>
        <Plot frames={frames} field="acc" title={tx('三轴加速度')}/>
        <Plot frames={frames} field="gyro" title={tx('三轴角速度')}/>
        <p>{tx('重力方向')}　{['X','Y','Z'].map((x,i)=>x+' '+fmt(frame?.imu?s?.gravity?.[i]:null)).join('　')}</p>
      </div>
    </div>
    <small>{tx('图表使用设备接口原值，自动缩放。页面每次读完约 100 ms 后再采样，关闭即停止。')}</small>
  </dialog>
}
