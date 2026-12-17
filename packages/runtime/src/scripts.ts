// 编辑器页面里执行脚本 bundle（docs/04 第 13.4、13.5、13.6.2、13.7 节）：
// new Function + 全局遮蔽 + 行号偏移探针；热重载与数据迁移；系统级 try/catch 和停用。
import * as sdk from '@aige/sdk';
import { beginCollect, bindWorld, endCollect, type DebugLevel, type DebugShape } from '@aige/sdk/host';
import { migrateEntities, planMigration, setProjectComponents, type BotDef, type ComponentDef, type SystemDef, type World } from '@aige/core';

/** Core 发布的一个脚本版本 */
export interface ScriptBundle { id: number; code: string; components: ComponentDef[] }

export interface ScriptErrorReport { buildId: number; system: string; phase: 'init' | 'update' | 'dispose'; message: string; stack: string; frame: number }
export interface ScriptLogReport { buildId: number; level: DebugLevel; msg: string; stack: string; system: string | null; count: number }

export interface ScriptHostCallbacks {
  web?: sdk.WebHost;
  /** 系统出错（已停用）；stack 里 bundle 的行号已经减去 new Function 的偏移 */
  onError(e: ScriptErrorReport): void;
  /** debug.log / warn / error / assert、console.*（带原始调用栈，由 Core 映射成“文件:行”） */
  onLog(e: ScriptLogReport): void;
  /** 引擎自己的信息（热重载完成等） */
  onInfo(level: 'info' | 'warn' | 'error', msg: string): void;
  onDraw?(shape: DebugShape): void;
  /** 新版本已经生效（在“脚本已热重载”日志之前调用，Core 据此清掉旧版本的错误） */
  onApplied?(buildId: number): void;
}

const SHADOWED = ['Math', 'Date', 'performance', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'requestAnimationFrame', 'fetch', 'XMLHttpRequest', 'WebSocket', 'Worker', 'window', 'document', 'navigator', 'localStorage', 'globalThis', 'self', 'console'] as const;
// 注意：eval 不能作为参数名遮蔽（bundle 带 "use strict" 时是语法错误），只靠 lint 的 aige/no-eval 拦截
const PARAMS = ['__aige_sdk', ...SHADOWED];

let offsetCache: number | null = null;
/** new Function 带来的行号偏移：用探针 Error 测出来，不写死 */
export function functionLineOffset(): number {
  if (offsetCache !== null) return offsetCache;
  const probe = new Function(...PARAMS, 'return new Error().stack;\n//# sourceURL=aige-probe.js') as () => string;
  const m = /aige-probe\.js:(\d+):\d+/.exec(String(probe()));
  offsetCache = m ? Number(m[1]) - 1 : 2;
  return offsetCache;
}

/** 把栈里 bundle 帧的行号减去偏移 */
export function fixStack(stack: string, buildId: number): string {
  const off = functionLineOffset();
  const name = 'aige-scripts/build-' + buildId + '.js';
  return stack.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + ':(\\d+):(\\d+)', 'g'), (_m, l, c) => name + ':' + (Number(l) - off) + ':' + c);
}

const determinism = (what: string) => { const e = new Error('AIGE_DETERMINISM：逻辑里禁止使用 ' + what + '（用 rng / time）'); e.name = 'AIGE_DETERMINISM'; return e; };

function safeMath(): Math {
  const m: Record<string, unknown> = {};
  for (const k of Object.getOwnPropertyNames(Math)) m[k] = (Math as unknown as Record<string, unknown>)[k];
  m.random = () => { throw determinism('Math.random'); };
  return Object.freeze(m) as unknown as Math;
}

function safeDate(): DateConstructor {
  const D = function (this: unknown, ...args: unknown[]) {
    if (!new.target) throw determinism('Date()');
    if (args.length === 0) throw determinism('new Date()');
    return new (Date as unknown as new (...a: unknown[]) => Date)(...args);
  } as unknown as DateConstructor;
  Object.assign(D, { UTC: Date.UTC, parse: Date.parse, now: () => { throw determinism('Date.now'); } });
  (D as unknown as { prototype: unknown }).prototype = Date.prototype;
  return D;
}

/** 执行 bundle，收集组件和系统定义 */
export function executeBundle(b: ScriptBundle, consoleShim: Partial<Console>): { components: ComponentDef[]; systems: SystemDef[]; bots: BotDef[] } {
  const components: ComponentDef[] = [];
  const systems: SystemDef[] = [];
  const bots: BotDef[] = [];
  const fn = new Function(...PARAMS, b.code + '\n//# sourceURL=aige-scripts/build-' + b.id + '.js');
  const args: unknown[] = [sdk, safeMath(), safeDate(), ...SHADOWED.slice(2).map((n) => (n === 'console' ? consoleShim : undefined))];
  beginCollect({ component: (d) => components.push(d), system: (d) => systems.push(d), bot: (d) => bots.push(d) });
  try { fn(...args); } finally { endCollect(); }
  return { components, systems, bots };
}

