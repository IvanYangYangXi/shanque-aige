import { translate } from './i18n';
// three 贴图 → canvas（贴图查看器、缩略图、把模型内嵌贴图导出成 PNG）。
import { DataUtils, FloatType, HalfFloatType, type Texture } from 'three/webgpu';

export type Channel = 'rgba' | 'rgb' | 'r' | 'g' | 'b' | 'a';

export interface ToCanvasOptions {
  /** 最长边上限（缩略图用），不传保持原尺寸（最大 8192） */
  maxSize?: number;
  /** 上下翻转。glTF 贴图是 flipY=false，导出给 flipY=true 的加载器时要翻转 */
  flip?: boolean;
  /** 只取一个通道并写成灰度（导出单通道贴图用） */
  channel?: Exclude<Channel, 'rgba' | 'rgb'>;
}

/** 贴图是否有可以读取的图像（FBX 外部贴图找不到文件时没有） */
export function hasImage(t: Texture | null | undefined): boolean {
  const img = t?.image as { width?: number; height?: number } | undefined;
  return !!img && (img.width ?? 0) > 0 && (img.height ?? 0) > 0;
}

/** 浮点数据（HDR/EXR）简单色调映射成 8 位：Reinhard + sRGB 伽马 */
function floatToByte(v: number): number {
  const x = v / (1 + v);
  return Math.max(0, Math.min(255, Math.round(Math.pow(x, 1 / 2.2) * 255)));
}

export function textureToCanvas(t: Texture, o: ToCanvasOptions = {}): HTMLCanvasElement {
  const img = t.image as (CanvasImageSource & { width: number; height: number }) | { data: ArrayLike<number>; width: number; height: number };
  if (!hasImage(t)) throw new Error(translate('贴图没有图像数据') + (t.name ? '：' + t.name : ''));
  const w0 = img.width, h0 = img.height;
  const k = Math.min(1, (o.maxSize ?? 8192) / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * k)), h = Math.max(1, Math.round(h0 * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  if ('data' in img && img.data) {
    // DataTexture：Uint8 RGBA、Float32 或半精度浮点（HDR/EXR）
    const src = img.data;
    const n = w0 * h0;
    const stride = src.length / n;
    const full = ctx.createImageData(w0, h0);
    const half = t.type === HalfFloatType, flt = t.type === FloatType || half;
    for (let i = 0; i < n; i++) {
      for (let ch = 0; ch < 4; ch++) {
        let v = ch < stride ? Number(src[i * stride + ch]) : ch === 3 ? (flt ? 1 : 255) : 0;
        if (half) v = DataUtils.fromHalfFloat(v);
        full.data[i * 4 + ch] = flt ? (ch === 3 ? Math.round(Math.min(1, v) * 255) : floatToByte(v)) : v;
      }
    }
    const tmp = document.createElement('canvas');
    tmp.width = w0; tmp.height = h0;
    tmp.getContext('2d')!.putImageData(full, 0, 0);
    drawScaled(ctx, tmp, w, h, !!o.flip);
  } else {
    drawScaled(ctx, img as CanvasImageSource, w, h, !!o.flip);
  }
  if (o.channel) {
    const id = ctx.getImageData(0, 0, w, h);
    const off = { r: 0, g: 1, b: 2, a: 3 }[o.channel];
    for (let i = 0; i < id.data.length; i += 4) { const v = id.data[i + off]!; id.data[i] = id.data[i + 1] = id.data[i + 2] = v; id.data[i + 3] = 255; }
    ctx.putImageData(id, 0, 0);
  }
  return c;
}

function drawScaled(ctx: CanvasRenderingContext2D, src: CanvasImageSource, w: number, h: number, flip: boolean): void {
  ctx.save();
  if (flip) { ctx.translate(0, h); ctx.scale(1, -1); }
  ctx.drawImage(src, 0, 0, w, h);
  ctx.restore();
}

export function canvasToPngBlob(c: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error(translate('导出 PNG 失败')))), 'image/png'));
}

/** 通过 URL 加载图片（同源，canvas 不会被污染） */
export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(translate('图片加载失败：') + url));
    img.src = url;
  });
}