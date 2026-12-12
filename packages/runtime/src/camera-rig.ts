// 相机跟随（docs/04 第 7.3 节）：俯视跟随（俯仰可配、注视点沿瞄准方向前移）和第三人称跟随（鼠标右键旋转、防穿墙），
// 以及遮挡物淡出（挡在相机和目标之间的物体变半透明）和相机震动。
// 跟随在 render-sync 阶段、在 aige.render-sync 之前写 Camera 实体的 Transform，所以和普通实体一样同步到画面。
import * as THREE from 'three/webgpu';
import { defineSystem, type CameraApi, type PhysicsApi, type SystemDef, type Vec3, type World } from '@aige/core';
import type { Batcher } from './batching';
import type { SceneView } from './scene-view';

interface FollowCfg {
  target: string; mode: 'topdown' | 'thirdPerson'; distance: number; pitch: number; yaw: number; height: number;
  lookAhead: number; smoothing: number; mouseOrbit: boolean; collide: boolean; fadeOccluders: boolean; fadeOpacity: number;
}
interface Tr { pos: Vec3; rot: Vec3; scale: Vec3 }

const DEG = Math.PI / 180;

export interface CameraRigOptions {
  view: SceneView;
  /** 鼠标旋转监听的元素（视口画布） */
  dom?: HTMLElement | null;
  physics?: () => PhysicsApi | null;
  batcher?: Batcher | null;
}

interface RigState { focus: THREE.Vector3 | null; lastTarget: THREE.Vector3 | null; vel: THREE.Vector3; yaw: number; pitch: number; init: boolean }

