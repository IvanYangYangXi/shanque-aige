import { translate, useText } from './i18n';
// 编辑器扩展的宿主（docs/05 第 8 节）：从 Core 取扩展 bundle（模块的 editor/ + 项目的 scripts/editor/）并执行，
// 把注册的检视器放进 Details、面板放进底部标签、手柄画进视口、工具和命令放进工具栏的“扩展 ▾”菜单。
// 扩展代码变化后 Core 广播 editorExt.built，这里先调用上一版的清理函数再执行新版本（热加载）。
import { useEffect, useRef } from 'react';
import { useToolbarMenu } from './toolbar-menu';
import * as THREE from 'three/webgpu';
import { create } from 'zustand';
import type { EntityData } from '@aige/core';
import * as sdk from '@aige/sdk';
import { createRegistry, setActiveSdk, type EditorContext, type EditorExtensionRegistry, type EntityView, type GizmoDraw, type Vec3 } from '@aige/editor-sdk';
import * as A from './actions';
import { addLocalLog, get, set as setMain, useStore } from './store';

interface ExtState { version: number; registry: EditorExtensionRegistry; activeTool: string | null; sources: string[]; errors: string[] }
const empty = () => createRegistry().registry;
export const useExt = create<ExtState>(() => ({ version: 0, registry: empty(), activeTool: null, sources: [], errors: [] }));

const DEG = 180 / Math.PI;
const tmpV = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const tmpE = new THREE.Euler();

function viewOf(id: string, name: string, tags: readonly string[], comps: Record<string, any>, node: THREE.Object3D | undefined): EntityView {
  let worldPos: Vec3 = (comps.Transform?.pos as Vec3) ?? [0, 0, 0];
  let worldYaw = (comps.Transform?.rot?.[1] as number) ?? 0;
  if (node) {
    node.updateWorldMatrix(true, false);
    node.getWorldPosition(tmpV); worldPos = [tmpV.x, tmpV.y, tmpV.z];
    node.getWorldQuaternion(tmpQ); tmpE.setFromQuaternion(tmpQ, 'YXZ'); worldYaw = tmpE.y * DEG;
  }
  return { id, name, tags, components: comps, worldPos, worldYaw };
}

function editEntities(): EntityView[] {
  const vp = A.viewport();
  return (get().doc?.entities ?? []).map((e: EntityData) => viewOf(e.id, e.name, e.tags ?? [], e.components as Record<string, any>, vp?.view.nodes.get(e.id)?.node));
}

function playEntities(): EntityView[] | null {
  const vp = A.viewport();
  const play = vp?.play as unknown as { world: { entities: Map<string, { id: string; name: string; tags: string[]; components: Map<string, unknown> }> } | null; view: { nodes: Map<string, { node: THREE.Object3D }> } } | null | undefined;
  const w = play?.world;
  if (!w) return null;
  return [...w.entities.values()].map((r) => viewOf(r.id, r.name, r.tags, Object.fromEntries(r.components) as Record<string, any>, play!.view.nodes.get(r.id)?.node));
}

export function editorContext(): EditorContext {
  return {
    scene: () => ({ path: get().scene ?? '', entities: editEntities() }),
    runtimeEntities: playEntities,
    running: () => !!A.viewport()?.play,
    selection: () => [...get().selection],
    select: (ids) => A.select(ids),
    focus: (ids) => A.viewport()?.focus(ids),
    edit: (label, ops) => A.edit(label, ops as never),
    tables: {
      rows: async (t) => ((await A.getRpc().call<{ rows: Record<string, any>[] }>('table.query', { table: t, limit: 500 })).rows ?? []),
      get: async (t, id) => ((await A.getRpc().call<{ rows: Record<string, any>[] }>('table.query', { table: t, ids: [id] })).rows ?? [])[0] ?? null,
    },
    openScene: async (p) => { await A.getRpc().call('scene.setActive', { scene: p }); await A.loadScene(p); },
    log: (msg, level = 'info') => addLocalLog(level, msg, 'editor'),
    call: (m, p) => A.getRpc().call(m, p),
    project: () => { const p = get().project; return p ? { name: p.name, root: p.root } : null; },
  };
}

