// @aige/sdk：给游戏脚本用的公开 API，对外唯一入口（docs/04 第 4 节、第 13.2 节）。每类 API 一行导出。
export { defineComponent, defineSystem, t } from './define';
export { time } from './time';
export { rng } from './rng';
export { input, type PlayerInput } from './input';
export { net } from './net';
export { Replicated, NET_JOIN, NET_LEAVE, type NetPlayer, type NetJoinEvent, type NetLeaveEvent, type NetMessageEvent, type NetMode } from '@aige/core';
export { events } from './events';
export { debug } from './debug';
export { World, EntityHandle, Rng, type ComponentDef, type ComponentValue, type SystemDef, type SystemContext, type Phase, type Vec2, type Vec3 } from '@aige/core';
export { Transform, Primitive, Model, Light, Camera, RigidBody, Collider, SkyLight } from '@aige/core';
export { tables, evalCurve, type TableRow } from './tables';
export { navigation, regions } from './navigation';
export { metrics } from './metrics';
export { defineBot } from './bot';
export type { BotDef, BotContext, BotFilter, BotChoice, BotTarget, MetricsSnapshot } from '@aige/core';
export { Spline, RoadJunction, RegionVolume, splinePoint, splineHandles } from '@aige/core';
export * from './runtime';
export { physics2d, sprites, tilemap, camera2d, collisions2d, Sprite, SpriteAnimator, Tilemap, Camera2D, Parallax, RigidBody2D, Collider2D, CharacterController2D, Joint2D, SPRITE_EVENT, SPRITE_END_EVENT, COLLISION2D_ENTER, COLLISION2D_EXIT, type Collision2DEvent, type MoveResult2D, type QueryFilter2D, type RayHit2D } from './two-d';