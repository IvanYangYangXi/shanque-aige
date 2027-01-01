import { translate, currentText } from './i18n';
// 视口控制器：渲染、相机、点选、变换手柄、选中描边、Play、截图。只读 store，修改一律通过 actions 走命令总线。
import { selectCurvePoint, useCurveSelection } from './curve-selection';
import * as THREE from 'three/webgpu';
import { convertToTexture, mrt, normalView, output, packNormalToRGB, renderOutput, sample, uniform, unpackRGBToNormal, vec4, velocity } from 'three/tsl';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { outline } from 'three/addons/tsl/display/OutlineNode.js';
import { ao as gtao } from 'three/addons/tsl/display/GTAONode.js';
import { ssao } from 'three/addons/tsl/display/SSAONode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import type { EntityData, SceneDoc, UiDoc } from '@aige/core';

import { type CameraCut, type PropertyPath, motionPose, type MotionKey } from '@aige/core';
import { ColorGrade, AssetLibrary, contactScenePass, bindKeyboard, BLOOM_LEVELS, createRenderer, EDITOR_UI_SAFE_TOP, paintDom, PlayRuntime, applyTransform, readTransform, SceneView, ShadowController, type AssetInfo, type PlaySession, type RendererInfo, type ScriptBundle, type ScriptHostCallbacks, type ShadowConfig, type Tier } from '@aige/runtime';
import type { InputConfig } from '@aige/core';
import { getRpc } from './actions';
import { camSpeedLabel, EditorCamera, guardViewport } from './camera';
import { get, set, useStore, addLocalLog, toast } from './store';
import { attachWorldTools } from './world-tools';
import { attachTwoD, is2D, twoDEditor } from './two-d-editor';
import { currentDevice, useDevice } from './device-preview';
import { paintDeviceMask } from '@aige/runtime';
import { DEFAULT_GFX_MODE, GFX_LABEL, LOW_GFX_PIXEL_BUDGET, isGfxMode, loadGfxMode, resolveLowGfx, saveGfxMode, type GfxMode } from './gfx-mode';

/** 有显卡时的阴影贴图边长；CPU 软件渲染下 2048² 的阴影 pass 比主画布还贵，降到 512²（16 倍像素减少） */
const SHADOW_MAP_SIZE = 2048;
const SOFTWARE_SHADOW_MAP_SIZE = 512;
/** 软件渲染下「交互期间」的绘制像素预算：CPU 填充成本与像素数成正比，拖动相机时临时降采样，停下立即恢复完整画质 */
const INTERACTIVE_PIXEL_BUDGET = 200_000;
/** 编辑视口 CSM 级数按后端适配：软件渲染少一级，真实显卡 3 级。级数属于后端适配，不是画质档位。 */
const EDITOR_CSM_CASCADES = { software: 2, gpu: 3 };

export interface ViewportCallbacks {
  onPick(id: string | null, additive: boolean): void;
  onTransformCommit(id: string, t: { pos: number[]; rot: number[]; scale: number[] }, mode: string): Promise<void>;
  /** 重新拉取资产列表（渲染时遇到列表里还没有的资产 GUID） */
  refreshAssets?(): Promise<void>;
  /** 运行中切换场景时读取场景数据 */
  loadScene?(scene: string): Promise<SceneDoc>;
}

const DEG = Math.PI / 180;

/** 资产 URL：按路径分段编码，带版本参数避免缓存旧文件 */
export function assetUrl(a: { path: string; version: string }): string {
  return '/project/' + a.path.split('/').map(encodeURIComponent).join('/') + '?v=' + encodeURIComponent(a.version);
}

