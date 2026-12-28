import * as T from 'three/webgpu';
import { mix, dot, screenUV, screenCoordinate, uniform, vec3, vec4, renderOutput, smoothstep, sin, fract, vec2 } from 'three/tsl';
import { defaultsOf, getComponentDef } from '@aige/core';

import type { MaterialHandle } from './materials';

interface Settings {
  overlayColor:string;overlayOpacity:number;overlayOnly:boolean;
  temperature:number; tint:number; gamma:number; lift:number; gain:[number,number,number];
  shadows:string; midtones:string; highlights:string;
  tone:string; slope:number; toe:number; shoulder:number; black:number; white:number;
  material:string|null; materialWeight:number;
  enabled: boolean; unbound: boolean; priority: number; radius: number; weight: number;
  exposure: number; saturation: number; contrast: number; vignette: number;
}
export function volumeSettings(raw: unknown): Settings {
  return { ...defaultsOf(getComponentDef('PostProcessVolume')!), ...raw as object } as unknown as Settings;
}
export const halfSize = 5;
export type Volume = { node: T.Object3D; settings: Settings; material?: MaterialHandle };

type Pixel = ReturnType<typeof vec4>;
const luma = (rgb: Pixel['rgb']) => dot(rgb,vec3(.2126,.7152,.0722));

class ScreenMaterial {
  low = uniform(new T.Color());
  high = uniform(new T.Color());
  params = uniform(new T.Vector4());
  effect = '';
  before = false;
  apply(rgb: Pixel['rgb']) {
    const u = this.params;
    const base = this.effect === '正片叠底' ? rgb.mul(this.high)
      : this.effect === '反相' ? rgb.clamp().oneMinus()
      : this.effect === '色阶分层' ? rgb.mul(u.y).round().div(u.y)
      : mix(this.low,this.high,luma(rgb).clamp());
    const noise = fract(sin(dot(screenCoordinate.xy,vec2(12.9898,78.233))).mul(43758.5453)).sub(.5);
    const scan = sin(screenCoordinate.y.mul(Math.PI)).mul(.5).add(.5);
    return mix(rgb,base.mul(scan.mul(u.z).oneMinus()).add(noise.mul(u.w)).max(0),u.x);
  }
}

export class ColorGrade {
  // Premultiplied linear RGB and coverage, resolved in volume priority order.
  readonly overlay=uniform(new T.Vector4());
  private balance = uniform(new T.Vector4());
  private gain = uniform(new T.Vector3());
  private shadows = uniform(new T.Color());
  private midtones = uniform(new T.Color());
  private highlights = uniform(new T.Color());
  private curve = uniform(new T.Vector4());
  private modes = uniform(new T.Vector3());
  private layers: ScreenMaterial[] = [];
  key = '';
  readonly params = uniform(new T.Vector4(1,1,1,0));
  private position = new T.Vector3();
  private delta = new T.Vector3();

