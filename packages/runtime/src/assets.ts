// 运行时资产库：按 GUID 加载模型、贴图、环境贴图和材质，并缓存。编辑视图和运行视图共用一个实例。
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { DEFAULT_MODEL_IMPORT, pickKtx2, tierRuleFor, type AssetArtifacts, type AssetMeta, type AssetType, type QualityTier } from '@aige/core';
import { MaterialHandle, setMaterialTier } from './materials';

export interface AssetInfo {
  guid: string;
  type: AssetType;
  path: string;
  version: string;
  meta: AssetMeta;
  /** 处理后的产物（优化 glb、LOD、KTX2），有就优先用 */
  artifacts?: AssetArtifacts;
}

export interface AssetResolver {
  get(guid: string): AssetInfo | undefined;
  /** 资产文件的 URL（带版本参数，避免缓存旧文件） */
  url(info: AssetInfo): string;
  /** 产物文件的 URL（相对 Core 的 /cache/）；不提供时不用产物 */
  cacheUrl?(rel: string, info: AssetInfo): string;
  /** 找不到资产时重新拉取资产列表（例如刚放进 _inbox 的资产：场景变化可能比资产列表的刷新先到）；拉取后再查一次 */
  refresh?(): Promise<void>;
}

/** 模型自带的一个材质槽。同一个材质对象被多个网格共用时只算一个槽 */
export interface ModelSlot {
  /** 槽名：由材质名规范化而来（只含字母、数字、中文、_ 和 -，重名加 _2），用于按槽覆盖 */
  key: string;
  /** 模型文件里的原始材质名 */
  name: string;
  /** 模型自带的材质（已转成 PBR） */
  material: THREE.MeshStandardMaterial;
  /** 用到这个槽的网格数 */
  meshes: number;
  /** Material indices are local to each mesh. */
  materialIds?: number[];
}

export interface ModelTemplate {
  /** 已经应用导入缩放和轴心的根节点；放进场景前要用 instantiate() 复制 */
  root: THREE.Object3D;
  /** 实体本地空间（未乘实体缩放）的包围盒 */
  bounds: { center: [number, number, number]; size: [number, number, number] };
  triangles: number;
  slots: ModelSlot[];
}

const hasSkin = (o: THREE.Object3D) => { let s = false; o.traverse((x) => { if ((x as THREE.SkinnedMesh).isSkinnedMesh) s = true; }); return s; };

/** 包围盒（LOD 只算 LOD0，避免几个级别叠加） */
function boundsOf(inner: THREE.Object3D, lod0: THREE.Object3D): THREE.Box3 {
  inner.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(lod0.parent && (lod0.parent as THREE.LOD).isLOD ? lod0 : inner);
}

/** 读取网格材质所属的槽名 */
export const slotKeyOf = (m: THREE.Material): string | undefined => m.userData.aigeSlot as string | undefined;

const ext = (p: string) => p.slice(p.lastIndexOf('.')).toLowerCase();

/** 把 FBX/OBJ 带的 Phong/Lambert 材质转成 PBR，保证和环境反射、灯光的表现一致 */
function toStandard(m: THREE.Material): THREE.Material {
  if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial || (m as { isNodeMaterial?: boolean }).isNodeMaterial) return m;
  const src = m as THREE.MeshPhongMaterial;
  const out = new THREE.MeshStandardNodeMaterial({
    name: src.name,
    color: src.color ?? new THREE.Color('#ffffff'),
    map: src.map ?? null,
    normalMap: src.normalMap ?? null,
    emissive: src.emissive ?? new THREE.Color('#000000'),
    emissiveMap: src.emissiveMap ?? null,
    aoMap: src.aoMap ?? null,
    alphaMap: src.alphaMap ?? null,
    transparent: src.transparent,
    opacity: src.opacity,
    alphaTest: src.alphaTest,
    side: src.side,
    roughness: src.shininess !== undefined ? Math.min(1, Math.sqrt(2 / (src.shininess + 2))) : 0.8,
    metalness: 0,
  });
  m.dispose();
  return out;
}

