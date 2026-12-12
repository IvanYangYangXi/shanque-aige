// perf_profile 的 Core 侧（docs/07 第 12.2 节）：在编辑器页面里按指定档位依次运行（run.start → run.control 强制档位 →
// 驱动（Bot / 相机路径 / 不操作）→ 预热 → 采样 → run.perf 取报告），每个档位一份结果，超预算项附带造成超标的实体和材质。长任务（JobManager）。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CoreError, type ErrorDetail } from '../errors';
import { atomicWrite } from '../fsutil';
import type { CoreServer, Method } from '../server';

const TIERS = ['T0', 'T1', 'T2', 'T3'] as const;
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((r) => { const t = setTimeout(r, ms); signal?.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

interface PerfRep {
  tier: string; backend: string; gpu: string; resolutionScale: number; size: [number, number];
  frameTime: { avg: number; p50: number; p99: number; max: number; fps: number; samples: number };
  logicMs: number; renderMs: number; drawCalls: number; triangles: number; textures: { count: number; estimatedMB: number };
  budget: Record<string, number>; over: string[];
  byEntity?: { id: string; name: string; triangles: number; drawCalls: number; textureMB: number }[];
  byMaterial?: { name: string; guid: string | null; meshes: number; triangles: number; textureMB: number }[];
  byTexture?: { name: string; size: string; MB: number }[];
  downgrades?: unknown[];
}

export function validatePerfParams(p: Record<string, unknown>): ErrorDetail[] {
  const d: ErrorDetail[] = [];
  if (p.tiers !== undefined && !(Array.isArray(p.tiers) && p.tiers.length >= 1 && p.tiers.every((t) => (TIERS as readonly string[]).includes(String(t))))) d.push({ path: 'tiers', reason: '必须是 T0 / T1 / T2 / T3 组成的数组' });
  if (p.seconds !== undefined && !(typeof p.seconds === 'number' && p.seconds >= 1 && p.seconds <= 60)) d.push({ path: 'seconds', reason: '每个档位的采样秒数，1～60' });
  if (p.warmup !== undefined && !(typeof p.warmup === 'number' && p.warmup >= 0 && p.warmup <= 30)) d.push({ path: 'warmup', reason: '0～30 秒' });
  if (p.bot !== undefined && p.bot !== null && !(isObj(p.bot) && typeof p.bot.name === 'string')) d.push({ path: 'bot', reason: '必须是 { name, params? }' });
  if (p.camera !== undefined && p.camera !== null) {
    const c = p.camera as { points?: unknown; seconds?: unknown };
    if (!isObj(c) || !Array.isArray(c.points) || c.points.length < 2 || !c.points.every((q) => Array.isArray(q) && q.length === 3 && q.every((x) => typeof x === 'number'))) d.push({ path: 'camera.points', reason: '至少 2 个 [x, y, z] 点' });
  }
  if (p.bot && p.camera) d.push({ path: 'bot', reason: 'bot 和 camera 只能选一个' });
  return d;
}

/** 超预算项 → 建议（给 hints） */
function advice(r: PerfRep): string[] {
  const out: string[] = [];
  for (const o of r.over) {
    if (o.startsWith('Draw Call')) out.push(r.tier + '：' + o + '。合并材质、给重复物体用同一个基础形体（自动合批）或减少可见物体；最多的实体：' + (r.byEntity ?? []).slice(0, 3).map((e) => e.name + '（' + e.drawCalls + '）').join('、'));
    else if (o.startsWith('三角形')) out.push(r.tier + '：' + o + '。给模型做 LOD（_LOD1/_LOD2）或换低面数模型；最多的实体：' + (r.byEntity ?? []).slice(0, 3).map((e) => e.name + '（' + e.triangles + '）').join('、'));
    else if (o.startsWith('贴图')) out.push(r.tier + '：' + o + '。降低贴图尺寸或在材质 tiers 里设 textureMaxSize；最大的贴图：' + (r.byTexture ?? []).slice(0, 3).map((t) => t.name + ' ' + t.size + ' ' + t.MB + 'MB').join('、'));
    else if (o.startsWith('P99')) out.push(r.tier + '：' + o + '。看 logicMs（脚本 / 物理）和 renderMs（渲染）哪个大，再对症处理');
    else out.push(r.tier + '：' + o);
  }
  return out;
}

export function perfHandlers(server: CoreServer): Record<string, Method> {
  const p = server.project;
  return {
    'perf.profile': async (params) => {
      const issues = validatePerfParams(params);
      if (issues.length) throw new CoreError('VALIDATION_FAILED', 'perf_profile 参数不合法（' + issues.length + ' 处）', issues);
      const mode = typeof params.mode === 'string' ? params.mode : 'viewport';
      if (!['viewport', 'window', 'browser'].includes(mode)) throw new CoreError('VALIDATION_FAILED', 'mode 必须是 viewport、window 或 browser');
      if (mode === 'viewport') server.requireEditor();
      const scene = (typeof params.scene === 'string' && params.scene) || p.activeScene;
      await p.getScene(scene);
      const tiers = (Array.isArray(params.tiers) ? params.tiers.map(String) : ['T0', 'T1', 'T3']) as string[];
      const seconds = typeof params.seconds === 'number' ? params.seconds : 5;
      const warmup = typeof params.warmup === 'number' ? params.warmup : 1.5;
      const seed = Number.isInteger(params.seed) ? (params.seed as number) : 1;
      const drive = isObj(params.bot) ? { bot: { name: String(params.bot.name), params: isObj(params.bot.params) ? params.bot.params : {} } }
        : isObj(params.camera) ? { camera: { points: params.camera.points as number[][], seconds: typeof params.camera.seconds === 'number' ? params.camera.seconds : warmup + seconds } } : {};
      const top = Number(params.top) || 5;
      // 独立运行时：等播放器连上（mode=browser 时由调用方打开返回的地址）
      const waitTarget = async (url?: string) => {
        for (let i = 0; i < 100; i++) { if (server.runTargetOrNull() && (await server.invoke('run.perf', { profile: false }).then(() => true, () => false))) return; await sleep(200); }
        throw new CoreError('EDITOR_UNAVAILABLE', '独立运行时的播放器 20 秒内没有就绪' + (url ? '（mode=browser 时要先打开 ' + url + '）' : ''));
      };
      const job = server.jobs.start('perf_profile', '性能分析：' + scene + '（' + tiers.join('/') + '）', async (ctx) => {
        const results: (PerfRep & { pass: boolean })[] = [];
        const warnings: string[] = [];
        try {
          for (let i = 0; i < tiers.length; i++) {
            const tier = tiers[i]!;
            ctx.check();
            ctx.progress((i / tiers.length) * 100, tier + '：启动');
            if (server.running) await server.invoke('run.stop').catch(() => {});
            const started = (await server.invoke('run.start', { scene, seed, mode })) as { url?: string };
            if (mode !== 'viewport') { if (started.url) ctx.progress(((i + 0.1) / tiers.length) * 100, tier + '：等待播放器连接，请打开 ' + started.url); await waitTarget(started.url); }
            await server.invoke('run.control', { tier });
            if (drive.bot || drive.camera) await server.request(server.runTarget(), 'ui.perfDrive', drive, 10000);
            ctx.progress(((i + 0.2) / tiers.length) * 100, tier + '：预热 ' + warmup + ' 秒');
            await sleep(warmup * 1000, ctx.signal);
            await server.request(server.runTarget(), 'ui.perfReset', {}, 5000);
            ctx.progress(((i + 0.4) / tiers.length) * 100, tier + '：采样 ' + seconds + ' 秒');
            await sleep(seconds * 1000, ctx.signal);
            ctx.check();
            const rep = (await server.invoke('run.perf', { profile: true, top })) as PerfRep;
            if (rep.tier !== tier) warnings.push('要求 ' + tier + '，实际运行在 ' + rep.tier + '（' + (rep.downgrades?.length ? '运行中自动降档' : '档位被覆盖') + '）');
            if ((tier === 'T0' || tier === 'T1') && rep.backend !== 'WebGL2') warnings.push(tier + ' 按规范以 WebGL2 为准，这次用的是 ' + rep.backend + '（编辑器地址加 &backend=webgl2 后重测）');
            if (rep.frameTime.samples < 30) warnings.push(tier + '：只采到 ' + rep.frameTime.samples + ' 帧（编辑器页面在后台被浏览器暂停？），结果不可靠');
            results.push({ ...rep, pass: rep.over.length === 0 });
          }
        } finally {
          if (server.running) await server.invoke('run.stop').catch(() => {});
        }
        const table = results.map((r) => ({ tier: r.tier, backend: r.backend, fps: r.frameTime.fps, avgMs: r.frameTime.avg, p99Ms: r.frameTime.p99, budgetP99Ms: r.budget.p99Ms, drawCalls: r.drawCalls, triangles: r.triangles, textureMB: r.textures.estimatedMB, over: r.over, pass: r.pass }));
        const report = '.aige/perf/' + ctx.id + '.json';
        await fs.mkdir(path.join(p.root, '.aige/perf'), { recursive: true });
        await atomicWrite(path.join(p.root, report), JSON.stringify({ scene, seed, drive, seconds, warmup, at: new Date().toISOString(), table, results }, null, 1) + '\n');
        return {
          scene, drive: drive.bot ? 'bot:' + drive.bot.name : drive.camera ? 'camera' : 'idle', seconds, table,
          tiers: results.map((r) => ({ tier: r.tier, backend: r.backend, gpu: r.gpu, size: r.size, resolutionScale: r.resolutionScale, frameTime: r.frameTime, logicMs: r.logicMs, renderMs: r.renderMs, drawCalls: r.drawCalls, triangles: r.triangles, textures: r.textures, budget: r.budget, over: r.over, pass: r.pass, byEntity: r.byEntity?.slice(0, top), byMaterial: r.byMaterial?.slice(0, top), byTexture: r.byTexture?.slice(0, top) })),
          advice: results.flatMap(advice), warnings, report,
        };
      }, { key: 'perf_profile' });
      if (params.wait === true) return { job: await server.jobs.wait(job.id) };
      return { job };
    },
  };
}