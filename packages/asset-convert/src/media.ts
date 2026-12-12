// 图片和音频的轻量解析（纯 JS，不依赖原生模块）：读尺寸、解码 png/jpg、缩放、读音频时长和声道。
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import type { AudioInfo } from '@aige/core';

export interface ImageSize { width: number; height: number; format: string }

/** 只读文件头拿到图片尺寸（png / jpg / webp / ktx2），认不出返回 null */
export function imageSize(b: Uint8Array): ImageSize | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { width: dv.getUint32(16), height: dv.getUint32(20), format: 'png' };
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let o = 2;
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) { o++; continue; }
      const m = b[o + 1]!;
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; }
      const len = dv.getUint16(o + 2);
      if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { width: dv.getUint16(o + 7), height: dv.getUint16(o + 5), format: 'jpeg' };
      o += 2 + len;
    }
    return null;
  }
  if (b.length >= 30 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
    const kind = ascii(b, 12, 4);
    if (kind === 'VP8 ') return { width: dv.getUint16(26, true) & 0x3fff, height: dv.getUint16(28, true) & 0x3fff, format: 'webp' };
    if (kind === 'VP8L') { const bits = dv.getUint32(21, true); return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, format: 'webp' }; }
    if (kind === 'VP8X') return { width: 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16)), height: 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16)), format: 'webp' };
  }
  if (b.length >= 28 && b[0] === 0xab && ascii(b, 1, 6) === 'KTX 20') return { width: dv.getUint32(20, true), height: dv.getUint32(24, true), format: 'ktx2' };
  return null;
}

const ascii = (b: Uint8Array, o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));

export interface Rgba { width: number; height: number; data: Uint8Array }

/** 解码 png / jpg 为 RGBA；webp 等其他格式返回 null（保留原图） */
export function decodeImage(b: Uint8Array): Rgba | null {
  const s = imageSize(b);
  if (s?.format === 'png') { const p = PNG.sync.read(Buffer.from(b)); return { width: p.width, height: p.height, data: new Uint8Array(p.data.buffer, p.data.byteOffset, p.data.byteLength) }; }
  if (s?.format === 'jpeg') { const j = jpeg.decode(b, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 1024 }); return { width: j.width, height: j.height, data: j.data as Uint8Array }; }
  return null;
}

/** 缩小（盒式滤波，按目标像素覆盖的源像素取平均） */
export function resizeRgba(src: Rgba, w: number, h: number): Rgba {
  if (w === src.width && h === src.height) return src;
  const out = new Uint8Array(w * h * 4);
  const sx = src.width / w, sy = src.height / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let r = 0, g = 0, bb = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1 && yy < src.height; yy++) for (let xx = x0; xx < x1 && xx < src.width; xx++) {
        const i = (yy * src.width + xx) * 4;
        r += src.data[i]!; g += src.data[i + 1]!; bb += src.data[i + 2]!; a += src.data[i + 3]!; n++;
      }
      const o = (y * w + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = bb / n; out[o + 3] = a / n;
    }
  }
  return { width: w, height: h, data: out };
}

export function encodePng(img: Rgba): Uint8Array {
  const p = new PNG({ width: img.width, height: img.height });
  Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength).copy(p.data);
  return new Uint8Array(PNG.sync.write(p));
}

export const isPot = (n: number) => n > 0 && (n & (n - 1)) === 0;

// ---------------- 音频 ----------------
/** 读取 wav / ogg（Vorbis、Opus）/ mp3 的时长、声道和采样率；解析失败返回 null */
export function audioInfo(b: Uint8Array, ext: string): AudioInfo | null {
  try {
    if (ext === '.wav') return wavInfo(b);
    if (ext === '.ogg') return oggInfo(b);
    if (ext === '.mp3') return mp3Info(b);
  } catch { /* 文件损坏 */ }
  return null;
}

/** wav 文件的 RIFF 格式标识（四个字节 57 41 56 45） */
const RIFF_WAV = String.fromCharCode(0x57, 0x41, 0x56, 0x45);

