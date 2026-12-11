// 视口控制器：渲染、相机、点选、变换手柄、Play、截图。只读 store，修改一律通过 actions 走命令总线。
import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import type { EntityData, SceneDoc } from '@aige/core';
import { createRenderer, PlaySession, readTransform, SceneView } from '@aige/runtime';
import { get, set, useStore, addLocalLog } from './store';

export interface ViewportCallbacks {
  onPick(id: string | null, additive: boolean): void;
  onTransformCommit(id: string, t: { pos: number[]; rot: number[]; scale: number[] }, mode: string): void;
}

const DEG = Math.PI / 180;

export class Viewport {
  renderer!: THREE.WebGPURenderer;
  readonly view = new SceneView({ editor: true });
  readonly camera = new THREE.PerspectiveCamera(50, 1, 0.1, 2000);
  orbit!: OrbitControls;
  gizmo!: TransformControls;
  play: PlaySession | null = null;
  private grid = new THREE.GridHelper(40, 40, 0x4a5160, 0x2f343d);
  private raf = 0;
  private last = performance.now();
  private frames = 0;
  private fpsAt = performance.now();
  private size = { w: 0, h: 0 };
  private prevEntities = new Map<string, EntityData>();
  private unsub: (() => void)[] = [];
  private gizmoDirty = false;
  private down: { x: number; y: number } | null = null;
  private disposed = false;

  constructor(readonly container: HTMLElement, readonly canvas: HTMLCanvasElement, readonly cb: ViewportCallbacks) {}

  async init(): Promise<void> {
    const { renderer, backend, gpu } = await createRenderer(this.canvas);
    if (this.disposed) { renderer.dispose(); return; }
    this.renderer = renderer;
    set({ stats: { backend, gpu, fps: 0 } });
    addLocalLog('info', '渲染后端：' + backend + (gpu ? '（' + gpu + '）' : ''));

    this.camera.position.set(0, 14, 14);
    this.grid.userData.editorOnly = true;
    (this.grid.material as THREE.Material).depthWrite = false;
    this.view.scene.add(this.grid);

    const orbit = new OrbitControls(this.camera, this.canvas);
    orbit.mouseButtons = { LEFT: null as unknown as THREE.MOUSE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    orbit.minPolarAngle = 5 * DEG;   // 俯仰角上限 85°
    orbit.maxPolarAngle = 75 * DEG;  // 俯仰角下限 15°
    orbit.screenSpacePanning = false;
    orbit.zoomToCursor = true;
    orbit.minDistance = 1;
    orbit.maxDistance = 400;
    orbit.target.set(0, 0, 0);
    orbit.update();
    this.orbit = orbit;

    const gizmo = new TransformControls(this.camera, this.canvas);
    gizmo.setSize(0.9);
    gizmo.addEventListener('dragging-changed', (e) => { orbit.enabled = !(e as unknown as { value: boolean }).value; });
    gizmo.addEventListener('objectChange', () => { this.gizmoDirty = true; });
    gizmo.addEventListener('mouseUp', () => this.commitGizmo());
    this.view.scene.add(gizmo.getHelper());
    this.gizmo = gizmo;

    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointerup', this.onPointerUp);

    // store → 视口
    this.syncDoc(get().doc, true);
    this.unsub.push(useStore.subscribe((s, prev) => {
      if (s.doc !== prev.doc) this.syncDoc(s.doc, s.scene !== prev.scene || !prev.doc);
      if (s.selection !== prev.selection || s.doc !== prev.doc) this.syncGizmo();
      if (s.tool !== prev.tool || s.space !== prev.space) this.syncGizmo();
    }));
    this.syncGizmo();
    this.raf = requestAnimationFrame(this.loop);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    for (const u of this.unsub) u();
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.gizmo?.dispose();
    this.orbit?.dispose();
    this.play?.stop();
    this.renderer?.dispose();
  }

  // ---------- 场景同步 ----------
  private syncDoc(doc: SceneDoc | null, full: boolean): void {
    if (!doc) return;
    if (full) {
      this.view.load(doc);
      this.prevEntities = new Map(doc.entities.map((e) => [e.id, e]));
      this.view.setEditorOnlyVisible(true);
      return;
    }
    const next = new Map(doc.entities.map((e) => [e.id, e]));
    for (const [id, e] of next) if (this.prevEntities.get(id) !== e) this.view.upsert(e);
    for (const id of this.prevEntities.keys()) if (!next.has(id)) this.view.remove(id);
    this.prevEntities = next;
    this.view.setEditorOnlyVisible(true);
  }

  private syncGizmo(): void {
    if (!this.gizmo) return;
    const { selection, tool, space, playing } = get();
    const node = selection.length === 1 ? this.view.nodes.get(selection[0]!)?.node : undefined;
    if (!node || tool === 'select' || playing) { this.gizmo.detach(); return; }
    this.gizmo.setMode(tool === 'move' ? 'translate' : tool === 'rotate' ? 'rotate' : 'scale');
    this.gizmo.setSpace(space);
    this.gizmo.setTranslationSnap(null);
    this.gizmo.setRotationSnap(15 * DEG);
    if (this.gizmo.object !== node) this.gizmo.attach(node);
  }

  private commitGizmo(): void {
    if (!this.gizmoDirty) return;
    this.gizmoDirty = false;
    const obj = this.gizmo.object;
    const id = obj?.userData.entityId as string | undefined;
    if (!obj || !id) return;
    this.cb.onTransformCommit(id, readTransform(obj), this.gizmo.getMode());
  }

  // ---------- 点选 ----------
  private onPointerDown = (e: PointerEvent) => {
    if (e.button === 0) this.down = { x: e.clientX, y: e.clientY };
    this.canvas.focus();
  };

  private onPointerUp = (e: PointerEvent) => {
    if (e.button !== 0 || !this.down) return;
    const moved = Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y);
    this.down = null;
    if (moved > 4 || this.gizmo.dragging || this.gizmo.axis !== null || get().playing) return;
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hit = ray.intersectObjects(this.view.pickables(), false)[0];
    this.cb.onPick((hit?.object.userData.pick as string | undefined) ?? null, e.ctrlKey || e.shiftKey);
  };

