// 平行光阴影（docs/04 第 7 节）：cascades = 1 时用单张阴影贴图，范围随视野自适应（SceneView.fitShadows）；
// cascades ≥ 2 时用级联阴影（three 的 CSMShadowNode）。CSM 要求光源在世界空间，所以为第一盏投射阴影的平行光
// 建一盏世界空间的代理光（颜色、强度、方向每帧从原灯同步），原灯只关掉阴影和光照，不改场景数据。
// 编辑视口和运行时共用这个控制器（Viewport 与 PlayRuntime 各自建一个实例，SceneView 也是各自的）。
import * as THREE from 'three/webgpu';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';

/** 阴影方案的最小配置：级数、贴图边长、最远覆盖距离；nearMapSize 可单独给第一级更高精度。档位配置（TierSettings['shadow']）天然兼容。 */
export type ShadowConfig = { cascades: number; mapSize: number; maxFar: number; nearMapSize?: number };

export class ShadowController {
  private proxy: THREE.DirectionalLight | null = null;
  private source: THREE.DirectionalLight | null = null;
  private csm: CSMShadowNode | null = null;
  private key = '';
  private projKey = '';
  private maxFar = 0;
  /** 接触偏移系数：normalBias = nbScale × texel，bias = -(sbScale × texel)/(far-near)。?nb / ?sb 可临时覆盖做 A/B */
  // 0.25 / 0.1 是按用户实际相机做 5 组 A/B 后的值：1 / 0.3 会在物体底边留下细亮边（接触漏光），
  // 0.25 / 0.1 既消掉亮线，又保留足够偏移避免自阴影条纹（近距贴脸与 300m 远距都复核过）。
  private nbScale = 0.25;
  private sbScale = 0.1;
  /** 第一级（近处）阴影贴图边长；低分辨率后端用它补接触处的采样精度，其余级仍用 cfg.mapSize */
  private nearMapSize = 0;
  private baseMapSize = 0;
  /** 每个可投影实体的世界包围盒：每级按深度范围筛选后收紧阴影相机（内容驱动覆盖） */
  private casterBoxes: THREE.Box3[] = [];
  /** ?noclip=1 只按内容定 maxFar、不收紧每级阴影相机（A/B 旋钮） */
  private clipEnabled = true;
  /** 合并后的内容框，只用于诊断 */
  private contentBox: THREE.Box3 | null = null;
  /** 当前生效的方式：single / csm / none */
  mode: 'single' | 'csm' | 'none' = 'none';
  cascades = 0;

  constructor(readonly scene: THREE.Scene, readonly root: THREE.Object3D) {}

  private findSource(): THREE.DirectionalLight | null {
    let found: THREE.DirectionalLight | null = null;
    this.root.traverse((o) => { const l = o as THREE.DirectionalLight; if (!found && l.isDirectionalLight && l.userData.attachment === 'light' && (l.castShadow || l.userData.aigeCsmSource)) found = l; });
    return found;
  }

  /** 每帧调用。fitSingle：单张阴影时的自适应函数（SceneView.fitShadows） */
  update(camera: THREE.Camera, cfg: ShadowConfig, fitSingle: (maxHalf: number) => void): void {
    const src = this.findSource();
    // maxFar 不进 key：编辑器拉远相机时它会连续变化，走 setMaxFar 增量更新，不能每帧重建 CSM
    const key = (src?.uuid ?? '') + '|' + cfg.cascades + '|' + cfg.mapSize + '|' + camera.uuid;
    if (key !== this.key) { this.key = key; this.rebuild(src, camera, cfg); }
    this.nearMapSize = cfg.nearMapSize ?? cfg.mapSize;
    this.baseMapSize = cfg.mapSize;
    this.setMaxFar(cfg.maxFar);
    // 相机 fov / aspect / near / far 变了要重新分割级联（CSMShadowNode 只在首次 setup 时算一次）
    const e = camera.projectionMatrix.elements;
    const pk = e[0] + '|' + e[5] + '|' + e[10] + '|' + e[14];
    if (pk !== this.projKey) { this.projKey = pk; if (this.csm?.camera) this.csm.updateFrustums(); }
    this.syncDepth(camera);
    if (this.mode === 'single') { fitSingle(cfg.maxFar); return; }
    if (this.mode !== 'csm' || !this.proxy || !this.source) return;
    // 同步颜色、强度、方向（原灯朝实体本地 -Y）
    const node = this.source.parent!;
    node.updateWorldMatrix(true, false);
    const dir = new THREE.Vector3(0, -1, 0).transformDirection(node.matrixWorld).normalize();
    this.proxy.color.copy(this.source.color);
    this.proxy.intensity = this.source.userData.aigeIntensity ?? 1;
    this.proxy.position.copy(dir).multiplyScalar(-1);
    this.proxy.target.position.set(0, 0, 0);
    this.proxy.updateMatrixWorld();
    this.proxy.target.updateMatrixWorld();
  }

