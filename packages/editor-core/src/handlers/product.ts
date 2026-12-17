// 产品化相关的 Core RPC（docs/05 第 9～11 节、docs/04 第 12 节）：
// - run.start 的 mode：viewport（视口内，原有逻辑）/ window（独立窗口）/ browser（返回播放器地址）；
//   独立运行时以 role=runtime 连到同一个 WS，协议和视口内 Play 相同（ui.run / ui.screenshot / ui.state，runtime.log / runtime.status）；
// - player.boot：播放器取项目清单、场景和脚本；
// - project.build：Web 构建；report.export：导出问题报告；runtime.log 的 error / warn 写入本地错误日志。
// 用法：CoreServer 构造时 this.methods = withProductMethods(this.buildMethods(), ctx)。
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { WebSocket } from 'ws';
import { ENGINE_VERSION, GAME_MANIFEST_FORMAT, type GameManifest, deviceView } from '@aige/core';
import { CoreError } from '../errors';
import { atomicWrite } from '../fsutil';
import type { CoreServer, LogEntry } from '../server';
import { openCloudSetup, authorizeSupabase, supabaseTask } from '../product/supabase';
import { configureCloud } from '../product/cloud';
import { ErrorLog } from '../product/logs';
import { exportReport } from '../product/report';
import { buildWeb, getScriptBundle } from '../product/web-build';
import { keepShareFiles } from '../product/share';
import { openAppWindow, type AppWindow } from '../product/window';
import { prepareScriptsForRun } from './scripts';
import { expandForRuntime } from '../tables-ext';

export type RunMode = 'viewport' | 'window' | 'browser';

/** 最近一次 project_build 的结果（相对项目根目录） */
export const LAST_BUILD_FILE = '.aige/last-build.json';

/** CoreServer 里客户端的最小结构（避免依赖 server.ts 的私有类型） */
export interface ClientLike { id: number; ws: WebSocket; role: string; name: string }

export interface ProductCtx<C extends ClientLike> {
  server: CoreServer;
  clients(): C[];
  request(c: C, method: string, params: unknown, timeoutMs?: number): Promise<unknown>;
  pushLog(level: LogEntry['level'], msg: string, source: string): void;
  saveScreenshot(dataUrl: string): Promise<string>;
  recentLogs(): LogEntry[];
}

type M<C> = (params: Record<string, unknown>, client: C) => Promise<unknown>;

