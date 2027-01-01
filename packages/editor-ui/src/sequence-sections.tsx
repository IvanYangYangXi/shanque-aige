import { translate, useText } from './i18n';
import {useEffect,useMemo,useRef,useState} from 'react';
import {overlap,sequenceClips,type SequenceClip} from '@aige/core';
import {Vector3} from 'three/webgpu';
import {AudioEngine,SequencePlayer,modelClips} from '@aige/runtime';
import {assetUrl} from './viewport';
import * as A from './actions';
import {get,toast,useStore,type MenuItem} from './store';
import {NumberInput} from './panels';

const save=(clips:SequenceClip[])=>void A.edit('编辑序列片段',[{op:'sequenceClips',clips}]);
export function useSections(reveal:(id:string)=>void){
  const raw=useStore(s=>s.doc?.settings.sequenceClips);
  const clips=useMemo(()=>sequenceClips(raw),[raw]);
  const [chosen,choose]=useState('');
  const player=useMemo(()=>new SequencePlayer(),[]);
  const audio=useRef<AudioEngine|null>(null);
  useEffect(()=>()=>{const v=A.viewport();if(v)v.sequenceListener=undefined;player.dispose();audio.current?.dispose();audio.current=null;},[player]);
  const update=(seconds:number,playing:boolean,rest:boolean)=>{
    const v=A.viewport();
    if(v)v.sequenceListener=playing && !rest?()=>audio.current?.update(v.camera):undefined;
    if(!v || rest){player.dispose();return;}
    if(playing && !audio.current && clips.some(c=>c.kind==='audio')){
      audio.current=new AudioEngine({positionOf:id=>{
        const node=v.view.nodes.get(id)?.node;
        if(!node)return null;
        const p=node.getWorldPosition(new Vector3());
        return [p.x,p.y,p.z];
      },urlOf:g=>{const a=A.assetOf(g);return a?assetUrl(a):null;},log:(_,msg)=>toast(msg)});
      void audio.current.ctx?.resume();
    }
    player.update(v.view,clips,seconds,playing?audio.current??undefined:undefined);
    v.poke();
  };
  const add=(c:SequenceClip)=>{
    const all=sequenceClips(get().doc?.settings.sequenceClips);
    save([...all,c]);choose(c.id);if(c.entity)reveal(c.entity);
  };
  const items=(start:number,target?:string,kind?:'audio'):MenuItem[]=>{
    const v=A.viewport();
    const out:MenuItem[]=[];
    const base={start,offset:0,speed:1,loop:false};
    const models=get().doc?.entities.filter(e=>e.components.Model && (!target || target===e.id))??[];
    if(v && !kind)for(const e of models){
      const {clips}=modelClips(v.view,e.id);
      for(const [name,clip] of clips)out.push({label:translate('骨骼动画 ·') + ' '+e.name+' / '+name,onClick:()=>{
        add({...base,kind:'skeleton',id:crypto.randomUUID(),entity:e.id,clip:name,length:Math.max(.01,clip.duration)});
      }});
    }

    const source=get().doc?.entities.find(e=>e.id===target && e.components.AudioSource);
    if(target && !source)return out;
    const sounds=get().assets.filter(a=>a.type==='audio');
    if(out.length && sounds.length)out.push('sep');
    if(!sounds.length && kind)out.push({label:translate('音频 · 请先在资源面板导入音频'),disabled:true,onClick(){}});
    for(const a of sounds)out.push({label:(source?translate('音源 ·') + ' '+source.name:translate('全局音频'))+' · '+a.name,onClick:()=>{
      const el=new Audio();
      const scene=get().scene;
      el.preload='metadata';
      el.onloadedmetadata=()=>{
        if(scene!==get().scene)return;
        const pitch=Number((source?.components.AudioSource as {pitch?:number})?.pitch??1);
        add({...base,kind:'audio',id:crypto.randomUUID(),guid:a.guid,entity:source?.id,mix:source?'crossfade':'add',
          volume:1,length:Number.isFinite(el.duration)?Math.max(.01,el.duration/pitch):1});
      };
      el.onerror=()=>toast(translate('无法读取音频时长，请检查文件格式'));
      el.src=assetUrl(a);
    }});
    return out;
  };
  return {clips,chosen,choose,items,update};
}

