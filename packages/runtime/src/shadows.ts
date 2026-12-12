// 平行光阴影（docs/04 第 7 节）：档位 cascades = 1 时用单张阴影贴图，范围随视野自适应（SceneView.fitShadows）；
// cascades ≥ 2 时用级联阴影（three 的 CSMShadowNode）。CSM 要求光源在世界空间，所以运行时为第一盏投射阴影的平行光
// 建一盏世界空间的代理光（颜色、强度、方向每帧从原灯同步），原灯只关掉阴影和光照，不改场景数据。
import * as THREE from 'three/webgpu';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import type { TierSettings } from './perf';

export class ShadowController {
  private proxy: THREE.DirectionalLight | null = null;
  private source: THREE.DirectionalLight | null = null;
  private csm: CSMShadowNode | null = null;
  private key = '';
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
  update(camera: THREE.Camera, s: TierSettings, fitSingle: (maxHalf: number) => void): void {
    const src = this.findSource();
    const key = (src?.uuid ?? '') + '|' + s.shadow.cascades + '|' + s.shadow.mapSize + '|' + s.shadow.maxFar + '|' + camera.uuid;
    if (key !== this.key) { this.key = key; this.rebuild(src, camera, s); }
    if (this.mode === 'single') { fitSingle(s.shadow.maxFar); return; }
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

  private restoreSource(): void {
    const s = this.source;
    if (s) { s.castShadow = true; s.intensity = s.userData.aigeIntensity ?? s.intensity; delete s.userData.aigeCsmSource; }
    this.source = null;
  }

  private rebuild(src: THREE.DirectionalLight | null, camera: THREE.Camera, s: TierSettings): void {
    this.csm?.dispose();
    this.csm = null;
    if (this.proxy) { this.proxy.target.removeFromParent(); this.proxy.removeFromParent(); this.proxy.dispose(); this.proxy = null; }
    this.restoreSource();
    this.cascades = 0;
    if (!src) { this.mode = 'none'; return; }
    if (s.shadow.cascades <= 1) {
      src.shadow.mapSize.set(s.shadow.mapSize, s.shadow.mapSize);
      src.shadow.map?.dispose(); src.shadow.map = null;
      this.mode = 'single';
      this.cascades = 1;
      return;
    }
    const p = new THREE.DirectionalLight(src.color, src.intensity);
    p.name = 'aige-csm-light';
    p.castShadow = true;
    p.shadow.mapSize.set(s.shadow.mapSize, s.shadow.mapSize);
    // 偏移：CSM 每一级按 (级数 + 1) 倍放大 bias；normalBias 是世界单位，地面斜照时主要靠它消除条纹
    p.shadow.bias = -0.0005;
    p.shadow.normalBias = 0.05;
    p.shadow.camera.near = 1;
    p.shadow.camera.far = 250;
    const csm = new CSMShadowNode(p, { cascades: s.shadow.cascades, maxFar: s.shadow.maxFar, mode: 'practical', lightMargin: 60 });
    csm.fade = true; // 级联之间渐变过渡，避免分界线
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
    this.cascades = s.shadow.cascades;
    void camera;
  }

  dispose(): void {
    this.csm?.dispose();
    if (this.proxy) { this.proxy.target.removeFromParent(); this.proxy.removeFromParent(); this.proxy.dispose(); }
    this.restoreSource();
    this.proxy = null; this.csm = null; this.key = '';
  }
}