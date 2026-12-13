// 脚本用的 2D API（docs/04 第 15 节）：physics2d（射线、重叠、2D 角色控制器）、sprites（帧动画）、tilemap（读写图块）、camera2d。
// 实现由运行时 / 无头模拟在开始时注册（@aige/core 的 2D 后端插槽）；场景里没有 2D 组件时调用会抛出带提示的错误。
import { getTwoDBackend, onCollision2D, SPRITE_END_EVENT, SPRITE_EVENT, type Collision2DEvent, type MoveResult2D, type QueryFilter2D, type RayHit2D, type TwoDBackend, type Vec2 } from '@aige/core';

export type { Collision2DEvent, MoveResult2D, QueryFilter2D, RayHit2D };
export { Sprite, SpriteAnimator, Tilemap, Camera2D, Parallax, RigidBody2D, Collider2D, CharacterController2D, Joint2D, SPRITE_EVENT, SPRITE_END_EVENT, COLLISION2D_ENTER, COLLISION2D_EXIT } from '@aige/core';

type EntityLike = string | { id: string };
const idOf = (e: EntityLike) => (typeof e === 'string' ? e : e.id);

function b(): TwoDBackend {
  const x = getTwoDBackend();
  if (!x) throw new Error('2D 运行时不可用：场景里没有 2D 组件（Sprite / Tilemap / Collider2D / Camera2D …），或者不在运行中');
  return x;
}

export const physics2d = {
  raycast: (origin: Vec2, dir: Vec2, maxDistance?: number, filter?: QueryFilter2D): RayHit2D | null => b().physics.raycast(origin, dir, maxDistance, filter),
  overlapBox: (center: Vec2, halfExtents: Vec2, filter?: QueryFilter2D): string[] => b().physics.overlapBox(center, halfExtents, filter),
  overlapCircle: (center: Vec2, radius: number, filter?: QueryFilter2D): string[] => b().physics.overlapCircle(center, radius, filter),
  /** 角色控制器移动：delta 是这一步的期望位移（数字表示只横向），重力、斜坡、单向平台由引擎处理 */
  move: (e: EntityLike, delta: Vec2 | number, dt?: number): MoveResult2D => b().physics.move(idOf(e), delta, dt),
  /** 起跳：竖直速度设为 speed（米/秒） */
  jump: (e: EntityLike, speed: number): boolean => b().physics.jump(idOf(e), speed),
  /** 从脚下的单向平台落下 */
  dropThrough: (e: EntityLike, seconds?: number): void => b().physics.dropThrough(idOf(e), seconds),
  grounded: (e: EntityLike): boolean => b().physics.grounded(idOf(e)),
  velocity: (e: EntityLike): Vec2 => b().physics.velocity(idOf(e)),
  setVelocity: (e: EntityLike, v: Vec2): void => b().physics.setVelocity(idOf(e), v),
  applyImpulse: (e: EntityLike, impulse: Vec2): void => b().physics.applyImpulse(idOf(e), impulse),
  setPosition: (e: EntityLike, pos: Vec2): void => b().physics.setPosition(idOf(e), pos),
  /** 当前和这个实体接触（含触发器重叠）的实体 ID（上一个固定步的结果） */
  contacts: (e: EntityLike): string[] => b().physics.contacts(idOf(e)),
};

type CollisionFilter = EntityLike | null | undefined;
const involves = (ev: Collision2DEvent, f: CollisionFilter) => {
  if (!f) return true;
  const id = idOf(f);
  return ev.a.id === id || ev.b.id === id || ev.a.name === id || ev.b.name === id;
};
/**
 * 2D 碰撞回调：entity 不写时收到所有碰撞对；返回取消订阅的函数。
 * 同样的进入 / 离开也以脚本事件 aige.collision2d.enter / exit 发出（events.read 读取，推荐：热重载后不会重复注册）；停留只有回调。
 */
export const collisions2d = {
  onEnter: (entity: CollisionFilter, fn: (e: Collision2DEvent) => void): (() => void) => onCollision2D((e) => { if (e.type === 'enter' && involves(e, entity)) fn(e); }),
  onExit: (entity: CollisionFilter, fn: (e: Collision2DEvent) => void): (() => void) => onCollision2D((e) => { if (e.type === 'exit' && involves(e, entity)) fn(e); }),
  onStay: (entity: CollisionFilter, fn: (e: Collision2DEvent) => void): (() => void) => onCollision2D((e) => { if (e.type === 'stay' && involves(e, entity)) fn(e); }),
  /** 碰撞对里“另一个”实体的 ID（e 里不包含 self 时返回 null） */
  other: (e: { a: { id: string }; b: { id: string } }, self: EntityLike): string | null => { const id = idOf(self); return e.a.id === id ? e.b.id : e.b.id === id ? e.a.id : null; },
};

export const sprites = {
  /** 播放 SpriteAnimator 里的片段；restart=false 时正在播的同名片段不重来。返回是否找到片段 */
  play: (e: EntityLike, clip: string, restart?: boolean): boolean => b().sprites.play(idOf(e), clip, restart),
  stop: (e: EntityLike): void => b().sprites.stop(idOf(e)),
  clip: (e: EntityLike): string | null => b().sprites.clip(idOf(e)),
  finished: (e: EntityLike): boolean => b().sprites.finished(idOf(e)),
  setFrame: (e: EntityLike, frame: number): void => b().sprites.setFrame(idOf(e), frame),
  flip: (e: EntityLike, x?: boolean, y?: boolean): void => b().sprites.flip(idOf(e), x, y),
};

export const tilemap = {
  /** 图块序号，空格子 -1 */
  get: (e: EntityLike, x: number, y: number, layer?: string | number): number => b().tilemap.get(idOf(e), x, y, layer),
  /** 设置图块（-1 擦除）；碰撞和画面马上更新 */
  set: (e: EntityLike, x: number, y: number, tile: number, layer?: string | number): boolean => b().tilemap.set(idOf(e), x, y, tile, layer),
  fill: (e: EntityLike, rect: [number, number, number, number], tile: number, layer?: string | number): number => b().tilemap.fill(idOf(e), rect, tile, layer),
  cellAt: (e: EntityLike, pos: Vec2): Vec2 => b().tilemap.cellAt(idOf(e), pos),
  cellCenter: (e: EntityLike, cell: Vec2): Vec2 => b().tilemap.cellCenter(idOf(e), cell),
  tags: (e: EntityLike, tile: number): string[] => b().tilemap.tags(idOf(e), tile),
  find: (e: EntityLike, tag: string, layer?: string | number): [number, number, number][] => b().tilemap.find(idOf(e), tag, layer),
};

export const camera2d = {
  follow: (target: EntityLike | null): void => b().camera.follow(target === null ? null : idOf(target)),
  zoom: (): number => b().camera.zoom(),
  setZoom: (z: number): void => b().camera.setZoom(z),
  shake: (strength: number, seconds: number): void => b().camera.shake(strength, seconds),
  position: (): Vec2 => b().camera.position(),
  moveTo: (p: Vec2): void => b().camera.moveTo(p),
};