// ---------------- 加载与热加载 ----------------
let loading: Promise<void> | null = null;
export function loadExtensions(): Promise<void> {
  const run = async () => {
    const r = await A.getRpc().call<{ id: number; code: string; sources: string[]; status: string; diagnostics: { file: string; line: number; message: string }[] }>('editorExt.bundle');
    const errors = r.diagnostics.map((d) => d.file + ':' + d.line + ' ' + d.message);
    let current = '';
    const { registry, sdk: esdk } = createRegistry(() => current || 'extension');
    if (r.code) {
      setActiveSdk(esdk);
      try {
        current = r.sources.join(', ');
        // eslint-disable-next-line no-new-func
        new Function('__aige_editor_sdk', '__aige_sdk', r.code + '\n//# sourceURL=aige-editor-ext/build-' + r.id + '.js')(esdk, sdk);
      } catch (e) {
        errors.push(translate('执行出错：') + ((e as Error).stack ?? e));
        addLocalLog('error', translate('编辑器扩展执行出错：') + ((e as Error).message ?? e), 'editor');
      } finally { setActiveSdk(null); }
    }
    const tool = useExt.getState().activeTool;
    useExt.setState({ version: useExt.getState().version + 1, registry, sources: r.sources, errors, activeTool: tool && registry.tools.has(tool) ? tool : null });
  };
  loading = (loading ?? Promise.resolve()).then(run, run);
  return loading;
}

/** Core → 页面：列出已注册的扩展 / 执行命令 */
export function registerExtRpc(): void {
  const rpc = A.getRpc();
  rpc.handle('ui.extList', async () => {
    await loading;
    const r = useExt.getState().registry;
    const list = <T extends { source: string }>(m: Map<string, T>, key: (v: T) => string) => [...m.values()].map((v) => ({ id: key(v), source: v.source }));
    return {
      inspectors: list(r.inspectors, (v) => v.component), panels: list(r.panels, (v) => v.id), gizmos: list(r.gizmos, (v) => v.id),
      tools: list(r.tools, (v) => v.id), commands: [...r.commands.values()].map((c) => ({ id: c.id, label: c.label, menu: c.menu ?? null, description: c.description ?? '', source: c.source })),
      importers: list(r.importers, (v) => v.id), errors: useExt.getState().errors, sources: useExt.getState().sources,
    };
  });
  // 资产 Inbox 流水线认不出类型的文件（docs/06 第 3 节）：交给扩展名匹配的导入器（registerImporter）
  rpc.handle('ui.extImport', async (p: { file: string; ext: string; text: string }) => {
    await loading;
    const ext = String(p.ext ?? '').toLowerCase();
    const imp = [...useExt.getState().registry.importers.values()].find((d) => (d.extensions ?? []).some((e) => e.toLowerCase() === ext || '.' + e.toLowerCase().replace(/^\./, '') === ext));
    if (!imp) return { handled: false };
    try {
      const result = await imp.import(p.text, { ...editorContext(), file: p.file });
      addLocalLog('info', translate('扩展导入器') + ' ' + imp.id + ' ' + translate('已处理') + ' ' + p.file, 'editor');
      return { handled: true, importer: imp.id, result: result === undefined ? null : JSON.parse(JSON.stringify(result)) };
    } catch (e) {
      return { handled: true, importer: imp.id, error: (e as Error).message ?? String(e) };
    }
  });
  rpc.handle('ui.extCommand', async (p: { id: string; args?: Record<string, unknown> }) => {
    await loading;
    const cmd = useExt.getState().registry.commands.get(p.id);
    if (!cmd) return { ok: false, commands: [...useExt.getState().registry.commands.keys()] };
    try { return { ok: true, result: await cmd.run(editorContext(), p.args ?? {}) }; } catch (e) { return { ok: false, error: (e as Error).message ?? String(e) }; }
  });
}

// ---------------- 视口手柄 ----------------
class GizmoLayer implements GizmoDraw {
  pos: number[] = [];
  col: number[] = [];
  private c = new THREE.Color();
  private seg(a: Vec3, b: Vec3, color: string) {
    this.c.set(color);
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    this.col.push(this.c.r, this.c.g, this.c.b, this.c.r, this.c.g, this.c.b);
  }
  line(a: Vec3, b: Vec3, color = '#ffd166') { this.seg(a, b, color); }
  circle(c: Vec3, r: number, color = '#ffd166', n = 32) { this.arc(c, r, 0, 360, color, n); }
  arc(c: Vec3, r: number, yawDeg: number, angleDeg: number, color = '#ffd166', n = 32) {
    const a0 = (yawDeg - angleDeg / 2) / DEG, a1 = (yawDeg + angleDeg / 2) / DEG;
    const p = (a: number): Vec3 => [c[0] - Math.sin(a) * r, c[1], c[2] - Math.cos(a) * r];
    for (let i = 0; i < n; i++) this.seg(p(a0 + ((a1 - a0) * i) / n), p(a0 + ((a1 - a0) * (i + 1)) / n), color);
    if (angleDeg < 360) { this.seg(c, p(a0), color); this.seg(c, p(a1), color); }
  }
  arrow(from: Vec3, yawDeg: number, len: number, color = '#ffd166') {
    const a = yawDeg / DEG;
    const to: Vec3 = [from[0] - Math.sin(a) * len, from[1], from[2] - Math.cos(a) * len];
    this.seg(from, to, color);
    const h = Math.min(0.6, len * 0.3);
    for (const s of [-1, 1]) { const b = a + s * 2.6; this.seg(to, [to[0] - Math.sin(b) * h, to[1], to[2] - Math.cos(b) * h], color); }
  }
  box(c: Vec3, size: Vec3, color = '#ffd166', yawDeg = 0) {
    const a = yawDeg / DEG, cs = Math.cos(a), sn = Math.sin(a);
    const hx = size[0] / 2, hy = size[1] / 2, hz = size[2] / 2;
    const P = (x: number, y: number, z: number): Vec3 => [c[0] + x * cs + z * sn, c[1] + y, c[2] - x * sn + z * cs];
    const k = [P(-hx, -hy, -hz), P(hx, -hy, -hz), P(hx, -hy, hz), P(-hx, -hy, hz), P(-hx, hy, -hz), P(hx, hy, -hz), P(hx, hy, hz), P(-hx, hy, hz)];
    for (const [i, j] of [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]] as const) this.seg(k[i]!, k[j]!, color);
  }
}

