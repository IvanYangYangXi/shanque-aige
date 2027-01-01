import { useText } from '../i18n';
import {useMemo} from 'react';
import {duration,type Trace} from '@aige/runtime/robotics';
import type {Recording} from './record';

export function Scope({trace,time,view,zoom,seek,record}:{
  trace:Trace; time:number; view:'angle'|'torque'|'speed'|'yaw';zoom:boolean;
  seek:(t:number)=>void;record:Recording|null;
}){
  const tx = useText();
  const n=zoom?200:duration;
  const series=trace[view], s=trace.setup;
  const reference=view==='angle'?s.target:view==='yaw'?s.yaw:view==='torque'?s.torque:0;
  const other=view==='speed'?undefined:record?.[view];
  const {low,high,main,overlay} = useMemo(()=>{
    let min=Math.min(0,reference,view==='torque'?-s.torque:0),max=Math.max(0,reference);
    for(const data of [series,other])if(data)for(let i=0;i<=n;i++){
      if(Number.isFinite(data[i])) { min=Math.min(min,data[i]);max=Math.max(max,data[i]); }
    }
    const gap=Math.max((max-min)*.14,view==='torque'?.005:1);
    const low=min-gap, high=max+gap;
    const path=(data?:Float64Array)=>{
      let d='',start=true;
      if(data)for(let i=0;i<=n;i++){
        if(!Number.isFinite(data[i])){start=true;continue;}
        d+=(start?'M':'L')+(i/n*1000).toFixed(2)+' '+((high-data[i])/(high-low)*100).toFixed(3);
        start=false;
      }
      return d;
    };
    return {low,high,main:path(series),overlay:path(other)};
  },[series,other,n,reference,view,s.torque]);
  const y=(value:number)=>(high-value)/(high-low)*100;
  const x=time/n*100;
  const unit=view==='torque'?'N·m':view==='speed'?'°/s':'°';
  const precision=view==='torque'?4:2;
  const tick=(v:number)=>+v.toFixed(view==='torque'?3:1);
  const read=(v:number)=>v.toFixed(precision)+' '+unit;
  return <div className="scope">
    <div className="legend">
      <span className="mint">{tx('实算')}　{read(series[time])}</span>
      {view!=='speed'&&<span className="gold">{view==='torque'?tx('限幅 ±'):tx('目标')+'　'}{read(reference)}</span>}
      {overlay&&<span className="blue">{tx('对照')}　{other && Number.isFinite(other[time])?read(other[time]):'—'}</span>}
    </div>
    <div className="plot" data-testid="plot"
      onPointerDown={e=>{const el=e.currentTarget; el.setPointerCapture(e.pointerId);seek(Math.round(n*Math.max(0,Math.min(1,(e.clientX-el.getBoundingClientRect().left)/el.clientWidth))));}}
      onPointerMove={e=>{const el=e.currentTarget;if(el.hasPointerCapture(e.pointerId))seek(Math.round(n*Math.max(0,Math.min(1,(e.clientX-el.getBoundingClientRect().left)/el.clientWidth))));}}>
      {[0,.25,.5,.75,1].map(k=><div className="grid-y" key={k} style={{top:k*100+'%'}}><span>{tick(high-(high-low)*k)}</span></div>)}
      {[0,.2,.4,.6,.8,1].map(k=><div className="grid-x" key={k} style={{left:k*100+'%'}}><span>{k*n} ms</span></div>)}
      <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-label={tx('仿真曲线')}>
        <defs><linearGradient id="wash" x2="0%" y2="100%"><stop stopColor="#48e3b7" stopOpacity=".16"/><stop offset="1" stopColor="#48e3b7" stopOpacity=".01"/></linearGradient></defs>
        <path fill="url(#wash)" d={main+' L1000 100 L0 100Z'}/>
        {[reference,...(view==='torque'?[-reference]:[])].map(v=><path key={v} stroke="#f5b75a" strokeDasharray="5 5" d={'M0 '+y(v)+'H1000'}/>)}
        <path d={main} stroke="#62ebc3" strokeWidth="2" fill="none"/>
        {overlay&&<path d={overlay} stroke="#91b4ff" strokeWidth="1.6" strokeDasharray="4 3" fill="none"/>}
      </svg>
      {x<=100&&<div className="cursor" style={{left:x+'%'}}><i style={{top:y(series[time])+'%'}}/></div>}
    </div>
  </div>;
}
