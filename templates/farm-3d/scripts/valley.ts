import { Transform, type World, type WebHost } from '@aige/sdk';
import { type Farm, mature, unlocked, rain, season } from './rules';

export type Target = { name:string; x:number; z:number; i:number; kind:string };
export function valley(host:WebHost,world:World) {
  const T=host.three, scene=host.scene, cam=host.camera();
  const root=new T.Group(); scene.add(root);
  const anchor=(name:string)=>world.find(name)!.get(Transform)!.pos;
  const actor=world.find('Fox')!.get(Transform)!;
  const targets:Target[]=[];
  for(const e of world.query([Transform])) {
    const m=/^(Garden|Tree|Rock|Coop|Hive|Kitchen|Tank|Chest|Cottage)(\d*)$/.exec(e.name);
    if(!m) continue;
    const [x,,z]=anchor(e.name), i=Number(m[2]);
    if(m[1]==='Garden') for(let j=0;j<9;j++) targets.push({name:e.name,x:x+(j%3-1)*1.32,z:z+(Math.floor(j/3)-1)*1.32,i:i*9+j,kind:'bed'});
    else targets.push({name:e.name,x,z,i,kind:m[1]});
  }
  const shapes:any={
    box:new T.BoxGeometry(), ball:new T.DodecahedronGeometry(.5,1),
    rock:new T.DodecahedronGeometry(.5), log:new T.CylinderGeometry(.5,.53,1,10),
    cone:new T.ConeGeometry(.5,1,9), slab:new T.CylinderGeometry(.49,.52,1,7),
  };
  const mat=new T.MeshStandardMaterial({roughness:.94,flatShading:true});
  const batches:Record<string,any>={}, temp=new T.Object3D(), color=new T.Color();
  for(const key of Object.keys(shapes)){
    const mesh=new T.InstancedMesh(shapes[key],mat,1800);
    mesh.count=0; mesh.frustumCulled=false; mesh.castShadow=true; mesh.receiveShadow=true;
    mesh.setColorAt(0,color); root.add(mesh); batches[key]=mesh;
  }
  function part(k:string,c:string,x:number,y:number,z:number,w:number,h=w,d=w,rx=0,ry=0,rz=0) {
    const b=batches[k], n=b.count++;
    temp.position.set(x,y,z);temp.rotation.set(rx,ry,rz);temp.scale.set(w,h,d);temp.updateMatrix();
    b.setMatrixAt(n,temp.matrix);b.setColorAt(n,color.set(c));
  }
  const box=part.bind(null,'box'), ball=part.bind(null,'ball'), log=part.bind(null,'log'), cone=part.bind(null,'cone'), rock=part.bind(null,'rock');
  const cream='#fff0cb',oak='#995431',bark='#805032',pine='#529851',rose='#e66043',ink='#462c2b';
  const rand=(n:number)=>{const x=Math.sin(n*712.43+44)*9304;return x-Math.floor(x)};
  function tree(x:number,z:number,i:number,k=1) {
    log(oak,x,k,z,.43*k,2*k,.43*k);
    if(i%3===1) for(let j=0;j<3;j++) cone(['#3e925c','#59ae61','#81c755'][j],x,(1.65+j*.66)*k,z,(2.32-j*.46)*k,1.94*k,(2.32-j*.46)*k);
    else {
      const c=['#7abc43','#90ce4a','#5aac4d','#a5cf47'][i%4];
      ball(c,x,2.48*k,z,2.36*k,2.43*k,2.29*k);
      ball(c,x+.65*k,2.27*k,z+.34*k,1.42*k);
      if(i%2===0) for(let j=0;j<5;j++) ball('#ff9338',x+Math.sin(j*2)*k,(2.24+rand(j)*.65)*k,z+Math.cos(j*2)*1.07*k,.22*k);
    }
  }
  function house(x:number,z:number,k:number,raised:number) {
    function a(c:string,dx:number,y:number,dz:number,w:number,h:number,d:number,r=0) {
      box(c,x+dx*k,raised+y*k,z+dz*k,w*k,h*k,d*k,0,0,r);
    }
    if(raised) for(const dx of [-1.25,1.25]) for(const dz of [-.91,.91]) box(bark,x+dx*k,raised/2,z+dz*k,.13,raised,.13);
    a('#ffe0a0',0,1.15,0,3.2,2.3,2.55);
    a(oak,0,.12,0,3.44,.24,2.72);
    a('#ffcf80',0,2.22,0,2.22,2.22,2.52,Math.PI/4);
    for(const side of [-1,1]){
      a('#a34029',side*.95,2.88,0,2.38,.23,3.25,-side*.61);
      for(let j=0;j<6;j++) a(j%2?'#db5531':'#e46639',side*.95,2.99,-1.41+.56*j,2.34,.16,.54,-side*.61);
      a(oak,side*1.5,1.2,1.28,.15,2.34,.12);
      a(oak,side*1,1.26,1.31,.76,.89,.07);
      a('#93dded',side*1,1.26,1.36,.61,.72,.05);
      a(cream,side*1,1.26,1.4,.06,.78,.04);a(cream,side*1,1.26,1.4,.67,.06,.04);
      a('#b55738',side*1,.83,1.43,.9,.15,.28);
    }
    a(oak,0,.96,1.33,.86,1.86,.14);a('#95512e',0,1,1.42,.66,1.42,.06);
    ball('#ffd249',x+.27*k,raised+.94*k,z+1.49*k,.125*k);
    a(cream,0,.07,1.7,1.18,.14,.69);a('#a94d37',.94,3.28,-.55,.45,1.56,.43);a('#733527',.94,4.04,-.55,.59,.17,.57);
    a('#ffc15d',0,3.69,0,.22,.2,3.46);
  }
  function plant(x:number,z:number,id:number,age:number,ripe:boolean) {
    const h=ripe?.58:.18+age*.07;
    log('#55963b',x,.16+h*.4,z,.064,h,.064);
    for(let i=0;i<5;i++) {
      const a=i*1.2566;
      ball(i%2?'#76bd2d':'#43933a',x+.16*Math.sin(a),.14+h*.68,z+.16*Math.cos(a),.18,h*.88,.17,Math.cos(a)*.97,0,-Math.sin(a)*.97);
    }
    if(age>0 || ripe) {
      const c=['#f5b04a','#ff711e','#93d847','#ee3442','#ff8a18'][id],r=(ripe?1:.58)*(id===4?.72:.47);
      if(id===3) for(let j=0;j<4;j++) ball(c,x+.23*Math.sin(j*1.57),.31,z+.23*Math.cos(j*1.57),r*.54,r*.68,r*.54);
      else ball(c,x,.14+r*.34,z,r,r*.9,r);
    }
  }
  function refresh(s:Farm) {
    for(const b of Object.values(batches)) b.count=0;
    const autumn=season(s.day)==='秋', winter=season(s.day)==='冬';
    for(let i=0;i<34;i++) {
      const a=i*.185, r=20+rand(i)*6;
      ball(winter?'#cbe4d9':autumn?'#c7bb56':i%2?'#7cc569':'#91cb62',r*Math.cos(a),-.6,r*Math.sin(a),11+rand(i)*7,8+rand(i+99)*8,12);
      tree(14*Math.cos(a),14*Math.sin(a),i,.8+rand(i)*.74);
    }
    for(let i=0;i<230;i++) {
      const x=rand(i+35)*26-13,z=rand(300+i)*26-13;
      if(Math.abs(x)<5.85&&Math.abs(z)<5.85)continue;
      const h=.15+rand(761+i)*.34;
      cone(i%3?'#73b838':'#60a03e',x,h/2,z,.19,h,.16,.16,0,.28);
      if(i%3===0) {
        ball(i%2?'#fff7cd':'#ffd034',x,h,z,.16);
        ball('#fff5da',x+.16,h*.7,z+.07,.128);
      }
    }
    for(let j=0;j<4;j++) {
      const [x,,z]=anchor('Garden'+j);
      for(let side=0;side<4;side++)for(let k=0;k<12;k++) {
        const a=side*Math.PI/2,p=(k-6)*.36;
        part('slab',k%3?'#deb373':'#f3c886',x+Math.cos(a)*p-Math.sin(a)*2.16,.064,z+Math.cos(a)*2.16+Math.sin(a)*p,.34,.13,.31,0,rand(k)*3);
      }
      if(j>1&&!s.built[j+2]) {
        box(oak,x,.53,z,.12,1.06,.12); box(cream,x,1,z,1.15,.58,.1);
        box(rose,x,1,z+.06,1,.16,.025);box(rose,x,1,z-.06,1,.16,.025);
        for(const sign of [-1,1]) ball(oak,x+sign*.45,1.18,z+.058,.055);
      }
    }
    for(const {x,z,i,name,kind} of targets) {
      if(kind==='bed') {
        if(!unlocked(s,i))continue;
        const b=s.beds[i];
        box(b.wet?'#75452d':b.dug?'#b76d3f':'#ffe5a4',x,.069,z,1.255,.09,1.255);
        if(b.dug) for(let j=-1;j<2;j++) box(b.wet?'#865337':'#c98249',x+j*.35,.126,z,.27,.042,1.11);
        if(b.plant>=0) plant(x,z,b.plant,b.age,mature(b));
      } else if(kind==='Tree'){
        if(s.depleted[name]>s.day)log(oak,x,.19,z,.48,.38,.48);
        else tree(x,z,i,.9+rand(i+53)*.21);
      } else if(kind==='Rock' && !(s.depleted[name]>s.day)) {
        rock('#9dabb0',x,.36,z,1.2,.98,1.08,.3,i,.5);rock('#ccd0c1',x+.48,.16,z+.31,.56,.46,.45);
      } else if(kind==='Tank'){
        box(oak,x,.18,z,1.66,.36,1.58); log('#59a5ce',x,.9,z,1.31,1.36,1.31);
        for(const y of [.37,1.45])log('#afd5ec',x,y,z,1.38,.105,1.38);
        log('#ffb63f',x,1.62,z,.9,.16,.9);log('#4785ab',x+1,.48,z,.18,.96,.18);
        box('#649fbe',x+1.2,.95,z,.63,.12,.15);box('#649fbe',x+1.46,.87,z,.12,.2,.15);
      } else if(kind==='Chest'){
        box(oak,x,.5,z,1.48,1,1);box('#d28b41',x,1,z,1.57,.24,1.08);box('#f9bd44',x,.86,z+.54,.23,.26,.09);
      } else if(kind==='Cottage')house(x,z,1,0);
      else if(kind==='Coop'&&s.built[1]){
        house(x,z,.58,.64);box('#ce914f',x,.38,z+1.37,.64,.1,1.38,.51);
        if(s.eggs)ball(cream,x+.74,.21,z+.76,.31,.43,.31);
      } else if(kind==='Hive'&&s.built[2]){
        for(let j=0;j<5;j++) box(j%2?'#f2a129':'#ffd357',x,.19+j*.26,z,1.08,.235,.94);
        box('#a2542f',x,1.4,z,1.32,.2,1.18);box(ink,x,.42,z+.48,.48,.08,.05);
        if(s.honey)log('#ffae11',x,.24,z+.92,.41,.45,.41);
      } else if(kind==='Kitchen'&&s.built[3]){
        box('#bb4d31',x,.44,z,1.32,.88,1.16);box('#f4c394',x,.97,z,1.52,.18,1.3);
        log('#4b6170',x,1.26,z,.79,.42,.79);log('#ffb135',x,1.48,z,.64,.05,.64);
      }
    }
    for(const b of Object.values(batches)){b.instanceMatrix.needsUpdate=true;b.instanceColor.needsUpdate=true;}
  }
  // Moving parts use the same geometry pool. The fox is attached to its ECS transform.
  const materials=new Map<string,any>();
  function piece(g:any,k:string,c:string,x:number,y:number,z:number,w:number,h=w,d=w,rz=0) {
    if(!materials.has(c))materials.set(c,new T.MeshStandardMaterial({color:c,roughness:.88,flatShading:true}));
    const obj=new T.Mesh(shapes[k],materials.get(c)); obj.scale.set(w,h,d); obj.position.set(x,y,z);obj.rotation.z=rz;
    obj.castShadow=true;g.add(obj);return obj;
  }
  function group(parent=root){const g=new T.Group();parent.add(g);return g;}
  const fox=group(host.object(world.find('Fox')!.id)), fur='#fa9f38', coat='#209f87';
  const legs:any[]=[], arms:any[]=[];
  for(const a of [-1,1]){
    legs.push(piece(fox,'log',coat,a*.128,.234,0,.185,.45,.185));
    piece(fox,'ball','#694435',a*.128,.1,.047,.22,.2,.32);
    arms.push(piece(fox,'log',cream,a*.31,.66,.04,.13,.51,.14,a*.14));
  }
  piece(fox,'log',coat,0,.64,0,.55,.65,.5);
  piece(fox,'log','#83ead2',0,.94,0,.64,.13,.57);
  piece(fox,'ball',fur,0,1.29,0,.99,.86,.9);
  for(const a of [-1,1]){
    piece(fox,'cone',fur,a*.289,1.705,0,.32,.49,.31,-a*.2);
    piece(fox,'cone','#ffb489',a*.293,1.718,.089,.17,.30,.18,-a*.2);
    piece(fox,'ball',ink,a*.17,1.31,.419,.085,.105,.07);
    piece(fox,'ball',cream,a*.115,1.174,.39,.35,.221,.24);
    piece(fox,'ball','#f37e4e',a*.31,1.19,.321,.106,.065,.063);
  }
  piece(fox,'ball',ink,0,1.215,.515,.115,.094,.085);
  const tail=piece(fox,'ball',fur,0,.56,-.41,.29,.32,.73); tail.rotation.x=.53;
  piece(fox,'ball',cream,0,.726,-.71,.23,.23,.31);
  const hand=group(fox);hand.position.set(-.345,.65,.1);
  const haft=piece(hand,'log',oak,0,0,.33,.055,.83,.055);haft.rotation.x=Math.PI*.51;
  const head=piece(hand,'box','#72889e',0,0,.77,.34,.126,.132);
  const can=piece(hand,'log','#5eace0',0,0,.22,.36,.33,.36);
  const bird=group(),bee=group();
  piece(bird,'ball','#fff9df',0,.36,0,.59,.56,.58);piece(bird,'ball','#fffdf4',0,.65,.15,.41);
  piece(bird,'ball','#df4135',0,.87,.15,.13,.21,.24);piece(bird,'cone','#ffac30',0,.62,.4,.18,.18,.18).rotation.x=1.57;
  for(const a of [-1,1])piece(bird,'ball',ink,a*.108,.69,.31,.056);
  piece(bee,'ball','#ffc426',0,0,0,.28,.25,.43);piece(bee,'log',ink,0,0,0,.285,.12,.285).rotation.x=1.57;
  for(const a of [-1,1])piece(bee,'ball',cream,a*.13,.12,0,.21,.09,.2);
  const ring=new T.Mesh(new T.RingGeometry(.64,.706,36),new T.MeshBasicMaterial({color:'#ffffce',side:T.DoubleSide}));
  ring.rotation.x=-Math.PI/2;root.add(ring);
  const hose=new T.Mesh(new T.BufferGeometry(),new T.MeshStandardMaterial({color:'#229354'}));root.add(hose);
  const drops=Array.from({length:17},()=>piece(root,'ball','#69e1ff',0,0,0,.067));
  const [tx,,tz]=anchor('Tank'), [cx,,cz]=anchor('Coop'),[hx,,hz]=anchor('Hive');
  const ray=new T.Raycaster(),ground=new T.Plane(new T.Vector3(0,1,0),-.1);
  function pick(e:PointerEvent) {
    const r=host.canvas.getBoundingClientRect();
    ray.setFromCamera({x:(e.clientX-r.left)/r.width*2-1,y:1-(e.clientY-r.top)/r.height*2},cam);
    return ray.ray.intersectPlane(ground,new T.Vector3());
  }
  let previous='',weather='';
  const sun=host.object(world.find('Sun')!.id).children.find((o:any)=>o.isDirectionalLight);
  function frame(s:Farm,t:number,moving:boolean,angle:number,near:Target|undefined,close:boolean,tool:number,swing:number) {
    const {x,z}=s, a=-.69, ratio=host.canvas.clientWidth/Math.max(1,host.canvas.clientHeight);
    actor.pos=[x,.096,z];actor.rot[1]=angle*180/Math.PI;
    fox.position.y=moving?Math.abs(Math.sin(t*11))*.07:Math.sin(t*2.4)*.012;
    legs[0].rotation.x=moving?Math.sin(t*12)*.7:0;legs[1].rotation.x=-legs[0].rotation.x;
    arms[1].rotation.x=legs[0].rotation.x*.54;
    hand.rotation.x=Math.sin(swing*Math.PI)*-.96;
    can.visible=tool===2;head.visible=tool!==2&&tool!==1&&tool!==3;haft.visible=tool!==1&&tool!==2;
    head.scale.set(tool===4?.13:.4,tool===4?.32:.11,tool===5?.09:.16);
    const dist=(close?4.55:11.45)*Math.max(1,Math.min(1.67,1.23/ratio));
    cam.position.set(x+Math.sin(a)*dist,close?2.52:dist*.91,z+Math.cos(a)*dist);
    cam.lookAt(x,close?.97:.38,z);cam.updateMatrixWorld();
    ring.visible=!!near;
    if(near)ring.position.set(near.x,.165,near.z);
    bird.visible=s.built[1];bird.position.set(cx+1.48+Math.sin(t)*.39,.07+Math.abs(Math.sin(t*4))*.085,cz+.66+Math.cos(t)*.57);
    bird.rotation.y=t+1.55;bee.visible=s.built[2];bee.position.set(hx+Math.sin(t*3),1.46+Math.sin(t*4)*.3,hz+Math.cos(t*3));
    hose.visible=tool===3 && s.built[0];
    const key=x.toFixed(1)+','+z.toFixed(1)+','+angle.toFixed(1);
    if(hose.visible&&previous!==key){
      previous=key;hose.geometry.dispose();
      hose.geometry=new T.TubeGeometry(new T.CatmullRomCurve3([new T.Vector3(tx,.81,tz),new T.Vector3(tx+.9,.16,tz+.95),
        new T.Vector3((tx+x)/2,.18,(tz+z)/2+.55),new T.Vector3(x-.36,.19,z-.16),new T.Vector3(x-.32*Math.cos(angle),.75,z+.32*Math.sin(angle))]),28,.048,6,false);
    }
    drops.forEach((o,j)=>{
      o.visible=(tool===3||tool===2)&&swing>0;
      if(o.visible){const f=(t*2+j/17)%1,b=angle+Math.sin(j*51)*.66;
        o.position.set(x+Math.sin(b)*f*2,.72+2.1*f-2.65*f*f,z+Math.cos(b)*f*2);}
    });
    const evening=s.minutes>=1080, wet=rain(s.day), sky=evening?'#736797':wet?'#94b7cd':'#a6e2ff';
    if(weather!==sky){
      weather=sky;scene.background=new T.Color(sky);if(sun)sun.intensity=evening?.44:wet?.88:1.68;
      scene.fog=new T.Fog(sky,close?13:23,close?34:49);
    }
  }
  function dispose(){
    root.removeFromParent();fox.removeFromParent();scene.fog=null;
    for(const mesh of Object.values(batches))mesh.dispose();
    for(const g of Object.values<any>(shapes))g.dispose();
    for(const m of materials.values())m.dispose();
    for(const m of [hose,ring]){m.geometry.dispose();m.material.dispose();}
    mat.dispose();
  }
  return {targets,pick,refresh,frame,dispose};
}