  // ---------- 相机 ----------
  focus(ids: string[] = get().selection): void {
    const box = new THREE.Box3();
    for (const id of ids) { const n = this.view.nodes.get(id)?.node; if (n) box.expandByObject(n); }
    if (box.isEmpty()) {
      for (const id of ids) { const n = this.view.nodes.get(id)?.node; if (n) box.expandByPoint(n.getWorldPosition(new THREE.Vector3())); }
      if (box.isEmpty()) return;
      box.expandByScalar(1);
    }
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1);
    const dir = this.camera.position.clone().sub(this.orbit.target).normalize();
    this.orbit.target.copy(center);
    this.camera.position.copy(center).addScaledVector(dir, radius / Math.sin((this.camera.fov * DEG) / 2) * 1.2);
    this.orbit.update();
  }

  setCameraPreset(preset: 'topdown' | 'top' | 'front' | 'home'): void {
    const t = this.orbit.target;
    const dist = Math.max(this.camera.position.distanceTo(t), 8);
    if (preset === 'home') { t.set(0, 0, 0); this.camera.position.set(0, 14, 14); }
    else if (preset === 'top') this.camera.position.set(t.x, t.y + dist, t.z + 0.01);
    else if (preset === 'front') this.camera.position.set(t.x, t.y + dist * 0.26, t.z + dist * 0.97);
    else this.camera.position.set(t.x, t.y + dist * 0.71, t.z + dist * 0.71);
    this.orbit.update();
  }

  /** 视口中心对着的地面点（新建物体放在这里） */
  groundTarget(): [number, number, number] {
    const t = this.orbit.target;
    return [Math.round(t.x * 2) / 2, 0, Math.round(t.z * 2) / 2];
  }

  // ---------- Play ----------
  async startPlay(seed = 1, timeScale = 1): Promise<void> {
    const doc = get().doc;
    if (!doc) throw new Error('场景还没有加载');
    this.stopPlay();
    this.gizmo.detach();
    this.play = await PlaySession.start(doc, { seed, timeScale, log: (level, msg) => addLocalLog(level, msg, 'runtime') });
    set({ playing: true });
  }

  stopPlay(): void {
    if (!this.play) return;
    this.play.stop();
    this.play = null;
    set({ playing: false });
    this.syncGizmo();
  }

  snapshot(q: { ids?: string[]; components?: string[] }) {
    if (this.play) return { mode: 'play', ...this.play.snapshot(q) };
    const doc = get().doc;
    return { mode: 'edit', entities: (doc?.entities ?? []).filter((e) => !q.ids || q.ids.includes(e.id)).slice(0, 500) };
  }

  // ---------- 渲染循环 ----------
  private resize(): void {
    const w = Math.max(1, this.container.clientWidth), h = Math.max(1, this.container.clientHeight);
    if (w === this.size.w && h === this.size.h) return;
    this.size = { w, h };
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private renderOnce(): { scene: THREE.Scene; camera: THREE.Camera } {
    let scene: THREE.Scene = this.view.scene;
    let camera: THREE.Camera = this.camera;
    if (this.play) {
      scene = this.play.view.scene;
      camera = this.play.camera(this.camera);
      if (camera instanceof THREE.PerspectiveCamera && camera !== this.camera) {
        camera.aspect = this.size.w / this.size.h;
        camera.updateProjectionMatrix();
      }
    }
    this.renderer.render(scene, camera);
    return { scene, camera };
  }

  private loop = (now: number) => {
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    this.resize();
    if (this.play) {
      try { this.play.frame(dt); } catch { this.stopPlay(); }
    }
    this.renderOnce();
    this.frames++;
    if (now - this.fpsAt >= 1000) {
      const fps = Math.round((this.frames * 1000) / (now - this.fpsAt));
      this.frames = 0;
      this.fpsAt = now;
      set({ stats: { ...get().stats, fps } });
    }
  };

  /** 截图：编辑模式截编辑器视图（隐藏手柄），运行时截游戏画面。 */
  screenshot(maxSize = 1280): { dataUrl: string; width: number; height: number; view: string } {
    const helper = this.gizmo.getHelper();
    const vis = helper.visible;
    helper.visible = false;
    this.renderOnce();
    const src = this.renderer.domElement;
    const k = Math.min(1, maxSize / Math.max(src.width, src.height));
    const w = Math.max(1, Math.round(src.width * k)), h = Math.max(1, Math.round(src.height * k));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d')!.drawImage(src, 0, 0, w, h);
    helper.visible = vis;
    return { dataUrl: c.toDataURL('image/png'), width: w, height: h, view: this.play ? 'game' : 'editor' };
  }
}
