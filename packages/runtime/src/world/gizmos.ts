import { applyMaterialPartitions } from '../material-partitions';
// 样条和区域体的显示（编辑器里可见，运行时隐藏）；样条取样函数运行时也能用。
import { edgeSurface, roadVariants } from '../road-material';
import * as THREE from 'three/webgpu';
import { type Vec3, type CurveData, add3, splinePoint, splineHandles, splineDirection, pitchHandles } from '@aige/core';

export interface SplineData extends CurveData { startJunction?:string|null; endJunction?:string|null; edgeMaterial?:string|null; worldUV?:boolean; material?:string|null; startWidth?:number; endWidth?:number; road?: boolean; points: Vec3[]; closed: boolean; tension: number; width: number; color: string }
export interface RegionData { shape: 'box' | 'polygon'; size: Vec3; points: Vec3[]; kind: string; label: string; filterTag: string; color: string }

/** 沿样条分段取 n+1 个点（本地坐标） */
export function sampleSpline(s: SplineData, n = 64): Vec3[] {
  if (s.points.length < 2) return s.points.map((p) => [...p] as Vec3);
  const count=s.points.length-(s.closed?0:1), h=splineHandles(s);
  return Array.from({length:n+1},(_,i)=>{
    const t=i*count/n, segment=Math.min(count-1,Math.floor(t));
    return splinePoint(s,segment,t-segment,h);
  });
}

function line(points: THREE.Vector3[], color: string, loop: boolean): THREE.Line {
  // WebGPU 不支持 LineLoop，显式重复起点闭合。
  const g = new THREE.BufferGeometry().setFromPoints(loop && points.length ? [...points, points[0]!] : points);
  const m = new THREE.LineBasicNodeMaterial({ color, depthTest: false, transparent: true, opacity: 0.9 });
  const l = new THREE.Line(g, m);
  l.renderOrder = 10;
  return l;
}

/** 同一世界位置对应同一 UV，路口与道路保持独立网格，不需要重叠或抖动。 */
export function projectRoadUV(mesh:THREE.Mesh) {
  const pos=mesh.geometry.getAttribute('position'), uv=mesh.geometry.getAttribute('uv');
  const p=new THREE.Vector3();
  for(let i=0;i<pos.count;i++) {
    p.fromBufferAttribute(pos,i).applyMatrix4(mesh.matrixWorld);
    uv.setXY(i,p.x/4,p.z/4);
  }
  uv.needsUpdate=true;
}

function useWorldUV(mesh:THREE.Mesh) {
  const previous=new THREE.Matrix4();
  let version=-1;
  mesh.onBeforeRender=()=>{
    const pos=mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    if(version===pos.version && previous.equals(mesh.matrixWorld)) return;
    projectRoadUV(mesh);
    previous.copy(mesh.matrixWorld);
    version=pos.version;
  };
}

function surface(vertices:number[], faces:number[], uv:number[], color:string, id:string, material?:THREE.Material) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(faces);
  geo.computeVertexNormals();
  const mat = material ?? new THREE.MeshStandardNodeMaterial({ color, side: THREE.DoubleSide, roughness: 0.95 });
  const mesh: THREE.Mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.userData.pick = id;
  mesh.userData.disposeRoad = () => { mesh.geometry.dispose(); if (!material) mat.dispose(); };
  return mesh;
}

