// 设备预览的设备表（docs/05 第 3.2 节）：编辑器视口的“设备预览”、界面编辑器的预览分辨率、
// 播放器的设备模拟（?device=）和 MCP 的 editor_view / run_start(device) 共用这一份数据。纯数据和几何，Node 里也能跑。
import type { Vec4 } from './ui-doc';

export type Orientation = 'portrait' | 'landscape';
export type DeviceKind = 'free' | 'ratio' | 'phone' | 'tablet';
/** 刘海 / 灵动岛 / 挖孔：竖屏时在顶部居中 */
export type CutoutKind = 'island' | 'notch' | 'hole';

export interface DeviceDef {
  id: string;
  label: string;
  kind: DeviceKind;
  /** 逻辑像素（CSS 像素）：手机和平板按竖屏写 [宽, 高]；比例预设按横屏写（只用宽高比和界面预览分辨率） */
  size: [number, number];
  /** 设备像素比 */
  dpr: number;
  /** 安全区（左、上、右、下，逻辑像素），竖屏 / 横屏各一份，和 iOS Safari 的 env(safe-area-inset-*) 一致 */
  safePortrait: Vec4;
  safeLandscape: Vec4;
  /** 屏幕圆角半径（逻辑像素） */
  radius: number;
  cutout: { kind: CutoutKind; w: number; h: number; top: number } | null;
  /** 设备的自然方向（比例预设是横屏） */
  natural: Orientation;
}

const Z: Vec4 = [0, 0, 0, 0];

/** 设备表（顺序就是菜单顺序）。尺寸取自各厂商公开的逻辑分辨率；安全区取 Safari / Chrome 实测值的常见值 */
export const DEVICES: DeviceDef[] = [
  { id: 'free', label: '自由（铺满视口）', kind: 'free', size: [0, 0], dpr: 1, safePortrait: Z, safeLandscape: Z, radius: 0, cutout: null, natural: 'landscape' },
  { id: '16:9', label: '16:9', kind: 'ratio', size: [1920, 1080], dpr: 1, safePortrait: Z, safeLandscape: Z, radius: 0, cutout: null, natural: 'landscape' },
  { id: '4:3', label: '4:3', kind: 'ratio', size: [1440, 1080], dpr: 1, safePortrait: Z, safeLandscape: Z, radius: 0, cutout: null, natural: 'landscape' },
  { id: '21:9', label: '21:9', kind: 'ratio', size: [2520, 1080], dpr: 1, safePortrait: Z, safeLandscape: Z, radius: 0, cutout: null, natural: 'landscape' },
  { id: 'iphone-15', label: 'iPhone 15 / 15 Pro（19.5:9，灵动岛）', kind: 'phone', size: [393, 852], dpr: 3, safePortrait: [0, 59, 0, 34], safeLandscape: [59, 0, 59, 21], radius: 55, cutout: { kind: 'island', w: 126, h: 37, top: 11 }, natural: 'portrait' },
  { id: 'iphone-15-pro-max', label: 'iPhone 15 Pro Max（19.5:9，灵动岛）', kind: 'phone', size: [430, 932], dpr: 3, safePortrait: [0, 59, 0, 34], safeLandscape: [59, 0, 59, 21], radius: 55, cutout: { kind: 'island', w: 126, h: 37, top: 11 }, natural: 'portrait' },
  { id: 'iphone-se', label: 'iPhone SE（16:9）', kind: 'phone', size: [375, 667], dpr: 2, safePortrait: Z, safeLandscape: Z, radius: 0, cutout: null, natural: 'portrait' },
  { id: 'android', label: '安卓主流（20:9，挖孔）', kind: 'phone', size: [412, 915], dpr: 2.625, safePortrait: [0, 32, 0, 0], safeLandscape: [32, 0, 0, 0], radius: 28, cutout: { kind: 'hole', w: 22, h: 22, top: 12 }, natural: 'portrait' },
  { id: 'fold', label: '折叠屏展开（约 6:5）', kind: 'phone', size: [736, 884], dpr: 2.5, safePortrait: [0, 28, 0, 0], safeLandscape: [28, 0, 0, 0], radius: 20, cutout: { kind: 'hole', w: 18, h: 18, top: 10 }, natural: 'portrait' },
  { id: 'ipad', label: 'iPad（4:3）', kind: 'tablet', size: [768, 1024], dpr: 2, safePortrait: Z, safeLandscape: Z, radius: 0, cutout: null, natural: 'portrait' },
  { id: 'ipad-pro', label: 'iPad Pro 12.9（4:3，圆角）', kind: 'tablet', size: [1024, 1366], dpr: 2, safePortrait: [0, 24, 0, 20], safeLandscape: [0, 24, 0, 20], radius: 18, cutout: null, natural: 'portrait' },
];

/** 旧的界面预览名（ui 车道）→ 设备 */
const ALIASES: Record<string, { id: string; orientation: Orientation }> = {
  'phone-landscape': { id: 'iphone-15', orientation: 'landscape' },
  'phone-portrait': { id: 'iphone-15', orientation: 'portrait' },
};

export function getDevice(id: string): DeviceDef | null {
  return DEVICES.find((d) => d.id === id) ?? null;
}

/** 某个方向下的设备视图（free 返回 null） */
export interface DeviceView {
  id: string;
  label: string;
  kind: DeviceKind;
  orientation: Orientation;
  /** 逻辑像素 */
  width: number;
  height: number;
  dpr: number;
  /** 安全区（左、上、右、下，逻辑像素） */
  safe: Vec4;
  radius: number;
  /** 刘海 / 灵动岛 / 挖孔的矩形（逻辑像素），横屏时在左边 */
  cutout: { kind: CutoutKind; x: number; y: number; w: number; h: number } | null;
  /** 宽高比文字，例如 19.5:9 */
  ratio: string;
}

