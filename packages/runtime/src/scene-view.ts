import {MaterialAnimation} from './material-animation';
import { sceneIcon } from './scene-icons';
import { volumeSettings, type Volume } from './volume';
// 把场景数据（SceneDoc）同步成 three 对象树。编辑器视口和运行时共用。
import * as THREE from 'three/webgpu';
import { type PropertyPath, defaultsOf, getComponentDef, SKY_LOBES, worldSettingsOf, type EntityData, type SceneDoc, type Vec3 } from '@aige/core';
import { slotKeyOf, type AssetLibrary, type ModelTemplate } from './assets';
import { Atmosphere } from './atmosphere';
import { makeWaterSurface } from './water';
import { View2D } from './two-d/view2d';
import { getDefaultWorldSource, makeRegionGizmo, makeRoad, makeJunctionGizmo, makeJunction, type JunctionData, makeSplineGizmo, WorldStreamer, type RegionData, type SplineData, type WorldDataSource } from './world';

interface PrimitiveData { shape: string; size: Vec3; color: string; roughness: number; metallic: number; castShadow: boolean; material?: string | null }
interface ModelData { asset: string | null; material?: string | null; slots?: Record<string, string>; castShadow: boolean }
interface LightData { type: string; color: string; intensity: number; range: number; angle: number; castShadow: boolean }
interface CameraData { fov: number; near: number; far: number; main: boolean }
interface TransformData { pos: Vec3; rot: Vec3; scale: Vec3 }
export interface SkyLightData {
  mode: 'colors' | 'texture';
  /** 每个方向：颜色（up/down/...）、强度（upIntensity...）、方向（upDir = [方位角, 仰角]） */
  [lobe: string]: unknown;
  sharpness: number;
  texture: string | null; rotation: number; intensity: number; background: boolean; backgroundBlur: number;
}

/** 补齐默认值（旧数据里可能缺新加的字段） */
export function skyWithDefaults(raw: unknown): SkyLightData {
  return { ...(defaultsOf(getComponentDef('SkyLight')!) as object), ...(raw as object) } as SkyLightData;
}

/** [方位角, 仰角]（度）→ 单位方向。方位角从北（-Z）顺时针到东（+X） */
export function skyDirVector(dir: [number, number]): THREE.Vector3 {
  const az = dir[0] * DEG, el = dir[1] * DEG;
  return new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
}

/** 单位方向 → [方位角, 仰角]（度） */
export function skyDirAngles(v: THREE.Vector3): [number, number] {
  const el = Math.asin(Math.max(-1, Math.min(1, v.y))) / DEG;
  let az = Math.atan2(v.x, -v.z) / DEG;
  if (az < 0) az += 360;
  return [Math.round(az * 10) / 10, Math.round(el * 10) / 10];
}

export interface SkyLobe { key: string; color: THREE.Color; intensity: number; dir: THREE.Vector3 }

export function skyLobes(s: SkyLightData): SkyLobe[] {
  return SKY_LOBES.map((l) => ({
    key: l.key,
    color: new THREE.Color(s[l.key] as string), // 自动从 sRGB 转成线性
    intensity: Number(s[l.key + 'Intensity'] ?? 1),
    dir: skyDirVector((s[l.key + 'Dir'] as [number, number]) ?? [l.dir[0], l.dir[1]]),
  }));
}

const DEG = Math.PI / 180;

export interface EntityNode {
  id: string;
  node: THREE.Group;
  /** 非 Transform 组件的快照，用来判断是否需要重建挂件 */
  key: string;
  parent: string | null;
  components: Record<string, unknown>;
  /** 模型加载完成后的本地包围盒（物理的 auto 碰撞体用） */
  bounds?: ModelTemplate['bounds'];
}

export interface SceneViewOptions {
  /** 编辑模式：给灯光、天光和相机显示可点选的图标 */
  editor?: boolean;
  assets?: AssetLibrary;
  onError?: (msg: string) => void;
  /** 大场景的地形/植被/导航数据来源；不传时用 setDefaultWorldSource 注册的 */
  worldSource?: WorldDataSource;
  /** 平行光阴影贴图边长（默认 2048）。CPU 软件渲染下 2048² 的阴影 pass 比主画布还贵，编辑器会传 512 */
  shadowMapSize?: number;
}

/**
 * 用 6 个方向生成一张很小的等距柱状环境贴图（64×32，线性浮点）。
 * 每个像素的颜色 = Σ wᵢ·颜色ᵢ·强度ᵢ / Σ wᵢ，wᵢ = ((dot(像素方向, 方向ᵢ) + 1) / 2)^锐度。
 * 方向可以任意摆放（不必是 6 个轴），权重总是正的，所以不会出现黑洞。
 */
