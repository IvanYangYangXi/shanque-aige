// 游戏界面文件（ui/<名字>.ui.json，format "aige.ui/1"，docs/03 第 4.8 节）：格式、Schema、校验、布局计算、数据绑定、批量编辑。
// 纯逻辑（不依赖 DOM），Core（校验、ui_edit）、运行时（渲染、绑定）、编辑器（画布、属性面板）共用。
import { validMotion, type Motion } from './motion';
import type { Issue, Vec2 } from './schema';
import { deepClone } from './json';

export const UI_FORMAT = 'aige.ui/1';
export const UI_DIR = 'ui';
export const UI_EXT = '.ui.json';
/** 按钮、动作栏、选择卡片、对话框被点击时发给脚本的事件（events.read('aige.ui.click')） */
export const UI_CLICK_EVENT = 'aige.ui.click';

export const UI_WIDGET_TYPES = ['Panel', 'Text', 'Image', 'Button', 'ProgressBar', 'ActionBar', 'List', 'Cards', 'Dialog'] as const;
export type UiWidgetType = (typeof UI_WIDGET_TYPES)[number];
export const UI_ANCHORS = [
  'top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right',
  'stretch', 'top-stretch', 'middle-stretch', 'bottom-stretch', 'left-stretch', 'center-stretch', 'right-stretch',
] as const;
export type UiAnchor = (typeof UI_ANCHORS)[number];
export const UI_SCALE_MODES = ['height', 'width', 'fit'] as const;
export type UiScaleMode = (typeof UI_SCALE_MODES)[number];

export type Vec4 = [number, number, number, number];

export interface UiStyle {
  color?: string; fontSize?: number; bold?: boolean; align?: 'left' | 'center' | 'right'; valign?: 'top' | 'middle' | 'bottom';
  bg?: string; bgImage?: string | null; radius?: number; borderWidth?: number; borderColor?: string; shadow?: boolean;
}

export interface UiWidget {
  id: string;
  type: UiWidgetType;
  name?: string;
  anchor: UiAnchor;
  /** 相对锚点的偏移（参考分辨率像素，x 向右、y 向下）；拉伸方向上不用 */
  pos: Vec2;
  /** 尺寸（参考分辨率像素）；拉伸方向上不用 */
  size: Vec2;
  /** 拉伸方向上离父容器四边的距离：左、上、右、下 */
  margin?: Vec4;
  visible?: boolean;
  opacity?: number;
  motion?: Motion;
  style?: UiStyle;
  /** 数据绑定：属性 → 表达式（var:金币、entity:Player Health.current、tag:player Health.max、item:name） */
  bind?: Record<string, string>;
  children?: UiWidget[];
  [k: string]: unknown;
}

export interface UiDoc {
  format: typeof UI_FORMAT;
  /** 界面名（ui.screen(名字) 用），等于文件名去掉 .ui.json */
  name: string;
  /** 参考分辨率 */
  ref: Vec2;
  scale: UiScaleMode;
  /** 开始运行时是否显示 */
  visible: boolean;
  /** 叠放顺序：大的在上面 */
  layer: number;
  /** 额外安全边距（参考像素：左、上、右、下），在设备安全区和编辑器运行工具栏之外再留 */
  safePadding: Vec4;
  /** 变量默认值（脚本用 ui.screen(名字).set 修改；编辑器预览也用它） */
  vars: Record<string, unknown>;
  widgets: UiWidget[];
}

// ---------------- Schema（属性面板按它自动生成） ----------------

export type UiFieldKind = 'string' | 'text' | 'number' | 'int' | 'bool' | 'enum' | 'color' | 'asset' | 'vec2' | 'vec4' | 'strings' | 'json';
export interface UiFieldDef {
  key: string;
  label: string;
  kind: UiFieldKind;
  options?: readonly string[];
  min?: number;
  max?: number;
  default: unknown;
  /** 可以在 bind 里绑定 */
  bindable?: boolean;
  help?: string;
}

export const UI_COMMON_FIELDS: UiFieldDef[] = [
  { key: 'name', label: '名称', kind: 'string', default: '' },
  { key: 'anchor', label: '锚点', kind: 'enum', options: UI_ANCHORS, default: 'top-left' },
  { key: 'pos', label: '偏移', kind: 'vec2', default: [0, 0] },
  { key: 'size', label: '尺寸', kind: 'vec2', default: [200, 60] },
  { key: 'margin', label: '拉伸边距', kind: 'vec4', default: [0, 0, 0, 0], help: '左、上、右、下；只在拉伸方向上生效' },
  { key: 'visible', label: '可见', kind: 'bool', default: true, bindable: true },
  { key: 'opacity', label: '透明度', kind: 'number', min: 0, max: 1, default: 1, bindable: true },
];

export const UI_STYLE_FIELDS: UiFieldDef[] = [
  { key: 'color', label: '文字颜色', kind: 'color', default: '#ffffff', bindable: true },
  { key: 'fontSize', label: '字号', kind: 'number', min: 6, max: 200, default: 20 },
  { key: 'bold', label: '粗体', kind: 'bool', default: false },
  { key: 'align', label: '水平对齐', kind: 'enum', options: ['left', 'center', 'right'], default: 'left' },
  { key: 'valign', label: '垂直对齐', kind: 'enum', options: ['top', 'middle', 'bottom'], default: 'middle' },
  { key: 'bg', label: '背景色', kind: 'color', default: '', bindable: true },
  { key: 'bgImage', label: '背景图', kind: 'asset', default: null },
  { key: 'radius', label: '圆角', kind: 'number', min: 0, max: 500, default: 0 },
  { key: 'borderWidth', label: '边框宽', kind: 'number', min: 0, max: 50, default: 0 },
  { key: 'borderColor', label: '边框色', kind: 'color', default: '#ffffff' },
  { key: 'shadow', label: '文字阴影', kind: 'bool', default: true },
];

const FLOW: UiFieldDef[] = [
  { key: 'gap', label: '间距', kind: 'number', min: 0, max: 500, default: 8 },
  { key: 'padding', label: '内边距', kind: 'vec4', default: [0, 0, 0, 0], help: '左、上、右、下' },
  { key: 'align', label: '交叉轴对齐', kind: 'enum', options: ['start', 'center', 'end', 'stretch'], default: 'start' },
  { key: 'justify', label: '主轴分布', kind: 'enum', options: ['start', 'center', 'end', 'space-between'], default: 'start' },
  { key: 'columns', label: '网格列数', kind: 'int', min: 1, max: 50, default: 3 },
];

