// 运行时能力（docs/04 第 4、9 节）：音频、游戏 UI、存档、物理查询、场景切换、动画、相机、性能档位。
// 用法：import { audio, ui, save, physics, scene, animation, camera, perf, defineAnimGraph } from '@aige/sdk';
// 这些对象在无头模拟里也能调用（音频和 UI 不出声不显示，存档存内存，物理查询返回空），逻辑脚本不需要判断环境。
import { services, type RuntimeServices } from '@aige/core';

export {
  defineAnimGraph, getAnimGraph,
  CameraFollow, Highlight, AudioSource, Animator, CharacterController, SpawnPoint, Portal, HudBar,
  type AnimGraphDef, type AnimStateDef, type AnimTransitionDef, type AnimCondition, type AnimParamValue,
  type AudioApi, type AudioBus, type PlayAudioOptions, type SpeechOptions, type SoundHandle,
  type UiApi, type BarOptions, type ActionSlot, type CardOption, type DialogOptions, type TextOptions,
  type SaveApi, type PhysicsApi, type RayHit, type QueryFilter, type MoveResult,
  type SceneApi, type AnimationApi, type CameraApi, type PerfApi, type Tier,
} from '@aige/core';

/** 每次调用都转到当前注入的实现（Play 重启、切换场景后仍然有效） */
function facade<K extends keyof RuntimeServices>(key: K): RuntimeServices[K] {
  return new Proxy({} as RuntimeServices[K], {
    get: (_t, prop) => {
      const impl = services[key] as unknown as Record<string | symbol, unknown>;
      const v = impl[prop];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(impl) : v;
    },
  });
}

export const audio = facade('audio');
export const ui = facade('ui');
export const save = facade('save');
export const physics = facade('physics');
export const scene = facade('scene');
export const animation = facade('animation');
export const camera = facade('camera');
export const perf = facade('perf');
