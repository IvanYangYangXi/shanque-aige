// 把场景数据（SceneDoc）同步成 three 对象树。编辑器视口和运行时共用。
import * as THREE from 'three/webgpu';
import type { EntityData, SceneDoc, Vec3 } from '@aige/core';

interface PrimitiveData { shape: string; size: Vec3; color: string; roughness: number; metallic: number; castShadow: boolean }
interface LightData { type: string; color: string; intensity: number; range: number; angle: number; castShadow: boolean }
interface CameraData { fov: number; near: number; far: number; main: boolean }
interface TransformData { pos: Vec3; rot: Vec3; scale: Vec3 }

const DEG = Math.PI / 180;

export interface EntityNode {
  id: string;
  node: THREE.Group;
  /** 非 Transform 组件的快照，用来判断是否需要重建挂件 */
  key: string;
  parent: string | null;
}

export interface SceneViewOptions {
  /** 编辑模式：给灯光和相机显示可点选的图标 */
  editor?: boolean;
}

export class SceneView {
  readonly scene = new THREE.Scene();
  readonly root = new THREE.Group();
  readonly nodes = new Map<string, EntityNode>();
  private geoCache = new Map<string, THREE.BufferGeometry>();
  private matCache = new Map<string, THREE.Material>();
  private fallbackLight: THREE.Light | null = null;

  constructor(readonly opts: SceneViewOptions = {}) {
    this.root.name = 'aige-root';
    this.scene.add(this.root);
    this.scene.background = new THREE.Color('#1f232a');
  }

  load(doc: SceneDoc): void {
    for (const id of [...this.nodes.keys()]) this.remove(id);
    const bg = doc.settings?.background;
    if (typeof bg === 'string') (this.scene.background as THREE.Color).set(bg);
    for (const e of doc.entities) this.upsert(e);
    for (const e of doc.entities) this.attach(e.id, e.parent);
    this.updateFallbackLight();
  }

  /** 新建或更新一个实体；父实体不存在时先挂在根节点下。 */
  upsert(e: EntityData): void {
    const { Transform, ...rest } = e.components as Record<string, unknown>;
    const key = JSON.stringify(rest);
    let n = this.nodes.get(e.id);
    if (!n) {
      const node = new THREE.Group();
      node.userData.entityId = e.id;
      n = { id: e.id, node, key: '', parent: null };
      this.nodes.set(e.id, n);
      this.root.add(node);
      for (const other of this.nodes.values()) if (other.node.userData.wantParent === e.id) this.attach(other.id, e.id);
    }
    n.node.name = e.name;
    applyTransform(n.node, Transform as TransformData | undefined);
    if (n.key !== key) { this.rebuildAttachments(n, e); n.key = key; }
    if (n.parent !== e.parent) this.attach(e.id, e.parent);
    this.updateFallbackLight();
  }

  remove(id: string): void {
    const n = this.nodes.get(id);
    if (!n) return;
    for (const child of [...n.node.children]) if (child.userData.entityId && child.userData.entityId !== id) { this.root.add(child); child.userData.wantParent = id; }
    n.node.removeFromParent();
    this.nodes.delete(id);
    this.updateFallbackLight();
  }

  private attach(id: string, parent: string | null): void {
    const n = this.nodes.get(id);
    if (!n) return;
    const p = parent ? this.nodes.get(parent) : undefined;
    (p ? p.node : this.root).add(n.node);
    n.parent = parent;
    // 父实体还没出现时先挂在根节点下，等父实体加入后再挂过去
    if (parent && !p) n.node.userData.wantParent = parent; else delete n.node.userData.wantParent;
  }

  setTransform(id: string, t: TransformData): void {
    const n = this.nodes.get(id);
    if (n) applyTransform(n.node, t);
  }

  private rebuildAttachments(n: EntityNode, e: EntityData): void {
    for (const c of [...n.node.children]) if (!c.userData.entityId) { c.removeFromParent(); if (c instanceof THREE.Light) c.dispose(); }
    const comps = e.components as Record<string, unknown>;
    const prim = comps.Primitive as PrimitiveData | undefined;
    if (prim) n.node.add(this.makePrimitive(prim, e.id));
    if (comps.Model) n.node.add(this.makeModelPlaceholder(e.id));
    const light = comps.Light as LightData | undefined;
    if (light) for (const o of this.makeLight(light, e.id)) n.node.add(o);
    const cam = comps.Camera as CameraData | undefined;
    if (cam) {
      const c = new THREE.PerspectiveCamera(cam.fov, 1, cam.near, cam.far);
      c.userData.attachment = 'camera';
      c.userData.main = cam.main;
      n.node.add(c);
      if (this.opts.editor) n.node.add(this.makeIcon('camera', e.id));
    }
  }