export const UI_TYPE_FIELDS: Record<UiWidgetType, UiFieldDef[]> = {
  Panel: [{ key: 'layout', label: '排布', kind: 'enum', options: ['none', 'row', 'column', 'grid'], default: 'none', help: 'none：子控件按各自锚点摆放；row 横排；column 竖排；grid 网格' }, ...FLOW, { key: 'clip', label: '裁剪', kind: 'bool', default: false }],
  Text: [{ key: 'text', label: '文字', kind: 'text', default: '文字', bindable: true, help: '可以写 {var:金币}、{entity:Player Health.current|int} 这样的插值' }, { key: 'wrap', label: '自动换行', kind: 'bool', default: false }],
  Image: [{ key: 'image', label: '图片', kind: 'asset', default: null, bindable: true }, { key: 'fit', label: '适配', kind: 'enum', options: ['contain', 'cover', 'stretch'], default: 'contain' }],
  Button: [{ key: 'text', label: '文字', kind: 'text', default: '按钮', bindable: true }, { key: 'image', label: '图标', kind: 'asset', default: null }, { key: 'disabled', label: '禁用', kind: 'bool', default: false, bindable: true }, { key: 'key', label: '快捷键', kind: 'string', default: '' }],
  ProgressBar: [
    { key: 'value', label: '当前值', kind: 'number', default: 70, bindable: true },
    { key: 'max', label: '最大值', kind: 'number', default: 100, bindable: true },
    { key: 'fill', label: '填充色', kind: 'color', default: '#e5484d', bindable: true },
    { key: 'direction', label: '方向', kind: 'enum', options: ['ltr', 'rtl', 'btt', 'ttb'], default: 'ltr' },
    { key: 'label', label: '标签', kind: 'text', default: '', bindable: true, help: '例如 {value|int} / {max}' },
  ],
  ActionBar: [
    { key: 'slots', label: '格子', kind: 'json', default: [{ key: '1', label: '动作 1' }, { key: '2', label: '动作 2' }], bindable: true, help: '[{ key, label, icon, cooldown(0～1), disabled, count }]' },
    { key: 'slotSize', label: '格子大小', kind: 'number', min: 16, max: 400, default: 64 },
    { key: 'gap', label: '间距', kind: 'number', min: 0, max: 200, default: 8 },
  ],
  List: [
    { key: 'layout', label: '排布', kind: 'enum', options: ['row', 'column', 'grid'], default: 'column' },
    ...FLOW.filter((f) => f.key !== 'justify'),
    { key: 'itemSize', label: '每项尺寸', kind: 'vec2', default: [200, 40] },
    { key: 'items', label: '数据', kind: 'json', default: [{}, {}, {}], bindable: true, help: '数组；子控件是每一项的模板，用 {item:字段} 和 item:字段 绑定' },
  ],
  Cards: [
    { key: 'title', label: '标题', kind: 'text', default: '', bindable: true },
    { key: 'options', label: '卡片', kind: 'json', default: [{ title: '选项 A', text: '说明' }, { title: '选项 B', text: '说明' }, { title: '选项 C', text: '说明' }], bindable: true, help: '[{ title, text, icon, tag, color }]' },
    { key: 'cardSize', label: '卡片尺寸', kind: 'vec2', default: [220, 280] },
    { key: 'gap', label: '间距', kind: 'number', min: 0, max: 200, default: 16 },
  ],
  Dialog: [
    { key: 'speaker', label: '说话人', kind: 'string', default: '', bindable: true },
    { key: 'text', label: '内容', kind: 'text', default: '对话内容', bindable: true },
    { key: 'portrait', label: '头像', kind: 'asset', default: null, bindable: true },
    { key: 'buttons', label: '按钮', kind: 'strings', default: ['继续'], bindable: true },
  ],
};

/** 可以有子控件的类型（List 的子控件是每一项的模板） */
export const UI_CONTAINERS: ReadonlySet<UiWidgetType> = new Set(['Panel', 'List']);
/** 点击会发 aige.ui.click 事件的类型 */
export const UI_CLICKABLE: ReadonlySet<UiWidgetType> = new Set(['Button', 'ActionBar', 'Cards', 'Dialog']);

/** 新建控件的默认尺寸 */
export const UI_DEFAULT_SIZE: Record<UiWidgetType, Vec2> = {
  Panel: [400, 240], Text: [240, 40], Image: [128, 128], Button: [180, 56], ProgressBar: [320, 28], ActionBar: [360, 72], List: [240, 200], Cards: [760, 320], Dialog: [900, 180],
};

const DEFAULT_STYLE: Partial<Record<UiWidgetType, UiStyle>> = {
  Panel: { bg: '#141820cc', radius: 8 },
  Button: { bg: '#3a4560', radius: 6, borderWidth: 1, borderColor: '#ffffff4d', align: 'center' },
  ProgressBar: { bg: '#000000a0', radius: 4, borderWidth: 1, borderColor: '#ffffff59', fontSize: 14, align: 'center' },
  Dialog: { bg: '#101319eb', radius: 10, borderWidth: 1, borderColor: '#ffffff40', fontSize: 18 },
};

export function fieldsOf(type: UiWidgetType): UiFieldDef[] {
  return [...UI_COMMON_FIELDS, ...(UI_TYPE_FIELDS[type] ?? [])];
}

export function bindableKeys(type: UiWidgetType): string[] {
  return [...fieldsOf(type).filter((f) => f.bindable).map((f) => f.key), ...UI_STYLE_FIELDS.filter((f) => f.bindable).map((f) => 'style.' + f.key)];
}

/** 新控件（填好类型字段默认值） */
export function makeWidget(type: UiWidgetType, id: string, init: Partial<UiWidget> = {}): UiWidget {
  const w: UiWidget = { id, type, anchor: 'top-left', pos: [0, 0], size: [...UI_DEFAULT_SIZE[type]] as Vec2 };
  for (const f of UI_TYPE_FIELDS[type]) w[f.key] = deepClone(f.default);
  if (DEFAULT_STYLE[type]) w.style = { ...DEFAULT_STYLE[type] };
  if (UI_CONTAINERS.has(type)) w.children = [];
  return Object.assign(w, deepClone(init));
}

export function emptyUiDoc(name: string, init: Partial<UiDoc> = {}): UiDoc {
  return { format: UI_FORMAT, name, ref: [1920, 1080], scale: 'height', visible: true, layer: 0, safePadding: [0, 0, 0, 0], vars: {}, widgets: [], ...deepClone(init) };
}

/** ui/<名字>.ui.json 的名字；不是界面文件返回 null */
export function uiNameOf(rel: string): string | null {
  const m = /^ui\/(.+)\.ui\.json$/.exec(rel.replace(/\\/g, '/'));
  return m ? m[1]! : null;
}

