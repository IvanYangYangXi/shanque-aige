// 一局无头模拟（docs/04 第 11 节）：core 的 World + Rapier 物理 + 寻路 + 项目脚本 + Bot，不加载渲染。
// 一个线程同一时间只能跑一局（@aige/sdk 的模块级对象绑定在当前世界上）；并行用 Worker 池（pool.ts）。
import { clearRegionListeners, defineSystem, headlessServices, metricsOf, provideServices, setNavigationBackend, World, type BotDef, type InputConfig, type SceneApi, type SceneDoc, type UiApi, type Vec3, type WorldSettings } from '@aige/core';
import { TerrainChunk } from '@aige/core';
import { attach2D, createPhysicsSystem, createRegionSystem, heightfieldDesc, initPhysics, NavRuntime, ScriptHost, type ScriptBundle } from '@aige/runtime/logic';
import type { TilesetDoc } from '@aige/core';
import { tableStore } from '@aige/tables';
import { BotRunner } from './bot';
import { resolveBot } from './strategies';

/** 从事件派生的指标：不改脚本也能统计（例如统计 pickup.collected 的次数） */
export interface EventMetric {
  /** 指标名（结果里的名字） */
  name: string;
  /** 事件类型 */
  event: string;
  /** count（默认，每个事件加 1）、sum（累加 field）、observe（field 作为样本）、set（field 的最后一个值） */
  kind?: 'count' | 'sum' | 'observe' | 'set';
  /** 事件数据里的字段路径（点分隔），sum / observe / set 用 */
  field?: string;
  /** 细分键所在的字段路径（count / sum 用） */
  by?: string;
  /** 只统计数据字段等于这些值的事件 */
  where?: Record<string, unknown>;
}

/** 结束条件（任意一条满足就结束本局；脚本调用 metrics.finish 也会结束） */
export interface EndRule {
  /** 收到这个事件时结束 */
  event?: string;
  /** 场景里不再有同时带这些组件的实体时结束（例如收集物全部被拿走） */
  none?: string[];
  /** 这个实体（名字或 ID）不存在了时结束 */
  gone?: string;
  /** 结局名，默认 "end"；event 规则可以写 outcomeField 从事件数据里取 */
  outcome?: string;
  outcomeField?: string;
}

type BotChoiceOptions = Array<{ title?: string; text?: string; tag?: string } | string>;

export interface BotSpec { name: string; params?: Record<string, unknown> }

/** 一批模拟共用的参数（发给每个 Worker 一次） */
export interface SimBatchSpec {
  scene: SceneDoc;
  sceneName?: string;
  scripts: ScriptBundle | null;
  input?: InputConfig;
  /** 配表数据：表名 → 行 */
  tables?: Record<string, readonly Record<string, unknown>[]>;
  /** 大场景地形（全部区块的高度，生成高度场碰撞体；无头里不做流式，整张加载） */
  terrain?: { settings: WorldSettings; chunks: Array<{ key: string; heights: Uint16Array }> } | null;
  /** 导航网格（navmesh_bake 的 TileCache） */
  navmesh?: Uint8Array | null;
  /** 2D：场景里 Tilemap 用到的图块集（GUID → 内容），每格的碰撞类型 */
  tilesets?: Record<string, TilesetDoc>;
  /** 每局最长游戏秒数 */
  duration: number;
  bot?: BotSpec | null;
  end?: EndRule[];
  metrics?: EventMetric[];
  /** 结束时记录这些 debug.watch 的值（数字才进入汇总） */
  watches?: string[];
  gravity?: Vec3;
  /** 限速：每局最多是实时的多少倍；0 或不写表示尽快 */
  speed?: number;
}

export interface SimScriptError { system: string; phase: string; message: string; stack: string; buildId: number; frame: number; count: number }

export interface SimRunResult {
  seed: number;
  /** 结局：metrics.finish / 结束条件给出的名字；到时长还没结束为 "timeout"；引擎出错为 "error" */
  outcome: string;
  /** 本局游戏秒数 */
  duration: number;
  frames: number;
  /** 本局真实耗时（含准备：建世界、物理、加载脚本） */
  wallMs: number;
  /** 准备耗时（建世界、物理、导航、加载脚本） */
  setupMs: number;
  /** 倍速：游戏时间 / 推进固定步的真实时间（不含准备） */
  speed: number;
  totals: Record<string, number>;
  by: Record<string, Record<string, number>>;
  values: Record<string, number>;
  samples: Record<string, number[]>;
  finishData: unknown;
  /** Bot 按动作统计的按键次数（press）和选择次数 */
  botActions: Record<string, number>;
  watches: Record<string, unknown>;
  scriptErrors: SimScriptError[];
  logs: { level: string; msg: string }[];
  error?: string;
}