  update(volumes: Map<string,Volume>, camera: T.Camera) {
    this.key = '';
    const overlay=this.overlay.value.set(0,0,0,0);
    if (!volumes.size) return false;
    let count = 0;
    const balance = this.balance.value.set(0,0,1,0);
    const gain = this.gain.value.set(1,1,1);
    const curve = this.curve.value.set(1.2,1.8,0,4);
    const modes = this.modes.value.set(0,0,0);
    const color = new T.Color();
    const tmp = new T.Vector3();
    const rgba=new T.Vector4();
    const zones = [this.shadows,this.midtones,this.highlights];
    for (const zone of zones) zone.value.set(0xffffff);
    camera.getWorldPosition(this.position);
    let ev = 0, sat = 1, contrast = 1, vignette = 0;
    for (const {node, settings: s, material} of [...volumes.values()].sort((a,b) => a.settings.priority-b.settings.priority)) {
      let ancestor: T.Object3D | null = node;
      while (ancestor?.visible) ancestor = ancestor.parent;
      if (!s.enabled || ancestor) continue;
      let w = s.weight;
      if (!s.unbound) {
        node.updateWorldMatrix(true,false);
        if (!node.matrixWorld.determinant()) continue;
        const p = node.worldToLocal(this.delta.copy(this.position));
        // Convert the closest point on the oriented box back to metres.
        p.clampScalar(-halfSize,halfSize).applyMatrix4(node.matrixWorld);
        const d = p.distanceTo(this.position);
        if (d > 1e-6) w *= s.radius ? Math.max(0,1-d/s.radius) : 0;
      }
      const opacity=Math.max(0,Math.min(1,s.overlayOpacity*w));
      if(opacity>0){
        color.set(s.overlayColor);
        overlay.lerp(rgba.set(color.r,color.g,color.b,1),opacity);
      }
      // Presets inherit untouched parameters while remaining full PostProcessVolume objects.
      if(!s.overlayOnly || s.temperature!==0)balance.x += (s.temperature-balance.x)*w;
      if(!s.overlayOnly || s.tint!==0)balance.y += (s.tint-balance.y)*w;
      if(!s.overlayOnly || s.gamma!==1)balance.z += (s.gamma-balance.z)*w;
      if(!s.overlayOnly || s.lift!==0)balance.w += (s.lift-balance.w)*w;
      if(!s.overlayOnly || s.gain.some(n=>n!==1))gain.lerp(tmp.fromArray(s.gain),w);
      if(!s.overlayOnly || s.shadows!=='#ffffff')this.shadows.value.lerp(color.set(s.shadows),w);
      if(!s.overlayOnly || s.midtones!=='#ffffff')this.midtones.value.lerp(color.set(s.midtones),w);
      if(!s.overlayOnly || s.highlights!=='#ffffff')this.highlights.value.lerp(color.set(s.highlights),w);
      if(!s.overlayOnly || s.tone!=='ACES')modes.lerp(tmp.set(+(s.tone==='自定义'),+(s.tone==='Reinhard'),+(s.tone==='线性')),w);
      if (s.tone==='自定义') {
        curve.x += (s.slope*s.toe-curve.x)*w;
        curve.y += (s.slope*s.shoulder-curve.y)*w;
        curve.z += (s.black-curve.z)*w;
        curve.w += (s.white-curve.w)*w;
      }
      const f = material?.doc.features.postProcess;
      if (material?.doc.parent==='post' && f?.enabled) {
        const layer = this.layers[count] ??= new ScreenMaterial();
        layer.low.value.set(String(f.low));
        layer.high.value.set(String(f.high));
        layer.params.value.set(w*s.materialWeight*Number(f.intensity),Math.max(1,Math.round(Number(f.levels))-1),Number(f.lines),Number(f.grain));
        layer.effect = String(f.effect);
        layer.before = f.stage==='映射前';
        this.key += '|'+layer.effect+layer.before;
        count++;
      }
      if(!s.overlayOnly || s.exposure!==0)ev += (s.exposure-ev)*w;
      if(!s.overlayOnly || s.saturation!==1)sat += (s.saturation-sat)*w;
      if(!s.overlayOnly || s.contrast!==1)contrast += (s.contrast-contrast)*w;
      if(!s.overlayOnly || s.vignette!==0)vignette += (s.vignette-vignette)*w;
    }
    this.layers.length = count;
    this.params.value.set(2**ev,sat,contrast,vignette);
    return true;
  }

  apply(color: ReturnType<typeof vec4>) {
    const u = this.params;
    const b = this.balance;
    const white = vec3(b.x.mul(.45).add(1),b.y.mul(-.4).add(1),b.x.mul(-.45).add(1));
    const rgb = color.rgb.mul(u.x).mul(white).mul(this.gain).max(0);
    const light = luma(rgb);
    const zone = mix(mix(this.shadows,this.midtones,smoothstep(.01,.22,light)),this.highlights,smoothstep(.22,1,light));
    const graded = mix(vec3(light),rgb,u.y).sub(.18).mul(u.z).add(.18).add(b.w).max(0).pow(b.z.reciprocal()).mul(zone);
    const offset = screenUV.sub(.5);
    const fade = dot(offset,offset).mul(2).pow(2).mul(u.w).oneMinus();
    let result = graded.mul(fade);
    for (const layer of this.layers) if (layer.before) result = layer.apply(result);
    return vec4(result,color.a);
  }

  // Resolve tone mapping once in linear space, then encode for the display.
  output(color: Pixel) {
    const rgb = color.rgb.max(0);
    const aces = renderOutput(color,T.ACESFilmicToneMapping,T.LinearSRGBColorSpace).rgb;
    const c = this.curve, m = this.modes;
    const x = rgb.sub(c.z).div(c.w.sub(c.z)).clamp();
    const a = x.pow(c.x);
    const film = a.div(a.add(x.oneMinus().pow(c.y).mul(.18)).max(.000001));
    let result = aces.mul(m.x.add(m.y).add(m.z).oneMinus())
      .add(film.mul(m.x)).add(rgb.div(rgb.add(1)).mul(m.y)).add(rgb.clamp().mul(m.z));
    for (const layer of this.layers) if (!layer.before) result = layer.apply(result);
    result=result.mul(this.overlay.w.oneMinus()).add(this.overlay.xyz);
    return renderOutput(vec4(result,color.a),T.NoToneMapping,T.SRGBColorSpace);
  }
}