export class AssetLibrary {
  private models = new Map<string, Promise<ModelTemplate>>();
  private textures = new Map<string, Promise<THREE.Texture>>();
  readonly materials = new Map<string, MaterialHandle>();
  private materialLoads = new Map<string, string>();
  /** 材质对象被替换（着色方式变化）时通知 SceneView 重建引用它的实体 */
  onMaterialReplaced: ((guid: string) => void) | null = null;
  private gltf = new GLTFLoader();
  private fbx = new FBXLoader();
  private obj = new OBJLoader();
  private hdr = new HDRLoader();
  private exr = new EXRLoader();
  private tex = new THREE.TextureLoader();
  private ktx2: KTX2Loader | null = null;
  /** 当前性能档位（docs/04 第 7.1、7.2 节）：决定贴图尺寸上限和去掉哪些材质功能 */
  tier: QualityTier = 'T2';
  /** 产物的使用统计（调试和测试用） */
  readonly stats = { artifactModels: 0, sourceModels: 0, ktx2Textures: 0, sourceTextures: 0, lodModels: 0 };

  constructor(public resolver: AssetResolver, opts: { transcoderPath?: string } = {}) {
    this.gltf.setMeshoptDecoder(MeshoptDecoder);
    this.transcoderPath = opts.transcoderPath ?? './basis/';
  }

  private transcoderPath: string;

  /** 有渲染器后才能检测设备支持的压缩格式；之后贴图优先加载 KTX2 产物 */
  async useRenderer(renderer: THREE.WebGPURenderer): Promise<void> {
    try {
      const k = new KTX2Loader().setTranscoderPath(this.transcoderPath);
      await k.detectSupportAsync(renderer);
      this.ktx2 = k;
      this.gltf.setKTX2Loader(k);
    } catch (e) {
      console.warn('[aige] KTX2 不可用，贴图使用原图', e);
    }
  }

  /** 切换档位：贴图按新上限重新选择，材质重新生成着色器变体。返回需要重建的资产 GUID */
  setTier(tier: QualityTier): string[] {
    if (tier === this.tier) return [];
    this.tier = tier;
    setMaterialTier(tier);
    const guids = [...new Set([...this.textures.keys()].map((k) => k.split('@')[0]!))];
    this.textures.clear();
    for (const h of this.materials.values()) { h.reapply(); h.bindTextures(); }
    return guids;
  }

  private useArtifacts(a: AssetInfo): boolean { return !!(a.artifacts && this.resolver.cacheUrl); }

  private info(guid: string, types: AssetType[]): AssetInfo {
    const a = this.resolver.get(guid);
    if (!a) throw new Error('资产不存在：' + guid);
    if (!types.includes(a.type)) throw new Error(a.path + ' 不是 ' + types.join('/') + '（' + a.type + '）');
    return a;
  }

  // ---------------- 模型 ----------------
  /** 资产列表里还没有这个 GUID 时，先让宿主刷新一次资产列表（并发的请求共用一次刷新） */
  private refreshing: Promise<void> | null = null;
  private refreshFor(guid: string): Promise<boolean> | null {
    if (this.resolver.get(guid) || !this.resolver.refresh) return null;
    this.refreshing ??= this.resolver.refresh().catch(() => {}).finally(() => { this.refreshing = null; });
    return this.refreshing.then(() => !!this.resolver.get(guid));
  }

  model(guid: string, retry = true): Promise<ModelTemplate> {
    const wait = retry ? this.refreshFor(guid) : null;
    if (wait) return wait.then(() => this.model(guid, false));
    let a: AssetInfo;
    try { a = this.info(guid, ['model']); } catch (e) { return Promise.reject(e); }
    const key = guid + '@' + a.version;
    let p = this.models.get(key);
    if (!p) {
      p = this.loadModel(a);
      p.catch(() => { if (this.models.get(key) === p) this.models.delete(key); });
      this.models.set(key, p);
    }
    return p;
  }

