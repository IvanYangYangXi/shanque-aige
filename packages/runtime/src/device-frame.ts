// 设备预览的画面框（docs/05 第 3.2 节）：按设备比例留黑边居中、逻辑像素 + 缩放、安全区（CSS 变量给游戏 UI 和触屏控件）、
// 圆角 / 灵动岛 / 刘海 / 挖孔 / Home 条遮罩。编辑器视口和播放器（?device=）共用；截图时用 paintDeviceMask 把遮罩画上去。
import { fitDevice, type DeviceView } from '@aige/core';

export interface DeviceMaskOptions {
  /** 圆角、刘海 / 灵动岛、Home 条 */
  mask: boolean;
  /** 安全区虚线 */
  safeLines: boolean;
}

/** 在 2D 画布上画设备遮罩；scale = 画布像素 / 逻辑像素 */
export function paintDeviceMask(ctx: CanvasRenderingContext2D, v: DeviceView, scale: number, o: DeviceMaskOptions): void {
  const W = v.width * scale, H = v.height * scale;
  ctx.save();
  if (o.mask) {
    ctx.fillStyle = '#000';
    if (v.radius > 0) {
      const r = v.radius * scale;
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      roundRect(ctx, 0, 0, W, H, r);
      ctx.fill('evenodd');
    }
    const c = v.cutout;
    if (c) {
      ctx.beginPath();
      if (c.kind === 'hole') { ctx.arc((c.x + c.w / 2) * scale, (c.y + c.h / 2) * scale, (Math.min(c.w, c.h) / 2) * scale, 0, Math.PI * 2); }
      else roundRect(ctx, c.x * scale, c.y * scale, c.w * scale, c.h * scale, (Math.min(c.w, c.h) / 2) * scale);
      ctx.fill();
    }
    // Home 条：底部（横屏时也在底部）有安全区的设备
    if (v.safe[3] > 0 && v.kind === 'phone') {
      const bw = Math.min(134, v.width * 0.36) * scale, bh = 5 * scale;
      ctx.fillStyle = 'rgba(255,255,255,.78)';
      ctx.beginPath();
      roundRect(ctx, (W - bw) / 2, H - 8 * scale - bh, bw, bh, bh / 2);
      ctx.fill();
    }
  }
  if (o.safeLines && v.safe.some((n) => n > 0)) {
    const [l, t, r, b] = v.safe;
    ctx.strokeStyle = 'rgba(255,209,102,.85)';
    ctx.lineWidth = Math.max(1, 1.5 * scale);
    ctx.setLineDash([6 * scale, 4 * scale]);
    ctx.strokeRect(l * scale, t * scale, W - (l + r) * scale, H - (t + b) * scale);
  }
  ctx.restore();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const SAFE_VARS = ['--aige-safe-left', '--aige-safe-top', '--aige-safe-right', '--aige-safe-bottom'] as const;

export interface StageLayout { scale: number; left: number; top: number; width: number; height: number }

/**
 * 把舞台元素（里面是游戏画布、游戏 UI、触屏控件）摆成设备的样子：
 * - v = null（自由）：铺满。
 * - 比例预设（16:9 等）：按比例取最大的矩形居中，不缩放（画布按实际像素渲染）。
 * - 手机 / 平板：舞台大小 = 逻辑像素，用 transform 缩放到可用区域里居中（clientWidth 仍是逻辑像素，UI 按手机尺寸排版）。
 * 安全区写到 CSS 变量 --aige-safe-*（游戏 UI 的安全区探针读它），遮罩画到 maskCanvas 上。
 * area = 可用区域（相对舞台的父元素）：{ x, y, w, h }
 */
export function layoutDeviceStage(stage: HTMLElement, maskCanvas: HTMLCanvasElement | null, v: DeviceView | null, area: { x: number; y: number; w: number; h: number }, o: DeviceMaskOptions): StageLayout {
  const st = stage.style;
  for (const k of SAFE_VARS) st.removeProperty(k);
  if (!v) {
    Object.assign(st, { left: '0px', top: '0px', width: '100%', height: '100%', transform: '', borderRadius: '', boxShadow: '' });
    if (maskCanvas) maskCanvas.style.display = 'none';
    return { scale: 1, left: 0, top: 0, width: area.w, height: area.h };
  }
  if (v.kind === 'ratio') {
    const f = fitDevice(v, area.w, area.h, 100);
    const w = Math.max(1, Math.floor(f.width)), h = Math.max(1, Math.floor(f.height));
    Object.assign(st, { left: Math.round(area.x + (area.w - w) / 2) + 'px', top: Math.round(area.y + (area.h - h) / 2) + 'px', width: w + 'px', height: h + 'px', transform: '', borderRadius: '', boxShadow: '0 0 0 1px #3a404c' });
    if (maskCanvas) maskCanvas.style.display = 'none';
    return { scale: 1, left: area.x + (area.w - w) / 2, top: area.y + (area.h - h) / 2, width: w, height: h };
  }
  const f = fitDevice(v, area.w, area.h, 1);
  Object.assign(st, {
    left: Math.round(area.x + f.left) + 'px', top: Math.round(area.y + f.top) + 'px', width: v.width + 'px', height: v.height + 'px',
    transformOrigin: '0 0', transform: 'scale(' + f.scale + ')',
    borderRadius: o.mask && v.radius ? v.radius + 'px' : '', boxShadow: '0 0 0 ' + Math.max(2, Math.round(3 / f.scale)) + 'px #2a2f38',
  });
  SAFE_VARS.forEach((k, i) => st.setProperty(k, v.safe[i] + 'px'));
  if (maskCanvas) {
    const k = 2;
    if (maskCanvas.width !== v.width * k || maskCanvas.height !== v.height * k) { maskCanvas.width = v.width * k; maskCanvas.height = v.height * k; }
    const ctx = maskCanvas.getContext('2d');
    if (ctx) { ctx.clearRect(0, 0, maskCanvas.width, maskCanvas.height); paintDeviceMask(ctx, v, k, { mask: o.mask, safeLines: o.safeLines }); }
    maskCanvas.style.display = o.mask || o.safeLines ? '' : 'none';
  }
  return { scale: f.scale, left: area.x + f.left, top: area.y + f.top, width: f.width, height: f.height };
}
