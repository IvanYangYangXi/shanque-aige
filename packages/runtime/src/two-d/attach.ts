// 2D 运行时的逻辑部分（Play 和无头模拟共用）：Tilemap 数据、2D 物理、帧动画、2D 相机状态，注册到 @aige/core 的 2D 后端插槽。
import { clearCollision2DListeners, defaultsOf, getComponentDef, setTwoDBackend, sceneUses2D, type Camera2DApi, type TilemapApi, type TilesetDoc, type Vec2, type World } from '@aige/core';
import { defineSystem } from '@aige/core';
import { createPhysics2DSystem, initPhysics2D, type Physics2DSystem } from './physics2d';
import { createSpriteAnimator } from './sprite-anim';
import { TilemapStore } from './tilemap-store';

export interface Camera2DState {
  /** 当前注视点 */
  pos: Vec2;
  zoom: number;
  follow: string | null;
  /** 脚本改过（覆盖组件里的值） */
  overrides: { follow?: string | null; zoom?: number };
  shake: { strength: number; until: number };
  /** 脚本 moveTo：下一帧直接跳过去 */
  snap: Vec2 | null;
  /** 画面宽高比（渲染时更新；无头默认 16:9），限制范围时用 */
  aspect: number;
  /** 主 2D 相机实体 */
  entity: string | null;
}

export interface TwoDRuntime {
  store: TilemapStore;
  physics: Physics2DSystem;
  camera: Camera2DState;
  dispose(): void;
}

export interface Attach2DOptions {
  /** 图块集资产（GUID → 内容）；Play 时由运行时加载，无头模拟由 Core 随场景发过来 */
  tilesets: (guid: string | null) => TilesetDoc | undefined;
  gravity?: number;
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void;
  /** 只在场景用到 2D 组件时才挂（默认 true） */
  onlyIfUsed?: boolean;
  doc?: { entities: { components: Record<string, unknown> }[] };
}

/** 挂上 2D 运行时（物理、帧动画、Tilemap、相机状态），返回 null 表示场景里没有 2D 组件 */
export async function attach2D(world: World, o: Attach2DOptions): Promise<TwoDRuntime | null> {
  if (o.onlyIfUsed !== false && o.doc && !sceneUses2D(o.doc)) { setTwoDBackend(null); return null; }
  clearCollision2DListeners();
  const R = await initPhysics2D();
  const store = new TilemapStore(world, o.tilesets);
  const physics = createPhysics2DSystem(R, { store, gravity: o.gravity, onWarn: (m) => o.log?.('warn', m) });
  const anim = createSpriteAnimator();
  world.addSystem(physics);
  world.addSystem(anim.system);
  const camera: Camera2DState = { pos: [0, 0], zoom: 1, follow: null, overrides: {}, shake: { strength: 0, until: 0 }, snap: null, aspect: 16 / 9, entity: null };
  // 初始注视点：主 2D 相机实体的位置
  for (const r of world.entities.values()) {
    if (!r.components.has('Camera2D')) continue;
    const c = { ...(defaultsOf(getComponentDef('Camera2D')!) as object), ...(r.components.get('Camera2D') as object) } as { main: boolean; zoom: number; follow: string };
    if (!c.main) continue;
    const p = (r.components.get('Transform') as { pos?: number[] } | undefined)?.pos ?? [0, 0, 0];
    camera.pos = [p[0] ?? 0, p[1] ?? 0];
    camera.zoom = c.zoom;
    camera.follow = c.follow || null;
    camera.entity = r.id;
    break;
  }
  if (camera.entity) world.addSystem(camera2dFollowSystem(camera));
  const resolveMap = (e: string) => {
    const m = store.resolve(e);
    if (!m) throw new Error('tilemap：找不到带 Tilemap 组件的实体 ' + e);
    return m;
  };
  const layerOf = (m: ReturnType<typeof resolveMap>, layer?: string | number) => {
    const i = m.grid.layerIndex(layer);
    if (i < 0) throw new Error('tilemap：没有图层 ' + String(layer) + '（现有：' + m.grid.layers.map((l) => l.meta.name).join('、') + '）');
    return i;
  };
  const tilemap: TilemapApi = {
    get: (e, x, y, layer) => { const m = resolveMap(e); return m.grid.get(layerOf(m, layer), Math.floor(x), Math.floor(y)); },
    set: (e, x, y, tile, layer) => { const m = resolveMap(e); return m.grid.set(layerOf(m, layer), Math.floor(x), Math.floor(y), tile < 0 ? -1 : Math.floor(tile)); },
    fill: (e, rect, tile, layer) => {
      const m = resolveMap(e); const li = layerOf(m, layer);
      let n = 0;
      for (let y = Math.min(rect[1], rect[3]); y <= Math.max(rect[1], rect[3]); y++) for (let x = Math.min(rect[0], rect[2]); x <= Math.max(rect[0], rect[2]); x++) if (m.grid.set(li, x, y, tile)) n++;
      return n;
    },
    cellAt: (e, p) => store.cellAt(resolveMap(e), p),
    cellCenter: (e, c) => store.cellCenter(resolveMap(e), c),
    tags: (e, tile) => [...(store.tilesetOf(resolveMap(e).tileset)?.tiles[String(tile)]?.tags ?? [])],
    find: (e, tag, layer) => {
      const m = resolveMap(e);
      const ts = store.tilesetOf(m.tileset);
      const out: [number, number, number][] = [];
      const layers = layer === undefined ? m.grid.layers : [m.grid.layers[layerOf(m, layer)]!];
      for (const l of layers) for (const [k, t] of l.cells) if (ts?.tiles[String(t)]?.tags?.includes(tag)) { const i = k.indexOf(','); out.push([Number(k.slice(0, i)), Number(k.slice(i + 1)), t]); }
      return out;
    },
  };
  const cam: Camera2DApi = {
    follow: (t) => { camera.overrides.follow = t; camera.follow = t; },
    zoom: () => camera.zoom,
    setZoom: (z) => { camera.overrides.zoom = Math.max(0.05, Math.min(20, z)); camera.zoom = camera.overrides.zoom; },
    shake: (s, sec) => { camera.shake = { strength: Math.max(0, s), until: world.time.elapsed + Math.max(0, sec) }; },
    position: () => [camera.pos[0], camera.pos[1]],
    moveTo: (p) => { camera.snap = [p[0], p[1]]; camera.pos = [p[0], p[1]]; },
  };
  setTwoDBackend({ physics: physics.api, sprites: anim.api, tilemap, camera: cam });
  o.log?.('info', '2D 运行时：' + store.maps.size + ' 个 Tilemap，Rapier 2D');
  return { store, physics, camera, dispose: () => { setTwoDBackend(null); clearCollision2DListeners(); } };
}
interface Cam2D { height: number; zoom: number; follow: string; offset: Vec2; smoothing: number; deadZone: Vec2; bounded: boolean; min: Vec2; max: Vec2 }

