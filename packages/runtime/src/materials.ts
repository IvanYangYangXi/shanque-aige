// 材质构建：把 aige.material/1 转成 three 的节点材质（TSL）。
// 着色器结构只由“着色方式 + 开了哪些贴图槽 + 透明模式 + 双面 + 启用了哪些特性”决定（structureKey）；
// 其他数值都是 uniform，改数值只更新 uniform，不会重新编译着色器。
import * as THREE from 'three/webgpu';
import {
  clamp, cos, dot, float, fract, mix, normalMap, normalViewGeometry, positionViewDirection, pow, screenCoordinate, sin, texture, time, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { materialParents } from './material-parents';
import { bindMaterialPasses, type MaterialPass } from './material-passes';
import { faceDirection, normalLocal, positionLocal } from 'three/tsl';
import { isParentFeature, parentForSlot, MATERIAL_PARENTS, normalizeMaterial, TEXTURE_SLOTS, tierRuleFor, type MaterialDoc, type QualityTier, type TextureSlot } from '@aige/core';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Node = any;

export interface FeatureContext {
  /**
   * 视空间的几何法线（插值后的顶点法线，不含法线贴图，背面已翻转）。
   * 注意：three r187 里在 emissiveNode 中读取 normalView 拿不到经过法线贴图的正确法线（材质带法线贴图时菲涅尔会整片饱和），
   * 所以特性统一用几何法线；这也是游戏里边缘光的常见做法（不会被法线细节打碎）。
   */
  normal: Node;
  /** 指向相机的视线方向 */
  viewDir: Node;
  /** 经过 UV 映射的贴图坐标 */
  uv: Node;
  time: Node;
}

export interface FeatureOutput {
  passes?: (base: THREE.NodeMaterial) => MaterialPass[];
  /** 叠加到自发光（unlit 叠加到颜色） */
  emissive?: Node;
  /** 乘到不透明度上 */
  opacity?: Node;
}

/** 材质特性的着色器实现。和 @aige/core 的 defineMaterialFeature 同名配对；项目和玩法模块可以注册自己的特性。 */
export interface MaterialFeatureImpl {
  name: string;
  /** 参与着色器结构的参数（改了要重新编译），例如开关类参数 */
  structureKeys?: string[];
  createUniforms(params: Record<string, unknown>): Record<string, Node>;
  updateUniforms(u: Record<string, Node>, params: Record<string, unknown>): void;
  build(ctx: FeatureContext, u: Record<string, Node>, params: Record<string, unknown>): FeatureOutput;
}

const impls = new Map<string, MaterialFeatureImpl>();
export function registerMaterialFeatureImpl(impl: MaterialFeatureImpl): void { impls.set(impl.name, impl); }

registerMaterialFeatureImpl({
  name: 'outline',
  structureKeys:['phase','order','slot'],
  createUniforms: p=>({color:uniform(new THREE.Color(String(p.color))),width:uniform(Number(p.width))}),
  updateUniforms(u,p) { u.color.value.set(p.color); u.width.value=p.width; },
  build: (_,u,p)=>({
    passes(base) {
      const shell=new THREE.MeshBasicNodeMaterial({side:THREE.BackSide,depthTest:true,depthWrite:true});
      shell.name='AIGE Outline';
      shell.positionNode=positionLocal.add(normalLocal.normalize().mul(u.width));
      shell.colorNode=vec4(u.color,1);
      shell.maskNode=base.maskNode;
      shell.alphaTestNode=base.alphaTestNode;
      shell.opacityNode=base.opacityNode;
      shell.toneMapped=false;
      return [{id:'outline',material:shell,order:Number(p.order),phase:p.phase==='before'?'before':'after',
        slots:Number(p.slot)<0 ? undefined : [Math.trunc(Number(p.slot))],
        accepts:(o,g,m)=>u.width.value>0 && !m.transparent && !!(o as THREE.Mesh).isMesh && g.hasAttribute('normal')}];
    },
  }),
});

registerMaterialFeatureImpl({
  name: 'rim',
  structureKeys: ['flash'],
  createUniforms: (p) => ({ color: uniform(new THREE.Color(p.color as string)), intensity: uniform(p.intensity as number), power: uniform(p.power as number), flashSpeed: uniform(p.flashSpeed as number), flashMin: uniform(p.flashMin as number) }),
  updateUniforms: (u, p) => {
    u.color.value.set(p.color as string);
    u.intensity.value = p.intensity; u.power.value = p.power; u.flashSpeed.value = p.flashSpeed; u.flashMin.value = p.flashMin;
  },
  build: (ctx, u, p) => {
    const ndv = clamp(dot(ctx.normal, ctx.viewDir), 0, 1);
    let rim = pow(float(1).sub(ndv), u.power).mul(u.intensity);
    if (p.flash) {
      const pulse = sin(ctx.time.mul(u.flashSpeed).mul(Math.PI * 2)).mul(0.5).add(0.5);
      rim = rim.mul(mix(u.flashMin, float(1), pulse));
    }
    return { emissive: vec3(u.color).mul(rim) };
  },
});

export interface TextureProvider {
  /** 返回贴图（异步加载时先返回占位贴图，加载完成后替换 value） */
  texture(guid: string, srgb: boolean): Promise<THREE.Texture>;
}

/**
 * 贴图加载前的占位贴图。采样参数（平铺、过滤、各向异性）必须和正式贴图一致：
 * WebGPU 的采样器按第一次编译时的贴图创建，之后只替换贴图值不会更新采样器（否则平铺会变成夹边）。
 */
const SAMPLER = { wrap: THREE.RepeatWrapping, mag: THREE.LinearFilter, min: THREE.LinearMipmapLinearFilter, anisotropy: 4 } as const;
function placeholder(rgba: number[]) {
  const t = new THREE.DataTexture(new Uint8Array(rgba), 1, 1);
  t.wrapS = t.wrapT = SAMPLER.wrap;
  t.magFilter = SAMPLER.mag;
  t.minFilter = SAMPLER.min;
  t.anisotropy = SAMPLER.anisotropy;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}
const WHITE = placeholder([255, 255, 255, 255]);
const FLAT_NORMAL = placeholder([128, 128, 255, 255]);
const sameSampler = (t: THREE.Texture) => t.wrapS === SAMPLER.wrap && t.wrapT === SAMPLER.wrap && t.magFilter === SAMPLER.mag && t.minFilter === SAMPLER.min && t.anisotropy === SAMPLER.anisotropy;

// WebGPU/TSL compile-time switches. Disabled features add no shader nodes or uniforms.
export function gameplayDefines(d: MaterialDoc): Record<string,1> {
  const flags: Record<string,1> = {};
  for(const [name,v] of Object.entries(d.features)) {
    if(!isParentFeature(name) && v.enabled) flags['AIGE_USE_'+name]=1;
  }
  return flags;
}

function structureKey(d: MaterialDoc): string {
  const slots = (Object.keys(TEXTURE_SLOTS) as TextureSlot[]).filter((s) => d.textures[s] && (!parentForSlot(s) || parentForSlot(s)===MATERIAL_PARENTS[d.parent]));
  const feats = Object.entries(d.features).filter(([, v]) => v.enabled).map(([k, v]) => k + '(' + (impls.get(k)?.structureKeys ?? []).map((s) => String(v[s])).join(',') + ')');
  return [d.parent, materialParents[d.parent].structureKey?.(d) ?? '', d.shading, slots.join('+'), d.alpha.mode, d.doubleSided ? '2s' : '1s', feats.join('+')].join('|');
}

// ---------------- 档位降级（docs/04 第 7.2 节） ----------------
let materialTier: QualityTier = 'T2';
/** 当前档位（AssetLibrary.setTier 设置）；材质加载时按档位去掉特性，生成对应的着色器变体 */
export function setMaterialTier(t: QualityTier): void { materialTier = t; }
export function getMaterialTier(): QualityTier { return materialTier; }

/** 按档位去掉材质功能：rule.drop 里的特性名（例如 clearcoat、sheen）关掉，同名贴图槽清空。材质文件不变，只影响运行时 */
export function degradeForTier(d: MaterialDoc, tier: QualityTier = materialTier): MaterialDoc {
  const rule = tierRuleFor(tier, d.tiers);
  const dropF = Object.keys(d.features).filter((k) => rule.drop.includes(k) && d.features[k]?.enabled);
  const dropT = (Object.keys(d.textures) as TextureSlot[]).filter((k) => rule.drop.includes(k) && d.textures[k]);
  if (!dropF.length && !dropT.length) return d;
  const out: MaterialDoc = { ...d, features: { ...d.features }, textures: { ...d.textures } };
  for (const k of dropF) out.features[k] = { ...out.features[k]!, enabled: false };
  for (const k of dropT) delete out.textures[k];
  return out;
}

/** 一个材质资产对应一个 MaterialHandle；所有用到它的网格共享同一个 three 材质对象。 */
export class MaterialHandle {
  material: THREE.MeshStandardNodeMaterial | THREE.MeshBasicNodeMaterial;
  /** 当前显示的数据（预览时是预览值） */
  doc: MaterialDoc;
  /** 最后一次从文件加载的数据（预览结束后恢复成它） */
  saved: MaterialDoc;
  private key = '';
  private u: Record<string, Node> = {};
  private texNodes = new Map<TextureSlot, Node>();
  private featU = new Map<string, Record<string, Node>>();
  /** 着色方式变了需要换材质对象时调用 */
  onReplaced: (() => void) | null = null;

  constructor(private textures: TextureProvider, raw?: unknown) {
    this.doc = normalizeMaterial(raw ?? {}).doc;
    this.saved = this.doc;
    this.material = this.build();
  }

  /**
   * 应用新的材质数据：结构没变只更新 uniform（不重新编译）；结构变了换一个新的材质对象并通知引用方重新挂上。
   * 注意：不能在已经编译过的材质对象上替换节点图，WebGPU 的渲染对象会沿用旧的顶点属性布局（例如原来没用到 UV），导致采样错误。
   */
  update(raw: unknown): void {
    this.saved = normalizeMaterial(raw).doc;
    this.apply(this.saved);
  }

  /** 实时预览（例如拖动颜色选择器时）：只改显示，不改 saved */
  preview(raw: unknown): void { this.apply(normalizeMaterial(raw).doc); }

  revertPreview(): void { if (this.doc !== this.saved) this.apply(this.saved); }

  /** 档位变了：按新档位重新生成着色器变体 */
  reapply(): void { this.key = ''; this.apply(this.doc); }

  private apply(next: MaterialDoc): void {
    next = degradeForTier(next);
    this.doc = next;
    if (structureKey(next) === this.key) { this.updateUniforms(); this.bindTextures(); return; }
    const old = this.material;
    this.material = this.build();
    this.onReplaced?.();
    old.dispose();
  }

  private build(): THREE.MeshStandardNodeMaterial | THREE.MeshBasicNodeMaterial {
    const d = this.doc;
    const p = d.params;
    const m = d.shading === 'unlit' ? new THREE.MeshBasicNodeMaterial() : new THREE.MeshStandardNodeMaterial();
    this.key = structureKey(d);
    const u: Record<string, Node> = (this.u = {
      baseColor: uniform(new THREE.Color(p.baseColor)), metallic: uniform(p.metallic), roughness: uniform(p.roughness),
      emissive: uniform(new THREE.Color(p.emissive)), emissiveStrength: uniform(p.emissiveStrength), opacity: uniform(p.opacity),
      normalScale: uniform(p.normalScale), aoStrength: uniform(p.aoStrength), cutoff: uniform(d.alpha.cutoff),
      tiling: uniform(new THREE.Vector2(...d.mapping.tiling)), offset: uniform(new THREE.Vector2(...d.mapping.offset)), rotation: uniform((d.mapping.rotation * Math.PI) / 180),
    });
    // UV 映射：绕 (0.5, 0.5) 旋转 → 平铺 → 偏移（对应 Blender 的 Mapping 节点）
    const p0 = uv().sub(0.5);
    const c = cos(u.rotation), s = sin(u.rotation);
    const uvN = vec2(p0.x.mul(c).sub(p0.y.mul(s)), p0.x.mul(s).add(p0.y.mul(c))).add(0.5).mul(u.tiling).add(u.offset);
    this.texNodes.clear();
    const tex = (slot: TextureSlot, coords: Node = uvN): Node | null => {
      if (!d.textures[slot]) return null;
      // Shared placeholders must not merge independently rebound texture slots.
      const n = texture(slot === 'normal' ? FLAT_NORMAL : WHITE, coords);
      n.mergeable = false;
      this.texNodes.set(slot, n);
      return n;
    };
    const tBase = tex('baseColor'), tNormal = tex('normal'), tOrm = tex('orm'), tRough = tex('roughness'), tMetal = tex('metallic'), tAo = tex('ao'), tEm = tex('emissive');

    const baseRgb = tBase ? vec3(u.baseColor).mul(tBase.rgb) : vec3(u.baseColor);
    let opacity: Node = tBase ? u.opacity.mul(tBase.a) : u.opacity;
    let emissive: Node = vec3(u.emissive).mul(u.emissiveStrength);
    if (tEm) emissive = emissive.mul(tEm.rgb);

    const std = m as THREE.MeshStandardNodeMaterial;
    const nodes = m as unknown as Record<string, Node>;
    if (d.shading === 'pbr') {
      std.roughnessNode = tOrm ? u.roughness.mul(tOrm.g) : tRough ? u.roughness.mul(tRough.r) : u.roughness;
      std.metalnessNode = tOrm ? u.metallic.mul(tOrm.b) : tMetal ? u.metallic.mul(tMetal.r) : u.metallic;
      const ao = tOrm ? tOrm.r : tAo ? tAo.r : null;
      nodes.aoNode = ao ? mix(float(1), ao, u.aoStrength) : null;
      std.normalNode = tNormal ? normalMap(tNormal, vec2(u.normalScale, u.normalScale)) : null;
    }

    const ctx: FeatureContext = { normal: normalViewGeometry.mul(faceDirection), viewDir: positionViewDirection, uv: uvN, time };
    const defines=gameplayDefines(d);
    m.defines={...m.defines,...defines};
    const factories: NonNullable<FeatureOutput['passes']>[]=[];
    this.featU.clear();
    for (const [name, params] of Object.entries(d.features)) {
      if (!defines['AIGE_USE_'+name]) continue;
      const impl = impls.get(name);
      if (!impl) { console.warn('[aige] 材质特性没有着色器实现：' + name); continue; }
      const fu = impl.createUniforms(params);
      this.featU.set(name, fu);
      const out = impl.build(ctx, fu, params);
      if (out.passes) factories.push(out.passes);
      if (out.emissive) emissive = emissive.add(out.emissive);
      if (out.opacity) opacity = opacity.mul(out.opacity);
    }

    if (d.shading === 'pbr') {
      m.colorNode = vec4(baseRgb, 1);
      std.emissiveNode = emissive;
    } else {
      m.colorNode = vec4(baseRgb.add(emissive), 1);
    }

    // 透明模式
    m.transparent = d.alpha.mode === 'blend';
    m.depthWrite = d.alpha.mode !== 'blend';
    m.opacityNode = d.alpha.mode === 'opaque' || d.alpha.mode === 'dither' ? null : opacity;
    m.alphaTestNode = d.alpha.mode === 'mask' ? u.cutoff : null;
    if (d.alpha.mode === 'dither') {
      // 交错梯度噪声（IGN）做屏幕空间抖动：不透明度低于噪声的像素丢弃。不排序、写深度、可投影
      const ign = fract(float(52.9829189).mul(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)))));
      m.maskNode = opacity.greaterThan(ign);
    } else {
      m.maskNode = null;
    }
    m.side = d.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
    const surface=materialParents[d.parent].build?.({base:m,doc:d,tex,baseRgb,tBase,opacity,emissive});
    const feature=MATERIAL_PARENTS[d.parent].feature;
    if(surface) {
      if(feature) this.featU.set(feature,surface.uniforms);
      m.addEventListener('dispose',()=>{ for(const variant of surface.variants) variant.dispose(); });
    }
    if(factories.length) bindMaterialPasses(m,factories.flatMap(create=>create(m)),surface?.variants);
    m.needsUpdate = true;
    this.bindTextures();
    return m;
  }

  private updateUniforms(): void {
    const d = this.doc, p = d.params, u = this.u;
    u.baseColor.value.set(p.baseColor); u.metallic.value = p.metallic; u.roughness.value = p.roughness;
    u.emissive.value.set(p.emissive); u.emissiveStrength.value = p.emissiveStrength; u.opacity.value = p.opacity;
    u.normalScale.value = p.normalScale; u.aoStrength.value = p.aoStrength; u.cutoff.value = d.alpha.cutoff;
    u.tiling.value.set(...d.mapping.tiling); u.offset.value.set(...d.mapping.offset); u.rotation.value = (d.mapping.rotation * Math.PI) / 180;
    for (const [name, fu] of this.featU) {
      if(isParentFeature(name)) {
        const params=d.features[name]!;
        for(const [k,n] of Object.entries(fu)) {
          if (n.value?.isColor) n.value.set(params[k]);
          else n.value=params[k];
        }
      } else impls.get(name)?.updateUniforms(fu, d.features[name]!);
    }
  }

  /** 把贴图槽绑定到实际贴图（异步加载，完成后替换节点的 value，不重新编译） */
  bindTextures(): void {
    for (const [slot, node] of this.texNodes) {
      const guid = this.doc.textures[slot];
      if (!guid) continue;
      const want = guid;
      void this.textures.texture(guid, TEXTURE_SLOTS[slot].srgb).then((t) => {
        if (this.doc.textures[slot] !== want || this.texNodes.get(slot) !== node) return;
        node.value = t;
        if (!sameSampler(t)) this.material.needsUpdate = true; // 采样参数不同才重新编译
      }).catch((e) => console.warn('[aige] 贴图加载失败', guid, e));
    }
  }

  // Only write to the uniforms of an entity-local instance.
  get animationUniforms(){return this.u;}

  usesTexture(guid: string): boolean {
    return Object.values(this.doc.textures).includes(guid);
  }

  dispose(): void { this.material.dispose(); }
}