  private async loadModel(a: AssetInfo): Promise<ModelTemplate> {
    const art = a.artifacts as (AssetArtifacts & { runtime?: boolean }) | undefined;
    const fromArtifact = this.useArtifacts(a) && !!art?.glb && art.runtime !== false;
    let obj: THREE.Object3D;
    let lodLevels: THREE.Object3D[] = [];
    if (fromArtifact) {
      // 优先用处理后的 glb（meshopt 压缩、量化；FBX/OBJ 已转成米）。产物加载失败时退回源文件
      try {
        const gl = await this.gltf.loadAsync(this.resolver.cacheUrl!(art!.glb!, a));
        obj = gl.scene;
        obj.animations = gl.animations;
        const rest = (art!.lods ?? []).slice(1);
        if (rest.length && !hasSkin(obj)) lodLevels = (await Promise.all(rest.map((l) => this.gltf.loadAsync(this.resolver.cacheUrl!(l.url, a)).then((g) => g.scene, () => null)))).filter((x): x is THREE.Group => !!x);
        this.stats.artifactModels++;
      } catch (e) {
        console.warn('[aige] 产物加载失败，改用源文件', a.path, e);
        return this.loadSource(a);
      }
    } else return this.loadSource(a);
    return this.finishModel(a, obj, 1, lodLevels);
  }

  private async loadSource(a: AssetInfo): Promise<ModelTemplate> {
    const url = this.resolver.url(a);
    let obj: THREE.Object3D;
    switch (ext(a.path)) {
      // 动画片段挂在 obj.animations 上，instantiate 复制时一起带走（动画模块从这里取，docs/04 第 9 节）
      case '.glb': case '.gltf': { const g = await this.gltf.loadAsync(url); obj = g.scene; obj.animations = g.animations; break; }
      case '.fbx': obj = await this.fbx.loadAsync(url); break;
      case '.obj': obj = await this.obj.loadAsync(url); break;
      default: throw new Error('不支持的模型格式：' + a.path);
    }
    this.stats.sourceModels++;
    // 单位换算到米：FBX 按文件里的 UnitScaleFactor（1 个单位 = 多少厘米）精确换算；glTF 规范就是米；OBJ 没有单位，按米处理。
    const fbxUnit = (obj.userData as { unitScaleFactor?: number }).unitScaleFactor;
    const unitToMeter = ext(a.path) === '.fbx' ? (typeof fbxUnit === 'number' && fbxUnit > 0 ? fbxUnit : 1) / 100 : 1;
    return this.finishModel(a, obj, unitToMeter, []);
  }

