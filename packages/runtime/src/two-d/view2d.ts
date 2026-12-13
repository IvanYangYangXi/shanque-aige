// 2D 渲染（three）：精灵、Tilemap（按 16×16 区块合成网格）、2D 相机（正交）、视差。编辑器视口和运行时共用（SceneView 调用）。
// 精灵和图块都是不受光照的贴图（MeshBasicNodeMaterial），alphaTest 裁剪 + 深度测试排序：Z = 排序层 + 层内顺序 + 实体 Z；
// 半透明精灵（opacity < 1）不写深度、按 Z 排序。像素风贴图（meta import.texture.filter = nearest）用最近点采样、不生成 mipmap。
// 精灵合批（sprite-batch.ts）：每个精灵实体的网格只用于点选 / 包围盒（材质不画），画面由按贴图 + 排序层 + 混合模式分组的 InstancedMesh 画；
// 编辑器里选中的精灵改回自己画（选中描边要用到它的网格）。
import * as THREE from 'three/webgpu';
import { defaultsOf, getComponentDef, SORTING_LAYERS, TileGrid, tilePixelRect, type TilesetDoc, type Vec2 } from '@aige/core';
import type { AssetLibrary } from '../assets';
import { loadTileset, tilesetNow } from './tilesets';
import { SpriteBatcher, type BatchItem } from './sprite-batch';

let PPU = 32;
/** 项目的 pixelsPerUnit（编辑器和播放器打开项目时设置）：精灵自动尺寸、相机像素对齐用 */
export function setPixelsPerUnit(n: number): void { if (n > 0) PPU = n; }
export function pixelsPerUnit(): number { return PPU; }

export const CHUNK = 16;
const LAYER_Z: Record<string, number> = Object.fromEntries(SORTING_LAYERS.map((l, i) => [l, (i - 2) * 1]));

export interface SpriteData { texture: string | null; grid: Vec2; frame: number; size: Vec2; pivot: Vec2; color: string; opacity: number; flipX: boolean; flipY: boolean; sortingLayer: string; order: number }
export interface Camera2DData { height: number; zoom: number; follow: string; offset: Vec2; smoothing: number; deadZone: Vec2; bounded: boolean; min: Vec2; max: Vec2; pixelSnap: boolean; main: boolean }
interface TilemapData { tileset: string | null; cellSize: Vec2; layers: { name: string; z: number; collide: boolean; visible: boolean; tint: string; rows: Record<string, string> }[] }

const withDefaults = <T>(name: string, raw: unknown): T => ({ ...(defaultsOf(getComponentDef(name)!) as object), ...(raw as object) }) as T;
export const spriteData = (raw: unknown) => withDefaults<SpriteData>('Sprite', raw);
export const camera2dData = (raw: unknown) => withDefaults<Camera2DData>('Camera2D', raw);

export interface View2DHost {
  assets?: AssetLibrary;
  editor?: boolean;
  track<T>(p: Promise<T>): Promise<T>;
  onError?: (msg: string) => void;
  /** 异步资源（贴图、图块集）加载完后重建这个实体 */
  rebuild(id: string): void;
}

export interface SpriteRec { mesh: THREE.Mesh; key: string; tex: THREE.Texture | null; data: SpriteData; item: BatchItem; selected: boolean }

/** 正交相机按画面比例设置视野（userData.viewHeight = 竖直方向米数） */
export function fitOrthoCamera(cam: THREE.OrthographicCamera, aspect: number): void {
  const h = (cam.userData.viewHeight as number | undefined) ?? 12;
  const half = h / 2;
  if (cam.top === half && cam.right === half * aspect) return;
  cam.top = half; cam.bottom = -half; cam.left = -half * aspect; cam.right = half * aspect;
  cam.updateProjectionMatrix();
}

export class View2D {
  private texCache = new Map<string, Promise<THREE.Texture>>();
  private matCache = new Map<string, THREE.Material>();
  readonly sprites = new Map<string, SpriteRec>();
  readonly tilemaps = new Map<string, { group: THREE.Group; grid: TileGrid; data: TilemapData; version: number; ts: TilesetDoc | null; tex: THREE.Texture | null }>();
  readonly cameras = new Map<string, THREE.OrthographicCamera>();
  /** 精灵合批（SceneView 把 batcher.root 加进场景，渲染前调用 updateBatches） */
  readonly batcher = new SpriteBatcher();
  /** 新建的 View2D 是否合批（对比测试用；默认开） */
  static batchingDefault = true;
  /** 关掉时每个精灵自己画（对比测试用） */
  batching = View2D.batchingDefault;
  private selected = new Set<string>();
  private hiddenMat = new THREE.MeshBasicNodeMaterial({ visible: false, side: THREE.DoubleSide });
  constructor(private host: View2DHost) {}

