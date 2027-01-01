import { useText } from './i18n';
import { useEffect, useMemo, useRef, useState } from 'react';
import { decodeMotion, motionTime, restKey, sampleMotion, type Motion, type MotionKey } from '@aige/core';
import { NumberInput } from './panels';
import * as A from './actions';

interface Props {
  id: string;
  raw?: string;
  ui?: boolean;
  motion?: Motion;
  save: (motion: Motion) => void;
  remove?: () => void;
  preview?: (key: MotionKey | null) => void;
}

export function MotionPanel({id, raw, ui, motion, save, remove, preview}: Props) {
  const tx = useText();
  const m = useMemo(() => motion ?? decodeMotion(raw || ''), [motion, raw]);
  const [t, seek] = useState<number | null>(null);
  const [playing, play] = useState(false);
  const cursor = useRef(0);
  const show = useRef(preview);
  show.current = preview;
  const jump = (v: number | null) => { play(false); seek(v); cursor.current = v ?? 0; };
  useEffect(() => {
    if (!m || !playing) return;
    const start = performance.now() - cursor.current*m.duration*1000;
    let frame = 0;
    const tick = () => {
      const seconds = (performance.now()-start)/1000;
      cursor.current = motionTime(m,seconds);
      seek(cursor.current);
      if (m.mode === 'once' && seconds >= m.duration) play(false);
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [m,playing]);
  useEffect(() => {
    const key = m && t !== null ? sampleMotion(m,t) : null;
    if (ui) show.current?.(key);
    else {
      const v = A.viewport();
      if (v) { v.motionPreview = key && m ? {id,key,
        commit: !playing && m.keys.some(k=>k.t===t)
          ? next=>save({...m, keys:m.keys.map(k=>k.t===t ? next : k)}) : undefined
      } : undefined; v.poke(); }
    }
  }, [m,t,id,ui,playing]);
  useEffect(() => () => {
    if (ui) show.current?.(null);
    else {
      const v = A.viewport();
      if (v?.motionPreview?.id === id) { v.motionPreview = undefined; v.poke(); }
    }
  },[id,ui]);

  const preset = (a: Partial<MotionKey>, b: Partial<MotionKey>, mode: Motion['mode']='pingpong') => {
    jump(0);
    save({duration:1, mode, ease:mode === 'loop' ? 'linear' : 'smooth',
      keys:[{...restKey,...a},{...restKey,...b,t:1}]});
  };
  if (!m) return <div className="motion">
    <span className="muted">{raw ? tx('数据无效，选择预设将替换原数据') : tx('选择起始效果，再编辑关键帧')}</span>
    <div className="row-motion">
      <button onClick={() => preset({}, {y:ui ? -32 : .5})}>{tx('上浮')}</button>
      <button onClick={() => preset({}, {scale:1.15})}>{tx('呼吸')}</button>
      <button onClick={() => preset({}, ui ? {rz:360} : {ry:360},'loop')}>{tx('旋转')}</button>
      {ui && <button onClick={() => preset({alpha:0,y:36},{},'once')}>{tx('淡入')}</button>}
    </div>
  </div>;
  const pos = t ?? 0;
  const i = m.keys.findIndex(k => Math.abs(k.t-pos)<.000001);
  const key = m.keys[i];
  const update = (patch: Partial<Motion>) => { jump(pos); save({...m,...patch}); };
  const edit = (field: keyof MotionKey, value: number) => {
    if (field === 'scale') value = Math.max(0,value);
    if (field === 'alpha') value = Math.min(1,Math.max(0,value));
    update({keys:m.keys.map((k,j) => i === j ? {...k,[field]:value} : k)});
  };
  const fields: [keyof MotionKey,string][] = ui ?
    [['x',tx('偏移 X')],['y',tx('偏移 Y')],['rz',tx('旋转 °')],['scale',tx('缩放')],['alpha',tx('透明度')]] :
    [['x',tx('偏移 X')],['y',tx('偏移 Y')],['z',tx('偏移 Z')],['rx',tx('旋转 X°')],['ry',tx('旋转 Y°')],['rz',tx('旋转 Z°')],['scale',tx('缩放')]];
  return <div className="motion">
    <div className="muted">{ui ? tx('显示时播放 · 偏移单位为参考像素') : tx('开局播放 · 仅改变显示，不移动碰撞体')}</div>
    <div className="field"><label>{tx('时长（秒）')}</label><NumberInput min={.05} max={600} step={.05} value={m.duration} onCommit={duration => update({duration:Math.min(600,Math.max(.05,duration))})}/></div>
    <div className="row-motion">
      <select aria-label={tx('播放方式')} value={m.mode} onChange={e=>update({mode:e.target.value as Motion['mode']})}>
        <option value="once">{tx('单次')}</option><option value="loop">{tx('循环')}</option><option value="pingpong">{tx('往返')}</option>
      </select>
      <select aria-label={tx('插值')} value={m.ease} onChange={e=>update({ease:e.target.value as Motion['ease']})}>
        <option value="linear">{tx('线性')}</option><option value="smooth">{tx('缓入缓出')}</option>
      </select>
    </div>
    <div className="row-motion">
      <button onClick={()=>{ if (!playing && pos >= 1) cursor.current=0; play(!playing); }}>{playing?tx('暂停'):tx('▶ 预览')}</button>
      <button onClick={()=>jump(null)}>{tx('还原')}</button>
      <span>{(pos*m.duration).toFixed(2)} {tx('秒')}</span>
    </div>
    <input aria-label={tx('动画时间')} type="range" min="0" max="1" step=".001" value={pos} onChange={e=>jump(Number(e.target.value))}/>
    <div className="row-motion">
      {m.keys.map(k=><button key={k.t} className={t!==null && key===k?'active':''} onClick={()=>jump(k.t)}>◆ {+(k.t*m.duration).toFixed(3)}s</button>)}
      <button disabled={playing || !!key || m.keys.length>=256} onClick={()=>update({keys:[...m.keys,sampleMotion(m,pos)].sort((a,b)=>a.t-b.t)})}>{tx('＋ 帧')}</button>
      {i>0 && i<m.keys.length-1 && <button onClick={()=>update({keys:m.keys.filter((_,j)=>j!==i)})}>{tx('删帧')}</button>}
    </div>
    {!ui && t===null && <span className="muted">{tx('原始姿态 · 拖动十字会移动整个对象，请先点 ◆ 选择关键帧。')}</span>}
    {!playing && (ui || t!==null) && (key ? fields.map(([p,label])=><div key={p} className="field"><label>{label}</label><NumberInput min={p==='scale'||p==='alpha'?0:undefined} max={p==='alpha'?1:undefined} value={key[p]} onCommit={v=>edit(p,v)}/></div>) :
      <span className="muted">{tx('点击 ◆ 修改关键帧，或在当前位置加帧')}</span>)}
    {remove && <button onClick={()=>{jump(null);remove();}}>{tx('移除动画')}</button>}
  </div>;
}
