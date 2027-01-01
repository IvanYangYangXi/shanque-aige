import { translate, initLocale } from './i18n';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import * as A from './actions';
import { Rpc } from './rpc';
import { initTablesSync } from './tables-panel';
import { registerPlayDebugHandlers } from './play-debug';
import { loadExtensions, registerExtRpc, startGizmoLoop } from './extensions';
import { registerPerfDriveHandlers } from './perf-drive';
import { hex, slotTextures } from './model-util';
import { addLocalLog, addRemoteLog, applySceneChanged, get, set, setLogSink, toast, type LogEntry, type SceneChangedEvent } from './store';
import { installWorldSource, onWorldEvent, worldDebug } from './world-tools';
import { installTwoD, onProjectOpened, twoDDebug } from './two-d-editor';
import { onUiDocChanged, refreshScreens, setMode, uiDebug, uiModeActive, uiScreenshot, uiView } from './ui-editor';
import { fillSceneDefaults, setProjectComponents, type ComponentDef, type InputConfig, type UiDoc } from '@aige/core';
import { handleInputRequest, type InputRequest, type ScriptBundle, type ScriptHostCallbacks } from '@aige/runtime';
import { backendConnected, backendExiting } from './backend';
import { applyDeviceParams, deviceInfo } from './device-preview';
import { DEFAULT_GFX_MODE } from './gfx-mode';

// ---- 脚本（docs/04 第 13 节）：项目组件进 Details；运行中热重载 ----
const scriptEvents: Pick<ScriptHostCallbacks, 'onError' | 'onLog' | 'onApplied'> = {
  onError: (e) => rpc.notify('runtime.scriptError', e),
  onLog: (e) => rpc.notify('runtime.scriptLog', e),
  onApplied: (buildId) => rpc.notify('scripts.applied', { buildId }),
};
// 组件登记后，当前场景里没写全的项目 / 模块组件字段按 Schema 补默认值（Details 面板和视口内运行看到的是完整数据）
const registerComponents = (defs: ComponentDef[]) => {
  setProjectComponents(defs);
  const doc = get().doc;
  if (doc && fillSceneDefaults(doc) > 0) set({ doc: { ...doc, entities: [...doc.entities] } });
  set({ componentsVersion: get().componentsVersion + 1 });
};
async function syncScripts(reloadRunning: boolean): Promise<void> {
  const r = await rpc.call<{ bundle: ScriptBundle | null; input: InputConfig }>('script.bundle');
  if (r.bundle) registerComponents(r.bundle.components);
  const play = A.viewport()?.play;
  if (reloadRunning && play && r.bundle && play.scripts?.buildId !== r.bundle.id) {
    play.reloadScripts(r.bundle);
  }
}

initLocale('editor');
const params = new URLSearchParams(location.search);
const urlToken = params.get('token');
if (urlToken) sessionStorage.setItem('aige_token', urlToken);
const token = urlToken ?? sessionStorage.getItem('aige_token') ?? '';
const wsUrl = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?role=editor' + (token ? '&token=' + token : '');

// 最后交互时间：Core 把运行和截图请求发给最近交互过的可见页面（预览面板里可能还开着旧标签页）
let activeAt = Date.now();
const visible = () => document.visibilityState === 'visible';
let lastSent = 0;
const markActive = () => {
  activeAt = Date.now();
  if (activeAt - lastSent < 1000) return;
  lastSent = activeAt;
  rpc.notify('editor.active', { activeAt, visible: visible() });
};
window.addEventListener('pointerdown', markActive, true);
window.addEventListener('keydown', markActive, true);
window.addEventListener('focus', markActive);
document.addEventListener('visibilitychange', () => { if (visible()) markActive(); else rpc.notify('editor.active', { activeAt, visible: false }); });

