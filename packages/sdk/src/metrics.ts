// metrics（docs/04 第 11.2 节）：玩法模块上报通用指标，无头模拟（sim_run）按局汇总。只能在系统里使用。
// 名字由模块自己定（建议“模块.指标”，例如 combat.damage_taken）；引擎只做计数、求和、取值、分布和结局统计。
import { metricsOf, type MetricsSnapshot } from '@aige/core';
import { activeWorld } from './host';

export const metrics = {
  /** 计数（默认加 1）；by 是细分键（例如动作或来源的 id），汇总时给出各自的次数和占比 */
  count(name: string, n = 1, by?: string | number): void { metricsOf(activeWorld('metrics.count')).count(name, n, by); },
  /** 累加数值（例如伤害量）；by 同上 */
  sum(name: string, value: number, by?: string | number): void { metricsOf(activeWorld('metrics.sum')).sum(name, value, by); },
  /** 记录当前值（只保留最后一个，例如剩余生命） */
  set(name: string, value: number): void { metricsOf(activeWorld('metrics.set')).set(name, value); },
  /** 记录一个样本（汇总时给出均值、分位数和分布，例如每次战斗用时） */
  observe(name: string, value: number): void { metricsOf(activeWorld('metrics.observe')).observe(name, value); },
  /** 本局结束：outcome 是结局名（例如 "win" / "lose"，由玩法定）；无头模拟收到后结束这一局。只有第一次调用生效 */
  finish(outcome: string, data?: unknown): void { const w = activeWorld('metrics.finish'); metricsOf(w).finish(outcome, w.time.elapsed, data); },
  /** 当前这局的指标快照（副本） */
  snapshot(): MetricsSnapshot { return metricsOf(activeWorld('metrics.snapshot')).snapshot(); },
};