let gizmoObj: THREE.LineSegments | null = null;
function drawGizmos(): void {
  const vp = A.viewport();
  const reg = useExt.getState().registry;
  const play = vp?.play as unknown as { view: { scene: THREE.Scene } } | null | undefined;
  const scene: THREE.Scene | undefined = play ? play.view.scene : vp?.view.scene;
  if (gizmoObj && gizmoObj.parent !== scene) gizmoObj.removeFromParent();
  if (!vp || !scene || !reg.gizmos.size || get().gameView) { if (gizmoObj) gizmoObj.visible = false; return; }
  const layer = new GizmoLayer();
  const ctx = editorContext();
  const ents = play ? playEntities() ?? [] : editEntities();
  const sel = new Set(get().selection);
  for (const g of reg.gizmos.values()) {
    if ((g.when === 'edit' && play) || (g.when === 'play' && !play)) continue;
    for (const e of ents) {
      if (!(g.component in e.components) || (g.selectedOnly && !sel.has(e.id))) continue;
      try { g.draw(layer, e, ctx); } catch (err) { addLocalLog('error', translate('手柄') + ' ' + g.id + ' ' + translate('出错：') + (err as Error).message, 'editor'); reg.gizmos.delete(g.id); break; }
    }
  }
  if (!gizmoObj) {
    gizmoObj = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true }));
    gizmoObj.renderOrder = 999; gizmoObj.frustumCulled = false; gizmoObj.userData.editorOnly = true;
  }
  if (gizmoObj.parent !== scene) scene.add(gizmoObj);
  const geo = gizmoObj.geometry;
  geo.setAttribute('position', new THREE.Float32BufferAttribute(layer.pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(layer.col, 3));
  geo.computeBoundingSphere();
  gizmoObj.visible = layer.pos.length > 0;
}

let gizmoTimer = 0;
export function startGizmoLoop(): void {
  if (gizmoTimer) return;
  // 每秒 15 次足够（运行中显示 AI 状态、受击框）；不挂在渲染循环里，避免改动视口代码
  gizmoTimer = window.setInterval(() => { try { drawGizmos(); } catch { /* 视口还没准备好 */ } }, 66);
}

/** 视口工具：选中扩展工具时，左键点击交给工具（不改变选择） */
let toolBound: HTMLCanvasElement | null = null;
export function bindToolClicks(): void {
  const vp = A.viewport();
  if (!vp || toolBound === vp.canvas) return;
  toolBound = vp.canvas;
  let down: { x: number; y: number } | null = null;
  vp.canvas.addEventListener('pointerdown', (e) => { down = useExt.getState().activeTool && e.button === 0 ? { x: e.clientX, y: e.clientY } : null; }, true);
  vp.canvas.addEventListener('pointerup', (e) => {
    const id = useExt.getState().activeTool;
    if (!id || !down || e.button !== 0) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved > 4) return;
    const tool = useExt.getState().registry.tools.get(id);
    if (!tool) return;
    e.stopImmediatePropagation();
    const v = A.viewport()!;
    void Promise.resolve(tool.onClick({ ...editorContext(), point: v.dropPoint(e.clientX, e.clientY), hit: v.entityAt(e.clientX, e.clientY) })).catch((err) => addLocalLog('error', translate('工具') + ' ' + tool.label + ' ' + translate('出错：') + (err as Error).message, 'editor'));
  }, true);
}