function wavInfo(b: Uint8Array): AudioInfo | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 4) !== RIFF_WAV) return null;
  let o = 12, channels = 0, rate = 0, byteRate = 0, dataLen = -1;
  while (o + 8 <= b.length) {
    const id = ascii(b, o, 4), len = dv.getUint32(o + 4, true);
    if (id === 'fmt ') { channels = dv.getUint16(o + 10, true); rate = dv.getUint32(o + 12, true); byteRate = dv.getUint32(o + 16, true); }
    if (id === 'data') { dataLen = Math.min(len, b.length - o - 8); break; }
    o += 8 + len + (len & 1);
  }
  if (!channels || !byteRate || dataLen < 0) return null;
  return { duration: round(dataLen / byteRate), channels, sampleRate: rate, codec: 'pcm' };
}

function oggInfo(b: Uint8Array): AudioInfo | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (ascii(b, 0, 4) !== 'OggS') return null;
  const segs = b[26]!;
  const body = 27 + segs;
  let channels = 0, rate = 0, codec = '', preSkip = 0;
  if (b[body] === 1 && ascii(b, body + 1, 6) === 'vorbis') { channels = b[body + 11]!; rate = dv.getUint32(body + 12, true); codec = 'vorbis'; }
  else if (ascii(b, body, 8) === 'OpusHead') { channels = b[body + 9]!; preSkip = dv.getUint16(body + 10, true); rate = 48000; codec = 'opus'; }
  else return null;
  // 最后一页的 granule position 就是总采样数
  let granule = 0;
  for (let o = b.length - 14; o >= 0; o--) {
    if (b[o] === 0x4f && b[o + 1] === 0x67 && b[o + 2] === 0x67 && b[o + 3] === 0x53) { granule = Number(dv.getBigUint64(o + 6, true)); break; }
  }
  const samples = Math.max(0, granule - preSkip);
  return { duration: round(samples / rate), channels, sampleRate: codec === 'opus' ? dv.getUint32(body + 12, true) || 48000 : rate, codec };
}

const MP3_RATES = [[11025, 12000, 8000], [0, 0, 0], [22050, 24000, 16000], [44100, 48000, 32000]];
const MP3_BITRATE_V1L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MP3_BITRATE_V2L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

function mp3Info(b: Uint8Array): AudioInfo | null {
  let o = 0;
  if (ascii(b, 0, 3) === 'ID3') o = 10 + ((b[6]! & 0x7f) << 21 | (b[7]! & 0x7f) << 14 | (b[8]! & 0x7f) << 7 | (b[9]! & 0x7f));
  for (; o + 4 < b.length; o++) if (b[o] === 0xff && (b[o + 1]! & 0xe0) === 0xe0) break;
  if (o + 4 >= b.length) return null;
  const ver = (b[o + 1]! >> 3) & 3, layer = (b[o + 1]! >> 1) & 3;
  if (ver === 1 || layer !== 1) return null; // 只认 MPEG Layer III
  const rate = MP3_RATES[ver]![(b[o + 2]! >> 2) & 3]!;
  const kbps = (ver === 3 ? MP3_BITRATE_V1L3 : MP3_BITRATE_V2L3)[b[o + 2]! >> 4] ?? 0;
  const mode = b[o + 3]! >> 6;
  const channels = mode === 3 ? 1 : 2;
  const spf = ver === 3 ? 1152 : 576;
  // Xing / Info 头里有总帧数（VBR）
  const side = ver === 3 ? (channels === 1 ? 17 : 32) : (channels === 1 ? 9 : 17);
  const x = o + 4 + side;
  const tag = ascii(b, x, 4);
  if ((tag === 'Xing' || tag === 'Info') && (b[x + 7]! & 1)) {
    const frames = new DataView(b.buffer, b.byteOffset).getUint32(x + 8);
    return { duration: round((frames * spf) / rate), channels, sampleRate: rate, codec: 'mp3' };
  }
  if (!kbps || !rate) return null;
  return { duration: round(((b.length - o) * 8) / (kbps * 1000)), channels, sampleRate: rate, codec: 'mp3' };
}

const round = (n: number) => Math.round(n * 1000) / 1000;