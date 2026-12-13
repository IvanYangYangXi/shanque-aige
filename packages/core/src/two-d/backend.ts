// 2D 运行时的后端插槽：运行时 / 无头模拟在开始时注册实现，SDK（packages/sdk/src/two-d.ts）通过这里调用。
import type { Vec2 } from '../schema';

export interface RayHit2D { entity: string | null; point: Vec2; normal: Vec2; distance: number }
export interface QueryFilter2D { /** 忽略这些实体（名称或 ID） */ exclude?: string[]; /** 是否包含仅触发碰撞体，默认 false */ sensors?: boolean }
export interface MoveResult2D {
  /** 站在地面上（含单向平台） */
  grounded: boolean;
  /** 头顶撞到东西 */
  ceiling: boolean;
  /** 左右撞墙：-1 左、1 右、0 没有 */
  wall: -1 | 0 | 1;
  /** 实际位移 */
  moved: Vec2;
  /** 碰到的实体 */
  hits: string[];
  /** 移动后的竖直速度 */
  vy: number;
}

export interface Physics2DApi {
  raycast(origin: Vec2, dir: Vec2, maxDistance?: number, filter?: QueryFilter2D): RayHit2D | null;
  overlapBox(center: Vec2, halfExtents: Vec2, filter?: QueryFilter2D): string[];
  overlapCircle(center: Vec2, radius: number, filter?: QueryFilter2D): string[];
  /** 角色控制器：横向（和可选的竖直）期望位移，重力由 CharacterController2D 处理 */
  move(entity: string, delta: Vec2 | number, dt?: number): MoveResult2D;
  /** 角色控制器：竖直速度设为 speed（米/秒，向上为正） */
  jump(entity: string, speed: number): boolean;
  /** 角色控制器：在 seconds 秒内穿过单向平台往下落 */
  dropThrough(entity: string, seconds?: number): void;
  /** 角色控制器：上一次 move 时是否着地 */
  grounded(entity: string): boolean;
  velocity(entity: string): Vec2;
  setVelocity(entity: string, v: Vec2): void;
  applyImpulse(entity: string, impulse: Vec2): void;
  setPosition(entity: string, pos: Vec2): void;
}

export interface SpriteApi {
  /** 播放 SpriteAnimator 的片段（restart=false 时同一片段正在播放就不重来） */
  play(entity: string, clip: string, restart?: boolean): boolean;
  stop(entity: string): void;
  /** 当前片段名 */
  clip(entity: string): string | null;
  /** 当前片段是否播完（非循环片段） */
  finished(entity: string): boolean;
  setFrame(entity: string, frame: number): void;
  flip(entity: string, x?: boolean, y?: boolean): void;
}

export interface TilemapApi {
  /** 图块序号，空格子 -1；layer 不写取第一个图层 */
  get(entity: string, x: number, y: number, layer?: string | number): number;
  /** 设置图块（-1 擦除），碰撞和画面在本帧更新 */
  set(entity: string, x: number, y: number, tile: number, layer?: string | number): boolean;
  fill(entity: string, rect: [number, number, number, number], tile: number, layer?: string | number): number;
  /** 世界坐标 → 格子 */
  cellAt(entity: string, pos: Vec2): Vec2;
  /** 格子中心的世界坐标 */
  cellCenter(entity: string, cell: Vec2): Vec2;
  /** 图块在 tileset 里的标签 */
  tags(entity: string, tile: number): string[];
  /** 找出带某个标签的全部格子 [[x, y, 图块], ...] */
  find(entity: string, tag: string, layer?: string | number): [number, number, number][];
}

export interface Camera2DApi {
  follow(target: string | null): void;
  zoom(): number;
  setZoom(z: number): void;
  shake(strength: number, seconds: number): void;
  /** 当前注视点 */
  position(): Vec2;
  /** 直接移到某点（不平滑） */
  moveTo(p: Vec2): void;
}

export interface TwoDBackend {
  physics: Physics2DApi;
  sprites: SpriteApi;
  tilemap: TilemapApi;
  camera: Camera2DApi;
}

let backend: TwoDBackend | null = null;
export function setTwoDBackend(b: TwoDBackend | null): void { backend = b; }
export function getTwoDBackend(): TwoDBackend | null { return backend; }

/** 帧动画事件类型 */
export const SPRITE_EVENT = 'aige.sprite.event';
export const SPRITE_END_EVENT = 'aige.sprite.end';
