// defineBot（docs/04 第 11.3 节）：在项目脚本顶层注册一个 Bot 策略，供无头模拟（sim_run）使用。
// Bot 通过动作层（input.json 的动作）操作游戏，和 run_input 一样，不直接改游戏状态。编辑器里运行时不会启用 Bot。
import type { BotDef } from '@aige/core';
import { currentCollector } from './host';

export function defineBot<B extends BotDef>(def: B): B {
  if (!def || typeof def !== 'object') throw new Error('defineBot 需要一个对象：{ name, think }');
  if (typeof def.name !== 'string' || !def.name) throw new Error('defineBot 缺少 name');
  if (typeof def.think !== 'function') throw new Error('Bot ' + def.name + ' 缺少 think 函数');
  currentCollector()?.bot?.(def, new Error().stack ?? '');
  return def;
}
