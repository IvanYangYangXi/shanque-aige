import { create } from 'zustand';
import type { AssetMeta, AssetType, EntityData, SceneDoc } from '@aige/core';
import type { ConnState } from './rpc';

export type Tool = 'select' | 'move' | 'rotate' | 'scale';

export interface TxnSummary { id: string; label: string; source: 'ai' | 'user' | 'external'; scene: string; at: string; count: number; undone: boolean }
export interface LogEntry { seq: number; level: 'log' | 'info' | 'warn' | 'error'; msg: string; at: string; source: string; file?: string; line?: number; col?: number; system?: string; count?: number }
export interface Problem { kind: string; file: string; message: string; at: string }
export interface ProjectInfo { name: string; displayName: string; root: string; startScene: string; activeScene: string; scenes: string[]; url: string; engineVersion: string; orientation?: 'landscape' | 'portrait' | 'any' }

export interface AssetRecord {
  guid: string; type: AssetType; path: string; name: string; size: number; version: string; meta: AssetMeta;
  preview?: { baseColor: string; metallic: number; roughness: number };
  problems?: string[];
  /** 处理后的产物（优化 glb、LOD、KTX2） */
  artifacts?: import('@aige/core').AssetArtifacts;
}

/** 环境遮蔽：编辑视口后处理可选方案（GTAO 优先，SSAO 为低成本同族；接触阴影是独立开关，可叠加） */
export type AoMode = 'off' | 'gtao-half' | 'gtao-full' | 'ssao';
/** 抗锯齿：msaa 是渲染器自带的 4×（画质档位不变），fxaa/smaa 为后处理，traa 为时域累积 */
export type AaMode = 'msaa' | 'fxaa' | 'smaa' | 'traa';
export type BloomMode = 'off' | 'low' | 'mid' | 'high';

/**
 * 视口设置。三层职责：画质档位（gfx-mode.ts）由用户选、级数与贴图等后端适配由引擎按渲染器定、
 * 这里的显式渲染参数由用户在「视口 ▾ → 渲染设置」里调，三者互不覆盖。
 */
export interface ViewSettings {
  outline: boolean; grid: boolean; icons: boolean;
  ao: AoMode; aa: AaMode; bloom: BloomMode;
  /** 接触阴影：逐灯检测近距离遮挡，可与 AO 同开 */
  contact: boolean;
  /** GTAO 空间降噪（DenoiseNode，去掉原始 horizon 采样的噪点；软件渲染下开销明显，可关） */
  aoDenoise: boolean;
  /** 静止也逐帧渲染（时域 AA 开启时自动强制生效，保证动画 / 特效 / 历史帧不冻结） */
  continuous: boolean;
  /** SSAO 的世界空间采样半径（米） */
  aoRadius: number;
}

export type MenuItem = { label: string; onClick: () => void; danger?: boolean; disabled?: boolean; hint?: string } | 'sep';

export interface DialogRequest {
  title: string;
  message?: string;
  /** 列表形式的细节（例如会失效的引用） */
  details?: string[];
  /** 有值时显示输入框 */
  input?: string;
  okLabel?: string;
  danger?: boolean;
  resolve: (v: string | null) => void;
}

export interface ViewerRequest {
  title: string;
  /** 返回要查看的图像（画到 canvas 上） */
  load: () => Promise<CanvasImageSource & { width: number; height: number }>;
  note?: string;
}

const loadViewSettings = (): ViewSettings => {
  const def: ViewSettings = {
    outline: localStorage.getItem('aige.showOutline') !== '0', grid: true, icons: true,
    ao: 'off', aa: 'msaa', bloom: 'off', contact: true, aoDenoise: true, continuous: false, aoRadius: 0.5
  };
  try { return { ...def, ...JSON.parse(localStorage.getItem('aige.viewSettings') ?? '{}') }; } catch { return def; }
};

export interface SceneChangedEvent {
  type: 'scene.changed';
  scene: string;
  txn: string | null;
  source: string;
  label: string;
  entities: { id: string; entity: EntityData | null; index: number }[];
}

