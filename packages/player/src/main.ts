// 独立运行时播放器入口（docs/05 第 9 节“独立窗口”、docs/04 第 12 节 Web 构建）。
// 只加载运行时（渲染、物理、项目脚本），不加载编辑器界面。
// - Core 模式（地址带 token）：经 WS 调试桥连 Core，上报日志和状态，响应 run_observe 的截图和状态快照。
// - 静态模式（Web 构建）：读 game.json，资源在 project/ 下。
import * as THREE from 'three/webgpu';
import { parseScene, type GameAsset, type GameManifest, type GameScripts, type SceneDoc } from '@aige/core';
import { AssetLibrary, createRenderer, PlaySession, type AssetInfo, type PlayOptions } from '@aige/runtime';
import { Bridge } from './bridge';
import { assetUrlFor, bridgeUrl, parsePlayerQuery } from './source';

type Level = 'log' | 'info' | 'warn' | 'error';
/** 传给运行时的项目脚本（scripts 车道的 PlaySession 读取 opts.scripts，执行方式见 docs/04 第 13.4 节） */
type PlayerPlayOptions = PlayOptions & { scripts?: { buildId: number; code: string } | null };

const q = parsePlayerQuery(location.search);
const canvas = document.getElementById('game') as HTMLCanvasElement;
const overlay = document.getElementById('overlay')!;
const statusEl = document.getElementById('status')!;
const errorsEl = document.getElementById('errors')!;
const badge = document.getElementById('badge')!;

const stats = { ready: false, running: false, backend: '', gpu: '', scene: '', frame: 0, fps: 0, errors: 0, mode: q.mode, run: q.run, scripts: null as number | null };
let renderer: THREE.WebGPURenderer | null = null;
let manifest: GameManifest | null = null;
let assetBase = 'project/';
let session: PlaySession | null = null;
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

async function scriptsCode(s: GameScripts | null): Promise<{ buildId: number; code: string } | null> {
  if (!s) return null;
  if (s.code) return { buildId: s.buildId, code: s.code };
  if (s.url) return { buildId: s.buildId, code: await fetchText(s.url) };
  return null;
}

async function startScene(sceneRel: string, doc: SceneDoc, seed: number, timeScale: number, scripts: { buildId: number; code: string } | null): Promise<void> {
  stopScene();
  const m = manifest!;
  const byGuid = new Map<string, GameAsset>(m.assets.map((a) => [a.guid, a] as const));
  const assets = new AssetLibrary({ get: (g) => byGuid.get(g) as AssetInfo | undefined, url: (a) => assetUrlFor(assetBase, a) });
  const opts: PlayerPlayOptions = {
    seed, timeScale, assets, scripts,
    gravity: m.settings.physics?.gravity,
    log: (level, msg) => log(level, msg, 'runtime'),
  };
  setStatus('加载场景…');
  // 新的资产库：先把场景用到的材质（含贴图）加载完，否则材质结构变化（例如加了贴图）时运行视图拿到的是旧材质对象
  assets.onMaterialReplaced = (g) => session?.view.refreshAssets([g]);
  await Promise.allSettled(referencedMaterials(doc, byGuid).map((g) => assets.materialReady(g)));
  session = await PlaySession.start(doc, opts);
  stats.running = true;
  stats.scene = sceneRel;
  stats.scripts = scripts?.buildId ?? null;
  document.title = m.displayName + ' · 山雀';
  badge.textContent = q.mode === 'core' ? '独立运行 · ' + stats.backend : '';
  setStatus('', true);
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

function stopScene(): void {
  if (!session) return;
  session.stop();
  session = null;
  stats.running = false;
}

async function bootFromCore(scene: string | null, seed = q.seed, timeScale = q.timeScale): Promise<void> {
  const r = await bridge!.call<{ manifest: GameManifest; scene: string; doc: SceneDoc }>('player.boot', { scene, run: q.run });
  manifest = r.manifest;
  assetBase = '/project/';
  await startScene(r.scene, r.doc, seed, timeScale, await scriptsCode(r.manifest.scripts));
}

async function bootStatic(): Promise<void> {
  manifest = JSON.parse(await fetchText('game.json')) as GameManifest;
  assetBase = 'project/';
  const rel = q.scene && manifest.scenes.includes(q.scene) ? q.scene : manifest.startScene;
  const doc = parseScene(await fetchText(assetUrlFor(assetBase, { path: rel, version: manifest.builtAt ?? '0' })));
  let scripts: { buildId: number; code: string } | null = null;
  try { scripts = await scriptsCode(manifest.scripts); } catch (e) { log('error', '项目脚本加载失败：' + (e as Error).message); }
  await startScene(rel, doc, q.seed, q.timeScale, scripts);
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
}

function renderOnce(): void {
  if (!renderer || !session) return;
  const camera = session.camera(fallbackCamera);
  if (camera instanceof THREE.PerspectiveCamera) { camera.aspect = size.w / size.h; camera.updateProjectionMatrix(); }
  session.fitShadows(camera);
  renderer.render(session.view.scene, camera);
}

let last = performance.now(), frames = 0, fpsAt = performance.now();
function loop(now: number): void {
  requestAnimationFrame(loop);
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  resize();
  if (session) {
    try { session.frame(dt); } catch (e) {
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
  c.getContext('2d')!.drawImage(src, 0, 0, w, h);
  return { dataUrl: c.toDataURL('image/png'), width: w, height: h, view: 'game' };
}

function registerBridgeHandlers(b: Bridge): void {
  b.handle('ui.run', async (p: { action: 'start' | 'stop'; scene?: string; seed?: number; timeScale?: number }) => {
    if (p.action === 'stop') {
      stopScene();
      setStatus('已停止运行，可以关闭这个窗口');
      if (q.windowed) setTimeout(() => window.close(), 300);
      return { running: false };
    }
    await bootFromCore(p.scene ?? stats.scene, p.seed ?? q.seed, p.timeScale ?? q.timeScale);
    await nextFrames(3);
    return { running: true };
  });
  b.handle('ui.screenshot', async (p: { maxSize?: number }) => {
    if (!renderer) throw new Error('播放器还没有初始化');
    await nextFrames(2);
    return screenshot(p.maxSize ?? 1280);
  });
  b.handle('ui.state', async (p: { ids?: string[]; components?: string[] }) => (session ? { mode: 'play', ...session.snapshot(p ?? {}) } : { mode: 'stopped', entities: [] }));
}

async function main(): Promise<void> {
  try {
    const r = await createRenderer(canvas, { forceWebGL: q.forceWebGL });
    renderer = r.renderer;
    stats.backend = r.backend;
    stats.gpu = r.gpu;
    requestAnimationFrame(loop);
    if (q.mode === 'core') {
      const b = new Bridge(bridgeUrl(location, q.token!));
      bridge = b;
      registerBridgeHandlers(b);
      b.onOpen = async () => {
        await b.call('hello', { role: 'runtime', name: 'player@' + (navigator.userAgent.match(/(Edg|Electron|Chrome)\/[\d.]+/)?.[0] ?? 'browser'), run: q.run });
        if (session) b.notify('runtime.status', { running: true, scene: stats.scene, run: q.run, backend: stats.backend });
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

// 调试和自动化测试用（只读）
(window as unknown as { __aigePlayer: unknown }).__aigePlayer = {
  stats: () => ({ ...stats }),
  snapshot: (p: { ids?: string[]; components?: string[] } = {}) => session?.snapshot(p) ?? null,
};

void main();
