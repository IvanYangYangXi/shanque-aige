// 无头模拟的 Core 侧（docs/04 第 11 节、docs/07 第 12.1 节）：sim.run（长任务，用 JobManager）、sim.bots。
// 场景（展开预制体）、脚本 bundle、input.json、配表、导航网格由 Core 收集后发给 Worker 池（packages/sim）。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_BOTS, runBatch, summarize, evaluateTargets, type SimTarget, type EndRule, type EventMetric, type SimBatchSpec, type SimRunResult } from '@aige/sim';
import { CoreError, type ErrorDetail } from '../errors';
import { atomicWrite } from '../fsutil';
import { tablesExt } from '../tables-ext';
import { worldStore } from './world';
import { tilesetsForScene } from './two-d';
import type { CoreServer, Method } from '../server';

const workerFile = (() => { try { return path.join(path.dirname(fileURLToPath(import.meta.url)), 'sim-worker.mjs'); } catch { return ''; } })();
const navCachePath = (rel: string) => '.aige/cache/nav/' + rel.replace(/[\\/.]/g, '_');

export const SIM_LIMITS = { runs: 1000, duration: 3600, seeds: 1000 };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 校验 sim.run 的参数，返回问题列表 */
export function validateSimParams(p: Record<string, unknown>, bots: string[]): ErrorDetail[] {
  const d: ErrorDetail[] = [];
  if (p.runs !== undefined && !(Number.isInteger(p.runs) && (p.runs as number) >= 1 && (p.runs as number) <= SIM_LIMITS.runs)) d.push({ path: 'runs', reason: '必须是 1～' + SIM_LIMITS.runs + ' 的整数' });
  if (p.seeds !== undefined && !(Array.isArray(p.seeds) && p.seeds.length >= 1 && p.seeds.length <= SIM_LIMITS.seeds && p.seeds.every((s) => Number.isInteger(s)))) d.push({ path: 'seeds', reason: '必须是 1～' + SIM_LIMITS.seeds + ' 个整数' });
  if (p.seed !== undefined && !Number.isInteger(p.seed)) d.push({ path: 'seed', reason: '必须是整数' });
  if (p.duration !== undefined && !(typeof p.duration === 'number' && p.duration > 0 && p.duration <= SIM_LIMITS.duration)) d.push({ path: 'duration', reason: '必须在 0～' + SIM_LIMITS.duration + ' 秒之间（游戏时间）' });
  if (p.speed !== undefined && !(typeof p.speed === 'number' && p.speed >= 0)) d.push({ path: 'speed', reason: '必须 ≥ 0（0 表示尽快）' });
  if (p.workers !== undefined && !(Number.isInteger(p.workers) && (p.workers as number) >= 1 && (p.workers as number) <= 16)) d.push({ path: 'workers', reason: '必须是 1～16 的整数' });
  if (p.bot !== undefined && p.bot !== null) {
    const b = p.bot as { name?: unknown; params?: unknown };
    if (!isObj(b) || typeof b.name !== 'string') d.push({ path: 'bot', reason: '必须是 { name, params? }' });
    else if (!bots.includes(b.name) && !bots.includes('aige.' + b.name)) d.push({ path: 'bot.name', reason: 'Bot 不存在：' + b.name + '；可用：' + bots.join('、') });
    else if (b.params !== undefined && !isObj(b.params)) d.push({ path: 'bot.params', reason: '必须是对象' });
  }
  if (p.end !== undefined) {
    if (!Array.isArray(p.end)) d.push({ path: 'end', reason: '必须是数组' });
    else p.end.forEach((r, i) => { if (!isObj(r) || !(typeof r.event === 'string' || Array.isArray(r.none) || typeof r.gone === 'string')) d.push({ path: 'end[' + i + ']', reason: '每条要有 event（事件类型）、none（组件名数组）或 gone（实体名）之一' }); });
  }
  if (p.metrics !== undefined) {
    if (!Array.isArray(p.metrics)) d.push({ path: 'metrics', reason: '必须是数组' });
    else p.metrics.forEach((m, i) => {
      if (!isObj(m) || typeof m.name !== 'string' || typeof m.event !== 'string') { d.push({ path: 'metrics[' + i + ']', reason: '必须是 { name, event, kind?, field?, by?, where? }' }); return; }
      if (m.kind !== undefined && !['count', 'sum', 'observe', 'set'].includes(String(m.kind))) d.push({ path: 'metrics[' + i + '].kind', reason: '必须是 count / sum / observe / set' });
      if (m.kind && m.kind !== 'count' && typeof m.field !== 'string') d.push({ path: 'metrics[' + i + '].field', reason: m.kind + ' 需要 field（事件数据里的数字字段，点分隔路径）' });
    });
  }
  if (p.targets !== undefined) {
    if (!Array.isArray(p.targets) || !p.targets.length || p.targets.length > 32) {
      d.push({ path: 'targets', reason: '请提供 1～32 个目标' });
    } else for (const [i, t] of p.targets.entries()) {
      if (!isObj(t) || !['outcomes', 'totals', 'values', 'samples'].includes(String(t.source)) ||
          typeof t.source !== 'string' || typeof t.name !== 'string' || !t.name.trim() ||
          (t.min === undefined && t.max === undefined) ||
          [t.min, t.max].some((v) => v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) ||
            (t.source === 'outcomes' && (v < 0 || v > 1)))) ||
          (typeof t.min === 'number' && typeof t.max === 'number' && t.min > t.max)) {
        d.push({ path: 'targets[' + i + ']', reason: '指定 source、name 和至少一个有效边界，min ≤ max，结局比例为 0～1' });
      }
    }
  }
  return d;
}