  /** 材质转 PBR、建材质槽、应用导入设置（单位、缩放、朝向、尺寸规范化、轴心），有 LOD 时包成 THREE.LOD */
  private finishModel(a: AssetInfo, obj: THREE.Object3D, unitToMeter: number, lodLevels: THREE.Object3D[]): ModelTemplate {
    let triangles = 0;
    const converted = new Map<THREE.Material, THREE.Material>();
    const slots = new Map<THREE.Material, ModelSlot>();
    const used = new Set<string>();
    const conv = (m: THREE.Material, index=0) => {
      let out = converted.get(m);
      if (!out) { out = toStandard(m); converted.set(m, out); }
      let slot = slots.get(out);
      if (!slot) {
        const base = (out.name || 'Material').replace(/[^A-Za-z0-9_\-\u4e00-\u9fa5]+/g, '_').replace(/^_+|_+$/g, '') || 'Material';
        let key = base;
        for (let i = 2; used.has(key); i++) key = base + '_' + i;
        used.add(key);
        out.userData.aigeSlot = key;
        slot = { key, name: out.name || '（未命名）', material: out as THREE.MeshStandardMaterial, meshes: 0 };
        slots.set(out, slot);
      }
      const ids=slot.materialIds ??= [];
      if(!ids.includes(index)) ids.push(index);
      slot.meshes++;
      return out;
    };
    obj.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(conv)
        : conv(mesh.material, Number.isSafeInteger(mesh.geometry.userData.aigeMaterialId)
          ? mesh.geometry.userData.aigeMaterialId : 0);
      const g = mesh.geometry;
      triangles += (g.index ? g.index.count : g.attributes.position!.count) / 3;
    });
    // LOD 级别的网格沿用 LOD0 的材质槽（按材质名对应），不另算槽
    const byName = new Map([...slots.values()].map((s) => [s.material.name, s.material] as const));
    for (const lv of lodLevels) lv.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const pick = (m: THREE.Material) => { const hit = byName.get(m.name) ?? [...byName.values()][0]; if (hit !== m) m.dispose(); return hit ?? m; };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(pick) : pick(mesh.material);
      mesh.castShadow = mesh.receiveShadow = true;
    });
    const imp = { ...DEFAULT_MODEL_IMPORT, ...(a.meta.import ?? {}) };
    let content: THREE.Object3D = obj;
    if (lodLevels.length) {
      // 自动 LOD：按包围盒大小换算切换距离（模型最大边的 10、25、50 倍）
      const size0 = new THREE.Box3().setFromObject(obj).getSize(new THREE.Vector3());
      const span = Math.max(size0.x, size0.y, size0.z, 0.01) * unitToMeter * imp.scale;
      const lod = new THREE.LOD();
      lod.addLevel(obj, 0);
      lodLevels.forEach((lv, i) => lod.addLevel(lv, span * [10, 25, 50][Math.min(i, 2)]!));
      content = lod;
      this.stats.lodModels++;
    }
    // meta 里的 import.scale 是单位换算之后的额外缩放；rotationY 是绕 Y 的朝向修正；normalize 按包围盒把尺寸规范化
    const inner = new THREE.Group();
    inner.add(content);
    inner.scale.setScalar(imp.scale * unitToMeter);
    if (imp.rotationY) inner.rotation.y = (imp.rotationY * Math.PI) / 180;
    inner.updateMatrixWorld(true);
    let box = boundsOf(inner, obj);
    const norm = imp.normalize;
    if (norm && !box.isEmpty() && norm.value > 0) {
      const sz = box.getSize(new THREE.Vector3());
      let k = 1;
      if (norm.mode === 'height' && sz.y > 1e-6) k = norm.value / sz.y;
      else if (norm.mode === 'fit' && Math.max(sz.x, sz.z) > 1e-6) k = norm.value / Math.max(sz.x, sz.z);
      else if (norm.mode === 'grid') { const m = Math.max(sz.x, sz.z); if (m > 1e-6) k = Math.max(norm.value, Math.round(m / norm.value) * norm.value) / m; }
      inner.scale.multiplyScalar(k);
      inner.updateMatrixWorld(true);
      box = boundsOf(inner, obj);
    }
    if (!box.isEmpty() && imp.pivot !== 'origin') {
      const c = box.getCenter(new THREE.Vector3());
      if (imp.pivot === 'bottom-corner') inner.position.set(-box.min.x, -box.min.y, -box.min.z);
      else inner.position.set(-c.x, imp.pivot === 'bottom-center' ? -box.min.y : -c.y, -c.z);
      box.translate(inner.position);
    }
    const root = new THREE.Group();
    root.name = a.path.split('/').pop()!;
    root.add(inner);
    const size = box.isEmpty() ? new THREE.Vector3(1, 1, 1) : box.getSize(new THREE.Vector3());
    const center = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
    return { root, bounds: { center: [center.x, center.y, center.z], size: [size.x, size.y, size.z] }, triangles: Math.round(triangles), slots: [...slots.values()] };
  }

  /** 复制一份模型放进场景（骨骼模型用 SkeletonUtils，几何体和材质共享） */
  instantiate(t: ModelTemplate): THREE.Object3D {
    return cloneSkinned(t.root);
  }

  // ---------------- 贴图 ----------------
  texture(guid: string, srgb: boolean, retry = true): Promise<THREE.Texture> {
    const wait = retry ? this.refreshFor(guid) : null;
    if (wait) return wait.then(() => this.texture(guid, srgb, false));
    let a: AssetInfo;
    try { a = this.info(guid, ['texture', 'hdri']); } catch (e) { return Promise.reject(e); }
    const key = guid + '@' + a.version + (srgb ? ':s' : ':l');
    let p = this.textures.get(key);
    if (!p) {
      p = this.loadTexture(a, srgb);
      p.catch(() => { if (this.textures.get(key) === p) this.textures.delete(key); });
      this.textures.set(key, p);
    }
    return p;
  }

  private async loadTexture(a: AssetInfo, srgb: boolean): Promise<THREE.Texture> {
    const url = this.resolver.url(a);
    const e = ext(a.path);
    let t: THREE.Texture;
    // KTX2 产物：按档位的贴图上限挑一张（小物件用更小的上限）
    const rule = tierRuleFor(this.tier);
    const small = a.meta.tags.includes('小物件') || a.meta.tags.includes('small');
    const k = this.ktx2 && this.useArtifacts(a) ? pickKtx2(a.artifacts, small ? rule.smallTextureMaxSize : rule.textureMaxSize) : null;
    if (k) {
      try {
        t = await this.ktx2!.loadAsync(this.resolver.cacheUrl!(k.url, a));
        t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.magFilter = THREE.LinearFilter;
        t.minFilter = THREE.LinearMipmapLinearFilter;
        t.anisotropy = 4;
        t.name = a.path;
        t.userData.ktx2 = k;
        this.stats.ktx2Textures++;
        return t;
      } catch (err) {
        console.warn('[aige] KTX2 产物加载失败，改用原图', a.path, err);
      }
    }
    if (e === '.hdr') t = await this.hdr.loadAsync(url);
    else if (e === '.exr') t = await this.exr.loadAsync(url);
    else {
      t = await this.tex.loadAsync(url);
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.magFilter = THREE.LinearFilter;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.anisotropy = 4; // 和材质占位贴图的采样参数一致，见 materials.ts
    }
    t.name = a.path;
    if (e !== '.hdr' && e !== '.exr') this.stats.sourceTextures++;
    return t;
  }

  /** 环境贴图（天光）：hdr / exr / 等距柱状投影的 png、jpg */
  async environment(guid: string): Promise<THREE.Texture> {
    await this.refreshFor(guid);
    const a = this.info(guid, ['hdri', 'texture']);
    const t = await this.texture(guid, a.type === 'texture');
    t.mapping = THREE.EquirectangularReflectionMapping;
    return t;
  }

  // ---------------- 材质 ----------------
  /** 同一个材质资产只有一个 MaterialHandle；返回时可能还是默认值，加载完成后原地更新 */
  material(guid: string): MaterialHandle {
    let h = this.materials.get(guid);
    if (!h) {
      h = new MaterialHandle(this);
      h.onReplaced = () => this.onMaterialReplaced?.(guid);
      this.materials.set(guid, h);
    }
    void this.refreshMaterial(guid);
    return h;
  }

  private loading = new Map<string, Promise<void>>();

  private refreshMaterial(guid: string): Promise<void> {
    const h = this.materials.get(guid);
    const a = this.resolver.get(guid);
    if (!h || !a || a.type !== 'material') return Promise.resolve();
    if (this.materialLoads.get(guid) === a.version) return this.loading.get(guid) ?? Promise.resolve();
    this.materialLoads.set(guid, a.version);
    const p = (async () => {
      try {
        const r = await fetch(this.resolver.url(a));
        h.update(await r.json());
      } catch (e) {
        this.materialLoads.delete(guid);
        console.warn('[aige] 材质加载失败', a.path, e);
      }
    })();
    this.loading.set(guid, p);
    return p;
  }

  /** 材质和它的贴图都加载完成后返回（缩略图渲染用） */
  async materialReady(guid: string): Promise<MaterialHandle> {
    const h = this.material(guid);
    await this.refreshMaterial(guid);
    await Promise.allSettled(Object.entries(h.doc.textures).filter(([, g]) => g).map(([, g]) => this.texture(g!, true)));
    return h;
  }

  /** 资产变了：清缓存；材质原地更新；返回需要重建的实体所引用的 GUID（模型、环境贴图） */
  invalidate(guids: string[]): string[] {
    const rebuild: string[] = [];
    for (const g of guids) {
      for (const k of [...this.models.keys()]) if (k.startsWith(g + '@')) { this.models.delete(k); rebuild.push(g); }
      let isTex = false;
      for (const k of [...this.textures.keys()]) if (k.startsWith(g + '@')) { this.textures.delete(k); isTex = true; }
      if (isTex) { rebuild.push(g); for (const h of this.materials.values()) if (h.usesTexture(g)) h.bindTextures(); }
      if (this.materials.has(g)) void this.refreshMaterial(g);
    }
    return rebuild;
  }
}
