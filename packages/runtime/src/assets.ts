// 运行时资产库：按 GUID 加载模型、贴图、环境贴图和材质，并缓存。编辑视图和运行视图共用一个实例。
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { DEFAULT_MODEL_IMPORT, type AssetMeta, type AssetType } from '@aige/core';
import { MaterialHandle } from './materials';

export interface AssetInfo {
  guid: string;
  type: AssetType;
  path: string;
  version: string;
  meta: AssetMeta;
}

export interface AssetResolver {
  get(guid: string): AssetInfo | undefined;
  /** 资产文件的 URL（带版本参数，避免缓存旧文件） */
  url(info: AssetInfo): string;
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
}

export interface ModelTemplate {
  /** 已经应用导入缩放和轴心的根节点；放进场景前要用 instantiate() 复制 */
  root: THREE.Object3D;
  /** 实体本地空间（未乘实体缩放）的包围盒 */
  bounds: { center: [number, number, number]; size: [number, number, number] };
  triangles: number;
  slots: ModelSlot[];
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

  constructor(public resolver: AssetResolver) {}

  private info(guid: string, types: AssetType[]): AssetInfo {
    const a = this.resolver.get(guid);
    if (!a) throw new Error('资产不存在：' + guid);
    if (!types.includes(a.type)) throw new Error(a.path + ' 不是 ' + types.join('/') + '（' + a.type + '）');
    return a;
  }

  // ---------------- 模型 ----------------
  model(guid: string): Promise<ModelTemplate> {
    let a: AssetInfo;
    try { a = this.info(guid, ['model']); } catch (e) { return Promise.reject(e); }
    const key = guid + '@' + a.version;
    let p = this.models.get(key);
    if (!p) {
      p = this.loadModel(a);
      p.catch(() => this.models.delete(key));
      this.models.set(key, p);
    }
    return p;
  }

  private async loadModel(a: AssetInfo): Promise<ModelTemplate> {
    const url = this.resolver.url(a);
    let obj: THREE.Object3D;
    switch (ext(a.path)) {
      // 动画片段挂在 obj.animations 上，instantiate 复制时一起带走（动画模块从这里取，docs/04 第 9 节）
      case '.glb': case '.gltf': { const g = await this.gltf.loadAsync(url); obj = g.scene; obj.animations = g.animations; break; }
      case '.fbx': obj = await this.fbx.loadAsync(url); break;
      case '.obj': obj = await this.obj.loadAsync(url); break;
      default: throw new Error('不支持的模型格式：' + a.path);
    }
    let triangles = 0;
    const converted = new Map<THREE.Material, THREE.Material>();
    const slots = new Map<THREE.Material, ModelSlot>();
    const used = new Set<string>();
    const conv = (m: THREE.Material) => {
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
      slot.meshes++;
      return out;
    };
    obj.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(conv) : conv(mesh.material);
      const g = mesh.geometry;
      triangles += (g.index ? g.index.count : g.attributes.position!.count) / 3;
    });
    const imp = { ...DEFAULT_MODEL_IMPORT, ...(a.meta.import ?? {}) };
    // 单位换算到米：FBX 按文件里的 UnitScaleFactor（1 个单位 = 多少厘米）精确换算；glTF 规范就是米；OBJ 没有单位，按米处理。
    // meta 里的 import.scale 是在此基础上的额外缩放
    const fbxUnit = (obj.userData as { unitScaleFactor?: number }).unitScaleFactor;
    const unitToMeter = ext(a.path) === '.fbx' ? (typeof fbxUnit === 'number' && fbxUnit > 0 ? fbxUnit : 1) / 100 : 1;
    const inner = new THREE.Group();
    inner.add(obj);
    inner.scale.setScalar(imp.scale * unitToMeter);
    inner.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(inner);
    if (!box.isEmpty() && imp.pivot !== 'origin') {
      const c = box.getCenter(new THREE.Vector3());
      inner.position.set(-c.x, imp.pivot === 'bottom-center' ? -box.min.y : -c.y, -c.z);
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
  texture(guid: string, srgb: boolean): Promise<THREE.Texture> {
    let a: AssetInfo;
    try { a = this.info(guid, ['texture', 'hdri']); } catch (e) { return Promise.reject(e); }
    const key = guid + '@' + a.version + (srgb ? ':s' : ':l');
    let p = this.textures.get(key);
    if (!p) {
      p = this.loadTexture(a, srgb);
      p.catch(() => this.textures.delete(key));
      this.textures.set(key, p);
    }
    return p;
  }

  private async loadTexture(a: AssetInfo, srgb: boolean): Promise<THREE.Texture> {
    const url = this.resolver.url(a);
    const e = ext(a.path);
    let t: THREE.Texture;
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
    return t;
  }

  /** 环境贴图（天光）：hdr / exr / 等距柱状投影的 png、jpg */
  async environment(guid: string): Promise<THREE.Texture> {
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