export function makeRoad(s: SplineData, id: string, material?:THREE.Material, preview?:THREE.Mesh, edge?:THREE.Material): THREE.Mesh | null {
  if (!s.road || !s.width || s.points.length < 2) return null;
  const segments = s.points.length - (s.closed ? 0 : 1);
  const points = sampleSpline(s, segments*16), handles = splineHandles(s);
  const vertices: number[] = [], faces: number[] = [], uv:number[]=[];
  const last = points.length - 1;
  const variants=material && roadVariants.get(material);
  const edgeWidth:number=preview?.userData.edgeWidth ?? variants?.width ?? (edge ? .25 : 0);
  const stride=edgeWidth>0 ? 4 : 2;
  const normals:number[]=[], direction:number[]=[], band:number[]=[], edges:number[]=[];
  const total=points.reduce((sum,p,i)=>i ? sum+new THREE.Vector3(...p).distanceTo(new THREE.Vector3(...points[i-1]!)) : 0,0);
  let length=0;
  let previous=new THREE.Vector3(0,0,1);
  for (const [i, [x, y, z]] of points.entries()) {
    const a = points[i ? i - 1 : s.closed ? last - 1 : 0]!;
    const b = points[i < last ? i + 1 : s.closed ? 1 : last]!;
    if (i) length+=Math.hypot(x-a[0],y-a[1],z-a[2]);
    let dx = b[0] - a[0], dy=b[1]-a[1], dz = b[2] - a[2], width=s.width;
    if (!s.closed) {
      const tangent = i===0 ? handles.outgoing[0] : i===last ? handles.incoming.at(-1) : null;
      if (tangent && Math.hypot(tangent[0],tangent[2])>1e-6) {
        dx=tangent[0]*(i ? -1 : 1); dy=tangent[1]*(i ? -1 : 1); dz=tangent[2]*(i ? -1 : 1);
      }
      width+=((s.startWidth || s.width)-s.width)*Math.max(0,1-i/16)
        + ((s.endWidth || s.width)-s.width)*Math.max(0,1-(last-i)/16);
    }
    const tangent=new THREE.Vector3(dx,dy,dz).normalize();
    if (!tangent.lengthSq()) tangent.set(previous.z,0,-previous.x);
    const side=new THREE.Vector3(-dz,0,dx);
    if (side.lengthSq()<1e-12) side.copy(previous);
    side.normalize();
    previous=side.clone();
    const seg=Math.min(segments-1,Math.floor(i/16)), t=i/16-seg;
    const angle=THREE.MathUtils.lerp(s.roll?.[seg]??0,s.roll?.[(seg+1)%s.points.length]??0,t);
    side.applyAxisAngle(tangent,THREE.MathUtils.degToRad(angle));
    // 按道路局部标架生成连续法线，避免折弯处内侧三角形翻转导致黑斑。
    const normal=side.clone().cross(tangent).normalize();
    const inset=Math.min(.45,edgeWidth/width);
    const across=edgeWidth>0 ? [0,inset,1-inset,1] : [0,1];
    const distance=Math.min(s.startJunction ? length : 1e6,s.endJunction ? total-length : 1e6);
    for(const [k,u] of across.entries()) {
      const offset=(.5-u)*width;
      vertices.push(x+side.x*offset,y+.035+side.y*offset,z+side.z*offset);
      normals.push(...normal.toArray());
      uv.push(u,length/s.width);
      direction.push(u,length);
      band.push(distance,k===0 || k===stride-1 ? 0 : 1);
      if(i && k) {
        const j=i*stride+k-1;
        const dest=stride===4 && k!==2 ? edges : faces;
        dest.push(j-stride,j,j-stride+1,j,j+1,j-stride+1);
      }
    }
  }
  // 急弯内侧可能跨过曲率中心。让面朝向与标架一致，避免双面材质反转法线。
  const centerCount=faces.length;
  for(const index of edges) faces.push(index);
  const a=new THREE.Vector3(), b=new THREE.Vector3(), c=new THREE.Vector3(), up=new THREE.Vector3();
  for(let j=0;j<faces.length;j+=3) {
    const ia=faces[j]!, ib=faces[j+1]!, ic=faces[j+2]!;
    a.fromArray(vertices,ia*3); b.fromArray(vertices,ib*3); c.fromArray(vertices,ic*3);
    if(b.sub(a).cross(c.sub(a)).dot(up.fromArray(normals,ia*3))<0) {
      faces[j+1]=ic; faces[j+2]=ib;
    }
  }
  if (preview) {
    const geo=preview.geometry;
    for (const [name,values] of [['position',vertices],['normal',normals],['uv',uv],['uv1',direction],['uv2',band]] as const) {
      const attr=geo.getAttribute(name) as THREE.BufferAttribute;
      attr.set(values);
      attr.needsUpdate=true;
    }
    geo.index!.set(faces);
    geo.index!.needsUpdate=true;
    geo.computeBoundingSphere();
    if (geo.boundingBox) geo.computeBoundingBox();
    return preview;
  }
  const road=surface(vertices,faces,uv,s.color,id,material);
  road.geometry.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));
  road.geometry.setAttribute('uv1',new THREE.Float32BufferAttribute(direction,2));
  road.geometry.setAttribute('uv2',new THREE.Float32BufferAttribute(band,2));
  road.userData.edgeWidth=edgeWidth;
  if(variants || edge) {
    const center=variants?.center ?? (road.material as THREE.Material);
    if(!edges.length) road.material=center;
    else applyMaterialPartitions(road,[
      {count:centerCount,material:center},
      {count:edges.length,material:edge ? edgeSurface(edge,false) : variants!.edge},
    ]);
  }
  if(s.worldUV!==false) useWorldUV(road);
  road.userData.roadSurface=true;
  return road;
}

