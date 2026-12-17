// input（docs/04 第 13.2.6 节）：动作映射见 settings/input.json。
import { netOf, type ActionValue, type InputState } from '@aige/core';
import { activeWorld } from './host';

/** 一个玩家的输入（联机：input.of(玩家 ID)；docs/15 第 4 节） */
export interface PlayerInput {
  axis2(action: string): [number, number];
  axis(action: string): number;
  held(action: string): boolean;
  pressed(action: string): boolean;
  released(action: string): boolean;
  values(): Record<string, ActionValue>;
}
const reader = (s: InputState): PlayerInput => ({ axis2: (a) => s.axis2(a), axis: (a) => s.axis(a), held: (a) => s.held(a), pressed: (a) => s.pressed(a), released: (a) => s.released(a), values: () => s.values() });

export const input = {
  /** 某个玩家的输入：单机总是本地输入；服务器是这个玩家客户端发来的输入；客户端只有自己的，别人的全为 0 */
  of: (playerId: string | null | undefined): PlayerInput => { const w = activeWorld('input.of'); return reader(netOf(w).inputOf(playerId)); },
  axis2: (action: string): [number, number] => activeWorld('input.axis2').input.axis2(action),
  axis: (action: string): number => activeWorld('input.axis').input.axis(action),
  held: (action: string): boolean => activeWorld('input.held').input.held(action),
  pressed: (action: string): boolean => activeWorld('input.pressed').input.pressed(action),
  released: (action: string): boolean => activeWorld('input.released').input.released(action),
  /** 鼠标在游戏视口里的像素坐标（左上角为原点）；不在视口里、无头模拟时为 null */
  pointer: (): [number, number] | null => activeWorld('input.pointer').input.pointer(),
  /** 请求隐藏并锁定指针；传 false 交还鼠标。浏览器可能要求先单击视口。 */
  setPointerLock: (on: boolean): void => activeWorld('input.setPointerLock').input.setPointerLock(on),
  /** 本固定步实际持有鼠标锁；无头和注入时为 false。 */
  pointerLocked: (): boolean => activeWorld('input.pointerLocked').input.pointerLocked(),
  /** 本固定步累计的相对鼠标位移，向右 / 下为正；未锁定时为 [0, 0]。 */
  pointerDelta: (): [number, number] => activeWorld('input.pointerDelta').input.pointerDelta(),
  /** 从主相机穿过鼠标位置的世界射线；没有鼠标或主相机时为 null */
  pointerRay: (): { origin: [number, number, number]; dir: [number, number, number] } | null => activeWorld('input.pointerRay').input.pointerRay(),
  /** 鼠标指着的地面位置：射线和水平面 y = planeY（默认 0）的交点；没有鼠标、看不到这个平面时为 null */
  pointerGround: (planeY?: number): [number, number, number] | null => activeWorld('input.pointerGround').input.pointerGround(planeY),
};
