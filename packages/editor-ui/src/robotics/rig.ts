import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { rad } from '@aige/runtime/robotics';

// SI units. The rig is Z-up, with its beak along +X. Only the root changes basis.
export function buildRig(host: HTMLElement) {
  const renderer = new T.WebGLRenderer({antialias:true, alpha:true});
  renderer.setPixelRatio(Math.min(2,devicePixelRatio));
  renderer.shadowMap.enabled=true;
  renderer.shadowMap.type=T.PCFShadowMap;
  const canvas=renderer.domElement;
  host.append(canvas);
  const scene=new T.Scene(), root=new T.Group();
  root.rotation.x=-Math.PI/2;
  scene.add(root);
  const camera=new T.PerspectiveCamera(32,1,.005,8);
  const controls=new OrbitControls(camera, canvas);
  controls.target.set(.026,.106,0);
  controls.enablePan=false;
  controls.minDistance=.23; controls.maxDistance=1.1;
  controls.maxPolarAngle=Math.PI*.535;
  const render=()=>renderer.render(scene,camera);
  controls.addEventListener('change',render);
  const orient=(side=false)=>{
    if(side) camera.position.set(.026,.11,.55);
    else camera.position.set(.33,.24,.435);
    controls.update(); render();
  };
  scene.add(new T.HemisphereLight(0xfff8ed,0xb0c7ea,1.55));
  const light=(x:number,y:number,z:number,i:number,c:number)=>{
    const l=new T.DirectionalLight(c,i);
    l.position.set(x,y,z);
    scene.add(l);return l;
  };
  const key=light(.25,.62,.25,2.1,0xfff5dc);
  key.castShadow=true;
  Object.assign(key.shadow.camera,{near:.01,far:2,top:.31,bottom:-.31,left:-.31,right:.31});
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.mapSize.set(1024,1024); key.shadow.bias=-.00024;
  light(-.3,.28,-.32,3.2,0xc3dcff);
  light(.1,.1,-.5,1.1,0xffe3bc);
  const grid=new T.GridHelper(2,80,0x536879,0x455665);
  grid.material.transparent=true; grid.material.opacity=.29;
  scene.add(grid);
  const mat=(color:number,metalness=0,roughness=.44)=>new T.MeshStandardMaterial({color,metalness,roughness});
  const shell=mat(0xffb51e,.07,.32), bill=mat(0xff6624,.04,.35), dark=mat(0x243242,.5), black=mat(0x101622,.22,.2);
  const steel=mat(0x9eafbe,.63,.28), trim=mat(0xe2e7e5,.28), mint=new T.MeshBasicMaterial({color:0x62f2c5});
  const place=(parent:T.Object3D,g:T.BufferGeometry,m:T.Material,x:number,y:number,z:number)=>{
    const mesh=new T.Mesh(g,m);mesh.position.set(x,y,z);
    mesh.castShadow=true;mesh.receiveShadow=true;parent.add(mesh);return mesh;
  };
  const oval=(p:T.Object3D,m:T.Material,x:number,y:number,z:number,a:number,b:number,c:number)=>{
    const mesh=place(p,new T.SphereGeometry(1,56,36),m,x,y,z);mesh.scale.set(a,b,c);return mesh;
  };
  const cyl=(p:T.Object3D,m:T.Material,z:number,r:number,h:number,x=0,y=0)=>{
    return place(p,new T.CylinderGeometry(r,r,h,72).rotateX(Math.PI/2),m,x,y,z);
  };
  const floor=place(root,new T.PlaneGeometry(2,2),new T.ShadowMaterial({opacity:.38}),0,0,.0001);
  floor.castShadow=false;
  cyl(root,black,.004,.074,.008);
  cyl(root,trim,.012,.075,.01);
  cyl(root,dark,.0185,.068,.004);
  cyl(root,mint,.021,.064,.0014);
  cyl(root,dark,.0225,.062,.002);
  cyl(root,steel,.027,.038,.008);
  cyl(root,black,.032,.031,.006);
  cyl(root,dark,.07,.017,.075);
  cyl(root,steel,.061,.018,.04);
  cyl(root,dark,.043,.021,.007);
  cyl(root,mint,.084,.018,.002);
  for(let i=0;i<8;i++){
    const t=i*Math.PI/4;
    cyl(root,steel,.024,.0023,.0016,.052*Math.sin(t),.052*Math.cos(t));
  }
  const neck=new T.Group(); neck.position.z=.13; root.add(neck);
  const head=new T.Group(); neck.add(head);
  oval(head,shell,.032,0,.009,.07,.062,.06);
  oval(head,bill,.088,0,-.019,.037,.038,.006);
  oval(head,black,.09,0,-.016,.036,.039,.002);
  oval(head,bill,.089,0,-.008,.041,.042,.009);
  for(const sign of [-1,1]) {
    oval(head,black,.07,.048*sign,.026,.011,.011,.011);
    oval(head,trim,.0765,.0545*sign,.031,.003,.003,.003);
    oval(head,black,.111,.012*sign,-.0013,.003,.0016,.0008);
    // Side supports on the fixed frame and keyed rotating hubs.
    const arm=place(neck,new T.BoxGeometry(.017,.012,.089),dark,0,.067*sign,-.041);
    arm.rotation.y=-.04;
    const hub=(p:T.Group,m:T.Material,r:number,h:number,y:number)=>place(p,new T.CylinderGeometry(r,r,h,64),m,0,sign*y,0);
    hub(neck,dark,.021,.017,.067);
    hub(neck,steel,.017,.004,.077);
    hub(head,black,.0145,.003,.08);
    hub(head,trim,.006,.002,.082);
    place(head,new T.BoxGeometry(.009,.002,.0022),mint,.009,sign*.082,0);
  }
  place(neck,new T.BoxGeometry(.023,.144,.013),dark,.001,0,-.081);
  const guide=new T.Group();neck.add(guide);
  const line=(points:T.Vector3[],color:number)=>{
    const m=new T.LineBasicMaterial({color,transparent:true, opacity:.86,depthTest:false});
    const l=new T.Line(new T.BufferGeometry().setFromPoints(points),m);
    l.renderOrder=4;guide.add(l);return l;
  };
  const point=(d:number,r:number)=>new T.Vector3(r*Math.cos(d*rad),-.085,r*Math.sin(d*rad));
  const pivot=point(0,0);
  line(Array.from({length:91},(_,i)=>point(i-45,.139)),0x90a5b5);
  for(let d=-45;d<=45;d+=15)line([point(d,.135),point(d,.144)],0x90a5b5);
  const goal=line([pivot,point(0,.144)],0xfdb647);
  const measured=line([pivot,point(0,.138)],0x60f5cb);
  const mark=oval(guide,new T.MeshBasicMaterial({color:0xffbd44,depthTest:false,transparent:true}),0,0,0,.003,.003,.003);
  mark.renderOrder=6; mark.castShadow=false;
  const com=oval(guide,new T.MeshBasicMaterial({color:0x60f5cb,depthTest:false,transparent:true}),0,0,0,.003,.003,.003);
  com.renderOrder=6;com.castShadow=false;
  const resize=()=>{
    const w=host.clientWidth,h=host.clientHeight;
    if(!w||!h)return;
    camera.aspect=w/h;camera.fov=Math.max(32,Math.min(74,42/camera.aspect));camera.updateProjectionMatrix();
    renderer.setSize(w,h); render();
  };
  const ro=new ResizeObserver(resize);ro.observe(host);resize();orient();
  return {
    orient,
    pose(degrees:number,yaw:number,target:number,radius:number,guides:boolean){
      neck.rotation.z=yaw*rad;head.rotation.y=-degrees*rad;
      guide.visible=guides;
      goal.rotation.y=-target*rad;measured.rotation.y=-degrees*rad;
      mark.position.copy(point(target,.144));
      com.position.set(radius*.001*Math.cos(degrees*rad),0,radius*.001*Math.sin(degrees*rad));
      render();
    },
    dispose(){
      ro.disconnect(); controls.dispose();key.shadow.dispose();
      scene.traverse(o=>{
        if (o instanceof T.Mesh || o instanceof T.Line) { o.geometry.dispose(); o.material.dispose(); }
      });
      renderer.dispose();canvas.remove();
    }
  };
}
