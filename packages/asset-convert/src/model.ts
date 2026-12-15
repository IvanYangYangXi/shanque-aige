// 模型的检查数据、格式转换（FBX/OBJ → glTF）和优化（去重、简化出 LOD、meshopt 压缩）。只在 Core（Node）里运行。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { resolveObjectURL } from 'node:buffer';
import { Document, Logger, NodeIO, PropertyType, type Material as GMaterial, type Texture as GTexture } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { cloneDocument, dedup, getBounds, meshopt, prune, simplify, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { imageSize } from './media';

export interface ModelStats {
  format: string;
  triangles: number;
  vertices: number;
  meshes: number;
  materials: number;
  textures: { name: string; width: number; height: number }[];
  bones: number;
  skinned: boolean;
  /** 带负缩放 / 零缩放的节点名 */
  negativeScale: string[];
  zeroScale: string[];
  /** 包围盒尺寸（米，已做单位换算，未乘 import.scale） */
  size: [number, number, number];
  animations: { name: string; duration: number; channels: number }[];
  /** 文件单位 → 米 */
  unitToMeter: number;
}

const QUIET = new Logger(Logger.Verbosity.ERROR);
let io: NodeIO | null = null;
async function getIO(): Promise<NodeIO> {
  if (io) return io;
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
  io = new NodeIO().setLogger(QUIET).registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  return io;
}

// three 的贴图加载器在 Node 里没有 DOM：只记下地址，转换时再按地址读文件
let patched = false;
function patchTextureLoader(): void {
  if (patched) return;
  patched = true;
  (THREE.TextureLoader.prototype as unknown as { load: (url: string) => THREE.Texture }).load = function (this: THREE.TextureLoader, url: string) {
    const t = new THREE.Texture();
    t.userData.url = /^(blob:|data:)/.test(url) ? url : (this.path ?? '') + url;
    t.name = url.split(/[\\/]/).pop() ?? url;
    return t;
  };
}

/** 用 three 的加载器在 Node 里读取 FBX / OBJ */
async function loadThree(abs: string, ext: string): Promise<{ obj: THREE.Object3D; unitToMeter: number }> {
  patchTextureLoader();
  const buf = await fs.readFile(abs);
  const dir = path.dirname(abs) + path.sep;
  if (ext === '.fbx') {
    const obj = new FBXLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), dir);
    const u = (obj.userData as { unitScaleFactor?: number }).unitScaleFactor;
    return { obj, unitToMeter: (typeof u === 'number' && u > 0 ? u : 1) / 100 };
  }
  return { obj: new OBJLoader().parse(buf.toString('utf8')), unitToMeter: 1 };
}

const TEX_KEYS = ['map', 'normalMap', 'emissiveMap', 'aoMap', 'roughnessMap', 'metalnessMap', 'alphaMap', 'specularMap', 'bumpMap'] as const;

async function textureBytes(t: THREE.Texture, modelDir: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
  const url = t.userData.url as string | undefined;
  if (!url) return null;
  let bytes: Uint8Array | null = null;
  if (url.startsWith('blob:')) { const b = resolveObjectURL(url); if (b) bytes = new Uint8Array(await b.arrayBuffer()); }
  else if (url.startsWith('data:')) { const m = /^data:[^;,]*(;base64)?,(.*)$/.exec(url); if (m) bytes = new Uint8Array(Buffer.from(m[2]!, m[1] ? 'base64' : 'utf8')); }
  else {
    for (const cand of [url, path.join(modelDir, url), path.join(modelDir, path.basename(url.replace(/\\/g, '/')))]) {
      try { bytes = new Uint8Array(await fs.readFile(cand)); break; } catch { /* 试下一个 */ }
    }
  }
  if (!bytes) return null;
  const s = imageSize(bytes);
  if (!s || (s.format !== 'png' && s.format !== 'jpeg' && s.format !== 'webp')) return null;
  return { bytes, mime: 'image/' + s.format };
}

