// 资产管线测试素材（程序化生成，不依赖网络和第三方包）：球体 glb（可控面数、可带骨骼和动画）、png、wav、ogg、mp3 文件头。
// 用法：import { sphereGlb, png, wav, oggVorbis, mp3 } from './make-pipeline-assets.mjs'
import zlib from 'node:zlib';

/** UV 球：segments 越大面数越多（三角形数 ≈ 4 × segments²）。radius 米；skinned 时带 2 根骨骼和一个动画片段 */
export function sphereGlb({ segments = 8, radius = 0.5, name = 'Sphere', skinned = false, clip = 'Armature|Walk Cycle', yOffset = 0 } = {}) {
  const lat = segments, lon = segments * 2;
  const pos = [], nor = [], uv = [], idx = [];
  for (let i = 0; i <= lat; i++) {
    const th = (i / lat) * Math.PI;
    for (let j = 0; j <= lon; j++) {
      const ph = (j / lon) * Math.PI * 2;
      const n = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
      pos.push(n[0] * radius, n[1] * radius + yOffset, n[2] * radius); nor.push(...n); uv.push(j / lon, i / lat);
    }
  }
  for (let i = 0; i < lat; i++) for (let j = 0; j < lon; j++) {
    const a = i * (lon + 1) + j, b = a + lon + 1;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const vcount = pos.length / 3;
  const parts = [];
  const views = [];
  const accessors = [];
  let off = 0;
  const add = (typed, type, componentType, count, extra = {}) => {
    const buf = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const pad = (4 - (buf.length % 4)) % 4;
    views.push({ buffer: 0, byteOffset: off, byteLength: buf.length });
    parts.push(buf, Buffer.alloc(pad));
    off += buf.length + pad;
    accessors.push({ bufferView: views.length - 1, componentType, count, type, ...extra });
    return accessors.length - 1;
  };
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i++) { min[i % 3] = Math.min(min[i % 3], pos[i]); max[i % 3] = Math.max(max[i % 3], pos[i]); }
  const P = add(new Float32Array(pos), 'VEC3', 5126, vcount, { min, max });
  const N = add(new Float32Array(nor), 'VEC3', 5126, vcount);
  const T = add(new Float32Array(uv), 'VEC2', 5126, vcount);
  const I = add(new Uint32Array(idx), 'SCALAR', 5125, idx.length);
  const attributes = { POSITION: P, NORMAL: N, TEXCOORD_0: T };
  const gltf = { asset: { version: '2.0', generator: 'aige-test' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name, mesh: 0 }],
    meshes: [{ name, primitives: [{ attributes, indices: I, material: 0 }] }],
    materials: [{ name: name + '_Mat', pbrMetallicRoughness: { baseColorFactor: [0.8, 0.5, 0.3, 1], metallicFactor: 0, roughnessFactor: 0.6 } }] };
  if (skinned) {
    const j = new Uint8Array(vcount * 4); const w = new Float32Array(vcount * 4);
    for (let v = 0; v < vcount; v++) { const up = pos[v * 3 + 1] > yOffset; j[v * 4] = up ? 1 : 0; w[v * 4] = 1; }
    attributes.JOINTS_0 = add(j, 'VEC4', 5121, vcount);
    attributes.WEIGHTS_0 = add(w, 'VEC4', 5126, vcount);
    gltf.scenes[0].nodes = [0, 1];
    gltf.nodes[0].skin = 0;
    gltf.nodes.push({ name: 'Hips', children: [2], translation: [0, yOffset, 0] }, { name: 'Spine', translation: [0, radius * 0.5, 0] });
    gltf.skins = [{ joints: [1, 2], skeleton: 1 }];
    const times = add(new Float32Array([0, 0.5, 1]), 'SCALAR', 5126, 3, { min: [0], max: [1] });
    const s = Math.sin(0.2), c = Math.cos(0.2);
    const rots = add(new Float32Array([0, 0, 0, 1, 0, 0, s, c, 0, 0, 0, 1]), 'VEC4', 5126, 3);
    gltf.animations = [{ name: clip, samplers: [{ input: times, output: rots, interpolation: 'LINEAR' }], channels: [{ sampler: 0, target: { node: 2, path: 'rotation' } }] },
      { name: 'Idle', samplers: [{ input: times, output: rots, interpolation: 'LINEAR' }], channels: [{ sampler: 0, target: { node: 1, path: 'rotation' } }] }];
  }
  const bin = Buffer.concat(parts);
  gltf.buffers = [{ byteLength: bin.length }];
  gltf.bufferViews = views;
  gltf.accessors = accessors;
  let js = Buffer.from(JSON.stringify(gltf));
  js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const hdr = Buffer.alloc(12); hdr.writeUInt32LE(0x46546c67, 0); hdr.writeUInt32LE(2, 4); hdr.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  const ch = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.writeUInt32LE(type, 4); return b; };
  return Buffer.concat([hdr, ch(js.length, 0x4e4f534a), js, ch(bin.length, 0x004e4942), bin]);
}

const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };

/** w×h 的棋盘格 png；normal=true 时生成平的法线贴图颜色 (128,128,255) */
export function png(w, h, { normal = false } = {}) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const on = ((x >> 4) + (y >> 4)) & 1, o = y * (w * 4 + 1) + 1 + x * 4;
    if (normal) { raw[o] = 128 + (on ? 20 : -20); raw[o + 1] = 128; raw[o + 2] = 250; }
    else { raw[o] = on ? 240 : 60; raw[o + 1] = on ? 120 : 160; raw[o + 2] = on ? 60 : 220; }
    raw[o + 3] = 255;
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** 16 位 PCM 正弦波 wav */
export function wav(seconds = 1, channels = 1, rate = 22050, freq = 440) {
  const n = Math.round(seconds * rate), data = Buffer.alloc(n * channels * 2);
  for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) data.writeInt16LE(Math.round(Math.sin((i / rate) * freq * Math.PI * 2) * 8000 * Math.min(1, (n - i) / 2000)), (i * channels + c) * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * channels * 2, 28); h.writeUInt16LE(channels * 2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** 只有文件头的 Ogg Vorbis（识别页 + 最后一页的 granule），用来测时长解析；不能播放 */
export function oggVorbis(seconds = 2, channels = 2, rate = 44100) {
  const page = (granule, body, seq) => {
    const h = Buffer.alloc(27); h.write('OggS', 0); h[5] = seq === 0 ? 2 : 4; h.writeBigUInt64LE(BigInt(granule), 6); h.writeUInt32LE(1, 14); h.writeUInt32LE(seq, 18); h[26] = 1;
    return Buffer.concat([h, Buffer.from([body.length]), body]);
  };
  const id = Buffer.alloc(30); id[0] = 1; id.write('vorbis', 1); id[11] = channels; id.writeUInt32LE(rate, 12);
  return Buffer.concat([page(0, id, 0), page(Math.round(seconds * rate), Buffer.alloc(4), 1)]);
}

/** 只有帧头的 CBR mp3（MPEG1 Layer III 128kbps 44.1kHz 立体声），用来测时长解析；不能播放 */
export function mp3(seconds = 3) {
  const frameLen = Math.floor((144 * 128000) / 44100);
  const frames = Math.round((seconds * 44100) / 1152);
  const f = Buffer.alloc(frameLen); f[0] = 0xff; f[1] = 0xfb; f[2] = 0x90; f[3] = 0x00;
  return Buffer.concat(Array.from({ length: frames }, () => f));
}
