// 无头模拟的通用接口（docs/04 第 11 节）：指标记录器和 Bot 策略的类型。
// 引擎只认通用名字（计数、求和、取值、分布、结局），具体是什么由玩法模块上报；这里不出现任何玩法概念。
import type { ActionValue, MoveSpace } from './input';
import type { EntityHandle, Rng, World } from './ecs';
import type { Vec3 } from './schema';

/** 一局的指标快照（MetricsRecorder.snapshot 的结果） */
export interface MetricsSnapshot {
  /** metrics.count / metrics.sum 的累计值 */
  totals: Record<string, number>;
  /** metrics.count / metrics.sum 带 by 时按 by 分开的累计值：名字 → by → 值 */
  by: Record<string, Record<string, number>>;
  /** metrics.set 的最后一个值 */
  values: Record<string, number>;
  /** metrics.observe 的全部样本（每个名字最多 MAX_SAMPLES 个） */
  samples: Record<string, number[]>;
  /** metrics.finish 的结局（没有结束时为 null） */
  outcome: string | null;
  /** 结束时的游戏秒数 */
  finishedAt: number | null;
  finishData: unknown;
}

export const MAX_SAMPLES = 5000;

const checkName = (api: string, name: unknown): string => {
  if (typeof name !== 'string' || !name) throw new Error(api + ' 的 name 必须是非空字符串');
  return name;
};
const checkValue = (api: string, v: unknown): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(api + ' 的值必须是有限数字（收到 ' + String(v) + '）');
  return v;
};

/** 一个世界（一局）的指标。脚本通过 @aige/sdk 的 metrics 上报，无头模拟和 run_eval 读取 */
export class MetricsRecorder {
  totals: Record<string, number> = {};
  by: Record<string, Record<string, number>> = {};
  values: Record<string, number> = {};
  samples: Record<string, number[]> = {};
  outcome: string | null = null;
  finishedAt: number | null = null;
  finishData: unknown = null;

  private add(api: string, name: string, v: number, by?: string | number): void {
    checkName(api, name);
    checkValue(api, v);
    this.totals[name] = (this.totals[name] ?? 0) + v;
    if (by !== undefined && by !== null && by !== '') {
      const m = (this.by[name] ??= {});
      const k = String(by);
      m[k] = (m[k] ?? 0) + v;
    }
  }

  /** 计数（默认加 1）；by 是细分键（例如某个动作或来源的 id），汇总时给出各自的占比 */
  count(name: string, n = 1, by?: string | number): void { this.add('metrics.count', name, n, by); }
  /** 累加数值 */
  sum(name: string, value: number, by?: string | number): void { this.add('metrics.sum', name, value, by); }
  /** 记录当前值（只保留最后一个） */
  set(name: string, value: number): void { this.values[checkName('metrics.set', name)] = checkValue('metrics.set', value); }
  /** 记录一个样本（汇总时给出分布和分位数） */
  observe(name: string, value: number): void {
    const list = (this.samples[checkName('metrics.observe', name)] ??= []);
    if (list.length < MAX_SAMPLES) list.push(checkValue('metrics.observe', value));
  }
  /** 本局结束：outcome 是结局名（例如 "win" / "lose"，由玩法自己定）；只有第一次调用生效 */
  finish(outcome: string, elapsed: number, data?: unknown): void {
    if (this.outcome !== null) return;
    this.outcome = checkName('metrics.finish', outcome);
    this.finishedAt = elapsed;
    try { this.finishData = data === undefined ? null : JSON.parse(JSON.stringify(data)); } catch { this.finishData = String(data); }
  }

  snapshot(): MetricsSnapshot {
    return JSON.parse(JSON.stringify({ totals: this.totals, by: this.by, values: this.values, samples: this.samples, outcome: this.outcome, finishedAt: this.finishedAt, finishData: this.finishData })) as MetricsSnapshot;
  }
}

const recorders = new WeakMap<World, MetricsRecorder>();
/** 世界对应的指标记录器（第一次访问时创建） */
export function metricsOf(w: World): MetricsRecorder {
  let r = recorders.get(w);
  if (!r) { r = new MetricsRecorder(); recorders.set(w, r); }
  return r;
}

// ---------------- Bot ----------------

/** Bot 的目标：坐标、实体名 / ID、实体句柄 */
export type BotTarget = Vec3 | string | EntityHandle;

/** 实体筛选：同时满足的条件 */
export interface BotFilter {
  components?: string[];
  tag?: string;
  name?: string;
  /** 只要这个距离（XZ 平面）以内的 */
  maxDistance?: number;
  /** 额外条件 */
  where?: (e: EntityHandle) => boolean;
}

