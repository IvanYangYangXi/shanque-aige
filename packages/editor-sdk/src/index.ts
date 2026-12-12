// @aige/editor-sdk：编辑器扩展 API（docs/05 第 8 节）。
// 玩法模块的 editor/index.ts 和项目的 scripts/editor/**/*.ts 在编辑器页面里执行，用这些函数注册：
//   registerInspector（自定义组件检视器）、registerPanel（底部停靠面板）、registerGizmo（按组件画视口手柄）、
//   registerTool（视口点击工具）、registerCommand / registerMenu（菜单命令，MCP 的 editor_command 也能调用）、registerImporter（导入器登记）。
// 扩展代码里可以用 DOM（只在编辑器页面里运行），不能直接改项目文件：修改一律通过 ctx.edit（scene_edit 同一套操作，进撤销历史）。
// 编辑器热加载：扩展代码变化后，编辑器先调用上一版注册返回的清理函数，再执行新版本。

export type Vec3 = [number, number, number];

/** 实体的只读视图（编辑模式来自场景数据；运行中来自运行世界） */
export interface EntityView {
  id: string;
  name: string;
  tags: readonly string[];
  /** 组件数据（只读副本） */
  components: Record<string, any>;
  /** 世界坐标位置（编辑模式按父子层级算出） */
  worldPos: Vec3;
  /** 绕 Y 轴的世界朝向（度） */
  worldYaw: number;
}

export interface EditorContext {
  /** 当前场景路径和实体（编辑模式） */
  scene(): { path: string; entities: EntityView[] };
  /** 运行中返回运行世界的实体；没有运行时返回 null */
  runtimeEntities(): EntityView[] | null;
  running(): boolean;
  selection(): string[];
  select(ids: string[]): void;
  /** 聚焦视口到这些实体 */
  focus(ids: string[]): void;
  /** 批量编辑场景（格式同 MCP scene_edit 的 ops），一次调用一个可撤销事务 */
  edit(label: string, ops: Record<string, unknown>[]): Promise<{ txn: string | null; refs: Record<string, string> } | null>;
  /** 读配表（编辑器里当前的数据） */
  tables: { rows(table: string): Promise<Record<string, any>[]>; get(table: string, id: string): Promise<Record<string, any> | null> };
  /** 切换编辑器的当前场景 */
  openScene(path: string): Promise<void>;
  /** 写一条编辑器日志 */
  log(msg: string, level?: 'info' | 'warn' | 'error'): void;
  /** 直接调用 Core 的方法（高级用法） */
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
  /** 项目设置 project.json */
  project(): { name: string; root: string } | null;
}

export type Dispose = () => void;

export interface InspectorContext extends EditorContext {
  entity: EntityView;
  /** 组件数据 */
  value: Record<string, any>;
  /** 修改组件的一个字段（进撤销历史） */
  set(field: string, value: unknown): Promise<void>;
}

export interface InspectorDef {
  /** 组件名 */
  component: string;
  title?: string;
  /** replace：替换默认生成的控件；append（默认）：画在默认控件下面 */
  mode?: 'replace' | 'append';
  render(host: HTMLElement, ctx: InspectorContext): void | Dispose;
}

export interface PanelDef {
  id: string;
  title: string;
  render(host: HTMLElement, ctx: EditorContext): void | Dispose;
}

/** 视口里的线框绘制（每帧重画；坐标是世界坐标） */
export interface GizmoDraw {
  line(a: Vec3, b: Vec3, color?: string): void;
  circle(center: Vec3, radius: number, color?: string, segments?: number): void;
  /** 从 from 出发，沿 XZ 平面的朝向 yawDeg（0 = -Z）画箭头 */
  arrow(from: Vec3, yawDeg: number, length: number, color?: string): void;
  box(center: Vec3, size: Vec3, color?: string, yawDeg?: number): void;
  /** 扇形（攻击范围）：圆心、半径、朝向和张角（度） */
  arc(center: Vec3, radius: number, yawDeg: number, angleDeg: number, color?: string): void;
}

export interface GizmoDef {
  id: string;
  /** 只给带这个组件的实体画 */
  component: string;
  /** edit：只在编辑模式；play：只在运行中；both（默认） */
  when?: 'edit' | 'play' | 'both';
  /** 只画选中的实体（默认 false：全部画） */
  selectedOnly?: boolean;
  draw(g: GizmoDraw, e: EntityView, ctx: EditorContext): void;
}

export interface ToolContext extends EditorContext {
  /** 视口里点击处的世界坐标（射线和地面或物体的交点） */
  point: Vec3;
  /** 点到的实体；点在空白地面时为 null */
  hit: string | null;
}

export interface ToolDef {
  id: string;
  label: string;
  hint?: string;
  /** 选中工具后在视口里左键点击时调用 */
  onClick(ctx: ToolContext): void | Promise<void>;
}