  /** 编辑器选中的实体：选中的精灵自己画（选中描边用），不进合批 */
  setSelected(ids: Iterable<string>): void {
    const next = new Set(ids);
    for (const id of new Set([...this.selected, ...next])) {
      const rec = this.sprites.get(id);
      if (!rec) continue;
      rec.selected = next.has(id);
      rec.key = '';
      this.applySprite(rec, rec.data);
    }
    this.selected = next;
  }

  setBatching(on: boolean): void {
    this.batching = on;
    for (const rec of this.sprites.values()) { rec.key = ''; this.applySprite(rec, rec.data); }
  }

  /** 渲染前：把所有精灵写进合批网格 */
  updateBatches(): void {
    if (!this.batching) { if (this.batcher.stats.instances) this.batcher.update([]); return; }
    const items: BatchItem[] = [];
    for (const rec of this.sprites.values()) if (!rec.selected && rec.mesh.parent) items.push(rec.item);
    this.batcher.update(items);
  }

  /** 精灵用的贴图：像素风用 nearest、不生成 mipmap、边缘 clamp */
  spriteTexture(guid: string): Promise<THREE.Texture> {
    const lib = this.host.assets;
    if (!lib) return Promise.reject(new Error('没有资产库'));
    const a = lib.resolver.get(guid);
    const key = guid + '@' + (a?.version ?? '');
    let p = this.texCache.get(key);
    if (!p) {
      p = lib.texture(guid, true).then((src) => {
        const info = lib.resolver.get(guid);
        const nearest = info?.meta.import?.texture?.filter === 'nearest';
        const t = src.clone();
        t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
        if (nearest) { t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; t.anisotropy = 1; }
        t.needsUpdate = true;
        return t;
      });
      p.catch(() => this.texCache.delete(key));
      this.texCache.set(key, p);
    }
    return p;
  }

  private material(tex: THREE.Texture | null, color: string, opacity: number): THREE.Material {
    const key = (tex?.uuid ?? 'none') + ':' + color + ':' + opacity;
    let m = this.matCache.get(key);
    if (!m) {
      const transparent = opacity < 1;
      m = new THREE.MeshBasicNodeMaterial({ map: tex, color, transparent, opacity, alphaTest: tex ? 0.5 : 0, depthWrite: !transparent, side: THREE.DoubleSide });
      this.matCache.set(key, m);
    }
    return m;
  }

  // ---------------- 精灵 ----------------
  makeSprite(id: string, raw: unknown): THREE.Mesh {
    const data = spriteData(raw);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(8), 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    const mesh = new THREE.Mesh(geo, this.material(null, data.color, data.opacity));
    mesh.userData.pick = id;
    mesh.userData.attachment = 'sprite';
    const rec: SpriteRec = { mesh, key: '', tex: null, data, selected: this.selected.has(id), item: { mesh, tex: null, layer: 0, transparent: false, quad: [0, 0, 1, 1], uv: [0, 0, 1, 1], rgba: [1, 1, 1, 1] } };
    this.sprites.set(id, rec);
    this.applySprite(rec, data);
    if (data.texture && this.host.assets) {
      const guid = data.texture;
      void this.host.track(this.spriteTexture(guid).then((t) => {
        if (this.sprites.get(id) !== rec) return;
        rec.tex = t;
        rec.key = '';
        this.applySprite(rec, rec.data);
      }).catch((e) => this.host.onError?.('精灵贴图加载失败（' + guid + '）：' + ((e as Error).message ?? e))));
    }
    return mesh;
  }