// 性能诊断：每 2 秒把这个页面的帧率、帧时间、渲染后端、显卡、分辨率报给 Core（project_status 的 editorPages 能看到）
setInterval(() => {
  const v = A.viewport();
  if (!v || !rpc) return;
  const d = v.frameTimes.splice(0).sort((a, b) => a - b);
  if (!d.length) return;
  const q = (p: number) => Math.round(d[Math.min(d.length - 1, Math.floor(d.length * p))]! * 10) / 10;
  const st = get();
  const gl = v.renderer?.domElement as HTMLCanvasElement | undefined;
  rpc.notify('editor.stats', {
    fps: Math.round((d.length * 1000) / d.reduce((a, b) => a + b, 0)), p50: q(0.5), p99: q(0.99), max: q(1),
    backend: st.stats.backend, gpu: st.stats.gpu, software: !!st.stats.software, lowGfx: !!st.stats.lowGfx, gfxMode: st.stats.gfxMode ?? DEFAULT_GFX_MODE, dpr: devicePixelRatio, canvas: gl ? gl.width + 'x' + gl.height : '',
    visible: visible(), playing: st.playing, scene: st.scene, entities: st.doc?.entities.length ?? 0,
    userAgent: navigator.userAgent.slice(0, 200), heapMB: Math.round(((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 1048576),
  });
}, 2000);

let connectedOnce = false;
const rpc = new Rpc(wsUrl, async () => {
  const hello = await rpc.call('hello', { role: 'editor', activeAt, visible: visible(), name: 'editor@' + (navigator.userAgent.match(/(WorkBuddy|Electron|Chrome)\/[\d.]+/)?.[0] ?? 'browser') });
  // 启动器地址和 token（Core 停了以后“启动后台”按钮用它）
  backendConnected(hello ?? {}, () => rpc.reconnectNow(), () => rpc.call('core.restart', {}));
  const reconnect = connectedOnce;
  connectedOnce = true;
  if (reconnect) {
    // Core 可能重启过：运行状态已丢失，场景和历史都按 Core 的为准
    A.viewport()?.stopPlay();
    addLocalLog('info', translate('已重新连接编辑器核心'));
  }
  await A.refreshAssets();
  await A.refreshFolders();
  await A.loadProject(reconnect);
  await A.refreshHistory();
  await A.refreshStatus();
  await onProjectOpened();
  await refreshScreens().catch(() => {});
  await syncScripts(false).catch((e) => addLocalLog('warn', translate('读取脚本失败：') + (e as Error).message));
  // 编辑器扩展（docs/05 第 8 节）
  await loadExtensions().catch((e) => addLocalLog('warn', translate('加载编辑器扩展失败：') + (e as Error).message));
  startGizmoLoop();
});
A.bindRpc(rpc);
installWorldSource(rpc);
installTwoD(rpc);
registerPlayDebugHandlers(rpc);
registerExtRpc();
registerPerfDriveHandlers(rpc);
rpc.onState((s) => set(s === 'open' ? { conn: s, disconnectedAt: null } : { conn: s, disconnectedAt: get().disconnectedAt ?? Date.now() }));
setLogSink((level, msg, source) => rpc.notify('runtime.log', { level, msg, source }));

rpc.onEvent((e) => {
  switch (e.type) {
    case 'core.exit': backendExiting(e.reason); break;
    case 'scene.changed':
      applySceneChanged(e as SceneChangedEvent);
      if (e.source === 'ai' || e.source === 'external') toast(e.label);
      break;
    case 'history.changed': void A.refreshHistory(); break;
    case 'scene.settings': { const s = get(); if (s.doc && e.scene === s.scene) set({ doc: { ...s.doc, settings: e.settings } }); break; }
    case 'assets.changed': {
      const guids = [...e.added, ...e.changed, ...e.removed] as string[];
      void A.refreshAssets().then(() => A.viewport()?.assetsChanged(guids));
      if (e.dirs || e.added.length || e.removed.length || e.changed.length) void A.refreshFolders();
      break;
    }
    case 'project.changed': void A.loadProject().then(() => onProjectOpened()); break;
    case 'problem':
    case 'problem.resolved': void A.refreshStatus(); break;
    case 'scripts.built':
      registerComponents(e.components as ComponentDef[]);
      if (A.viewport()?.play) void syncScripts(true);
      break;
    case 'editorExt.built': void loadExtensions(); break;
    case 'input.changed': A.viewport()?.play?.setInputConfig(e.input as InputConfig); break;
    case 'uidoc.changed': onUiDocChanged(e as { name?: string | null; doc?: UiDoc | null; source?: string; label?: string }); break;
    case 'log': addRemoteLog(e.entry as LogEntry); break;
    default: onWorldEvent(e as { type: string });
  }
});

// ---- Core → 编辑器页面的请求 ----
rpc.handle('ui.run', async (p: { action: 'start' | 'stop'; scene?: string; seed?: number; timeScale?: number; scripts?: ScriptBundle | null; input?: InputConfig; paused?: boolean; device?: string; orientation?: 'portrait' | 'landscape'; touch?: boolean }) => {
  const v = A.viewport();
  if (!v) throw new Error('视口还没有初始化');
  if (p.action === 'stop') { v.stopPlay(); return { running: false }; }
  // run_start 的 device / orientation / touch：先切设备预览再开始运行（docs/05 第 3.2 节）
  const dev = applyDeviceParams({ device: p.device, orientation: p.orientation, touch: p.touch });
  if (dev) await nextFrames(2);
  if (p.scene && p.scene !== get().scene) { await rpc.call('scene.setActive', { scene: p.scene }); await A.loadScene(p.scene); }
  if (p.scripts) registerComponents(p.scripts.components);
  // 游戏界面（ui/*.ui.json）：运行时装入，之后 uidoc.changed 热重载
  const ui = await rpc.call<{ docs: UiDoc[] }>('uiDoc.all').catch(() => ({ docs: [] as UiDoc[] }));
  if (uiModeActive()) setMode('scene');
  await v.startPlay(p.seed ?? 1, p.timeScale ?? 1, p.scripts ?? null, p.input, scriptEvents, { paused: p.paused === true, uiDocs: ui.docs });
  await nextFrames(3);
  return { running: true, paused: !!v.playRt?.paused, frame: v.play?.world?.time.fixedFrame ?? 0, ...(dev ? { device: dev } : {}) };
});

// run_input（docs/07 第 8.2 节）
rpc.handle('ui.input', async (p: InputRequest) => handleInputRequest(A.viewport()?.play, p, nextFrames, () => !!A.viewport()?.playRt?.paused));

rpc.handle('ui.eval', async (p: { expr: string }) => {
  const play = A.viewport()?.play;
  if (!play?.world) throw new Error('没有在运行');
  return play.evaluate(p.expr);
});

rpc.handle('ui.watches', async () => ({ ...(A.viewport()?.play?.world?.watches ?? {}) }));

rpc.handle('ui.screenshot', async (p: { maxSize?: number }) => {
  const v = A.viewport();
  if (!v?.renderer) throw new Error('视口还没有初始化');
  await nextFrames(2);
  return v.screenshot(p.maxSize ?? 1280);
});

rpc.handle('ui.state', async (p: { ids?: string[]; names?: string[]; components?: string[] }) => {
  const v = A.viewport();
  if (!v) throw new Error('视口还没有初始化');
  return v.snapshot(p ?? {});
});

rpc.handle('ui.view', async (p: { select?: string[]; focus?: string | string[]; camera?: 'topdown' | 'top' | 'front' | 'home'; screenshot?: boolean; maxSize?: number; ui?: Parameters<typeof uiView>[0]; device?: string; orientation?: 'portrait' | 'landscape'; mask?: boolean; touch?: boolean }) => {
  const v = A.viewport();
  if (!v?.renderer) throw new Error('视口还没有初始化');
  // 设备预览（editor_view 的 device / orientation / mask / touch）：编辑和运行中都生效，截图按设备比例
  if (applyDeviceParams({ device: p.device, orientation: p.orientation, mask: p.mask, touch: p.touch })) await nextFrames(3);
  // UI 编辑模式（editor_view 的 ui 参数）：切模式、开界面、预览分辨率，截图是界面画布
  if (p.ui) {
    const r = await uiView(p.ui);
    await nextFrames(4);
    if (r.mode === 'ui') return { ui: r, screenshot: p.screenshot ? uiScreenshot(p.maxSize ?? 1280) : undefined };
  } else if (uiModeActive() && (p.select || p.focus || p.camera)) setMode('scene');
  if (p.select) A.select(p.select);
  if (p.camera) v.setCameraPreset(p.camera);
  if (p.focus) v.focus(Array.isArray(p.focus) ? p.focus : [p.focus]);
  await nextFrames(2);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const camera = { position: v.camera.position.toArray().map(r2), target: v.cam.target.toArray().map(r2), flySpeed: r2(v.cam.speed) };
  const v2 = twoDDebug.state().enabled ? { view2d: { ...twoDDebug.view(), pixelsPerUnit: twoDDebug.state().ppu } } : {};
  return { selection: get().selection, camera, ...v2, device: deviceInfo(), screenshot: p.screenshot ? v.screenshot(p.maxSize ?? 1280) : undefined };
});

rpc.handle('ui.modelInfo', async (p: { guid: string }) => {
  const v = A.viewport();
  if (!v) throw new Error('视口还没有初始化');
  const t = await v.assets.model(p.guid);
  const defaults = A.assetOf(p.guid)?.meta.materials ?? {};
  return {
    triangles: t.triangles,
    size: t.bounds.size.map((n) => Math.round(n * 1000) / 1000),
    slots: t.slots.map((s) => ({
      key: s.key, name: s.name, meshes: s.meshes,
      defaultMaterial: defaults[s.key] ?? null,
      embedded: {
        baseColor: hex(s.material.color), roughness: s.material.roughness, metallic: s.material.metalness, transparent: s.material.transparent,
        textures: slotTextures(s.material).map((x) => ({ use: x.label, name: x.texture.name || '内嵌贴图', missing: x.missing })),
      },
    })),
  };
});

/**
 * 等若干帧再返回（截图、运行、视图请求要先让视口画出来）。
 * 预览面板/后台标签页会把 requestAnimationFrame 节流甚至完全暂停，纯 rAF 的实现会让
 * ui.run / ui.view 永远不 resolve，Core 侧 15 秒后报 EDITOR_UNAVAILABLE。
 * 加一个 watchdog：rAF 不推进时到点也返回，RPC 至少能响应（画面由 forceDraw 保证刷新）。
 */
function nextFrames(n: number, timeoutMs = 1200): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(timer); resolve(); };
    const timer = setTimeout(finish, timeoutMs);
    const step = () => (n-- <= 0 ? finish() : requestAnimationFrame(step));
    requestAnimationFrame(step);
  });
}