/** 需要 Bot 做选择时（游戏 UI 的选择卡片、对话框按钮等）传入的请求 */
export interface BotChoice {
  /** 来源：'cards' | 'dialog' 或模块自定义 */
  kind: string;
  title?: string;
  options: Array<{ title?: string; text?: string; tag?: string } | string>;
}

/**
 * Bot 每个固定步拿到的上下文。动作通过和 run_input 相同的动作层注入（input.json 里的动作），不直接改游戏状态。
 * 每步开始时注入值清零：想保持某个动作，每步都要调用 hold / moveTo 等。
 */
export interface BotContext {
  readonly world: World;
  /** 游戏秒数、固定步序号 */
  readonly time: { readonly elapsed: number; readonly frame: number };
  /** Bot 专用随机流（由本局种子派生，不影响游戏的随机序列） */
  readonly rng: Rng;
  /** sim_run 的 bot.params */
  readonly params: Readonly<Record<string, unknown>>;
  /** Bot 自己的状态（每局独立，跨固定步保留） */
  readonly memory: Record<string, unknown>;
  /** 被控制的实体：params.entity（名字或 ID），否则名为 Player 或带 player 标签的第一个实体 */
  self(): EntityHandle | undefined;

  // ---- 动作层 ----
  /** 本步保持一个动作的值：按钮不写 value（或 true），axis 写数字，axis2 写 [x, y] */
  hold(action: string, value?: ActionValue): void;
  /** 按一下按钮：上一步已经按着时本步先松开，所以连续每步调用会得到“按、松、按、松” */
  press(action: string): void;
  /** 动作是否存在（input.json） */
  hasAction(action: string): boolean;

  // ---- 查询 ----
  /** self 的位置（没有时为 null） */
  position(): Vec3 | null;
  /** 目标位置；目标不存在时为 null */
  positionOf(target: BotTarget): Vec3 | null;
  /** self 到目标的 XZ 距离；任一方不存在时为 Infinity */
  distanceTo(target: BotTarget): number;
  /** 离 self 最近的符合条件的实体（不含 self）；距离相同按场景顺序 */
  nearest(filter?: BotFilter): EntityHandle | undefined;
  /** 符合条件的全部实体（不含 self），按距离从近到远 */
  all(filter?: BotFilter): EntityHandle[];

  // ---- 基础行为（每步调用一次；内部用 hold / press） ----
  /**
   * 朝目标移动（axis2 动作，默认 move）；距离 ≤ tolerance（默认 0.3）时不动并返回 true。
   * space：'world'（默认，俯视映射 x → +X、y → -Z）或 'camera'（按 camera.yaw() 换算，第三人称角色用）
   */
  moveTo(target: BotTarget, o?: { action?: string; tolerance?: number; space?: MoveSpace }): boolean;
  /** 远离目标 */
  moveAway(target: BotTarget, o?: { action?: string; space?: MoveSpace }): void;
  /** 保持距离：小于 min 时远离，大于 max 时靠近；返回当前在做什么 */
  keepDistance(target: BotTarget, min: number, max: number, o?: { action?: string; space?: MoveSpace }): 'closer' | 'away' | 'ok';
  /** 找最近的目标：在 range（默认 1.5）以内就按 attack 动作（默认 attack），否则靠近；没有目标时返回 undefined */
  attackNearest(filter?: BotFilter & { range?: number; action?: string; moveAction?: string; space?: MoveSpace }): EntityHandle | undefined;
  /** 随机游走：每隔 interval 秒（默认 1.5）换一个方向 */
  wander(o?: { action?: string; interval?: number }): void;
  /** 从选项里选一个：rule 为 'random'（默认）、'first'，或返回分数的函数（取最高分） */
  choose<T>(options: readonly T[], rule?: 'random' | 'first' | ((o: T, i: number) => number)): number;
}

/** Bot 策略（docs/04 第 11.3 节）。在项目脚本里用 defineBot 注册，或者使用引擎内置的策略 */
export interface BotDef {
  name: string;
  description?: string;
  /** 参数说明（sim_run 的 bot.params；用于文档和校验提示） */
  params?: Record<string, { default?: unknown; description?: string }>;
  /** 一局开始时调用一次 */
  init?(bot: BotContext): void;
  /** 每个固定步开始时调用（在逻辑系统之前），用 hold / press / moveTo 等注入动作 */
  think(bot: BotContext): void;
  /** 游戏要求做选择时调用（ui.cards / ui.dialog 等），返回选项序号；不写时随机选 */
  choose?(bot: BotContext, req: BotChoice): number;
}