interface State {
  sequenceFields?:{
    id:string;
    values:Record<string,unknown>;
    write:(path:string,value:unknown)=>void;
  };
  conn: ConnState;
  /** 从什么时候开始连不上 Core；连上时为 null */
  disconnectedAt: number | null;
  project: ProjectInfo | null;
  scene: string | null;
  doc: SceneDoc | null;
  selection: string[];
  tool: Tool;
  space: 'world' | 'local';
  history: TxnSummary[];
  logs: LogEntry[];
  problems: Problem[];
  playing: boolean;
  /** camSpeed：编辑器相机飞行速度（m/s），视口初始化后按 localStorage 的 aige.flySpeed 覆盖 */
  stats: { backend: string; gpu: string; fps: number; camSpeed: number; software?: boolean; lowGfx?: boolean; gfxMode?: 'normal' | 'low' };
  toast: { text: string; at: number } | null;
  narrowTab: 'animation' | 'hierarchy' | 'details' | 'assets' | 'asset' | 'history' | 'logs';
  bottomTab: 'animation' | 'assets' | 'history' | 'logs' | 'problems' | 'tables' | 'workflow' | `ext:${string}`;
  /** 资产库（Core 的索引） */
  assets: AssetRecord[];
  /** 资源浏览器里选中的资产（和场景实例选择互不影响） */
  assetSel: string | null;
  /** 右侧面板：Details 只显示场景实例，资源属性只显示资产 */
  rightTab: 'details' | 'asset';
  /** 视口设置（记在本地） */
  viewSettings: ViewSettings;
  /** 游戏视图（G）：隐藏网格、编辑器图标、变换手柄和选中描边，看最终画面 */
  pilotId: string | null;
  pilotLocked: boolean;
  gameView: boolean;
  /** 贴图查看器 */
  viewer: ViewerRequest | null;
  /** 资源浏览器当前打开的文件夹 */
  assetDir: string;
  /** 资源文件夹列表 */
  folders: { path: string; assets: number }[];
  /** 右键菜单 */
  ctxMenu: { x: number; y: number; items: MenuItem[] } | null;
  /** 确认或输入对话框 */
  dialog: DialogRequest | null;
  /** 大纲里正在行内重命名的实体 */
  renaming: string | null;
  /** 正在上传导入的文件数 */
  importing: number;
  /** 项目组件（脚本）定义变了就加 1，Details 面板据此刷新 */
  componentsVersion: number;
  /** 运行中 debug.watch 的值（监视栏） */
  watches: Record<string, unknown>;
}

export const useStore = create<State>(() => ({
  conn: 'connecting',
  disconnectedAt: null,
  project: null,
  scene: null,
  doc: null,
  selection: [],
  tool: 'move',
  space: 'world',
  history: [],
  logs: [],
  problems: [],
  playing: false,
  stats: { backend: '…', gpu: '', fps: 0, camSpeed: 6 },
  toast: null,
  narrowTab: 'hierarchy',
  bottomTab: 'assets',
  assets: [],
  assetSel: null,
  rightTab: 'details',
  viewSettings: loadViewSettings(),
  pilotId: null, pilotLocked: false,
  gameView: false,
  viewer: null,
  assetDir: localStorage.getItem('aige.assetDir') ?? 'assets',
  folders: [],
  ctxMenu: null,
  dialog: null,
  renaming: null,
  importing: 0,
  componentsVersion: 0,
  watches: {},
}));

export const set = useStore.setState;
export const get = useStore.getState;

export function toast(text: string) {
  set({ toast: { text, at: Date.now() } });
}

let logSeq = 0;
let logSink: ((level: LogEntry['level'], msg: string, source: string) => void) | null = null;
export function setLogSink(fn: typeof logSink) { logSink = fn; }

/** Core 推来的日志（脚本、构建），只显示，不再转发 */
export function addRemoteLog(e: LogEntry) {
  const logs = get().logs.concat({ ...e, seq: --logSeq });
  set({ logs: logs.slice(-500) });
}

/** 记一条日志：显示在日志面板，同时转发给 Core（agent 可通过 run_observe 读取）。 */
export function addLocalLog(level: LogEntry['level'], msg: string, source = 'editor') {
  const logs = get().logs.concat({ seq: --logSeq, level, msg, at: new Date().toISOString(), source });
  set({ logs: logs.slice(-500) });
  logSink?.(level, msg, source);
}

/** 把 Core 的 scene.changed 事件增量应用到本地场景数据（不可变更新）。 */
export function applySceneChanged(e: SceneChangedEvent) {
  const { doc, scene, selection } = get();
  if (!doc || e.scene !== scene) return;
  const entities = doc.entities.slice();
  const removed = new Set<string>();
  for (const c of e.entities) {
    const i = entities.findIndex((x) => x.id === c.id);
    if (!c.entity) { if (i >= 0) entities.splice(i, 1); removed.add(c.id); }
    else if (i >= 0) entities[i] = c.entity;
    else entities.splice(c.index >= 0 ? Math.min(c.index, entities.length) : entities.length, 0, c.entity);
  }
  set({ doc: { ...doc, entities }, selection: removed.size ? selection.filter((id) => !removed.has(id)) : selection });
}