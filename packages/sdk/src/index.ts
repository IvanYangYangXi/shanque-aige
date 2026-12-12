// @aige/sdk：给游戏脚本用的公开 API，对外唯一入口（docs/04 第 4 节）。M1 只开放 ECS 与组件定义。
export { defineComponent, t, type ComponentDef, type ComponentValue, type Vec3 } from '@aige/core';
export { defineSystem, World, EntityHandle, Rng, type SystemDef, type SystemContext, type Phase } from '@aige/core';
export { Transform, Primitive, Model, Light, Camera, RigidBody, Collider } from '@aige/core';
export { navigation, regions } from './navigation';