/** 相机跟随系统 + 相机服务 */
export function createCameraRig(o: CameraRigOptions): { system: SystemDef; api: CameraApi; fader: OcclusionFader; dispose(): void } {
  const states = new Map<string, RigState>();
  let aim: THREE.Vector3 | null = null;
  let orbitD = { yaw: 0, pitch: 0 };
  let mouseD = { yaw: 0, pitch: 0 };
  let shake = { strength: 0, left: 0, total: 0 };
  // 第一个跟随相机这一帧的方位角（camera.yaw() 返回它）
  let lastYaw: number | null = null;
  const fader = new OcclusionFader(o.view, o.batcher ?? null);
  // 鼠标右键拖动旋转（第三人称）
  let dragging = false;
  const onDown = (e: PointerEvent) => { if (e.button === 2) dragging = true; };
  const onUp = (e: PointerEvent) => { if (e.button === 2) dragging = false; };
  const onMove = (e: PointerEvent) => { if (dragging) { mouseD.yaw -= e.movementX * 0.25; mouseD.pitch += e.movementY * 0.2; } };
  o.dom?.addEventListener('pointerdown', onDown);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointermove', onMove);

  const resolve = (w: World, name: string): string | null => {
    if (!name) return null;
    if (w.entities.has(name)) return name;
    for (const r of w.entities.values()) if (r.name === name) return r.id;
    return null;
  };
  const worldPos = (w: World, id: string): THREE.Vector3 | null => {
    const r = w.entities.get(id);
    if (!r) return null;
    const tr = r.components.get('Transform') as Tr | undefined;
    if (!r.parent && tr) return new THREE.Vector3(tr.pos[0], tr.pos[1], tr.pos[2]);
    const n = o.view.nodes.get(id)?.node;
    return n ? n.getWorldPosition(new THREE.Vector3()) : null;
  };

  const system = defineSystem({
    name: 'aige.camera-follow',
    phase: 'render-sync',
    before: ['aige.render-sync'],
    query: ['CameraFollow', 'Transform'],
    update({ world, entities, dt }) {
      const fadeTargets: { from: THREE.Vector3; to: THREE.Vector3; exclude: string; opacity: number }[] = [];
      let firstYaw: number | null = null;
      for (const e of entities) {
        const c = e.get<FollowCfg>('CameraFollow');
        const tid = resolve(world, c.target);
        const tp = tid ? worldPos(world, tid) : null;
        if (!tid || !tp) continue;
        let st = states.get(e.id);
        if (!st) states.set(e.id, (st = { focus: null, lastTarget: null, vel: new THREE.Vector3(), yaw: c.yaw, pitch: c.pitch, init: false }));
        // 目标速度（用于没有瞄准方向时的前移）
        if (st.lastTarget && dt > 0) st.vel.lerp(tp.clone().sub(st.lastTarget).divideScalar(dt), 1 - Math.exp(-6 * dt));
        st.lastTarget = tp.clone();
        let yaw = c.yaw, pitch = c.pitch;
        if (c.mode === 'thirdPerson') {
          const dy = orbitD.yaw + (c.mouseOrbit ? mouseD.yaw : 0), dp = orbitD.pitch + (c.mouseOrbit ? mouseD.pitch : 0);
          st.yaw += dy; st.pitch = THREE.MathUtils.clamp(st.pitch + dp, -20, 80);
          yaw = st.yaw; pitch = st.pitch;
        }
        if (firstYaw === null) firstYaw = yaw;
        const focus = tp.clone().add(new THREE.Vector3(0, c.height, 0));
        if (c.mode === 'topdown' && c.lookAhead > 0) {
          const d = aim ? aim.clone() : st.vel.clone();
          d.y = 0;
          const len = d.length();
          if (len > (aim ? 1e-4 : 0.3)) focus.addScaledVector(d.divideScalar(len), c.lookAhead);
        }
        if (!st.focus || !st.init || c.smoothing <= 0) st.focus = focus.clone();
        else st.focus.lerp(focus, 1 - Math.exp(-c.smoothing * dt));
        st.init = true;
        const dir = new THREE.Vector3(Math.sin(yaw * DEG) * Math.cos(pitch * DEG), Math.sin(pitch * DEG), Math.cos(yaw * DEG) * Math.cos(pitch * DEG));
        let dist = c.distance;
        if (c.mode === 'thirdPerson' && c.collide) {
          const ph = o.physics?.();
          const hit = ph?.raycast([st.focus.x, st.focus.y, st.focus.z], [dir.x, dir.y, dir.z], dist, { exclude: [tid, e.id] });
          if (hit) dist = Math.max(0.3, hit.distance - 0.2);
        }
        const pos = st.focus.clone().addScaledVector(dir, dist);
        if (shake.left > 0) {
          const k = shake.strength * (shake.left / Math.max(1e-3, shake.total));
          pos.add(new THREE.Vector3((Math.random() - 0.5) * 2 * k, (Math.random() - 0.5) * 2 * k, (Math.random() - 0.5) * 2 * k));
        }
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-pitch * DEG, yaw * DEG, 0, 'YXZ'));
        const eu = new THREE.Euler().setFromQuaternion(q, 'XYZ');
        const tr = e.get<Tr>('Transform');
        tr.pos = [pos.x, pos.y, pos.z];
        tr.rot = [eu.x / DEG, eu.y / DEG, eu.z / DEG];
        if (c.fadeOccluders) fadeTargets.push({ from: pos, to: focus.clone().sub(new THREE.Vector3(0, c.height * 0.5, 0)), exclude: tid, opacity: c.fadeOpacity });
      }
      orbitD = { yaw: 0, pitch: 0 };
      mouseD = { yaw: 0, pitch: 0 };
      lastYaw = firstYaw;
      if (shake.left > 0) shake.left = Math.max(0, shake.left - dt);
      fader.update(fadeTargets, dt);
    },
  });

  const api: CameraApi = {
    setAim: (d) => { aim = d ? new THREE.Vector3(d[0], d[1], d[2]) : null; },
    orbit: (dy, dp) => { orbitD.yaw += dy; orbitD.pitch += dp; },
    shake: (s, sec) => { shake = { strength: Math.max(0, s), left: Math.max(0, sec), total: Math.max(1e-3, sec) }; },
    yaw: () => lastYaw ?? 0,
  };
  return {
    system, api, fader,
    dispose() {
      o.dom?.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointermove', onMove);
      fader.dispose();
    },
  };
}

