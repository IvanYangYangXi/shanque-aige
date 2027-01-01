// 独立运行时播放器入口（docs/05 第 9 节“独立窗口”、docs/04 第 12 节 Web 构建）。
// 只加载运行时（渲染、物理、项目脚本），不加载编辑器界面。
// - Core 模式（地址带 token）：经 WS 调试桥连 Core，上报日志和状态，响应 run_observe 的截图和状态快照。
// - 静态模式（Web 构建）：读 game.json，资源在 project/ 下。
import { startDrive, type DriveParams } from '@aige/sim/drive';
import * as THREE from 'three/webgpu';
import { DEFAULT_INPUT_CONFIG, parseInputConfig, parseScene, setProjectComponents, type ComponentDef, type GameAsset, type GameManifest, type GameScripts, type InputConfig, type SceneDoc, type Tier, type UiDoc } from '@aige/core';
import { AssetLibrary, bindKeyboard, createRenderer, paintDom, frameTimeBrief, fromBase64, handleInputRequest, HttpWorldSource, PlayRuntime, setDefaultWorldSource, type TerrainChunkData, type AssetInfo, type InputRequest, type PlaySession, type RendererInfo, type ScriptBundle, type ScriptHostCallbacks } from '@aige/runtime';
import { tableStore } from '@aige/tables';
import { Bridge } from './bridge';
import { assetUrlFor, bridgeUrl, parsePlayerQuery } from './source';
import { installMobile } from './mobile';
import { paintDeviceMask } from '@aige/runtime';

import { bootNet } from './net-ui';


type Level = 'log' | 'info' | 'warn' | 'error';

const q = parsePlayerQuery(location.search);
const canvas = document.getElementById('game') as HTMLCanvasElement;
const overlay = document.getElementById('overlay')!;
const statusEl = document.getElementById('status')!;
const errorsEl = document.getElementById('errors')!;
const badge = document.getElementById('badge')!;
const stage = document.getElementById('stage') ?? document.body;

const stats = { ready: false, running: false, backend: '', gpu: '', scene: '', frame: 0, fps: 0, errors: 0, mode: q.mode, run: q.run, scripts: null as number | null };
let renderer: THREE.WebGPURenderer | null = null;
let rinfo: RendererInfo | null = null;
let manifest: GameManifest | null = null;
let assetBase = 'project/';
/** 运行时外壳（渲染管线、档位、相机跟随、动画音频 UI、场景切换），里面是 PlaySession（脚本、输入注入、求值、物理） */
let rt: PlayRuntime | null = null;
let perfDrive: { stop(): void } | null = null;
const current = (): PlaySession | null => rt?.session ?? null;
let inputConfig: InputConfig = DEFAULT_INPUT_CONFIG;
let bridge: Bridge | null = null;
const fallbackCamera = new THREE.PerspectiveCamera(50, 1, 0.05, 4000);
fallbackCamera.position.set(0, 14, 14);
fallbackCamera.lookAt(0, 0, 0);

function setStatus(text: string, hide = false): void {
  statusEl.textContent = text;
  overlay.classList.toggle('hidden', hide);
}

function showError(msg: string): void {
  const div = document.createElement('div');
  div.textContent = msg.split('\n').slice(0, 4).join('\n');
  errorsEl.appendChild(div);
  while (errorsEl.children.length > 5) errorsEl.firstChild!.remove();
  setTimeout(() => div.remove(), 15000);
}

function log(level: Level, msg: string, source = 'player'): void {
  (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)('[aige:' + source + ']', msg);
  if (level === 'error') { stats.errors++; showError(msg); }
  bridge?.notify('runtime.log', { level, msg, source });
  // Web 构建：配置了上报地址才发送（默认关闭，docs/05 第 11 节）
  const url = manifest?.errorReport?.url;
  if (q.mode === 'static' && url && level === 'error') {
    try { navigator.sendBeacon(url, JSON.stringify({ at: new Date().toISOString(), level, source, msg: msg.slice(0, 4000), game: manifest?.name, ua: navigator.userAgent })); } catch { /* 上报失败不影响游戏 */ }
  }
}

