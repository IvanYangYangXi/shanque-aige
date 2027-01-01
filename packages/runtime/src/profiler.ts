// 运行时性能采集（给 run_observe 的 frameTime 和后续 perf_profile 用，接口说明见 docs/04 第 7.4 节）。
// - 帧时间：最近 600 帧（约 10 秒）的平均、P50、P99、最大；另外分别记录逻辑（world.frame）和渲染提交的 CPU 时间；
// - 渲染器计数：上一帧的 Draw Call、三角形（含阴影和后处理通道），贴图和几何体数量；
// - 按实体 / 材质归因：遍历运行场景，估算每个实体和材质的三角形、Draw Call 和贴图内存。
import * as THREE from 'three/webgpu';
import { FrameTimes, type TierSettings } from './perf';

export interface FrameSummary { avg: number; p50: number; p99: number; max: number; fps: number; samples: number }

export interface PerfReport {
  tier: string;
  backend: string;
  gpu: string;
  /** 动态分辨率倍数（相对设备 DPR，受档位 DPR 上限约束） */
  resolutionScale: number;
  pixelRatio: number;
  size: [number, number];
  frameTime: FrameSummary;
  logicMs: number;
  renderMs: number;
  drawCalls: number;
  triangles: number;
  textures: { count: number; estimatedMB: number };
  geometries: number;
  budget: TierSettings['budget'];
  /** 超出档位预算的项 */
  over: string[];
  paused: boolean;
  timeScale: number;
  instancing: { batches: number; instances: number };
  shadows: { mode: string; cascades: number };
  downgrades: { from: string; to: string; reason: string; at: number }[];
}

export interface AttributionRow { id: string; name: string; triangles: number; drawCalls: number; textureMB: number }
export interface MaterialRow { key: string; name: string; guid: string | null; meshes: number; triangles: number; textureMB: number }

const TEX_KEYS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'bumpMap', 'displacementMap', 'clearcoatMap', 'clearcoatNormalMap', 'clearcoatRoughnessMap', 'sheenColorMap', 'sheenRoughnessMap', 'transmissionMap', 'thicknessMap', 'specularColorMap', 'specularIntensityMap', 'iridescenceMap', 'iridescenceThicknessMap', 'anisotropyMap', 'lightMap', 'envMap'];

/** 贴图显存估算：宽 × 高 × 每像素字节 × 4/3（mip）；浮点贴图 16 字节，半浮点 8 字节，其他 4 字节 */
export function textureBytes(t: THREE.Texture): number {
  const img = t.image as { width?: number; height?: number; data?: ArrayBufferView } | undefined;
  const w = img?.width ?? 0, h = img?.height ?? 0;
  const bpp = t.type === THREE.FloatType ? 16 : t.type === THREE.HalfFloatType ? 8 : 4;
  return Math.round(w * h * bpp * (t.generateMipmaps || t.mipmaps?.length ? 4 / 3 : 1));
}

export function materialTextures(m: THREE.Material): THREE.Texture[] {
  const out: THREE.Texture[] = [];
  for (const k of TEX_KEYS) { const v = (m as unknown as Record<string, unknown>)[k]; if (v && (v as THREE.Texture).isTexture) out.push(v as THREE.Texture); }
  return out;
}

export class FrameProfiler {
  readonly frames = new FrameTimes(600);
  private logic = new FrameTimes(120);
  private render = new FrameTimes(120);
  last = { drawCalls: 0, triangles: 0 };

  constructor(readonly renderer: THREE.WebGPURenderer) { renderer.info.autoReset = false; }

  /** 一帧开始：传入上一帧到这一帧的真实时长（毫秒） */
  begin(frameMs: number, maxFps = 60): void {
    // 排除后台长暂停，但保留设为 1 FPS 时的正常刷新间隔。
    if (frameMs > 0 && frameMs < (maxFps === 1 ? 2000 : 1000)) this.frames.push(frameMs);
    this.renderer.info.reset();
  }
  logicTime(ms: number): void { this.logic.push(ms); }
  renderTime(ms: number): void {
    this.render.push(ms);
    const r = this.renderer.info.render as { drawCalls: number; triangles: number };
    this.last = { drawCalls: r.drawCalls, triangles: Math.round(r.triangles) };
  }

