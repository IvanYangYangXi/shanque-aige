// Rapier 2D 物理（docs/04 第 15.3 节）：2D 刚体 / 碰撞体、Tilemap 合并碰撞、2D 角色控制器（地面检测、斜坡、单向平台）、射线和重叠查询。
// 逻辑部分，不依赖 DOM，无头模拟里同样运行。运行中 spawn / destroy 的实体每个固定步自动增删刚体；运行中改图块下一个固定步重建碰撞。
// 斜坡 / 半格 / 自定义形状图块（tileset 每格 shape）生成凸多边形碰撞；2D 关节（Joint2D）；碰撞事件（进入 / 离开 / 停留，见 collisions2d.ts）。
import RAPIER from '@dimforge/rapier2d-compat';
import { defaultsOf, defineSystem, getComponentDef, mergeTileColliders, tileCollideOf, tileShapeOf, type MoveResult2D, type Physics2DApi, type QueryFilter2D, type RayHit2D, type SystemDef, type Vec2, type World } from '@aige/core';
import type { TilemapStore } from './tilemap-store';
import { createCollisionTracker } from './collisions2d';
import { createJoints2D } from './joints2d';

let ready: Promise<typeof RAPIER> | null = null;
/** 初始化 Rapier 2D（wasm 只加载一次） */
export function initPhysics2D(): Promise<typeof RAPIER> {
  ready ??= RAPIER.init().then(() => RAPIER);
  return ready;
}

interface Tr { pos: number[]; rot: number[]; scale: number[] }
interface Rb2 { type: 'fixed' | 'dynamic' | 'kinematic'; mass: number; linearDamping: number; gravityScale: number; lockRotation: boolean; ccd: boolean }
interface Col2 { shape: 'box' | 'circle' | 'capsule' | 'polygon'; size: Vec2; offset: Vec2; points: Vec2[]; friction: number; restitution: number; sensor: boolean; oneWay: boolean }
interface Cc2 { gravity: number; maxFallSpeed: number; maxSlope: number; snapToGround: number; skin: number }

const withDefaults = <T>(name: string, raw: unknown): T => ({ ...(defaultsOf(getComponentDef(name)!) as object), ...(raw as object) }) as T;
const DEG = Math.PI / 180;

export interface Physics2DOptions {
  gravity?: number;
  onWarn?: (msg: string) => void;
  store: TilemapStore;
}

export type Physics2DSystem = SystemDef & {
  api: Physics2DApi;
  rapier: () => RAPIER.World | null;
  ownerOf: (c: RAPIER.Collider) => string | null;
  /** 统计（测试和 run_eval 用）：刚体数、Tilemap 碰撞矩形数 */
  stats: () => { bodies: number; tileColliders: number; oneWay: number; joints: number; contacts: number; slopes: number };
};

export interface BodyRec { body: RAPIER.RigidBody; type: Rb2['type']; collider?: RAPIER.Collider; key: string }
interface CcRec { kcc: RAPIER.KinematicCharacterController; vy: number; cfg: Cc2; grounded: boolean; dropUntil: number; lastVx: number; groundN: { x: number; y: number } | null }