window.addEventListener('error', (e) => log('error', String(e.message) + ' @ ' + (e.filename ?? '') + ':' + (e.lineno ?? ''), 'player'));
window.addEventListener('unhandledrejection', (e) => log('error', String((e.reason as Error)?.stack ?? e.reason), 'player'));

async function fetchText(url: string): Promise<string> {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error('加载失败（HTTP ' + r.status + '）：' + url);
  return r.text();
}

/** 清单里的脚本 → 运行时的 ScriptBundle（组件 Schema 先注册，场景数据才能补默认值） */
async function scriptsCode(s: GameScripts | null): Promise<ScriptBundle | null> {
  if (!s) return null;
  const code = s.code ?? (s.url ? await fetchText(s.url) : null);
  if (code === null) return null;
  return { id: s.buildId, code, components: (s.components ?? []) as ComponentDef[] };
}

/** 脚本报错和日志：Core 模式发给 Core（映射成“文件:行”，进 run_observe 的 scriptErrors）；静态模式打印出来 */
const scriptEvents: Pick<ScriptHostCallbacks, 'onError' | 'onLog' | 'onApplied'> = {
  onError: (e) => { if (bridge) bridge.notify('runtime.scriptError', e); else log('error', '脚本出错（' + e.system + '）：' + e.message); },
  onLog: (e) => { if (bridge) bridge.notify('runtime.scriptLog', e); else log(e.level, e.msg, 'script'); },
  onApplied: (buildId) => { stats.scripts = buildId; bridge?.notify('scripts.applied', { buildId }); },
};

/** 运行中切换场景（scene.load、Portal）：Core 模式问 Core，静态模式读 project/ 下的场景文件 */
async function loadSceneDoc(rel: string): Promise<SceneDoc> {
  if (bridge) return (await bridge.call<{ doc: SceneDoc }>('player.boot', { scene: rel, run: q.run })).doc;
  if (manifest && !manifest.scenes.includes(rel)) throw new Error('Web 构建里没有这个场景：' + rel);
  return parseScene(await fetchText(assetUrlFor(assetBase, { path: rel, version: manifest?.builtAt ?? '0' })));
}

// run_start(paused=true)：独立运行时启动后停在第 0 帧（地址参数 paused=1，或 Core 的 ui.run 带 paused）
let startPaused = new URLSearchParams(location.search).get('paused') === '1';

async function startScene(sceneRel: string, doc: SceneDoc, seed: number, timeScale: number, scripts: ScriptBundle | null): Promise<void> {
  stopScene();
  const m = manifest!;
  const byGuid = new Map<string, GameAsset>(m.assets.map((a) => [a.guid, a] as const));
  const assets = new AssetLibrary({ get: (g) => byGuid.get(g) as AssetInfo | undefined, url: (a) => assetUrlFor(assetBase, a) });
  setStatus('加载场景…');
  if (renderer) await assets.useRenderer(renderer);
  // 新的资产库：先把场景用到的材质（含贴图）加载完，否则材质结构变化（例如加了贴图）时运行视图拿到的是旧材质对象
  assets.onMaterialReplaced = (g) => current()?.view.refreshAssets([g]);
  await Promise.allSettled(referencedMaterials(doc, byGuid).map((g) => assets.materialReady(g)));
  if (scripts) setProjectComponents(scripts.components);
  stats.scene = sceneRel; // 大场景数据源按当前场景取数据
  const tierParam = new URLSearchParams(location.search).get('tier');
  rt = await PlayRuntime.start(doc, {
    seed, timeScale, maxFps: q.maxFps, assets, scripts, input: inputConfig, scriptEvents,
    gravity: m.settings.physics?.gravity,
    log: (level, msg) => log(level, msg, 'runtime'),
    renderer: rinfo!, container: stage, canvas,
    devicePixelRatio: () => mobile.dpr(),
    simulateTouch: q.touch,
    assetUrl: (g) => { const a = byGuid.get(g); return a ? assetUrlFor(assetBase, a) : null; },
    project: m.name, cloud: m.cloud, scene: sceneRel,
    loadScene: loadSceneDoc,
    forceTier: /^T[0-3]$/.test(tierParam ?? '') ? (tierParam as Tier) : undefined,
    onTierChange: (t, reason) => log('info', '性能档位 ' + t + '：' + reason, 'runtime'),
    onSceneLoaded: (s) => { stats.scene = s; },
    paused: startPaused,
    uiDocs: uiDocList,
  });
  startPaused = false;
  stats.running = true;
  stats.scene = sceneRel;
  stats.scripts = scripts?.id ?? null;
  document.title = m.displayName + ' · 山雀';
  badge.textContent = q.mode === 'core' ? '独立运行 · ' + stats.backend : '';
  setStatus('', true);
  mobile.layout(); // 推荐方向来自 game.json：加载后再检查一次要不要提示旋转
  canvas.focus();
  bridge?.notify('runtime.status', { running: true, scene: sceneRel, run: q.run, backend: stats.backend });
}