// ---- 页面错误也转发给 Core，方便 agent 排查 ----
window.addEventListener('error', (e) => addLocalLog('error', String(e.message) + ' @ ' + (e.filename ?? '') + ':' + (e.lineno ?? ''), 'editor'));
window.addEventListener('unhandledrejection', (e) => addLocalLog('error', String((e.reason as Error)?.stack ?? e.reason), 'editor'));

// 调试和自动化测试用：读取状态、把实体换算成屏幕坐标（不提供修改能力）
(window as unknown as { __aige: unknown }).__aige = {
  state: () => get(),
  ui: () => uiDebug(),
  /** 设备预览和触屏控件（测试用） */
  device: () => ({ ...deviceInfo(), stage: (() => { const r = A.viewport()?.container.getBoundingClientRect(); return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null; })(), canvas: (() => { const c = A.viewport()?.renderer?.domElement; return c ? [c.width, c.height] : null; })(), touch: A.viewport()?.playRt?.touch.state() ?? null, uiSafe: A.viewport()?.playRt?.ui.safeInsets() ?? null, uiTop: A.viewport()?.playRt?.ui.root.style.top ?? null, pixelRatio: A.viewport()?.renderer?.getPixelRatio() ?? null, input: A.viewport()?.play?.world?.input.values() ?? null }),
  /** 画质与渲染调度诊断：档位、软件渲染、阴影贴图边长、累计绘制帧数 */
  gfx: () => {
    const v = A.viewport();
    if (!v) return null;
    // MSAA 状态读 renderer.samples（three r187）：WebGL2 默认 framebuffer 的 getContextAttributes().antialias 恒为 false，会误判
    return { gfxMode: v.gfxMode, lowGfx: v.lowGfx, software: v.software, shadowMapSize: v.view.shadowMapSize, draws: v.draws, pixelRatio: v.renderer?.getPixelRatio() ?? null, msaaSamples: v.renderer?.samples ?? null, pipelineKey: v.pipelineKey, renderTimes: v.renderTimes.slice(-180) };
  },
  /** 阴影覆盖诊断：编辑器单张阴影相机范围 vs 当前视锥；运行时 CSM 档位（docs/04 第 7 节） */
  shadow: () => {
    const v = A.viewport();
    if (!v?.cam) return null;
    const cam = v.camera;
    const dist = cam.position.distanceTo(v.cam.target);
    const halfH = dist * Math.tan((cam.fov * Math.PI) / 360);
    type ShadowLight = {
      isDirectionalLight?: boolean; castShadow?: boolean;
      shadow?: { mapSize: { x: number }; bias: number; normalBias: number; camera: { left: number; right: number; top: number; bottom: number; near: number; far: number } };
      target: { position: { toArray(): number[] } };
    };
    const lights: ShadowLight[] = [];
    v.view.root.traverse((o) => {
      const l = o as unknown as ShadowLight;
      if (l.isDirectionalLight && l.castShadow) lights.push(l);
    });
    const light = lights[0];
    const sc = light?.shadow?.camera;
    const rt = v.playRt;
    return {
      camera: { position: cam.position.toArray(), target: v.cam.target.toArray(), fov: cam.fov, aspect: cam.aspect, dist },
      frustum: { halfHeight: halfH, halfWidth: halfH * cam.aspect },
      single: sc && light?.shadow ? {
        half: sc.right, near: sc.near, far: sc.far, mapSize: light.shadow.mapSize.x,
        texel: (2 * sc.right) / light.shadow.mapSize.x, bias: light.shadow.bias, normalBias: light.shadow.normalBias,
        center: light.target.position.toArray()
      } : null,
      editor: v.editorShadows?.info() ?? null,
      runtime: rt ? { tier: rt.tierInfo.tier, mode: rt.shadows?.mode ?? null, cascades: rt.shadows?.cascades ?? null, maxFar: rt.settings.shadow.maxFar, mapSize: rt.settings.shadow.mapSize } : null,
      // 运行时有自己的 SceneView / 主相机 / 阴影灯，和编辑视口分离；诊断要读这一套才看得到点「运行」后的真实覆盖
      runtimeView: rt ? (() => {
        const rlights: ShadowLight[] = [];
        rt.session.view.root.traverse((o) => {
          const l = o as unknown as ShadowLight;
          if (l.isDirectionalLight && l.castShadow) rlights.push(l);
        });
        const rl = rlights[0], rsc = rl?.shadow?.camera;
        const c = rt.session.view.mainCamera();
        const e = c?.matrixWorld?.elements;
        return {
          camera: e ? { position: [e[12], e[13], e[14]], direction: [-e[8], -e[9], -e[10]], fov: (c as unknown as { fov?: number }).fov ?? null } : null,
          single: rsc && rl?.shadow ? {
            half: rsc.right, near: rsc.near, far: rsc.far, mapSize: rl.shadow.mapSize.x,
            texel: (2 * rsc.right) / rl.shadow.mapSize.x, bias: rl.shadow.bias, normalBias: rl.shadow.normalBias,
            center: rl.target.position.toArray()
          } : null,
          csm: rt.shadows?.info() ?? null
        };
      })() : null
    };
  },
  world: worldDebug,
  twoD: twoDDebug,
  camera: () => { const v = A.viewport(); return v?.cam ? { position: v.camera.position.toArray(), target: v.cam.target.toArray(), speed: v.cam.speed, flying: v.cam.flying } : null; },
  /** 运行中 debug.line / debug.sphere 的数量 */
  debugDrawCount: () => A.viewport()?.play?.debugDraw.count ?? null,
  materialDoc: (guid: string) => A.viewport()?.assets.materials.get(guid)?.doc ?? null,
  nodeShown: (id: string) => { let o = (A.viewport()?.view.nodes.get(id)?.node ?? null) as { visible: boolean; parent: any } | null; if (!o) return null; for (; o; o = o.parent) if (!o.visible) return false; return true; },
  worldPos: (id: string) => { const n = A.viewport()?.view.nodes.get(id)?.node; if (!n) return null; n.updateWorldMatrix(true, false); return n.getWorldPosition(n.position.clone()).toArray().map((x) => Math.round(x * 1000) / 1000); },
  viewComponents: (id: string) => A.viewport()?.view.nodes.get(id)?.components ?? null,
  envRotation: () => A.viewport()?.view.scene.environmentRotation.toArray().slice(0, 3) ?? null,
  /** 当前环境贴图在某个方向上的颜色（线性），测试天光用 */
  envSample: (x: number, y: number, z: number) => {
    const t = A.viewport()?.view.scene.environment as { image?: { data: Float32Array; width: number; height: number } } | null;
    if (!t?.image?.data) return null;
    const { data, width: w, height: h } = t.image;
    const len = Math.hypot(x, y, z);
    const u = Math.atan2(z / len, x / len) / (2 * Math.PI) + 0.5, vv = Math.asin(y / len) / Math.PI + 0.5;
    const i = (Math.min(h - 1, Math.floor(vv * h)) * w + Math.min(w - 1, Math.floor(u * w))) * 4;
    return [data[i], data[i + 1], data[i + 2]].map((n) => Math.round(n! * 1000) / 1000);
  },
  screenOf: (id: string) => {
    const v = A.viewport();
    const n = v?.view.nodes.get(id)?.node;
    if (!v || !n) return null;
    const p = n.getWorldPosition(n.position.clone()).project(v.camera);
    const r = v.canvas.getBoundingClientRect();
    return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
  },
};

initTablesSync(rpc);
rpc.connect();
createRoot(document.getElementById('root')!).render(<App />);