// input（docs/04 第 13.2.6 节）：动作映射见 settings/input.json。
import { activeWorld } from './host';

export const input = {
  axis2: (action: string): [number, number] => activeWorld('input.axis2').input.axis2(action),
  axis: (action: string): number => activeWorld('input.axis').input.axis(action),
  held: (action: string): boolean => activeWorld('input.held').input.held(action),
  pressed: (action: string): boolean => activeWorld('input.pressed').input.pressed(action),
  released: (action: string): boolean => activeWorld('input.released').input.released(action),
  /** 鼠标在游戏视口里的像素坐标（左上角为原点）；不在视口里、无头模拟时为 null */
  pointer: (): [number, number] | null => activeWorld('input.pointer').input.pointer(),
  /** 从主相机穿过鼠标位置的世界射线；没有鼠标或主相机时为 null */
  pointerRay: (): { origin: [number, number, number]; dir: [number, number, number] } | null => activeWorld('input.pointerRay').input.pointerRay(),
  /** 鼠标指着的地面位置：射线和水平面 y = planeY（默认 0）的交点；没有鼠标、看不到这个平面时为 null */
  pointerGround: (planeY?: number): [number, number, number] | null => activeWorld('input.pointerGround').input.pointerGround(planeY),
};