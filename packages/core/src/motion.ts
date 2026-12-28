import type { Vec3 } from './schema';

export interface MotionKey {
  t: number; // normalized time
  x: number; y: number; z: number;
  rx: number; ry: number; rz: number;
  scale: number; alpha: number;
}
export type MotionAxis=Exclude<keyof MotionKey,'t'>;
export const poseGroups={position:['x','y','z'],rotation:['rx','ry','rz'],scale:['scale']} as const;
export type PoseGroup=keyof typeof poseGroups;
// Absent on legacy clips. Empty masks keep boundary anchors without keying a transform.
export type PoseFrame=MotionKey & {groups?:PoseGroup[];inWeight?:Partial<Record<MotionAxis,number>>;outWeight?:Partial<Record<MotionAxis,number>>;incoming?:Partial<Record<MotionAxis,number>>; outgoing?:Partial<Record<MotionAxis,number>>};
export interface ScalarKey { inWeight?:number;outWeight?:number;t:number; value:number; incoming?:number; outgoing?:number }
export const motionProperties={
  'PostProcessVolume.overlayOpacity':['叠加强度',0,1],
  'PostProcessVolume.tint':['绿 / 洋红',-1,1],
  'PostProcessVolume.gamma':['伽马',.1,4],
  'PostProcessVolume.lift':['黑位偏移',-1,1],
  'PostProcessVolume.slope':['斜率',.2,4],
  'PostProcessVolume.toe':['暗部趾段',.2,3],
  'PostProcessVolume.shoulder':['高光肩段',.2,4],
  'PostProcessVolume.black':['黑点',0,.2],
  'PostProcessVolume.white':['白点',.25,32],
  'PostProcessVolume.materialWeight':['材质权重',0,1],
  'PostProcessVolume.exposure':['曝光补偿',-8,8],
  'PostProcessVolume.weight':['混合权重',0,1],
  'PostProcessVolume.contrast':['对比度',0,3],
  'PostProcessVolume.saturation':['饱和度',0,3],
  'PostProcessVolume.temperature':['冷暖',-1,1],
  'PostProcessVolume.vignette':['暗角',0,1],
  'Camera.fov':['垂直 FOV（°）',.1,175],
  'Camera.near':['近裁剪面',.01,10000],
  'Camera.far':['远裁剪面',1,1000000],
  'Light.intensity':['灯光强度',0,1e8],
  'Light.range':['灯光范围',0,1e6],
  'Light.angle':['聚光张角 °',1,179],
  'Primitive.roughness':['粗糙度',0,1],
  'Primitive.metallic':['金属度',0,1],
} as const;
export const materialProperties={
  baseR:['基础色 R',0,1],baseG:['基础色 G',0,1],baseB:['基础色 B',0,1],
  emissiveR:['自发光 R',0,1],emissiveG:['自发光 G',0,1],emissiveB:['自发光 B',0,1],
  emissiveStrength:['自发光强度',0,1e5],roughness:['粗糙度',0,1],metallic:['金属度',0,1],
  opacity:['不透明度',0,1],normalScale:['法线强度',0,4],aoStrength:['AO 强度',0,1],
  offsetU:['UV 偏移 U',-1e5,1e5],offsetV:['UV 偏移 V',-1e5,1e5],
  tilingU:['UV 平铺 U',-1e5,1e5],tilingV:['UV 平铺 V',-1e5,1e5],rotation:['UV 旋转（°）',-1e5,1e5]
} as const;
export type MaterialParameter=keyof typeof materialProperties;
export type MaterialPath=`Material.${string}.${MaterialParameter}`;
export type PropertyPath=keyof typeof motionProperties|MaterialPath;
export function isMaterialPath(path:string):path is MaterialPath{
  return path.startsWith('Material.') && path.lastIndexOf('.')>9 && Object.hasOwn(materialProperties,path.slice(path.lastIndexOf('.')+1));
}
export function propertySpec(path:PropertyPath){
  if(!isMaterialPath(path))return motionProperties[path];
  const i=path.lastIndexOf('.');
  const [label,min,max]=materialProperties[path.slice(i+1) as MaterialParameter];
  return [path.slice(9,i)+' · '+label,min,max] as const;
}
export interface Motion {
  duration: number;
  mode: 'once' | 'loop' | 'pingpong';
  ease: 'linear' | 'smooth';
  keys: PoseFrame[];
  properties?:Partial<Record<PropertyPath,ScalarKey[]>>;
}
export const restKey: MotionKey = { t: 0, x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, scale: 1, alpha: 1 };