export interface CommandDef {
  id: string;
  label: string;
  /** 出现在工具栏“扩展 ▾”菜单的哪个分组；不写时只能用 MCP 的 editor_command 调用 */
  menu?: string;
  description?: string;
  run(ctx: EditorContext, args?: Record<string, unknown>): unknown | Promise<unknown>;
}

export interface ImporterDef {
  id: string;
  label: string;
  /** 小写扩展名，例如 ['.csv'] */
  extensions: string[];
  /** 读入文件文本，返回要做的场景编辑或要写的配表（Core 侧的导入流水线接入前，只能从命令里手动调用） */
  import(text: string, ctx: EditorContext & { file: string }): unknown | Promise<unknown>;
}

export interface EditorExtensionRegistry {
  inspectors: Map<string, InspectorDef & { source: string }>;
  panels: Map<string, PanelDef & { source: string }>;
  gizmos: Map<string, GizmoDef & { source: string }>;
  tools: Map<string, ToolDef & { source: string }>;
  commands: Map<string, CommandDef & { source: string }>;
  importers: Map<string, ImporterDef & { source: string }>;
}

/** 编辑器页面在执行扩展 bundle 时提供的实现 */
export interface EditorSdk {
  registerInspector(def: InspectorDef): void;
  registerPanel(def: PanelDef): void;
  registerGizmo(def: GizmoDef): void;
  registerTool(def: ToolDef): void;
  registerCommand(def: CommandDef): void;
  registerMenu(def: CommandDef & { menu: string }): void;
  registerImporter(def: ImporterDef): void;
}

// 扩展代码 import { registerPanel } from '@aige/editor-sdk' 时，构建把它换成编辑器页面提供的对象；
// 下面的实现只在单元测试或编辑器页面内部使用（createRegistry）。
let active: EditorSdk | null = null;
const need = (): EditorSdk => {
  if (!active) throw new Error('@aige/editor-sdk 只能在编辑器页面里使用（模块的 editor/ 目录或项目的 scripts/editor/）');
  return active;
};
export const registerInspector = (d: InspectorDef) => need().registerInspector(d);
export const registerPanel = (d: PanelDef) => need().registerPanel(d);
export const registerGizmo = (d: GizmoDef) => need().registerGizmo(d);
export const registerTool = (d: ToolDef) => need().registerTool(d);
export const registerCommand = (d: CommandDef) => need().registerCommand(d);
export const registerMenu = (d: CommandDef & { menu: string }) => need().registerMenu(d);
export const registerImporter = (d: ImporterDef) => need().registerImporter(d);

/** 新建一份注册表和对应的 SDK 对象（编辑器页面每次热加载扩展时新建一份） */
export function createRegistry(source: () => string = () => 'extension'): { registry: EditorExtensionRegistry; sdk: EditorSdk } {
  const registry: EditorExtensionRegistry = { inspectors: new Map(), panels: new Map(), gizmos: new Map(), tools: new Map(), commands: new Map(), importers: new Map() };
  const check = (kind: string, d: { id?: string; component?: string }, key: string | undefined) => {
    if (!key) throw new Error(kind + ' 缺少 ' + (kind === 'registerInspector' ? 'component' : 'id'));
  };
  const sdk: EditorSdk = {
    registerInspector: (d) => { check('registerInspector', d, d?.component); registry.inspectors.set(d.component, { ...d, source: source() }); },
    registerPanel: (d) => { check('registerPanel', d, d?.id); registry.panels.set(d.id, { ...d, source: source() }); },
    registerGizmo: (d) => { check('registerGizmo', d, d?.id); registry.gizmos.set(d.id, { ...d, source: source() }); },
    registerTool: (d) => { check('registerTool', d, d?.id); registry.tools.set(d.id, { ...d, source: source() }); },
    registerCommand: (d) => { check('registerCommand', d, d?.id); registry.commands.set(d.id, { ...d, source: source() }); },
    registerMenu: (d) => { check('registerMenu', d, d?.id); registry.commands.set(d.id, { ...d, source: source() }); },
    registerImporter: (d) => { check('registerImporter', d, d?.id); registry.importers.set(d.id, { ...d, source: source() }); },
  };
  return { registry, sdk };
}

/** 编辑器页面执行扩展 bundle 前后调用（让从源码直接 import 的扩展也能注册） */
export function setActiveSdk(sdk: EditorSdk | null): void { active = sdk; }

/** 两个 XZ 方向之间的辅助：朝向（度，0 = -Z，顺时针为正）→ 单位向量 */
export function yawDir(yawDeg: number): [number, number] {
  const r = (yawDeg * Math.PI) / 180;
  return [-Math.sin(r), -Math.cos(r)];
}