/** 场景直接引用的材质，以及引用的模型的资源默认材质 */
function referencedMaterials(doc: SceneDoc, byGuid: Map<string, GameAsset>): string[] {
  const out = new Set<string>();
  for (const g of JSON.stringify(doc).match(/a_[0-9A-HJKMNP-TV-Z]{26}/g) ?? []) {
    const a = byGuid.get(g);
    if (a?.type === 'material') out.add(g);
    if (a?.type === 'model') for (const m of Object.values(a.meta.materials ?? {})) if (byGuid.get(m)?.type === 'material') out.add(m);
  }
  return [...out];
}

/** 游戏界面（ui/*.ui.json）：Web 构建来自 game.json，Core 模式从 Core 取，改动后热重载 */
let uiDocList: UiDoc[] = [];
async function syncUi(): Promise<void> {
  const r = await bridge?.call<{ docs: UiDoc[] }>('uiDoc.all').catch(() => null);
  if (!r) return;
  uiDocList = r.docs;
  rt?.setUiDocs(uiDocList);
}

function stopScene(): void {
  if (!rt) return;
  rt.stop();
  rt = null;
  stats.running = false;
}

async function bootFromCore(scene: string | null, seed = q.seed, timeScale = q.timeScale): Promise<void> {
  const r = await bridge!.call<{ manifest: GameManifest; scene: string; doc: SceneDoc; input?: InputConfig }>('player.boot', { scene, run: q.run });
  manifest = r.manifest;
  assetBase = '/project/';
  inputConfig = r.input ?? inputFrom(r.manifest);
  installWorldSource();
  await syncTables();
  await syncUi();
  await startScene(r.scene, r.doc, seed, timeScale, await scriptsCode(r.manifest.scripts));
}

async function bootStatic(): Promise<void> {
  manifest = JSON.parse(await fetchText('game.json')) as GameManifest;
  assetBase = 'project/';
  inputConfig = inputFrom(manifest);
  installWorldSource();
  if (manifest.tables) tableStore().replace(manifest.tables as never);
  uiDocList = manifest.ui ?? [];
  const rel = q.scene && manifest.scenes.includes(q.scene) ? q.scene : manifest.startScene;
  const doc = parseScene(await fetchText(assetUrlFor(assetBase, { path: rel, version: manifest.builtAt ?? '0' })));
  let scripts: ScriptBundle | null = null;
  try { scripts = await scriptsCode(manifest.scripts); } catch (e) { log('error', '项目脚本加载失败：' + (e as Error).message); }
  // 联机（docs/15）：game.json 有 multiplayer 时先连服务器加入对局，运行世界建好后挂上收发
  const net = await bootNet(manifest, (l, msg) => log(l, msg, 'net'), (s) => setStatus(s));
  await startScene(rel, doc, q.seed, q.timeScale, scripts);
  if (net && rt?.world) net.attach(rt.world);
}

