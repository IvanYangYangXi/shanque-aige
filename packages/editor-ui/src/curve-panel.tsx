import { roadEnds, mate, extendRoad } from './road-snap';
import { useMemo, useState } from 'react';
import * as THREE from 'three/webgpu';
import { selectCurvePoint, useCurveSelection } from './curve-selection';
import { diff3, times3, entityMatrices, transformPoint, junctionShapes, junctionPorts, inferJunction, type JunctionShape, type RoadData, type EditOp, add3, defaultsOf, getComponentDef, splineHandles, splinePitch, pitchHandles, splitSpline, type CurveData, type Vec3 } from '@aige/core';
import { get, toast, useStore } from './store';
import * as A from './actions';

function save(id:string, patch:Record<string,unknown>) {
  const set=Object.fromEntries(Object.entries(patch).map(([k,v])=>['components.Spline.'+k,v]));
  return A.edit('编辑曲线',[{op:'update',id,set}]);
}

function Vector({label,value,change}:{label:string;value:Vec3;change:(p:Vec3)=>void}) {
  return <div className="curve-vector"><span>{label}</span>{value.map((n,i)=>
    <input type="number" step="0.1" title={label+' · '+'XYZ'[i]} key={i+':'+n} defaultValue={+n.toFixed(4)}
      onKeyDown={e=>{if(e.key==='Enter') e.currentTarget.blur();}}
      onBlur={e=>{
        const v=e.currentTarget.valueAsNumber;
        if (!Number.isFinite(v)) { e.currentTarget.value=String(n); return; }
        if (v===+n.toFixed(4)) return;
        const p:Vec3=[...value]; p[i]=v; change(p);
      }}/>)}</div>;
}

function Grade({id}:{id:string}) {
  const [shoulder,setShoulder]=useState(2), [busy,setBusy]=useState(false);
  const enabled=useStore(s=>!!s.doc?.settings?.world);
  async function apply(all:boolean) {
    const view=A.viewport()?.view;
    if (!view) return toast('视口正在加载，请稍后重试');
    const triangles:number[][]=[], owners:string[]=[], p=new THREE.Vector3();
    for (const [key,n] of view.nodes) {
      if (!all && key!==id) continue;
      for (const obj of n.node.children) {
        if (!obj.userData.disposeRoad || !(obj instanceof THREE.Mesh)) continue;
        obj.updateWorldMatrix(true,false);
        const pos=obj.geometry.getAttribute('position'), idx=obj.geometry.index;
        for (let i=0;idx && i<idx.count;i+=3) {
          const tri:number[]=[];
          for (let j=0;j<3;j++) {
            p.fromBufferAttribute(pos,idx.getX(i+j));
            p.y-=0.035;
            tri.push(...p.applyMatrix4(obj.matrixWorld).toArray());
          }
          triangles.push(tri); owners.push(key);
        }
      }
    }
    if (!triangles.length) return toast('没有可贴合的路面');
    setBusy(true);
    try {
      await A.getRpc().call('terrain.fitRoad',{scene:get().scene,triangles,owners,shoulder});
      toast('已更新独立道路高度层，可撤销');
    } catch(e) { toast((e as Error).message); }
    finally { setBusy(false); }
  }
  return <><label>路肩过渡（米） <input type="number" value={shoulder} min={0} max={32} step={0.5}
    onChange={e=>setShoulder(Math.max(0,Math.min(32,Number(e.target.value))))}/></label>
    <div><button disabled={!enabled||busy} onClick={()=>void apply(false)}>地形贴合当前路面</button>
    <button disabled={!enabled||busy} onClick={()=>void apply(true)}>贴合全部道路与路口</button></div>
    <small>{enabled?'每条路单独分层，删路后保留并隐藏，可重新显示。移线后重新贴合可替换旧范围。':'请先添加地形'}</small></>;
}

function usePoint(id:string):[number,(index:number)=>void] {
  const index=useCurveSelection(s=>s.id===id?s.index:0);
  return [index,i=>selectCurvePoint(id,i)];
}

