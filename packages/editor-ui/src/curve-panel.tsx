import { useState } from 'react';
import * as THREE from 'three/webgpu';
import { add3, defaultsOf, getComponentDef, splineHandles, splitSpline, type CurveData, type Vec3 } from '@aige/core';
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
  const enabled=!!A.viewport()?.view.world;
  async function apply(all:boolean) {
    const view=A.viewport()?.view;
    if (!view?.world) return;
    const triangles:number[][]=[], p=new THREE.Vector3();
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
          triangles.push(tri);
        }
      }
    }
    if (!triangles.length) return toast('没有可贴合的路面');
    setBusy(true);
    try {
      await A.getRpc().call('terrain.fitRoad',{scene:get().scene,triangles,shoulder});
      toast('已修改地形高度，可撤销');
    } catch(e) { toast((e as Error).message); }
    finally { setBusy(false); }
  }
  return <><label>路肩过渡（米） <input type="number" value={shoulder} min={0} max={32} step={0.5}
    onChange={e=>setShoulder(Math.max(0,Math.min(32,Number(e.target.value))))}/></label>
    <div><button disabled={!enabled||busy} onClick={()=>void apply(false)}>地形贴合当前路面</button>
    <button disabled={!enabled||busy} onClick={()=>void apply(true)}>贴合全部道路与路口</button></div>
    <small>{enabled?'写入地形高度，可撤销。修改道路后需重新贴合。':'请先添加地形'}</small></>;
}

function Junction({id,data}:{id:string;data:Record<string,unknown>}) {
  const [index,choose]=useState(0), [road,pick]=useState('');
  const ports=data.ports as Vec3[], i=Math.min(index,ports.length-1);
  const roads=useStore(s=>s.doc)?.entities.filter(e=>{
    const c=e.components.Spline as CurveData & {road?:boolean};
    return c?.road && !c.closed && c.points.length>=2;
  }) ?? [];
  const target=roads.find(e=>e.id===road) ?? roads[0];
  if (!ports[i]) return null;
  const [x,w,z]=ports[i]!;
  async function connect(end:boolean,create=false) {
    const nodes=A.viewport()?.view.nodes, junction=nodes?.get(id)?.node;
    if (!junction) return;
    const toWorld=(a:number,b:number)=>junction.localToWorld(new THREE.Vector3(a,0,b));
    const p=toWorld(x,z), center=toWorld(0,0);
    const edge=toWorld(x-z*w/Math.hypot(x,z),z+x*w/Math.hypot(x,z));
    if (create) {
      const dir=p.clone().sub(center).normalize();
      const r=await A.edit('从入口延伸道路',[{op:'create',name:'Road',ref:'n',components:{
        Transform:{pos:p.toArray()}, Spline:{road:true,width:edge.distanceTo(p),material:data.material,color:data.color,
          points:[[0,0,0],dir.clone().multiplyScalar(5).toArray(),dir.multiplyScalar(10).toArray()]}
      }}]);
      if (r?.refs.n) A.select([r.refs.n]);
      return;
    }
    if (!target) return;
    const node=nodes?.get(target.id)?.node;
    if (!node) return;
    const s=target.components.Spline as CurveData, points=s.points.slice(), h=splineHandles(s);
    const j=end?points.length-1:0, local=node.worldToLocal(p);
    const dir=local.clone().sub(node.worldToLocal(center)).normalize();
    const len=local.distanceTo(new THREE.Vector3(...points[end?j-1:1]!));
    points[j]=local.toArray();
    const side=end?'incoming':'outgoing';
    h[side][j]=dir.multiplyScalar(Math.min(5,Math.max(.1,len/3))).toArray();
    await save(target.id,{points,[side]:h[side],[end?'endWidth':'startWidth']:node.worldToLocal(edge).distanceTo(local)});
  }
  return <section className="curve-edit">
    <select value={i} onChange={e=>choose(+e.target.value)}>{ports.map((p,j)=><option key={j} value={j}>入口 {j+1} · X {p[0]} / Z {p[2]}</option>)}</select>
    <Vector label="X 宽 Z" value={ports[i]!} change={p=>{
      if (p[1]<=0 || Math.hypot(p[0],p[2])<.1) return toast('请设置正宽度并让入口离开中心');
      void A.setPath(id,'components.RoadJunction.ports',ports.map((v,j)=>j===i?p:v));
    }}/>
    <small>拖动蓝色方块调整入口方向与距离，横线表示入口宽度。</small>
    <button onClick={()=>void connect(false,true)}>从此入口延伸道路</button>
    {target && <><select value={target.id} onChange={e=>pick(e.target.value)}>{roads.map(e=>
      <option key={e.id} value={e.id}>{e.name} · {e.id.slice(-5)}</option>)}</select>
      <div><button onClick={()=>void connect(false)}>吸附道路起点</button><button onClick={()=>void connect(true)}>吸附道路终点</button></div>
      <small>同步位置、方向和宽度。移动路口后需重新吸附。</small></>}
    <Grade id={id}/>
  </section>;
}

export function CurvePanel({id,name,data}:{id:string;name:string;data:Record<string,unknown>}) {
  const [index,choose]=useState(0);
  const full={...defaultsOf(getComponentDef(name)!),...data};
  if (name==='RoadJunction') return <Junction id={id} data={full}/>;
  const s=full as unknown as CurveData, n=s.points.length,i=Math.min(index,n-1),h=splineHandles(s);
  if (n<2) return <button onClick={()=>void save(id,{points:[[0,0,0],[5,0,0]]})}>初始化曲线</button>;
  const vector=(key:'points'|'incoming'|'outgoing',label:string)=>{
    const list=key==='points'?s.points:h[key];
    return <Vector label={label} value={list[i]!} change={p=>void save(id,{[key]:list.map((v,j)=>j===i?p:v)})}/>;
  };
  return <section className="curve-edit">
    <select value={i} onChange={e=>choose(+e.target.value)}>{s.points.map((p,j)=>
      <option key={j} value={j}>控制点 {j+1} · {p.map(v=>+v.toFixed(2)).join(', ')}</option>)}</select>
    {vector('points','X Y Z')}
    {(s.closed||i>0)&&vector('incoming','入切线')}
    {(s.closed||i<n-1)&&vector('outgoing','出切线')}
    <div><button disabled={n>=256 || (!s.closed && i===n-1)} onClick={()=>{void save(id,splitSpline(s,i));choose(i+1);}}>段中插点</button>
      <button disabled={n>=256} onClick={()=>{void save(id,{points:[...s.points,add3(s.points[n-1]!,[4,0,0])]});choose(n);}}>追加</button>
      <button disabled={n<=2} onClick={()=>{
        const remove=(v:Vec3[]=[])=>v.filter((_,j)=>i!==j);
        void save(id,{points:remove(s.points),incoming:remove(s.incoming),outgoing:remove(s.outgoing)});
      }}>删除点</button>
      <button onClick={()=>void save(id,{incoming:[],outgoing:[]})}>恢复自动切线</button></div>
    <small>黄点为锚点，蓝色为入句柄，橙色为出句柄。切线为相对偏移。Shift 拖动调高度，Ctrl 单击地面追加点。</small>
    {!!data.road && <Grade id={id}/>}
  </section>;
}
