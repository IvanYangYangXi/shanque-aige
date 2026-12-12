// debug（docs/04 第 13.2.8 节）：日志自动带调用位置（宿主用调用栈映射成“文件:行”）。
import type { Vec3 } from '@aige/core';
import { activeWorld, hostServices, type DebugLevel } from './host';

const out = (level: DebugLevel, args: unknown[]) => {
  activeWorld('debug.' + level);
  hostServices()?.log(level, args, new Error().stack ?? '');
};

export const debug = {
  log: (...args: unknown[]): void => out('log', args),
  info: (...args: unknown[]): void => out('info', args),
  warn: (...args: unknown[]): void => out('warn', args),
  error: (...args: unknown[]): void => out('error', args),
  /** cond 为假时记一条 error（带位置），不抛异常，不停用系统 */
  assert(cond: unknown, msg = '断言失败'): void {
    activeWorld('debug.assert');
    if (!cond) hostServices()?.log('error', ['断言失败：' + msg], new Error().stack ?? '');
  },
  /** 记录最新值：编辑器“监视”栏、run_observe 和 run_eval 都能读到 */
  watch(key: string, value: unknown): void {
    const w = activeWorld('debug.watch');
    let v: unknown = value;
    try { v = value === undefined ? null : JSON.parse(JSON.stringify(value)); } catch { v = String(value); }
    w.watches[String(key)] = v;
  },
  line(from: Vec3, to: Vec3, color = '#ffff00', seconds = 0): void {
    activeWorld('debug.line');
    hostServices()?.draw?.({ kind: 'line', from: [from[0], from[1], from[2]], to: [to[0], to[1], to[2]], color, seconds });
  },
  sphere(center: Vec3, radius: number, color = '#ffff00', seconds = 0): void {
    activeWorld('debug.sphere');
    hostServices()?.draw?.({ kind: 'sphere', center: [center[0], center[1], center[2]], radius, color, seconds });
  },
};