/** 遮挡物淡出：被射线穿过的实体的材质换成半透明副本，不再遮挡后渐变回原样并还原材质 */
export class OcclusionFader {
  private faded = new Map<string, { meshes: { mesh: THREE.Mesh; orig: THREE.Material | THREE.Material[]; clone: THREE.Material[] }[]; opacity: number; target: number }>();
  private ray = new THREE.Raycaster();
  constructor(readonly view: SceneView, readonly batcher: Batcher | null) {}

  get fadedIds(): string[] { return [...this.faded.keys()].filter((k) => this.faded.get(k)!.target < 1); }

  update(segments: { from: THREE.Vector3; to: THREE.Vector3; exclude: string; opacity: number }[], dt: number): void {
    const hitNow = new Map<string, number>();
    const candidates: THREE.Object3D[] = [];
    this.view.root.traverseVisible((o) => { if ((o as THREE.Mesh).isMesh && !o.userData.editorOnly) candidates.push(o); });
    for (const p of this.view.scene.children) if ((p as THREE.InstancedMesh).isInstancedMesh && p.userData.batchIds) candidates.push(p);
    for (const s of segments) {
      const d = s.to.clone().sub(s.from);
      const len = d.length();
      if (len < 1e-3) continue;
      this.ray.set(s.from, d.divideScalar(len));
      this.ray.far = len - 0.3;
      for (const h of this.ray.intersectObjects(candidates, false)) {
        let id = (h.object.userData.pick as string | undefined) ?? null;
        if (!id && h.instanceId !== undefined) id = (h.object.userData.batchIds as string[])[h.instanceId] ?? null;
        if (!id || id === s.exclude || this.isDescendantOf(id, s.exclude)) continue;
        hitNow.set(id, s.opacity);
      }
    }
    for (const [id, op] of hitNow) {
      let f = this.faded.get(id);
      if (!f) {
        this.batcher?.unbatch(id);
        const node = this.view.nodes.get(id)?.node;
        if (!node) continue;
        f = { meshes: [], opacity: 1, target: op };
        node.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh || o.userData.editorOnly || (o !== node && o.userData.entityId)) return;
          const orig = m.material;
          // 混合透明（不写深度）；抖动透明（alphaHash）没有 TAA 时颗粒感太重，实测不如混合透明
          const list = (Array.isArray(orig) ? orig : [orig]).map((x) => { const c = x.clone(); c.transparent = true; c.depthWrite = false; return c; });
          m.material = Array.isArray(orig) ? list : list[0]!;
          f!.meshes.push({ mesh: m, orig, clone: list });
        });
        this.faded.set(id, f);
      }
      f.target = op;
    }
    const k = 1 - Math.exp(-10 * dt);
    for (const [id, f] of this.faded) {
      if (!hitNow.has(id)) f.target = 1;
      f.opacity += (f.target - f.opacity) * k;
      if (f.target === 1 && f.opacity > 0.98) { this.restore(id); continue; }
      for (const m of f.meshes) for (const c of m.clone) c.opacity = f.opacity * (((m.orig as THREE.Material).opacity ?? 1) || 1);
    }
  }

  private isDescendantOf(id: string, ancestor: string): boolean {
    let n = this.view.nodes.get(id);
    for (let i = 0; n && i < 64; i++) { if (n.parent === ancestor) return true; n = n.parent ? this.view.nodes.get(n.parent) : undefined; }
    return false;
  }

  private restore(id: string): void {
    const f = this.faded.get(id);
    if (!f) return;
    for (const m of f.meshes) { m.mesh.material = m.orig; for (const c of m.clone) c.dispose(); }
    this.faded.delete(id);
  }

  dispose(): void { for (const id of [...this.faded.keys()]) this.restore(id); }
}