import { translate, useText } from './i18n';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {openMenu} from './overlays';
import {useSections,SectionRows} from './sequence-sections';
import {CurveEditor} from './curve-editor';
import {groups,rows,put,move,erase,insert,isGroup,has,title,times,same,type Row} from './sequence-keys';
import {isMaterialPath,propertySpec,type MaterialPath,poseGroups,cameraAt,cameraCuts,motionPose,motionProperties,sampleProperties, scalarAt,type MotionAxis,type ScalarKey,type PropertyPath,type CameraCut, decodeMotion, motionTime, restKey, sampleMotion, type Motion, type MotionKey } from '@aige/core';
import {Color} from 'three/webgpu';
import { ColorInput,NumberInput } from './panels';
import { useStore, set, type MenuItem } from './store';
import * as A from './actions';

const fps=30;
const clamp=(x:number,max:number)=>Math.min(max,Math.max(0,x));
const stamp=(s:number)=>Number(s.toFixed(3))+'s';
const save=(id:string,m:Motion)=>void A.edit('编辑变换轨道',[{op:'update',id,components:{KeyframeMotion:{clip:JSON.stringify(m)}}}]);
export function AnimationDock(){
  const tx = useText();
  const doc=useStore(s=>s.doc);
  const id=useStore(s=>s.selection.length===1?s.selection[0]:undefined);
  const running=useStore(s=>s.playing);
  const entity=doc?.entities.find(e=>e.id===id);
  const shared=!!entity?.components.MaterialTrack;
  const tracks=useMemo(()=>doc?.entities.flatMap(e=>{
    const raw=(e.components.KeyframeMotion as {clip?:string}|undefined)?.clip;
    const motion=raw && decodeMotion(raw);
    return motion?[{id:e.id,name:e.name,motion}]:[];
  })??[],[doc]);
  const m=tracks.find(track=>track.id===id)?.motion;
  const cameras=doc?.entities.filter(e=>e.components.Camera)??[];
  const cuts=useMemo(()=>cameraCuts(doc?.settings.cameraCuts),[doc?.settings.cameraCuts]);
  const [expanded,expand]=useState<string[]>([]);
  const reveal=(target:string)=>expand(old=>old.includes(target)?old:[...old,target]);
  const sections=useSections(reveal);
  const media=sections.clips;
  const [emptyCutLane,setEmptyCutLane]=useState(false);
  const [follow,setFollow]=useState(false);
  const [showCurve,show]=useState(false);
  const [loop,setLoop]=useState(false);
  const [frames,setFrames]=useState(false);
  const [curve,setCurve]=useState<string>('');
  useEffect(()=>{if(showCurve && curve)document.querySelector('.curve-edit')?.scrollIntoView({block:'nearest'});},[curve,showCurve]);
  const [pending,setPending]=useState<{id:string;key:MotionKey}>();

  const tail=cuts.at(-1);
  const duration=Math.max(tracks.length || media.length ? .05 : 1,...tracks.map(t=>t.motion.duration),...media.map(c=>c.start+c.length),tail?tail.time+1/fps:0);
  const empty=!tracks.length && !cuts.length && !media.length;
  const format=(s:number)=>frames?Math.round(s*fps)+translate('帧数后缀'):stamp(s);

  const saveCuts=(next:CameraCut[])=>void A.edit('编辑镜头切换',[{op:'cameraCuts',cuts:next.sort((a,b)=>a.time-b.time)}]);
  const trackScroll=useRef<HTMLDivElement>(null);
  const [seconds,seek]=useState(0);
  const [playing,play]=useState(false);
  const [auto,setAuto]=useState(true);
  const [rest,setRest]=useState(false);
  const [snap,setSnap]=useState(true);
  const [selection,selectRow]=useState<{id:string;row?:Row}>();
  const selectedRow=selection?.id===id?selection?.row:undefined;
  const focusRow=(target:string,row?:Row)=>{
    sections.choose('');
    if(id!==target)A.select([target]);
    selectRow({id:target,row});
    if(row){
      reveal(target);

      setCurve(isGroup(row)?poseGroups[row][0]:row);
    }
  };
  const [copied,copy]=useState<MotionKey>();
  const [zoom,setZoom]=useState(1);
  const time=Math.min(seconds,duration);
  const t=m?Math.min(1,time/m.duration):0;
  const index=m?.keys.findIndex(k=>same(k.t,t))??-1;
  const key=m?.keys[index];
  const active=m && time<=m.duration+1e-7;
  const editable=active && !playing && !rest && (!!key || m.keys.length<256);
  const current=m && (pending && pending.id===id && same(pending.key.t,t)?pending.key:sampleMotion(m,t));
  const jump=(s:number)=>{setPending(undefined);play(false);setRest(false);seek(clamp(s,duration));};
  const toggle=()=>{setPending(undefined);if(!playing && time>=duration)seek(0);setRest(false);play(!playing);};
  const cursor=useRef(0);
  cursor.current=time;
  useEffect(()=>{
    if(running || empty){play(false);return;}
    if(!playing)return;
    const start=performance.now()-cursor.current*1000;
    let frame=0;
    const tick=()=>{
      const next=(performance.now()-start)/1000;
      seek(loop?next%duration:Math.min(duration,next));
      if(!loop && next>=duration)play(false);
      else frame=requestAnimationFrame(tick);
    };
    frame=requestAnimationFrame(tick);
    return ()=>cancelAnimationFrame(frame);
  },[playing,running,duration,tracks.length,cuts.length,media.length,loop]);
  const cutId=cameraAt(cuts,time);
  const oldPilot=useRef<string|null>(null);
  useEffect(()=>{
    if(!follow || running)return;
    oldPilot.current=A.viewport() ? useStore.getState().pilotId : null;
    return ()=>{if(!useStore.getState().playing)A.viewport()?.switchCamera(oldPilot.current);};
  },[follow,running]);
  useEffect(()=>{
    if(follow && !running)A.viewport()?.switchCamera(cutId??oldPilot.current);
  },[cutId,follow,running]);
  useEffect(()=>{if(!cuts.length)setFollow(false);},[cuts.length]);
  const zoomBy=(ratio:number)=>setZoom(n=>Math.max(.1,Math.min(64,n*ratio)));
  useEffect(()=>{
    const el=trackScroll.current;
    if(!el)return;
    const wheel=(e:WheelEvent)=>{
      if(!e.ctrlKey && !e.altKey)return;
      e.preventDefault();
      const before=el.scrollWidth,offset=e.clientX-el.getBoundingClientRect().left;
      const point=(el.scrollLeft+offset)/before;
      zoomBy(Math.exp(-e.deltaY*.002));
      requestAnimationFrame(()=>{el.scrollLeft=point*el.scrollWidth-offset;});
    };
    el.addEventListener('wheel',wheel,{passive:false});
    return ()=>el.removeEventListener('wheel',wheel);
  },[tracks.length,cuts.length,media.length,running]);

  // Pose every track on one clock, but write only to the selected object.
  useLayoutEffect(()=>{
    const v=A.viewport();
    if(!v)return;
    sections.update(time,playing,running || rest);
    v.shotPreview=follow && !running && !rest?{cuts,time}:undefined;
    v.trackPreviews.clear();
    v.cameraRecorders.clear();
    v.propertyPreviews.clear();
    if(!running && !rest){
      for(const track of tracks){
        const clip=track.motion;
        const local=time<=clip.duration ? time/clip.duration : motionTime(clip,time);
        const staged=pending && pending.id===track.id && same(pending.key.t,local)?pending.key:undefined;
        v.trackPreviews.set(track.id,staged??sampleMotion(clip,local));
        if(clip.properties)v.propertyPreviews.set(track.id,sampleProperties(clip,local));
        if(!playing && (clip.keys.length<256 || clip.keys.some(k=>same(k.t,local)))){
          v.cameraRecorders.set(track.id,next=>{
            if(auto)save(track.id,insert(clip,{...next,t:local}));
            else setPending({id:track.id,key:{...next,t:local}});
          });
        }
      }
    }
    const pose=id && v.trackPreviews.get(id);
    v.setPreview(id && pose && m ? {id,key:pose,commit:editable?v.cameraRecorders.get(id):undefined}:undefined);
  },[id,tracks,m,editable,running,rest,time,t,key,playing,pending,auto,media,follow,cuts]);
  useLayoutEffect(()=>()=>{const v=A.viewport();if(v)v.shotPreview=undefined;v?.trackPreviews.clear();v?.cameraRecorders.clear();v?.propertyPreviews.clear();v?.setPreview(undefined);},[]);


  const create=(end:Partial<MotionKey>={},mode:Motion['mode']='once')=>{
    if(!id)return;
    play(false);seek(0);setRest(false);
    save(id,{duration:1,mode,ease:'smooth',keys:[{...restKey},{...restKey,...end,t:1}]});
  };
  const keyAt=(target:string,clip:Motion,u:number,row?:Row)=>{
    if(u<0 || u>1+1e-7)return;
    const obj=doc?.entities.find(e=>e.id===target);
    const staged=pending?.id===target && same(pending.key.t,u)?pending.key:undefined;
    const baseValue=(p:PropertyPath)=>{
      if(isMaterialPath(p))return A.viewport()?.view.materialValues(target)[p]??0;
      const [comp,k]=p.split('.');
      return Number((obj?.components[comp!] as Record<string,unknown>)?.[k!]);
    };
    const parameterOnly=obj?.components.MaterialTrack || (obj?.components.PostProcessVolume && !groups.some(g=>times(clip,g).length));
    const next=parameterOnly && !row?
      (Object.keys(clip.properties??{}) as PropertyPath[]).reduce((motion,p)=>put(motion,Math.min(1,u),baseValue,p),clip):
      put(clip,Math.min(1,u),baseValue,row,staged);
    jump(u*clip.duration);
    if(next!==clip)save(target,next);
  };
  const add=()=>{
    const target=pending?.id??id;
    const clip=tracks.find(tr=>tr.id===target)?.motion;
    if(target && clip)keyAt(target,clip,pending?.key.t??time/clip.duration);
  };
  const remove=()=>{
    if(!id || !m || !active || !times(m,selectedRow).some(u=>same(u,t)))return;
    jump(time);save(id,erase(m,t,selectedRow));
  };
  const paste=()=>{
    if(id && m && active && copied && (key || m.keys.length<256)){
      jump(time);
      save(id,insert(m,{...copied,t:key?.t??t}));
    }
  };
  const patch=(change:Partial<Motion>)=>{
    if(!id || !m)return;
    jump(time);save(id,{...m,...change});
  };
  const field=(p:keyof MotionKey,value:number)=>{
    if(!editable || !id || !current || !m)return;
    const next={...current,[p]:p==='scale'?Math.max(0,value):value};
    if(auto)save(id,insert(m,next,p==='scale'?'scale':p.startsWith('r')?'rotation':'position'));else setPending({id,key:next});
  };
  const capture=(e:React.PointerEvent<HTMLDivElement>)=>{
    if(e.button!==0)return;
    e.preventDefault();
    const el=e.currentTarget,box=el.getBoundingClientRect();
    el.focus({preventScroll:true});
    const scrub=(x:number)=>{
      const raw=duration*(x-box.left)/box.width;
      jump(snap?Math.round(raw*fps)/fps:raw);
    };
    scrub(e.clientX);
    el.setPointerCapture(e.pointerId);
    el.onpointermove=p=>scrub(p.clientX);
    el.onlostpointercapture=()=>{el.onpointermove=el.onlostpointercapture=null;};
  };
  // Cuts and scalar keys share the ruler's snapping and commit one undo entry on release.
  const retime=(e:React.PointerEvent<HTMLButtonElement>,start:number,max:number,commit:(n:number)=>void)=>{
    if(e.button!==0)return;
    e.preventDefault();
    e.currentTarget.focus({preventScroll:true});
    const el=e.currentTarget, lane=el.parentElement!.getBoundingClientRect();
    const begin=e.clientX;
    let target=start;
    jump(start);
    el.setPointerCapture(e.pointerId);
    el.onpointermove=event=>{
      const delta=event.clientX-begin;
      if(Math.abs(delta)<3)return;
      const raw=start+duration*delta/lane.width;
      target=clamp(snap?Math.round(raw*fps)/fps:raw,max);
      el.style.left=target/duration*100+'%';
      jump(target);
    };
    const finish=(apply:boolean)=>{
      el.onpointerup=el.onpointermove=el.onlostpointercapture=null;
      el.style.left=start/duration*100+'%';
      if(apply && !same(target,start))commit(target);
    };
    el.onpointerup=()=>finish(true);
    el.onlostpointercapture=()=>finish(false);
  };
  const steps=Math.min(Math.ceil(10*zoom),frames?Math.max(1,Math.round(duration*fps)):Infinity);
  const paths=(Object.keys(motionProperties) as PropertyPath[]).filter(path=>{
    const [comp,field]=path.split('.');
    const data=entity?.components[comp!] as Record<string,unknown>|undefined;
    if(!data || (comp==='Primitive' && data.material))return false;

    if(path==='Light.range' && !['point','spot'].includes(String(data.type)))return false;
    if(path==='Light.angle' && data.type!=='spot')return false;
    return typeof data[field!]==='number';
  });
  const setChannel=(path:PropertyPath,keys:ScalarKey[])=>{
    if(!m)return;
    const properties={...m.properties};
    properties[path]=keys;
    patch({properties});
  };
  const putValue=(path:PropertyPath,value:number)=>{
    if(!active || !m)return;
    const [,min,max]=propertySpec(path);
    const prev=m.properties?.[path]??[];
    const other=prev.filter(k=>!same(k.t,t));
    if(other.length>=256)return;
    setChannel(path,[...other,{...prev.find(k=>same(k.t,t)),t,value:Math.max(min,Math.min(max,value))}].sort((a,b)=>a.t-b.t));
  };
  const putProperty=(selected:PropertyPath)=>{
    if(!entity || !m)return;
    const channel=m.properties?.[selected];
    const [component,field]=selected.split('.');
    const base=isMaterialPath(selected)?A.viewport()?.view.materialValues(entity.id)[selected]:Number((entity.components[component!] as Record<string,unknown>)[field!]);
    if(base===undefined || !Number.isFinite(base))return;
    focusRow(entity.id,selected);
    putValue(selected,channel?.length?scalarAt(channel,t,m.ease):base);
    if(showCurve)setCurve(selected);
  };
  const colorPaths=(prefix:string)=>['R','G','B'].map(ch=>(prefix+ch) as MaterialPath);
  const colorAt=(prefix:string)=>{
    const base=id?A.viewport()?.view.materialValues(id):undefined;
    const rgb=colorPaths(prefix).map(path=>{
      const keys=m?.properties?.[path];
      return keys?.length?scalarAt(keys,t,m!.ease):base?.[path]??0;
    });
    return new Color().fromArray(rgb);
  };
  const keyColor=(prefix:string,color:Color)=>{
    if(!id || !m || !active || playing || rest)return;
    const properties={...m.properties};
    const rgb=color.toArray();
    const paths=colorPaths(prefix);
    for(const [i,path] of paths.entries()){
      const keys=properties[path]??[];
      const other=keys.filter(k=>!same(k.t,t));
      if(other.length>=256)return;
      properties[path]=[...other,{...keys.find(k=>same(k.t,t)),t,value:rgb[i]!}].sort((a,b)=>a.t-b.t);
    }
    focusRow(id,paths[0]!);patch({properties});
  };
  const colorPrefix=selectedRow && isMaterialPath(selectedRow) && /\.(base|emissive)[RGB]$/.test(selectedRow)?selectedRow.slice(0,-1):undefined;
  const materialMenu=(e:React.MouseEvent,instanceSlot?:string)=>{
    if(!id)return;
    const createChannels=(channels:Partial<Record<PropertyPath,number>>)=>{
      const length=Math.min(600,Math.max(duration,1));
      const properties:Motion['properties']={};
      for(const [path,value] of Object.entries(channels)){
        if(value===undefined)return;
        properties[path as PropertyPath]=[{t:Math.min(1,time/length),value}];
      }
      save(id,{duration:length,mode:'once',ease:'smooth',keys:[{...restKey,groups:[]},{...restKey,t:1,groups:[]}],properties});
      focusRow(id,Object.keys(properties)[0] as PropertyPath);
    };
    const values=A.viewport()?.view.materialValues(id)??{};
    const paths=Object.keys(values) as MaterialPath[];
    const entries:MenuItem[]=[];
    for(const slot of new Set(paths.map(p=>p.slice(9,p.lastIndexOf('.'))))){
      if(instanceSlot && instanceSlot!==slot)continue;
      if(entries.length)entries.push('sep');
      const guid=A.viewport()?.view.materialGuid(id,slot);
      if(guid && !shared && !instanceSlot){
        const local=Object.keys(m?.properties??{}).some(path=>path.startsWith('Material.'+slot+'.'));
        entries.push({label:tx('材质资产 ·') + ' '+(A.assetOf(guid)?.name??slot),hint:tx('所有共享引用'),onClick:()=>void A.animateMaterial(guid,duration)},
          {label:(local?tx('编辑对象实例 ·') + ' ':tx('创建对象实例 ·') + ' ')+slot,hint:tx('仅当前槽 ›'),onClick:()=>materialMenu(e,slot)});
        continue;
      }
      entries.push({label:shared?tx('材质资产 · 所有共享引用'):tx('对象实例 ·') + ' '+slot,disabled:true,onClick(){}});
      for(const path of paths){
        if(path.slice(9,path.lastIndexOf('.'))!==slot)continue;
        if(/\.(base|emissive)[RGB]$/.test(path)){
          if(path.endsWith('R')){
            const prefix=path.slice(0,-1);
            entries.push({label:slot+' · '+(prefix.endsWith('.base')?tx('基础色'):tx('自发光'))+' RGB',
              hint:tx('颜色'),onClick:()=>m?keyColor(prefix,colorAt(prefix)):createChannels(Object.fromEntries(colorPaths(prefix).map(p=>[p,values[p]])))});
          }
          continue;
        }
        if(slot==='图元' && !(entity?.components.Primitive as {material?:string})?.material && /\.(metallic|roughness)$/.test(path)){
          const legacy=path.endsWith('metallic')?'Primitive.metallic':'Primitive.roughness';
          entries.push({label:tx.label(title(path)),onClick:()=>m?putProperty(legacy):createChannels({[legacy]:values[path]})});continue;
        }
        entries.push({label:tx.label(title(path)),hint:m?.properties?.[path]?tx('打帧'):tx('添加'),onClick:()=>m?putProperty(path):createChannels({[path]:values[path]})});
      }
    }
    if(!entries.length)entries.push({label:tx('模型或材质尚未加载'),disabled:true,onClick(){}});
    openMenu(e,entries);
  };
  const axes={x:tx('位置 X'),y:tx('位置 Y'),z:tx('位置 Z'),rx:tx('旋转 X'),ry:tx('旋转 Y'),rz:tx('旋转 Z'),scale:tx('等比缩放')};
  const axis=curve as MotionAxis;
  const propertyCurve=m?.properties?.[curve as PropertyPath];
  const group=groups.find(g=>poseGroups[g].some(p=>p===axis));
  const framesForAxis=m && group?m.keys.filter(k=>has(k,group)):undefined;
  const points=propertyCurve??framesForAxis?.map(k=>({t:k.t,value:k[axis],incoming:k.incoming?.[axis],outgoing:k.outgoing?.[axis],inWeight:k.inWeight?.[axis],outWeight:k.outWeight?.[axis]}));
  const updatePoints=(keys:ScalarKey[])=>{
    if(!m || !id)return;
    if(propertyCurve){
      const path=curve as PropertyPath,[,min,max]=propertySpec(path);
      setChannel(path,keys.map(k=>({...k,value:Math.max(min,Math.min(max,k.value))})));return;
    }
    if(!group || !framesForAxis)return;
    const j=keys.findIndex((k,i)=>k.t!==framesForAxis[i]!.t);
    const next=j<0?m:move(m,framesForAxis[j]!.t,keys[j]!.t,group);
    if(j>=0 && next===m)return;
    let i=0;
    patch({keys:next.keys.map(k=>{
      if(!has(k,group))return k;
      const node=keys[i++]!;
      return {...k,[axis]:axis==='scale'?Math.max(0,node.value):node.value,
        inWeight:{...k.inWeight,[axis]:node.inWeight},outWeight:{...k.outWeight,[axis]:node.outWeight},
        incoming:{...k.incoming,[axis]:node.incoming},outgoing:{...k.outgoing,[axis]:node.outgoing}};
    })});
  };
  useLayoutEffect(()=>{
    const base=entity?.components.Transform as Parameters<typeof motionPose>[0]|undefined;
    if(!id || !m || !current || !base || running || !editable){
      if(useStore.getState().sequenceFields)set({sequenceFields:undefined});
      return;
    }
    const pose=motionPose(base,current);
    const values:Record<string,unknown>={'Transform.pos':pose.pos,'Transform.rot':pose.rot,'Transform.scale':pose.scale};
    for(const p of paths){
      const [name,k]=p.split('.');
      const keys=m.properties?.[p];
      values[p]=keys?.length?scalarAt(keys,t,m.ease):(entity!.components[name!] as Record<string,unknown>)[k!];
    }
    set({sequenceFields:{id,values,write:(path,value)=>{
      if(typeof value==='number'){
        const property=path as PropertyPath;
        if(!m.properties?.[property])focusRow(id,property);
        else reveal(id);
        putValue(property,value);return;
      }
      if(!Array.isArray(value))return;
      const next={...current};
      if(path==='Transform.pos'){next.x=value[0]-base.pos[0];next.y=value[1]-base.pos[1];next.z=value[2]-base.pos[2];}
      if(path==='Transform.rot'){next.rx=value[0]-base.rot[0];next.ry=value[1]-base.rot[1];next.rz=value[2]-base.rot[2];}
      if(path==='Transform.scale'){
        const i=value.findIndex((x,j)=>x!==pose.scale[j] && base.scale[j]);
        if(i>=0)next.scale=Math.max(0,value[i]/base.scale[i]!);
      }
      if(auto)save(id,insert(m,next,path==='Transform.pos'?'position':path==='Transform.rot'?'rotation':'scale'));else setPending({id,key:next});
    }}});
  },[entity,id,m,time,auto,editable,running,pending]);
  useLayoutEffect(()=>()=>set({sequenceFields:undefined}),[]);
  if(running)return <div className="empty">{tx('停止运行后编辑动画')}</div>;
  const bindPost=async(at:number)=>{
    const selected=entity?.components.PostProcessVolume?entity:undefined;
    const existing=selected && tracks.find(tr=>tr.id===selected.id);
    const motion:Motion={duration:Math.min(600,Math.max(duration,1)),mode:'once',ease:'smooth',
      keys:[{...restKey,groups:[]},{...restKey,t:1,groups:[]}]};
    const KeyframeMotion={clip:JSON.stringify(motion)};
    let target=existing?.id;
    if(!target){
      const result=await A.edit('添加后处理体积轨道',[selected?
        {op:'update',id:selected.id,components:{KeyframeMotion}}:
        {op:'create',ref:'layer',name:'后处理体积',components:{Transform:{},PostProcessVolume:{overlayOnly:true,priority:100},KeyframeMotion}}]);
      if(!result)return;
      target=selected?.id??result.refs.layer;
    }
    if(!target)return;
    jump(Math.min(at,existing?.motion.duration??motion.duration));
    A.select([target]);selectRow({id:target});reveal(target);show(false);
    requestAnimationFrame(()=>document.querySelector('.seq-row.selected')?.scrollIntoView({block:'nearest'}));
  };
  const addTrackMenu=(event:React.MouseEvent)=>{
    const items:MenuItem[]=[];
    if(!cuts.length && !emptyCutLane && cameras.length)items.push({label:tx('镜头切换轨道'),onClick:()=>{
      setEmptyCutLane(true);
      requestAnimationFrame(()=>trackScroll.current?.querySelector('.cut-row')?.scrollIntoView({block:'nearest'}));
    }});
    items.push({label:tx('后处理体积'),hint:entity?.components.PostProcessVolume?(m?tx('定位已有轨道'):entity.name):tx('新建'),onClick:()=>void bindPost(time)});
    if(id && entity?.components.AudioSource)items.push(...sections.items(time,id,'audio'));
    items.push(...sections.items(time));
    openMenu(event,items);
  };
  const menu=(event:React.MouseEvent)=>{
    const target=event.target as Element;
    if(target.closest('input,textarea,[contenteditable=true]'))return;
    event.preventDefault();event.stopPropagation();
    const lane=target.closest('.seq-lane')?.getBoundingClientRect();
    const raw=lane?duration*(event.clientX-lane.left)/lane.width:time;
    const at=lane?clamp(snap?Math.round(raw*fps)/fps:raw,duration):time;
    const items:MenuItem[]=[];
    const showMenu=()=>{if(items.length)openMenu(event,items);};

    // More specific hit targets always own the entire menu, even inside an object binding.
    if(target.closest('.cut-row')){
      const index=target.closest('[data-cut]')?.getAttribute('data-cut');
      const cut=index!=null?cuts[Number(index)]:undefined;
      for(const c of cameras){
        if(cameraAt(cuts,at)===c.id)continue;
        items.push({label:tx('切换到 ·') + ' '+c.name,hint:format(at),onClick:()=>{
          jump(at);setEmptyCutLane(false);
          saveCuts([...cuts.filter(k=>!same(k.time,at)),{time:at,camera:c.id}]);
        }});
      }
      if(cuts.length)items.push({label:follow?tx('停止跟随切镜'):tx('跟随切镜'),onClick:()=>setFollow(!follow)});
      else items.push({label:tx('移除空轨道'),onClick:()=>setEmptyCutLane(false)});
      if(cut)items.push({label:tx('删除切点'),hint:format(cut.time),danger:true,onClick:()=>saveCuts(cuts.filter(c=>c!==cut))});
      return showMenu();
    }
    if(target.closest('.ruler')){
      items.push({label:tx('移动播放头到此处'),hint:format(at),onClick:()=>jump(at)},
        {label:snap?tx('关闭帧吸附'):tx('开启帧吸附'),onClick:()=>setSnap(!snap)});
      if(zoom!==1)items.push({label:tx('恢复全览'),hint:'0',onClick:()=>setZoom(1)});
      return showMenu();
    }
    if(target.closest('.curve-edit')){
      const node=target.closest('[data-node]')?.getAttribute('data-node');
      const point=node!=null?points?.[Number(node)]:undefined;
      if(point && m && id){
        const row=group??curve as PropertyPath;
        items.push({label:tx('水平切线'),onClick:()=>updatePoints(points!.map(k=>k===point?{...k,incoming:0,outgoing:0}:k))},
          {label:tx('重置切线'),onClick:()=>updatePoints(points!.map(k=>k===point?{t:k.t,value:k.value}:k))},
          {label:tx('删帧'),danger:true,onClick:()=>{jump(point.t*m.duration);save(id,erase(m,point.t,row));}});
      }
      return showMenu();
    }
    if(target.closest('.section-edit'))return;
    const sectionId=target.closest('[data-section]')?.getAttribute('data-section');
    const section=media.find(c=>c.id===sectionId);
    if(section){
      items.push({label:tx('编辑片段'),onClick:()=>sections.choose(section.id)},
        {label:tx('定位到片段起点'),hint:format(section.start),onClick:()=>jump(section.start)},
        {label:translate('移除片段'),danger:true,onClick:()=>void A.edit('移除序列片段',[{op:'sequenceClips',clips:media.filter(c=>c!==section)}])});
      return showMenu();
    }

    const owner=target.closest('[data-binding]')?.getAttribute('data-binding');
    const obj=doc?.entities.find(e=>e.id===owner);
    if(!owner || !obj)return;
    const track=tracks.find(tr=>tr.id===owner);
    const sub=target.closest('[data-row]')?.getAttribute('data-row') as Row|undefined;
    const marker=target.closest('[data-key]')?.getAttribute('data-key');
    focusRow(owner,sub);
    if(track){
      const clip=track.motion;
      const pos=marker!=null?Number(marker):at/clip.duration;
      const hit=clip.keys.find(k=>same(k.t,pos) && groups.some(g=>has(k,g)));
      const propertyOnly=obj.components.MaterialTrack || (obj.components.PostProcessVolume && !groups.some(g=>times(clip,g).length));
      if(marker!=null)jump(pos*clip.duration);
      if(pos<=1 && (!propertyOnly || Object.keys(clip.properties??{}).length)){
        items.push({label:sub?tx('添加关键帧'):tx('全部子轨道添加关键帧'),hint:format(pos*clip.duration),onClick:()=>keyAt(owner,clip,pos,sub)});
      }
      if(marker!=null){
        if(!sub && hit && !propertyOnly)items.push({label:tx('复制帧'),hint:'Ctrl+C',onClick:()=>copy(hit)});
        items.push({label:tx('删帧'),hint:'Delete',danger:true,onClick:()=>{
          jump(pos*clip.duration);save(owner,erase(clip,pos,sub));
        }});
      }
      if(!sub && !propertyOnly && copied && pos<=1 && (clip.keys.length<256 || hit))items.push({label:tx('粘贴帧'),hint:'Ctrl+V',onClick:()=>{
        jump(pos*clip.duration);save(owner,insert(clip,{...copied,t:pos}));
      }});
      if(sub && times(clip,sub).length)items.push({label:tx('编辑关键帧曲线'),onClick:()=>{
        jump(Math.min(pos,1)*clip.duration);show(true);
      }});
      if(marker!=null)return showMenu();
      if(sub){
        if(!isGroup(sub))items.push({label:tx('移除参数轨道'),danger:true,onClick:()=>{
          const properties={...clip.properties};delete properties[sub];
          focusRow(owner);show(false);setCurve('');save(owner,{...clip,properties});
        }});
        return showMenu();
      }
    }
    if(obj.components.Camera)items.push({label:tx('操控相机 ·') + ' '+obj.name,onClick:()=>{
      oldPilot.current=owner;setFollow(false);A.viewport()?.switchCamera(owner);
    }});
    if(obj.components.Model || obj.components.AudioSource)items.push(...sections.items(at,owner));
    items.push({label:tx('移除对象轨道'),danger:true,onClick:()=>{
      play(false);setPending(undefined);
      const remaining=media.filter(c=>c.entity!==owner);
      void A.edit('移除对象轨道',[
        ...(remaining.length!==media.length?[{op:'sequenceClips' as const,clips:remaining}]:[]),
        ...(track?[{op:'update' as const,id:owner,unset:['components.KeyframeMotion']}]:[])
      ]);
    }});
    showMenu();
  };
  return <section className="seq" tabIndex={0} onContextMenu={menu} onKeyDown={e=>{
    if((e.target as HTMLElement).closest('input,select'))return;
    if(['+','=','-','0'].includes(e.key)){
      e.preventDefault();e.stopPropagation();
      if(e.key==='0')setZoom(1);else zoomBy(e.key==='-' ? .8 : 1.25);
      return;
    }
    if(e.key==='Delete'){
      e.stopPropagation();e.preventDefault();
      if((e.target as HTMLElement).closest('.curve-edit') && id && m && active){
        const row=group??curve as PropertyPath;
        if(times(m,row).some(u=>same(u,t)))save(id,erase(m,t,row));
      }else remove();
      return;
    }
    if((e.target as HTMLElement).closest('button') && e.key===' ')return;
    if(e.key===' ')toggle();
    else if((e.metaKey || e.ctrlKey) && e.key.toLowerCase()==='c' && key)copy(key);
    else if((e.metaKey || e.ctrlKey) && e.key.toLowerCase()==='v')paste();
    else if(e.key.toLowerCase()==='s' && !e.ctrlKey && !e.metaKey)add();
    else if(e.key==='ArrowLeft' || e.key==='ArrowRight')jump(time+(e.key==='ArrowLeft'?-1:1)/fps);
    else return;
    e.stopPropagation();e.preventDefault();
  }}>
    <div className="seq-tools">
      <strong>{tx('序列编辑器')}</strong>
      {id && !!entity?.components.AudioSource && <button onClick={e=>openMenu(e,sections.items(time,id,'audio'))}>{tx('＋ 音源片段')}</button>}
      <button title={tx('添加镜头切换、后处理或媒体轨道')} onClick={addTrackMenu}>{tx('＋ 轨道 ▾')}</button>
      {m && (!shared || Object.keys(m.properties??{}).length>0) && <button aria-pressed={showCurve} onClick={()=>{if(id && (!points || !selectedRow))focusRow(id,shared?Object.keys(m.properties??{})[0] as PropertyPath:'position');show(!showCurve);}}>{tx('曲线')}</button>}
      <button onClick={()=>jump(0)} title={tx('回到开头')}>|◀</button>
      <button onClick={()=>jump(time-1/fps)} title={tx('上一帧')}>◀</button>
      <button className="seq-play" onClick={toggle} disabled={empty}>{playing?tx('暂停'):tx('▶ 预览')}</button>
      <button onClick={()=>jump(time+1/fps)} title={tx('下一帧')}>▶</button>
      <button onClick={()=>jump(duration)} title={tx('跳到末尾')}>▶|</button>
      <button onClick={()=>{play(false);setRest(!rest);}} aria-pressed={rest}>{rest?tx('返回动画'):tx('还原')}</button>
      <button aria-pressed={loop} onClick={()=>setLoop(!loop)}>{tx('↻ 循环预览')}</button>
      <button onClick={()=>setFrames(!frames)} title={tx('切换标尺和时长单位')}>{frames?tx('帧'):tx('秒')} ⇄</button>
      <output>{time.toFixed(3)} s　{Math.round(time*fps)} {tx('帧')}</output>
      <button className="seq-auto" aria-pressed={auto} onClick={()=>{if(pending)add();setAuto(!auto);}}>{tx('● 自动关键帧')}{auto?' ' + tx('开'):' ' + tx('关')}</button>
      <button title={tx('为当前对象的全部子轨道打帧（S）')} disabled={(!pending && !editable) || playing || rest} onClick={add}>{pending?tx('◆ 记录当前姿态'):tx('＋ 关键帧')}</button>

      <button aria-pressed={snap} onClick={()=>setSnap(!snap)}>{tx('吸附 30 fps')}</button>
      <label title={tx('时间轴内按 + / − 缩放，0 复位，Ctrl 或 Alt + 滚轮缩放')}>{tx('缩放')}
        <input aria-label={tx('时间轴缩放')} type="range" min="0.1" max="64" step="any" value={zoom} onChange={e=>setZoom(Number(e.target.value))}/>
      </label>
      <button onClick={()=>setZoom(1)} title={tx('恢复全览（0）')}>{+zoom.toFixed(2)}×</button>
    </div>
    {pending && <strong>{tx('未记录 · 请点「记录当前姿态」再移动时间线')}</strong>}
    {!m && <div className="seq-intro">
      {entity?.components.Transform ? <>
        <strong>{entity.name}</strong>
        {(entity.components.KeyframeMotion as {clip?:string}|undefined)?.clip && <span>{tx('数据无效，新建会替换原数据')}</span>}
        <button onClick={()=>create()}>{tx('＋ 添加关键帧动画')}</button>
        {!!(entity.components.Primitive || entity.components.Model) && !entity.components.KeyframeMotion &&
          <button disabled={playing || rest} onClick={e=>materialMenu(e)}>{tx('＋ 材质轨道')}</button>}
        <span>{tx('或选预设')}</span>
        <button onClick={()=>create({y:.5},'pingpong')}>{tx('上浮')}</button>
        <button onClick={()=>create({scale:1.15},'pingpong')}>{tx('呼吸')}</button>
        <button onClick={()=>create({ry:360},'loop')}>{tx('旋转')}</button>
      </> : tx('在大纲或视口选择对象，添加变换轨道。')}
    </div>}
    {m && <div className="seq-options">{tx('时长')} <NumberInput min={frames?Math.ceil(.05*fps):.05} max={frames?600*fps:600} step={frames?1:.05} integer={frames} key={frames?"frames":"seconds"} value={frames?Math.round(m.duration*fps):m.duration} onCommit={n=>patch({duration:Math.max(.05,Math.min(frames?Math.round(n)/fps:n,600))})}/> {frames?tx('帧'):tx('秒')}

      <select aria-label={tx('运行时播放方式')} value={m.mode} onChange={e=>patch({mode:e.target.value as Motion['mode']})}>
        <option value="once">{tx('单次')}</option><option value="loop">{tx('循环')}</option><option value="pingpong">{tx('往返')}</option>
      </select>
      <select aria-label={tx('插值')} value={m.ease} onChange={e=>patch({ease:e.target.value as Motion['ease']})}>
        <option value="linear">{tx('线性')}</option><option value="smooth">{tx('缓入缓出')}</option>
      </select>
      {showCurve && <select aria-label={tx('曲线通道')} value={points?curve:''} onChange={e=>{
        const v=e.target.value;
        if(id && v)focusRow(id,groups.find(g=>poseGroups[g].some(p=>p===v))??v as PropertyPath);
        setCurve(v);
      }}>
        <option value="">{tx('编辑曲线…')}</option>
        {!shared && Object.entries(axes).map(([p,label])=><option key={p} value={p}>{label}</option>)}
        {Object.keys(m.properties??{}).map(p=><option key={p} value={p}>{tx.label(title(p as PropertyPath))}</option>)}
      </select>}
      {!!(shared || entity?.components.Primitive || entity?.components.Model) && <button disabled={!active || playing || rest} onClick={e=>materialMenu(e)}>{shared?tx('＋ 共享材质参数'):tx('＋ 材质轨道')}</button>}
      {shared && <strong>{tx('共享资产 · 所有非实例引用同步变化')}</strong>}
      {!entity?.components.PostProcessVolume && paths.length>0 && <button disabled={!active || playing || rest} onClick={e=>openMenu(e,paths.map(path=>({
        label:tx.label(title(path)),hint:m.properties?.[path]?tx('打帧'):tx('添加'),onClick:()=>putProperty(path)
      })))}>{tx('＋ 参数轨道')}</button>}
      <span>{rest?tx('原始姿态 · 手柄会修改基础变换，点「返回动画」继续。'):!active?tx('播放头已超过该轨道时长。'):editable?tx('拖动标尺定位 → 在视口用 W / E / R 编辑变换 → 拖动中间的 ◆ 调整时间'):playing?tx('正在预览全部轨道'):tx('在当前位置添加关键帧，或开启自动关键帧。')}</span>
    </div>}
    {(!empty || emptyCutLane) && <div className="seq-scroll" style={{overflowX:zoom<=1?'clip':'auto'}} ref={trackScroll}><div style={{width:"calc("+zoom*100+"% + "+(206*(1-zoom))+"px)",minWidth:246}}>
      <div className="seq-row"><b>{tx('右键标尺定位')}</b>
        <div className="seq-lane ruler" tabIndex={0} aria-label={tx('时间标尺')} onPointerDown={e=>capture(e)}>
          {Array.from({length:steps},(_,i)=><span key={i} style={{left:i/steps*100+'%'}}>{format(i*duration/steps)}</span>)}
          <i style={{left:time/duration*100+'%'}}/>
        </div>
      </div>
      {(!!cuts.length || emptyCutLane) && <div className="seq-row cut-row"><button aria-pressed={follow} title={tx('右键此轨道添加切点，点击跟随切镜')} onClick={e=>cuts.length?setFollow(!follow):menu(e)}>{follow?tx('● 跟随切镜'):tx('镜头切换')}</button><div className="seq-lane cuts">
        {!cuts.length && <span className="muted" style={{paddingLeft:10}}>{tx('右键此轨道选择相机')}</span>}
        {cuts.map((c,i)=><button data-cut={i} key={c.time} style={{left:c.time/duration*100+'%',width:Math.max(0,((cuts[i+1]?.time??duration)-c.time)/duration*100)+'%'}}
          title={tx('拖动调整切点')} onPointerDown={e=>{
            if(e.button!==0)return;
            retime(e,c.time,duration,n=>{
              if(!cuts.some(other=>other!==c && same(other.time,n)))saveCuts(cuts.map(other=>other===c?{...c,time:n}:other));
            });
          }} onClick={e=>{if(!e.detail){jump(c.time);}}}>
          ✂ {cameras.find(e=>e.id===c.camera)?.name} · {format(c.time)}
        </button>)}
        <i style={{left:time/duration*100+'%'}}/>
      </div></div>}
      <SectionRows sections={sections} duration={duration} frames={frames} time={time} jump={jump} snap={snap}/>
      {doc?.entities.map(obj=>{
        const track=tracks.find(tr=>tr.id===obj.id);
        const owned=media.filter(c=>c.entity===obj.id);
        if(!track && !owned.length)return null;
        const open=expanded.includes(obj.id);
        const header=<button title={obj.name} aria-expanded={open} onClick={()=>{
          focusRow(obj.id);expand(open?expanded.filter(v=>v!==obj.id):[...expanded,obj.id]);
          if(open)show(false);
        }}>{open?'▾':'▸'}　{obj.name}</button>;
        const children=open && owned.length>0 && <SectionRows owner={obj.id} sections={sections} duration={duration} frames={frames} time={time} jump={jump} snap={snap}/>;
        const spans=owned.map(c=><span key={c.id} className="bound-span" style={{left:c.start/duration*100+'%',width:c.length/duration*100+'%'}}/>);
        if(!track)return <div key={obj.id} data-binding={obj.id}>
          <div className={'seq-row'+(id===obj.id?' selected':'')}>{header}
            <div className="seq-lane" tabIndex={0} onPointerDown={e=>{focusRow(obj.id);capture(e);}}>{spans}<i style={{left:time/duration*100+'%'}}/></div>
          </div>{children}
        </div>;
        const clip=track.motion;
        const lane=(row?:Row)=>{
          const chosen=track.id===id && row===selectedRow;
          const props=row && isGroup(row)?poseGroups[row]:undefined;
          const values=props?clip.keys.filter(k=>has(k,row as typeof groups[number])).flatMap(k=>props.map(p=>k[p])):[];
          const min=Math.min(...values),range=Math.max(...values)-min;
          return <div key={row??'parent'} data-track={track.id} data-row={row}
            className={'seq-row'+(!row?(id===track.id?' selected':''):' child-row '+(props?'curves':'property-lane')+(chosen?' channel-selected':''))}>
            {row?<button aria-pressed={chosen} title={tx.label(title(row))+' ' + tx('· 双击编辑曲线，右键添加关键帧')}
              onClick={()=>focusRow(track.id,row)} onDoubleClick={()=>show(true)}>{tx.label(title(row))}</button>:
              header}
            <div className="seq-lane" tabIndex={0} onPointerDown={e=>{if(e.button===0){focusRow(track.id,row);capture(e);}}}>
              {!row && <div className="seq-clip" style={{width:clip.duration/duration*100+'%'}}/>}
              {!row && spans}
              {props && showCurve && <svg viewBox="0 0 1000 30" preserveAspectRatio="none" style={{width:clip.duration/duration*100+'%'}}>
                {props.map((p,j)=><polyline key={p} stroke={['#fa8179','#8acf7e','#6fb5ff'][j]} fill="none"
                  vectorEffect="non-scaling-stroke" points={Array.from({length:121},(_,i)=>{
                    const value=sampleMotion(clip,i/120)[p];
                    return (i/120*1000)+','+(range?26-22*(value-min)/range:15);
                  }).join(' ')}/>)}
              </svg>}
              <i style={{left:time/duration*100+'%'}}/>
              {times(clip,row).map(u=>{
                const s=u*clip.duration;
                return <button key={u} data-key={u} title={format(s)} aria-label={'◆ '+format(s)}
                  className={same(s,time)?'current':''} style={{left:s/duration*100+'%'}}
                  onPointerDown={e=>{
                    e.stopPropagation();if(e.button!==0)return;
                    focusRow(track.id,row);
                    retime(e,s,clip.duration,n=>{
                      const next=move(clip,u,n/clip.duration,row);
                      if(next!==clip)save(track.id,next);else jump(s);
                    });
                  }} onClick={e=>{if(!e.detail){focusRow(track.id,row);jump(s);}}}>◆</button>;
              })}
            </div>
          </div>;
        };
        return <div key={track.id} data-binding={track.id}>{lane()}{children}{open && rows(clip).filter(row=>!isGroup(row) || (!obj.components.MaterialTrack && (!obj.components.PostProcessVolume || times(clip,row).length>0))).map(lane)}</div>;
      })}
      {m && showCurve && !!points?.length && <CurveEditor min={propertyCurve?propertySpec(curve as PropertyPath)[1]:axis==='scale'||axis==='alpha'?0:undefined} max={propertyCurve?propertySpec(curve as PropertyPath)[2]:axis==='alpha'?1:undefined} close={()=>show(false)} key={id+curve} keys={points} ease={m.ease} update={updatePoints} jump={jump} t={time/m.duration} duration={m.duration} total={duration} frames={frames}/>}
      {m && showCurve && points?.length===0 && <div className="seq-options">{tx('此通道暂无关键帧，右键子轨道添加关键帧。')}</div>}
    </div></div>}
    {m && id && expanded.includes(id) && selectedRow && !isGroup(selectedRow) && m.properties?.[selectedRow] && <div className="seq-options">
      {colorPrefix && <label title={tx('选色时同时记录三个颜色通道')}>RGB <ColorInput value={'#'+colorAt(colorPrefix).getHexString()} onCommit={v=>keyColor(colorPrefix,new Color(v))}/></label>}
      {isMaterialPath(selectedRow) && <strong>{shared?tx('共享资产'):tx('对象实例')}</strong>}{tx.label(title(selectedRow))}
      <NumberInput min={propertySpec(selectedRow)[1]} max={propertySpec(selectedRow)[2]} value={m.properties[selectedRow]!.length?scalarAt(m.properties[selectedRow]!,t,m.ease):isMaterialPath(selectedRow)?A.viewport()?.view.materialValues(id)[selectedRow]??0:Number((entity?.components[selectedRow.split('.')[0]!] as Record<string,unknown>)?.[selectedRow.split('.')[1]!])} onCommit={n=>putValue(selectedRow,n)}/>
      <button disabled={!active || !times(m,selectedRow).some(u=>same(u,t))} onClick={remove}>{tx('删参数帧')}</button>
    </div>}
    {!shared && current && editable && id && expanded.includes(id) && (!selectedRow || isGroup(selectedRow)) && <div className="seq-fields">
      {([[tx('位置偏移'),['x','y','z']],[tx('旋转 °'),['rx','ry','rz']],[tx('等比缩放'),['scale']]] as const).map(([label,props])=>
        (!selectedRow || poseGroups[selectedRow][0]===props[0]) && <div key={label}>{tx.label(label)}{props.map(p=><NumberInput key={p} axis={p==='scale'?undefined:p.slice(-1).toUpperCase()} min={p==='scale'?0:undefined} value={current[p]} onCommit={n=>field(p,n)}/>)}</div>)}
    </div>}
  </section>;
}