/** 自己和所有上级都可见（大纲里隐藏的对象不显示手柄和描边） */
function isShown(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

/** 软件渲染器的名字：SwiftShader（Chromium）、llvmpipe / softpipe（Mesa）、Microsoft Basic Render Driver（Windows） */
const SOFTWARE_GPU = /swiftshader|llvmpipe|softpipe|basic render|software rasterizer/i;

export class Viewport {
  renderer!: THREE.WebGPURenderer;
  readonly assets: AssetLibrary;
  readonly view: SceneView;
  readonly camera = new THREE.PerspectiveCamera(50, 1, 0.05, 4000);
  cam!: EditorCamera;
  gizmo!: TransformControls;
  /** 运行时外壳（渲染管线、档位、音频、UI、调试，docs/04 第 7、9 节） */
  playRt: PlayRuntime | null = null;
  /** 编辑视口的级联阴影控制器（低画质关阴影时销毁；运行时用的是 PlayRuntime 自己的实例） */
  editorShadows: ShadowController | null = null;
  /** 接触偏移系数：?nb / ?sb 可临时覆盖做 A/B，默认 normalBias=0.25 texel、bias=0.1 texel 的归一化深度 */
  private biasScales = { nb: 0.25, sb: 0.1 };
  /** ?nearshadow= 指定第一级阴影贴图边长（测试旋钮），0 表示按后端自动选 */
  private nearShadowOverride = 0;
  /** 内容驱动覆盖：可投影实体的世界空间包围盒，按 doc / 组件版本缓存，交互期每帧重算（Gizmo 拖动跟着变） */
  private casterDoc: unknown = null;
  private casterVer = -1;
  private casterBoxes: THREE.Box3[] = [];
  /** ?nocontent=1 关闭内容驱动覆盖，回到按相机几何算 maxFar；?noclip=1 只定 maxFar 不收紧阴影相机（A/B 旋钮） */
  private contentDriven = true;
  private clipDriven = true;
  private aoKnobs = { denoise: true, samples: 16 };
  get play(): PlaySession | null { return this.playRt?.session ?? null; }
  private rinfo!: RendererInfo;
  private scenePass?: ReturnType<typeof contactScenePass>;
  private pipeline: THREE.RenderPipeline | null = null;
  /** 后处理结构 key（AO / AA / Bloom / 描边）；参数变化只改 uniform，不重建节点图 */
  /** 当前后处理结构 key（诊断用：可确认 AO 与接触阴影是否同时生效） */
  pipelineKey = '';
  private aoRadiusUniforms: { u: { value: number } }[] = [];
  private outlined: THREE.Object3D[] = [];
  private grid = new THREE.GridHelper(40, 40, 0x4a5160, 0x2f343d);
  private raf = 0;
  private last = performance.now();
  /** 画质模式：normal / auto / low，默认正常画质，选择记在 localStorage（gfx-mode.ts） */
  gfxMode: GfxMode = DEFAULT_GFX_MODE;
  /** 这个页面是否没拿到显卡（软件渲染） */
  software = false;
  /** 当前是否处于低画质编辑（auto 时由 software 决定） */
  lowGfx = false;
  /** 低画质编辑的分辨率倍率；0 表示按像素预算自动算 */
  private lowGfxScale = 0;
  /** 当前已设到 renderer 的像素比（动态分辨率用） */
  private appliedRatio = 0;
  /** 分辨率或画质变了：下一帧必须重画一次 */
  private forceDraw = false;
  /** 按需渲染：到这个时间之前每帧都画；之后只在相机变化、数据变化或每秒一次时画 */
  private busyUntil = 0;
  private lastDrawAt = 0;
  private lastCam = new THREE.Matrix4();
  private last2D = 0;
  private frames = 0;
  /** 最近的帧间隔（毫秒），给 editor.stats 诊断用 */
  readonly frameTimes: number[] = [];
  /** 累计绘制帧数（诊断按需渲染是否生效） */
  draws = 0;
  /** 每次 renderOnce 的 JS 耗时（毫秒）：区分「JS 逻辑慢」和「浏览器合成 / 光栅化慢」 */
  readonly renderTimes: number[] = [];
  private fpsAt = performance.now();
  private size = { w: 0, h: 0 };
  private prevEntities = new Map<string, EntityData>();
  private unsub: (() => void)[] = [];
  private readonly poseHandle = new THREE.Object3D();
  readonly sideUpdates = new Set<()=>void>();
  shotPreview?:{cuts:CameraCut[];time:number};

  readonly propertyPreviews=new Map<string,Partial<Record<PropertyPath,number>>>();
  readonly cameraRecorders=new Map<string,(key:MotionKey)=>void>();
  private readonly pendingCameras=new Map<string,()=>void>();
  sideTarget?:THREE.Object3D;
  readonly trackPreviews = new Map<string,MotionKey>();
  private down: { x: number; y: number } | null = null;
  private disposed = false;
  private watchAt = 0;
  private streamPos = new THREE.Vector3();

  constructor(readonly container: HTMLElement, readonly canvas: HTMLCanvasElement, readonly cb: ViewportCallbacks) {
    const byGuid = () => new Map(get().assets.map((a) => [a.guid, a] as const));
    let cache = { list: get().assets, map: byGuid() };
    this.assets = new AssetLibrary({
      get: (g) => { if (cache.list !== get().assets) cache = { list: get().assets, map: byGuid() }; return cache.map.get(g) as AssetInfo | undefined; },
      url: assetUrl,
      // 产物（优化 glb、KTX2）由 Core 的 /cache/ 提供；带资产版本参数，产物更新后自动换新
      cacheUrl: (rel, a) => '/cache/' + rel.split('/').map(encodeURIComponent).join('/') + '?v=' + encodeURIComponent(a.version),
      refresh: () => this.cb.refreshAssets?.() ?? Promise.resolve(),
    });
    this.assets.onMaterialReplaced = (g) => this.view.refreshAssets([g]);
    this.view = new SceneView({ editor: true, assets: this.assets, onError: (m) => addLocalLog('error', m, 'editor') });
  }

  async init(): Promise<void> {
    // ?backend=webgl2 强制 WebGL2（验证 T0/T1 档位的渲染路径）
    const forceWebGL = new URLSearchParams(location.search).get('backend') === 'webgl2';
    // MSAA 4× 抗锯齿始终开：它属于画质，不由后端适配偷偷关掉（docs/05 第 3.0.2 节）。
    const rinfo = await createRenderer(this.canvas, { forceWebGL });
    const { renderer, backend, gpu } = rinfo;
    if (this.disposed) { renderer.dispose(); return; }
    this.renderer = renderer;
    await this.assets.useRenderer(renderer);
    // ?tier=T0～T3 强制档位（验证材质降级和贴图尺寸）；默认 T2
    const tier = new URLSearchParams(location.search).get('tier');
    if (tier === 'T0' || tier === 'T1' || tier === 'T2' || tier === 'T3') this.assets.setTier(tier);
    (window as unknown as { __aigeAssets?: AssetLibrary }).__aigeAssets = this.assets;
    this.rinfo = rinfo;
    // 软件渲染（页面没拿到显卡，例如某些远程桌面或宿主关闭了硬件加速）：所有绘制都由 CPU 完成。
    // 画质档位只管绘制精度和阴影；阴影贴图按后端能力选尺寸，空闲按需渲染对所有档位生效。
    // ?gfx=normal|auto|low 可临时强制，?pr=0.5 指定低画质分辨率倍率，?shadow=512 指定阴影贴图边长（测试用）。
    const qs = new URLSearchParams(location.search);
    this.software = SOFTWARE_GPU.test(gpu);
    const urlMode = qs.get('gfx');
    this.gfxMode = isGfxMode(urlMode) ? urlMode : loadGfxMode();
    const shadowSize = Number(qs.get('shadow')) || (this.software ? SOFTWARE_SHADOW_MAP_SIZE : SHADOW_MAP_SIZE);
    this.view.setShadowMapSize(shadowSize);
    const nb = Number(qs.get('nb')), sb = Number(qs.get('sb')), near = Number(qs.get('nearshadow'));
    this.biasScales = { nb: Number.isFinite(nb) && qs.has('nb') ? nb : 0.25, sb: Number.isFinite(sb) && qs.has('sb') ? sb : 0.1 };
    this.nearShadowOverride = Number.isFinite(near) && qs.has('nearshadow') ? near : 0;
    this.contentDriven = qs.get('nocontent') !== '1';
    // 横向收紧与 three 的 CSM 光矩阵配合会让阴影整体消失（画面 A/B 已确认），默认只按内容定 maxFar；?clip=1 可开实验
    this.clipDriven = qs.get('clip') === '1';
    const aoSamples = Number(qs.get('aosamples'));
    this.aoKnobs = {
      denoise: qs.get('aodenoise') !== '0',
      samples: Number.isFinite(aoSamples) && aoSamples > 0 ? Math.min(64, Math.round(aoSamples)) : 16
    };
    this.lowGfxScale = Number(qs.get('pr')) || 0;
    this.applyGfx(false);
    set({ stats: { ...get().stats, backend, gpu, fps: 0, software: this.software, lowGfx: this.lowGfx, gfxMode: this.gfxMode } });
    addLocalLog(this.software ? 'warn' : 'info', translate('渲染后端：') + backend + (gpu ? '（' + gpu + '）' : '') + (this.software ? translate('。这个页面没有用到显卡（软件渲染），阴影贴图已按后端能力降到') + ' ' + shadowSize + translate('²；画质可在「视口 ▾ → 画质」里改') : ''));

    this.grid.userData.editorOnly = true;
    (this.grid.material as THREE.Material).depthWrite = false;
    this.view.scene.add(this.grid);

    this.cam = new EditorCamera(this.camera, this.canvas);
    this.cam.set(new THREE.Vector3(0, 14, 14), new THREE.Vector3(0, 0, 0));
    // 菜单和状态栏都显示当前飞行速度；滚轮调速给一次提示，拖动滑块不刷屏
    set({ stats: { ...get().stats, camSpeed: this.cam.speed } });
    this.cam.onChange = () => this.movePilot();
    this.cam.onFinish = () => { void this.flushPilot(); };
    this.cam.onSpeedChange = (s, source) => {
      set({ stats: { ...get().stats, camSpeed: s } });
      if (source === 'wheel') toast(translate('飞行速度') + ' ' + camSpeedLabel(s) + ' m/s');
    };

    const gizmo = new TransformControls(this.camera, this.canvas);
    gizmo.setSize(0.9);
    this.bindTransform(gizmo);
    this.view.scene.add(gizmo.getHelper());
    this.gizmo = gizmo;

    // 后处理（选中描边 / AO / AA / Bloom）在 syncPipeline() 里按渲染设置组装；全关时直接渲染，没有额外开销

    // 运行中、焦点不在输入框里时，键盘鼠标交给游戏的输入动作（settings/input.json）
    const typing = () => { const a = document.activeElement as HTMLElement | null; return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable); };
    this.unsub.push(bindKeyboard(this.canvas, () => this.play?.world?.input ?? null, () => !typing()));
    this.unsub.push(guardViewport(this.canvas));
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointerup', this.onPointerUp);

    this.syncDoc(get().doc, true);
    this.unsub.push(useStore.subscribe((s, prev) => {
      if (s.doc !== prev.doc) this.syncDoc(s.doc, s.scene !== prev.scene || !prev.doc);
      if (s.selection !== prev.selection || s.doc !== prev.doc || s.tool !== prev.tool || s.space !== prev.space || s.playing !== prev.playing || s.gameView !== prev.gameView) this.syncGizmo();
      if (s.viewSettings !== prev.viewSettings || s.gameView !== prev.gameView) this.applyViewSettings();
      if (s.selection !== prev.selection || s.doc !== prev.doc) this.syncOutline();
    }));
    this.syncGizmo();
    this.applyViewSettings();
    attachWorldTools(this);
    attachTwoD(this);
    // 按需渲染用：有输入或「画面相关」数据变化后 0.5 秒内保持每帧绘制。
    // 只看白名单：stats.fps 每秒刷新、toast / logs / watches 都是诊断或覆盖层数据，不能让空闲视口一直重画。
    const poke = () => { this.busyUntil = performance.now() + 500; };
    for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'wheel', 'keydown', 'keyup'] as const) this.canvas.addEventListener(ev, poke, { passive: true });
    window.addEventListener('keydown', poke, { passive: true });
    this.unsub.push(useCurveSelection.subscribe(poke));
    const RENDER_KEYS = ['doc', 'scene', 'project', 'selection', 'tool', 'space', 'playing', 'gameView', 'viewSettings', 'assets', 'componentsVersion'] as const;
    this.unsub.push(useStore.subscribe((s, prev) => { if (RENDER_KEYS.some((k) => s[k] !== prev[k])) poke(); }));
    this.raf = requestAnimationFrame(this.loop);
  }

  dispose(): void {
    this.switchCamera(null);
    for (const label of this.curveLabels) label.remove();
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    attachWorldTools(null);
    attachTwoD(null);
    for (const u of this.unsub) u();
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.cam?.dispose();
    this.poseHandle.removeFromParent();
    this.gizmo?.dispose();
    this.wire.dispose();
    this.highlightWire.dispose();
    this.playRt?.stop();
    this.editorShadows?.dispose();
    this.scenePass?.dispose();
    this.scenePass = undefined;
    this.pipeline?.dispose();
    this.renderer?.dispose();
  }

  /** 编辑视图当前用的相机：2D 模式是正交相机 */
  get viewCam(): THREE.Camera { const t = twoDEditor(); return t && is2D() ? t.camera : this.camera; }

  /** 菜单切换画质：立即生效、记住选择（URL 的 ?gfx= 是临时强制，不写进用户选择） */
  setGfxMode(mode: GfxMode): void {
    if (mode === this.gfxMode && this.lowGfx === resolveLowGfx(mode)) return;
    this.gfxMode = mode;
    saveGfxMode(mode);
    this.applyGfx(true);
  }

  private applyGfx(notify: boolean): void {
    if (!this.renderer) return;
    const low = resolveLowGfx(this.gfxMode);
    this.lowGfx = low;
    this.renderer.shadowMap.enabled = !low;
    // 低画质关阴影：把 CSM 代理光一并拆掉，原灯恢复；切回正常画质再建
    if (low) { this.editorShadows?.dispose(); this.editorShadows = null; }
    else if (!this.editorShadows) this.editorShadows = new ShadowController(this.view.scene, this.view.root);
    this.editorShadows?.setBiasScales(this.biasScales.nb, this.biasScales.sb);
    this.size = { w: 0, h: 0 }; // 下一帧按新模式重新设分辨率
    // 切档时直接显示目标档位的完整分辨率，不进入交互期动态分辨率
    this.busyUntil = 0;
    this.forceDraw = true;
    set({ stats: { ...get().stats, software: this.software, lowGfx: low, gfxMode: this.gfxMode } });
    if (notify) {
      const msg = translate('画质：') + currentText().label(GFX_LABEL[this.gfxMode]) + (low ? translate('（低画质编辑：16 万像素预算、关阴影）') : translate('（按设备分辨率、开阴影）'));
      toast(msg);
      addLocalLog('info', msg);
    }
  }

  /** 有变化：接下来 0.5 秒每帧重画（编辑视图的按需渲染，和画质档位无关） */
  motionPreview?: {id: string; key: MotionKey; commit?: (key: MotionKey)=>void};
  sequenceListener?:()=>void;
  readonly sideViews = new Set<() => void>();
  mainWire = false;
  private wire = new THREE.MeshBasicNodeMaterial({color:0x7399b6,wireframe:true,depthTest:false,depthWrite:false});
  private highlightWire = new THREE.MeshBasicNodeMaterial({color:0xffbf52,wireframe:true,depthTest:false,depthWrite:false,transparent:true});
  private wireBackground = new THREE.Color(0x111822);

  renderWire(camera:THREE.Camera) {
    const {scene,root,nodes}=this.view;
    const background=scene.background;
    const originals=new Map<THREE.Mesh,THREE.Mesh['material']>();
    const selected=new Set<THREE.Object3D | undefined>(get().selection.map(id=>nodes.get(id)?.node));
    // Only replace scene meshes for this pass. Keep gizmos and the other cameras intact.
    try {
      scene.background=this.wireBackground;
      root.traverseVisible(obj=>{
        if(!(obj instanceof THREE.Mesh) || obj.userData.editorOnly)return;
        let active=false;
        for(let p:THREE.Object3D|null=obj;p;p=p.parent){
          if(selected.has(p)){active=true;break;}
        }
        originals.set(obj,obj.material);
        obj.material=active?this.highlightWire:this.wire;
      });
      this.renderer.render(scene,camera);
    } finally {
      scene.background=background;
      originals.forEach((material,mesh)=>{mesh.material=material;});
    }
  }
  poke(): void { this.busyUntil = performance.now() + 500; }

  /** 2D / 3D 视图切换后：手柄相机、网格、选中描边 */
  twoDChanged(): void {
    if (is2D()) this.switchCamera(null);
    if (this.gizmo) this.gizmo.camera = this.viewCam;
    this.applyViewSettings();
    this.syncGizmo();
    this.poke();
  }

  private freeView?: { eye: THREE.PerspectiveCamera; target: THREE.Vector3 };
  private pilotDirty = false;
  private pilotTimer?: number;
  private writing?: Promise<void>;

  switchCamera(id: string | null, save = true) {
    if (get().pilotId === id || !this.cam || get().playing) return;
    if (id && (is2D() || !this.view.nodes.get(id)?.components.Camera)) return;
    if (save) void this.flushPilot();
    else { window.clearTimeout(this.pilotTimer); this.pilotDirty = false; }
    if (id && !this.freeView) this.freeView = {eye:this.camera.clone(),target:this.cam.target.clone()};
    set({pilotId:id,pilotLocked:false});
    this.cam.disabled = is2D();
    if (id) this.syncPilot(true);
    else if (this.freeView) {
      const {eye,target} = this.freeView;
      this.camera.position.copy(eye.position);
      this.camera.quaternion.copy(eye.quaternion);
      this.cam.target.copy(target);
      this.setLens(eye);
      this.freeView = undefined;
    }
    this.syncGizmo();
    this.poke();
  }

  lockPilot(locked:boolean) {
    if (!get().pilotId) return;
    void this.flushPilot();
    this.cam.disabled = locked;
    set({pilotLocked:locked});
  }

  private setLens(lens:THREE.PerspectiveCamera) {
    this.camera.fov = lens.fov;
    this.camera.near = lens.near;
    this.camera.far = lens.far;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  private syncPilot(force = false) {
    const id = get().pilotId;
    if (!id) return;
    const node = this.view.nodes.get(id)?.node;
    const lens = node?.children.find(c=>c.userData.attachment==='camera');
    if (!node || !(lens instanceof THREE.PerspectiveCamera)) {
      this.switchCamera(null,false);
      return;
    }
    this.setLens(lens);
    if (!force && this.pilotDirty) { this.movePilot(); return; }
    if (!force && this.writing) return;
    const distance = force ? 10 : Math.max(.3,this.cam.target.distanceTo(this.camera.position));
    lens.getWorldPosition(this.camera.position);
    lens.getWorldQuaternion(this.camera.quaternion).normalize();
    this.camera.updateMatrixWorld();
    this.camera.getWorldDirection(this.cam.target).multiplyScalar(distance).add(this.camera.position);
    this.poke();
  }

  // Convert a piloted world-space lens back into the local offsets stored by the clip.
  driveTracked(id:string,eye:THREE.PerspectiveCamera,busy:boolean){
    const key=this.trackPreviews.get(id);
    const node=this.view.nodes.get(id)?.node;
    if(!key || !node)return false;
    const record=this.cameraRecorders.get(id);
    if(!record)return true;
    const pose=new THREE.Object3D();
    pose.position.copy(eye.position);
    pose.quaternion.copy(eye.quaternion);
    if(node.parent){
      node.parent.worldToLocal(pose.position);
      pose.quaternion.premultiply(node.parent.getWorldQuaternion(new THREE.Quaternion()).invert());
    }
    const a=readTransform(node),b=readTransform(pose);
    const near=(val:number,prev:number)=>val+360*Math.round((prev-val)/360);
    const next={...key,x:b.pos[0]-a.pos[0],y:b.pos[1]-a.pos[1],z:b.pos[2]-a.pos[2],
      rx:near(b.rot[0]-a.rot[0],key.rx),ry:near(b.rot[1]-a.rot[1],key.ry),rz:near(b.rot[2]-a.rot[2],key.rz)};
    this.trackPreviews.set(id,next);
    if(this.motionPreview?.id===id){this.motionPreview.key=next;this.syncGizmo();}
    this.pendingCameras.set(id,()=>record(next));
    if(!busy)this.finishTracked(id);
    this.poke();
    return true;
  }

  finishTracked(id:string){
    const commit=this.pendingCameras.get(id);
    this.pendingCameras.delete(id);
    commit?.();
  }

  private movePilot() {
    const {pilotId, pilotLocked} = get();
    if (!pilotId || pilotLocked) return;
    if(this.driveTracked(pilotId,this.camera,this.cam.busy))return;
    const node = this.view.nodes.get(pilotId)?.node;
    if (!node) return;
    node.position.copy(this.camera.position);
    node.quaternion.copy(this.camera.quaternion);
    if (node.parent) {
      node.parent.worldToLocal(node.position);
      const parentRotation = node.parent.getWorldQuaternion(new THREE.Quaternion()).normalize();
      node.quaternion.premultiply(parentRotation.invert());
    }
    node.updateMatrixWorld(true);
    this.pilotDirty = true;
    window.clearTimeout(this.pilotTimer);
    if (!this.cam.busy) this.pilotTimer = window.setTimeout(()=>void this.flushPilot(),250);
  }

  flushPilot() {
    window.clearTimeout(this.pilotTimer);
    const id = get().pilotId;
    if(id)this.finishTracked(id);
    const node = id && this.view.nodes.get(id)?.node;
    if (!this.pilotDirty || !id || !node) return this.writing;
    this.pilotDirty = false;
    const pending = this.cb.onTransformCommit(id,readTransform(node),'pilot');
    this.writing = pending;
    void pending.finally(()=>{
      if (this.writing !== pending) return;
      this.writing = undefined;
      if (get().pilotId === id && !this.pilotDirty) this.syncPilot();
    });
    return pending;
  }

  // ---------- 场景同步 ----------
  private syncDoc(doc: SceneDoc | null, full: boolean): void {
    if (full || !doc) this.switchCamera(null,false);
    if (!doc) return;
    if (full) {
      this.view.load(doc);
      this.prevEntities = new Map(doc.entities.map((e) => [e.id, e]));
    } else {
      const next = new Map(doc.entities.map((e) => [e.id, e]));
      for (const [id, e] of next) if (this.prevEntities.get(id) !== e) this.view.upsert(e);
      for (const id of this.prevEntities.keys()) if (!next.has(id)) this.view.remove(id);
      this.prevEntities = next;
      this.view.updateWorldSettings(doc);
    }
    this.syncPilot();
  }

  /** 视口设置和游戏视图：网格、编辑器图标、手柄 */
  private applyViewSettings(): void {
    const { viewSettings: vs, gameView } = get();
    this.grid.visible = vs.grid && !gameView && !is2D();
    const t2 = twoDEditor();
    if (t2) t2.grid.visible = vs.grid && !gameView && is2D();
    this.view.setEditorOnlyVisible(vs.icons && !gameView);
  }

  /** 资产变化：清缓存，重建引用它们的实体 */
  assetsChanged(guids: string[]): void {
    const rebuild = this.assets.invalidate(guids);
    const doc = get().doc;
    if (doc) this.view.world?.updateSettings(doc, guids);
    this.view.refreshAssets([...new Set([...rebuild, ...guids])]);
  }

  setPreview(preview:Viewport['motionPreview']) {
    this.motionPreview=preview;
    if(!this.trackPreviews.size && get().pilotId && !this.pilotDirty && !this.cam?.busy)this.syncPilot();
    this.syncGizmo();
    this.poke();
  }

  private syncGizmo(): void {
    if (!this.gizmo) return;
    const { selection, tool, space, playing } = get();
    const node = selection.length === 1 ? this.view.nodes.get(selection[0]!)?.node : undefined;
    this.sideTarget=undefined;
    if (!node || !isShown(node) || tool === 'select' || playing || get().gameView) { this.gizmo.detach(); return; }
    this.gizmo.setMode(tool === 'move' ? 'translate' : tool === 'rotate' ? 'rotate' : 'scale');
    this.gizmo.setSpace(space);
    // 2D：只在 XY 平面移动、绕 Z 旋转，按像素或格子吸附
    const flat = is2D();
    this.gizmo.camera = this.viewCam;
    this.gizmo.showZ = !flat || tool === 'rotate';
    this.gizmo.showX = !flat || tool !== 'rotate';
    this.gizmo.showY = !flat || tool !== 'rotate';
    this.gizmo.setTranslationSnap(flat ? twoDEditor()?.snapStep() ?? null : null);
    this.gizmo.setRotationSnap(15 * DEG);
    const preview=this.motionPreview;
    let target:THREE.Object3D=node;
    if(preview && preview.id===selection[0]){
      if(!preview.commit){this.gizmo.detach();return;}
      target=this.poseHandle;
      target.userData.entityId=preview.id;
      if(target.parent!==node.parent)node.parent?.add(target);
      applyTransform(target,motionPose(readTransform(node),preview.key));
      target.updateMatrixWorld(true);
    } else if(this.poseHandle.parent && this.poseHandle.parent!==this.view.scene){
      // A hidden side-view helper can still update its matrices until the next draw.
      this.view.scene.add(this.poseHandle);
    }
    this.sideTarget=target;
    if(selection[0]===get().pilotId)this.gizmo.detach();
    else if(this.gizmo.object!==target)this.gizmo.attach(target);
  }

  private syncOutline(): void {
    this.outlined.length = 0;
    for (const id of get().selection) { const n = this.view.nodes.get(id)?.node; if (n && isShown(n)) this.outlined.push(n); }
    const selected = new Set(get().selection);
    for (const { id, node } of this.view.nodes.values()) {
      for (const child of node.children) {
        const guide = child.userData.boundsGuide as THREE.Object3D | undefined;
        if (guide) guide.visible = selected.has(id);
      }
    }
    this.view.twoD.setSelected(get().selection); // 选中的精灵退出合批、自己画（描边用）
  }

  // All viewports edit the same posed handle. The document transform stays at rest.
  bindTransform(control:TransformControls) {
    let dirty=false;
    control.addEventListener('mouseDown',()=>{dirty=false;});
    control.addEventListener('objectChange',()=>{
      dirty=true;
      this.poke();
      const preview=this.motionPreview;
      if(!preview || control.object!==this.poseHandle)return;
      const node=this.view.nodes.get(preview.id)?.node;
      if(!node)return;
      const base=readTransform(node);
      const {pos,rot,scale}=readTransform(this.poseHandle);
      const k=preview.key;
      const mode=control.getMode();
      if(mode==='translate')preview.key={...k,x:pos[0]-base.pos[0],y:pos[1]-base.pos[1],z:pos[2]-base.pos[2]};
      if(mode==='rotate'){
        const near=(value:number,prev:number)=>value+360*Math.round((prev-value)/360);
        preview.key={...k,rx:near(rot[0]-base.rot[0],k.rx),ry:near(rot[1]-base.rot[1],k.ry),rz:near(rot[2]-base.rot[2],k.rz)};
      }
      if(mode==='scale'){
        const ratios=scale.map((s,i)=>base.scale[i]?s/base.scale[i]!:k.scale);
        const axis=control.axis;
        const ratio=ratios[axis==='Y'?1:axis==='Z'?2:0]!;
        preview.key={...k,scale:Math.max(0,ratio)};
      }
    });
    control.addEventListener('mouseUp',()=>{
      if(!dirty || !control.object)return;
      dirty=false;
      const preview=this.motionPreview;
      if(control.object===this.poseHandle){
        if(preview)preview.commit?.(preview.key);
      } else {
        const id=control.object.userData.entityId;
        if(id)void this.cb.onTransformCommit(id,readTransform(control.object),control.getMode());
      }
    });
  }

  // ---------- 点选与拖放落点 ----------
  private onPointerDown = (e: PointerEvent) => {
    this.down = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
    this.canvas.focus();
  };

  private onPointerUp = (e: PointerEvent) => {
    if (e.button !== 0 || !this.down) return;
    const moved = Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y);
    this.down = null;
    if (moved > 4 || this.gizmo.dragging || this.gizmo.axis !== null || get().playing || this.cam.busy) return;
    this.cb.onPick(this.entityAt(e.clientX, e.clientY), e.ctrlKey || e.shiftKey);
  };

  private ray(clientX: number, clientY: number): THREE.Raycaster {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.viewCam);
    return ray;
  }

  entityAt(clientX: number, clientY: number): string | null {
    return this.pickAt(this.canvas,this.viewCam,clientX,clientY);
  }

  pickAt(canvas:HTMLCanvasElement, camera:THREE.Camera, clientX:number, clientY:number):string|null {
    const rect=canvas.getBoundingClientRect();
    const x=clientX-rect.left,y=clientY-rect.top;
    const wire=this.view.pickIcon(camera,rect.width,rect.height,x,y);
    if(wire)return wire;
    const ray=new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(2*x/rect.width-1,1-2*y/rect.height),camera);
    const hit=ray.intersectObjects(this.view.pickables(),false)[0];
    return (hit?.object.userData.pick as string | undefined) ?? null;
  }

  /** 拖放落点：优先落在物体表面，否则落在 y=0 平面；都没有就放在焦点处 */
  dropPoint(clientX: number, clientY: number): [number, number, number] {
    const t2 = twoDEditor();
    if (t2 && is2D()) { const w = t2.worldAt(clientX, clientY); const st = t2.snapStep() ?? 0.01; return [Math.round(w.x / st) * st, Math.round(w.y / st) * st, 0].map((n) => Math.round(n * 10000) / 10000) as [number, number, number]; }
    const ray = this.ray(clientX, clientY);
    const hit = ray.intersectObjects(this.view.pickables().filter((o) => !o.userData.editorOnly), false)[0];
    const p = hit?.point ?? ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    const v = p ?? this.cam.target;
    const r = (n: number) => Math.round(n * 100) / 100;
    return [r(v.x), r(v.y), r(v.z)];
  }

  // ---------- 相机 ----------
  focus(ids: string[] = get().selection): void {
    if (get().pilotId) this.switchCamera(null);
    const box = new THREE.Box3();
    for (const id of ids) { const n = this.view.nodes.get(id)?.node; if (n) box.expandByObject(n); }
    if (box.isEmpty()) {
      for (const id of ids) { const n = this.view.nodes.get(id)?.node; if (n) box.expandByPoint(n.getWorldPosition(new THREE.Vector3())); }
      if (box.isEmpty()) return;
      box.expandByScalar(1);
    }
    const t2 = twoDEditor();
    if (t2 && is2D()) t2.frame(box); else this.cam.frame(box);
  }

  setCameraPreset(preset: 'topdown' | 'top' | 'front' | 'home' | '2d' | '3d'): void {
    const t2 = twoDEditor();
    if (preset !== '3d') this.switchCamera(null);
    if (preset === '2d' || (preset === 'home' && is2D())) { t2?.setEnabled(true); t2?.frameAll(); return; }
    if (preset === '3d' || is2D()) t2?.setEnabled(false);
    if (preset !== '3d') this.cam.preset(preset);
  }

  /** 视口中心对着的地面点（新建物体放在这里） */
  groundTarget(): [number, number, number] {
    const t2 = twoDEditor();
    if (t2 && is2D()) return [Math.round(t2.center.x), Math.round(t2.center.y), 0];
    const t = this.cam.target;
    return [Math.round(t.x * 2) / 2, 0, Math.round(t.z * 2) / 2];
  }

  // ---------- Play ----------
  async startPlay(seed = 1, timeScale = 1, scripts: ScriptBundle | null = null, input?: InputConfig, scriptEvents?: Pick<ScriptHostCallbacks, 'onError' | 'onLog' | 'onApplied'>, opts: { paused?: boolean; uiDocs?: UiDoc[] } = {}): Promise<void> {
    const doc = get().doc;
    if (!doc) throw new Error(translate('场景还没有加载'));
    this.switchCamera(null);
    this.stopPlay();
    this.gizmo.detach();
    const tierParam = new URLSearchParams(location.search).get('tier');
    // PlayRuntime 外壳（渲染管线、档位、相机、动画音频 UI……）里面是 PlaySession（脚本、输入注入、求值、物理）
    this.playRt = await PlayRuntime.start(doc, {
      cloud: (await getRpc().call<{runtime?:import('@aige/core').CloudRuntimeConfig}>('cloud.settings')).runtime,
      seed, timeScale, assets: this.assets, scripts, input, scriptEvents, log: (level, msg) => addLocalLog(level, msg, 'runtime'),
      renderer: this.rinfo, container: this.container, canvas: this.canvas,
      assetUrl: (g) => { const a = get().assets.find((x) => x.guid === g); return a ? assetUrl(a) : null; },
      project: get().project?.name ?? 'project', scene: get().scene ?? 'scenes/main.scene.json',
      loadScene: this.cb.loadScene ? (s) => this.cb.loadScene!(s) : undefined,
      forceTier: /^T[0-3]$/.test(tierParam ?? '') ? (tierParam as Tier) : undefined,
      onTierChange: (t, reason) => toast(translate('性能档位') + ' ' + t + '：' + reason),
      // 游戏 UI 避开顶部的运行工具栏（暂停 / 单步 / 倍速）；设备预览时设备框已经在工具栏下面
      uiSafeTop: currentDevice() ? 0 : EDITOR_UI_SAFE_TOP,
      // 设备预览：按设备 DPR（再受档位上限约束）；软件渲染时仍守低画质的像素预算
      devicePixelRatio: () => this.deviceDpr(),
      pixelBudget: () => (this.lowGfx ? LOW_GFX_PIXEL_BUDGET : null),
      // 运行时阴影贴图：软件渲染下按后端能力封顶（TIER_SETTINGS 的档位值不变）
      shadowMapSizeCap: this.software ? SOFTWARE_SHADOW_MAP_SIZE : undefined,
      simulateTouch: !!currentDevice() && useDevice.getState().touch,
      paused: opts.paused,
      uiDocs: opts.uiDocs,
    });
    this.cam.noFly = true;
    this.canvas.focus();
    set({ playing: true, watches: {} });
  }

  stopPlay(): void {
    if (!this.playRt) return;
    this.playRt.stop();
    this.playRt = null;
    this.size = { w: 0, h: 0 };
    this.appliedRatio = 0;
    this.forceDraw = true;
    this.cam.noFly = false;
    set({ playing: false });
    this.syncGizmo();
  }

  snapshot(q: { ids?: string[]; components?: string[] }) {
    if (this.play) return { mode: 'play', ...this.play.snapshot(q) };
    const doc = get().doc;
    return { mode: 'edit', entities: (doc?.entities ?? []).filter((e) => !q.ids || q.ids.includes(e.id)).slice(0, 500) };
  }

  // ---------- 渲染循环 ----------
  /** 设备预览换了设备或外框大小变了：下一帧重新设分辨率；运行中同步像素比、UI 顶部安全区、模拟触屏 */
  deviceChanged(): void {
    this.size = { w: 0, h: 0 };
    this.appliedRatio = 0;
    this.poke();
    const rt = this.playRt;
    if (rt) {
      rt.ui.setSafeTop(currentDevice() ? 0 : EDITOR_UI_SAFE_TOP);
      rt.touch.simulate = !!currentDevice() && useDevice.getState().touch;
    }
  }

  /** 设备预览的像素比：手机 / 平板按设备 DPR；比例预设和自由按显示器（最多 2） */
  private deviceDpr(): number {
    const v = currentDevice();
    return v && v.kind !== 'ratio' ? v.dpr : Math.min(globalThis.devicePixelRatio || 1, 2);
  }

  private resize(): void {
    const w = Math.max(1, this.container.clientWidth), h = Math.max(1, this.container.clientHeight);
    if (w === this.size.w && h === this.size.h) return;
    this.size = { w, h };
    this.playRt?.refreshPixelRatio();
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    twoDEditor()?.resize(w, h);
  }

  /** 编辑视图的目标像素比。画质档位管持久精度；这里只做「交互期间」的临时调度，静止后恢复完整画质。 */
  private targetRatio(): number {
    const w = Math.max(1, this.size.w), h = Math.max(1, this.size.h);
    if (this.lowGfx) {
      // 低画质档：把绘制分辨率限制在预算内（预算内不降，最低 0.35 倍）
      return this.lowGfxScale || Math.max(0.35, Math.min(Math.min(this.deviceDpr(), 1), Math.sqrt(LOW_GFX_PIXEL_BUDGET / (w * h))));
    }
    const base = this.deviceDpr();
    if (!this.software || performance.now() >= this.busyUntil) return base;
    // 软件渲染交互期间：CPU 填充成本与像素数成正比，临时压到预算内；停下（busyUntil 到期）立即恢复
    return Math.max(0.5, Math.min(base, Math.sqrt(INTERACTIVE_PIXEL_BUDGET / (w * h))));
  }

  /** 目标像素比变了才动 renderer；返回是否变化（变化后必须重画一次） */
  private syncRatio(): boolean {
    if (this.playRt) return false;
    const r = this.targetRatio();
    if (Math.abs(r - this.appliedRatio) < 0.001) return false;
    this.appliedRatio = r;
    this.renderer.setPixelRatio(r);
    this.renderer.setSize(this.size.w, this.size.h, false);
    return true;
  }

  /** 编辑视图空闲画面不重画（每一帧都由 CPU/GPU 全量绘制，静止时纯浪费）；运行中照常每帧画。
   *  这是渲染调度，和画质档位无关：正常画质静止时同样不重画。 */
  private shouldDraw(now: number): boolean {
    if (this.playRt) return true;
    // 时域 AA 需要连续帧历史；「静止也逐帧渲染」也让动画 / 特效不冻结。二者共用同一个调度条件。
    const vs = get().viewSettings;
    if (vs?.continuous || vs?.aa === 'traa') return true;
    if (this.forceDraw) { this.forceDraw = false; return true; }
    this.camera.updateMatrixWorld();
    const camChanged = !this.camera.matrixWorld.equals(this.lastCam) || (twoDEditor()?.version ?? 0) !== this.last2D;
    if (camChanged) { this.lastCam.copy(this.camera.matrixWorld); this.last2D = twoDEditor()?.version ?? 0; this.busyUntil = now + 500; }
    return now < this.busyUntil || now - this.lastDrawAt > 1000;
  }

  private activeCurve?:THREE.Object3D;
  private curveLabels:HTMLButtonElement[]=[];
  private syncCurveLabels() {
    const {selection,doc,gameView}=get();
    const id=selection.length===1?selection[0]:undefined;
    const node=id && !gameView && !this.playRt && !is2D()?this.view.nodes.get(id)?.node:undefined;
    const curve=node?.children.find(c=>c.userData.selectAnchor);
    if (this.activeCurve!==curve) this.activeCurve?.userData.selectAnchor(-1);
    this.activeCurve=curve;
    const focus=useCurveSelection.getState();
    const data=curve?doc?.entities.find(e=>e.id===id)?.components.Spline as import('@aige/core').RoadData|undefined:undefined;
    const selectedIndex=focus.id===id?focus.index:0;
    const locked=(selectedIndex===0 && data?.startJunction)||(selectedIndex===(data?.points?.length??0)-1 && data?.endJunction);
    curve?.userData.selectAnchor(locked?-1:selectedIndex);
    let count=0;
    if (id && node && isShown(node)) {
      const spline=data;
      const active=useCurveSelection.getState();
      for (const group of node.children) {
        if (!group.visible || !group.userData.editorOnly) continue;
        for (const marker of group.children) {
          const h=marker.userData.handle;
          if (!h || h.axis || h.side || h.component==='RegionVolume') continue;
          const port=h.component==='RoadJunction', index=h.index as number;
          const first=!spline?.closed && index===0;
          const last=!spline?.closed && index===(spline?.points?.length??0)-1;
          const selected=(active.id===id?active.index:0)===index;
          if (!port && !first && !last && !selected) continue;
          const p=marker.getWorldPosition(new THREE.Vector3()).project(this.camera);
          if (Math.abs(p.z)>1 || Math.abs(p.x)>1 || Math.abs(p.y)>1) continue;
          let label=this.curveLabels[count++];
          if (!label) {
            label=document.createElement('button');
            label.className='curve-pin';
            this.container.appendChild(label);
            this.curveLabels.push(label);
          }
          const text=port?translate('入口') + ' '+(index+1):first?translate('起点'):last?translate('终点'):translate('控制点编号')+(index+1);
          if (label.textContent!==text) label.textContent=text;
          label.dataset.kind=port?'port':first?'start':last?'end':'point';
          label.setAttribute('aria-pressed',String(selected));
          label.style.left=(p.x+1)*50+'%';
          label.style.top=(1-p.y)*50+'%';
          if(!port) label.style.marginLeft='32px'; else label.style.marginLeft='';
          label.onclick=()=>selectCurvePoint(id,index);
        }
      }
    }
    while (this.curveLabels.length>count) this.curveLabels.pop()!.remove();
  }

  private renderOnce(): void {
    this.syncCurveLabels();
    this.draws++;
    if (this.playRt) {
      const camera = this.playRt.activeCamera(this.camera);
      if (camera instanceof THREE.PerspectiveCamera && camera !== this.camera) {
        camera.aspect = this.size.w / this.size.h;
        camera.updateProjectionMatrix();
      }
      this.playRt.render(this.camera);
      return;
    }
    const t2 = twoDEditor();
    if (t2 && is2D()) { this.renderer.render(this.view.scene, t2.camera); return; }
    this.sequenceListener?.();
    this.updateShadows();
    if (this.sideViews.size) {
      const helper = this.gizmo.getHelper();
      const visible = helper.visible;
      helper.visible = false;
      try { for (const draw of this.sideViews) draw(); }
      finally { helper.visible = visible; }
    }
    if(this.mainWire && !get().gameView){ this.renderWire(this.camera); return; }
    this.syncPipeline();
    if (this.pipeline) this.pipeline.render();
    else this.renderer.render(this.view.scene, this.camera);
  }

  private makeSsao(depthTex: unknown, sceneNormal: unknown): unknown {
    const aoPass = ssao(depthTex as never, sceneNormal as never, this.camera);
    aoPass.resolutionScale = 0.5;
    aoPass.intensity.value = 1;
    this.aoRadiusUniforms.push({ u: aoPass.radius as unknown as { value: number } });
    return aoPass.getTextureNode().r;
  }

  /**
   * 编辑视口的后处理栈，与运行时 post.ts 同一套 three TSL 节点。
   * 结构变化（AO 类型 / 接触阴影 / 降噪 / AA / Bloom / 是否有选中描边）才重建节点图；AO 半径这类参数只改 uniform。
   * 全关时 pipeline 为 null，直接 renderer.render，MSAA 4× 与按需渲染都不受影响。
   */
  private grade = new ColorGrade();
  private syncPipeline(): void {
    const s = get();
    const vs = s.viewSettings;
    const wantOutline = !!vs.outline && !s.gameView && this.outlined.length > 0;
    const wantAo = vs.ao !== 'off';
    const denoiseOn = vs.aoDenoise && this.aoKnobs.denoise;
    const grading = this.grade.update(this.view.volumes, this.camera);
    const key = [vs.ao, vs.aa, vs.bloom, wantOutline, vs.contact, denoiseOn].join('|') + (grading ? '|grade'+this.grade.key : '');
    // AO 半径这类参数只改 uniform，不重建节点图
    for (const x of this.aoRadiusUniforms) x.u.value = vs.aoRadius;
    // three 的 TRAANode 明确要求 MSAA 必须关闭；切回其它 AA 立刻恢复 4×（画质档位与后端适配不变）
    const r = this.renderer as unknown as { _samples: number };
    const samples = vs.aa === 'traa' ? 0 : 4;
    if (r._samples !== samples) r._samples = samples;
    if (key === this.pipelineKey) return;
    this.pipelineKey = key;
    this.scenePass?.dispose();
    this.scenePass = undefined;
    this.pipeline?.dispose();
    this.pipeline = null;
    this.aoRadiusUniforms = [];
    if (!wantAo && !vs.contact && vs.aa === 'msaa' && vs.bloom === 'off' && !wantOutline && !grading) return;
    const p = new THREE.RenderPipeline(this.renderer);
    const scenePass = this.scenePass = contactScenePass(this.view.scene, this.camera, vs.contact);
    const needVelocity = vs.aa === 'traa';
    // velocity MRT 给 TRAA 做时域重投影；AO 另需 normal MRT，两者可同时挂
    const normalMRT = packNormalToRGB(normalView);
    if (wantAo && needVelocity) scenePass.setMRT(mrt({ output, normal: normalMRT, velocity }));
    else if (wantAo) scenePass.setMRT(mrt({ output, normal: normalMRT }));
    else if (needVelocity) scenePass.setMRT(mrt({ output, velocity }));
    const sceneColor = scenePass.getTextureNode('output');
    let color = sceneColor as unknown as ReturnType<typeof vec4>;
    if (wantAo) {
      const normalTex = scenePass.getTextureNode('normal');
      const sceneNormal = sample((uv) => unpackRGBToNormal(normalTex.sample(uv)));
      const depthTex = scenePass.getTextureNode('depth');
      const aoValues: unknown[] = [];
      if (vs.ao === 'gtao-half' || vs.ao === 'gtao-full') {
        const aoPass = gtao(depthTex, sceneNormal, this.camera);
        aoPass.resolutionScale = vs.ao === 'gtao-half' ? 0.5 : 1;
        aoPass.samples.value = this.aoKnobs.samples;
        const rawAo = aoPass.getTextureNode();
        // GTAONode 只有 16 个方向/步采样且不做空间降噪：转动视角时斜面和地面会显出密集噪点。
        // three 的 DenoiseNode 就是给这类 raw AO 用的深度/法线感知泊松降噪（SSAO 节点自带，GTAO 没有）。
        if (denoiseOn) {
          // @types/three 把 DenoiseNode 的 NodeObject 收敛成原类型，拿不到 swizzle 声明；运行时是 vec4 节点
          aoValues.push((denoise(rawAo, depthTex, sceneNormal, this.camera) as unknown as { r: unknown }).r);
        } else aoValues.push(rawAo.r);
      } else if (vs.ao === 'ssao') {
        aoValues.push(this.makeSsao(depthTex, sceneNormal));
      }
      for (const x of this.aoRadiusUniforms) x.u.value = vs.aoRadius;
      for (const ao of aoValues) color = vec4(color.rgb.mul(ao as never), color.a);
    }
    const b = BLOOM_LEVELS[vs.bloom];
    if (b) color = color.add(bloom(color, b.strength, b.radius, b.threshold)) as typeof color;
    if (grading) color = this.grade.apply(color);
    if (wantOutline) {
      const ol = outline(this.view.scene, this.camera, { selectedObjects: this.outlined, edgeThickness: uniform(1.0), edgeGlow: uniform(0.0) });
      const visible = uniform(new THREE.Color('#ffa630'));
      const hidden = uniform(new THREE.Color('#7a4a10'));
      color = color.add(ol.visibleEdge.mul(visible).add(ol.hiddenEdge.mul(hidden)).mul(uniform(2.5))) as typeof color;
    }
    if (vs.aa === 'traa') {
      // 时域重投影：beauty 用最终颜色（含 AO / Bloom / 描边），depth 与 velocity 来自同一 scenePass 的 MRT。
      // 依赖连续帧历史，shouldDraw() 已按 aa==='traa' 强制逐帧。
      color = traa(convertToTexture(color), scenePass.getTextureNode('depth'), scenePass.getTextureNode('velocity'), this.camera) as unknown as typeof color;
    }
    if (grading || vs.aa === 'fxaa' || vs.aa === 'smaa') {
      p.outputColorTransform = false;
      const out = grading ? this.grade.output(color) : renderOutput(color);
      p.outputNode = vs.aa === 'fxaa' ? fxaa(out) : vs.aa === 'smaa' ? smaa(out) : out;
    } else p.outputNode = color;
    this.pipeline = p;
  }

  /**
   * 编辑视口的阴影（docs/04 第 7 节）：和运行时一样用级联阴影，近处精细、远处分级覆盖。
   * 覆盖距离随「相机到焦点」放大，避免聚焦小物体后拉远时阴影被单张贴图的范围上限裁掉；
   * 级数按页面拿到的后端适配，贴图边长沿用 shadowMapSize（软件渲染 512²，真实显卡 2048²）。
   */
  /** 每个可投影实体一个世界包围盒：阴影覆盖范围由场景内容决定，不由相机 far=4000 的空视锥决定 */
  private casterBounds(): THREE.Box3[] {
    const s = get();
    const active = performance.now() < this.busyUntil;
    if (!active && this.casterDoc === s.doc && this.casterVer === s.componentsVersion) return this.casterBoxes;
    const boxes: THREE.Box3[] = [];
    this.view.root.updateMatrixWorld(true);
    this.view.root.traverseVisible((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.castShadow) return;
      const b = new THREE.Box3().expandByObject(m);
      if (!b.isEmpty()) boxes.push(b);
    });
    this.casterDoc = s.doc;
    this.casterVer = s.componentsVersion;
    this.casterBoxes = boxes;
    return boxes;
  }

  /** 内容框在相机空间的最远深度（-z）：CSM 的分割硬边界是 min(camera.far, maxFar)，超出的物体没有阴影 */
  private contentDepth(boxes: THREE.Box3[]): number {
    if (!boxes.length) return 0;
    this.camera.updateMatrixWorld();
    const inv = this.camera.matrixWorldInverse;
    let d = 0;
    for (const b of boxes) {
      for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) {
        d = Math.max(d, -new THREE.Vector3(x, y, z).applyMatrix4(inv).z);
      }
    }
    return d;
  }

  private updateShadows(): void {
    if (!this.editorShadows) { this.view.fitShadows(this.camera, this.cam.target); return; }
    const dist = this.camera.position.distanceTo(this.cam.target);
    const boxes = this.contentDriven ? this.casterBounds() : [];
    this.editorShadows.setClipEnabled(this.clipDriven);
    this.editorShadows.setCasterBoxes(boxes);
    // 覆盖距离 = max(焦点余量, 内容最远深度)：只看 2×dist 时，焦点后方更远的物体会落在 CSM 分割之外
    const dFar = this.contentDriven ? this.contentDepth(boxes) : 0;
    const cfg: ShadowConfig = {
      cascades: this.software ? EDITOR_CSM_CASCADES.software : EDITOR_CSM_CASCADES.gpu,
      mapSize: this.view.shadowMapSize,
      // 第一级管接触处：软件渲染下 512² 铺 67m 时 texel 0.1317m，物体底边会露出一条受光地面（亮线）。
      // 只把近处那一级提到 2048²（texel 0.0329m），其余级仍 512²，精度够了又不整片拉高阴影 pass 成本。
      nearMapSize: this.nearShadowOverride || (this.software ? Math.max(this.view.shadowMapSize, 2048) : undefined),
      // 有内容时覆盖就贴合内容最远端（+8m 余量），不再叠 2×dist 的经验余量：
      // 那个余量会把 maxFar 拉得远超内容，级 1 贴图 texel 随相机距离线性膨胀，远处又投不出阴影。
      // 无内容（空场景）才回退到按焦点距离，避免阴影相机压成点。
      maxFar: THREE.MathUtils.clamp(dFar > 0 ? dFar + 8 : dist * 2 + 60, 160, this.camera.far)
    };
    this.editorShadows.update(this.camera, cfg, (maxHalf) => this.view.fitShadows(this.camera, this.cam.target, maxHalf));
    // CSM 只接管第一盏投射阴影的平行光；其余平行光仍走单张自适应阴影，保持原来的每帧调整
    // （代理光加在 scene 上、不在 view.root 里，fitShadows 不会碰到它）
    if (this.editorShadows.mode === 'csm') this.view.fitShadows(this.camera, this.cam.target);
  }

  private loop = (now: number) => {
    this.raf = requestAnimationFrame(this.loop);
    this.frameTimes.push(now - this.last);
    if (this.frameTimes.length > 600) this.frameTimes.splice(0, this.frameTimes.length - 600);
    const dt = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    this.resize();
    if (this.syncRatio()) this.forceDraw = true;
    this.cam.update();
    for(const update of this.sideUpdates)update();
    twoDEditor()?.update(dt);
    this.view.alignSkyIcons();
    this.view.updateCameraIcons(this.camera);
    // 大场景流式加载：按当前使用的相机位置（运行中是游戏相机，跟随相机优先）
    const play = this.play;
    if (play && this.playRt) this.playRt.activeCamera(this.camera).getWorldPosition(this.streamPos);
    if (play) play.view.updateStreaming(this.streamPos);
    else this.view.updateStreaming(this.camera.position);
    let draw = true;
    if (this.playRt) {
      try { draw = this.playRt.frame(dt, now); } catch { this.stopPlay(); }
      // 监视栏：每 0.25 秒刷新一次 debug.watch 的值
      const w = this.play?.world;
      if (w && now - this.watchAt > 250) {
        this.watchAt = now;
        if (JSON.stringify(w.watches) !== JSON.stringify(get().watches)) set({ watches: { ...w.watches } });
      }
    }
    if (draw && this.shouldDraw(now)) {
      const t0 = performance.now();
      if(!this.play && (this.motionPreview || this.trackPreviews.size || this.shotPreview)){
        const poses=new Map(this.trackPreviews);
        if(this.motionPreview)poses.set(this.motionPreview.id,this.motionPreview.key);
        const bases=new Map<THREE.Object3D,ReturnType<typeof readTransform>>();
        const restore=new Map<string,Partial<Record<PropertyPath,number>>>();
        try {
          for(const [id,key] of poses){
            const node=this.view.nodes.get(id)?.node;
            if(!node)continue;
            const base=readTransform(node);
            bases.set(node,base);
            applyTransform(node,motionPose(base,key));
          }
          for(const [id,values] of this.propertyPreviews)restore.set(id,this.view.applyProperties(id,values));
          const pilot=get().pilotId;
          if(pilot && (poses.has(pilot) || this.shotPreview)){
            this.syncPilot();
            this.view.updateCameraIcons(this.camera);
          }
          this.renderOnce();
        } finally {
          for(const [id,values] of restore)this.view.applyProperties(id,values);
          for(const [node,base] of bases){applyTransform(node,base);node.updateMatrixWorld(true);}
        }
      } else this.renderOnce();
      this.renderTimes.push(performance.now() - t0);
      if (this.renderTimes.length > 600) this.renderTimes.splice(0, this.renderTimes.length - 600);
      this.lastDrawAt = now;
    }
    if (draw) this.frames++;
    if (now - this.fpsAt >= 1000) {
      const fps = Math.round((this.frames * 1000) / (now - this.fpsAt));
      this.frames = 0;
      this.fpsAt = now;
      set({ stats: { ...get().stats, fps } });
    }
  };

  /** 截图：编辑模式截编辑器视图（隐藏手柄，保留选中描边），运行时截游戏画面。 */
  screenshot(maxSize = 1280): { dataUrl: string; width: number; height: number; view: string; device?: string } {
    const helper = this.gizmo.getHelper();
    const vis = helper.visible;
    helper.visible = false;
    this.renderOnce();
    const src = this.renderer.domElement;
    const k = Math.min(1, maxSize / Math.max(src.width, src.height));
    const w = Math.max(1, Math.round(src.width * k)), h = Math.max(1, Math.round(src.height * k));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(src, 0, 0, w, h);
    // 运行中：把游戏 UI（DOM 覆盖层）也画上去，截图里能看到 HUD
    if (this.playRt) { const cr = this.canvas.getBoundingClientRect(); if (cr.width > 0) paintDom(ctx, this.playRt.ui.root, { scale: w / cr.width, originX: cr.left, originY: cr.top }); }
    helper.visible = vis;
    // 设备预览：截图就是设备比例，叠加圆角 / 刘海遮罩和安全区虚线（和视口里看到的一致）
    const dv = currentDevice();
    if (dv && dv.kind !== 'ratio') { const ds = useDevice.getState(); paintDeviceMask(ctx, dv, w / dv.width, { mask: ds.mask, safeLines: ds.safeLines }); }
    return { dataUrl: c.toDataURL('image/png'), width: w, height: h, view: this.play ? 'game' : 'editor', ...(dv ? { device: dv.id + (dv.kind === 'ratio' ? '' : ':' + dv.orientation) } : {}) };
  }
}