  /** 接触偏移系数（A/B 用，默认按 texel 自适应） */
  setBiasScales(nb: number, sb: number): void {
    this.nbScale = Math.max(0, nb);
    this.sbScale = Math.max(0, sb);
  }

  /**
   * 内容驱动覆盖：给 CSM 一个「可投影实体」的世界空间包围盒，每级阴影相机只收紧到视锥与该框的交集。
   * three 的 _updateShadowBounds() 按每级视锥对角线铺正交阴影相机，相机 far=4000 而场景只有几百米时，
   * 最后一级 texel 会线性膨胀到十几米，远处物体投不出阴影。只收紧、不扩张，也不需要增加级数。
   */
  setClipEnabled(v: boolean): void { this.clipEnabled = v; }

  setCasterBoxes(boxes: THREE.Box3[]): void {
    this.casterBoxes = boxes.map((b) => b.clone());
    this.contentBox = null;
    for (const b of this.casterBoxes) {
      if (!this.contentBox) this.contentBox = b.clone();
      else this.contentBox.union(b);
    }
  }

  /** 覆盖距离随相机距离变化：只改 CSM 的分割，不重建光源和节点 */
  private setMaxFar(far: number): void {
    if (far === this.maxFar) return;
    this.maxFar = far;
    if (this.mode === 'csm' && this.csm) {
      this.csm.maxFar = far;
      if (this.csm.camera) this.csm.updateFrustums();
    }
  }

  /**
   * 级联越远，光空间包围盒越深，代理光和各级联克隆出来的阴影相机深度要同步放宽。
   * 偏移同样要**按每一级自己的贴图像素**换算，不能用固定值：three 的 shadow 节点把接收点沿世界法线推
   * normalBias，再把光空间深度加 bias（CSMShadowNode._init 还会把 bias 按级数 ×(i+1)）；绝对值偏大就会把
   * 阴影推离物体，接触处出现亮边（2026-12-11 修过的漏光问题在 CSM 路径上复发）。
   * 沿用 SceneView.fitShadows 验证过的换算：normalBias = 1 个 texel，bias = 0.3 个 texel 的归一化深度。
   */
  private syncDepth(camera: THREE.Camera): void {
    if (this.mode !== 'csm' || !this.csm || !this.proxy) return;
    const far = Math.max(250, this.maxFar * 2);
    const root = this.proxy.shadow.camera;
    if (root.far !== far) { root.far = far; root.updateProjectionMatrix(); }
    for (const [i, l] of this.csm.lights.entries()) {
      const sh = l.shadow;
      if (!sh) continue;
      // 第一级管接触处：软件渲染下给它更高的贴图精度，其余级保持低成本（每级贴图尺寸独立）
      const size = i === 0 ? this.nearMapSize : this.baseMapSize;
      if (sh.mapSize.x !== size) sh.mapSize.set(size, size);
      const cam = sh.camera;
      if (cam.far !== far) { cam.far = far; cam.updateProjectionMatrix(); }
    }
    // 收紧每级阴影相机到内容范围，再按收紧后的实际 texel 算偏移（顺序不能反）
    this.clipToContent(camera);
    for (const l of this.csm.lights) {
      const sh = l.shadow;
      if (!sh) continue;
      const cam = sh.camera;
      const texel = (cam.right - cam.left) / sh.mapSize.x;
      sh.normalBias = this.nbScale * texel;
      sh.bias = -(this.sbScale * texel) / (cam.far - cam.near);
    }
  }