export function uiPathOf(name: string): string {
  return UI_DIR + '/' + name + UI_EXT;
}

export const UI_NAME_RE = /^[A-Za-z0-9_\-\u4e00-\u9fa5]+(\/[A-Za-z0-9_\-\u4e00-\u9fa5]+)*$/;
export const UI_ID_RE = /^[A-Za-z_\u4e00-\u9fa5][\w.\-\u4e00-\u9fa5]*$/;

let idSeq = 0;
/** 控件 id：w_ + 6 位随机（同一文件内唯一即可） */
export function newWidgetId(taken?: (id: string) => boolean): string {
  for (;;) {
    const s = 'w_' + (Date.now() % 46656 + idSeq++ * 7919 + Math.floor(Math.random() * 1e6)).toString(36).slice(-6).padStart(6, '0');
    if (!taken?.(s)) return s;
  }
}

// ---------------- 校验 ----------------

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isVec = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every(isNum);
export const COLOR_RE = /^(#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|transparent|)$/;

function checkField(f: UiFieldDef, v: unknown, where: string, issues: Issue[]): void {
  const bad = (r: string) => issues.push({ path: where, reason: r });
  switch (f.kind) {
    case 'string': case 'text': if (typeof v !== 'string') bad('必须是字符串'); break;
    case 'number': case 'int':
      if (!isNum(v)) { bad('必须是数字'); break; }
      if (f.kind === 'int' && !Number.isInteger(v)) bad('必须是整数');
      if (f.min !== undefined && v < f.min) bad('必须 ≥ ' + f.min);
      if (f.max !== undefined && v > f.max) bad('必须 ≤ ' + f.max);
      break;
    case 'bool': if (typeof v !== 'boolean') bad('必须是 true 或 false'); break;
    case 'enum': if (!f.options!.includes(String(v))) bad('必须是 ' + f.options!.join(' / ') + ' 之一'); break;
    case 'color': if (typeof v !== 'string' || !COLOR_RE.test(v)) bad('颜色格式：#RGB、#RRGGBB、#RRGGBBAA 或空字符串'); break;
    case 'asset': if (v !== null && (typeof v !== 'string' || !/^(a_[0-9A-HJKMNP-TV-Z]{26}|https?:.+|data:.+|\/.+)$/.test(v))) bad('必须是贴图资产 GUID（a_...）或 null'); break;
    case 'vec2': if (!isVec(v, 2)) bad('必须是 [x, y]'); break;
    case 'vec4': if (!isVec(v, 4)) bad('必须是 [左, 上, 右, 下]'); break;
    case 'strings': if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) bad('必须是字符串数组'); break;
    case 'json': if (!Array.isArray(v)) bad('必须是数组'); break;
  }
}

const BINDING_RE = /^(var|item):[^\s|]*(\|[a-z0-9]+)?$|^index(\|[a-z0-9]+)?$|^(entity|tag):\S.*\s+[A-Za-z_]\w*(\.[A-Za-z_0-9]\w*)+(\|[a-z0-9]+)?$/;

/** 绑定表达式语法检查；返回出错原因，没问题返回 null */
export function checkBinding(expr: string): string | null {
  if (typeof expr !== 'string' || !expr.trim()) return '绑定表达式必须是非空字符串';
  if (!BINDING_RE.test(expr.trim())) return '格式：var:<变量>、entity:<实体名或 id> <组件>.<字段>、tag:<标签> <组件>.<字段>、item:<字段>（List 模板里）、index；可加 |int、|ceil、|fixed1、|percent';
  return null;
}

/** 校验并规范化一个控件（会补默认字段）；ids 用来查重 */
export function normalizeWidget(raw: unknown, where: string, issues: Issue[], ids: Set<string>, inList = false): UiWidget | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { issues.push({ path: where, reason: '控件必须是对象' }); return null; }
  const r = raw as Record<string, unknown>;
  const type = r.type as UiWidgetType;
  if (!UI_WIDGET_TYPES.includes(type)) { issues.push({ path: where + '.type', reason: '未知控件类型 ' + String(r.type) + '；可用：' + UI_WIDGET_TYPES.join('、') }); return null; }
  if (typeof r.id !== 'string' || !UI_ID_RE.test(r.id)) issues.push({ path: where + '.id', reason: 'id 必须是字母、数字、下划线、点、减号组成的字符串，不以数字开头' });
  else if (ids.has(r.id)) issues.push({ path: where + '.id', reason: 'id 重复：' + r.id });
  else ids.add(r.id);
  const w = makeWidget(type, String(r.id));
  delete w.style;
  const known = new Set(['id', 'type', 'style', 'bind', 'children', 'motion', ...fieldsOf(type).map((f) => f.key)]);
  for (const k of Object.keys(r)) if (!known.has(k)) issues.push({ path: where + '.' + k, reason: type + ' 没有属性 ' + k + '；可用：' + [...known].join('、') });
  for (const f of fieldsOf(type)) {
    if (r[f.key] === undefined) { if (f.key === 'margin' || f.key === 'visible' || f.key === 'opacity' || f.key === 'name') delete w[f.key]; continue; }
    checkField(f, r[f.key], where + '.' + f.key, issues);
    w[f.key] = deepClone(r[f.key]);
  }
  if (r.motion !== undefined) {
    if (validMotion(r.motion)) w.motion = deepClone(r.motion);
    else issues.push({ path: where + '.motion', reason: '关键帧动画数据无效' });
  }
  if (r.style !== undefined) {
    if (!r.style || typeof r.style !== 'object' || Array.isArray(r.style)) issues.push({ path: where + '.style', reason: 'style 必须是对象' });
    else {
      const st: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(r.style)) {
        const f = UI_STYLE_FIELDS.find((x) => x.key === k);
        if (!f) { issues.push({ path: where + '.style.' + k, reason: '未知样式；可用：' + UI_STYLE_FIELDS.map((x) => x.key).join('、') }); continue; }
        checkField(f, v, where + '.style.' + k, issues);
        st[k] = deepClone(v);
      }
      w.style = st as UiStyle;
    }
  }
  if (r.bind !== undefined) {
    if (!r.bind || typeof r.bind !== 'object' || Array.isArray(r.bind)) issues.push({ path: where + '.bind', reason: 'bind 必须是 { 属性: 表达式 }' });
    else {
      const allowed = bindableKeys(type);
      const b: Record<string, string> = {};
      for (const [k, v] of Object.entries(r.bind)) {
        if (!allowed.includes(k)) { issues.push({ path: where + '.bind.' + k, reason: type + ' 可绑定的属性：' + allowed.join('、') }); continue; }
        const e = checkBinding(String(v));
        if (e) issues.push({ path: where + '.bind.' + k, reason: e });
        else if (!inList && /^(item:|index)/.test(String(v).trim())) issues.push({ path: where + '.bind.' + k, reason: 'item: 和 index 只能用在 List 的子控件（每一项的模板）里' });
        b[k] = String(v).trim();
      }
      if (Object.keys(b).length) w.bind = b;
    }
  }
  if (r.children !== undefined) {
    if (!UI_CONTAINERS.has(type)) issues.push({ path: where + '.children', reason: type + ' 不能有子控件；容器是 Panel 和 List' });
    else if (!Array.isArray(r.children)) issues.push({ path: where + '.children', reason: 'children 必须是数组' });
    else w.children = r.children.map((c, i) => normalizeWidget(c, where + '.children[' + i + ']', issues, ids, inList || type === 'List')).filter((x): x is UiWidget => !!x);
  }
  return w;
}

