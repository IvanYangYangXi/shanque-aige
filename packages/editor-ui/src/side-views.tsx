import { useText } from './i18n';
import { useEffect, useRef, useState } from 'react';
import { Box3, OrthographicCamera, PerspectiveCamera, Spherical, Vector3 } from 'three/webgpu';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { readTransform } from '@aige/runtime';
import { EditorCamera, guardViewport } from './camera';
import { viewport } from './actions';
import { get, useStore } from './store';

const axes = {正视:[0,0,1], 右视:[1,0,0], 俯视:[0,1,0]} as const;
type Axis = keyof typeof axes;

export function ViewLayout({count,setCount}:{count:number;setCount:(n:number)=>void}) {
  const tx = useText();
  const [wire,setWire]=useState(false);
  useEffect(()=>{
    const v=viewport();
    if(!v)return;
    v.mainWire=wire;
    v.poke();
    return ()=>{v.mainWire=false;v.poke();};
  },[wire]);
  return <>
    <select className="view-layout" aria-label={tx('视口布局')} value={count} onChange={e=>setCount(Number(e.target.value))}>
      <option value={1}>{tx('单视口')}</option><option value={2}>{tx('双视口')}</option><option value={4}>{tx('四视口')}</option>
    </select>
    <button aria-pressed={wire} onClick={()=>setWire(!wire)}>{tx('线框')}</button>
  </>;
}

export function SideViews({count}:{count:number}) {
  return <>
    {count>1 && <ViewSplit />}
    {count===4 && <ViewSplit horizontal />}
    {(Object.keys(axes) as Axis[]).slice(0,count-1).map(axis=><SideView initial={axis} key={axis}/>)}
  </>;
}