// ---------------- React 部件 ----------------
/** 把扩展的 render(host, ctx) 挂到一个 div 上；依赖变化时先清理再重画 */
function Host({ render, deps }: { render: (host: HTMLElement) => void | (() => void); deps: unknown[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.innerHTML = '';
    let dispose: void | (() => void);
    try { dispose = render(el); } catch (e) { el.textContent = translate('扩展出错：') + ((e as Error).message ?? e); }
    return () => { try { if (typeof dispose === 'function') dispose(); } catch { /* 忽略 */ } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return <div ref={ref} className="ext-host" />;
}

/** Details 里某个组件的自定义检视器；返回 null 表示没有注册 */
export function ExtInspector({ entity, name, data }: { entity: EntityData; name: string; data: Record<string, unknown> }) {
  const tx = useText();
  const version = useExt((s) => s.version);
  const ins = useExt((s) => s.registry.inspectors.get(name));
  if (!ins) return null;
  const view = viewOf(entity.id, entity.name, entity.tags ?? [], entity.components as Record<string, any>, A.viewport()?.view.nodes.get(entity.id)?.node);
  return (
    <div className="ext-inspector" title={tx('扩展检视器 ·') + ' ' + ins.source}>
      {ins.title && <div className="muted">{ins.title}</div>}
      <Host deps={[version, entity.id, JSON.stringify(data)]} render={(host) => ins.render(host, { ...editorContext(), entity: view, value: data, set: async (f, v) => { await A.setPath(entity.id, 'components.' + name + '.' + f, v); } })} />
    </div>
  );
}
export const inspectorReplaces = (name: string) => useExt.getState().registry.inspectors.get(name)?.mode === 'replace';

/** 底部标签里扩展面板的按钮 */
export function ExtPanelTabs() {
  const tx = useText();
  const panels = useExt((s) => s.registry.panels);
  const tab = useStore((s) => s.bottomTab) as string;
  return <>{[...panels.values()].map((p) => <button key={p.id} className={tab === 'ext:' + p.id ? 'on' : ''} title={tx('扩展面板 ·') + ' ' + p.source} onClick={() => setMain({ bottomTab: ('ext:' + p.id) as never })}>{p.title}</button>)}</>;
}

export function ExtPanelBody({ tab }: { tab: string }) {
  const tx = useText();
  const version = useExt((s) => s.version);
  const p = useExt((s) => s.registry.panels.get(tab.slice(4)));
  if (!p) return <div className="empty">{tx('扩展面板已移除')}</div>;
  return <div className="panel ext-panel"><Host deps={[version, p.id]} render={(host) => p.render(host, editorContext())} /></div>;
}

/** 工具栏的“扩展 ▾”菜单：视口工具 + 菜单命令 */
export function ExtMenu() {
  const tx = useText();
  const reg = useExt((s) => s.registry);
  const active = useExt((s) => s.activeTool);
  const errors = useExt((s) => s.errors);
  const {open, setOpen, ref} = useToolbarMenu();
  useEffect(() => { bindToolClicks(); });
  const tools = [...reg.tools.values()];
  const cmds = [...reg.commands.values()].filter((c) => c.menu);
  if (!tools.length && !cmds.length && !errors.length) return null;
  const groups = new Map<string, typeof cmds>();
  for (const c of cmds) groups.set(c.menu!, [...(groups.get(c.menu!) ?? []), c]);
  const activeLabel = active ? reg.tools.get(active)?.label : null;
  return (
    <div ref={ref} className="group menu-wrap">
      <button className={active ? 'on' : ''} aria-expanded={open} onClick={() => setOpen(!open)} title={tx('玩法模块和项目脚本注册的编辑器扩展')}>{activeLabel ? tx('工具：') + activeLabel : tx('扩展 ▾')}{errors.length ? ' ⚠' : ''}</button>
      {open && <div className="menu">
        {tools.length > 0 && <div className="muted item">{tx('视口工具（左键点击视口）')}</div>}
        {tools.map((t) => <div key={t.id} className="item" title={t.hint} onClick={() => { setOpen(false); useExt.setState({ activeTool: active === t.id ? null : t.id }); }}>{active === t.id ? '✓ ' : ''}{t.label}</div>)}
        {active && <div className="item" onClick={() => { setOpen(false); useExt.setState({ activeTool: null }); }}>{tx('退出工具')}</div>}
        {[...groups].map(([g, list]) => <div key={g}><div className="muted item">{g}</div>
          {list.map((c) => <div key={c.id} className="item" title={c.description} onClick={() => { setOpen(false); void Promise.resolve(c.run(editorContext(), {})).catch((e) => addLocalLog('error', tx('命令') + ' ' + c.label + ' ' + tx('出错：') + (e as Error).message, 'editor')); }}>{c.label}</div>)}</div>)}
        {errors.map((e, i) => <div key={i} className="item muted" title={e}>⚠ {e.slice(0, 80)}</div>)}
      </div>}
    </div>
  );
}