/** 读取模型的检查数据 */
export async function inspectModel(abs: string): Promise<ModelStats> {
  const ext = path.extname(abs).toLowerCase();
  if (ext === '.glb' || ext === '.gltf') return inspectGltf(await (await getIO()).read(abs), ext.slice(1));
  const { obj, unitToMeter } = await loadThree(abs, ext);
  obj.updateMatrixWorld(true);
  const mats = new Set<THREE.Material>();
  const textures: ModelStats['textures'] = [];
  const seenTex = new Set<string>();
  let triangles = 0, vertices = 0, meshes = 0, bones = 0, skinned = false;
  const negativeScale: string[] = [], zeroScale: string[] = [];
  const pending: Promise<void>[] = [];
  obj.traverse((o) => {
    if (o.scale.x === 0 || o.scale.y === 0 || o.scale.z === 0) zeroScale.push(o.name || o.type);
    else if (o.scale.x < 0 || o.scale.y < 0 || o.scale.z < 0) negativeScale.push(o.name || o.type);
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    meshes++;
    const g = mesh.geometry;
    const pos = g.attributes.position;
    if (pos) { vertices += pos.count; triangles += (g.index ? g.index.count : pos.count) / 3; }
    const sk = mesh as THREE.SkinnedMesh;
    if (sk.isSkinnedMesh) { skinned = true; bones = Math.max(bones, sk.skeleton?.bones.length ?? 0); }
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      mats.add(m);
      for (const k of TEX_KEYS) {
        const t = (m as unknown as Record<string, THREE.Texture | null>)[k];
        const url = t?.userData?.url as string | undefined;
        if (!t || !url || seenTex.has(url)) continue;
        seenTex.add(url);
        pending.push(textureBytes(t, path.dirname(abs)).then((r) => { const s = r && imageSize(r.bytes); if (s) textures.push({ name: t.name, width: s.width, height: s.height }); }));
      }
    }
  });
  await Promise.all(pending);
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.isEmpty() ? [0, 0, 0] : box.getSize(new THREE.Vector3()).multiplyScalar(unitToMeter).toArray();
  const animations = (obj.animations ?? []).map((c) => ({ name: c.name, duration: round(c.duration), channels: c.tracks.length }));
  return { format: ext.slice(1), triangles: Math.round(triangles), vertices, meshes, materials: mats.size, textures, bones, skinned, negativeScale, zeroScale, size: size as [number, number, number], animations, unitToMeter };
}

function inspectGltf(doc: Document, format: string): ModelStats {
  const root = doc.getRoot();
  let triangles = 0, vertices = 0, meshes = 0;
  const negativeScale: string[] = [], zeroScale: string[] = [];
  for (const node of root.listNodes()) {
    const s = node.getScale();
    if (s.some((v) => v === 0)) zeroScale.push(node.getName() || 'node');
    else if (s.some((v) => v < 0)) negativeScale.push(node.getName() || 'node');
    const mesh = node.getMesh();
    if (!mesh) continue;
    meshes++;
    for (const p of mesh.listPrimitives()) {
      const n = p.getAttribute('POSITION')?.getCount() ?? 0;
      vertices += n;
      if (p.getMode() === 4) triangles += (p.getIndices()?.getCount() ?? n) / 3;
    }
  }
  const textures = root.listTextures().map((t) => { const sz = t.getSize(); return { name: t.getName() || t.getURI() || 'texture', width: sz?.[0] ?? 0, height: sz?.[1] ?? 0 }; });
  const skins = root.listSkins();
  const bones = Math.max(0, ...skins.map((s) => s.listJoints().length));
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  let size: [number, number, number] = [0, 0, 0];
  if (scene) { const b = getBounds(scene); if (Number.isFinite(b.min[0])) size = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]]; }
  const animations = root.listAnimations().map((a) => {
    let d = 0;
    for (const s of a.listSamplers()) { const arr = s.getInput()?.getArray(); if (arr?.length) d = Math.max(d, arr[arr.length - 1] as number); }
    return { name: a.getName(), duration: round(d), channels: a.listChannels().length };
  });
  return { format, triangles: Math.round(triangles), vertices, meshes, materials: root.listMaterials().length, textures, bones, skinned: skins.length > 0, negativeScale, zeroScale, size, animations, unitToMeter: 1 };
}

