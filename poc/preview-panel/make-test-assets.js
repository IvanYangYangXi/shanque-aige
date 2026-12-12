// 生成拖拽测试用的 glb 与 png（无第三方依赖）
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const out = path.join(__dirname, 'test-assets'); fs.mkdirSync(out, { recursive: true });
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const pos = [], nor = [], idx = [];
[[0,0,1],[0,0,-1],[1,0,0],[-1,0,0],[0,1,0],[0,-1,0]].forEach((n, f) => {
  const a = Math.abs(n[1]) === 1 ? [0,0,1] : [0,1,0]; const u = cross(a, n), v = cross(n, u);
  [[-1,-1],[1,-1],[1,1],[-1,1]].forEach(([s, t]) => { for (let k = 0; k < 3; k++) pos.push(n[k] + u[k]*s + v[k]*t); nor.push(...n); });
  const b = f * 4; idx.push(b, b+1, b+2, b, b+2, b+3);
});
const bin = Buffer.concat([Buffer.from(new Float32Array(pos).buffer), Buffer.from(new Float32Array(nor).buffer), Buffer.from(new Uint16Array(idx).buffer)]);
const gltf = { asset: { version: '2.0', generator: 'poc' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'PocCube' }],
  meshes: [{ name: 'PocCube', primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
  materials: [{ name: 'Orange', pbrMetallicRoughness: { baseColorFactor: [1, 0.45, 0.1, 1], metallicFactor: 0, roughnessFactor: 0.6 } }],
  buffers: [{ byteLength: bin.length }],
  bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 288, target: 34962 }, { buffer: 0, byteOffset: 288, byteLength: 288, target: 34962 }, { buffer: 0, byteOffset: 576, byteLength: 72, target: 34963 }],
  accessors: [{ bufferView: 0, componentType: 5126, count: 24, type: 'VEC3', min: [-1,-1,-1], max: [1,1,1] }, { bufferView: 1, componentType: 5126, count: 24, type: 'VEC3' }, { bufferView: 2, componentType: 5123, count: 36, type: 'SCALAR' }] };
let js = Buffer.from(JSON.stringify(gltf)); js = Buffer.concat([js, Buffer.alloc((4 - js.length % 4) % 4, 0x20)]);
const binP = Buffer.concat([bin, Buffer.alloc((4 - bin.length % 4) % 4)]);
const hdr = Buffer.alloc(12); hdr.writeUInt32LE(0x46546C67, 0); hdr.writeUInt32LE(2, 4); hdr.writeUInt32LE(12 + 8 + js.length + 8 + binP.length, 8);
const ch = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.writeUInt32LE(type, 4); return b; };
fs.writeFileSync(path.join(out, 'poc-cube.glb'), Buffer.concat([hdr, ch(js.length, 0x4E4F534A), js, ch(binP.length, 0x004E4942), binP]));
// png
const T = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = b => { let c = 0xFFFFFFFF; for (const x of b) c = T[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
const W = 256, H = 256, raw = Buffer.alloc((W * 4 + 1) * H);
for (let y = 0; y < H; y++) { raw[y * (W * 4 + 1)] = 0; for (let x = 0; x < W; x++) { const on = ((x >> 5) + (y >> 5)) & 1, o = y * (W * 4 + 1) + 1 + x * 4; raw[o] = on ? 240 : 60; raw[o+1] = on ? 120 : 160; raw[o+2] = on ? 60 : 220; raw[o+3] = 255; } }
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
fs.writeFileSync(path.join(out, 'poc-checker.png'), png);
// 带内嵌贴图的 glb（UV + baseColorTexture），给界面测试的“模型材质槽 / 贴图查看器 / 转为可编辑材质”用
const uv = []; for (let f = 0; f < 6; f++) uv.push(0, 1, 1, 1, 1, 0, 0, 0);
const tBin = Buffer.concat([Buffer.from(new Float32Array(pos).buffer), Buffer.from(new Float32Array(nor).buffer), Buffer.from(new Float32Array(uv).buffer), Buffer.from(new Uint16Array(idx).buffer), png]);
const tGltf = { asset: { version: '2.0', generator: 'poc' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'PocTexturedCube' }],
  meshes: [{ name: 'PocTexturedCube', primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
  materials: [{ name: 'Checker', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.7 } }],
  textures: [{ sampler: 0, source: 0 }], samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
  images: [{ name: 'checker', bufferView: 4, mimeType: 'image/png' }],
  buffers: [{ byteLength: tBin.length }],
  bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 288, target: 34962 }, { buffer: 0, byteOffset: 288, byteLength: 288, target: 34962 }, { buffer: 0, byteOffset: 576, byteLength: 192, target: 34962 }, { buffer: 0, byteOffset: 768, byteLength: 72, target: 34963 }, { buffer: 0, byteOffset: 840, byteLength: png.length }],
  accessors: [{ bufferView: 0, componentType: 5126, count: 24, type: 'VEC3', min: [-1,-1,-1], max: [1,1,1] }, { bufferView: 1, componentType: 5126, count: 24, type: 'VEC3' }, { bufferView: 2, componentType: 5126, count: 24, type: 'VEC2' }, { bufferView: 3, componentType: 5123, count: 36, type: 'SCALAR' }] };
let tJs = Buffer.from(JSON.stringify(tGltf)); tJs = Buffer.concat([tJs, Buffer.alloc((4 - tJs.length % 4) % 4, 0x20)]);
const tBinP = Buffer.concat([tBin, Buffer.alloc((4 - tBin.length % 4) % 4)]);
const tHdr = Buffer.alloc(12); tHdr.writeUInt32LE(0x46546C67, 0); tHdr.writeUInt32LE(2, 4); tHdr.writeUInt32LE(12 + 8 + tJs.length + 8 + tBinP.length, 8);
fs.writeFileSync(path.join(out, 'poc-textured-cube.glb'), Buffer.concat([tHdr, ch(tJs.length, 0x4E4F534A), tJs, ch(tBinP.length, 0x004E4942), tBinP]));
console.log('ok', out);