/** 2D 相机跟随（逻辑部分，固定步）：平滑、死区、范围限制，结果写回相机实体的 Transform.pos（run_eval 能读到） */
export function camera2dFollowSystem(state: Camera2DState) {
  return defineSystem({
    name: 'aige.camera2d',
    phase: 'post-logic',
    update({ world, dt }) {
      const id = state.entity;
      const rec = id ? world.entities.get(id) : undefined;
      if (!rec) return;
      const c = { ...(defaultsOf(getComponentDef('Camera2D')!) as object), ...(rec.components.get('Camera2D') as object) } as Cam2D;
      const tr = rec.components.get('Transform') as { pos: number[] } | undefined;
      if (!tr) return;
      state.zoom = state.overrides.zoom ?? c.zoom;
      const follow = state.overrides.follow !== undefined ? state.overrides.follow : (c.follow || null);
      let [x, y] = state.pos;
      if (state.snap) { [x, y] = state.snap; state.snap = null; }
      else if (follow) {
        const t = world.entities.get(follow) ?? [...world.entities.values()].find((r) => r.name === follow);
        const tp = (t?.components.get('Transform') as { pos?: number[] } | undefined)?.pos;
        if (tp) {
          let tx = (tp[0] ?? 0) + c.offset[0], ty = (tp[1] ?? 0) + c.offset[1];
          // 死区：目标在死区内时不动，超出时只追超出的部分
          const dzx = c.deadZone[0] / 2, dzy = c.deadZone[1] / 2;
          if (dzx > 0) tx = tx > x + dzx ? tx - dzx : tx < x - dzx ? tx + dzx : x;
          if (dzy > 0) ty = ty > y + dzy ? ty - dzy : ty < y - dzy ? ty + dzy : y;
          const k = c.smoothing > 0 ? 1 - Math.exp(-c.smoothing * dt) : 1;
          x += (tx - x) * k; y += (ty - y) * k;
        }
      }
      if (c.bounded) {
        const hh = c.height / Math.max(0.05, state.zoom) / 2, hw = hh * state.aspect;
        const cx = (lo: number, hi: number, v: number, h: number) => (hi - lo <= 2 * h ? (lo + hi) / 2 : Math.max(lo + h, Math.min(hi - h, v)));
        x = cx(c.min[0], c.max[0], x, hw); y = cx(c.min[1], c.max[1], y, hh);
      }
      state.pos = [x, y];
      tr.pos = [x, y, tr.pos[2] ?? 0];
    },
  });
}