/** 校验并规范化整个界面文件；name 是文件名推出来的界面名 */
export function normalizeUiDoc(raw: unknown, name?: string): { doc: UiDoc; issues: Issue[] } {
  const issues: Issue[] = [];
  const r = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  if (raw !== r) issues.push({ path: '', reason: '界面文件必须是 JSON 对象' });
  if (r.format !== UI_FORMAT) issues.push({ path: 'format', reason: '必须是 "' + UI_FORMAT + '"' });
  const doc = emptyUiDoc(name ?? (typeof r.name === 'string' ? r.name : 'screen'));
  if (r.name !== undefined && typeof r.name !== 'string') issues.push({ path: 'name', reason: '必须是字符串' });
  if (name && typeof r.name === 'string' && r.name !== name) issues.push({ path: 'name', reason: '必须和文件名一致：' + name });
  const known = new Set(['format', 'name', 'ref', 'scale', 'visible', 'layer', 'safePadding', 'vars', 'widgets']);
  for (const k of Object.keys(r)) if (!known.has(k)) issues.push({ path: k, reason: '未知字段；可用：' + [...known].join('、') });
  if (r.ref !== undefined) { if (!isVec(r.ref, 2) || (r.ref as number[]).some((n) => n < 100 || n > 10000)) issues.push({ path: 'ref', reason: '参考分辨率 [宽, 高]，100～10000' }); else doc.ref = [...(r.ref as Vec2)] as Vec2; }
  if (r.scale !== undefined) { if (!UI_SCALE_MODES.includes(r.scale as UiScaleMode)) issues.push({ path: 'scale', reason: '必须是 height（按高）/ width（按宽）/ fit（完整显示）' }); else doc.scale = r.scale as UiScaleMode; }
  if (r.visible !== undefined) { if (typeof r.visible !== 'boolean') issues.push({ path: 'visible', reason: '必须是 true 或 false' }); else doc.visible = r.visible; }
  if (r.layer !== undefined) { if (!isNum(r.layer) || !Number.isInteger(r.layer)) issues.push({ path: 'layer', reason: '必须是整数' }); else doc.layer = r.layer; }
  if (r.safePadding !== undefined) { if (!isVec(r.safePadding, 4)) issues.push({ path: 'safePadding', reason: '必须是 [左, 上, 右, 下]' }); else doc.safePadding = [...(r.safePadding as Vec4)] as Vec4; }
  if (r.vars !== undefined) { if (!r.vars || typeof r.vars !== 'object' || Array.isArray(r.vars)) issues.push({ path: 'vars', reason: '必须是 { 变量: 默认值 }' }); else doc.vars = deepClone(r.vars as Record<string, unknown>); }
  const ids = new Set<string>();
  if (r.widgets !== undefined) {
    if (!Array.isArray(r.widgets)) issues.push({ path: 'widgets', reason: '必须是控件数组' });
    else doc.widgets = r.widgets.map((w, i) => normalizeWidget(w, 'widgets[' + i + ']', issues, ids)).filter((x): x is UiWidget => !!x);
  }
  return { doc, issues };
}

export class UiFormatError extends Error {
  constructor(message: string, readonly details: Issue[]) { super(message); this.name = 'UiFormatError'; }
}

export function parseUiDoc(text: string, name?: string): UiDoc {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { throw new UiFormatError('不是合法的 JSON：' + (e as Error).message, [{ path: '', reason: (e as Error).message }]); }
  const { doc, issues } = normalizeUiDoc(raw, name);
  if (issues.length) throw new UiFormatError('界面文件有 ' + issues.length + ' 处问题', issues);
  return doc;
}

// ---------------- 树操作 ----------------

export function walkWidgets(list: UiWidget[], fn: (w: UiWidget, parent: UiWidget | null, depth: number) => void, parent: UiWidget | null = null, depth = 0): void {
  for (const w of list) { fn(w, parent, depth); if (w.children) walkWidgets(w.children, fn, w, depth + 1); }
}

export function findWidget(doc: { widgets: UiWidget[] }, id: string): { widget: UiWidget; parent: UiWidget | null; list: UiWidget[]; index: number } | null {
  const visit = (list: UiWidget[], parent: UiWidget | null): ReturnType<typeof findWidget> => {
    for (let i = 0; i < list.length; i++) {
      const w = list[i]!;
      if (w.id === id) return { widget: w, parent, list, index: i };
      if (w.children) { const r = visit(w.children, w); if (r) return r; }
    }
    return null;
  };
  return visit(doc.widgets, null);
}

export function allWidgetIds(doc: { widgets: UiWidget[] }): Set<string> {
  const s = new Set<string>();
  walkWidgets(doc.widgets, (w) => s.add(w.id));
  return s;
}

/** 是否在 List 模板里（祖先有 List） */
export function insideList(doc: { widgets: UiWidget[] }, id: string): boolean {
  let found = false;
  const visit = (list: UiWidget[], inList: boolean) => { for (const w of list) { if (w.id === id) found = inList; if (w.children) visit(w.children, inList || w.type === 'List'); } };
  visit(doc.widgets, false);
  return found;
}

// ---------------- 布局 ----------------

export interface UiRect { x: number; y: number; w: number; h: number }

type AxisMode = 'start' | 'center' | 'end' | 'stretch';
/** 锚点拆成两个方向 */
export function anchorAxes(a: UiAnchor): [AxisMode, AxisMode] {
  const map: Record<UiAnchor, [AxisMode, AxisMode]> = {
    'top-left': ['start', 'start'], top: ['center', 'start'], 'top-right': ['end', 'start'],
    left: ['start', 'center'], center: ['center', 'center'], right: ['end', 'center'],
    'bottom-left': ['start', 'end'], bottom: ['center', 'end'], 'bottom-right': ['end', 'end'],
    stretch: ['stretch', 'stretch'], 'top-stretch': ['stretch', 'start'], 'middle-stretch': ['stretch', 'center'], 'bottom-stretch': ['stretch', 'end'],
    'left-stretch': ['start', 'stretch'], 'center-stretch': ['center', 'stretch'], 'right-stretch': ['end', 'stretch'],
  };
  return map[a] ?? ['start', 'start'];
}

