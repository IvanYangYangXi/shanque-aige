// 极简 PNG 编解码（docs/03 第 4.3 节：16 位灰度高度图、RGBA 权重图）。
// 纯 TS，不依赖 DOM 和 Node：压缩/解压函数由调用方注入（Node 用 zlib，浏览器用 DecompressionStream）。

export type Inflate = (data: Uint8Array) => Uint8Array | Promise<Uint8Array>;
export type Deflate = (data: Uint8Array) => Uint8Array;

export interface PngImage {
  width: number;
  height: number;
  /** 1 灰度、2 灰度+透明、3 RGB、4 RGBA */
  channels: 1 | 2 | 3 | 4;
  bitDepth: 8 | 16;
  /** 行优先、通道交错；16 位时为 Uint16Array */
  data: Uint8Array | Uint16Array;
}

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
let crcTable: Uint32Array | null = null;
function crc32(buf: Uint8Array, start: number, end: number): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const CT: Record<number, 1 | 2 | 3 | 4> = { 0: 1, 4: 2, 2: 3, 6: 4 };
const CT_OF: Record<number, number> = { 1: 0, 2: 4, 3: 2, 4: 6 };

/** 编码 PNG。每行在 None / Sub / Up 三种滤波里选绝对值和最小的一种。 */
export function encodePng(img: PngImage, deflate: Deflate): Uint8Array {
  const { width: w, height: h, channels: ch, bitDepth: bd } = img;
  const bpp = ch * (bd / 8);
  const stride = w * bpp;
  const raw = new Uint8Array(stride * h);
  if (bd === 16) {
    const d = img.data as Uint16Array;
    for (let i = 0; i < d.length; i++) { raw[i * 2] = d[i]! >> 8; raw[i * 2 + 1] = d[i]! & 255; }
  } else raw.set(img.data as Uint8Array);
  const out = new Uint8Array((stride + 1) * h);
  const cand = [new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride)];
  for (let y = 0; y < h; y++) {
    const row = raw.subarray(y * stride, (y + 1) * stride);
    const up = y > 0 ? raw.subarray((y - 1) * stride, y * stride) : null;
    let best = 0, bestSum = Infinity;
    for (let f = 0; f < 3; f++) {
      const c = cand[f]!;
      let sum = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? row[i - bpp]! : 0, b = up ? up[i]! : 0;
        const v = (row[i]! - (f === 0 ? 0 : f === 1 ? a : b)) & 255;
        c[i] = v;
        sum += v < 128 ? v : 256 - v;
      }
      if (sum < bestSum) { bestSum = sum; best = f; }
    }
    out[y * (stride + 1)] = best;
    out.set(cand[best]!, y * (stride + 1) + 1);
  }
  const idat = deflate(out);
  const chunks: [string, Uint8Array][] = [];
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = bd; ihdr[9] = CT_OF[ch]!; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  chunks.push(['IHDR', ihdr], ['IDAT', idat], ['IEND', new Uint8Array(0)]);
  const total = 8 + chunks.reduce((s, [, d]) => s + 12 + d.length, 0);
  const buf = new Uint8Array(total);
  buf.set(SIG, 0);
  let p = 8;
  const bv = new DataView(buf.buffer);
  for (const [type, d] of chunks) {
    bv.setUint32(p, d.length);
    for (let i = 0; i < 4; i++) buf[p + 4 + i] = type.charCodeAt(i);
    buf.set(d, p + 8);
    bv.setUint32(p + 8 + d.length, crc32(buf, p + 4, p + 8 + d.length));
    p += 12 + d.length;
  }
  return buf;
}

/** 解码 PNG：支持 8/16 位的灰度、灰度+透明、RGB、RGBA，不支持调色板和隔行。 */
export async function decodePng(bytes: Uint8Array, inflate: Inflate): Promise<PngImage> {
  for (let i = 0; i < 8; i++) if (bytes[i] !== SIG[i]) throw new Error('不是 PNG 文件');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 8, w = 0, h = 0, bd = 8, ct = 0, interlace = 0;
  const idat: Uint8Array[] = [];
  while (p + 8 <= bytes.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(bytes[p + 4]!, bytes[p + 5]!, bytes[p + 6]!, bytes[p + 7]!);
    const data = bytes.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = dv.getUint32(p + 8); h = dv.getUint32(p + 12); bd = bytes[p + 16]!; ct = bytes[p + 17]!; interlace = bytes[p + 20]!; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  const ch = CT[ct];
  if (!ch) throw new Error('不支持的 PNG 颜色类型 ' + ct + '（只支持灰度、RGB、RGBA，不支持调色板）');
  if (bd !== 8 && bd !== 16) throw new Error('不支持的 PNG 位深 ' + bd + '（只支持 8 位和 16 位）');
  if (interlace) throw new Error('不支持隔行扫描的 PNG');
  const joined = new Uint8Array(idat.reduce((s, d) => s + d.length, 0));
  let o = 0;
  for (const d of idat) { joined.set(d, o); o += d.length; }
  const raw = await inflate(joined);
  const bpp = ch * (bd / 8);
  const stride = w * bpp;
  const px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]!;
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = px.subarray(y * stride, (y + 1) * stride);
    const up = y > 0 ? px.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? row[i - bpp]! : 0, b = up ? up[i]! : 0, c = up && i >= bpp ? up[i - bpp]! : 0;
      let v = src[i]!;
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      row[i] = v & 255;
    }
  }
  if (bd === 8) return { width: w, height: h, channels: ch, bitDepth: 8, data: px };
  const d16 = new Uint16Array(w * h * ch);
  for (let i = 0; i < d16.length; i++) d16[i] = (px[i * 2]! << 8) | px[i * 2 + 1]!;
  return { width: w, height: h, channels: ch, bitDepth: 16, data: d16 };
}

/** 取 PNG 的第一个通道，归一化到 0～1（高度图导入用） */
export function pngToGray01(img: PngImage): Float32Array {
  const n = img.width * img.height;
  const out = new Float32Array(n);
  const max = img.bitDepth === 16 ? 65535 : 255;
  for (let i = 0; i < n; i++) out[i] = img.data[i * img.channels]! / max;
  return out;
}