export interface JunctionData { edgeMaterial?:string|null; worldUV?:boolean; ports:Vec3[]; radius:number; color:string; material?:string|null }

/** 按方位排序，路口每个开口保留精确截面，相邻边线用相切圆角过渡。 */
export function makeJunction(s:JunctionData,id:string,material?:THREE.Material,edge?:THREE.Material) {
  const arms=s.ports.filter(([x,w,z])=>w>0 && Math.hypot(x,z)>0.01).map(([x,w,z])=>{
    const p=new THREE.Vector2(x,z), d=p.clone().normalize();
    const side=new THREE.Vector2(-d.y,d.x).multiplyScalar(w/2);
    return { d, angle:Math.atan2(z,x), left:p.clone().add(side), right:p.clone().sub(side) };
  }).sort((a,b)=>a.angle-b.angle);
  if (arms.length<3) return null;
  const outline:THREE.Vector2[]=[];
  const variants=material && roadVariants.get(material);
  const width=variants?.width ?? (edge ? .25 : 0);
  const openings=new Set<number>();
  const insets=new Map<number,THREE.Vector2>();
  arms.forEach((a,i)=>{
    const b=arms[(i+1)%arms.length]!;
    // A port is a shared cross-section. Only its two sides receive a strip.
    const move=a.left.clone().sub(a.right);
    move.setLength(Math.min(width,move.length()*.45));
    openings.add(outline.length);
    insets.set(outline.length,a.right.clone().add(move));
    insets.set(outline.length+1,a.left.clone().sub(move));
    outline.push(a.right,a.left);
    const det=a.d.cross(b.d);
    if (det<1e-5) return;
    const delta=a.left.clone().sub(b.right);
    const t=delta.cross(b.d)/det, u=delta.cross(a.d)/det;
    if (t<=0 || u<=0) return;
    const corner=a.left.clone().addScaledVector(a.d,-t);
    const trim=Math.min(t*0.98,u*0.98,s.radius*(1+a.d.dot(b.d))/det);
    if (trim<1e-5) { outline.push(corner); return; }
    const curve=new THREE.QuadraticBezierCurve(corner.clone().addScaledVector(a.d,trim),
      corner,corner.clone().addScaledVector(b.d,trim));
    outline.push(...curve.getPoints(10));
  });
  const n=outline.length;
  const inner=width>0 ? outline.map((p,i)=>{
    const port=insets.get(i);
    if(port) return port;
    const prev=outline[(i+n-1)%n]!, next=outline[(i+1)%n]!;
    const before=p.clone().sub(prev).normalize(), after=next.clone().sub(p).normalize();
    const bisector=before.clone().add(after);
    const scale=width/Math.max(.25,1+before.dot(after));
    return p.clone().addScaledVector(new THREE.Vector2(-bisector.y,bisector.x),scale);
  }) : outline;
  const faces=THREE.ShapeUtils.triangulateShape(inner,[]).flatMap(f=>[f[0]!,f[2]!,f[1]!]);
  const centerCount=faces.length;
  const points=width>0 ? inner.concat(outline) : inner;
  if(width>0) for(let i=0;i<n;i++) {
    if(openings.has(i)) continue;
    const j=(i+1)%n;
    faces.push(n+i,i,n+j,n+j,i,j);
  }
  const mesh=surface(points.flatMap(p=>[p.x,0.035,p.y]),faces,points.flatMap(p=>[p.x/4,p.y/4]),s.color,id,material);
  if((variants || edge) && width>0) {
    mesh.geometry.setAttribute('uv2',new THREE.Float32BufferAttribute(points.flatMap((_,i)=>[0,i<n?1:0]),2));
    applyMaterialPartitions(mesh,[
      {count:centerCount,material:mesh.material as THREE.Material},
      {count:faces.length-centerCount,material:edge ? edgeSurface(edge,true) : variants!.junctionEdge},
    ]);
  }
  if(s.worldUV!==false) useWorldUV(mesh);
  return mesh;
}