  /** 按数据更新精灵（帧、翻转、颜色、尺寸）；数据没变就跳过 */
  applySprite(rec: SpriteRec, d: SpriteData): void {
    const key = d.frame + '|' + d.flipX + '|' + d.flipY + '|' + d.color + '|' + d.opacity + '|' + d.grid + '|' + d.size + '|' + d.pivot + '|' + d.sortingLayer + '|' + d.order + '|' + (rec.tex?.uuid ?? '') + '|' + (this.batching && !rec.selected);
    if (key === rec.key) return;
    rec.key = key;
    rec.data = d;
    const cols = Math.max(1, Math.floor(d.grid[0] || 1)), rows = Math.max(1, Math.floor(d.grid[1] || 1));
    const img = rec.tex?.image as { width?: number; height?: number } | undefined;
    const fw = img?.width ? img.width / cols : PPU, fh = img?.height ? img.height / rows : PPU;
    const w = d.size[0] > 0 ? d.size[0] : fw / PPU, h = d.size[1] > 0 ? d.size[1] : fh / PPU;
    const x0 = -d.pivot[0] * w, y0 = -d.pivot[1] * h;
    const pos = rec.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    pos.array.set([x0, y0, 0, x0 + w, y0, 0, x0 + w, y0 + h, 0, x0, y0 + h, 0]);
    pos.needsUpdate = true;
    const f = Math.max(0, Math.floor(d.frame)) % (cols * rows);
    const c = f % cols, r = Math.floor(f / cols);
    let u0 = c / cols, u1 = (c + 1) / cols, v1 = 1 - r / rows, v0 = 1 - (r + 1) / rows;
    if (d.flipX) [u0, u1] = [u1, u0];
    if (d.flipY) [v0, v1] = [v1, v0];
    const uv = rec.mesh.geometry.getAttribute('uv') as THREE.BufferAttribute;
    uv.array.set([u0, v0, u1, v0, u1, v1, u0, v1]);
    uv.needsUpdate = true;
    rec.mesh.geometry.computeBoundingSphere();
    rec.mesh.geometry.computeBoundingBox();
    const own = !this.batching || rec.selected;
    rec.mesh.material = own ? this.material(rec.tex, d.color, d.opacity) : this.hiddenMat;
    rec.mesh.position.z = (LAYER_Z[d.sortingLayer] ?? 0) + d.order * 0.0004;
    rec.mesh.renderOrder = ((LAYER_Z[d.sortingLayer] ?? 0) + 2) * 10000 + d.order;
    // 合批用的实例数据
    const col = new THREE.Color(d.color);
    const it = rec.item;
    it.tex = rec.tex;
    it.layer = LAYER_Z[d.sortingLayer] ?? 0;
    it.transparent = d.opacity < 1;
    it.quad = [x0, y0, w, h];
    it.uv = [u0, v0, u1 - u0, v1 - v0];
    it.rgba = [col.r, col.g, col.b, d.opacity];
  }

  // ---------------- Tilemap ----------------
  makeTilemap(id: string, raw: unknown): THREE.Group {
    const data = withDefaults<TilemapData>('Tilemap', raw);
    const group = new THREE.Group();
    group.userData.attachment = 'tilemap';
    group.userData.pick = id;
    const lib = this.host.assets;
    const ts = tilesetNow(lib, data.tileset) ?? null;
    const rec = { group, grid: new TileGrid(Array.isArray(data.layers) ? data.layers : []), data, version: -1, ts, tex: null as THREE.Texture | null };
    this.tilemaps.set(id, rec);
    if (data.tileset && !ts && lib) {
      void this.host.track(loadTileset(lib, data.tileset).then((t) => { if (t && this.tilemaps.get(id) === rec) this.host.rebuild(id); }));
    }
    const texGuid = ts?.texture;
    if (texGuid && lib) {
      void this.host.track(this.spriteTexture(texGuid).then((t) => { if (this.tilemaps.get(id) !== rec) return; rec.tex = t; this.buildTilemap(rec); })
        .catch((e) => this.host.onError?.('图块集贴图加载失败（' + texGuid + '）：' + ((e as Error).message ?? e))));
    }
    this.buildTilemap(rec);
    return group;
  }

  /** 运行中格子变了（TileGrid 由运行时的 TilemapStore 持有）：换数据重建 */
  setTilemapGrid(id: string, grid: TileGrid): void {
    const rec = this.tilemaps.get(id);
    if (!rec) return;
    if (rec.grid === grid && rec.version === grid.version) return;
    rec.grid = grid;
    this.buildTilemap(rec);
  }