export function anchorFromAxes(x: AxisMode, y: AxisMode): UiAnchor {
  return (UI_ANCHORS.find((a) => { const [ax, ay] = anchorAxes(a); return ax === x && ay === y; }) ?? 'top-left');
}

/** 按锚点算控件在父容器里的矩形（相对父容器内容区左上角） */
export function anchorRect(w: Pick<UiWidget, 'anchor' | 'pos' | 'size' | 'margin'>, pw: number, ph: number): UiRect {
  const [ax, ay] = anchorAxes(w.anchor);
  const m = w.margin ?? [0, 0, 0, 0];
  const axis = (mode: AxisMode, p: number, s: number, parent: number, m0: number, m1: number): [number, number] =>
    mode === 'start' ? [p, s] : mode === 'center' ? [parent / 2 + p - s / 2, s] : mode === 'end' ? [parent + p - s, s] : [m0, Math.max(0, parent - m0 - m1)];
  const [x, ww] = axis(ax, w.pos[0], w.size[0], pw, m[0], m[2]);
  const [y, hh] = axis(ay, w.pos[1], w.size[1], ph, m[1], m[3]);
  return { x, y, w: ww, h: hh };
}

/** 反过来：给出想要的矩形，算出这个锚点下的 pos / size / margin（拖动和缩放手柄用） */
export function rectToLayout(anchor: UiAnchor, r: UiRect, pw: number, ph: number): { pos: Vec2; size: Vec2; margin: Vec4 } {
  const [ax, ay] = anchorAxes(anchor);
  const axis = (mode: AxisMode, x: number, s: number, parent: number): [number, number, number, number] =>
    mode === 'start' ? [x, s, 0, 0] : mode === 'center' ? [x + s / 2 - parent / 2, s, 0, 0] : mode === 'end' ? [x + s - parent, s, 0, 0] : [0, s, x, parent - x - s];
  const rx = axis(ax, r.x, r.w, pw), ry = axis(ay, r.y, r.h, ph);
  const rd = (n: number) => Math.round(n * 10) / 10;
  return { pos: [rd(rx[0]), rd(ry[0])], size: [rd(rx[1]), rd(ry[1])], margin: [rd(rx[2]), rd(ry[2]), rd(rx[3]), rd(ry[3])] };
}

export interface FlowOptions { layout: 'row' | 'column' | 'grid'; gap: number; padding: Vec4; align: AxisMode; justify: 'start' | 'center' | 'end' | 'space-between'; columns: number }

/** 横排 / 竖排 / 网格：按顺序摆放 sizes 尺寸的子项，返回每个子项的矩形（相对容器左上角） */
export function flowRects(o: FlowOptions, sizes: Vec2[], cw: number, ch: number): UiRect[] {
  const [pl, pt, pr, pb] = o.padding;
  const iw = Math.max(0, cw - pl - pr), ih = Math.max(0, ch - pt - pb);
  const out: UiRect[] = [];
  if (o.layout === 'grid') {
    const cols = Math.max(1, Math.floor(o.columns));
    const cellW = Math.max(0, ...sizes.map((s) => s[0])), cellH = Math.max(0, ...sizes.map((s) => s[1]));
    const used = Math.min(cols, sizes.length) * cellW + Math.max(0, Math.min(cols, sizes.length) - 1) * o.gap;
    const x0 = pl + (o.justify === 'center' ? (iw - used) / 2 : o.justify === 'end' ? iw - used : 0);
    sizes.forEach((s, i) => out.push({ x: x0 + (i % cols) * (cellW + o.gap), y: pt + Math.floor(i / cols) * (cellH + o.gap), w: s[0], h: s[1] }));
    return out;
  }
  const row = o.layout === 'row';
  const main = row ? iw : ih, cross = row ? ih : iw;
  const total = sizes.reduce((a, s) => a + (row ? s[0] : s[1]), 0) + Math.max(0, sizes.length - 1) * o.gap;
  let cur = 0, gap = o.gap;
  if (o.justify === 'center') cur = (main - total) / 2;
  else if (o.justify === 'end') cur = main - total;
  else if (o.justify === 'space-between' && sizes.length > 1) gap = o.gap + (main - total) / (sizes.length - 1);
  for (const s of sizes) {
    const m = row ? s[0] : s[1];
    let c = row ? s[1] : s[0];
    let off = 0;
    if (o.align === 'stretch') c = cross;
    else if (o.align === 'center') off = (cross - c) / 2;
    else if (o.align === 'end') off = cross - c;
    out.push(row ? { x: pl + cur, y: pt + off, w: m, h: c } : { x: pl + off, y: pt + cur, w: c, h: m });
    cur += m + gap;
  }
  return out;
}

export function flowOf(w: UiWidget): FlowOptions {
  return { layout: (w.layout as FlowOptions['layout']) ?? 'column', gap: Number(w.gap ?? 8), padding: (w.padding as Vec4) ?? [0, 0, 0, 0], align: (w.align as AxisMode) ?? 'start', justify: (w.justify as FlowOptions['justify']) ?? 'start', columns: Number(w.columns ?? 3) };
}

export interface ScreenMetrics {
  /** 参考像素 → 设备像素的缩放 */
  scale: number;
  /** 界面根区域（参考像素，已经去掉安全区） */
  width: number;
  height: number;
  /** 根区域左上角（设备像素） */
  offsetX: number;
  offsetY: number;
}

/**
 * 屏幕尺寸（设备像素）+ 安全区（设备像素：左、上、右、下）→ 缩放和根区域。
 * height：按高缩放（高度总是参考高度，宽屏两边多出来）；width：按宽；fit：完整显示（取小的缩放）。
 */
export function screenMetrics(doc: Pick<UiDoc, 'ref' | 'scale' | 'safePadding'>, w: number, h: number, safe: Vec4 = [0, 0, 0, 0]): ScreenMetrics {
  const aw = Math.max(1, w - safe[0] - safe[2]), ah = Math.max(1, h - safe[1] - safe[3]);
  const s = doc.scale === 'width' ? aw / doc.ref[0] : doc.scale === 'fit' ? Math.min(aw / doc.ref[0], ah / doc.ref[1]) : ah / doc.ref[1];
  const sp = doc.safePadding ?? [0, 0, 0, 0];
  return { scale: s, width: Math.max(1, aw / s - sp[0] - sp[2]), height: Math.max(1, ah / s - sp[1] - sp[3]), offsetX: safe[0] + sp[0] * s, offsetY: safe[1] + sp[1] * s };
}