function curveGroup() {
  const group=new THREE.Group();
  group.userData.disposeRoad=()=>{
    const resources=new Set<THREE.BufferGeometry|THREE.Material>();
    for (const child of group.children) if (child instanceof THREE.Line || child instanceof THREE.Mesh) {
      resources.add(child.geometry);
      resources.add(child.material);
    }
    resources.forEach(r=>r.dispose());
  };
  return group;
}

export function makeJunctionGizmo(s:JunctionData,id:string) {
  const group=curveGroup();
  const box=new THREE.BoxGeometry(.38,.18,.38);
  const mat=new THREE.MeshBasicNodeMaterial({color:'#64ddff',depthTest:false,transparent:true});
  s.ports.forEach(([x,w,z],index)=>{
    const m=new THREE.Mesh(box,mat);
    m.position.set(x,.05,z);
    m.renderOrder=11;
    m.userData.pick=id;
    m.userData.handle={id,component:'RoadJunction',index};
    const edge=line([], '#64ddff',false);
    const update=(p:THREE.Vector3)=>{
      const k=w/(2*Math.max(.001,Math.hypot(p.x,p.z)));
      const width=new THREE.Vector3(-p.z*k,0,p.x*k);
      edge.geometry.setFromPoints([p.clone().sub(width),p.clone().add(width)]);
      edge.geometry.computeBoundingSphere();
    };
    // 初始化两点缓冲区；拖动时仅更新截面，松手时重建路面。
    edge.geometry.setAttribute('position',new THREE.Float32BufferAttribute(new Float32Array(6),3));
    update(m.position);
    m.userData.previewPort=update;
    group.add(edge,m);
  });
  return group;
}