/** 动画片段统一命名：小写、空格和符号换成 _，去掉 Armature| 之类的前缀；重名加 _2 */
export function normalizeClipNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((n, i) => {
    let base = (n || 'clip_' + (i + 1)).split('|').pop()!.trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '_').replace(/^_+|_+$/g, '') || 'clip_' + (i + 1);
    let k = base;
    for (let j = 2; used.has(k); j++) k = base + '_' + j;
    used.add(k);
    return k;
  });
}

// ---------------- 转换 ----------------
/** FBX / OBJ → glTF 文档（静态网格：网格按世界变换烘焙、单位换算成米；材质转成 PBR，贴图按文件或内嵌数据复制） */
async function threeToDocument(abs: string, ext: string, notes: string[]): Promise<Document> {
  const { obj, unitToMeter } = await loadThree(abs, ext);
  const doc = new Document().setLogger(QUIET);
  const buf = doc.createBuffer();
  const scene = doc.createScene('Scene');
  doc.getRoot().setDefaultScene(scene);
  const unit = new THREE.Matrix4().makeScale(unitToMeter, unitToMeter, unitToMeter);
  obj.updateMatrixWorld(true);
  const matCache = new Map<THREE.Material, GMaterial>();
  const texCache = new Map<string, GTexture | null>();
  const modelDir = path.dirname(abs);
  let skinned = false;
  const tex = async (t: THREE.Texture | null | undefined): Promise<GTexture | null> => {
    const url = t?.userData?.url as string | undefined;
    if (!t || !url) return null;
    if (texCache.has(url)) return texCache.get(url)!;
    const r = await textureBytes(t, modelDir);
    const out = r ? doc.createTexture(t.name).setImage(r.bytes).setMimeType(r.mime) : null;
    if (!r) notes.push('贴图缺失或格式不支持：' + t.name);
    texCache.set(url, out);
    return out;
  };
  const material = async (m: THREE.Material): Promise<GMaterial> => {
    let gm = matCache.get(m);
    if (gm) return gm;
    const src = m as THREE.MeshPhongMaterial & THREE.MeshStandardMaterial;
    const c = src.color ?? new THREE.Color(1, 1, 1);
    gm = doc.createMaterial(m.name || 'Material').setBaseColorFactor([c.r, c.g, c.b, src.opacity ?? 1]).setMetallicFactor(src.metalness ?? 0)
      .setRoughnessFactor(src.roughness ?? (src.shininess !== undefined ? Math.min(1, Math.sqrt(2 / (src.shininess + 2))) : 0.8))
      .setDoubleSided(m.side === THREE.DoubleSide);
    if (src.emissive) gm.setEmissiveFactor([src.emissive.r, src.emissive.g, src.emissive.b]);
    if (m.transparent && (src.opacity ?? 1) < 1) gm.setAlphaMode('BLEND');
    const map = await tex(src.map); if (map) gm.setBaseColorTexture(map);
    const nm = await tex(src.normalMap); if (nm) gm.setNormalTexture(nm);
    const em = await tex(src.emissiveMap); if (em) gm.setEmissiveTexture(em);
    matCache.set(m, gm);
    return gm;
  };
  const meshes: THREE.Mesh[] = [];
  obj.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
  for (const mesh of meshes) {
    if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) skinned = true;
    const g = mesh.geometry.clone();
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(unit, mesh.matrixWorld));
    const pos = g.attributes.position;
    if (!pos) continue;
    const accessor = (arr: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>, type: 'VEC3' | 'VEC2' | 'SCALAR') => doc.createAccessor().setArray(arr).setType(type).setBuffer(buf);
    const position = accessor(new Float32Array(pos.array as ArrayLike<number>), 'VEC3');
    const normal = g.attributes.normal ? accessor(new Float32Array(g.attributes.normal.array as ArrayLike<number>), 'VEC3') : null;
    const uv = g.attributes.uv ? accessor(new Float32Array(g.attributes.uv.array as ArrayLike<number>), 'VEC2') : null;
    const index = g.index ? Uint32Array.from(g.index.array as ArrayLike<number>) : Uint32Array.from({ length: pos.count }, (_, i) => i);
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const groups = g.groups.length && Array.isArray(mesh.material) ? g.groups : [{ start: 0, count: index.length, materialIndex: 0 }];
    const gmesh = doc.createMesh(mesh.name || 'Mesh');
    for (const grp of groups) {
      const sub = index.subarray(grp.start, Math.min(index.length, grp.start + grp.count));
      if (!sub.length) continue;
      const prim = doc.createPrimitive().setAttribute('POSITION', position).setIndices(accessor(Uint32Array.from(sub), 'SCALAR'));
      if (normal) prim.setAttribute('NORMAL', normal);
      if (uv) prim.setAttribute('TEXCOORD_0', uv);
      const m = mats[grp.materialIndex ?? 0] ?? mats[0];
      prim.setExtras({ aigeMaterialId: grp.materialIndex ?? 0 });
      if (m) prim.setMaterial(await material(m));
      gmesh.addPrimitive(prim);
    }
    scene.addChild(doc.createNode(mesh.name || 'Mesh').setMesh(gmesh));
  }
  if (skinned) notes.push('模型带骨骼：glb 产物只包含绑定姿势的静态网格，骨骼动画仍从源文件加载');
  return doc;
}