  buildTilemap(rec: { group: THREE.Group; grid: TileGrid; data: TilemapData; version: number; ts: TilesetDoc | null; tex: THREE.Texture | null }): void {
    rec.version = rec.grid.version;
    for (const c of [...rec.group.children]) { c.removeFromParent(); (c as THREE.Mesh).geometry?.dispose(); }
    const [cw, ch] = [rec.data.cellSize[0] || 1, rec.data.cellSize[1] || 1];
    const ts = rec.ts;
    const img = rec.tex?.image as { width?: number; height?: number } | undefined;
    const texW = img?.width ?? 0, texH = img?.height ?? 0;
    rec.grid.layers.forEach((l, li) => {
      if (!l.meta.visible && !this.host.editor) return;
      // 按区块分组
      const chunks = new Map<string, [number, number, number][]>();
      for (const [k, t] of l.cells) {
        const i = k.indexOf(',');
        const x = Number(k.slice(0, i)), y = Number(k.slice(i + 1));
        const ck = Math.floor(x / CHUNK) + ',' + Math.floor(y / CHUNK);
        (chunks.get(ck) ?? chunks.set(ck, []).get(ck)!).push([x, y, t]);
      }
      for (const cells of chunks.values()) {
        const n = cells.length;
        const pos = new Float32Array(n * 12), uv = new Float32Array(n * 8), col = new Float32Array(n * 12);
        const idx: number[] = [];
        const tmp = new THREE.Color();
        cells.forEach(([x, y, t], j) => {
          const px = x * cw, py = y * ch;
          pos.set([px, py, 0, px + cw, py, 0, px + cw, py + ch, 0, px, py + ch, 0], j * 12);
          if (ts && texW && texH) {
            const [rx, ry, rw, rh] = tilePixelRect(ts, t);
            const e = 0.1; // 往里缩 0.1 个像素：最近点采样在图块边缘不会取到图集里相邻图块的像素（缝线）
            const u0 = (rx + e) / texW, u1 = (rx + rw - e) / texW, v1 = 1 - (ry + e) / texH, v0 = 1 - (ry + rh - e) / texH;
            uv.set([u0, v0, u1, v0, u1, v1, u0, v1], j * 8);
            tmp.set(1, 1, 1);
          } else {
            // 没有贴图（白盒）：按图块序号上色
            tmp.setHSL(((t * 0.618) % 1), 0.45, 0.55);
          }
          for (let v = 0; v < 4; v++) col.set([tmp.r, tmp.g, tmp.b], j * 12 + v * 3);
          const b = j * 4;
          idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
        });
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
        geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
        geo.setIndex(idx);
        geo.computeBoundingSphere();
        const key = 'tile:' + (rec.tex?.uuid ?? 'none') + ':' + l.meta.tint + ':' + (l.meta.visible ? 1 : 0.35);
        let mat = this.matCache.get(key);
        if (!mat) {
          const ghost = !l.meta.visible;
          mat = new THREE.MeshBasicNodeMaterial({ map: rec.tex, color: l.meta.tint, vertexColors: true, alphaTest: rec.tex ? 0.5 : 0, transparent: ghost, opacity: ghost ? 0.35 : 1, depthWrite: !ghost, side: THREE.DoubleSide });
          this.matCache.set(key, mat);
        }
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.z = l.meta.z + li * 0.001;
        mesh.userData.pick = rec.group.userData.pick;
        mesh.userData.tileLayer = li;
        rec.group.add(mesh);
      }
    });
  }

  // ---------------- 2D 相机 ----------------
  makeCamera(id: string, raw: unknown): THREE.OrthographicCamera {
    const d = camera2dData(raw);
    const cam = new THREE.OrthographicCamera(-8, 8, 6, -6, 0.1, 2000);
    cam.position.set(0, 0, 500);
    cam.userData.attachment = 'camera';
    cam.userData.main = d.main;
    cam.userData.viewHeight = d.height / Math.max(0.05, d.zoom);
    cam.userData.camera2d = true;
    this.cameras.set(id, cam);
    return cam;
  }

  forget(id: string): void { this.sprites.delete(id); this.tilemaps.delete(id); this.cameras.delete(id); }

  dispose(): void {
    this.batcher.dispose();
    this.hiddenMat.dispose();
    for (const m of this.matCache.values()) m.dispose();
    this.matCache.clear();
    this.sprites.clear(); this.tilemaps.clear(); this.cameras.clear();
  }
}