/** 大场景数据（地形、植被）和导航网格的来源：Core 模式走 Core 的 RPC，Web 构建读 project/ 下的文件（docs/04 第 8 节） */
function installWorldSource(): void {
  const scene = () => stats.scene;
  if (bridge) {
    const b = bridge;
    setDefaultWorldSource({
      terrain: async (keys) => {
        const res = await b.call<{ chunks: { key: string; version: number; heights: string; splat0: string; splat1: string; splat2?: string; splat3?: string; tint?: string }[] }>('terrain.get', { scene: scene(), chunks: keys });
        return res.chunks.map((c): TerrainChunkData => { const hb = fromBase64(c.heights), base = fromBase64(c.splat0); return { key: c.key, version: c.version, tint: c.tint ? fromBase64(c.tint) : undefined, heights: new Uint16Array(hb.buffer, hb.byteOffset, hb.byteLength / 2), splat: [base, fromBase64(c.splat1), c.splat2 ? fromBase64(c.splat2) : new Uint8Array(base.length), c.splat3 ? fromBase64(c.splat3) : new Uint8Array(base.length)] }; });
      },
      foliage: async (keys) => new Map((await b.call<{ chunks: { key: string; types: Record<string, number[]> }[] }>('foliage.get', { scene: scene(), chunks: keys })).chunks.map((c) => [c.key, c.types] as const)),
      navmesh: async () => { const res = await b.call<{ data: string | null }>('navmesh.get', { scene: scene() }).catch(() => null); return res?.data ? fromBase64(res.data) : null; },
    });
    return;
  }
  // Web 构建：大场景的 terrain/、foliage/ 在 project/scenes/<名字>/ 下；导航网格在 project/nav/<场景路径把 / 和 . 换成 _>.tilecache
  const worlds = new Map<string, HttpWorldSource>();
  const http = () => {
    const rel = scene();
    if (!worlds.has(rel)) worlds.set(rel, new HttpWorldSource(assetBase, rel.slice(0, rel.lastIndexOf('/'))));
    return worlds.get(rel)!;
  };
  setDefaultWorldSource({
    terrain: (keys) => http().terrain(keys),
    foliage: (keys) => http().foliage(keys),
    navmesh: async () => {
      if (!manifest?.navmeshes?.includes(scene())) return null; // 没有烘焙过：不去请求，避免 404
      const r = await fetch(assetBase + 'nav/' + scene().replace(/[\/.]/g, '_') + '.tilecache'); return r.ok ? new Uint8Array(await r.arrayBuffer()) : null; },
  });
}

function inputFrom(m: GameManifest): InputConfig {
  if (!m.settings.input) return DEFAULT_INPUT_CONFIG;
  const r = parseInputConfig(m.settings.input);
  if (r.issues.length) log('warn', 'settings/input.json：' + r.issues.join('；'));
  return r.config;
}

/** Core 模式：配表数据从 Core 取（SDK 的 tables 读它），配表改动后重新取 */
async function syncTables(): Promise<void> {
  const r = await bridge?.call<{ tables: Record<string, unknown[]> }>('table.all').catch(() => null);
  if (r?.tables) tableStore().replace(r.tables as never);
}

/** Core 模式：脚本保存后热重载（和视口内运行相同：取 script.bundle，在下一次 frame() 之前应用） */
async function syncScripts(): Promise<void> {
  const play = current();
  if (!bridge || !play) return;
  const r = await bridge.call<{ bundle: ScriptBundle | null; input: InputConfig }>('script.bundle').catch(() => null);
  if (!r?.bundle) return;
  setProjectComponents(r.bundle.components);
  if (current()?.scripts?.buildId !== r.bundle.id) current()?.reloadScripts(r.bundle);
}

function nextFrames(n: number): Promise<void> {
  return new Promise((resolve) => { const step = () => (n-- <= 0 ? resolve() : requestAnimationFrame(step)); requestAnimationFrame(step); });
}

const size = { w: 0, h: 0 };
function resize(): void {
  const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
  if (w === size.w && h === size.h) return;
  size.w = w; size.h = h;
  renderer!.setSize(w, h, false);
  rt?.refreshPixelRatio();
}

const streamPos = new THREE.Vector3();
function renderOnce(): void {
  if (!renderer || !rt) return;
  const camera = rt.activeCamera(fallbackCamera);
  if (camera instanceof THREE.PerspectiveCamera) { camera.aspect = size.w / size.h; camera.updateProjectionMatrix(); }
  rt.render(fallbackCamera);
}