function SideView({initial}:{initial:Axis}) {
  const tx = useText();
  const [choice,setChoice]=useState<string>(initial);
  const [wire,setWire]=useState(false);
  const wireRef=useRef(false);
  useEffect(()=>{wireRef.current=wire;viewport()?.poke();},[wire]);
  const cameras=useStore(s=>s.doc)?.entities.filter(e=>e.components.Camera) ?? [];
  const cameraId=cameras.find(c=>choice==='camera:'+c.id)?.id;
  const axis=choice.startsWith('camera:') && !cameraId ? initial : choice;
  const orbit=axis==='透视';
  const [detached,setDetached]=useState(false);
  const [reset,focus]=useState(0);
  const canvas=useRef<HTMLCanvasElement>(null);
  const handle=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    const v=viewport();
    if(!v)return;
    const el=canvas.current!, pin=handle.current!, ctx=el.getContext('2d')!;
    const camera=orbit || cameraId ? new PerspectiveCamera(50,1,.01,10000) : new OrthographicCamera(-1,1,1,-1,.01,20000);
    const surface=el.parentElement!;
    const releaseGuard=guardViewport(surface);
    let follow=!!cameraId;
    setDetached(false);
    const controls=camera instanceof PerspectiveCamera ? new EditorCamera(camera,el) : null;
    const gizmo=controls ? new TransformControls(camera,el) : null;
    if(gizmo){
      v.bindTransform(gizmo);
      gizmo.setSize(.88);
      gizmo.setRotationSnap(Math.PI/12);
      gizmo.getHelper().visible=false;
      v.view.scene.add(gizmo.getHelper());
    }
    if(axis==='俯视')camera.up.set(0,0,-1);
    const direction=new Vector3(...(axes[axis as Axis] ?? axes.正视));
    const center=v.cam?.target.clone() ?? new Vector3();
    const selected=()=>{
      const {selection}=get();
      const id=selection.length===1 && selection[0];
      return id && id!==cameraId ? v.view.nodes.get(id)?.node : undefined;
    };
    selected()?.getWorldPosition(center);
    let height=Math.max(4,Math.min(100,v.camera.position.distanceTo(center)));
    if(controls){
      const offset=new Vector3().setFromSpherical(new Spherical(height,Math.PI*.36,Math.PI*.22));
      controls.set(offset.add(center),center);
      controls.onChange=()=>{
        if(follow && cameraId && v.driveTracked(cameraId,controls.camera,controls.busy))return;
        if(follow){follow=false;setDetached(true);}
        v.poke();
      };
      controls.onFinish=()=>{if(cameraId)v.finishTracked(cameraId);};
      controls.onSpeedChange=speed=>v.cam?.setSpeed(speed);
    }
    const held=new Set<string>();
    let right=false;
    const keyDown=(e:KeyboardEvent)=>{
      if(!right || !['KeyA','KeyD','KeyW','KeyS','KeyQ','KeyE'].includes(e.code))return;
      e.preventDefault();
      e.stopPropagation();
      held.add(e.code);
    };
    const keyUp=(e:KeyboardEvent)=>held.delete(e.code);
    const stopKeys=()=>{right=false;held.clear();};
    let last=performance.now();
    const update=()=>{
      controls?.update();
      const now=performance.now(), dt=Math.min(.1,(now-last)/1000);
      last=now;
      if(!held.size)return;
      const sign=(a:string,b:string)=>Number(held.has(a))-Number(held.has(b));
      center.add(new Vector3(sign('KeyD','KeyA'),sign('KeyW','KeyS'),0)
        .applyQuaternion(camera.quaternion).multiplyScalar(dt*height*.65));
      height=Math.max(.05,Math.min(5000,height*Math.exp(dt*sign('KeyQ','KeyE'))));
      v.poke();
    };
    v.sideUpdates.add(update);
    window.addEventListener('keydown',keyDown,true);
    window.addEventListener('keyup',keyUp,true);
    window.addEventListener('blur',stopKeys);
    let frameRequested=false;
    function draw(){
      const w=el.clientWidth,h=el.clientHeight;
      if(!w || !h)return;
      // Animated transforms exist on the render nodes only during the preview pass.
      if(frameRequested){frameRequested=false;frameSelection();}
      if(el.width!==w || el.height!==h){el.width=w;el.height=h;}
      if(camera instanceof PerspectiveCamera){
        camera.aspect=w/h;
        if(cameraId && follow){
          const lens=v!.view.nodes.get(cameraId)?.node.children.find(c=>c.userData.attachment==='camera');
          if(!(lens instanceof PerspectiveCamera)){ctx.clearRect(0,0,w,h);pin.hidden=true;return;}
          camera.fov=lens.fov;
          camera.near=lens.near;
          camera.far=lens.far;
          lens.getWorldPosition(camera.position);
          lens.getWorldQuaternion(camera.quaternion).normalize();
          camera.getWorldDirection(controls!.target).multiplyScalar(height).add(camera.position);
        }
      } else {
        camera.top=height/2; camera.bottom=-camera.top;
        camera.right=camera.top*w/h; camera.left=-camera.right;
        camera.position.copy(center).addScaledVector(direction,10000);
        camera.lookAt(center);
      }
      camera.updateProjectionMatrix();
      v!.view.updateCameraIcons(camera);
      if(gizmo){
        const target=v!.sideTarget;
        if(target && target.userData.entityId!==cameraId){
          if(target!==gizmo.object)gizmo.attach(target);
          gizmo.setSpace(v!.gizmo.space);
          gizmo.setMode(v!.gizmo.getMode());
          gizmo.getHelper().visible=true;
        } else if(gizmo.object)gizmo.detach();
      }
      try {
        if(wireRef.current)v!.renderWire(camera);
        else v!.renderer.render(v!.view.scene,camera);
      } finally {
        if(gizmo)gizmo.getHelper().visible=false;
        v!.view.updateCameraIcons(v!.camera);
      }
      ctx.drawImage(v!.canvas,0,0,w,h);
      const node=selected();
      const p=node?.getWorldPosition(new Vector3()).project(camera);
      pin.hidden=!!gizmo || !p || Math.abs(p.z)>1 || !node?.visible || !!(v!.motionPreview && !v!.motionPreview.commit);
      if(p){
        pin.style.left=(1+p.x)*50+'%';
        pin.style.top=(1-p.y)*50+'%';
        pin.title=v!.motionPreview?tx('拖动修改当前关键帧位置'):tx('拖动移动所选对象');
      }
    }
    const wheel=(e:WheelEvent)=>{
      if(cameraId || controls)return;
      e.preventDefault();
      height=Math.max(.05,Math.min(5000,height*Math.exp(e.deltaY*.001)));
      v.poke();
    };
    let cancel:(()=>void)|undefined;
    function down(e:PointerEvent){
      if(cancel || e.button>2)return;
      v!.poke();
      if(gizmo?.dragging)return;
      if(!controls && e.button===2)right=true;
      const left=e.button===0;
      if(!left && (cameraId || controls))return;
      const source=e.currentTarget as HTMLElement;
      const node=left && source===pin ? selected() : undefined;
      const picking=left && !node;
      surface.focus({preventScroll:true});
      const id=get().selection[0];
      const preview=v!.motionPreview;
      const key=preview && {...preview.key};
      const start=node?.position.clone() ?? center.clone();
      const world=node?.getWorldPosition(new Vector3());
      let moved=false;
      let span=height;
      if(camera instanceof PerspectiveCamera){
        const point=world?.clone() ?? center.clone();
        if(world && key && node) {
          point.copy(start).add(new Vector3(key.x,key.y,key.z));
          node.parent?.localToWorld(point);
        }
        const depth=-point.applyMatrix4(camera.matrixWorldInverse).z;
        span=2*depth*Math.tan(camera.fov*Math.PI/360);
      }
      const units=span/el.clientHeight;
      e.preventDefault();
      source.setPointerCapture(e.pointerId);
      const move=(event:PointerEvent)=>{
        if(Math.hypot(event.clientX-e.clientX,event.clientY-e.clientY)>4)moved=true;
        if(picking)return;
        const delta=new Vector3(event.clientX-e.clientX,e.clientY-event.clientY,0)
          .multiplyScalar(units).applyQuaternion(camera.quaternion);
        if(node && world){
          const dest=world.clone().add(delta);
          node.parent?.worldToLocal(dest);
          if(preview && key){
            dest.sub(start);
            preview.key={...key,x:key.x+dest.x,y:key.y+dest.y,z:key.z+dest.z};
          } else node.position.copy(dest);
        } else center.copy(start).sub(delta);
        v!.poke();
      };
      const end=(commit:boolean)=>{
        source.onpointermove=source.onpointerup=source.onpointercancel=source.onlostpointercapture=null;
        window.removeEventListener('blur',abort);
        stopKeys();
        if(picking && commit && !moved){
          v!.cb.onPick(v!.pickAt(el,camera,e.clientX,e.clientY),e.ctrlKey || e.shiftKey);
        }
        cancel=undefined;
        if(node && id && node===selected() && preview===v!.motionPreview){
          if(preview && key){
            if(commit && preview.key!==original)preview.commit?.(preview.key);
            else preview.key=key;
          } else if(commit && !node.position.equals(start))void v!.cb.onTransformCommit(id,readTransform(node),'translate');
          else node.position.copy(start);
        }
        v!.poke();
      };
      const original=preview?.key;
      source.onpointermove=move;
      source.onpointerup=()=>end(true);
      const abort=()=>end(false);
      window.addEventListener('blur',abort);
      source.onpointercancel=source.onlostpointercapture=cancel=abort;
    }
    pin.onpointerdown=el.onpointerdown=down;
    surface.addEventListener('wheel',wheel,{passive:false});
    const frameSelection=()=>{
      const box=new Box3();
      for(const id of get().selection){
        const node=v.view.nodes.get(id)?.node;
        if(node){box.expandByObject(node);box.expandByPoint(node.getWorldPosition(new Vector3()));}
      }
      if(box.isEmpty())return;
      if(controls){
        if(follow){follow=false;setDetached(true);}
        controls.frame(box);
      }else{
        box.getCenter(center);
        height=Math.max(1,box.getSize(new Vector3()).length()*1.2*Math.max(1,el.clientHeight/Math.max(1,el.clientWidth)));
      }
      v.poke();
    };
    const requestFrame=()=>{frameRequested=true;v.poke();};
    surface.addEventListener('frame-selection',requestFrame);
    v.sideViews.add(draw);
    v.poke();
    return ()=>{
      cancel?.();
      v.sideUpdates.delete(update);
      window.removeEventListener('keydown',keyDown,true);
      window.removeEventListener('keyup',keyUp,true);
      window.removeEventListener('blur',stopKeys);
      if(gizmo){gizmo.getHelper().removeFromParent();gizmo.dispose();}
      releaseGuard();
      controls?.dispose();
      surface.removeEventListener('wheel',wheel);
      pin.onpointerdown=el.onpointerdown=null;
      surface.removeEventListener('frame-selection',requestFrame);
      v.sideViews.delete(draw);
      v.poke();
    };
  },[axis,cameraId,orbit,reset]);
  return <div className="side-view" tabIndex={-1}>
    <canvas ref={canvas} tabIndex={-1} title={cameraId?tx('有动画轨道时右键 + WASDQE 编辑镜头，否则自由查看'):orbit?tx('左键选择 · 右键转向 + WASDQE 飞行 · Ctrl+右键环绕 · 中键平移 · 滚轮缩放'):tx('左键选择 · 右键 + WASD 平移 · QE 或滚轮缩放')}/>
    <button hidden ref={handle} className="move-pin" aria-label={tx('拖动调整位置')}>✛</button>
    <div><select aria-label={tx('辅助视角')} value={axis} onChange={e=>setChoice(e.target.value)}>
      <option value="透视">{tx('透视')}</option>
      {Object.keys(axes).map(a=><option key={a} value={a}>{tx.label(a)}</option>)}
      {cameras.map(c=><option key={c.id} value={'camera:'+c.id}>{tx('相机 ·')} {c.name}</option>)}
    </select>
    <button aria-pressed={wire} onClick={()=>setWire(!wire)}>{tx('线框')}</button>
    {cameraId ? <button disabled={!detached} onClick={()=>focus(n=>n+1)}>{detached?tx('回到镜头'):tx('跟随中')}</button> :
      <button onClick={()=>canvas.current?.parentElement?.dispatchEvent(new Event('frame-selection'))}>{tx('聚焦')}</button>}</div>
  </div>;
}

function ViewSplit({horizontal=false}:{horizontal?:boolean}) {
  const tx = useText();
  const prop=horizontal?'--split-y':'--split-x';
  return <div className={'view-split '+(horizontal?'rows':'cols')}
    title={tx('拖动调整视口比例，双击复位')}
    onDoubleClick={e=>e.currentTarget.parentElement!.style.removeProperty(prop)}
    onPointerDown={e=>{e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId);}}
    onPointerMove={e=>{
      if(!e.currentTarget.hasPointerCapture(e.pointerId))return;
      const parent=e.currentTarget.parentElement!;
      const r=parent.getBoundingClientRect();
      const ratio=horizontal?(e.clientY-r.top)/r.height:(e.clientX-r.left)/r.width;
      parent.style.setProperty(prop,Math.max(25,Math.min(75,ratio*100))+'%');
    }}/>;
}