  /**
   * 把每级正交阴影相机收紧到「该级视锥 ∩ 该级深度范围内的可投影实体」。
   * 先按每级的 CSM 分割深度筛实体（跨级的大物体会同时进相邻两级），再按 three 的 _updateLightMatrices
   * 同一套光空间矩阵：lookAt(光源位置, target, up) 的逆矩阵 = world→camera，取角点 XY 与当前边界求交。
   * 只收紧不扩张，保持方形与 texel 一致（CSM 用 texelWidth/texelHeight 做对齐，左右不对称会引起闪烁）。
   */
  private clipToContent(camera: THREE.Camera): void {
    if (!this.clipEnabled || !this.casterBoxes.length || !this.csm) return;
    const cam = (this.csm.camera as THREE.Camera | undefined) ?? camera;
    const worldToCam = new THREE.Matrix4().copy(cam.matrixWorld).invert();
    const splitFar = Math.min((cam as THREE.PerspectiveCamera).far, this.maxFar);
    const boxes = this.casterBoxes.map((b) => {
      const corners: THREE.Vector3[] = [], depths: number[] = [];
      for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) {
        const w = new THREE.Vector3(x, y, z);
        corners.push(w);
        depths.push(-w.clone().applyMatrix4(worldToCam).z);
      }
      return { corners, near: Math.min(...depths), far: Math.max(...depths) };
    });
    const up = new THREE.Vector3(0, 1, 0);
    for (const [i, l] of this.csm.lights.entries()) {
      const sh = l.shadow;
      if (!sh) continue;
      const prev = (this.csm.breaks[i - 1] ?? 0) * splitFar;
      const cur = (this.csm.breaks[i] ?? 1) * splitFar;
      const picked = boxes.filter((b) => b.far >= prev && b.near <= cur);
      if (!picked.length) continue; // 该级没有内容就保留原视锥范围
      const shadowCam = sh.camera as THREE.OrthographicCamera;
      l.updateMatrixWorld();
      l.target.updateMatrixWorld();
      const eye = new THREE.Vector3().setFromMatrixPosition(l.matrixWorld);
      const tgt = new THREE.Vector3().setFromMatrixPosition(l.target.matrixWorld);
      const worldToLight = new THREE.Matrix4().lookAt(eye, tgt, up).invert();
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const b of picked) for (const c of b.corners) {
        const v = c.clone().applyMatrix4(worldToLight);
        minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x);
        minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y);
      }
      const curHalf = (shadowCam.right - shadowCam.left) / 2;
      if (curHalf <= 0) continue;
      // 2 个 texel 余量防止接触处被裁；下限 2m 避免极小内容把阴影相机压成点
      const pad = 2 * (2 * curHalf) / sh.mapSize.x;
      const need = Math.max(2, Math.max(maxX - minX, maxY - minY) / 2 + pad);
      const half = Math.min(curHalf, need);
      // 窗口中心直接对内容中心：光位置由 three 按未收紧的全视锥算，内容中心可能离它很远，
      // clamp 到原窗口内会把内容整个排到窗口外（表现为近处阴影也消失）。
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const left = cx - half, right = cx + half, bottom = cy - half, top = cy + half;
      if (Math.abs(shadowCam.left - left) < 1e-4 && Math.abs(shadowCam.right - right) < 1e-4) continue;
      shadowCam.left = left; shadowCam.right = right; shadowCam.bottom = bottom; shadowCam.top = top;
      shadowCam.updateProjectionMatrix();
    }
  }

  private restoreSource(): void {
    const s = this.source;
    if (s) { s.castShadow = true; s.intensity = s.userData.aigeIntensity ?? s.intensity; delete s.userData.aigeCsmSource; }
    this.source = null;
  }

  private rebuild(src: THREE.DirectionalLight | null, camera: THREE.Camera, cfg: ShadowConfig): void {
    this.csm?.dispose();
    this.csm = null;
    if (this.proxy) { this.proxy.target.removeFromParent(); this.proxy.removeFromParent(); this.proxy.dispose(); this.proxy = null; }
    this.restoreSource();
    this.cascades = 0;
    this.maxFar = 0;
    if (!src) { this.mode = 'none'; return; }
    if (cfg.cascades <= 1) {
      src.shadow.mapSize.set(cfg.mapSize, cfg.mapSize);
      src.shadow.map?.dispose(); src.shadow.map = null;
      this.mode = 'single';
      this.cascades = 1;
      return;
    }
    const p = new THREE.DirectionalLight(src.color, src.intensity);
    p.name = 'aige-csm-light';
    p.castShadow = true;
    p.shadow.mapSize.set(cfg.mapSize, cfg.mapSize);
    // 偏移：CSM 每一级按 (级数 + 1) 倍放大 bias；normalBias 是世界单位，地面斜照时主要靠它消除条纹
    p.shadow.bias = -0.0005;
    p.shadow.normalBias = 0.05;
    p.shadow.camera.near = 1;
    p.shadow.camera.far = Math.max(250, cfg.maxFar * 2);
    const csm = new CSMShadowNode(p, { cascades: cfg.cascades, maxFar: cfg.maxFar, mode: 'practical', lightMargin: 60 });
    // fade 的最后一级在归一化深度接近 1 时把阴影渐隐到 0；编辑器场景内容稀疏时，远处物体正好落在
    // 这段渐隐区，表现为「远处阴影消失」。关闭后级联边界是硬切，但覆盖完整，接触处精度由 nearMapSize 保证。
    csm.fade = false;
    p.shadow.shadowNode = csm;
    this.scene.add(p, p.target);
    src.userData.aigeIntensity = src.intensity;
    src.userData.aigeCsmSource = true;
    src.castShadow = false;
    src.intensity = 0;
    this.source = src;
    this.proxy = p;
    this.csm = csm;
    this.mode = 'csm';
    this.cascades = cfg.cascades;
    this.maxFar = cfg.maxFar;
    void camera;
  }

  /** 诊断用：当前方式、级数、最远覆盖距离与分割点（0~1） */
  info(): {
    mode: string; cascades: number; maxFar: number; breaks: number[]; cameraFar: number; shadowFar: number; mapSize: number;
    fade: boolean; contentBox: { min: number[]; max: number[] } | null;
    levels: { half: number; texel: number; mapSize: number; bias: number; normalBias: number; far: number }[];
  } | null {
    return {
      mode: this.mode, cascades: this.cascades, maxFar: this.maxFar, fade: this.csm?.fade ?? false,
      contentBox: this.contentBox ? { min: this.contentBox.min.toArray(), max: this.contentBox.max.toArray() } : null,
      breaks: this.csm ? [...this.csm.breaks] : [], cameraFar: (this.csm?.camera as THREE.PerspectiveCamera | undefined)?.far ?? 0,
      shadowFar: (this.proxy?.shadow.camera as THREE.OrthographicCamera | undefined)?.far ?? 0, mapSize: this.proxy?.shadow.mapSize.x ?? 0,
      levels: (this.csm?.lights ?? []).flatMap((l) => {
        const sh = l.shadow;
        if (!sh) return [];
        const cam = sh.camera, texel = (cam.right - cam.left) / sh.mapSize.x;
        return [{ half: cam.right, texel, mapSize: sh.mapSize.x, bias: sh.bias, normalBias: sh.normalBias, far: cam.far }];
      })
    };
  }

  dispose(): void {
    this.csm?.dispose();
    if (this.proxy) { this.proxy.target.removeFromParent(); this.proxy.removeFromParent(); this.proxy.dispose(); }
    this.restoreSource();
    this.proxy = null; this.csm = null; this.key = ''; this.projKey = ''; this.maxFar = 0;
    this.mode = 'none'; this.cascades = 0;
  }
}