export function deviceView(id: string, orientation?: Orientation): DeviceView | null {
  const alias = ALIASES[id];
  if (alias) { id = alias.id; orientation = orientation ?? alias.orientation; }
  const d = getDevice(id);
  if (!d || d.kind === 'free') return null;
  const o = orientation ?? d.natural;
  const [a, b] = d.size;
  const portraitW = Math.min(a, b), portraitH = Math.max(a, b);
  const width = o === 'portrait' ? portraitW : portraitH, height = o === 'portrait' ? portraitH : portraitW;
  const safe = (d.kind === 'ratio' ? Z : o === 'portrait' ? d.safePortrait : d.safeLandscape).slice() as Vec4;
  let cutout: DeviceView['cutout'] = null;
  if (d.cutout) {
    const c = d.cutout;
    cutout = o === 'portrait'
      ? { kind: c.kind, x: (width - c.w) / 2, y: c.top, w: c.w, h: c.h }
      : { kind: c.kind, x: c.top, y: (height - c.w) / 2, w: c.h, h: c.w };
  }
  return { id: d.id, label: d.label, kind: d.kind, orientation: o, width, height, dpr: d.dpr, safe, radius: d.radius, cutout, ratio: ratioText(width, height) };
}

/** 宽高比文字：长边 / 短边 × 9，按 0.5 取整（19.5:9、20:9、16:9、4:3 特判） */
export function ratioText(w: number, h: number): string {
  const long = Math.max(w, h), short = Math.min(w, h);
  const r = long / short;
  if (Math.abs(r - 4 / 3) < 0.02) return w >= h ? '4:3' : '3:4';
  if (Math.abs(r - 6 / 5) < 0.02) return w >= h ? '6:5' : '5:6';
  const n = Math.round(r * 9 * 2) / 2;
  return w >= h ? n + ':9' : '9:' + n;
}

/** 设备在可用区域里的显示位置：等比缩放（不超过 maxScale）后居中，其余留黑边 */
export function fitDevice(v: Pick<DeviceView, 'width' | 'height'>, availW: number, availH: number, maxScale = 1): { scale: number; width: number; height: number; left: number; top: number } {
  const scale = Math.max(0.01, Math.min(maxScale, availW / v.width, availH / v.height));
  const width = v.width * scale, height = v.height * scale;
  return { scale, width, height, left: (availW - width) / 2, top: (availH - height) / 2 };
}

/** 设备预览的选择项 key：'free'、'16:9'、'iphone-15:portrait'…（菜单、记忆上次选择、界面预览用） */
export function deviceKey(id: string, orientation?: Orientation): string {
  const v = deviceView(id, orientation);
  return !v ? 'free' : v.kind === 'ratio' ? v.id : v.id + ':' + v.orientation;
}

export function parseDeviceKey(key: string): { id: string; orientation?: Orientation } {
  if (ALIASES[key]) return { ...ALIASES[key]! };
  if (getDevice(key)) return { id: key }; // 16:9 这类 id 本身带冒号
  const i = key.lastIndexOf(':');
  const id = i < 0 ? key : key.slice(0, i), o = i < 0 ? '' : key.slice(i + 1);
  return { id: id || 'free', orientation: o === 'portrait' || o === 'landscape' ? o : undefined };
}

/**
 * 界面编辑器的预览分辨率（设备像素）：比例预设用 size，手机平板 = 逻辑像素 × DPR，安全区也乘 DPR。
 * 返回 key → { label, size, safe }，旧的 phone-landscape / phone-portrait 也保留（指向 iPhone 15）。
 */
export function uiPreviewPresets(): Record<string, { label: string; size: [number, number]; safe: Vec4 }> {
  const out: Record<string, { label: string; size: [number, number]; safe: Vec4 }> = {};
  const add = (key: string, v: DeviceView, label: string) => {
    const k = v.kind === 'ratio' ? 1 : v.dpr;
    out[key] = { label, size: [Math.round(v.width * k), Math.round(v.height * k)], safe: v.safe.map((n) => Math.round(n * k)) as Vec4 };
  };
  for (const d of DEVICES) {
    if (d.kind === 'free') continue;
    if (d.kind === 'ratio') { const v = deviceView(d.id)!; add(d.id, v, d.label + '（' + v.width + '×' + v.height + '）'); continue; }
    for (const o of ['landscape', 'portrait'] as const) {
      const v = deviceView(d.id, o)!;
      add(d.id + ':' + o, v, d.label.replace(/（.*$/, '') + (o === 'portrait' ? ' 竖屏' : ' 横屏') + '（' + v.ratio + '，' + Math.round(v.width * v.dpr) + '×' + Math.round(v.height * v.dpr) + '）');
    }
  }
  for (const [k, a] of Object.entries(ALIASES)) { const v = deviceView(a.id, a.orientation)!; add(k, v, (a.orientation === 'portrait' ? '手机竖屏' : '手机横屏') + '（同 iPhone 15）'); }
  return out;
}

/** 推荐方向（project.json 的 orientation）：any 表示都行 */
export type OrientationPref = 'landscape' | 'portrait' | 'any';
export function parseOrientationPref(v: unknown): OrientationPref {
  return v === 'landscape' || v === 'portrait' ? v : 'any';
}