export function validMotion(value: unknown): value is Motion {
  const m = value as Motion;
  return !!m && Number.isFinite(m.duration) && m.duration >= .05 && m.duration <= 600 &&
    ['once','loop','pingpong'].includes(m.mode) && ['linear','smooth'].includes(m.ease) &&
    Array.isArray(m.keys) && m.keys.length >= 2 && m.keys.length <= 256 &&
    m.keys[0]?.t === 0 && m.keys.at(-1)?.t === 1 &&
    (!m.properties || (typeof m.properties==='object' && Object.entries(m.properties).every(([path,keys])=>
      (Object.hasOwn(motionProperties,path) || isMaterialPath(path)) && Array.isArray(keys) && keys.length<=256 &&
      keys.every((k,i)=>k && Number.isFinite(k.t) && k.t>=0 && k.t<=1 && (!i || k.t>keys[i-1]!.t) &&
        Number.isFinite(k.value) && [k.inWeight,k.outWeight].every(w=>w===undefined || validWeight(w)) && [k.incoming,k.outgoing].every(x=>x===undefined || Number.isFinite(x)))))) &&
    m.keys.every((k,i) => k && (k.groups===undefined || (Array.isArray(k.groups) && k.groups.every(g=>Object.hasOwn(poseGroups,g)))) && [k.inWeight,k.outWeight].every(h=>h===undefined || (h && typeof h==="object" && Object.values(h).every(validWeight))) && [k.incoming,k.outgoing].every(h=>h===undefined || (h && typeof h==='object' && Object.values(h).every(Number.isFinite))) && Object.keys(restKey).every(p => Number.isFinite(k[p as keyof MotionKey])) &&
      k.scale >= 0 && k.alpha >= 0 && k.alpha <= 1 && (!i || k.t > m.keys[i-1]!.t));
}
export function decodeMotion(raw: string): Motion | null {
  try { const m: unknown = JSON.parse(raw); return validMotion(m) ? m : null; }
  catch { return null; }
}

export function motionTime(m: Motion, seconds: number) {
  const t = Math.max(0, seconds) / m.duration;
  return m.mode === 'once' ? Math.min(t, 1) : m.mode === 'loop' ? t % 1 : 1 - Math.abs(t % 2 - 1);
}
export function sampleMotion(m: Motion, t: number): MotionKey {
  t = Math.max(0, Math.min(1, t));
  const i = Math.max(1, m.keys.findIndex(k => k.t >= t));
  const a = m.keys[i-1]!, b = m.keys[i]!;
  const u = (t-a.t)/(b.t-a.t);
  const lerp = (p:MotionAxis) => {
    const group=p==='scale'?'scale':p.startsWith('r')?'rotation':'position';
    const enabled=(k:PoseFrame)=>p==='alpha'?!k.groups:k.groups?.includes(group)??true;
    let left=a,right=b;
    if(!enabled(a) || !enabled(b)){
      const before=m.keys.findLast(k=>k.t<=t && enabled(k));
      const after=m.keys.find(k=>k.t>=t && enabled(k));
      if(!before || !after || before===after)return (before??after??restKey)[p];
      left=before;right=after;
    }
    const dt=right.t-left.t;
    return cubic(left[p],right[p],left===a && right===b?u:(t-left.t)/dt,dt,m.ease,left.outgoing?.[p],right.incoming?.[p],left.outWeight?.[p],right.inWeight?.[p]);
  };
  return { t, x: lerp('x'), y: lerp('y'), z: lerp('z'), rx: lerp('rx'), ry: lerp('ry'), rz: lerp('rz'), scale: Math.max(0,lerp('scale')), alpha: Math.max(0,Math.min(1,lerp('alpha'))) };
}
type Pose = { pos: Vec3; rot: Vec3; scale: Vec3 };
export function motionPose({pos,rot,scale}: Pose, k: MotionKey): Pose {
  return {pos:[pos[0]+k.x,pos[1]+k.y,pos[2]+k.z], rot:[rot[0]+k.rx,rot[1]+k.ry,rot[2]+k.rz],
    scale:[scale[0]*k.scale,scale[1]*k.scale,scale[2]*k.scale]};
}