/**
 * 整个界面的布局（参考像素，相对根区域左上角）。visible(w) 返回 false 的控件不参与横排 / 竖排；
 * itemCount(list) 是 List 的项数（List 模板里的控件按第 1 项计算位置）。
 */
export function layoutScreen(doc: UiDoc, width: number, height: number, o: { visible?: (w: UiWidget) => boolean; itemCount?: (w: UiWidget) => number } = {}): Map<string, UiRect> {
  const out = new Map<string, UiRect>();
  const vis = o.visible ?? ((w: UiWidget) => w.visible !== false);
  const place = (list: UiWidget[], ox: number, oy: number, pw: number, ph: number, parent: UiWidget | null) => {
    let rects: (UiRect | null)[];
    if (parent?.type === 'Panel' && parent.layout && parent.layout !== 'none') {
      const shown = list.filter(vis);
      const fr = flowRects(flowOf(parent), shown.map((w) => w.size), pw, ph);
      rects = list.map((w) => { const i = shown.indexOf(w); return i >= 0 ? fr[i]! : null; });
    } else {
      const pad = parent?.type === 'Panel' ? ((parent.padding as Vec4) ?? [0, 0, 0, 0]) : [0, 0, 0, 0];
      rects = list.map((w) => { const r = anchorRect(w, pw - pad[0] - pad[2], ph - pad[1] - pad[3]); return { ...r, x: r.x + pad[0], y: r.y + pad[1] }; });
    }
    list.forEach((w, i) => {
      const r = rects[i] ?? { x: 0, y: 0, w: 0, h: 0 };
      const abs = { x: ox + r.x, y: oy + r.y, w: r.w, h: r.h };
      out.set(w.id, abs);
      if (!w.children?.length) return;
      if (w.type === 'List') {
        const item = listItemRects(w, abs.w, abs.h, Math.max(1, o.itemCount?.(w) ?? 1))[0]!;
        place(w.children, abs.x + item.x, abs.y + item.y, item.w, item.h, null);
      } else place(w.children, abs.x, abs.y, abs.w, abs.h, w);
    });
  };
  place(doc.widgets, 0, 0, width, height, null);
  return out;
}

/** List 每一项的矩形（相对 List 左上角） */
export function listItemRects(w: UiWidget, lw: number, lh: number, n: number): UiRect[] {
  const size = (w.itemSize as Vec2) ?? [200, 40];
  return flowRects({ ...flowOf(w), justify: 'start' }, Array.from({ length: n }, () => size), lw, lh);
}

// ---------------- 数据绑定 ----------------

export type BindingRef =
  | { kind: 'var'; path: string[] }
  | { kind: 'item'; path: string[] }
  | { kind: 'index' }
  | { kind: 'entity' | 'tag'; target: string; component: string; path: string[] };
export interface ParsedBinding { ref: BindingRef; format: string | null }

const parsedCache = new Map<string, ParsedBinding | null>();
export function parseBinding(expr: string): ParsedBinding | null {
  const key = expr;
  if (parsedCache.has(key)) return parsedCache.get(key)!;
  let out: ParsedBinding | null = null;
  const s = expr.trim();
  if (!checkBinding(s)) {
    const bar = s.lastIndexOf('|');
    const body = bar > 0 && /^[a-z0-9]+$/.test(s.slice(bar + 1)) ? s.slice(0, bar) : s;
    const format = body === s ? null : s.slice(bar + 1);
    if (body === 'index') out = { ref: { kind: 'index' }, format };
    else if (body.startsWith('var:')) out = { ref: { kind: 'var', path: body.slice(4).split('.').filter(Boolean) }, format };
    else if (body.startsWith('item:')) out = { ref: { kind: 'item', path: body.slice(5).split('.').filter(Boolean) }, format };
    else {
      const kind = body.startsWith('tag:') ? 'tag' : 'entity';
      const rest = body.slice(kind.length + 1);
      const sp = rest.search(/\s+[A-Za-z_]\w*(\.[A-Za-z_0-9]\w*)+$/);
      const target = rest.slice(0, sp).trim();
      const [component, ...path] = rest.slice(sp).trim().split('.');
      out = { ref: { kind, target, component: component!, path }, format };
    }
  }
  if (parsedCache.size > 5000) parsedCache.clear();
  parsedCache.set(key, out);
  return out;
}

/** 绑定求值的上下文：运行时接 World，编辑器预览接场景数据，无头模拟接空实现 */
export interface BindingContext {
  vars: Record<string, unknown>;
  /** 按名称或 id（kind=entity）、标签（kind=tag）找实体，返回组件数据 */
  component?: (kind: 'entity' | 'tag', target: string, component: string) => unknown;
  item?: unknown;
  index?: number;
}

const getPath = (v: unknown, path: string[]): unknown => {
  let cur = v;
  for (const k of path) { if (cur === null || typeof cur !== 'object') return undefined; cur = (cur as Record<string, unknown>)[k]; }
  return cur;
};

export function resolveBinding(expr: string, ctx: BindingContext): unknown {
  const p = parseBinding(expr);
  if (!p) return undefined;
  const r = p.ref;
  if (r.kind === 'var') return getPath(ctx.vars, r.path);
  if (r.kind === 'item') return r.path.length ? getPath(ctx.item, r.path) : ctx.item;
  if (r.kind === 'index') return ctx.index;
  const data = ctx.component?.(r.kind, r.target, r.component);
  return data === undefined ? undefined : getPath(data, r.path);
}

export function formatValue(v: unknown, format: string | null): string {
  if (v === undefined || v === null) return '—';
  if (typeof v === 'number') {
    if (format === 'int') return String(Math.round(v));
    if (format === 'ceil') return String(Math.ceil(v));
    if (format === 'floor') return String(Math.floor(v));
    if (format === 'percent') return Math.round(v * 100) + '%';
    const m = format ? /^fixed(\d)$/.exec(format) : null;
    if (m) return v.toFixed(Number(m[1]));
    return String(Math.round(v * 1000) / 1000);
  }
  if (typeof v === 'object') { try { return JSON.stringify(v); } catch { return String(v); } }
  return String(v);
}