function Junction({id,data}:{id:string;data:Record<string,unknown>}) {
  const [index,choose]=usePoint(id), [manual,pick]=useState('');
  const ports=data.ports as Vec3[], i=Math.min(index,ports.length-1);
  const shape=data.shape==='auto'?inferJunction(ports):data.shape as JunctionShape;
  const entities=useStore(s=>s.doc)?.entities ?? [];
  if (!ports[i]) return null;
  const matrix=entityMatrices(entities), m=matrix(id);
  const world=ports.map(([x,,z])=>transformPoint(m,[x,0,z]));
  const center=transformPoint(m,[0,0,0]);
  const endpoints=entities.flatMap(e=>{
    const s=e.components.Spline as RoadData|undefined;
    if (!s?.road || s.closed || s.points.length<2) return [];
    const tr=matrix(e.id);
    return (['start','end'] as const).map(end=>({
      id:e.id,end,key:e.id+end, label:e.name+' · '+e.id.slice(-4)+(end==='start'?' 起点':' 终点'),
      at:transformPoint(tr,s.points[end==='start'?0:s.points.length-1]!),
      link:s[`${end}Junction`],slot:s[`${end}Port`] ?? 0
    }));
  });
  const links=ports.map((_,j)=>endpoints.find(e=>e.link===id && e.slot===j));
  const candidates=world.flatMap((at,j)=>links[j]?[]:endpoints.filter(e=>!e.link).map(e=>({
    ...e,j,d:Math.hypot(...diff3(e.at,at))
  }))).sort((a,b)=>a.d-b.d);
  const options=candidates.filter(c=>c.j===i);
  const target=options.find(c=>c.j+':'+c.key===manual) ?? options[0];
  function bind(c:typeof candidates[number]):EditOp {
    return {op:'update',id:c.id,set:{
      ['components.Spline.'+c.end+'Junction']:id,['components.Spline.'+c.end+'Port']:c.j
    }};
  }
  const nearby:EditOp[]=[], usedPorts=new Set<number>(), usedRoads=new Set(endpoints.filter(e=>e.link===id).map(e=>e.id));
  for (const c of candidates) {
    if (c.d>8 || usedPorts.has(c.j) || usedRoads.has(c.id)) continue;
    usedPorts.add(c.j); usedRoads.add(c.id); nearby.push(bind(c));
  }
  function extend(j:number):EditOp {
    const p=world[j]!, [x,w,z]=ports[j]!, k=w/Math.hypot(x,z);
    const edge=transformPoint(m,[x-z*k,0,z+x*k]);
    const dir=diff3(p,center), unit=times3(dir,1/Math.max(.001,Math.hypot(...dir)));
    return {op:'create',name:'道路 '+(j+1),components:{
      Transform:{pos:p},Spline:{road:true,width:Math.hypot(...diff3(edge,p)),material:data.material,edgeMaterial:data.edgeMaterial ?? null,color:data.color,worldUV:data.worldUV!==false,
        startJunction:id,startPort:j,points:[[0,0,0],times3(unit,5),times3(unit,10)]}
    }};
  }
  const free=ports.flatMap((_,j)=>links[j]?[]:[extend(j)]);
  const connected=[...new Set(links.flatMap(l=>l?[l.id]:[]))];
  function alignMaterial() {
    const ops:EditOp[]=[{op:'update',id,set:{'components.RoadJunction.worldUV':true}}];
    for(const road of connected) ops.push({op:'update',id:road,set:{
      'components.Spline.material':data.material,
      'components.Spline.edgeMaterial':data.edgeMaterial ?? null,
      'components.Spline.color':data.color,
      'components.Spline.worldUV':true
    }});
    void A.edit('统一路口与相连道路材质',ops);
  }
  const current=links[i];
  function switchShape(next:JunctionShape) {
    const incoming=junctionPorts(next).map(([x,w,z],j):Vec3=>{
      const old=ports[j], scale=old?Math.hypot(old[0],old[2])/6:1;
      return [+(x*scale).toFixed(3),old?.[1]??w,+(z*scale).toFixed(3)];
    });
    const removed=links.slice(incoming.length).filter(Boolean).length;
    if (removed) toast('已移除的入口将解除连接，保留道路。可撤销');
    choose(Math.min(i,incoming.length-1)); pick('');
    void A.edit('切换路口造型',[{op:'update',id,set:{'components.RoadJunction.shape':next,'components.RoadJunction.ports':incoming}}]);
  }
  return <section className="curve-edit">
    <label>路口造型<select value={shape} onChange={e=>switchShape(e.target.value as JunctionShape)}>
      {Object.entries(junctionShapes).map(([key,text])=><option key={key} value={key}>{text}路口</option>)}
    </select></label>
    <button disabled={!connected.length} onClick={alignMaterial}>统一路口与相连道路材质（{connected.length}）</button>
    <small>覆盖相连道路的材质和颜色，启用世界坐标铺贴。适合无缝沥青等平铺纹理，可撤销。</small>
    <div className="port-tabs">{ports.map((_,j)=><button key={j} aria-pressed={i===j} title={links[j]?.label??'空闲入口'}
      onClick={()=>{choose(j);pick('');}}>{j+1}{links[j]?' ✓':''}</button>)}</div>
    <Vector label="X 宽 Z" value={ports[i]!} change={p=>{
      if (p[1]<=0 || Math.hypot(p[0],p[2])<.1) return toast('请设置正宽度并让入口离开中心');
      void A.setPath(id,'components.RoadJunction.ports',ports.map((v,j)=>j===i?p:v));
    }}/>
    {current ? <div>入口 {i+1} · <button onClick={()=>A.select([current.id])}>{current.label}</button>
      <button onClick={()=>void save(current.id,{[current.end+'Junction']:null})}>断开</button></div> :
      <><button onClick={()=>void A.edit('延伸道路',[extend(i)])}>从入口 {i+1} 延伸道路</button>
      {target && <><select value={target.key} onChange={e=>pick(i+':'+e.target.value)}>
        {options.map((c,k)=><option key={c.key} value={c.key}>{k===0?'最近 · ':''}{c.label} · {c.d.toFixed(1)} m</option>)}
      </select><button onClick={()=>void A.edit('连接道路',[bind(target)])}>连接入口 {i+1} 与所选端点</button></>}</>}
    <div><button disabled={!nearby.length} title="按距离匹配 8 米内的空闲端点，每条道路匹配一次"
      onClick={()=>void A.edit('自动连接附近道路',nearby)}>自动连接附近道路（{nearby.length}）</button>
      <button disabled={!free.length} onClick={()=>void A.edit('延伸所有空闲入口',free)}>延伸全部空闲入口</button></div>
    <small>点击视口编号选入口，拖动蓝色方块调整方向。已连接的端点随路口移动、旋转和变宽。</small>
    <Grade id={id}/>
  </section>;
}