export function SectionRows({sections,duration,frames,time,jump,snap,owner}:{
  owner?:string;
  sections:ReturnType<typeof useSections>;duration:number;frames:boolean;time:number;jump:(s:number)=>void;snap:boolean;
}){
  const tx = useText();
  const {clips,chosen,choose}=sections;
  const [draft,setDraft]=useState<SequenceClip>();
  const display=clips.filter(c=>c.entity===owner).map(c=>draft?.id===c.id?draft:c);
  const rate=frames?30:1;
  const fmt=(seconds:number)=>frames?Math.round(seconds*rate):+seconds.toFixed(3);
  const change=(c:SequenceClip,patch:Partial<SequenceClip>)=>save(clips.map(x=>x===c?{...c,...patch} as SequenceClip:x));
  const drag=(e:React.PointerEvent<HTMLButtonElement>,c:SequenceClip)=>{
    if(e.button!==0)return;
    e.preventDefault();
    choose(c.id);
    const el=e.currentTarget, width=el.parentElement!.clientWidth;
    el.setPointerCapture(e.pointerId);
    let start=c.start;
    el.onpointermove=p=>{
      const s=Math.max(0,c.start+(p.clientX-e.clientX)*duration/width);
      start=snap?Math.round(s*30)/30:s;
      setDraft({...c,start});
    };
    const end=(commit:boolean)=>{
      el.onpointermove=el.onpointerup=el.onlostpointercapture=null;
      setDraft(undefined);
      if(commit && start!==c.start)change(c,{start});
      if(commit)jump(start);
    };
    el.onpointerup=()=>end(true);
    el.onlostpointercapture=()=>end(false);
  };
  return <>{display.map(c=>{
    const label=c.kind==='audio'?(owner?'♪ ':tx('全局音频 ·') + ' ')+(A.assetOf(c.guid)?.name??tx('音频缺失')):tx('骨骼 ·') + ' '+c.clip;
    const zones=display.flatMap(other=>{
      const region=overlap(c,other);
      if(!region)return [];
      const incoming=other.start>c.start || (other.start===c.start && display.indexOf(other)>display.indexOf(c))?other:c;
      return [{...region,add:incoming.kind==='audio' && incoming.mix==='add'}];
    });
    return <div key={c.id} data-section={c.id}>
      <div className={'seq-row'+(owner?' child-row':'')+(chosen===c.id?' channel-selected':'')}>
        <button onClick={()=>choose(chosen===c.id?'':c.id)} title={label}>{label}</button>
        <div className="seq-lane">
          <button className={'section-block '+c.kind} style={{left:c.start/duration*100+'%',width:c.length/duration*100+'%'}}
            title={tx('拖动调整起点，点击编辑片段')} onPointerDown={e=>drag(e,c)}>{c.kind==='skeleton'?c.clip:label}
            {zones.map((z,i)=><span className={'section-mix'+(z.add?' additive':'')} title={z.add?tx('叠加播放'):tx('交叉淡化')} key={i} style={{left:(z.start-c.start)/c.length*100+'%',width:z.length/c.length*100+'%'}}/>)}
          </button>
          <i style={{left:time/duration*100+'%'}}/>
        </div>
      </div>
      {chosen===c.id && <div className="seq-options section-edit">
        {tx('起点')} <NumberInput min={0} integer={frames} value={fmt(c.start)} onCommit={n=>change(c,{start:Math.max(0,n/rate)})}/>
        {tx('长度')} <NumberInput min={frames?1:1/30} integer={frames} value={fmt(c.length)} onCommit={n=>change(c,{length:Math.max(1/30,n/rate)})}/>
        {tx('素材偏移')} <NumberInput min={0} integer={frames} value={fmt(c.offset)} onCommit={n=>change(c,{offset:Math.max(0,n/rate)})}/>
        {frames?tx('帧'):tx('秒')}　{tx('速度')} <NumberInput min={.1} max={8} step={.01} value={c.speed} onCommit={n=>change(c,{speed:Math.max(.1,Math.min(8,n))})}/>
        {c.kind==='audio' && <>
          <label title={tx('后进入的片段决定交叠方式。不同混音组独立播放')}>{tx('进入方式')}
            <select aria-label={tx('音频交叠方式')} value={c.mix??'crossfade'} onChange={e=>change(c,{mix:e.target.value as 'add'|'crossfade'})}>
              <option value="add">{tx('叠加播放')}</option><option value="crossfade">{tx('交叉淡化')}</option>
            </select>
          </label> {tx('混音组')} <NumberInput min={1} integer value={c.lane??1} onCommit={n=>change(c,{lane:Math.max(1,Math.round(n))})}/> {tx('音量')} <NumberInput min={0} max={1} value={c.volume} onCommit={n=>change(c,{volume:Math.max(0,Math.min(1,n))})}/></>}
        <button aria-pressed={c.loop} onClick={()=>change(c,{loop:!c.loop})}>{tx('片段循环')}</button>
        <span>{zones.length?tx('交叠') + ' '+zones.map(z=>(z.add?tx('叠加') + ' ':tx('混合') + ' ')+fmt(z.length)).join(' / ')+(frames?' ' + tx('帧'):' ' + tx('秒')):c.kind==='audio'?tx('同组按后进入片段的方式交叠，不同组独立播放'):tx('同一模型的动作交叠时自动混合')}</span>
        <button onClick={()=>save(clips.filter(x=>x!==c))}>{tx('移除片段')}</button>
      </div>}
    </div>;
  })}</>;
}