export function makeSplineGizmo(s: SplineData, id: string): THREE.Object3D {
  const g = curveGroup(), handles=splineHandles(s);
  const path=line(sampleSpline(s, Math.max(16,s.points.length*16)).map(p=>new THREE.Vector3(...p)),s.color,false);
  path.userData.curvePath=true;
  g.add(path);
  const dot = new THREE.SphereGeometry(0.18, 8, 6), box=new THREE.BoxGeometry(.25,.25,.25);
  const makeMat=(color:string)=>new THREE.MeshBasicNodeMaterial({color,depthTest:false,transparent:true});
  const mat=makeMat('#ffcc33'), colors={incoming:'#00dcff',outgoing:'#ff8866'};
  const mats={incoming:makeMat(colors.incoming),outgoing:makeMat(colors.outgoing)};
  s.points.forEach((p, i) => {
    const m = new THREE.Mesh(dot, mat);
    m.position.set(...p);
    m.renderOrder = 12;
    m.userData.pick = id;
    m.userData.handle = { id, component: 'Spline', index: i };
    g.add(m);
    for (const side of ['incoming','outgoing'] as const) {
      if (!s.closed && i===(side==='incoming'?0:s.points.length-1)) continue;
      const handle=new THREE.Mesh(box,mats[side]);
      handle.position.set(...add3(p,handles[side][i]!));
      handle.userData.handle={id,component:'Spline',index:i,side};
      handle.userData.pick=id;
      handle.renderOrder=11;
      const guide=line([m.position,handle.position],colors[side],false);
      guide.userData.guide={index:i,side};
      g.add(guide,handle);
    }
  });
  const axisMat=makeMat('#63f590'), rollMat=makeMat('#cd83ff');
  const arrow=new THREE.Mesh(new THREE.ConeGeometry(.16,.38,12).translate(0,1.67,0),axisMat);
  const stem=new THREE.Mesh(new THREE.CylinderGeometry(.039,.039,1.48).translate(0,.74,0),axisMat);
  rollMat.side=THREE.DoubleSide;
  const ring=new THREE.Mesh(new THREE.TorusGeometry(1.09,.052,8,48),rollMat);
  const spoke=new THREE.Mesh(new THREE.BoxGeometry(.09,1.09,.09).translate(0,.545,0),rollMat);
  const knob=new THREE.Mesh(new THREE.SphereGeometry(.145,12,8),rollMat);
  knob.userData.rollKnob=true;
  // 珊瑚色弧线位于切线的竖直平面，球柄略高于切线，避免挡住贝塞尔句柄。
  const pitchMat=makeMat('#ff626c');
  pitchMat.side=THREE.DoubleSide;
  const arc=new THREE.Mesh(new THREE.TorusGeometry(1.52,.046,8,40,Math.PI*.64),pitchMat);
  const pitchKnob=new THREE.Mesh(new THREE.SphereGeometry(.16,12,8),pitchMat);
  pitchKnob.userData.pitchKnob=true;
  const controls=[arrow,stem,ring,spoke,knob,arc,pitchKnob];
  for (const obj of controls) {
    obj.renderOrder=14;
    obj.visible=false;
    obj.userData.pick=id;
    obj.userData.handle={id,component:'Spline',axis:obj===arrow||obj===stem?'y':obj===arc||obj===pitchKnob?'pitch':'roll',index:0};
    g.add(obj);
  }
  let active=-1;
  function place(data:SplineData,i:number) {
    const p=data.points[i];
    for(const obj of controls) {
      obj.visible=!!p;
      obj.userData.handle.index=i;
      if(p) obj.position.set(...p);
    }
    if(!p) return;
    const h=splineHandles(data);
    const tangent=new THREE.Vector3(...splineDirection(data,i,h)).normalize();
    const side=new THREE.Vector3(-tangent.z,0,tangent.x).normalize();
    if(!side.lengthSq()) side.set(0,0,1);
    const vertical=side.clone().cross(tangent).normalize();
    arc.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(tangent,vertical,side));
    arc.rotateZ(-Math.PI*.32);
    pitchKnob.position.addScaledVector(tangent,1.52*Math.cos(.5)).addScaledVector(vertical,1.52*Math.sin(.5));
    const up=vertical.clone().applyAxisAngle(tangent,THREE.MathUtils.degToRad(data.roll?.[i]??0));
    ring.quaternion.setFromUnitVectors(new THREE.Vector3(0,0,1),tangent);
    // 旋转环侧对相机时也有可抓取的圆头，与升降轴分离。
    const radius=up.clone().negate();
    spoke.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),radius);
    knob.position.addScaledVector(radius,1.09);
  }
  g.userData.selectAnchor=(i:number)=>{if(active!==i){active=i;place(s,i);}};
  g.userData.previewCurve=(index:number,side:'incoming'|'outgoing'|undefined,pos:THREE.Vector3,angle?:number,pitch?:number)=>{
    const next={...s, points:s.points.slice()};
    if(pitch!==undefined) Object.assign(next,pitchHandles(s,index,pitch));
    else if (side) {
      const offsets=handles[side].slice();
      offsets[index]=pos.clone().sub(new THREE.Vector3(...s.points[index]!)).toArray();
      next[side]=offsets;
    } else if (angle===undefined) next.points[index]=pos.toArray();
    if(angle!==undefined) next.roll=s.points.map((_,i)=>i===index?angle:s.roll?.[i]??0);
    place(next,index);
    const road=g.parent?.children.find(c=>c.userData.roadSurface) as THREE.Mesh|undefined;
    if(road) makeRoad(next,id,undefined,road);
    if (angle!==undefined) return;
    const h=splineHandles(next);
    path.geometry.setFromPoints(sampleSpline(next,Math.max(16,s.points.length*16)).map(p=>new THREE.Vector3(...p)));
    path.geometry.computeBoundingSphere();
    for (const child of g.children) {
      const data=child.userData.guide ?? child.userData.handle;
      if (data?.index===index && !data.axis && !data.side) child.position.set(...next.points[index]!);
      if (!data?.side || Math.min(Math.abs(index-data.index),next.points.length-Math.abs(index-data.index))>1) continue;
      const a=new THREE.Vector3(...next.points[data.index]!);
      const b=a.clone().add(new THREE.Vector3(...h[data.side as 'incoming'|'outgoing'][data.index]!));
      if (child instanceof THREE.Line) child.geometry.setFromPoints([a,b]);
      else child.position.copy(b);
    }
  };
  return g;
}

