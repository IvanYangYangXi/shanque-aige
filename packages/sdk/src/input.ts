// input（docs/04 第 13.2.6 节）：动作映射见 settings/input.json。
import { activeWorld } from './host';

export const input = {
  axis2: (action: string): [number, number] => activeWorld('input.axis2').input.axis2(action),
  axis: (action: string): number => activeWorld('input.axis').input.axis(action),
  held: (action: string): boolean => activeWorld('input.held').input.held(action),
  pressed: (action: string): boolean => activeWorld('input.pressed').input.pressed(action),
  released: (action: string): boolean => activeWorld('input.released').input.released(action),
};