function RoadChain({id,i}:{id:string;i:number}){
  const entities=useStore(state=>state.doc?.entities) ?? [];
  const ends=useMemo(()=>roadEnds(entities),[entities]), t=ends.find(e=>e.id===id && e.i===i);
  if(!t) return null;
  const peer=mate(ends,id,i);
  async function extend(){
    const e=entities.find(e=>e.id===id);
    if(!e || !t) return;
    const r=await A.edit('续建道路',[extendRoad(e,t)]);
    if(r?.refs.n){ A.select([r.refs.n]);selectCurvePoint(r.refs.n,2); }
  }
  return peer ? <div>已接至 <button onClick={()=>{A.select([peer.id]);selectCurvePoint(peer.id,peer.i);}}>{peer.name} · {peer.i?'终点':'起点'}</button>
    <small>拖动接点同步移动两段，拖动时按 Alt 可断开。</small></div> :
    <div><button onClick={()=>void extend()}>从此端续建 10 米</button>
    <small>拖动端点到另一条道路端点 1 米内自动吸附。拖动时按 Alt 跳过。</small></div>;
}

function RoadSnap({id,s}:{id:string;s:RoadData}) {
  const [busy,setBusy]=useState(false);
  const linked=!!(s.startJunction||s.endJunction);
  async function snap(detach:boolean) {
    setBusy(true);
    try {
      const r=await A.getRpc().call<{snapped:number;outside:number;locked:number}>('terrain.snapRoad',{scene:get().scene,id,detach});
      toast('已贴地 '+r.snapped+' 点'+(r.locked?' · 保留路口 '+r.locked+' 点':'')+(r.outside?' · 地形外跳过 '+r.outside+' 点':''));
    } catch(e) { toast((e as Error).message); }
    finally { setBusy(false); }
  }
  const hasTerrain=useStore(state=>!!state.doc?.settings?.world);
  const disabled=busy||!hasTerrain;
  return <section className="curve-edit">
    <button disabled={disabled} onClick={()=>void snap(false)}>{linked?'保留路口，其余点贴地':'所有控制点吸附到地形'}</button>
    {linked && <button disabled={disabled} onClick={()=>void snap(true)}>断开路口并将所有点贴地</button>}
    {(['start','end'] as const).map(end=>{
      const ref=s[`${end}Junction`];
      return ref && <div key={end}>{end==='start'?'起点':'终点'} · <button onClick={()=>{A.select([ref]);selectCurvePoint(ref,s[`${end}Port`]??0);}}>路口入口 {(s[`${end}Port`]??0)+1}</button>
        <button onClick={()=>void save(id,{[end+'Junction']:null})}>断开</button></div>;
    })}
    <small>只调整道路控制点高度，保留地形。可撤销。</small>
  </section>;
}