/** 文字插值：把 {var:金币}、{entity:Player Health.current|int}、{item:name}、{value} 换成值 */
export function formatTemplate(text: string, ctx: BindingContext, locals: Record<string, unknown> = {}): string {
  if (!text.includes('{')) return text;
  return text.replace(/\{([^{}]+)\}/g, (all, inner: string) => {
    const s = inner.trim();
    const bar = s.lastIndexOf('|');
    const name = bar > 0 ? s.slice(0, bar) : s;
    if (Object.prototype.hasOwnProperty.call(locals, name)) return formatValue(locals[name], bar > 0 ? s.slice(bar + 1) : null);
    const p = parseBinding(s);
    if (!p) return all;
    return formatValue(resolveBinding(s, ctx), p.format);
  });
}

/** 界面里用到的全部绑定（ui_query 和校验用）：控件 id、属性、表达式 */
export function listBindings(doc: UiDoc): { id: string; prop: string; expr: string }[] {
  const out: { id: string; prop: string; expr: string }[] = [];
  walkWidgets(doc.widgets, (w) => {
    for (const [k, v] of Object.entries(w.bind ?? {})) out.push({ id: w.id, prop: k, expr: v });
    for (const k of ['text', 'label', 'title', 'speaker']) {
      const t = w[k];
      if (typeof t === 'string') for (const m of t.matchAll(/\{([^{}]+)\}/g)) if (/^(var|entity|tag|item):|^index/.test(m[1]!.trim())) out.push({ id: w.id, prop: k, expr: m[1]!.trim() });
    }
  });
  return out;
}

// ---------------- 批量编辑（ui_edit 的语义，一批全成功或全不生效） ----------------

export interface UiCreateOp { op: 'create'; type: UiWidgetType; ref?: string; id?: string; parent?: string | null; index?: number; props?: Record<string, unknown>; [k: string]: unknown }
export interface UiUpdateOp { op: 'update'; id: string; set?: Record<string, unknown>; unset?: string[] }
export interface UiDeleteOp { op: 'delete'; id: string }
export interface UiReparentOp { op: 'reparent'; id: string; parent: string | null; index?: number }
export interface UiMoveOp { op: 'move'; id: string; index?: number; pos?: Vec2; by?: Vec2 }
export interface UiScreenOp { op: 'screen'; set?: Record<string, unknown>; unset?: string[] }
export interface UiDuplicateOp { op: 'duplicate'; id: string; ref?: string; offset?: Vec2 }
export type UiEditOp = UiCreateOp | UiUpdateOp | UiDeleteOp | UiReparentOp | UiMoveOp | UiScreenOp | UiDuplicateOp;

export interface UiEditResult {
  doc: UiDoc;
  refs: Record<string, string>;
  changed: { id: string; change: 'created' | 'updated' | 'deleted' | 'moved' }[];
}

export class UiEditError extends Error {
  constructor(readonly code: 'VALIDATION_FAILED' | 'NOT_FOUND', message: string, readonly details: Issue[] = []) { super(message); this.name = 'UiEditError'; }
}

const CREATE_KEYS = new Set(['op', 'type', 'ref', 'id', 'parent', 'index', 'props']);

function setDeep(obj: Record<string, unknown>, path: string, value: unknown): void {
  const seg = path.split('.');
  let cur = obj;
  for (let i = 0; i < seg.length - 1; i++) {
    const k = seg[i]!;
    if (!cur[k] || typeof cur[k] !== 'object' || Array.isArray(cur[k])) cur[k] = {};
    cur = cur[k] as Record<string, unknown>;
  }
  if (value === undefined) delete cur[seg[seg.length - 1]!]; else cur[seg[seg.length - 1]!] = deepClone(value);
}