export function makeRegionGizmo(r: RegionData, id: string): THREE.Object3D {
  const g = new THREE.Group();
  const h = r.size[1];
  if (r.shape === 'box') {
    const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(r.size[0], r.size[1], r.size[2])), new THREE.LineBasicNodeMaterial({ color: r.color, depthTest: false, transparent: true, opacity: 0.9 }));
    box.position.y = h / 2;
    box.renderOrder = 10;
    g.add(box);
    const fill = new THREE.Mesh(new THREE.BoxGeometry(r.size[0], r.size[1], r.size[2]), new THREE.MeshBasicNodeMaterial({ color: r.color, transparent: true, opacity: 0.08, depthWrite: false }));
    fill.position.y = h / 2;
    fill.userData.pick = id;
    g.add(fill);
  } else {
    const bottom = r.points.map((p) => new THREE.Vector3(p[0], 0.05, p[2]));
    const top = r.points.map((p) => new THREE.Vector3(p[0], h, p[2]));
    g.add(line(bottom, r.color, true), line(top, r.color, true));
    for (let i = 0; i < bottom.length; i++) g.add(line([bottom[i]!, top[i]!], r.color, false));
    const dot = new THREE.SphereGeometry(0.18, 8, 6);
    const mat = new THREE.MeshBasicNodeMaterial({ color: r.color, depthTest: false });
    r.points.forEach((p, i) => {
      const m = new THREE.Mesh(dot, mat);
      m.position.set(p[0], 0.05, p[2]);
      m.renderOrder = 11;
      m.userData.pick = id;
      m.userData.handle = { id, component: 'RegionVolume', index: i };
      g.add(m);
    });
    if (bottom.length >= 3) {
      const shape = new THREE.Shape(r.points.map((p) => new THREE.Vector2(p[0], -p[2])));
      const fill = new THREE.Mesh(new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: r.color, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide }));
      fill.position.y = 0.06;
      fill.userData.pick = id;
      g.add(fill);
    }
  }
  return g;
}