export function CurvePanel({id,name,data}:{id:string;name:string;data:Record<string,unknown>}) {
  const [index,choose]=usePoint(id);
  const full={...defaultsOf(getComponentDef(name)!),...data};
  if (name==='RoadJunction') return <Junction id={id} data={full}/>;
  const s=full as unknown as RoadData, n=s.points.length,i=Math.min(index,n-1),h=splineHandles(s);
  if (n<2) return <button onClick={()=>void save(id,{points:[[0,0,0],[5,0,0]]})}>初始化曲线</button>;
  const pitch=+splinePitch(s,i,h).toFixed(2);
  const locked=(i===0 && s.startJunction) || (i===n-1 && s.endJunction);
  const vector=(key:'points'|'incoming'|'outgoing',label:string)=>{
    const list=key==='points'?s.points:h[key];
    return <Vector label={label} value={list[i]!} change={p=>void save(id,{[key]:list.map((v,j)=>j===i?p:v)})}/>;
  };
  return <section className="curve-edit">
    {!!data.road && <RoadSnap id={id} s={s}/>}
    <select value={i} onChange={e=>choose(+e.target.value)}>{s.points.map((p,j)=>
      <option key={j} value={j}>{!s.closed && j===0?'起点':!s.closed && j===n-1?'终点':'控制点'} {j+1} · {p.map(v=>+v.toFixed(2)).join(', ')}</option>)}</select>
    {s.road && !s.closed && !locked && (i===0 || i===n-1) && <RoadChain id={id} i={i}/>}
    {locked ? <small>此端点跟随路口，断开后可单独调整。</small> : vector('points','X Y Z')}
    {!locked && <label>沿线俯仰（°） <input type="number" aria-label="沿线俯仰" min={-89} max={89} step={1} key={'pitch:'+id+':'+i+':'+pitch} defaultValue={pitch}
      onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}} onBlur={e=>{
        const value=e.currentTarget.valueAsNumber;
        if(!Number.isFinite(value) || value===pitch){e.currentTarget.value=String(pitch);return;}
        const angle=Math.max(-89,Math.min(89,value));
        e.currentTarget.value=String(angle);
        if(angle!==pitch) void save(id,pitchHandles(s,i,angle));
      }}/></label>}
    {!locked && <label>绕切线倾角（°） <input type="number" min={-89} max={89} step={1} key={i+':'+s.roll?.[i]} defaultValue={s.roll?.[i]??0}
      onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}} onBlur={e=>{
        const a=Math.max(-89,Math.min(89,Number(e.target.value)));
        e.target.value=String(a);
        if(a!==(s.roll?.[i]??0)) void save(id,{roll:s.points.map((_,j)=>j===i?a:s.roll?.[j]??0)});
      }}/></label>}
    {!locked && (s.closed||i>0)&&vector('incoming','入切线')}
    {!locked && (s.closed||i<n-1)&&vector('outgoing','出切线')}
    <div><button disabled={n>=256 || (!s.closed && i===n-1)} onClick={()=>{void save(id,splitSpline(s,i));choose(i+1);}}>段中插点</button>
      <button disabled={n>=256 || !!s.endJunction} title={s.endJunction?"终点已连接，请使用段中插点":"向终点追加"} onClick={()=>{if(s.road && mate(roadEnds(get().doc?.entities??[]),id,n-1)) return toast('终点已连接，请从空闲端续建');void save(id,{points:[...s.points,add3(s.points[n-1]!,[4,0,0])]});choose(n);}}>追加</button>
      <button disabled={n<=2 || !!locked} onClick={()=>{
        const remove=(v:Vec3[]=[])=>v.filter((_,j)=>i!==j);
        void save(id,{points:remove(s.points),roll:s.roll?.filter((_,j)=>i!==j)??[],incoming:remove(s.incoming),outgoing:remove(s.outgoing)});
      }}>删除点</button>
      <button onClick={()=>void save(id,{incoming:[],outgoing:[]})}>恢复自动切线</button></div>
    <small>绿色箭头升降，红弧上下拖动调俯仰，紫环左右拖动调侧倾。黄点为锚点，蓝色为入句柄，橙色为出句柄。切线为相对偏移。Shift 拖动调高度，Ctrl 单击地面追加点。</small>
    {!!data.road && <Grade id={id}/>}
  </section>;
}
