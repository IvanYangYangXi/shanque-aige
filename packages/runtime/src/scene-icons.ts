import * as T from 'three/webgpu';
import { halfSize } from './volume';

type Point = [number, number, number];
const origin: Point = [0,0,0];
const tau = Math.PI*2;

// Anchor hit targets stay small. Range guides never participate in picking.
export function sceneIcon(id: string, kind: string, visible: boolean, range = 0, angle = 50) {
  const group = new T.Group();
  group.userData.editorOnly = true;
  group.visible = visible;
  const hit = new T.Mesh(new T.SphereGeometry(.34,8,6), new T.MeshBasicNodeMaterial());
  hit.material.visible = false;
  hit.userData.pick = id;
  hit.userData.editorOnly = true;
  group.add(hit);
  const anchor: number[] = [], guide: number[] = [];
  const line = (dst: number[], a: Point, b: Point) => dst.push(...a,...b);
  function arc(dst: number[], point: (t:number)=>Point, from=0, to=tau) {
    let prev = point(from);
    for(let i=1;i<=64;i++) {
      const next = point(from+(to-from)*i/64);
      line(dst,prev,next);
      prev = next;
    }
  }
  function sphere(dst: number[], r:number) {
    arc(dst,t=>[r*Math.cos(t),0,r*Math.sin(t)]);
    arc(dst,t=>[r*Math.cos(t),r*Math.sin(t),0]);
    arc(dst,t=>[0,r*Math.cos(t),r*Math.sin(t)]);
  }
  function frame(dst:number[], x:number, y:number, z:number, start:number) {
    const corners: Point[] = [[x,y,z],[-x,y,z],[-x,-y,z],[x,-y,z]];
    corners.forEach((p,i)=>{
      line(dst,p,corners[(i+1)%4]!);
      line(dst,p,start===z ? origin : [p[0],p[1],start]);
    });
  }
  if(kind==='camera') {
    const h = .8*Math.tan(angle*Math.PI/360);
    frame(anchor,h,h,-.8,-.8);
    line(anchor,[-.14,h,-.8],[0,h+.16,-.8]);
    line(anchor,[.14,h,-.8],[0,h+.16,-.8]);
  } else if(kind==='audio'){
    const speaker:Point[]=[[-.35,-.12,0],[-.16,-.12,0],[.06,-.32,0],[.06,.32,0],[-.16,.12,0],[-.35,.12,0]];
    speaker.forEach((p,i)=>line(anchor,p,speaker[(i+1)%speaker.length]!));
    for(const r of [.22,.39])arc(anchor,t=>[r*Math.cos(t),r*Math.sin(t),0],-.8,.8);
    if(range)sphere(guide,range);
  } else if(kind==='volume') {
    for(const r of [.26, ...(range ? [halfSize] : [])]) {
      const dst = r===halfSize ? guide : anchor;
      for(const z of [-r,r]) frame(dst,r,r,z,-z);
    }
  } else if(kind==='spot') {
    const outer = angle*Math.PI/360;
    const cone = (dst:number[], r:number, a:number) => {
      const rim = (t:number):Point => [r*Math.sin(a)*Math.cos(t),-r*Math.cos(a),r*Math.sin(a)*Math.sin(t)];
      arc(dst,rim);
      for(let i=0;i<4;i++) line(dst,origin,rim(tau*i/4));
    };
    cone(anchor,.55,Math.PI/6);
    // A short section stays readable when the cutoff lies outside the viewport.
    if (!range || range > 4) cone(guide,2,outer);
    cone(guide,range || 3,outer);
    cone(guide,range || 3,outer*.7); // SpotLight penumbra = 0.3
    if(range) for(const t of [0,Math.PI/2]) {
      arc(guide,a=>[range*Math.sin(a)*Math.cos(t),-range*Math.cos(a),range*Math.sin(a)*Math.sin(t)],-outer,outer);
    }
  } else {
    sphere(anchor,.22);
    if(kind==='directional') {
      for(let i=0;i<12;i++) {
        const x=Math.cos(tau*i/12), z=Math.sin(tau*i/12);
        line(anchor,[.3*x,0,.3*z],[.5*x,0,.5*z]);
        if(i%3===0) line(anchor,[.16*x,-1.55,.16*z],[0,-2,0]);
      }
      line(anchor,origin,[0,-2,0]);
    } else if(range) sphere(guide,range);
  }
  const color = kind==='camera' ? 0x76daff : kind==='volume' ? 0xc39aff : 0xffc354;
  const segments = (points:number[], detail:boolean) => {
    const geo = new T.BufferGeometry();
    geo.setAttribute('position',new T.Float32BufferAttribute(points,3));
    const mat = new T.LineBasicNodeMaterial({color, transparent:true, opacity:detail ? .78 : 1, depthTest:false, depthWrite:false, fog:false});
    const lines = new T.LineSegments(geo,mat);
    lines.userData.iconLine = id;
    if (kind === 'camera') group.userData.frame = lines;
    lines.renderOrder = detail ? 5 : 6;
    lines.visible = !detail;
    group.add(lines);
    return lines;
  };
  const icon = segments(anchor,false);
  const bounds = guide.length ? segments(guide,true) : undefined;
  if (kind !== 'volume') {
    // Light distances are in world metres, independent of entity scale.
    const scale = new T.Vector3(), epsilon = new T.Vector3(1e-6,1e-6,1e-6);
    group.updateMatrix = () => {
      if (group.parent) {
        scale.setFromMatrixScale(group.parent.matrixWorld);
        group.scale.set(1,1,1).divide(scale.max(epsilon));
      }
      T.Group.prototype.updateMatrix.call(group);
    };
  }
  group.userData.boundsGuide = bounds;
  group.userData.disposeSurface = () => {
    for(const obj of [hit,icon,bounds]) { obj?.geometry.dispose(); obj?.material.dispose(); }
  };
  return group;
}
