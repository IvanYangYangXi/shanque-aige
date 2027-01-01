import { useText } from './i18n';
import {useState,useLayoutEffect,useRef} from 'react';
import {type Motion,type ScalarKey} from '@aige/core';
import {NumberInput} from './panels';

type Side='incoming'|'outgoing';
const weightOf=(side:Side)=>side==='incoming'?'inWeight':'outWeight';
function control(keys:ScalarKey[],i:number,side:Side,ease:Motion['ease']){
  const k=keys[i]!, other=keys[i+(side==='incoming'?-1:1)];
  if(!other)return;
  const delta=other.t-k.t;
  const slope=k[side]??(ease==='smooth'?0:(other.value-k.value)/delta);
  const dt=delta*(k[weightOf(side)]??1/3);
  return {t:k.t+dt,value:k.value+dt*slope,slope};
}

export function CurveEditor({keys,ease,update,jump,t,duration,total,frames,close,min,max}:{min?:number;max?:number;
  keys:ScalarKey[];ease:Motion['ease'];update:(keys:ScalarKey[])=>void;
  jump:(seconds:number)=>void;t:number;duration:number;total:number;frames:boolean;close:()=>void;
}){
  const tx = useText();
  const [draft,setDraft]=useState<ScalarKey[]>();
  const [linked,link]=useState(false);
  const series=draft??keys;
  const index=Math.max(0,keys.findLastIndex(k=>k.t<=t+1e-7));
  const values=keys.flatMap((k,i)=>[k.value,control(keys,i,'incoming',ease)?.value??k.value,control(keys,i,'outgoing',ease)?.value??k.value]);
  const lo=Math.min(...values),hi=Math.max(...values);
  const span=Math.max(.001,hi-lo || Math.abs(hi)*.2 || 1);
  const canvas=useRef<SVGSVGElement>(null);
  const [width,setWidth]=useState(1000);
  useLayoutEffect(()=>{
    const observer=new ResizeObserver(([entry])=>{if(entry)setWidth(entry.contentRect.width);});
    observer.observe(canvas.current!);
    return ()=>observer.disconnect();
  },[]);
  const x=(u:number)=>width*u*duration/total;
  const y=(n:number)=>103-(n-(hi+lo)/2)*126/span;
  const point=(k:{t:number;value:number})=>x(k.t)+' '+y(k.value);
  const path=series.map((k,i)=>i===0?'M '+point(k):
    'C '+point(control(series,i-1,'outgoing',ease)!)+' '+point(control(series,i,'incoming',ease)!)+' '+point(k)).join(' ');
  const change=(i:number,patch:Partial<ScalarKey>)=>keys.map((k,j)=>i===j?{...k,...patch}:k);
  const slopePatch=(side:Side,n:number)=>linked?{incoming:n,outgoing:n}:{[side]:n};
  const drag=(e:React.PointerEvent<SVGCircleElement>,i:number,side?:Side)=>{
    if(e.button!==0)return;
    e.preventDefault();
    const el=e.currentTarget,box=el.ownerSVGElement!.getBoundingClientRect(),k=keys[i]!;
    el.closest<HTMLElement>('.curve-edit')?.focus({preventScroll:true});
    el.setPointerCapture(e.pointerId);
    jump(k.t*duration);
    let final:ScalarKey[]|undefined;
    el.onpointermove=p=>{
      if(Math.hypot(p.clientX-e.clientX,p.clientY-e.clientY)<2)return;
      const value=(hi+lo)/2+(103-(p.clientY-box.top)*206/box.height)*span/126;
      const time=(p.clientX-box.left)*total/(box.width*duration);
      if(side){
        const range=keys[i+(side==='incoming'?-1:1)]!.t-k.t;
        const weight=Math.min(1,Math.max(.001,(time-k.t)/range));
        final=change(i,{[weightOf(side)]:weight,...slopePatch(side,(value-k.value)/(weight*range))});
      }else{
        const left=keys[i-1],right=keys[i+1];
        const dt=Math.min(.00001,(right && left?right.t-left.t:1)/4);
        const next=left && right?Math.max(left.t+dt,Math.min(right.t-dt,time)):k.t;
        final=change(i,{value,t:next});
      }
      setDraft(final);
    };
    const finish=(commit:boolean)=>{
      el.onpointermove=el.onpointerup=el.onlostpointercapture=null;
      if(commit && final){update(final);jump(final[i]!.t*duration);}
      setDraft(undefined);
    };
    el.onpointerup=()=>finish(true);
    el.onlostpointercapture=()=>finish(false);
  };
  const k=series[index]!;
  const sides:Side[]=['incoming','outgoing'];
  return <div className="curve-edit" tabIndex={0}>
    <div>
      <strong>{tx('贝塞尔 ·')} {frames?Math.round(k.t*duration*30)+' ' + tx('帧'):+(k.t*duration).toFixed(3)+' ' + tx('秒')}</strong>
      {tx('数值')} <NumberInput min={min} max={max} value={k.value} onCommit={value=>update(change(index,{value}))}/>
      {sides.map(side=>{
        const h=control(series,index,side,ease);
        if(!h)return null;
        return <label key={side}>{side==='incoming'?tx('入斜率'):tx('出斜率')} <NumberInput value={h.slope/duration}
          onCommit={n=>update(change(index,slopePatch(side,n*duration)))}/></label>;
      })}
      <button aria-pressed={linked} onClick={()=>link(!linked)}>{linked?tx('切线联动'):tx('独立切线')}</button>
      <button onClick={()=>update(change(index,{incoming:0,outgoing:0}))}>{tx('水平')}</button>
      <button onClick={()=>update(change(index,{incoming:undefined,outgoing:undefined,inWeight:undefined,outWeight:undefined}))}>{tx('重置')}</button>
      <span>{tx('拖动节点改时间和数值，拖动橙色手柄改方向和长度')}</span>
      <button onClick={close}>{tx('收起曲线')}</button>
    </div>
    <section className="seq-row curve-plot"><b>{tx('数值 ↑')}</b><div className="seq-lane"><svg ref={canvas}>
      <path d={path} fill="none" stroke="#66c2ff" strokeWidth="2"/>
      <line x1={x(t)} x2={x(t)} y1="0" y2="206" stroke="#ff625c"/>
      {series.map((node,i)=><circle key={i} data-node={i} aria-label={tx('曲线关键帧') + ' '+(i+1)} cx={x(node.t)} cy={y(node.value)} r="5"
        fill={index===i?'white':'#63bfff'} onPointerDown={e=>drag(e,i)}/>)}
      {sides.map(side=>{
        const h=control(series,index,side,ease);
        return h && <g key={side}>
          <line x1={x(k.t)} y1={y(k.value)} x2={x(h.t)} y2={y(h.value)} stroke="#ffbe60"/>
          <circle aria-label={side==='incoming'?tx('入切线'):tx('出切线')} cx={x(h.t)} cy={y(h.value)} r="6" fill="#ffbe60"
            onPointerDown={e=>drag(e,index,side)}/>
        </g>;
      })}
    </svg></div></section>
  </div>;
}