export interface OptimizedModel {
  /** 按 LOD 比例从高到低；第一个是 LOD0 */
  levels: { ratio: number; bytes: Uint8Array; triangles: number }[];
  /** 产物只有静态网格（FBX 带骨骼时），运行时仍用源文件 */
  staticOnly: boolean;
  notes: string[];
}

function countTriangles(doc: Document): number {
  let n = 0;
  for (const node of doc.getRoot().listNodes()) for (const p of node.getMesh()?.listPrimitives() ?? []) if (p.getMode() === 4) n += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION')?.getCount() ?? 0) / 3;
  return Math.round(n);
}

/** 生成优化后的 glb：去重、清理，按 LOD 比例简化，meshopt 压缩（含量化） */
export async function optimizeModel(abs: string, lods: number[]): Promise<OptimizedModel> {
  const ext = path.extname(abs).toLowerCase();
  const notes: string[] = [];
  const io = await getIO();
  const doc = ext === '.glb' || ext === '.gltf' ? await io.read(abs) : await threeToDocument(abs, ext, notes);
  if (ext === '.glb' || ext === '.gltf') {
    const indices = new Map(doc.getRoot().listMaterials().map((m, i) => [m, i]));
    for (const mesh of doc.getRoot().listMeshes()) for (const prim of mesh.listPrimitives()) {
      const m = prim.getMaterial();
      if (m) prim.setExtras({ ...prim.getExtras(), aigeMaterialId: indices.get(m) });
    }
  }
  const staticOnly = notes.some((n) => n.startsWith('模型带骨骼'));
  // keepAttributes：材质没用到的 UV 也要保留（之后可能换成带贴图的材质）
  // 材质对象对应可独立覆盖的 ID。即便名称、参数、贴图都相同，也要保留分区绑定。
  await doc.transform(
    dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.TEXTURE] }),
    prune({ keepAttributes: true }),
  );
  const ratios = [...new Set([1, ...lods.filter((r) => r > 0 && r < 1)])].sort((a, b) => b - a);
  const levels: OptimizedModel['levels'] = [];
  for (const ratio of ratios) {
    const d = cloneDocument(doc).setLogger(QUIET);
    if (ratio < 1) await d.transform(weld(), simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.02, lockBorder: false }));
    const triangles = countTriangles(d);
    if (ratio < 1 && levels.length && triangles >= levels[levels.length - 1]!.triangles * 0.95) { notes.push('LOD ' + ratio + ' 简化后面数几乎没有减少，已跳过'); continue; }
    await d.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
    levels.push({ ratio, bytes: await io.writeBinary(d), triangles });
  }
  return { levels, staticOnly, notes };
}

const round = (n: number) => Math.round(n * 1000) / 1000;
