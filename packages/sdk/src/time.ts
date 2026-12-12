// time（docs/04 第 13.2.4 节）：只提供游戏时间，不提供真实时间。
import { activeWorld } from './host';

export const time = {
  /** 固定步长 1/60 */
  get dt(): number { return activeWorld('time.dt').fixedDt; },
  /** 运行开始以来的游戏秒数（受倍速影响，暂停时不走） */
  get elapsed(): number { return activeWorld('time.elapsed').time.elapsed; },
  /** 固定步序号，从 0 开始 */
  get frame(): number { return activeWorld('time.frame').time.fixedFrame; },
};