interface ExternalRun<C> {
  id: string;
  mode: 'window' | 'browser';
  scene: string;
  url: string;
  since: string;
  client: C | null;
  window: AppWindow | null;
  ready: Promise<void>;
  markReady: () => void;
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

export function withProductMethods<C extends ClientLike>(base: Record<string, M<C>>, ctx: ProductCtx<C>): Record<string, M<C>> {
  const s = ctx.server;
  const p = s.project;
  const errorLog = new ErrorLog(p.root);
  let ext: ExternalRun<C> | null = null;
  let building: Promise<unknown> | null = null;
  const runtimeOf = new Map<C, string | null>();

  const playerUrl = (run: string, scene: string, params: Record<string, unknown>, mode: string) =>
    'http://127.0.0.1:' + s.port + '/editor/player/index.html?token=' + s.token + '&scene=' + encodeURIComponent(scene) + '&run=' + run +
    '&seed=' + (Number(params.seed) || 1) + '&timeScale=' + (Number(params.timeScale) || 1) + '&mode=' + mode + (params.paused === true ? '&paused=1' : '') +
    // 设备模拟（docs/05 第 3.2 节）：播放器按设备比例留黑边、叠加安全区遮罩
    (typeof params.device === 'string' && params.device !== 'free' ? '&device=' + encodeURIComponent(params.device) + (params.orientation ? '&orientation=' + encodeURIComponent(String(params.orientation)) : '') : '') +
    (params.touch === true ? '&touch=1' : '');

  const endExternal = async (reason: string) => {
    const e = ext;
    if (!e) return;
    ext = null;
    s.externalRunTarget = null;
    if (e.client && e.client.ws.readyState === e.client.ws.OPEN) await ctx.request(e.client, 'ui.run', { action: 'stop' }, 3000).catch(() => {});
    if (e.window) { const w = e.window; setTimeout(() => w.kill(), 800); }
    if ((s.running as { run?: string } | null)?.run === e.id) s.running = null;
    ctx.pushLog('info', '独立运行停止（' + reason + '）', 'core');
  };

  let authorization: Awaited<ReturnType<typeof authorizeSupabase>> | undefined;
  let authorizing=false;
  let authResult:{ok:boolean;message:string}|null=null;
  const methods: Record<string, M<C>> = {
    ...base,
    'cloud.supabase.setup': async (params,c) => {
      if(c.role!=='editor')throw new CoreError('VALIDATION_FAILED','请在编辑器打开配置窗口');
      const home=s.opts.engineHome??path.resolve(s.opts.uiDir,'..','..','..');
      const {project}=await s.updateCloud();
      if(!project.enabled||project.gameId!==params.gameId)throw new CoreError('VALIDATION_FAILED','请先保存并启用当前游戏的山雀云设置');
      return openCloudSetup(home,{ref:String(params.ref),origin:String(params.origin),dirs:[p.root],readOnly:params.readOnly===true});
    },
    'cloud.supabase.authorize': async (params,c) => {
      if(c.role!=='editor')throw new CoreError('VALIDATION_FAILED','请在编辑器的山雀云面板发起授权');
      if(params.status===true)return {pending:authorizing||!!authorization,result:authResult};
      if(authorizing||authorization)throw new CoreError('BUSY','已有授权正在进行');
      authorizing=true;authResult=null;
      try {
        const {project}=await s.updateCloud();
        if(!project.enabled||project.gameId!==params.gameId)throw new CoreError('VALIDATION_FAILED','请先启用山雀云并保存当前项目设置');
        const home=s.opts.engineHome??path.resolve(s.opts.uiDir,'..','..','..');
        const flow=await authorizeSupabase(home,String(params.ref),[project],[String(params.origin)],params.readOnly===true);
        authorization=flow;
        void flow.done.then(result=>{authResult=result;authorization=undefined;});
        return {url:flow.url};
      }finally{authorizing=false;}
    },
    'cloud.supabase.verify': async params => {
      const info=await s.updateCloud();
      return supabaseTask('',{action:'verify',ref:String(params.ref),origins:[String(params.origin)],
        games:[{gameId:info.project.gameId,features:info.project.features}]});
    },
    'cloud.settings': async params => {
      if(params.project || params.defaults) await configureCloud(p.root,params);
      return s.updateCloud();
    },

    hello: async (params, c) => {
      const r = await base.hello!(params, c);
      if (c.role === 'runtime') {
        runtimeOf.set(c, str(params.run) ?? null);
        c.ws.once('close', () => {
          runtimeOf.delete(c);
          if (ext && ext.client === c) {
            ext.client = null;
            // 用户关掉了独立窗口 / 浏览器标签：这次运行结束
            setTimeout(() => { if (ext && !ext.client) void endExternal('播放器页面已关闭'); }, 3000);
          }
        });
      }
      return r;
    },

    'runtime.status': async (params, c) => {
      if (c.role !== 'runtime') return base['runtime.status']!(params, c);
      const run = str(params.run) ?? runtimeOf.get(c) ?? null;
      if (!ext || run !== ext.id) return null; // 过期的播放器页面
      if (params.running) {
        ext.client = c;
        s.running = { scene: String(params.scene ?? ext.scene), since: ext.since, mode: ext.mode, run: ext.id, runtime: c.name } as typeof s.running;
        ext.markReady();
      } else if (ext.client === c) {
        s.running = null;
        if (params.error) ctx.pushLog('error', '独立运行出错停止：' + String(params.error), 'runtime');
      }
      return null;
    },

    'runtime.log': async (params, c) => {
      await base['runtime.log']!(params, c);
      const level = String(params.level ?? 'log');
      if (level === 'error' || level === 'warn') errorLog.append(level, String(params.source ?? c.role), String(params.msg ?? ''));
      return null;
    },

    'run.start': async (params, c) => {
      const mode = (str(params.mode) ?? 'viewport') as RunMode;
      if (!['viewport', 'window', 'browser'].includes(mode)) throw new CoreError('VALIDATION_FAILED', 'mode 必须是 viewport、window 或 browser');
      if (ext) await endExternal('重新开始运行');
      if (mode === 'viewport') return { ...((await base['run.start']!(params, c)) as object), mode };
      if (s.running) await base['run.stop']!({}, c).catch(() => {});
      const scene = str(params.scene) ?? p.activeScene;
      await p.getScene(scene);
      // 和视口内运行一样：先构建脚本（有阻止运行的错误时 SCRIPT_ERROR），清掉上一次运行的脚本报错
      const prep = await prepareScriptsForRun(s);
      const id = 'r_' + randomBytes(5).toString('hex');
      const url = playerUrl(id, scene, params, mode);
      let markReady!: () => void;
      const ready = new Promise<void>((r) => { markReady = r; });
      ext = { id, mode, scene, url, since: new Date().toISOString(), client: null, window: null, ready, markReady };
      // run_input / run_eval / 状态快照 / 帧时间 / run_control 改发给播放器
      s.externalRunTarget = () => (ext ? (ext.client as unknown as ReturnType<NonNullable<typeof s.externalRunTarget>>) : null);
      const scriptInfo = { build: prep.build, actions: prep.actions };
      ctx.pushLog('info', '独立运行开始（' + (mode === 'window' ? '独立窗口' : '浏览器') + '）：' + scene, 'core');
      if (mode === 'browser') {
        return { running: false, waiting: true, mode, scene, url, run: id, ...scriptInfo, hints: ['把 url 打开到预览面板或浏览器，播放器连上后就开始运行', '打开后用 run_observe(screenshot=true) 截图'] };
      }
      const cur = ext;
      // 设备模拟：窗口按设备比例开（长边不超过 900）
      const dv = typeof params.device === 'string' ? deviceView(params.device, params.orientation === 'portrait' || params.orientation === 'landscape' ? params.orientation : undefined) : null;
      const dk = dv ? Math.min(1, 900 / Math.max(dv.width, dv.height)) : 1;
      cur.window = openAppWindow(url, { width: Number(params.width) || (dv ? Math.round(dv.width * dk) : 1280), height: Number(params.height) || (dv ? Math.round(dv.height * dk) : 720) });
      const timeoutMs = Number(params.timeoutMs) || 30000;
      const ok = await Promise.race([cur.ready.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), timeoutMs))]);
      if (!ok) {
        await endExternal('窗口启动超时');
        throw new CoreError('EDITOR_UNAVAILABLE', '独立窗口没有在 ' + Math.round(timeoutMs / 1000) + ' 秒内连上 Core（' + cur.window.via + '）', [], ['改用 mode="browser" 拿到地址后手动打开', '或者用默认的视口内运行（mode="viewport"）']);
      }
      return { running: true, mode, scene, url, run: id, window: cur.window.via, runtime: cur.client?.name, ...scriptInfo, ...(params.paused === true ? { paused: true } : {}) };
    },

    'run.stop': async (params, c) => {
      if (ext) { const mode = ext.mode; await endExternal('run_stop'); return { running: false, mode }; }
      return { ...((await base['run.stop']!(params, c)) as object), mode: 'viewport' };
    },

    'run.observe': async (params, c) => {
      if (!ext) return base['run.observe']!(params, c);
      // 日志、错误计数等由原有逻辑生成（不需要编辑器页面）；截图和状态快照改从独立运行时取
      const out = (await base['run.observe']!({ ...params, screenshot: false, state: undefined }, c)) as Record<string, unknown>;
      out.mode = ext.mode;
      out.url = ext.url;
      const rt = ext.client;
      if ((params.screenshot || params.state) && !rt) {
        throw new CoreError('EDITOR_UNAVAILABLE', '播放器页面还没有连上 Core', [], [ext.mode === 'browser' ? '先打开 run_start 返回的 url' : '独立窗口可能被关闭了，重新 run_start']);
      }
      if (params.screenshot && rt) {
        const shot = (await ctx.request(rt, 'ui.screenshot', { maxSize: Number(params.maxSize) || 1280 })) as { dataUrl: string; width: number; height: number; view: string };
        out.screenshot = { path: await ctx.saveScreenshot(shot.dataUrl), width: shot.width, height: shot.height, view: shot.view, dataUrl: shot.dataUrl };
      }
      if (params.state && rt) out.state = await ctx.request(rt, 'ui.state', params.state);
      return out;
    },

    // 独立运行时的播放器还没连上（browser 模式还没打开 url）：run_input / run_eval / run_control 明确返回 EDITOR_UNAVAILABLE
    ...Object.fromEntries((['run.input', 'run.eval', 'run.control', 'run.perf'] as const).filter((k) => base[k]).map((k) => [k, async (params: Record<string, unknown>, c: C) => {
      if (ext && !ext.client) throw new CoreError('EDITOR_UNAVAILABLE', '独立运行时的播放器页面还没有连上 Core', [], [ext.mode === 'browser' ? '先打开 run_start 返回的 url' : '独立窗口可能被关闭了，重新 run_start']);
      return base[k]!(params, c);
    }])),

    'player.boot': async (params) => {
      const scene = str(params.scene) ?? (ext?.scene ?? p.activeScene);
      const st = await p.getScene(scene);
      // 播放器侧没有预制体展开能力（packages/player、packages/runtime 都不处理 .prefab），
      // 所以 Core 必须给展开后的场景，和 scene.get / docs/04 的「运行时拿到的是展开后数据」约定一致。
      const doc = await expandForRuntime(p, st.rel, st.doc);
      return { manifest: await coreManifest(), scene: st.rel, doc, input: await s.scripts.inputConfig() };
    },

    'project.build': async (params) => {
      const target = str(params.target) ?? 'web';
      if (target !== 'web') throw new CoreError('VALIDATION_FAILED', '目前只支持 target=web');
      if (building) throw new CoreError('BUSY', '正在构建，稍后再试');
      await p.flush();
      const scripts = await s.scripts.rebuild();
      if (scripts.status === 'failed') throw new CoreError('SCRIPT_ERROR', '构建失败，请先修正脚本',
        scripts.diagnostics.filter(d => d.severity === 'error').map(d => ({ path: d.file + ':' + d.line, reason: d.message })));
      const job = buildWeb(p, {
        playerDir: path.join(s.opts.uiDir, 'player'),
        outDir: str(params.outDir),
        scenes: Array.isArray(params.scenes) ? params.scenes.map(String) : undefined,
        errorReportUrl: str(params.errorReportUrl) ?? null,
        multiplayer: typeof params.multiplayer === 'boolean' ? params.multiplayer : undefined,

        // project_share 重建 build/share/* 时保留根目录下的分享文件（随后重写）
        keep: params.keepShareFiles === true ? keepShareFiles : undefined,

      });
      building = job;
      const record = (v: Record<string, unknown>) => atomicWrite(path.join(p.root, LAST_BUILD_FILE), JSON.stringify({ at: new Date().toISOString(), target, ...v }, null, 2) + '\n').catch(() => {});
      try {
        const r = await job.catch(async (e) => { await record({ ok: false, error: (e as Error).message }); throw e; });
        // 最近一次构建的结果：工作流检查 build-ok、bundle-size 读它（handlers/cross.ts）
        await record({ ok: true, files: r.files, bytes: r.bytes, warnings: r.warnings.length, outDir: r.outDir, durationMs: r.durationMs });
        ctx.pushLog(r.warnings.length ? 'warn' : 'info', 'Web 构建完成：' + r.files + ' 个文件，' + (r.bytes / 1048576).toFixed(1) + ' MB，' + r.durationMs + 'ms' + (r.warnings.length ? '；' + r.warnings.length + ' 条警告' : ''), 'build');
        return r;
      } finally { building = null; }
    },

    'report.export': async (params) => exportReport({
      project: p,
      recentLogs: ctx.recentLogs().slice(-300),
      client: (params.client as Record<string, unknown>) ?? undefined,
      note: str(params.note),
      upload: params.upload === true,
    }),
  };

  async function coreManifest(): Promise<GameManifest> {
    const settings: GameManifest['settings'] = {};
    for (const k of ['physics', 'rendering', 'input'] as const) {
      try { (settings as Record<string, unknown>)[k] = JSON.parse(await fs.readFile(path.join(p.root, 'settings', k + '.json'), 'utf8')); } catch { /* 没有这个设置文件 */ }
    }
    // 优先用 Core 内存里的当前版本（和视口内运行、热重载一致），没有时读磁盘上的构建产物
    const cur = s.scripts.bundle();
    const bundle = cur ? { buildId: cur.id, code: cur.code, components: cur.components } : await getScriptBundle(p.root);
    return {
      format: GAME_MANIFEST_FORMAT, name: p.manifest.name, displayName: p.manifest.displayName ?? p.manifest.name,
      engineVersion: ENGINE_VERSION, startScene: p.manifest.startScene, scenes: await p.listScenes(),
      assets: [...p.assets.index.values()].map((a) => ({ guid: a.guid, type: a.type, path: a.path, version: a.version, meta: a.meta })),
      cloud: (await s.updateCloud()).runtime, settings, scripts: bundle ? { buildId: bundle.buildId, code: bundle.code, components: bundle.components ?? [] } : null,
      orientation: p.manifest.orientation ?? 'any',
    };
  }

  return methods;
}