/** 把 ops 应用到界面上（不修改传入的 doc）。任何一步出错抛 UiEditError */
export function applyUiEdit(input: UiDoc, ops: UiEditOp[]): UiEditResult {
  if (!Array.isArray(ops) || !ops.length) throw new UiEditError('VALIDATION_FAILED', 'ops 不能为空', [{ path: 'ops', reason: '至少一个操作' }]);
  const doc = deepClone(input);
  const refs: Record<string, string> = {};
  const changed = new Map<string, UiEditResult['changed'][number]['change']>();
  const issues: Issue[] = [];
  const ids = allWidgetIds(doc);
  const rid = (v: unknown) => (typeof v === 'string' ? refs[v] ?? v : String(v));
  const must = (id: unknown, where: string) => {
    const f = findWidget(doc, rid(id));
    if (!f) throw new UiEditError('NOT_FOUND', '控件不存在：' + String(id), [{ path: where, reason: '控件不存在；先用 ui_query 查看 id' }]);
    return f;
  };
  const childList = (parent: unknown, where: string): UiWidget[] | null => {
    if (parent === null || parent === undefined || parent === '') return doc.widgets;
    const f = must(parent, where);
    if (!UI_CONTAINERS.has(f.widget.type)) { issues.push({ path: where, reason: f.widget.type + ' 不能有子控件；容器是 Panel 和 List' }); return null; }
    return (f.widget.children ??= []);
  };
  const insert = (list: UiWidget[], w: UiWidget, index: unknown) => {
    const i = typeof index === 'number' && Number.isInteger(index) ? Math.max(0, Math.min(list.length, index)) : list.length;
    list.splice(i, 0, w);
  };
  ops.forEach((op, n) => {
    const p = 'ops[' + n + ']';
    switch (op?.op) {
      case 'create': {
        if (!UI_WIDGET_TYPES.includes(op.type)) { issues.push({ path: p + '.type', reason: '控件类型：' + UI_WIDGET_TYPES.join('、') }); break; }
        if (op.ref !== undefined && (typeof op.ref !== 'string' || refs[op.ref])) issues.push({ path: p + '.ref', reason: 'ref 必须是本批次内唯一的字符串' });
        let id = op.id;
        if (id !== undefined) {
          if (typeof id !== 'string' || !UI_ID_RE.test(id)) { issues.push({ path: p + '.id', reason: 'id 只能用字母、数字、下划线、点、减号，不以数字开头' }); break; }
          if (ids.has(id)) { issues.push({ path: p + '.id', reason: 'id 已存在：' + id }); break; }
        } else id = newWidgetId((x) => ids.has(x));
        ids.add(id);
        const props: Record<string, unknown> = { ...(op.props ?? {}) };
        for (const [k, v] of Object.entries(op)) if (!CREATE_KEYS.has(k)) props[k] = v;
        const w = makeWidget(op.type, id);
        for (const [k, v] of Object.entries(props)) {
          if (k === 'style' && v && typeof v === 'object') w.style = { ...(w.style ?? {}), ...(v as UiStyle) };
          else w[k] = deepClone(v);
        }
        const list = childList(op.parent, p + '.parent');
        if (!list) break;
        insert(list, w, op.index);
        if (typeof op.ref === 'string') refs[op.ref] = id;
        changed.set(id, 'created');
        break;
      }
      case 'update': {
        const f = must(op.id, p + '.id');
        const w = f.widget as unknown as Record<string, unknown>;
        for (const [k, v] of Object.entries(op.set ?? {})) {
          if (k === 'type' || k === 'children') { issues.push({ path: p + '.set.' + k, reason: k === 'type' ? '不能改控件类型：删除后重新创建' : '子控件用 create / reparent 修改' }); continue; }
          if (k === 'id') {
            if (typeof v !== 'string' || !UI_ID_RE.test(v)) { issues.push({ path: p + '.set.id', reason: 'id 只能用字母、数字、下划线、点、减号，不以数字开头' }); continue; }
            if (v !== f.widget.id && ids.has(v)) { issues.push({ path: p + '.set.id', reason: 'id 已存在：' + v }); continue; }
            ids.delete(f.widget.id); ids.add(v);
            changed.set(v, changed.get(f.widget.id) ?? 'updated');
            changed.delete(f.widget.id);
            for (const r of Object.keys(refs)) if (refs[r] === f.widget.id) refs[r] = v;
            f.widget.id = v;
            continue;
          }
          if (k === 'style' || k === 'bind') { w[k] = v === null ? undefined : deepClone(v); continue; }
          // bind 的键本身可以带点（bind.style.color）
          if (k.startsWith('bind.')) { const b = ((w.bind ??= {}) as Record<string, unknown>); if (v === null || v === '') delete b[k.slice(5)]; else b[k.slice(5)] = v; continue; }
          setDeep(w, k, v === null && (k.startsWith('style.') || k.startsWith('bind.') || k === 'margin' || k === 'name') ? undefined : v);
        }
        for (const k of op.unset ?? []) {
          if (k.startsWith('bind.')) { delete ((w.bind ?? {}) as Record<string, unknown>)[k.slice(5)]; continue; }
          const fd = fieldsOf(f.widget.type).find((x) => x.key === k);
          if (fd && ['anchor', 'pos', 'size'].includes(k)) setDeep(w, k, fd.default);
          else if (fd && UI_TYPE_FIELDS[f.widget.type].includes(fd)) setDeep(w, k, fd.default);
          else setDeep(w, k, undefined);
        }
        if (w.style && !Object.keys(w.style as object).length) delete w.style;
        if (w.bind && !Object.keys(w.bind as object).length) delete w.bind;
        if (!changed.has(f.widget.id)) changed.set(f.widget.id, 'updated');
        break;
      }
      case 'delete': {
        const f = must(op.id, p + '.id');
        f.list.splice(f.index, 1);
        walkWidgets([f.widget], (x) => { ids.delete(x.id); changed.set(x.id, 'deleted'); });
        break;
      }
      case 'reparent': {
        const f = must(op.id, p + '.id');
        const target = op.parent === null || op.parent === undefined || op.parent === '' ? null : rid(op.parent);
        if (target) {
          let cyc = false;
          walkWidgets([f.widget], (x) => { if (x.id === target) cyc = true; });
          if (cyc) { issues.push({ path: p + '.parent', reason: '不能挂到自己或自己的子控件下面' }); break; }
        }
        const list = childList(target, p + '.parent');
        if (!list) break;
        f.list.splice(f.index, 1);
        insert(list, f.widget, op.index);
        changed.set(f.widget.id, changed.get(f.widget.id) === 'created' ? 'created' : 'moved');
        break;
      }
      case 'move': {
        const f = must(op.id, p + '.id');
        if (op.index !== undefined) {
          if (!Number.isInteger(op.index)) { issues.push({ path: p + '.index', reason: '必须是整数（同级里的位置，0 在最底层）' }); break; }
          f.list.splice(f.index, 1);
          insert(f.list, f.widget, op.index);
        }
        if (op.pos !== undefined) { if (!isVec(op.pos, 2)) issues.push({ path: p + '.pos', reason: '必须是 [x, y]' }); else f.widget.pos = [op.pos[0], op.pos[1]]; }
        if (op.by !== undefined) {
          if (!isVec(op.by, 2)) issues.push({ path: p + '.by', reason: '必须是 [dx, dy]' });
          else {
            const [ax, ay] = anchorAxes(f.widget.anchor);
            const m = f.widget.margin ?? [0, 0, 0, 0];
            if (ax === 'stretch') { m[0] += op.by[0]; m[2] -= op.by[0]; } else f.widget.pos = [f.widget.pos[0] + op.by[0], f.widget.pos[1]];
            if (ay === 'stretch') { m[1] += op.by[1]; m[3] -= op.by[1]; } else f.widget.pos = [f.widget.pos[0], f.widget.pos[1] + op.by[1]];
            if (ax === 'stretch' || ay === 'stretch') f.widget.margin = m;
          }
        }
        if (op.index === undefined && op.pos === undefined && op.by === undefined) issues.push({ path: p, reason: 'move 需要 index（调整层级顺序）、pos（新的偏移）或 by（平移量）' });
        if (!changed.has(f.widget.id)) changed.set(f.widget.id, 'moved');
        break;
      }
      case 'duplicate': {
        const f = must(op.id, p + '.id');
        const copy = deepClone(f.widget);
        walkWidgets([copy], (x) => { x.id = newWidgetId((y) => ids.has(y)); ids.add(x.id); changed.set(x.id, 'created'); });
        const off = op.offset ?? [20, 20];
        copy.pos = [copy.pos[0] + off[0], copy.pos[1] + off[1]];
        f.list.splice(f.index + 1, 0, copy);
        if (typeof op.ref === 'string') refs[op.ref] = copy.id;
        break;
      }
      case 'screen': {
        const d = doc as unknown as Record<string, unknown>;
        for (const [k, v] of Object.entries(op.set ?? {})) {
          if (['format', 'widgets'].includes(k)) { issues.push({ path: p + '.set.' + k, reason: '不能直接改 ' + k }); continue; }
          setDeep(d, k, v);
        }
        for (const k of op.unset ?? []) { if (k.startsWith('vars.')) setDeep(d, k, undefined); else issues.push({ path: p + '.unset', reason: '只能 unset vars.<变量>' }); }
        break;
      }
      default:
        issues.push({ path: p + '.op', reason: '未知操作 ' + String((op as { op?: unknown })?.op) + '；可用：create、update、delete、reparent、move、duplicate、screen' });
    }
  });
  const norm = normalizeUiDoc(doc, input.name);
  issues.push(...norm.issues);
  if (issues.length) throw new UiEditError('VALIDATION_FAILED', '界面修改无效（' + issues.length + ' 处）', issues);
  return { doc: norm.doc, refs, changed: [...changed].map(([id, change]) => ({ id, change })) };
}