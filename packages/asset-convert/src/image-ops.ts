// 分享用的图片处理（docs/16）：按比例居中裁剪、缩放、编码 JPEG、生成占位封面、把二维码矩阵画成图片。
// 纯 JS（pngjs / jpeg-js），只在 Node（Core）里运行。
import jpeg from 'jpeg-js';
import { resizeRgba, type Rgba } from './media';

/** 居中裁剪成 aspect（宽/高），返回裁剪后的图（不缩放） */
export function cropToAspect(src: Rgba, aspect: number): Rgba {
  let w = src.width, h = Math.round(src.width / aspect);
  if (h > src.height) { h = src.height; w = Math.round(src.height * aspect); }
  w = Math.max(1, Math.min(w, src.width));
  h = Math.max(1, Math.min(h, src.height));
  const x0 = Math.floor((src.width - w) / 2), y0 = Math.floor((src.height - h) / 2);
  if (x0 === 0 && y0 === 0 && w === src.width && h === src.height) return src;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const s = ((y0 + y) * src.width + x0) * 4;
    out.set(src.data.subarray(s, s + w * 4), y * w * 4);
  }
  return { width: w, height: h, data: out };
}

/** 双线性缩放（放大时用；缩小用 resizeRgba 的盒式滤波更清晰） */
function bilinear(src: Rgba, w: number, h: number): Rgba {
  const out = new Uint8Array(w * h * 4);
  const sx = (src.width - 1) / Math.max(1, w - 1), sy = (src.height - 1) / Math.max(1, h - 1);
  for (let y = 0; y < h; y++) {
    const fy = y * sy, y0 = Math.floor(fy), y1 = Math.min(src.height - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = x * sx, x0 = Math.floor(fx), x1 = Math.min(src.width - 1, x0 + 1), tx = fx - x0;
      const a = (y0 * src.width + x0) * 4, b = (y0 * src.width + x1) * 4, c = (y1 * src.width + x0) * 4, d = (y1 * src.width + x1) * 4;
      const o = (y * w + x) * 4;
      for (let k = 0; k < 4; k++) {
        const top = src.data[a + k]! * (1 - tx) + src.data[b + k]! * tx;
        const bot = src.data[c + k]! * (1 - tx) + src.data[d + k]! * tx;
        out[o + k] = top * (1 - ty) + bot * ty;
      }
    }
  }
  return { width: w, height: h, data: out };
}

/** 裁剪成 w:h 的比例再缩放到 w×h（像 CSS object-fit: cover） */
export function coverFit(src: Rgba, w: number, h: number): Rgba {
  const c = cropToAspect(src, w / h);
  if (c.width === w && c.height === h) return c;
  return c.width >= w && c.height >= h ? resizeRgba(c, w, h) : bilinear(c, w, h);
}

/** 去掉透明通道（铺到底色上），JPEG 和小程序分享图都不支持透明 */
export function flatten(src: Rgba, bg: [number, number, number] = [17, 19, 23]): Rgba {
  const out = new Uint8Array(src.data.length);
  for (let i = 0; i < src.data.length; i += 4) {
    const a = src.data[i + 3]! / 255;
    out[i] = src.data[i]! * a + bg[0] * (1 - a);
    out[i + 1] = src.data[i + 1]! * a + bg[1] * (1 - a);
    out[i + 2] = src.data[i + 2]! * a + bg[2] * (1 - a);
    out[i + 3] = 255;
  }
  return { width: src.width, height: src.height, data: out };
}

export function encodeJpeg(img: Rgba, quality = 85): Uint8Array {
  const r = jpeg.encode({ width: img.width, height: img.height, data: Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength) }, quality);
  return new Uint8Array(r.data);
}

/** 没有截图时的占位封面：按名字算一个色相，画对角渐变和几块半透明方块（不含文字） */
export function placeholderCover(w: number, h: number, seed: string): Rgba {
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = hash % 360;
  const rgb = (hh: number, s: number, l: number): [number, number, number] => {
    const k = (n: number) => (n + hh / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [f(0) * 255, f(8) * 255, f(4) * 255];
  };
  const c0 = rgb(hue, 0.55, 0.32), c1 = rgb((hue + 40) % 360, 0.6, 0.16);
  const data = new Uint8Array(w * h * 4);
  const blocks = [[0.18, 0.55, 0.16], [0.42, 0.42, 0.22], [0.7, 0.6, 0.12]];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const t = (x / w + y / h) / 2;
    let r = c0[0] * (1 - t) + c1[0] * t, g = c0[1] * (1 - t) + c1[1] * t, b = c0[2] * (1 - t) + c1[2] * t;
    for (const [bx, by, bs] of blocks) {
      const s = bs! * Math.min(w, h);
      if (Math.abs(x - bx! * w) < s / 2 && Math.abs(y - by! * h) < s / 2) { r = r * 0.6 + 255 * 0.4; g = g * 0.6 + 255 * 0.4; b = b * 0.6 + 255 * 0.4; }
    }
    const o = (y * w + x) * 4;
    data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = 255;
  }
  return { width: w, height: h, data };
}

/** 二维码矩阵 → 黑白图（scale 像素一格，四周留 margin 格白边） */
export function qrToRgba(size: number, isDark: (r: number, c: number) => boolean, scale = 8, margin = 4): Rgba {
  const n = (size + margin * 2) * scale;
  const data = new Uint8Array(n * n * 4).fill(255);
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    if (!isDark(r, c)) continue;
    for (let y = 0; y < scale; y++) {
      const row = ((r + margin) * scale + y) * n;
      for (let x = 0; x < scale; x++) { const o = (row + (c + margin) * scale + x) * 4; data[o] = data[o + 1] = data[o + 2] = 0; }
    }
  }
  return { width: n, height: n, data };
}
