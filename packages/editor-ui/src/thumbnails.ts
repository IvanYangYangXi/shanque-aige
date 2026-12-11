// 模型缩略图：用一个独立的小渲染器（128×128）按 2.5D 俯视角渲染，带资源默认材质。
// 按“资产版本 + 默认材质版本”缓存到 localStorage，模型、导入设置或默认材质变了才重新渲染。
import * as THREE from 'three/webgpu';
import { sixColorEnvironment, skyWithDefaults, slotKeyOf, type AssetLibrary } from '@aige/runtime';
import type { AssetRecord } from './store';

const SIZE = 128;
const PREFIX = 'aige.thumb.';
const mem = new Map<string, string>();
let ctx: Promise<{ renderer: THREE.WebGPURenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera }> | null = null;
let queue: Promise<unknown> = Promise.resolve();

function setup() {
  ctx ??= (async () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIZE;
    const forceWebGL = new URLSearchParams(location.search).get('backend') === 'webgl2';
    const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, alpha: true, forceWebGL });
    await renderer.init();
    renderer.setPixelRatio(1);
    renderer.setSize(SIZE, SIZE, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    const scene = new THREE.Scene();
    scene.environment = sixColorEnvironment(skyWithDefaults({}));
    const sun = new THREE.DirectionalLight('#fff4e5', 2.2);
    sun.position.set(3, 6, 4);
    scene.add(sun);
    const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 1000);
    return { renderer, scene, camera };
  })();
  return ctx;
}

/** 缓存键：模型版本 + 它用到的资源默认材质的版本 */
export function thumbKey(a: AssetRecord, all: AssetRecord[]): string {
  const mats = Object.values(a.meta.materials ?? {}).map((g) => all.find((x) => x.guid === g)?.version ?? g).join(',');
  return a.guid + '@' + a.version + (mats ? '#' + mats : '');
}

export function cachedThumb(key: string): string | null {
  if (mem.has(key)) return mem.get(key)!;
  try { const v = localStorage.getItem(PREFIX + key); if (v) { mem.set(key, v); return v; } } catch { /* 忽略 */ }
  return null;
}

function store(guid: string, key: string, url: string) {
  mem.set(key, url);
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i)!; if (k.startsWith(PREFIX + guid + '@') && k !== PREFIX + key) localStorage.removeItem(k); }
    localStorage.setItem(PREFIX + key, url);
  } catch { /* 存满了就只留在内存里 */ }
}

/** 渲染（或读取缓存）一个模型的缩略图，返回 data URL。多个请求排队，一次只渲染一个 */
export function modelThumb(lib: AssetLibrary, a: AssetRecord, all: AssetRecord[]): Promise<string> {
  const key = thumbKey(a, all);
  const hit = cachedThumb(key);
  if (hit) return Promise.resolve(hit);
  const job = queue.then(async () => {
    const again = cachedThumb(key);
    if (again) return again;
    const { renderer, scene, camera } = await setup();
    const tpl = await lib.model(a.guid);
    const inst = lib.instantiate(tpl);
    const defaults = a.meta.materials ?? {};
    const handles = new Map<string, THREE.Material>();
    for (const [slot, g] of Object.entries(defaults)) handles.set(slot, (await lib.materialReady(g).catch(() => null))?.material ?? null!);
    inst.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const pick = (orig: THREE.Material) => handles.get(slotKeyOf(orig) ?? '') ?? orig;
      m.material = Array.isArray(m.material) ? m.material.map(pick) : pick(m.material);
    });
    scene.add(inst);
    // 2.5D 俯视角：方位 45°，仰角 30°，让包围球刚好填满画面
    const [cx, cy, cz] = tpl.bounds.center, [sx, sy, sz] = tpl.bounds.size;
    const r = Math.max(Math.hypot(sx, sy, sz) / 2, 0.01);
    const dist = r / Math.sin(((camera.fov / 2) * Math.PI) / 180) * 1.02;
    const el = (30 * Math.PI) / 180, az = (45 * Math.PI) / 180;
    camera.position.set(cx + dist * Math.cos(el) * Math.sin(az), cy + dist * Math.sin(el), cz + dist * Math.cos(el) * Math.cos(az));
    camera.near = dist / 100; camera.far = dist * 4;
    camera.updateProjectionMatrix();
    camera.lookAt(cx, cy, cz);
    renderer.render(scene, camera);
    const url = (renderer.domElement as HTMLCanvasElement).toDataURL('image/png');
    scene.remove(inst);
    store(a.guid, key, url);
    return url;
  });
  queue = job.catch(() => {});
  return job;
}