export function createPhysics2DSystem(R: typeof RAPIER, opts: Physics2DOptions): Physics2DSystem {
  let world: RAPIER.World | null = null;
  let ecs: World | null = null;
  const bodies = new Map<string, BodyRec>();
  const owners = new Map<number, string>();
  /** 单向平台碰撞体（只支持盒子：顶面 = 中心 y + 半高） */
  const oneWay = new Set<number>();
  const ccs = new Map<string, CcRec>();
  const tileCols = new Map<string, { body: RAPIER.RigidBody; colliders: RAPIER.Collider[]; version: number; pos: string; slopes: number }>();
  const joints = createJoints2D(R, { world: () => world, ecs: () => ecs, bodies, resolve: (x) => resolve(x), warn: (k, m) => warnOnce(k, m) });
  const tracker = createCollisionTracker(R, { world: () => world, ecs: () => ecs, owners, bodies });
  const store = opts.store;
  const warned = new Set<string>();
  const warnOnce = (k: string, m: string) => { if (!warned.has(k)) { warned.add(k); opts.onWarn?.(m); } };

  const resolve = (idOrName: string): string | null => {
    if (!ecs) return null;
    if (ecs.entities.has(idOrName)) return idOrName;
    for (const r of ecs.entities.values()) if (r.name === idOrName) return r.id;
    return null;
  };
  const exclusion = (f?: QueryFilter2D) => { const ex = new Set((f?.exclude ?? []).map((x) => resolve(x) ?? x)); return ex.size ? (c: RAPIER.Collider) => !ex.has(owners.get(c.handle) ?? '') : undefined; };
  const flags = (f?: QueryFilter2D) => (f?.sensors ? undefined : R.QueryFilterFlags.EXCLUDE_SENSORS);
  const refreshQueries = () => { const w = world as unknown as { propagateModifiedBodyPositionsToColliders?: () => void; updateSceneQueries?: () => void } | null; w?.propagateModifiedBodyPositionsToColliders?.(); w?.updateSceneQueries?.(); };
  const oneWayTop = (c: RAPIER.Collider): number => c.translation().y + (c.halfExtents?.()?.y ?? 0);
  /** 单向平台单独一个碰撞组：角色控制器的移动查询不包含它们（落到平台上由 landOnOneWay 处理），其他刚体和射线照常碰撞 */
  const ONEWAY_GROUPS = (0x0002 << 16) | 0xffff;
  const CC_QUERY_GROUPS = (0x0001 << 16) | 0x0001;
  const CHARACTER_GROUPS = (0x0004 << 16) | 0xffff;
  const markOneWay = (c: RAPIER.Collider) => { oneWay.add(c.handle); c.setCollisionGroups(ONEWAY_GROUPS); };

  function colliderDesc(col: Col2, scale: Vec2): RAPIER.ColliderDesc | null {
    const sx = Math.abs(col.size[0] * scale[0]), sy = Math.abs(col.size[1] * scale[1]);
    switch (col.shape) {
      case 'circle': return R.ColliderDesc.ball(Math.max(sx, 1e-3) / 2);
      case 'capsule': { const r = Math.max(sx, 1e-3) / 2; return R.ColliderDesc.capsule(Math.max(sy / 2 - r, 1e-3), r); }
      case 'polygon': {
        if ((col.points?.length ?? 0) < 3) return null;
        const pts = new Float32Array(col.points.flatMap((p) => [p[0] * scale[0], p[1] * scale[1]]));
        return R.ColliderDesc.convexHull(pts);
      }
      default: return R.ColliderDesc.cuboid(Math.max(sx, 1e-3) / 2, Math.max(sy, 1e-3) / 2);
    }
  }

  function createBody(id: string): void {
    const r = ecs!.entities.get(id)!;
    const comps = r.components;
    const tr = comps.get('Transform') as unknown as Tr;
    const rb = comps.has('RigidBody2D') ? withDefaults<Rb2>('RigidBody2D', comps.get('RigidBody2D')) : undefined;
    const col = comps.has('Collider2D') ? withDefaults<Col2>('Collider2D', comps.get('Collider2D')) : undefined;
    const cc = comps.has('CharacterController2D') ? withDefaults<Cc2>('CharacterController2D', comps.get('CharacterController2D')) : undefined;
    const type: Rb2['type'] = cc ? 'kinematic' : rb?.type ?? 'fixed';
    const desc = type === 'dynamic' ? R.RigidBodyDesc.dynamic() : type === 'kinematic' ? R.RigidBodyDesc.kinematicPositionBased() : R.RigidBodyDesc.fixed();
    desc.setTranslation(tr.pos[0] ?? 0, tr.pos[1] ?? 0).setRotation((tr.rot[2] ?? 0) * DEG);
    if (rb && !cc) {
      desc.setLinearDamping(rb.linearDamping).setGravityScale(rb.gravityScale).setCcdEnabled(rb.ccd);
      if (rb.lockRotation) desc.lockRotations();
    }
    const body = world!.createRigidBody(desc);
    let collider: RAPIER.Collider | undefined;
    const effCol: Col2 | undefined = col ?? (cc ? { shape: 'box', size: [0.8, 1], offset: [0, 0.5], points: [], friction: 0, restitution: 0, sensor: false, oneWay: false } : undefined);
    if (cc && !col) warnOnce('cc:' + id, '2D 角色 ' + r.name + ' 有 CharacterController2D 但没有 Collider2D，按 0.8×1 米的盒子处理');
    if (effCol) {
      const cd = colliderDesc(effCol, [tr.scale[0] ?? 1, tr.scale[1] ?? 1]);
      if (!cd) warnOnce('poly:' + id, '2D 碰撞体 ' + r.name + ' 的多边形顶点不足 3 个或不是凸多边形');
      else {
        cd.setTranslation(effCol.offset[0] * (tr.scale[0] ?? 1), effCol.offset[1] * (tr.scale[1] ?? 1)).setFriction(effCol.friction).setRestitution(effCol.restitution).setSensor(effCol.sensor);
        if (rb && type === 'dynamic') cd.setMass(Math.max(rb.mass, 1e-4));
        collider = world!.createCollider(cd, body);
        owners.set(collider.handle, id);
        if (effCol.oneWay) { if (effCol.shape === 'box') markOneWay(collider); else warnOnce('ow:' + id, '单向平台只支持 box 形状：' + r.name); }
      }
    } else if (rb) warnOnce('nocol:' + id, '实体 ' + r.name + ' 有 RigidBody2D 但没有 Collider2D，不会发生碰撞');
    bodies.set(id, { body, type, collider, key: '' });
    if (cc && collider) {
      const kcc = world!.createCharacterController(cc.skin);
      kcc.setUp({ x: 0, y: 1 });
      kcc.setSlideEnabled(true);
      kcc.setNormalNudgeFactor(1e-3);
      kcc.setMaxSlopeClimbAngle(cc.maxSlope * DEG);
      kcc.setMinSlopeSlideAngle(Math.min(89, cc.maxSlope + 2) * DEG);
      if (cc.snapToGround > 0) kcc.enableSnapToGround(cc.snapToGround);
      kcc.setApplyImpulsesToDynamicBodies(true);
      ccs.set(id, { kcc, vy: 0, cfg: cc, grounded: false, dropUntil: -1, lastVx: 0, groundN: null });
      // 角色之间不互相挡（联机时多个玩家角色重叠出生、互相穿过；docs/15）：角色的碰撞体不在角色移动查询的组里，刚体和射线照常碰到它
      if (!effCol?.oneWay) collider.setCollisionGroups(CHARACTER_GROUPS);

    }
  }

  function removeBody(id: string): void {
    const b = bodies.get(id);
    if (!b || !world) return;
    joints.forget(id);
    const cc = ccs.get(id);
    if (cc) { world.removeCharacterController(cc.kcc); ccs.delete(id); }
    if (b.collider) { owners.delete(b.collider.handle); oneWay.delete(b.collider.handle); }
    world.removeRigidBody(b.body);
    bodies.delete(id);
  }

  /** 新增 / 删除刚体（运行中 spawn、destroy 的实体） */
  function syncBodies(): void {
    if (!ecs || !world) return;
    for (const r of ecs.entities.values()) {
      if (r.alive === false || bodies.has(r.id) || !r.components.has('Transform')) continue;
      if (r.components.has('Collider2D') || r.components.has('RigidBody2D') || r.components.has('CharacterController2D')) createBody(r.id);
    }
    for (const id of [...bodies.keys()]) { const r = ecs.entities.get(id); if (!r || r.alive === false) removeBody(id); }
  }

  /** Tilemap 碰撞：格子变了、实体移动了就重建（合并成尽量少的矩形） */
  function syncTiles(): boolean {
    if (!world) return false;
    store.sync();
    let changed = false;
    for (const [id, t] of tileCols) if (!store.maps.has(id)) { world.removeRigidBody(t.body); for (const c of t.colliders) { owners.delete(c.handle); oneWay.delete(c.handle); } tileCols.delete(id); changed = true; }
    for (const e of store.maps.values()) {
      const o = store.originOf(e.id);
      const posKey = o.pos.join(',') + '|' + o.scale.join(',');
      const cur = tileCols.get(e.id);
      if (cur && cur.version === e.grid.version && cur.pos === posKey) continue;
      if (cur) { world.removeRigidBody(cur.body); for (const c of cur.colliders) { owners.delete(c.handle); oneWay.delete(c.handle); } }
      let slopes = 0;
      const body = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(o.pos[0], o.pos[1]));
      const ts = store.tilesetOf(e.tileset);
      if (e.tileset && !ts) warnOnce('ts:' + e.id, 'Tilemap 的图块集没有加载（' + e.tileset + '）：所有图块按实心碰撞处理');
      const cells: [number, number, number][] = [];
      for (const l of e.grid.layers) if (l.meta.collide) for (const [k, t] of l.cells) { const i = k.indexOf(','); cells.push([Number(k.slice(0, i)), Number(k.slice(i + 1)), t]); }
      const cw = e.cellSize[0] * o.scale[0], ch = e.cellSize[1] * o.scale[1];
      const colliders: RAPIER.Collider[] = [];
      for (const rc of mergeTileColliders(cells, (t) => tileCollideOf(ts, t), (t) => tileShapeOf(ts, t))) {
        let cd: RAPIER.ColliderDesc | null;
        if (rc.poly) {
          cd = R.ColliderDesc.convexHull(new Float32Array(rc.poly.flatMap(([px, py]) => [px * cw, py * ch])));
          if (!cd) { warnOnce('tilepoly:' + e.id, 'Tilemap 有图块的碰撞形状不是合法的凸多边形，已忽略'); continue; }
          if (rc.kind === 'oneway') warnOnce('owpoly:' + e.id, '单向平台只支持整格 / 半格图块，斜坡按实心处理');
        } else cd = R.ColliderDesc.cuboid(Math.abs(rc.w * cw) / 2, Math.abs(rc.h * ch) / 2).setTranslation((rc.x + rc.w / 2) * cw, (rc.y + rc.h / 2) * ch);
        cd.setFriction(0.2);
        const c = world.createCollider(cd, body);
        owners.set(c.handle, e.id);
        if (rc.poly) slopes++;
        else if (rc.kind === 'oneway') markOneWay(c);
        colliders.push(c);
      }
      tileCols.set(e.id, { body, colliders, version: e.grid.version, pos: posKey, slopes });
      changed = true;
    }
    return changed;
  }

  const api: Physics2DApi = {
    raycast(origin, dir, maxDistance = 1000, f): RayHit2D | null {
      if (!world) return null;
      const len = Math.hypot(dir[0], dir[1]) || 1;
      const d = { x: dir[0] / len, y: dir[1] / len };
      const hit = world.castRayAndGetNormal(new R.Ray({ x: origin[0], y: origin[1] }, d), maxDistance, true, flags(f), undefined, undefined, undefined, exclusion(f));
      if (!hit) return null;
      const t = hit.timeOfImpact;
      return { entity: owners.get(hit.collider.handle) ?? null, distance: t, point: [origin[0] + d.x * t, origin[1] + d.y * t], normal: [hit.normal.x, hit.normal.y] };
    },
    overlapBox(center, h, f) { return overlap(new R.Cuboid(Math.abs(h[0]), Math.abs(h[1])), center, f); },
    overlapCircle(center, r, f) { return overlap(new R.Ball(Math.max(r, 1e-4)), center, f); },
    move(entity, delta, dt = 1 / 60): MoveResult2D {
      const id = resolve(entity);
      const b = id ? bodies.get(id) : undefined;
      const cc = id ? ccs.get(id) : undefined;
      const d: Vec2 = typeof delta === 'number' ? [delta, 0] : [delta?.[0] ?? 0, delta?.[1] ?? 0];
      if (!world || !id || !b || !cc || !b.collider) {
        warnOnce('move:' + entity, 'physics2d.move：实体 ' + entity + ' 没有 CharacterController2D + Collider2D');
        return { grounded: false, ceiling: false, wall: 0, moved: [0, 0], hits: [], vy: 0 };
      }
      const now = ecs?.time.elapsed ?? 0;
      cc.vy = cc.cfg.gravity > 0 ? Math.max(cc.vy - cc.cfg.gravity * dt, -cc.cfg.maxFallSpeed) : 0;
      const want = { x: d[0], y: d[1] + cc.vy * dt };
      const gn = cc.grounded ? cc.groundN : null;
      const self = b.collider;
      const pos = b.body.translation();
      const half = halfSizeOf(self);
      const feet = self.translation().y - half[1];
      const dropping = now < cc.dropUntil;
      // 站在斜坡上：沿坡面切线移动（Rapier 的角色控制器在坡上会把横向位移投影到坡面，速度打折），
      // 切线方向扫掠没有碰到东西就直接移过去，再往下贴地（坡顶 / 坡底的转折由贴地处理）；碰到东西时按普通移动
      let slope: { x: number; y: number } | null = null;
      if (gn && Math.abs(gn.x) > 0.02 && gn.y > 0.05 && Math.abs(d[0]) > 1e-6 && Math.abs(d[1]) < 1e-9 && cc.vy <= 1e-6) {
        const tv = { x: d[0], y: d[0] * (-gn.x / gn.y) };
        const hit = world.castShape(self.translation(), self.rotation(), tv, self.shape, 0, 1, false, R.QueryFilterFlags.EXCLUDE_SENSORS, CC_QUERY_GROUPS, self);
        if (!hit) slope = tv;
      }
      const m = { x: 0, y: 0 };
      let extraCols: { collider: RAPIER.Collider | null; n: { x: number; y: number } }[] = [];
      const collect = () => { const out: typeof extraCols = []; for (let i = 0; i < cc.kcc.numComputedCollisions(); i++) { const c = cc.kcc.computedCollision(i); if (c) out.push({ collider: c.collider ?? null, n: { x: c.normal1.x, y: c.normal1.y } }); } return out; };
      if (slope) {
        const t0 = b.body.translation();
        b.body.setTranslation({ x: t0.x + slope.x, y: t0.y + slope.y }, true);
        refreshQueries();
        cc.kcc.computeColliderMovement(self, { x: 0, y: -(Math.abs(slope.y) + cc.cfg.skin + 0.05) }, R.QueryFilterFlags.EXCLUDE_SENSORS, CC_QUERY_GROUPS);
        const mm = cc.kcc.computedMovement();
        b.body.setTranslation(t0, true);
        refreshQueries();
        m.x = slope.x + mm.x; m.y = slope.y + mm.y;
        cc.vy = 0;
      } else if (cc.grounded && want.y <= 0 && Math.abs(want.x) > 1e-6) {
        // 站在地上横向走：横向和竖直分两次算（一次算斜向位移时，Rapier 偶尔在贴地状态下把横向位移整个吃掉）
        cc.kcc.computeColliderMovement(self, { x: want.x, y: 0 }, R.QueryFilterFlags.EXCLUDE_SENSORS, CC_QUERY_GROUPS);
        const h = cc.kcc.computedMovement();
        const hx = h.x, hy = h.y;
        const cols = collect();
        const t0 = b.body.translation();
        b.body.setTranslation({ x: t0.x + hx, y: t0.y + hy }, true);
        refreshQueries();
        cc.kcc.computeColliderMovement(self, { x: 0, y: want.y }, R.QueryFilterFlags.EXCLUDE_SENSORS, CC_QUERY_GROUPS);
        const v = cc.kcc.computedMovement();
        b.body.setTranslation(t0, true);
        refreshQueries();
        m.x = hx + v.x; m.y = hy + v.y;
        extraCols = cols;
      } else {
        cc.kcc.computeColliderMovement(self, want, R.QueryFilterFlags.EXCLUDE_SENSORS, CC_QUERY_GROUPS);
        const mm = cc.kcc.computedMovement();
        m.x = mm.x; m.y = mm.y;
      }
      let grounded = (cc.kcc.computedGrounded() || !!slope) && cc.vy <= 1e-6;
      // 单向平台：只在下落（或站着）且移动前脚底不低于平台顶面时挡住
      if (!dropping && want.y <= 1e-6 && oneWay.size) {
        const cx = self.translation().x + m.x;
        let best = -Infinity;
        for (const h of oneWay) {
          const c = world.getCollider(h);
          if (!c) continue;
          const he = c.halfExtents();
          if (!he) continue;
          const ct = c.translation();
          const top = ct.y + he.y;
          if (Math.abs(cx - ct.x) >= he.x + half[0] - 0.01) continue;
          if (feet < top - 0.06 || feet + m.y > top + cc.cfg.skin + 1e-4) continue;
          if (top > best) best = top;
        }
        if (best > -Infinity) { m.y = best + cc.cfg.skin - feet; grounded = true; }
      }
      // 地面法线（下一步斜坡移动用）和真正的墙（法线比最大坡度还陡、迎着移动方向）
      const minGroundY = Math.cos(cc.cfg.maxSlope * DEG) - 1e-3;
      let groundN: { x: number; y: number } | null = null, steep = false;
      const allCols = [...extraCols, ...collect()];
      for (const { n } of allCols) { // n：对方表面的法线（指向角色）
        if (n.y >= minGroundY) { if (!groundN || n.y < groundN.y) groundN = { x: n.x, y: n.y }; }
        else if (n.y > -minGroundY && Math.abs(n.x) > 0.3 && Math.sign(n.x) === -Math.sign(want.x)) steep = true;
      }
      cc.groundN = groundN ?? (slope ? gn : null);
      const ceiling = want.y > 1e-6 && m.y < want.y - 1e-4 && !gn;
      const blocked = Math.abs(want.x) > 1e-6 && Math.abs(m.x) < Math.abs(want.x) - 1e-4;
      const wall: -1 | 0 | 1 = blocked && (steep || !groundN) ? (want.x > 0 ? 1 : -1) : 0;
      if ((grounded && cc.vy < 0) || ceiling) cc.vy = 0;
      cc.grounded = grounded;
      cc.lastVx = dt > 0 ? m.x / dt : 0;
      const hits = new Set<string>();
      for (const c of allCols) { const o = c.collider ? owners.get(c.collider.handle) : undefined; if (o && o !== id) hits.add(o); }
      const np = { x: pos.x + m.x, y: pos.y + m.y };
      b.body.setTranslation(np, true);
      refreshQueries();
      const tr = ecs?.entities.get(id)?.components.get('Transform') as unknown as Tr | undefined;
      if (tr) tr.pos = [np.x, np.y, tr.pos[2] ?? 0];
      return { grounded, ceiling, wall, moved: [m.x, m.y], hits: [...hits], vy: cc.vy };
    },
    jump(entity, speed) {
      const id = resolve(entity);
      const cc = id ? ccs.get(id) : undefined;
      if (!cc) { warnOnce('jump:' + entity, 'physics2d.jump：实体 ' + entity + ' 没有 CharacterController2D'); return false; }
      cc.vy = Number.isFinite(speed) ? speed : 0;
      cc.grounded = false;
      return true;
    },
    dropThrough(entity, seconds = 0.25) {
      const id = resolve(entity);
      const cc = id ? ccs.get(id) : undefined;
      if (cc) cc.dropUntil = (ecs?.time.elapsed ?? 0) + Math.max(0, seconds);
    },
    grounded(entity) { const id = resolve(entity); return !!(id && ccs.get(id)?.grounded); },
    velocity(entity): Vec2 {
      const id = resolve(entity);
      if (!id) return [0, 0];
      const cc = ccs.get(id);
      if (cc) return [cc.lastVx, cc.vy];
      const b = bodies.get(id);
      if (!b) return [0, 0];
      const v = b.body.linvel();
      return [v.x, v.y];
    },
    setVelocity(entity, v) {
      const id = resolve(entity);
      if (!id) return;
      const cc = ccs.get(id);
      if (cc) { cc.vy = v[1]; return; }
      bodies.get(id)?.body.setLinvel({ x: v[0], y: v[1] }, true);
    },
    applyImpulse(entity, imp) { const id = resolve(entity); if (id) bodies.get(id)?.body.applyImpulse({ x: imp[0], y: imp[1] }, true); },
    setPosition(entity, p) {
      const id = resolve(entity);
      if (!id) return;
      const b = bodies.get(id);
      if (b) { b.body.setTranslation({ x: p[0], y: p[1] }, true); if (b.type === 'dynamic') { b.body.setLinvel({ x: 0, y: 0 }, true); b.body.setAngvel(0, true); } refreshQueries(); }
      const cc = ccs.get(id);
      if (cc) cc.vy = 0;
      const tr = ecs?.entities.get(id)?.components.get('Transform') as unknown as Tr | undefined;
      if (tr) tr.pos = [p[0], p[1], tr.pos[2] ?? 0];
    },
    contacts(entity) { const id = resolve(entity); return id ? tracker.contactsOf(id) : []; },
  };

  /** 碰撞体的半宽、半高（盒、圆、胶囊；其他形状按 AABB 近似） */
  function halfSizeOf(c: RAPIER.Collider): Vec2 {
    const t = c.shape.type;
    if (t === R.ShapeType.Cuboid) { const he = c.halfExtents()!; return [he.x, he.y]; }
    if (t === R.ShapeType.Ball) { const r = c.radius(); return [r, r]; }
    if (t === R.ShapeType.Capsule) { const r = c.radius(); return [r, c.halfHeight() + r]; }
    return [0.5, 0.5];
  }

  function overlap(shape: RAPIER.Shape, center: Vec2, f?: QueryFilter2D): string[] {
    if (!world) return [];
    const out = new Set<string>();
    world.intersectionsWithShape({ x: center[0], y: center[1] }, 0, shape, (c) => { const o = owners.get(c.handle); if (o) out.add(o); return true; }, flags(f), undefined, undefined, undefined, exclusion(f));
    return [...out];
  }

  return Object.assign(defineSystem({
    name: 'aige.physics2d',
    phase: 'physics',
    init(w: World) {
      ecs = w;
      world = new R.World({ x: 0, y: -(opts.gravity ?? 9.81) });
      syncBodies();
      syncTiles();
      joints.sync();
      refreshQueries();
    },
    update({ world: w, dt }) {
      if (!world) return;
      store.flush();
      syncBodies();
      syncTiles();
      joints.sync();
      for (const [id, b] of bodies) {
        if (b.type !== 'kinematic' || ccs.has(id)) continue;
        const tr = w.entities.get(id)?.components.get('Transform') as unknown as Tr | undefined;
        if (!tr) continue;
        b.body.setNextKinematicTranslation({ x: tr.pos[0] ?? 0, y: tr.pos[1] ?? 0 });
        b.body.setNextKinematicRotation((tr.rot[2] ?? 0) * DEG);
      }
      world.timestep = dt;
      world.step();
      for (const [id, b] of bodies) {
        if (b.type !== 'dynamic') continue;
        const tr = w.entities.get(id)?.components.get('Transform') as unknown as Tr | undefined;
        if (!tr) continue;
        const p = b.body.translation();
        tr.pos = [p.x, p.y, tr.pos[2] ?? 0];
        tr.rot = [tr.rot[0] ?? 0, tr.rot[1] ?? 0, (b.body.rotation() / DEG)];
      }
      tracker.update(w);
    },
    dispose() {
      joints.clear();
      tracker.clear();
      for (const c of ccs.values()) world?.removeCharacterController(c.kcc);
      ccs.clear();
      world?.free();
      world = null;
      ecs = null;
      bodies.clear();
      owners.clear();
      oneWay.clear();
      tileCols.clear();
    },
  }), {
    api,
    rapier: () => world,
    ownerOf: (c: RAPIER.Collider) => owners.get(c.handle) ?? null,
    stats: () => ({ bodies: bodies.size, tileColliders: [...tileCols.values()].reduce((n, t) => n + t.colliders.length, 0), oneWay: oneWay.size, joints: joints.count(), contacts: tracker.pairCount(), slopes: [...tileCols.values()].reduce((n, t) => n + t.slopes, 0) }),
  });
}