const validWeight=(w:number)=>Number.isFinite(w) && w>0 && w<=1;
function bezier(a:number,b:number,c:number,d:number,t:number){
  const s=1-t;
  return s*s*s*a+3*s*s*t*b+3*s*t*t*c+t*t*t*d;
}
// Weights are fractions of this segment's duration. Invert the time coordinate first.
function cubic(a:number,b:number,u:number,span:number,ease:Motion['ease'],out?:number,into?:number,w1=1/3,w2=1/3) {
  const d=ease==='linear' ? (b-a)/span : 0;
  if(u<=0)return a;
  if(u>=1)return b;
  if(w1===1/3 && w2===1/3)return a+(b-a)*u*u*(3-2*u)+span*u*(1-u)*((1-u)*(out??d)-u*(into??d));
  let low=0,high=1;
  for(let i=0;i<28;i++){
    const mid=(low+high)/2;
    if(bezier(0,w1,1-w2,1,mid)<u)low=mid;else high=mid;
  }
  return bezier(a,a+span*w1*(out??d),b-span*w2*(into??d),b,(low+high)/2);
}
export function scalarAt(keys:ScalarKey[],t:number,ease:Motion['ease']){
  const i=keys.findIndex(k=>k.t>=t);
  if(i<1)return (i<0?keys.at(-1)!:keys[0]!).value;
  const a=keys[i-1]!,b=keys[i]!;
  return cubic(a.value,b.value,(t-a.t)/(b.t-a.t),b.t-a.t,ease,a.outgoing,b.incoming,a.outWeight,b.inWeight);
}
export function sampleProperties(m:Motion,t:number){
  const values:Partial<Record<PropertyPath,number>>={};
  for(const path of Object.keys(m.properties??{}) as PropertyPath[]){
    const [,min,max]=propertySpec(path);
    if(!m.properties![path]?.length)continue;
    values[path]=Math.min(max,Math.max(min,scalarAt(m.properties![path]!,t,m.ease)));
  }
  return values;
}

export interface CameraCut { time:number; camera:string; blend?:number }
export function cameraCuts(value:unknown):CameraCut[]{
  if(!Array.isArray(value))return [];
  return value.filter(c=>c && Number.isFinite(c.time) && c.time>=0 && typeof c.camera==='string').map(({time,camera})=>({time,camera})).sort((a,b)=>a.time-b.time);
}
export function cameraAt(cuts:CameraCut[],time:number){
  return cuts.findLast(c=>c.time<=time+1e-7)?.camera;
}

export type SequenceClip={id:string;start:number;length:number;offset:number;speed:number;loop:boolean} & (
  {kind:'audio';guid:string;volume:number;lane?:number;entity?:string;mix?:'add'|'crossfade'} | {kind:'skeleton';entity:string;clip:string}
);
export function validSequenceClip(c:SequenceClip){
  return !!c && typeof c.id==='string' && !!c.id && [c.start,c.length,c.offset,c.speed].every(Number.isFinite)
    && c.start>=0 && c.length>0 && c.offset>=0 && c.speed>0 && c.speed<=8 && typeof c.loop==='boolean'
    && (c.kind==='audio'?(c.entity===undefined || (typeof c.entity==='string' && !!c.entity)) &&
      (c.mix===undefined || c.mix==='add' || c.mix==='crossfade') && (c.lane===undefined || (Number.isInteger(c.lane) && c.lane>=1)) && typeof c.guid==='string' && !!c.guid && Number.isFinite(c.volume) && c.volume>=0 && c.volume<=1:
      c.kind==='skeleton' && typeof c.entity==='string' && typeof c.clip==='string' && !!c.clip);
}
export function sequenceClips(raw:unknown):SequenceClip[]{
  return Array.isArray(raw)?raw.filter(validSequenceClip):[];
}
export function overlap(a:SequenceClip,b:SequenceClip){
  if(a===b)return;
  if(a.kind==='audio'?b.kind!=='audio'||a.entity!==b.entity||(a.lane??1)!==(b.lane??1):b.kind!=='skeleton'||a.entity!==b.entity)return;
  const start=Math.max(a.start,b.start),end=Math.min(a.start+a.length,b.start+b.length);
  if(end>start)return {start,length:end-start};
}
// Sequential handoffs. A shorter insert also fades back to the underlying clip.
export function sectionWeights(active:SequenceClip[],time:number){
  const weights=new Map<string,number>();
  const sorted=active.slice().sort((a,b)=>a.start-b.start);
  for(const c of sorted){
    // The incoming section controls its handoff. Existing documents used crossfades.
    if(c.kind==='audio' && c.mix==='add'){weights.set(c.id,1);continue;}
    let w=1;
    for(const old of sorted){
      if(old===c)break;
      const region=overlap(old,c);
      if(!region)continue;
      let u=Math.max(0,Math.min(1,(time-region.start)/region.length));
      if(c.start+c.length<old.start+old.length)u=1-Math.abs(2*u-1);
      w=Math.min(w,u*u*(3-2*u));
    }
    for(const old of sorted){
      if(old===c)break;
      if(overlap(old,c))weights.set(old.id,weights.get(old.id)!*(1-w));
    }
    weights.set(c.id,w);
  }
  return weights;
}