const fmt = (args: unknown[]) => args.map((a) => (typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(' ');

/** 一次运行里的脚本宿主：负责加载、热重载、系统停用和日志限流 */
export class ScriptHost {
  buildId: number | null = null;
  readonly disabled = new Set<string>();
  private systems: SystemDef[] = [];
  /** defineBot 注册的 Bot 策略（无头模拟用；编辑器里运行时不启用） */
  bots: BotDef[] = [];
  private defs: ComponentDef[] = [];
  private rate = new Map<string, { windowStart: number; n: number; suppressed: number }>();

  constructor(private world: World, private cb: ScriptHostCallbacks) {
    bindWorld(world, {
      web: cb.web,
      log: (level, args, stack) => this.log(level, fmt(args), stack),
      draw: (shape) => cb.onDraw?.(shape),
    });
  }

  private consoleShim(): Partial<Console> {
    const mk = (level: DebugLevel) => (...args: unknown[]) => this.log(level, fmt(args), new Error().stack ?? '');
    return { log: mk('log'), info: mk('info'), warn: mk('warn'), error: mk('error'), debug: mk('log') };
  }

  /** 同一位置每秒最多 10 条，多出来的合并成计数 */
  private log(level: DebugLevel, msg: string, rawStack: string): void {
    if (this.buildId === null) return;
    const stack = fixStack(rawStack, this.buildId);
    const key = /aige-scripts\/build-\d+\.js:\d+:\d+/.exec(stack.split('\n').slice(2).join('\n'))?.[0] ?? msg;
    const now = performance.now();
    let r = this.rate.get(key);
    if (!r || now - r.windowStart >= 1000) {
      const suppressed = r?.suppressed ?? 0;
      r = { windowStart: now, n: 0, suppressed: 0 };
      this.rate.set(key, r);
      if (suppressed) msg += '（上一秒同一位置另有 ' + suppressed + ' 条被合并）';
    }
    if (++r.n > 10) { r.suppressed++; return; }
    this.cb.onLog({ buildId: this.buildId, level, msg, stack, system: this.world.currentSystem, count: 1 });
  }

  private wrap(def: SystemDef, buildId: number): SystemDef {
    const name = def.name;
    const guard = (phase: ScriptErrorReport['phase'], fn: () => void) => {
      if (this.disabled.has(name)) return;
      try { fn(); } catch (e) {
        this.disabled.add(name);
        const err = e as Error;
        const message = (err?.name && err.message !== undefined ? err.name + ': ' + err.message : String(e));
        this.cb.onError({ buildId, system: name, phase, message, stack: fixStack(String(err?.stack ?? ''), buildId), frame: this.world.time.fixedFrame });
      }
    };
    return {
      name, phase: def.phase, query: def.query, before: def.before, after: def.after,
      init: (w) => guard('init', () => def.init?.(w)),
      dispose: (w) => guard('dispose', () => def.dispose?.(w)),
      update: (ctx) => guard('update', () => def.update(ctx)),
    };
  }

  /** 第一次加载（run_start） */
  load(b: ScriptBundle): void {
    const r = executeBundle(b, this.consoleShim());
    setProjectComponents(b.components);
    this.world.fillComponentDefaults(); // 场景里没写全的项目 / 模块组件字段补默认值
    this.buildId = b.id;
    this.defs = b.components;
    this.bots = r.bots;
    this.systems = r.systems.map((d) => this.wrap(d, b.id));
    this.world.addSystems(this.systems);
  }

  /** 热重载：在两次 frame() 之间调用（docs/04 第 13.5 节） */
  reload(b: ScriptBundle): { ok: boolean; message: string } {
    const t0 = performance.now();
    let r: { systems: SystemDef[] };
    try { r = executeBundle(b, this.consoleShim()); } catch (e) {
      const msg = '脚本热重载失败（build ' + b.id + '），继续运行旧版本：' + ((e as Error)?.message ?? String(e));
      this.cb.onInfo('error', msg);
      return { ok: false, message: msg };
    }
    // 1. 逆序 dispose 旧项目系统（引擎系统不动）
    for (const s of [...this.systems].reverse()) this.world.removeSystem(s.name);
    // 2. 迁移组件数据
    const plan = planMigration(this.defs, b.components);
    const logs = migrateEntities(this.world.entities.values(), b.components, plan);
    // 3. 注册新的组件和系统，依次 init；4. 被停用的系统全部恢复
    setProjectComponents(b.components);
    this.world.fillComponentDefaults();
    this.disabled.clear();
    this.buildId = b.id;
    this.defs = b.components;
    this.systems = r.systems.map((d) => this.wrap(d, b.id));
    this.world.addSystems(this.systems);
    const ms = Math.round(performance.now() - t0);
    const mig = logs.filter((l) => l.level === 'info').map((l) => l.msg);
    this.cb.onApplied?.(b.id);
    const msg = '脚本已热重载：build ' + b.id + '，' + ms + 'ms，' + this.systems.length + ' 个系统' + (mig.length ? '，迁移：' + mig.join('；') : '');
    this.cb.onInfo('info', msg);
    for (const l of logs) if (l.level === 'warn') this.cb.onInfo('warn', '迁移：' + l.msg);
    return { ok: true, message: msg };
  }

  systemNames(): string[] { return this.systems.map((s) => s.name); }

  dispose(): void { bindWorld(null); }
}