const getPath = (o: unknown, p: string | undefined): unknown => {
  if (!p) return o;
  let cur = o;
  for (const k of p.split('.')) { if (cur === null || typeof cur !== 'object') return undefined; cur = (cur as Record<string, unknown>)[k]; }
  return cur;
};
const MAX_LOGS = 30;

export interface RunOptions {
  /** 取消检查（返回 true 时尽快结束，本局记为 cancelled） */
  cancelled?: () => boolean;
}

/** 跑一局 */
export async function runOnce(spec: SimBatchSpec, seed: number, opts: RunOptions = {}): Promise<SimRunResult> {
  const t0 = performance.now();
  const logs: { level: string; msg: string }[] = [];
  const log = (level: string, msg: string) => { if (logs.length < MAX_LOGS) logs.push({ level, msg }); };
  const errors = new Map<string, SimScriptError>();
  const store = tableStore();
  store.clear();
  if (spec.tables) store.replace(spec.tables as Record<string, Record<string, unknown>[]>, false);

  const R = await initPhysics();
  const world = World.fromScene(spec.scene, seed);
  if (spec.input) world.input.setConfig(spec.input);
  const physics = createPhysicsSystem(R, { gravity: spec.gravity, onWarn: (m) => log('warn', m) });
  world.addSystem(physics);
  const rw = physics.rapier();
  if (spec.terrain && rw) {
    const s = spec.terrain.settings;
    for (const c of spec.terrain.chunks) rw.createCollider(heightfieldDesc(R, s, new TerrainChunk(c.key, c.heights, [new Uint8Array(0), new Uint8Array(0)])));
  }
  let nav: NavRuntime | null = null;
  if (spec.navmesh && spec.navmesh.byteLength) {
    try { nav = await NavRuntime.load(spec.navmesh); setNavigationBackend(nav); world.addSystem(nav.system()); }
    catch (e) { log('warn', '导航网格加载失败：' + ((e as Error).message ?? e)); }
  }
  clearRegionListeners();
  const agents = nav;
  world.addSystem(createRegionSystem((id) => !!agents?.agentState(id)));
  // 2D：Rapier 2D、帧动画、Tilemap、2D 相机跟随（场景里有 2D 组件时）
  const twoD = await attach2D(world, { doc: spec.scene, tilesets: (g) => (g ? spec.tilesets?.[g] : undefined), gravity: spec.gravity ? -spec.gravity[1] : undefined, log: (l, m) => log(l, m) });

  let host: ScriptHost | null = null;
  if (spec.scripts) {
    host = new ScriptHost(world, {
      onError: (e) => {
        const key = e.system + '|' + e.message;
        const prev = errors.get(key);
        if (prev) prev.count++;
        else errors.set(key, { system: e.system, phase: e.phase, message: e.message, stack: e.stack, buildId: e.buildId, frame: e.frame, count: 1 });
      },
      onLog: (e) => { if (e.level === 'warn' || e.level === 'error') log(e.level, e.msg); },
      onInfo: (level, msg) => log(level, msg),
    });
    host.load(spec.scripts);
  }

  const rec = metricsOf(world);
  // 事件派生指标和结束条件：放在最后登记的 post-logic 系统里（项目系统之后）
  const evMetrics = spec.metrics ?? [];
  const end = spec.end ?? [];
  const types = [...new Set([...evMetrics.map((m) => m.event), ...end.filter((r) => r.event).map((r) => r.event!)])];
  world.addSystem(defineSystem({
    name: 'aige.sim.observer',
    phase: 'post-logic',
    update: ({ world: w }) => {
      for (const type of types) {
        for (const data of w.events.read('aige.sim.observer', type, w.time.fixedFrame)) {
          for (const m of evMetrics) {
            if (m.event !== type) continue;
            if (m.where && !Object.entries(m.where).every(([k, v]) => getPath(data, k) === v)) continue;
            const kind = m.kind ?? 'count';
            const by = m.by ? getPath(data, m.by) : undefined;
            const byKey = typeof by === 'string' || typeof by === 'number' ? by : undefined;
            const val = Number(getPath(data, m.field));
            if (kind === 'count') rec.count(m.name, 1, byKey);
            else if (!Number.isFinite(val)) continue;
            else if (kind === 'sum') rec.sum(m.name, val, byKey);
            else if (kind === 'observe') rec.observe(m.name, val);
            else rec.set(m.name, val);
          }
          for (const r of end) if (r.event === type) {
            const o = r.outcomeField ? getPath(data, r.outcomeField) : undefined;
            rec.finish(typeof o === 'string' && o ? o : r.outcome ?? 'end', w.time.elapsed + w.fixedDt);
          }
        }
      }
      for (const r of end) {
        if (r.none && !w.query(r.none).length) rec.finish(r.outcome ?? 'end', w.time.elapsed + w.fixedDt);
        if (r.gone && !w.find(r.gone)) rec.finish(r.outcome ?? 'end', w.time.elapsed + w.fixedDt);
      }
    },
  }));

  let bot: BotRunner | null = null;
  if (spec.bot) {
    const def: BotDef | undefined = resolveBot(spec.bot.name, host?.bots ?? []);
    if (!def) throw new Error('Bot 不存在：' + spec.bot.name);
    bot = new BotRunner(world, def, { params: spec.bot.params, onError: (m) => log('error', m) });
  }

  // 运行时服务（docs/04 第 9 节）：物理查询和角色控制器用真实的 Rapier；游戏 UI 的选择交给 Bot（没有 Bot 时选第一个）；
  // 场景内传送可用，切换场景不支持（记警告）；音频、存档、动画、相机用无头默认实现
  let pendingUi = 0;
  const hl = headlessServices();
  const choice = (kind: string, title: string | undefined, options: BotChoiceOptions) => {
    pendingUi++;
    const i = bot ? bot.decide({ kind, title, options }) : 0;
    return Promise.resolve(i).finally(() => { pendingUi--; });
  };
  const ui: UiApi = { ...hl.ui, cards: (o) => choice('cards', o.title, o.options), dialog: (o) => choice('dialog', o.title ?? o.speaker, (o.buttons?.length ? o.buttons : ['继续'])) };
  let warnedLoad = false;
  const sceneApi: SceneApi = {
    current: () => spec.sceneName ?? '',
    load: async (s) => { if (!warnedLoad) { warnedLoad = true; log('warn', '无头模拟不支持切换场景（scene.load ' + s + ' 被忽略）'); } },
    teleport: (e, to) => {
      const h = world.find(e);
      const tr = h?.get<{ pos: number[] } | undefined>('Transform');
      if (!h || !tr) return false;
      let p: number[] | null = Array.isArray(to) ? [to[0], to[1], to[2]] : null;
      if (!p) { const sp = world.find(to as string)?.get<{ pos: number[] } | undefined>('Transform'); p = sp ? [...sp.pos] : null; }
      if (!p) return false;
      tr.pos = [p[0]!, p[1]!, p[2]!];
      physics.api.setPosition(h.id, tr.pos as Vec3);
      return true;
    },
    onLoaded: () => () => {},
  };
  const restoreServices = provideServices({ ...hl, physics: physics.api, ui, scene: sceneApi });

  const maxFrames = Math.max(1, Math.round(spec.duration * 60));
  const tLoop = performance.now();
  let frames = 0;
  let error: string | undefined;
  let cancelled = false;
  const speedCap = spec.speed && spec.speed > 0 ? spec.speed : 0;
  try {
    while (frames < maxFrames) {
      world.stepFixed(1);
      frames++;
      if (rec.outcome !== null) break;
      if (frames % 300 === 0) {
        if (opts.cancelled?.()) { cancelled = true; break; }
        if (speedCap) {
          const ahead = (frames / 60) * 1000 / speedCap - (performance.now() - tLoop);
          if (ahead > 1) await new Promise((r) => setTimeout(r, ahead));
        }
        await new Promise((r) => setImmediate(r));
      }
      // 脚本在等游戏 UI 的选择结果（ui.cards 等）：先让 Promise 回调执行完再走下一步，选择在同一步生效（结果仍然确定）
      if (pendingUi > 0) await new Promise((r) => setImmediate(r));
    }
  } catch (e) {
    error = (e as Error)?.stack ?? String(e);
  }
  const tEnd = performance.now();
  const wallMs = tEnd - t0;
  const loopMs = tEnd - tLoop;
  const snap = rec.snapshot();
  const watches: Record<string, unknown> = {};
  for (const k of spec.watches ?? Object.keys(world.watches)) if (k in world.watches) watches[k] = world.watches[k];
  bot?.detach();
  restoreServices();
  try { world.dispose(); } catch { /* 释放出错不影响结果 */ }
  twoD?.dispose();
  host?.dispose();
  if (nav) { setNavigationBackend(null); nav.dispose(); }
  clearRegionListeners();
  const duration = frames / 60;
  return {
    seed,
    outcome: error ? 'error' : cancelled ? 'cancelled' : snap.outcome ?? 'timeout',
    duration: snap.finishedAt ?? duration,
    frames, wallMs: Math.round(wallMs * 10) / 10, setupMs: Math.round((tLoop - t0) * 10) / 10,
    speed: Math.round((duration * 1000 / Math.max(loopMs, 0.001)) * 10) / 10,
    totals: snap.totals, by: snap.by, values: snap.values, samples: snap.samples, finishData: snap.finishData,
    botActions: bot ? { ...bot.actionCounts } : {},
    watches,
    scriptErrors: [...errors.values()],
    logs,
    ...(error ? { error } : {}),
  };
}