  summary(): FrameSummary { return this.frames.summary(); }
  logicMs(): number { return this.logic.summary().avg; }
  renderMs(): number { return this.render.summary().avg; }

  reset(): void { this.frames.clear(); this.logic.clear(); this.render.clear(); }

  /** 遍历场景做归因 */
  attribute(scene: THREE.Scene, opts: { top?: number; materialGuid?: (m: THREE.Material) => string | null; nameOf?: (id: string) => string; shadowPasses?: number } = {}): { byEntity: AttributionRow[]; byMaterial: MaterialRow[]; byTexture: { name: string; size: string; MB: number }[]; textures: { count: number; estimatedMB: number } } {
    const ent = new Map<string, AttributionRow>();
    const mats = new Map<string, MaterialRow>();
    const texSeen = new Map<THREE.Texture, number>();
    const MB = 1024 * 1024;
    const entityOf = (o: THREE.Object3D): string | null => { for (let p: THREE.Object3D | null = o; p; p = p.parent) { if (p.userData.entityId) return p.userData.entityId as string; } return (o.userData.pick as string) ?? null; };
    scene.traverseVisible((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || o.userData.editorOnly) return;
      const g = mesh.geometry as THREE.BufferGeometry;
      const inst = (mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh).count : 1;
      const tris = ((g.index ? g.index.count : g.attributes.position?.count ?? 0) / 3) * inst;
      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const calls = list.length * (1 + (mesh.castShadow ? opts.shadowPasses ?? 1 : 0));
      let texMB = 0;
      for (const m of list) {
        let mb = 0;
        for (const t of materialTextures(m)) { if (!texSeen.has(t)) texSeen.set(t, textureBytes(t)); mb += texSeen.get(t)! / MB; }
        texMB += mb;
        const key = m.uuid;
        const row = mats.get(key) ?? { key, name: m.name || m.type, guid: opts.materialGuid?.(m) ?? null, meshes: 0, triangles: 0, textureMB: Math.round(mb * 100) / 100 };
        row.meshes += inst;
        row.triangles += tris / list.length;
        mats.set(key, row);
      }
      const ids = (o.userData.batchIds as string[] | undefined) ?? [entityOf(o) ?? '(无实体)'];
      for (const id of ids) {
        const row = ent.get(id) ?? { id, name: opts.nameOf?.(id) ?? id, triangles: 0, drawCalls: 0, textureMB: 0 };
        row.triangles += tris / ids.length;
        row.drawCalls += calls / ids.length;
        row.textureMB += texMB / ids.length;
        ent.set(id, row);
      }
    });
    const top = opts.top ?? 10;
    const r2 = (x: number) => Math.round(x * 100) / 100;
    const byEntity = [...ent.values()].map((r) => ({ ...r, triangles: Math.round(r.triangles), drawCalls: r2(r.drawCalls), textureMB: r2(r.textureMB) })).sort((a, b) => b.triangles - a.triangles).slice(0, top);
    const byMaterial = [...mats.values()].map((r) => ({ ...r, triangles: Math.round(r.triangles) })).sort((a, b) => b.triangles - a.triangles).slice(0, top);
    let bytes = 0;
    for (const b of texSeen.values()) bytes += b;
    const env = scene.environment as THREE.Texture | null;
    if (env && !texSeen.has(env)) { const b = textureBytes(env); bytes += b; texSeen.set(env, b); }
    const byTexture = [...texSeen].sort((a, b) => b[1] - a[1]).slice(0, top).map(([t, b]) => { const img = t.image as { width?: number; height?: number } | undefined; return { name: t.name || t.type + ':' + t.uuid.slice(0, 8), size: (img?.width ?? 0) + '×' + (img?.height ?? 0), MB: r2(b / MB) }; });
    return { byEntity, byMaterial, byTexture, textures: { count: texSeen.size, estimatedMB: r2(bytes / MB) } };
  }
}