  private makePrimitive(p: PrimitiveData, id: string): THREE.Mesh {
    const [x, y, z] = p.size;
    const r = Math.max(x, 0.001) / 2;
    const gk = p.shape + ':' + p.size.join(',');
    let geo = this.geoCache.get(gk);
    if (!geo) {
      switch (p.shape) {
        case 'sphere': geo = new THREE.SphereGeometry(r, 32, 16); break;
        case 'cylinder': geo = new THREE.CylinderGeometry(r, r, y, 32); break;
        case 'capsule': geo = new THREE.CapsuleGeometry(r, Math.max(y - 2 * r, 0), 8, 16); break;
        case 'cone': geo = new THREE.ConeGeometry(r, y, 32); break;
        case 'plane': geo = new THREE.PlaneGeometry(x, z).rotateX(-Math.PI / 2); break;
        default: geo = new THREE.BoxGeometry(x, y, z);
      }
      this.geoCache.set(gk, geo);
    }
    const mk = p.color + ':' + p.roughness + ':' + p.metallic;
    let mat = this.matCache.get(mk);
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({ color: p.color, roughness: p.roughness, metalness: p.metallic, side: p.shape === 'plane' ? THREE.DoubleSide : THREE.FrontSide });
      this.matCache.set(mk, mat);
    }
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = p.castShadow;
    m.receiveShadow = true;
    m.userData.pick = id;
    return m;
  }

  private makeModelPlaceholder(id: string): THREE.Object3D {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: '#c040c0', wireframe: true }));
    m.userData.pick = id;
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
        d.shadow.mapSize.set(2048, 2048);
        const cam = d.shadow.camera;
        cam.left = cam.bottom = -25; cam.right = cam.top = 25; cam.near = 0.5; cam.far = 80;
        d.shadow.bias = -0.0005;
        d.shadow.normalBias = 0.02;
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
    if (this.opts.editor && l.type !== 'ambient' && l.type !== 'hemisphere') out.push(this.makeIcon('light', id));
    return out;
  }

  private makeIcon(kind: 'light' | 'camera', id: string): THREE.Object3D {
    const geo = kind === 'light' ? new THREE.OctahedronGeometry(0.25) : new THREE.ConeGeometry(0.25, 0.5, 4).rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: kind === 'light' ? '#ffd166' : '#8ecae6', wireframe: true }));
    m.userData.pick = id;
    m.userData.editorOnly = true;
    return m;
  }

  /** 场景里没有任何灯光时补一盏，避免全黑。 */
  private updateFallbackLight(): void {
    let has = false;
    this.root.traverse((o) => { if ((o as THREE.Light).isLight) has = true; });
    if (!has && !this.fallbackLight) {
      this.fallbackLight = new THREE.HemisphereLight('#ffffff', '#444444', 1.5);
      this.scene.add(this.fallbackLight);
    } else if (has && this.fallbackLight) {
      this.fallbackLight.removeFromParent();
      this.fallbackLight = null;
    }
  }

  setEditorOnlyVisible(v: boolean): void {
    this.root.traverse((o) => { if (o.userData.editorOnly) o.visible = v; });
  }

  /** 主相机（Camera.main = true 的第一个） */
  mainCamera(): THREE.PerspectiveCamera | null {
    let found: THREE.PerspectiveCamera | null = null;
    this.root.traverse((o) => { if (!found && o.userData.attachment === 'camera' && o.userData.main) found = o as THREE.PerspectiveCamera; });
    return found;
  }

  pickables(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    this.root.traverse((o) => { if (o.userData.pick && o.visible) out.push(o); });
    return out;
  }

  dispose(): void {
    for (const g of this.geoCache.values()) g.dispose();
    for (const m of this.matCache.values()) m.dispose();
    this.geoCache.clear();
    this.matCache.clear();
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