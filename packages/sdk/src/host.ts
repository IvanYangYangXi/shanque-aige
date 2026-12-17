// @aige/sdk/host：把 SDK 的模块级对象（time / rng / input / events / debug）绑定到当前世界。
// 只给 runtime 和 sim 使用；项目脚本导入它会被 lint 拦截（docs/04 第 13.2.9 节）。
import type { BotDef, ComponentDef, SystemDef, World } from '@aige/core';

export type DebugLevel = 'log' | 'info' | 'warn' | 'error';
export type DebugShape =
  | { kind: 'line'; from: [number, number, number]; to: [number, number, number]; color: string; seconds: number }
  | { kind: 'sphere'; center: [number, number, number]; radius: number; color: string; seconds: number };

/** 宿主提供的服务：日志带原始调用栈（由宿主映射成“文件:行”），辅助线绘制 */
export interface HostServices {
  web?: import('./web').WebHost;
  log(level: DebugLevel, args: unknown[], stack: string): void;
  draw?(shape: DebugShape): void;
}

/** 执行脚本 bundle 时收集组件和系统定义（stack 用来定位定义所在的文件和行） */
export interface DefinitionCollector {
  component(def: ComponentDef, stack: string): void;
  system(def: SystemDef, stack: string): void;
  /** defineBot（无头模拟的 Bot 策略，docs/04 第 11.3 节）；不关心 Bot 的宿主可以不实现 */
  bot?(def: BotDef, stack: string): void;
}

let world: World | null = null;
let services: HostServices | null = null;
let collector: DefinitionCollector | null = null;

export function bindWorld(w: World | null, s: HostServices | null = null): void {
  world = w;
  services = s;
}

export function beginCollect(c: DefinitionCollector): void { collector = c; }
export function endCollect(): void { collector = null; }
export function currentCollector(): DefinitionCollector | null { return collector; }
export function hostServices(): HostServices | null { return services; }

/** 当前世界；不在系统的 init / update / dispose 里调用时抛错 */
export function activeWorld(api: string): World {
  if (!world || !world.currentSystem) throw new Error(api + ' 只能在系统的 init / update / dispose 里使用（模块顶层还没有运行中的世界）');
  return world;
}
