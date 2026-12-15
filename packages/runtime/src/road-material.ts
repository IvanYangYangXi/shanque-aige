import * as THREE from 'three/webgpu';
import { float, mix, smoothstep, uniform, uv, vec2, vec4 } from 'three/tsl';
import type { ParentContext } from './material-parents';

type Node = any;
// Only road meshes opt into these variants. Ordinary meshes keep the original UV layout.
interface RoadVariants {
  width: number;
  center: THREE.Material;
  edge: THREE.Material;
  junctionEdge: THREE.Material;
}
export const roadVariants = new WeakMap<THREE.Material, RoadVariants>();

// Standard materials keep their authored opacity, cutout and depth settings.
export function edgeSurface(source:THREE.Material, junction:boolean):THREE.Material {
  const road=roadVariants.get(source);
  return road ? (junction ? road.junctionEdge : road.edge) : source;
}
export function buildRoadSurface({base:m,doc:d,tex,baseRgb,tBase,opacity,emissive}:ParentContext) {
  const road=d.features.roadSurface!;
  const r: Record<string,Node> = {};
  for(const [k,v] of Object.entries(road)) {
    if (k !== 'enabled') r[k]=k==='tint' ? uniform(new THREE.Color(String(v))) : uniform(Number(v));
  }
  const path=uv(1), band=uv(2);
  const overlay=tex('roadOverlay',vec2(path.x,path.y.add(r.offset).div(r.repeat)));
  const mask=tex('roadMask');
  const fade=mix(float(1),smoothstep(0,r.fade.max(0.0001),band.x),r.fade.greaterThan(0).select(1,0));
  const weight=fade.mul(r.strength).mul(overlay ? overlay.a : 1);
  const layer=overlay ? overlay.rgb.mul(r.tint) : baseRgb.mul(r.tint);
  const color=mix(baseRgb,layer,weight);
  const center=m.clone();
  center.defines={...m.defines};
  center.colorNode=vec4(d.shading==='pbr' ? color : color.add(emissive),1);
  // The mask bends the ramp, keeping its inner endpoint fully covered.
  const coverage=mix(float(1), (mask ? mask.a : float(1)).mul(tBase ? tBase.a : 1),r.maskStrength);
  const ramp=smoothstep(0,1,band.y);
  const alpha=mix(r.edgeOpacity,float(1),ramp.mul(mix(coverage,float(1),ramp)));
  const edge=center.clone(), junctionEdge=m.clone();
  for(const strip of [edge,junctionEdge]) {
    strip.defines={...m.defines};
    // Only blended road materials opt into the distance-based edge fade.
    strip.alphaTestNode=m.alphaTestNode;
    strip.maskNode=m.maskNode;
    strip.opacityNode=d.alpha.mode==='blend' ? alpha.mul(opacity) : m.opacityNode;
  }
  roadVariants.set(m,{width:Number(road.edgeWidth),center,edge,junctionEdge});
  m.addEventListener('dispose',()=>roadVariants.delete(m));
  return {uniforms:r,variants:[center,edge,junctionEdge]};
}