let last = performance.now(), frames = 0, fpsAt = performance.now();
function loop(now: number): void {
  requestAnimationFrame(loop);
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  resize();
  if (rt) {
    // 大场景流式加载：按游戏相机位置
    const play = current();
    if (play) { rt.activeCamera(fallbackCamera).getWorldPosition(streamPos); play.view.updateStreaming(streamPos); }
    try { if (!rt.frame(dt, now)) return; } catch (e) {
      stopScene();
      setStatus('运行出错已停止：' + (e as Error).message);
      bridge?.notify('runtime.status', { running: false, run: q.run, error: (e as Error).message });
    }
    renderOnce();
    stats.frame++;
  }
  frames++;
  if (now - fpsAt >= 1000) { stats.fps = Math.round((frames * 1000) / (now - fpsAt)); frames = 0; fpsAt = now; }
}

function screenshot(maxSize: number): { dataUrl: string; width: number; height: number; view: string } {
  renderOnce();
  const src = renderer!.domElement;
  const k = Math.min(1, maxSize / Math.max(src.width, src.height));
  const w = Math.max(1, Math.round(src.width * k)), h = Math.max(1, Math.round(src.height * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(src, 0, 0, w, h);
  // 游戏 UI 是 DOM 覆盖层：截图时画上去
  if (rt) { const cr = canvas.getBoundingClientRect(); if (cr.width > 0) paintDom(ctx, rt.ui.root, { scale: w / cr.width, originX: cr.left, originY: cr.top }); }
  // 设备模拟：叠加圆角和刘海遮罩
  const dv = mobile.state().device;
  if (dv) paintDeviceMask(ctx, dv, w / dv.width, { mask: true, safeLines: false });
  return { dataUrl: c.toDataURL('image/png'), width: w, height: h, view: 'game', ...(dv ? { device: dv.id + ':' + dv.orientation } : {}) };
}

function registerBridgeHandlers(b: Bridge): void {
  b.handle('ui.run', async (p: { action: 'start' | 'stop'; scene?: string; seed?: number; timeScale?: number; paused?: boolean }) => {
    if (p.action === 'stop') {
      stopScene();
      setStatus('已停止运行，可以关闭这个窗口');
      if (q.windowed) setTimeout(() => window.close(), 300);
      return { running: false };
    }
    startPaused = p.paused === true;
    await bootFromCore(p.scene ?? stats.scene, p.seed ?? q.seed, p.timeScale ?? q.timeScale);
    await nextFrames(3);
    return { running: true, paused: !!rt?.paused, frame: current()?.world?.time.fixedFrame ?? 0 };
  });
  b.handle('ui.screenshot', async (p: { maxSize?: number }) => {
    if (!renderer) throw new Error('播放器还没有初始化');
    // 页面在后台时 requestAnimationFrame 不触发：最多等 500ms，截图前会再渲染一帧
    await Promise.race([nextFrames(2), new Promise((r) => setTimeout(r, 500))]);
    return screenshot(p.maxSize ?? 1280);
  });
  b.handle('ui.state', async (p: { ids?: string[]; components?: string[] }) => { const s = current(); return s ? { mode: 'play', ...s.snapshot(p ?? {}) } : { mode: 'stopped', entities: [] }; });
  // run_input / run_eval / watches / frameTime / run_control：和编辑器视口内运行相同的处理
  b.handle('ui.input', async (p: InputRequest) => handleInputRequest(current(), p, nextFrames, () => !!rt?.paused));
  b.handle('ui.eval', async (p: { expr: string }) => {
    const s = current();
    if (!s?.world) throw new Error('没有在运行');
    return s.evaluate(p.expr);
  });
  b.handle('ui.watches', async () => ({ ...(current()?.world?.watches ?? {}) }));
  b.handle('ui.perf', async (p: { profile?: boolean; top?: number; brief?: boolean }) => {
    if (!rt) return null;
    if (p?.profile) return rt.profile(p.top ?? 10);
    const r = rt.report();
    return p?.brief ? frameTimeBrief(r) : r;
  });
  b.handle('ui.runControl', async (p: { pause?: boolean; step?: number; timeScale?: number; maxFps?: number; colliders?: boolean; triggers?: boolean; tier?: Tier | 'auto' }) => {
    if (!rt) throw new Error('没有在运行');
    if (p.timeScale !== undefined) rt.timeScale = p.timeScale;
    if (p.maxFps !== undefined) rt.maxFps = p.maxFps;
    if (p.pause !== undefined) rt.pause(p.pause);
    if (p.step) rt.step(p.step);
    if (p.colliders !== undefined) rt.debug.colliders = p.colliders;
    if (p.triggers !== undefined) rt.debug.triggers = p.triggers;
    if (p.tier) rt.setTier(p.tier);
    return rt.debugState();
  });
  // perf_profile（docs/07 第 12.2 节）：Bot / 相机路径驱动、重置帧统计
  b.handle('ui.perfDrive', async (p: DriveParams & { reset?: boolean }) => {
    if (!rt?.world) throw new Error('没有在运行');
    perfDrive?.stop();
    const d = startDrive(rt.world, rt.session.scripts?.bots ?? [], p ?? {}, (m) => console.warn(m));
    perfDrive = d;
    if (p?.reset) rt.profiler.reset();
    return d.info;
  });
  b.handle('ui.perfReset', async () => { rt?.profiler.reset(); return null; });
  b.onEvent = (e) => {
    if (e.type === 'scripts.built') void syncScripts();
    else if (e.type === 'tables.changed') void syncTables();
    else if (e.type === 'uidoc.changed') void syncUi();
    else if (e.type === 'input.changed') { inputConfig = e.input as InputConfig; current()?.setInputConfig(inputConfig); }
  };
}

async function main(): Promise<void> {
  try {
    const r = await createRenderer(canvas, { forceWebGL: q.forceWebGL });
    rinfo = r;
    renderer = r.renderer;
    bindKeyboard(canvas, () => current()?.world?.input ?? null, () => true);
    stats.backend = r.backend;
    stats.gpu = r.gpu;
    requestAnimationFrame(loop);
    if (q.mode === 'core') {
      const b = new Bridge(bridgeUrl(location, q.token!));
      bridge = b;
      registerBridgeHandlers(b);
      b.onOpen = async () => {
        await b.call('hello', { role: 'runtime', name: 'player@' + (navigator.userAgent.match(/(Edg|Electron|Chrome)\/[\d.]+/)?.[0] ?? 'browser'), run: q.run });
        if (rt) b.notify('runtime.status', { running: true, scene: stats.scene, run: q.run, backend: stats.backend });
      };
      setStatus('连接编辑器核心…');
      await b.connect();
      log('info', '独立运行时已连接：' + stats.backend + (stats.gpu ? '（' + stats.gpu + '）' : ''));
      await bootFromCore(q.scene);
    } else {
      await bootStatic();
    }
    stats.ready = true;
  } catch (e) {
    const msg = (e as Error).message ?? String(e);
    setStatus('启动失败：' + msg);
    log('error', '播放器启动失败：' + ((e as Error).stack ?? msg));
  }
}

window.addEventListener('beforeunload', () => bridge?.notify('runtime.status', { running: false, run: q.run }));

// 手机网页适配：设备模拟、全屏按钮、横竖屏提示、手势、后台暂停（mobile.ts）
const mobile = installMobile(q, {
  stage, mask: document.getElementById('mask') as HTMLCanvasElement,
  runtime: () => rt,
  orientation: () => manifest?.orientation,
  pauseInBackground: q.mode === 'static',
  log: (msg) => log('warn', msg),
});

// 调试和自动化测试用（只读）
(window as unknown as { __aigePlayer: unknown }).__aigePlayer = {
  stats: () => ({ ...stats }),
  snapshot: (p: { ids?: string[]; components?: string[] } = {}) => current()?.snapshot(p) ?? null,
  runtime: () => rt,
  mobile: () => ({ ...mobile.state(), touch: rt?.touch.state() ?? null, input: current()?.world?.input.values() ?? null, tier: rt?.settings.tier ?? null, tierInfo: rt?.tierInfo ?? null, pixelRatio: renderer?.getPixelRatio() ?? null }),
};

void main();