/** 每局的精简结果（完整结果写进报告文件） */
const compact = (r: SimRunResult) => ({ seed: r.seed, outcome: r.outcome, duration: r.duration, speed: r.speed, totals: r.totals, ...(r.scriptErrors.length ? { scriptErrors: r.scriptErrors.length } : {}), ...(r.error ? { error: r.error.split('\n')[0] } : {}) });

export function simHandlers(server: CoreServer): Record<string, Method> {
  const p = server.project;
  const S = server.scripts;

  const botList = async () => {
    const r = await S.rebuild().catch(() => null);
    const project = (S.builder.current?.manifest as { bots?: { name: string; description: string; params: unknown; file: string; line: number }[] } | undefined)?.bots ?? [];
    void r;
    return {
      builtin: BUILTIN_BOTS.map((b) => ({ name: b.name, description: b.description ?? '', params: b.params ?? {} })),
      project,
    };
  };

  return {
    'sim.bots': async () => botList(),

    'sim.run': async (params) => {
      const scene = (typeof params.scene === 'string' && params.scene) || p.activeScene;
      const st = await p.getScene(scene);
      const r = await S.rebuild();
      const errs = r.diagnostics.filter((x) => x.severity === 'error');
      if (errs.length) throw new CoreError('SCRIPT_ERROR', '脚本有阻止运行的错误（' + errs.length + ' 个）', errs.slice(0, 20).map((x) => ({ path: x.file + ':' + x.line + ':' + x.col, reason: x.message })), ['按 details 修改，script_check 的 errors 为 0 后再 sim_run']);
      const bots = await botList();
      const names = [...bots.builtin.map((b) => b.name), ...bots.project.map((b) => b.name)];
      const issues = validateSimParams(params, names);
      if (issues.length) throw new CoreError('VALIDATION_FAILED', 'sim_run 参数不合法（' + issues.length + ' 处）', issues, ['按 details 修正；Bot 列表用 sim_run(action=\"bots\")']);

      const seeds: number[] = Array.isArray(params.seeds) ? (params.seeds as number[]) : Array.from({ length: Number(params.runs ?? 10) }, (_v, i) => Number(params.seed ?? 1) + i);
      const bundle = S.bundle();
      const ext = tablesExt(p);
      await ext.ready;
      const navmesh = await fs.readFile(path.join(p.root, navCachePath(st.rel) + '.tilecache')).catch(() => null);
      const warnings: string[] = [];
      let terrain: SimBatchSpec['terrain'] = null;
      if (st.large) {
        const store = await worldStore(p, st.rel).catch(() => null);
        if (store) terrain = { settings: store.settings, chunks: store.settings.chunks.map((k) => ({ key: k, heights: store.terrain.get(k)?.heights })).filter((c): c is { key: string; heights: Uint16Array } => !!c.heights) };
        else warnings.push('大场景的地形数据读取失败，无头模拟里没有地形碰撞');
      }
      const doc = p.docView ? p.docView(st.rel, st.doc) : st.doc;
      const spec: SimBatchSpec = {
        scene: JSON.parse(JSON.stringify(doc)), sceneName: st.rel,
        scripts: bundle ? { id: bundle.id, code: bundle.code, components: bundle.components as never } : null,
        input: await S.inputConfig(),
        tables: ext.tables.allRows() as SimBatchSpec['tables'],
        navmesh: navmesh ? new Uint8Array(navmesh) : null,
        terrain,
        tilesets: await tilesetsForScene(p, doc),
        duration: Number(params.duration ?? 120),
        bot: isObj(params.bot) ? { name: String(params.bot.name), params: isObj(params.bot.params) ? params.bot.params : {} } : null,
        end: Array.isArray(params.end) ? (params.end as EndRule[]) : [],
        metrics: Array.isArray(params.metrics) ? (params.metrics as EventMetric[]) : [],
        watches: Array.isArray(params.watches) ? params.watches.map(String) : undefined,
        speed: typeof params.speed === 'number' ? params.speed : 0,
      };
      const label = '无头模拟：' + st.rel + '，' + seeds.length + ' 局' + (spec.bot ? '，Bot ' + spec.bot.name : '');
      const job = server.jobs.start('sim_run', label, async (ctx) => {
        const out = await runBatch(spec, seeds, {
          workerFile, workers: typeof params.workers === 'number' ? params.workers : undefined, signal: ctx.signal,
          onResult: (_r, done, total) => ctx.progress((done / total) * 95, '已完成 ' + done + ' / ' + total + ' 局'),
        });
        ctx.check();
        const summary = summarize(out.results);
        // 脚本错误映射成“文件:行”
        const assessment = params.targets ? evaluateTargets(summary, params.targets as SimTarget[]) : undefined;
        const mapped = await Promise.all(summary.scriptErrors.slice(0, 10).map(async (e) => {
          const m = await S.builder.mapRuntimeStack(e.buildId, e.stack).catch(() => null);
          const top = m?.top;
          return { system: e.system, phase: e.phase, message: e.message, count: e.count, runs: e.runs, firstSeed: e.firstSeed, ...(top ? { file: top.file, line: top.line, col: top.col } : {}) };
        }));
        const gameSeconds = out.results.reduce((a, x) => a + x.frames / 60, 0);
        const perf = { wallMs: Math.round(out.wallMs), workers: out.workers, inWorker: out.inWorker, gameSeconds: Math.round(gameSeconds * 10) / 10, throughput: Math.round((gameSeconds * 1000 / Math.max(out.wallMs, 1)) * 10) / 10, speedPerRun: summary.speed };
        const report = '.aige/sim/' + ctx.id + '.json';
        await fs.mkdir(path.join(p.root, '.aige/sim'), { recursive: true });
        await atomicWrite(path.join(p.root, report), JSON.stringify({ scene: st.rel, seeds, bot: spec.bot, duration: spec.duration, end: spec.end, metrics: spec.metrics, buildId: bundle?.id ?? null, at: new Date().toISOString(), perf, assessment, summary: { ...summary, scriptErrors: mapped }, runs: out.results }, null, 1) + '\n');
        return { scene: st.rel, runs: out.results.length, bot: spec.bot?.name ?? null, perf, assessment, summary: { ...summary, scriptErrors: mapped }, perRun: out.results.slice(0, 100).map(compact), report, warnings };
      }, { key: 'sim_run' });
      if (params.wait === true) return { job: await server.jobs.wait(job.id), warnings };
      return { job, warnings };
    },
  };
}