export function sixColorEnvironment(s: SkyLightData, w = 64, h = 32): THREE.DataTexture {
  const lobes = skyLobes(s);
  const p = Math.max(1, Number(s.sharpness) || 6);
  const data = new Float32Array(w * h * 4);
  const d = new THREE.Vector3();
  for (let y = 0; y < h; y++) {
    const lat = ((y + 0.5) / h - 0.5) * Math.PI;
    for (let x = 0; x < w; x++) {
      const th = ((x + 0.5) / w - 0.5) * Math.PI * 2;
      d.set(Math.cos(th) * Math.cos(lat), Math.sin(lat), Math.sin(th) * Math.cos(lat));
      let r = 0, g = 0, b = 0, sum = 0;
      for (const l of lobes) {
        const wt = Math.pow((d.dot(l.dir) + 1) / 2, p);
        r += wt * l.color.r * l.intensity; g += wt * l.color.g * l.intensity; b += wt * l.color.b * l.intensity; sum += wt;
      }
      if (sum < 1e-12) { sum = lobes.length; r = g = b = 0; for (const l of lobes) { r += l.color.r * l.intensity; g += l.color.g * l.intensity; b += l.color.b * l.intensity; } }
      const i = (y * w + x) * 4;
      data[i] = r / sum; data[i + 1] = g / sum; data[i + 2] = b / sum; data[i + 3] = 1;
    }
  }
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  t.mapping = THREE.EquirectangularReflectionMapping;
  t.colorSpace = THREE.LinearSRGBColorSpace;
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

export class SceneView {
  readonly scene = new THREE.Scene();
  private atmosphere = new Atmosphere(this.scene);
  readonly root = new THREE.Group();
  private cameraIcons = new Map<string,THREE.Group>();
  private iconPos = new THREE.Vector3();
  updateCameraIcons(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera) {
    for (const icon of this.cameraIcons.values()) {
      icon.visible = this.editorOnlyVisible && icon.getWorldPosition(this.iconPos).distanceToSquared(camera.position) > .25;
      icon.userData.frame.scale.x = camera instanceof THREE.PerspectiveCamera ? camera.aspect : (camera.right-camera.left)/(camera.top-camera.bottom);
    }
  }
  readonly volumes = new Map<string,Volume>();
  readonly nodes = new Map<string, EntityNode>();
  private geoCache = new Map<string, THREE.BufferGeometry>();
  private animatedMaterials=new Map<string,MaterialAnimation>();
  materialGuid(id:string,slot:string){return this.animatedMaterials.get(id)?.guid(slot);}
  materialValues(id:string){return this.animatedMaterials.get(id)?.values()??{};}
  private matCache = new Map<string, THREE.Material>();
  private fallbackLight: THREE.Light | null = null;
  private bgColor = new THREE.Color('#1f232a');
  private skyKey = '';
  private skyTex: THREE.Texture | null = null;
  /** 当前生效的天光实体 */
  private skyId: string | null = null;
  private pending = new Set<Promise<unknown>>();
  /** 编辑器图标（灯光、相机、天光）是否可见 */
  private editorOnlyVisible = true;
  /** 平行光阴影贴图边长：新建灯和 setShadowMapSize 都用它 */
  private shadowMapSizeValue = 2048;
  /** 大场景的流式加载器（普通场景为 null） */
  world: WorldStreamer | null = null;
  /** 2D：精灵、Tilemap、正交相机 */
  readonly twoD: View2D;

  constructor(readonly opts: SceneViewOptions = {}) {
    this.shadowMapSizeValue = Math.max(256, opts.shadowMapSize ?? 2048);
    this.twoD = new View2D({ assets: opts.assets, editor: opts.editor, track: (p) => this.track(p), onError: opts.onError, rebuild: (id) => { const n = this.nodes.get(id); if (n) this.rebuildAttachments(n); } });
    this.root.name = 'aige-root';
    this.scene.add(this.root);
    // 2D 精灵合批：合批网格不在 root 下（不参与点选），每次渲染前更新实例
    this.scene.add(this.twoD.batcher.root);
    this.scene.onBeforeRender = () => { this.twoD.updateBatches(); this.atmosphere.update(); };
    this.scene.background = this.bgColor.clone();
  }

  load(doc: SceneDoc): void {
    for (const id of [...this.nodes.keys()]) this.remove(id);
    this.world?.dispose();
    this.world = worldSettingsOf(doc) ? new WorldStreamer({ scene: this.scene, upsertNode: (e) => this.upsertNode(e), removeNode: (id) => this.removeNode(id), assets: this.opts.assets, onError: this.opts.onError }, doc, this.opts.worldSource ?? getDefaultWorldSource()) : null;
    const bg = doc.settings?.background;
    if (typeof bg === 'string') this.bgColor.set(bg);
    this.skyKey = '-';
    for (const e of doc.entities) this.upsert(e);
    if (this.world) {
      // 初始焦点：主相机实体的位置，没有就取原点
      const cam = doc.entities.find((e) => (e.components.Camera as { main?: boolean } | undefined)?.main);
      const p = (cam?.components.Transform as { pos?: Vec3 } | undefined)?.pos ?? [0, 0, 0];
      this.world.prime(new THREE.Vector3(p[0], p[1], p[2]));
    }
    this.updateEnvironment();
  }

  /** 大场景：每帧按相机（或玩家）位置更新流式加载和 LOD */
  updateStreaming(pos: THREE.Vector3): void { this.world?.update(pos); }

  /** 大场景：场景设置变化（地形图层、植被类型、流式半径） */
  updateWorldSettings(doc: SceneDoc): void { this.world?.updateSettings(doc); }

  /** 等待所有异步加载（模型、天光贴图）结束 */
  async ready(): Promise<void> {
    await this.world?.ready();
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  private track<T>(p: Promise<T>): Promise<T> {
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p)).catch(() => {});
    return p;
  }

  /** 新建或更新一个实体；父实体不存在时先挂在根节点下。 */
  upsert(e: EntityData): void {
    // 大场景：所在区块没加载时不建节点（区块加载时由流式加载器补上）
    if (this.world && !this.world.admit(e)) { this.removeNode(e.id); return; }
    this.upsertNode(e);
  }

  private upsertNode(e: EntityData): void {
    const { Transform, ...rest } = e.components as Record<string, unknown>;
    const key = JSON.stringify(rest);
    let n = this.nodes.get(e.id);
    if (!n) {
      const node = new THREE.Group();
      node.userData.entityId = e.id;
      n = { id: e.id, node, key: '', parent: null, components: rest };
      this.nodes.set(e.id, n);
      this.root.add(node);
      for (const other of this.nodes.values()) if (other.node.userData.wantParent === e.id) this.attach(other.id, e.id);
    }
    n.node.name = e.name;
    n.components = rest;
    // 编辑器里隐藏（大纲的眼睛）；运行时忽略
    n.node.visible = !(this.opts.editor && e.hidden);
    applyTransform(n.node, Transform as TransformData | undefined);
    if (n.key !== key) { n.key = key; this.rebuildAttachments(n); }
    if (n.parent !== e.parent) this.attach(e.id, e.parent);
    this.atmosphere.set(e.id, n);
    this.updateEnvironment();
  }

  remove(id: string): void {
    this.world?.forget(id);
    this.removeNode(id);
  }

  private removeNode(id: string): void {
    const n = this.nodes.get(id);
    if (!n) return;
    for (const child of [...n.node.children]) if (child.userData.entityId && child.userData.entityId !== id) { this.root.add(child); child.userData.wantParent = id; }
    for (const child of n.node.children) { child.userData.disposeRoad?.(); child.userData.disposeSurface?.(); }
    this.atmosphere.set(id);
    n.node.removeFromParent();
    this.cameraIcons.delete(id);
    this.volumes.delete(id);
    this.animatedMaterials.get(id)?.dispose();this.animatedMaterials.delete(id);
    this.nodes.delete(id);
    this.twoD.forget(id);
    this.updateEnvironment();
  }

  /** 资产变化后重建引用这些 GUID 的实体 */
  refreshAssets(guids: string[]): void {
    if (!guids.length) return;
    const metaMats = (n: EntityNode): string[] => {
      const a = (n.components.Model as ModelData | undefined)?.asset;
      return a ? Object.values(this.opts.assets?.resolver.get(a)?.meta.materials ?? {}) : [];
    };
    for (const n of this.nodes.values()) if (guids.some((g) => n.key.includes(g) || metaMats(n).includes(g))) this.rebuildAttachments(n);
    if (guids.some((g) => this.skyKey.includes(g))) { this.skyKey = '-'; this.updateEnvironment(); }
  }

  private attach(id: string, parent: string | null): void {
    const n = this.nodes.get(id);
    if (!n) return;
    const p = parent ? this.nodes.get(parent) : undefined;
    (p ? p.node : this.root).add(n.node);
    n.parent = parent;
    if (parent && !p) n.node.userData.wantParent = parent; else delete n.node.userData.wantParent;
  }

  setTransform(id: string, t: TransformData): void {
    const n = this.nodes.get(id);
    if (n) applyTransform(n.node, t);
  }

  // Numeric tracks change render objects only. Return their previous values for editor previews.
  applyProperties(id:string, values:Partial<Record<PropertyPath,number>>){
    const entry=this.nodes.get(id);
    const old:Partial<Record<PropertyPath,number>>={};
    if(!entry)return old;
    this.animatedMaterials.get(id)?.apply(values,old);
    const volume=this.volumes.get(id)?.settings;
    if(volume)for(const path of Object.keys(values) as PropertyPath[]){
      if(!path.startsWith('PostProcessVolume.'))continue;
      type Parameter=PropertyPath extends infer P ? P extends `PostProcessVolume.${infer K}` ? K : never : never;
      const p=path.slice('PostProcessVolume.'.length) as Parameter;
      if(values[path]!==undefined){old[path]=volume[p];volume[p]=values[path];}
    }
    for(const obj of entry.node.children){
      if(obj instanceof THREE.PerspectiveCamera){
        for(const p of ['fov','near','far'] as const){
          const path=`Camera.${p}` as const;
          if(values[path]===undefined)continue;
          old[path]=obj[p];obj[p]=values[path];
        }
        if(obj.far<=obj.near){old['Camera.far']??=obj.far;obj.far=obj.near+.01;}
        obj.updateProjectionMatrix();
      }
      if(obj instanceof THREE.Light && values['Light.intensity']!==undefined){
        old['Light.intensity']=obj.intensity;obj.intensity=values['Light.intensity'];
      }
      if((obj instanceof THREE.PointLight || obj instanceof THREE.SpotLight) && values['Light.range']!==undefined){
        old['Light.range']=obj.distance;obj.distance=values['Light.range'];
      }
      if(obj instanceof THREE.SpotLight && values['Light.angle']!==undefined){
        old['Light.angle']=obj.angle*2/DEG;obj.angle=values['Light.angle']*DEG/2;
      }
      if(obj instanceof THREE.Mesh && obj.userData.primitive && !(entry.components.Primitive as PrimitiveData)?.material){
        const mat=obj.material as THREE.MeshStandardNodeMaterial;
        if(values['Primitive.roughness']!==undefined){old['Primitive.roughness']=mat.roughness;mat.roughness=values['Primitive.roughness'];}
        if(values['Primitive.metallic']!==undefined){old['Primitive.metallic']=mat.metalness;mat.metalness=values['Primitive.metallic'];}
      }
    }
    return old;
  }

  private rebuildAttachments(n: EntityNode): void {
    const id = n.id;
    for (const c of [...n.node.children]) if (!c.userData.entityId) { c.userData.disposeRoad?.(); c.userData.disposeSurface?.(); c.removeFromParent(); if (c instanceof THREE.Light) c.dispose(); }
    n.bounds = undefined;
    this.twoD.forget(id);
    const comps = n.components;
    if (this.opts.editor && (comps.LocalFog || comps.HeightFog)) {
      const icon = this.makeIcon('sky', id) as THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicNodeMaterial>;
      if (comps.LocalFog) {
        const { radii } = { ...defaultsOf(getComponentDef('LocalFog')!), ...comps.LocalFog as object } as { radii: Vec3 };
        icon.scale.set(...radii).max(new THREE.Vector3(.001, .001, .001)).divideScalar(.3);
        icon.material.transparent = true;
        icon.material.opacity = .35;
        icon.material.depthWrite = false;
      }
      icon.material.fog = false;
      icon.userData.disposeSurface = () => { icon.geometry.dispose(); icon.material.dispose(); };
      n.node.add(icon);
    }
    if (comps.WaterSurface) n.node.add(makeWaterSurface(comps.WaterSurface, id));
    if (comps.Sprite) n.node.add(this.twoD.makeSprite(id, comps.Sprite));
    if (comps.Tilemap) n.node.add(this.twoD.makeTilemap(id, comps.Tilemap));
    if (comps.Camera2D) { n.node.add(this.twoD.makeCamera(id, comps.Camera2D)); if (this.opts.editor) n.node.add(this.makeIcon('camera', id)); }
    this.animatedMaterials.get(id)?.dispose();this.animatedMaterials.delete(id);
    const target=(comps.MaterialTrack as {asset?:string})?.asset;
    const raw=(comps.KeyframeMotion as {clip?:string})?.clip;
    if(target && this.opts.assets){
      const binding=new MaterialAnimation(raw,true,!this.opts.editor);
      binding.bind('共享',this.opts.assets.material(target).material,this.opts.assets,target);
      this.animatedMaterials.set(id,binding);
    }else if(comps.Model || comps.Primitive)this.animatedMaterials.set(id,new MaterialAnimation(raw));
    const prim = comps.Primitive as PrimitiveData | undefined;
    if (prim) n.node.add(this.makePrimitive(prim, id));
    const model = comps.Model as ModelData | undefined;
    if (model) this.attachModel(n, model);
    this.cameraIcons.delete(id);
    this.volumes.delete(id);
    if(this.opts.editor && comps.AudioSource){
      const source=comps.AudioSource as {spatial?:boolean;refDistance?:number};
      n.node.add(sceneIcon(id,'audio',this.editorOnlyVisible,source.spatial===false?0:source.refDistance??3));
    }
    if (comps.PostProcessVolume) {
      const settings = volumeSettings(comps.PostProcessVolume);
      const material = settings.material ? this.opts.assets?.material(settings.material) : undefined;
      if (settings.material && this.opts.assets) void this.track(this.opts.assets.materialReady(settings.material));
      this.volumes.set(id, { node: n.node, settings, material });
      if (this.opts.editor) n.node.add(sceneIcon(id, 'volume', this.editorOnlyVisible, settings.unbound ? 0 : 1));
    }
    const light = comps.Light as LightData | undefined;
    if (light) for (const o of this.makeLight(light, id)) n.node.add(o);
    if (comps.SkyLight && this.opts.editor) n.node.add(this.makeSkyIcon(comps.SkyLight as SkyLightData, id));
    if (comps.Spline) {
      const spline = { ...defaultsOf(getComponentDef('Spline')!), ...(comps.Spline as object) } as unknown as SplineData;
      const road = makeRoad(spline, id, spline.material ? this.opts.assets?.material(spline.material).material : undefined, undefined,
        spline.edgeMaterial ? this.opts.assets?.material(spline.edgeMaterial).material : undefined);
      if (road) n.node.add(road);
      if (this.opts.editor) {
        const g = makeSplineGizmo(spline, id);
        g.userData.editorOnly = true;
        g.visible = this.editorOnlyVisible;
        n.node.add(g);
      }
    }
    if (comps.RoadJunction) {
      const junction = { ...defaultsOf(getComponentDef('RoadJunction')!), ...(comps.RoadJunction as object) } as unknown as JunctionData;
      const mesh = makeJunction(junction,id,junction.material ? this.opts.assets?.material(junction.material).material : undefined,
        junction.edgeMaterial ? this.opts.assets?.material(junction.edgeMaterial).material : undefined);
      if (mesh) n.node.add(mesh);
      if (this.opts.editor) {
        const g=makeJunctionGizmo(junction,id);
        g.userData.editorOnly=true;
        g.visible=this.editorOnlyVisible;
        n.node.add(g);
      }
    }
    if (comps.RegionVolume && this.opts.editor) { const g = makeRegionGizmo({ ...(defaultsOf(getComponentDef('RegionVolume')!) as object), ...(comps.RegionVolume as object) } as RegionData, id); g.userData.editorOnly = true; g.visible = this.editorOnlyVisible; n.node.add(g); }
    const cam = comps.Camera as CameraData | undefined;
    if (cam) {
      const c = new THREE.PerspectiveCamera(cam.fov, 1, cam.near, cam.far);
      c.userData.attachment = 'camera';
      c.userData.main = cam.main;
      n.node.add(c);
      if (this.opts.editor) {
        const icon = sceneIcon(id,'camera',this.editorOnlyVisible,0,cam.fov);
        this.cameraIcons.set(id,icon);
        n.node.add(icon);
      }
    }
  }

  private attachModel(n: EntityNode, m: ModelData): void {
    const id = n.id;
    const ph = this.makePlaceholder(id);
    n.node.add(ph);
    if (!m.asset || !this.opts.assets) return;
    const lib = this.opts.assets;
    const key = n.key;
    void this.track(lib.model(m.asset).then((tpl) => {
      if (this.nodes.get(id) !== n || n.key !== key || ph.parent !== n.node) return;
      ph.removeFromParent();
      const inst = lib.instantiate(tpl);
      inst.userData.attachment = 'model';
      // 材质优先级：实例按槽覆盖 > 实例统一覆盖 > 资源默认材质（meta.materials）> 模型自带
      const assetMats = lib.resolver.get(m.asset!)?.meta.materials ?? {};
      const pick = (orig: THREE.Material): THREE.Material => {
        const key = slotKeyOf(orig) ?? '';
        const g = m.slots?.[key] ?? m.material ?? assetMats[key];
        return this.animatedMaterials.get(id)!.bind(key || '模型',g?lib.material(g).material:orig,lib,g);
      };
      inst.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.userData.pick = id;
        mesh.castShadow = m.castShadow;
        mesh.receiveShadow = true;
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map(pick) : pick(mesh.material);
      });
      n.node.add(inst);
      n.bounds = tpl.bounds;
    }).catch((e) => {
      this.opts.onError?.('模型加载失败（' + m.asset + '）：' + ((e as Error).message ?? e));
    }));
  }

  private makePrimitive(p: PrimitiveData, id: string): THREE.Mesh {
    const [x, y, z] = p.size;
    const r = Math.max(x, 0.001) / 2;
    const gk = p.shape + ':' + p.size.join(',');
    let geo = this.geoCache.get(gk);
    if (!geo) {
      switch (p.shape) {
        case 'sphere': geo = new THREE.SphereGeometry(r, 48, 24); break;
        case 'cylinder': geo = new THREE.CylinderGeometry(r, r, y, 32); break;
        case 'capsule': geo = new THREE.CapsuleGeometry(r, Math.max(y - 2 * r, 0), 8, 16); break;
        case 'cone': geo = new THREE.ConeGeometry(r, y, 32); break;
        case 'plane': geo = new THREE.PlaneGeometry(x, z).rotateX(-Math.PI / 2); break;
        default: geo = new THREE.BoxGeometry(x, y, z);
      }
      this.geoCache.set(gk, geo);
    }
    let mat: THREE.Material;
    if (p.material && this.opts.assets) {
      mat = this.opts.assets.material(p.material).material;
    } else {
      const isolated=this.nodes.get(id)?.components.KeyframeMotion;
      const mk = p.color + ':' + p.roughness + ':' + p.metallic + ':' + p.shape+(isolated?':'+id:'');
      let m = this.matCache.get(mk);
      if (!m) {
        m = new THREE.MeshStandardNodeMaterial({ color: p.color, roughness: p.roughness, metalness: p.metallic, side: p.shape === 'plane' ? THREE.DoubleSide : THREE.FrontSide });
        this.matCache.set(mk, m);
      }
      mat = m;
    }
    mat=this.animatedMaterials.get(id)!.bind('图元',mat,this.opts.assets,p.material??undefined);
    const m = new THREE.Mesh(geo, mat);
    m.userData.primitive=true;
    m.castShadow = p.castShadow;
    m.receiveShadow = true;
    m.userData.pick = id;
    return m;
  }

  private makePlaceholder(id: string): THREE.Object3D {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshBasicNodeMaterial({ color: '#c040c0', wireframe: true }));
    m.userData.pick = id;
    m.userData.placeholder = true;
    return m;
  }

  private makeLight(l: LightData, id: string): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    let light: THREE.Light;
    switch (l.type) {
      case 'directional': {
        const d = new THREE.DirectionalLight(l.color, l.intensity);
        d.target.position.set(0, -10, 0);
        out.push(d.target);
        d.castShadow = l.castShadow;
        d.shadow.mapSize.set(this.shadowMapSizeValue, this.shadowMapSizeValue);
        const cam = d.shadow.camera;
        // 范围和偏移由 fitShadows 每帧按视野设置
        cam.left = cam.bottom = -25; cam.right = cam.top = 25; cam.near = 0.5; cam.far = 80;
        light = d;
        break;
      }
      case 'spot': {
        const s = new THREE.SpotLight(l.color, l.intensity, l.range, (l.angle / 2) * DEG, 0.3, 2);
        s.target.position.set(0, -1, 0);
        out.push(s.target);
        s.castShadow = l.castShadow;
        light = s;
        break;
      }
      case 'ambient': light = new THREE.AmbientLight(l.color, l.intensity); break;
      case 'hemisphere': light = new THREE.HemisphereLight(l.color, '#3b3428', l.intensity); break;
      default: {
        const p = new THREE.PointLight(l.color, l.intensity, l.range, 2);
        p.castShadow = l.castShadow;
        light = p;
      }
    }
    light.userData.attachment = 'light';
    out.unshift(light);
    if (this.opts.editor && l.type !== 'ambient' && l.type !== 'hemisphere') out.push(sceneIcon(id, l.type, this.editorOnlyVisible, l.range, l.angle));
    return out;
  }

  private makeIcon(kind: 'light' | 'camera' | 'sky', id: string): THREE.Object3D {
    const geo = kind === 'camera' ? new THREE.ConeGeometry(0.25, 0.5, 4).rotateX(-Math.PI / 2) : kind === 'sky' ? new THREE.SphereGeometry(0.3, 8, 4) : new THREE.OctahedronGeometry(0.25);
    const m = new THREE.Mesh(geo, new THREE.MeshBasicNodeMaterial({ color: kind === 'camera' ? '#8ecae6' : kind === 'sky' ? '#9ad1ff' : '#ffd166', wireframe: true }));
    m.userData.pick = id;
    m.userData.editorOnly = true;
    m.visible = this.editorOnlyVisible;
    return m;
  }

  /** 天光图标：线框球 + 6 个锥体，各自指向对应方向、用对应颜色。天光的方向和实体旋转无关，所以图标保持世界朝向（见 alignSkyIcons） */
  private makeSkyIcon(raw: SkyLightData, id: string): THREE.Object3D {
    const s = skyWithDefaults(raw);
    const g = new THREE.Group();
    g.userData.skyIcon = true;
    g.add(this.makeIcon('sky', id));
    if (s.mode === 'colors') for (const l of skyLobes(s)) {
      const c = l.color.clone().multiplyScalar(Math.min(l.intensity, 2));
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.28, 10), new THREE.MeshBasicNodeMaterial({ color: c }));
      cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), l.dir);
      cone.position.copy(l.dir).multiplyScalar(0.48);
      cone.userData.pick = id;
      cone.userData.editorOnly = true;
      g.add(cone);
    }
    g.userData.editorOnly = true;
    g.visible = this.editorOnlyVisible;
    return g;
  }

  /** 每帧调用：天光图标抵消实体的旋转，始终按世界方向显示 */
  alignSkyIcons(): void {
    const n = this.skyId ? this.nodes.get(this.skyId) : undefined;
    if (!n) return;
    const inv = n.node.getWorldQuaternion(new THREE.Quaternion()).invert();
    for (const c of n.node.children) if (c.userData.skyIcon) c.quaternion.copy(inv);
  }

  /** 天光：取第一个 SkyLight 生成环境贴图（金属和光滑表面的反射、环境漫反射都来自它）；场景里没有任何灯光和天光时补一盏半球光 */
  private updateEnvironment(): void {
    let sky: SkyLightData | null = null;
    let hasLight = false;
    this.skyId = null;
    for (const n of this.nodes.values()) {
      // 有灯但被主动隐藏时不添加默认补光。环境贴图不在场景树中，需单独检查祖先。
      if (n.components.Light || n.components.SkyLight) hasLight = true;
      if (sky || !n.components.SkyLight) continue;
      let ancestor: THREE.Object3D | null = n.node;
      while (ancestor?.visible) ancestor = ancestor.parent;
      if (ancestor) continue;
      sky = skyWithDefaults(n.components.SkyLight);
      this.skyId = n.id;
    }
    const key = sky ? JSON.stringify(sky) : '';
    if (key !== this.skyKey) {
      this.skyKey = key;
      this.applySky(sky);
    }
    const needFallback = !hasLight;
    if (needFallback && !this.fallbackLight) {
      this.fallbackLight = new THREE.HemisphereLight('#ffffff', '#444444', 1.5);
      this.scene.add(this.fallbackLight);
    } else if (!needFallback && this.fallbackLight) {
      this.fallbackLight.removeFromParent();
      this.fallbackLight = null;
    }
  }

  private applySky(sky: SkyLightData | null): void {
    const s = this.scene;
    const setTex = (t: THREE.Texture | null) => {
      if (this.skyTex && this.skyTex !== t && (this.skyTex as THREE.DataTexture).isDataTexture) this.skyTex.dispose();
      this.skyTex = t;
      s.environment = t;
      const showBg = !!(t && sky?.background);
      s.background = showBg ? t : this.bgColor.clone();
      if (sky) {
        // 方向只在贴图模式下有意义：颜色模式的每个方向已经单独指定
        const rot = sky.mode === 'texture' ? (Number(sky.rotation) || 0) * DEG : 0;
        s.environmentRotation.set(0, rot, 0);
        s.backgroundRotation.set(0, rot, 0);
        s.environmentIntensity = sky.intensity;
        s.backgroundIntensity = showBg ? sky.intensity : 1;
        s.backgroundBlurriness = showBg ? sky.backgroundBlur : 0;
      }
    };
    if (!sky) { setTex(null); return; }
    if (sky.mode === 'texture') {
      if (!sky.texture || !this.opts.assets) { setTex(null); return; }
      const want = this.skyKey;
      void this.track(this.opts.assets.environment(sky.texture).then((t) => { if (this.skyKey === want) setTex(t); })
        .catch((e) => this.opts.onError?.('天光贴图加载失败：' + ((e as Error).message ?? e))));
      return;
    }
    setTex(sixColorEnvironment(sky));
  }

  setEditorOnlyVisible(v: boolean): void {
    this.editorOnlyVisible = v;
    this.root.traverse((o) => { if (o.userData.editorOnly) o.visible = v; });
  }

  /** 主相机（Camera.main = true 的第一个） */
  mainCamera(): THREE.PerspectiveCamera | null {
    let found: THREE.PerspectiveCamera | null = null;
    this.root.traverse((o) => { if (!found && o.userData.attachment === 'camera' && o.userData.main) found = o as THREE.PerspectiveCamera; });
    return found;
  }

  /** 当前阴影贴图边长（诊断用） */
  get shadowMapSize(): number { return this.shadowMapSizeValue; }

  /** 改阴影贴图边长：已有灯立即换掉旧贴图，之后新建的灯用新值（编辑器按渲染后端调整） */
  setShadowMapSize(size: number): void {
    const n = Math.max(256, Math.round(size));
    if (n === this.shadowMapSizeValue) return;
    this.shadowMapSizeValue = n;
    this.root.traverse((o) => {
      const l = o as THREE.DirectionalLight;
      if (!l.isDirectionalLight) return;
      l.shadow.mapSize.set(n, n);
      l.shadow.map?.dispose();
      l.shadow.map = null;
    });
  }

  /** Pixel distance to the displayed wire, clipped at the camera near plane. */
  pickIcon(camera: THREE.Camera, width: number, height: number, x: number, y: number) {
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    const matrix = new THREE.Matrix4();
    const near = -(camera as THREE.PerspectiveCamera).near;
    let best = 6*6, id: string | null = null;
    this.root.traverseVisible(o => {
      if (!o.userData.iconLine) return;
      const positions = (o as THREE.LineSegments).geometry.getAttribute('position');
      matrix.multiplyMatrices(camera.matrixWorldInverse,o.matrixWorld);
      for (let i=0;i<positions.count;i+=2) {
        a.fromBufferAttribute(positions,i).applyMatrix4(matrix);
        b.fromBufferAttribute(positions,i+1).applyMatrix4(matrix);
        if (a.z>near && b.z>near) continue;
        if (a.z>near) a.lerp(b,(near-a.z)/(b.z-a.z));
        if (b.z>near) b.lerp(a,(near-b.z)/(a.z-b.z));
        a.applyMatrix4(camera.projectionMatrix);
        b.applyMatrix4(camera.projectionMatrix);
        if (a.z>1 && b.z>1) continue;
        const dx=(b.x-a.x)*width/2, dy=(a.y-b.y)*height/2;
        const px=x-(a.x+1)*width/2, py=y-(1-a.y)*height/2;
        const t=THREE.MathUtils.clamp((px*dx+py*dy)/(dx*dx+dy*dy || 1),0,1);
        const d=(px-dx*t)**2+(py-dy*t)**2;
        if (d<best) { best=d; id=o.userData.iconLine; }
      }
    });
    return id;
  }

  /** 可以点选的对象：自己和所有上级都可见 */
  pickables(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    this.root.traverseVisible((o) => { if (o.userData.pick) out.push(o); });
    return out;
  }

  /**
   * 让平行光阴影覆盖当前视野（每帧调用）：阴影范围随相机距离缩放，越近越清晰；
   * 中心按阴影贴图像素对齐，移动相机时阴影边缘不闪烁；偏移量按像素大小换算成世界单位，阴影不会脱离物体。
   */
  fitShadows(camera: THREE.Camera, focus: THREE.Vector3, maxHalf = 80): void {
    // 运行时的主相机是实体节点的子节点，camera.position 是**本地**坐标（常常是 0,0,0），
    // 而 focus 是 play.ts 用 getWorldPosition/getWorldDirection 算出的世界坐标。用本地坐标算距离会
    // 把 half 压到下限 4m：只有贴着焦点的小物体有阴影，十米外的物体整片没阴影（点「运行」后阴影明显异常）。
    camera.updateWorldMatrix(true, false);
    const dist = camera.getWorldPosition(new THREE.Vector3()).distanceTo(focus);
    const half = THREE.MathUtils.clamp(dist * 0.9, 4, Math.max(4, maxHalf));
    this.root.traverseVisible((o) => {
      const l = o as THREE.DirectionalLight;
      if (!l.isDirectionalLight || !l.castShadow || !l.parent) return;
      const node = l.parent;
      node.updateWorldMatrix(true, false);
      // 光的方向由实体旋转决定：实体本地的 -Y
      const dir = new THREE.Vector3(0, -1, 0).transformDirection(node.matrixWorld).normalize();
      const size = l.shadow.mapSize.x;
      const texel = (2 * half) / size;
      // 在光空间里把中心对齐到像素格
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), dir);
      const ls = focus.clone().applyQuaternion(q.clone().invert());
      ls.x = Math.round(ls.x / texel) * texel;
      ls.y = Math.round(ls.y / texel) * texel;
      const center = ls.applyQuaternion(q);
      const back = half + 60;
      const lightPos = center.clone().addScaledVector(dir, -back);
      l.position.copy(node.worldToLocal(lightPos.clone()));
      l.target.position.copy(node.worldToLocal(center.clone()));
      const cam = l.shadow.camera;
      cam.left = cam.bottom = -half;
      cam.right = cam.top = half;
      cam.near = 0.5;
      cam.far = back + half * 2 + 20;
      cam.updateProjectionMatrix();
      // 深度偏移：世界空间约 0.3 个像素（换算到 0~1 的深度）；法线偏移约 1 个像素
      l.shadow.bias = -(0.3 * texel) / (cam.far - cam.near);
      l.shadow.normalBias = texel;
    });
  }

  boundsOf(id: string): EntityNode['bounds'] {
    return this.nodes.get(id)?.bounds;
  }

  dispose(): void {
    this.world?.dispose();
    this.world = null;
    for (const n of this.nodes.values()) for (const child of n.node.children) { child.userData.disposeRoad?.(); child.userData.disposeSurface?.(); }
    this.atmosphere.dispose();
    this.twoD.dispose();
    for (const g of this.geoCache.values()) g.dispose();
    for (const m of this.matCache.values()) m.dispose();
    this.geoCache.clear();
    this.matCache.clear();
    for(const binding of this.animatedMaterials.values())binding.dispose();
    this.animatedMaterials.clear();
  }
}

export function applyTransform(o: THREE.Object3D, t: TransformData | undefined): void {
  const pos = t?.pos ?? [0, 0, 0], rot = t?.rot ?? [0, 0, 0], scale = t?.scale ?? [1, 1, 1];
  o.position.set(pos[0], pos[1], pos[2]);
  o.rotation.set(rot[0] * DEG, rot[1] * DEG, rot[2] * DEG, 'XYZ');
  o.scale.set(scale[0], scale[1], scale[2]);
}

/** 从 three 对象读回 Transform（度，4 位小数在写盘时处理）。 */
export function readTransform(o: THREE.Object3D): TransformData {
  return {
    pos: [o.position.x, o.position.y, o.position.z],
    rot: [o.rotation.x / DEG, o.rotation.y / DEG, o.rotation.z / DEG],
    scale: [o.scale.x, o.scale.y, o.scale.z],
  };
}
