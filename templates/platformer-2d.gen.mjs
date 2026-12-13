// 生成 templates/platformer-2d（2D 平台跳跃模板，docs/14）的白盒资产、关卡、配表、界面。改内容时改这里再运行：
//   node templates/platformer-2d.gen.mjs
// 图块集和精灵图都是程序画的像素图（PNG，不联网下载）。scripts/ 下的 game.ts、bot.ts 是手写的（不由这个脚本生成）。
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'platformer-2d');
const ENC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
let seq = 0;
const id = (k) => { let n = ++seq + 7000, s = ''; for (let i = 0; i < 26; i++) { s = ENC[n % 32] + s; n = Math.floor(n / 32); } return k + '_' + s; };
const write = (rel, data) => { const f = path.join(OUT, rel); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, typeof data === 'string' || data instanceof Uint8Array ? data : JSON.stringify(data, null, 2) + '\n'); };
const T = (pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1]) => ({ pos, rot, scale });

// ---------------- PNG ----------------
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'ascii'); Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function png(w, h, px) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(px.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
class Img {
  constructor(w, h) { this.w = w; this.h = h; this.px = new Uint8Array(w * h * 4); }
  set(x, y, c) { if (x < 0 || y < 0 || x >= this.w || y >= this.h || !c) return; const i = (y * this.w + x) * 4; const v = hex(c); this.px[i] = v[0]; this.px[i + 1] = v[1]; this.px[i + 2] = v[2]; this.px[i + 3] = v[3]; }
  rect(x, y, w, h, c) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c); }
  circle(cx, cy, rx, ry, c) { for (let y = Math.floor(cy - ry); y <= cy + ry; y++) for (let x = Math.floor(cx - rx); x <= cx + rx; x++) if (((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 <= 1) this.set(x, y, c); }
  encode() { return png(this.w, this.h, this.px); }
}
function hex(c) { const s = c.replace('#', ''); return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16), s.length >= 8 ? parseInt(s.slice(6, 8), 16) : 255]; }
let rs = 12345;
const rnd = () => { rs = (rs * 1103515245 + 12345) & 0x7fffffff; return rs / 0x7fffffff; };
const pick = (a) => a[Math.floor(rnd() * a.length)];

// ---------------- 图块集：8 列 × 5 行，每格 16 像素 ----------------
// 0～15 单独的图块；16～31 草地规则图块（16 格模板：序号 = 16 + 掩码，掩码 上 1、右 2、下 4、左 8）；32、33 草坡（右上 / 左上）
const TS = 16;
const tiles = new Img(8 * TS, 5 * TS);
const at = (t) => [(t % 8) * TS, Math.floor(t / 8) * TS];
const fillNoise = (t, cols, y0 = 0, y1 = TS) => { const [ox, oy] = at(t); for (let y = y0; y < y1; y++) for (let x = 0; x < TS; x++) tiles.set(ox + x, oy + y, pick(cols)); };
// 0 草地顶
fillNoise(0, ['#8b5a2b', '#7a4e24', '#94622f']);
{ const [ox, oy] = at(0); for (let x = 0; x < TS; x++) { const d = 4 + (x % 3 === 0 ? 1 : 0); for (let y = 0; y < d; y++) tiles.set(ox + x, oy + y, pick(['#4caf50', '#43a047', '#66bb6a'])); } }
// 1 泥土
fillNoise(1, ['#8b5a2b', '#7a4e24', '#94622f', '#6d4420']);
// 2 石块
fillNoise(2, ['#8e8e8e', '#9e9e9e', '#858585']);
{ const [ox, oy] = at(2); tiles.rect(ox, oy, TS, 1, '#bdbdbd'); tiles.rect(ox, oy + TS - 1, TS, 1, '#616161'); tiles.rect(ox, oy, 1, TS, '#b0b0b0'); tiles.rect(ox + TS - 1, oy, 1, TS, '#5e5e5e'); }
// 3 砖块
{ const [ox, oy] = at(3); tiles.rect(ox, oy, TS, TS, '#b5533c'); for (let r = 0; r < 4; r++) { tiles.rect(ox, oy + r * 4 + 3, TS, 1, '#7d3526'); const off = r % 2 ? 0 : 4; for (let k = 0; k < 2; k++) tiles.rect(ox + off + k * 8, oy + r * 4, 1, 3, '#7d3526'); } }
// 4 木板（单向平台）：上面 5 像素
{ const [ox, oy] = at(4); tiles.rect(ox, oy, TS, 5, '#c58b4a'); tiles.rect(ox, oy, TS, 1, '#e0b07a'); tiles.rect(ox, oy + 4, TS, 1, '#8a5a2b'); tiles.rect(ox + 2, oy + 5, 2, 4, '#8a5a2b'); tiles.rect(ox + 12, oy + 5, 2, 4, '#8a5a2b'); }
// 5 尖刺（不碰撞，脚本按标签 hazard 处理）
{ const [ox, oy] = at(5); for (let s = 0; s < 4; s++) for (let y = 0; y < 8; y++) for (let x = 0; x < 4; x++) if (Math.abs(x - 1.5) <= y / 4) tiles.set(ox + s * 4 + x, oy + 8 + y, y < 2 ? '#eeeeee' : '#9e9e9e'); }
// 6 草丛（装饰）
{ const [ox, oy] = at(6); tiles.circle(ox + 5, oy + 13, 5, 4, '#2e7d32'); tiles.circle(ox + 11, oy + 12, 5, 5, '#388e3c'); tiles.circle(ox + 8, oy + 11, 3, 3, '#4caf50'); }
// 7 小花（装饰）
{ const [ox, oy] = at(7); tiles.rect(ox + 7, oy + 9, 1, 7, '#2e7d32'); tiles.circle(ox + 7.5, oy + 8, 2.5, 2.5, '#f06292'); tiles.set(ox + 7, oy + 8, '#fff176'); }
// 8 深色泥土（地下）
fillNoise(8, ['#5d3a1a', '#6d4420', '#553515']);
// 9 铁箱
{ const [ox, oy] = at(9); tiles.rect(ox, oy, TS, TS, '#607d8b'); tiles.rect(ox + 1, oy + 1, TS - 2, TS - 2, '#78909c'); for (let i = 2; i < 14; i++) { tiles.set(ox + i, oy + i, '#546e7a'); tiles.set(ox + 15 - i, oy + i, '#546e7a'); } }
// 10 路牌（装饰）
{ const [ox, oy] = at(10); tiles.rect(ox + 7, oy + 6, 2, 10, '#8a5a2b'); tiles.rect(ox + 2, oy + 2, 12, 6, '#c58b4a'); tiles.rect(ox + 4, oy + 4, 8, 1, '#5d3a1a'); }
// 11 石块顶（草）
fillNoise(11, ['#8e8e8e', '#9e9e9e', '#858585']);
{ const [ox, oy] = at(11); for (let x = 0; x < TS; x++) for (let y = 0; y < 3 + (x % 4 === 1 ? 1 : 0); y++) tiles.set(ox + x, oy + y, pick(['#4caf50', '#66bb6a'])); }
// 16～31 草地规则图块：泥土底，没有上邻居的画草顶，没有左 / 右 / 下邻居的画深色边
const GRASS = ['#4caf50', '#43a047', '#66bb6a'], EDGE = '#5d3a1a';
for (let m = 0; m < 16; m++) {
  const t = 16 + m;
  fillNoise(t, ['#8b5a2b', '#7a4e24', '#94622f', '#6d4420']);
  const [ox, oy] = at(t);
  if (!(m & 2)) tiles.rect(ox + TS - 2, oy, 2, TS, EDGE);
  if (!(m & 8)) tiles.rect(ox, oy, 2, TS, EDGE);
  if (!(m & 4)) tiles.rect(ox, oy + TS - 2, TS, 2, EDGE);
  if (!(m & 1)) for (let x = 0; x < TS; x++) { const d = 4 + (x % 3 === 0 ? 1 : 0); for (let y = 0; y < d; y++) tiles.set(ox + x, oy + y, pick(GRASS)); }
}
// 32 草坡（往右升高：实心在左下到右上的对角线下方）、33 草坡（往左升高）
for (const [t, right] of [[32, true], [33, false]]) {
  const [ox, oy] = at(t);
  for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
    const h = right ? x + 1 : TS - x; // 这一列的实心高度（像素，从下往上）
    const fromTop = TS - 1 - y;      // 这个像素离底边的距离
    if (fromTop >= h) continue;
    tiles.set(ox + x, oy + y, h - fromTop <= 4 ? pick(GRASS) : pick(['#8b5a2b', '#7a4e24', '#94622f']));
  }
}
write('assets/tilesets/tiles.png', tiles.encode());

// ---------------- 精灵 ----------------
// 玩家：4 列 × 2 行，16×16；0-1 待机、2-5 跑、6 跳、7 落
const player = new Img(64, 32);
for (let f = 0; f < 8; f++) {
  const ox = (f % 4) * 16, oy = Math.floor(f / 4) * 16;
  const bob = f === 1 ? 1 : 0, run = f >= 2 && f <= 5 ? f - 2 : -1;
  const by = 3 + bob + (f === 6 ? -1 : 0);
  player.rect(ox + 3, oy + by, 10, 9, '#ff8a3d'); // 身体
  player.rect(ox + 3, oy + by, 10, 2, '#ffa766');
  player.set(ox + 4, oy + by - 1, '#ff8a3d'); player.set(ox + 11, oy + by - 1, '#ff8a3d'); // 耳朵
  player.set(ox + 4, oy + by - 2, '#ff8a3d'); player.set(ox + 11, oy + by - 2, '#ff8a3d');
  player.rect(ox + 8, oy + by + 3, 2, 2, '#1b1b1b'); player.rect(ox + 11, oy + by + 3, 1, 2, '#1b1b1b'); // 眼睛（朝右）
  player.rect(ox + 1, oy + by + 5, 2, 1, '#ff8a3d'); player.set(ox + 0, oy + by + 4, '#ff8a3d'); // 尾巴
  const legs = run < 0 ? [[4, 0], [10, 0]] : [[4 + [0, 1, 0, -1][run], [0, 1, 0, 1][run]], [10 + [0, -1, 0, 1][run], [1, 0, 1, 0][run]]];
  if (f === 6) { legs[0] = [5, -1]; legs[1] = [9, -1]; }
  for (const [lx, ly] of legs) player.rect(ox + lx, oy + by + 9 - ly, 2, 3 + ly - (f === 7 ? 1 : 0), '#d9692a');
}
write('assets/sprites/player.png', player.encode());
// 金币：4 帧 16×16
const coin = new Img(64, 16);
[6, 4, 1.6, 4].forEach((rx, f) => { coin.circle(f * 16 + 8, 8, rx, 6, '#f5b400'); coin.circle(f * 16 + 8, 8, Math.max(0.6, rx - 1.5), 4.5, '#ffd54f'); if (rx > 2) coin.rect(f * 16 + 7, 5, 1, 6, '#f5b400'); });
write('assets/sprites/coin.png', coin.encode());
// 史莱姆（巡逻的敌人）：2 帧 16×16
const slime = new Img(32, 16);
[[6.5, 5], [7.5, 4]].forEach(([rx, ry], f) => { slime.circle(f * 16 + 8, 16 - ry, rx, ry, '#7e57c2'); slime.circle(f * 16 + 8, 15 - ry, rx - 1.5, ry - 1.5, '#9575cd'); slime.rect(f * 16 + 9, 16 - ry - 1, 1, 2, '#1b1b1b'); slime.rect(f * 16 + 12, 16 - ry - 1, 1, 2, '#1b1b1b'); });
write('assets/sprites/slime.png', slime.encode());
// 终点旗：2 帧 16×32
const flag = new Img(32, 32);
for (let f = 0; f < 2; f++) { flag.rect(f * 16 + 2, 2, 2, 30, '#eeeeee'); flag.rect(f * 16 + 1, 31, 4, 1, '#9e9e9e'); for (let y = 0; y < 8; y++) for (let x = 0; x < 10; x++) flag.set(f * 16 + 4 + x, 3 + y + (f ? (x > 5 ? 1 : 0) : (x > 5 ? -1 : 0)) + 1, (x + y) % 4 < 2 ? '#e53935' : '#ffffff'); }
write('assets/sprites/flag.png', flag.encode());
// 远景山：128×32（上方透明）
const hills = new Img(128, 32);
for (let x = 0; x < 128; x++) { const h = 14 + Math.round(8 * Math.sin(x / 9) + 5 * Math.sin(x / 4.3 + 1)); for (let y = 32 - h; y < 32; y++) hills.set(x, y, y < 32 - h + 2 ? '#8fd18f' : '#6dbb7c'); }
write('assets/sprites/hills.png', hills.encode());
// 云：32×16
const cloud = new Img(32, 16);
cloud.circle(10, 10, 7, 5, '#ffffff'); cloud.circle(19, 8, 8, 6, '#ffffff'); cloud.circle(25, 11, 6, 4, '#ffffff'); cloud.rect(6, 13, 22, 2, '#e3f2fd');
write('assets/sprites/cloud.png', cloud.encode());
// 摆锤：带刺铁球 16×16、铁链 4×16（竖直平铺）
const mace = new Img(16, 16);
for (const [x, y] of [[8, 0], [8, 15], [0, 8], [15, 8], [2, 2], [13, 2], [2, 13], [13, 13]]) mace.rect(x - (x > 8 ? 1 : 0), y - (y > 8 ? 1 : 0), 2, 2, '#cfd8dc');
mace.circle(8, 8, 5.5, 5.5, '#455a64'); mace.circle(7, 7, 3, 3, '#607d8b'); mace.set(6, 5, '#b0bec5');
write('assets/sprites/mace.png', mace.encode());
const chain = new Img(4, 16);
for (let y = 0; y < 16; y += 4) { chain.rect(0, y, 4, 3, '#78909c'); chain.rect(1, y + 1, 2, 1, '#37474f'); }
write('assets/sprites/chain.png', chain.encode());

// ---------------- meta ----------------
const AT = '2026-12-13T00:00:00+08:00';
const meta = (type, extra = {}) => ({ format: 'aige.meta/1', guid: id('a'), type, ...extra, tags: [], source: { kind: 'created', tool: 'platformer-2d.gen.mjs', at: AT } });
const texMeta = () => meta('texture', { preset: 'pixel', import: { texture: { maxSize: 2048, compress: 'none', filter: 'nearest' } } });
const G = {};
for (const [k, f] of [['tiles', 'assets/tilesets/tiles.png'], ['player', 'assets/sprites/player.png'], ['coin', 'assets/sprites/coin.png'], ['slime', 'assets/sprites/slime.png'], ['flag', 'assets/sprites/flag.png'], ['hills', 'assets/sprites/hills.png'], ['cloud', 'assets/sprites/cloud.png'], ['mace', 'assets/sprites/mace.png'], ['chain', 'assets/sprites/chain.png']]) {
  const m = texMeta(); G[k] = m.guid; write(f + '.meta', m);
}
const tsMeta = meta('tileset'); G.tileset = tsMeta.guid;
write('assets/tilesets/tiles.tileset.json.meta', tsMeta);
write('assets/tilesets/tiles.tileset.json', {
  format: 'aige.tileset/1', texture: G.tiles, tileSize: [16, 16], columns: 8, count: 40, margin: 0, spacing: 0, collide: 'solid',
  tiles: {
    0: { name: '草地', tags: ['ground'] }, 1: { name: '泥土' }, 2: { name: '石块' }, 3: { name: '砖块' },
    4: { name: '木板平台', collide: 'oneway', tags: ['platform'] }, 5: { name: '尖刺', collide: 'none', tags: ['hazard'] },
    6: { name: '草丛', collide: 'none', tags: ['deco'] }, 7: { name: '小花', collide: 'none', tags: ['deco'] }, 8: { name: '深色泥土' },
    9: { name: '铁箱' }, 10: { name: '路牌', collide: 'none', tags: ['deco'] }, 11: { name: '石块草顶', tags: ['ground'] },
    12: { collide: 'none' }, 13: { collide: 'none' }, 14: { collide: 'none' }, 15: { collide: 'none' },
    ...Object.fromEntries(Array.from({ length: 16 }, (_, m) => [16 + m, { name: '草地 ' + m, tags: ['ground'] }])),
    32: { name: '草坡（往右升高）', shape: 'slopeRight', tags: ['ground'] }, 33: { name: '草坡（往左升高）', shape: 'slopeLeft', tags: ['ground'] },
    34: { collide: 'none' }, 35: { collide: 'none' }, 36: { collide: 'none' }, 37: { collide: 'none' }, 38: { collide: 'none' }, 39: { collide: 'none' },
  },
  // 规则图块：编辑器 Tilemap 面板选“grass”画地形，或 tilemap_edit(ops=[{ op: "rule", rule: "grass", rect: [...] }])
  rules: [{ name: 'grass', template: '16', tiles: Array.from({ length: 16 }, (_, m) => 16 + m) }],
});

// ---------------- 关卡 ----------------
// 地面顶面 y=0（地面格子 y=-1）。从左到右：起点 → 台阶 → 坑 → 单向平台和史莱姆 → 尖刺 → 台阶上高地 → 坑 → 终点
// 地形用规则图块（grass，16 格模板）自动拼接：先标出哪些格子是“地”，再按上下左右邻居选图块（和编辑器 / tilemap_edit 的 rule 一样）
const ground = new Map(), deco = new Map(), walls = new Map();
const land = new Set();
const put = (m, x, y, t) => m.set(x + ',' + y, t);
const column = (x, top) => { for (let y = top - 1; y >= -4; y--) land.add(x + ',' + y); };
for (let x = -6; x <= 20; x++) column(x, 0);
column(12, 1); column(13, 1);                    // 小土坡（高 1，两边是斜坡）
put(ground, 11, 0, 32); put(ground, 14, 0, 33);
for (let x = 24; x <= 46; x++) column(x, 0);     // 坑 21～23
for (let x = 30; x <= 33; x++) put(ground, x, 2, 4); // 单向平台（顶面 y=3）
for (let x = 49; x <= 56; x++) column(x, 0);     // 坑 47～48 底下是尖刺
put(ground, 47, -1, 5); put(ground, 48, -1, 5); for (const x of [47, 48]) for (let y = -2; y >= -4; y--) put(ground, x, y, 8);
column(56, 1); put(ground, 55, 0, 32); put(ground, 56, 1, 32); // 两格斜坡上高地
for (let x = 57; x <= 70; x++) column(x, 2);
for (let x = 74; x <= 92; x++) column(x, 0);     // 坑 71～73
for (const k of land) {
  const [x, y] = k.split(',').map(Number);
  const has = (dx, dy) => land.has((x + dx) + ',' + (y + dy));
  put(ground, x, y, 16 + (has(0, 1) ? 1 : 0) + (has(1, 0) ? 2 : 0) + (has(0, -1) ? 4 : 0) + (has(-1, 0) ? 8 : 0));
}
for (let y = -4; y <= 8; y++) { put(walls, -7, y, 2); put(walls, 93, y, 2); } // 两端的墙（单独一个图层）
for (const [x, t] of [[-3, 6], [3, 7], [9, 10], [17, 6], [27, 7], [40, 6], [52, 7], [62, 6], [66, 7], [78, 6], [83, 7]]) put(deco, x, x >= 57 && x <= 70 ? 2 : 0, t);
const rows = (m) => {
  const byY = new Map();
  for (const [k, t] of m) { const [x, y] = k.split(',').map(Number); (byY.get(y) ?? byY.set(y, new Map()).get(y)).set(x, t); }
  const out = {};
  for (const y of [...byY.keys()].sort((a, b) => b - a)) { const r = byY.get(y); const xs = [...r.keys()].sort((a, b) => a - b); const toks = []; for (let x = xs[0]; x <= xs.at(-1); x++) toks.push(r.has(x) ? String(r.get(x)) : '.'); out['y' + y] = xs[0] + ': ' + toks.join(' '); }
  return out;
};

const sprite = (texture, o = {}) => ({ texture, grid: [1, 1], frame: 0, size: [0, 0], pivot: [0.5, 0], color: '#ffffff', opacity: 1, flipX: false, flipY: false, sortingLayer: 'default', order: 0, ...o });
const clips = (list) => ({ clips: list, clip: list[0].name, playing: true, speed: 1 });
const ents = [];
const E = (name, components, extra = {}) => { const e = { id: id('e'), name, parent: null, ...extra, components }; ents.push(e); return e; };

E('主相机', { Transform: T([2, 4, 0]), Camera2D: { height: 12, zoom: 1, follow: 'Player', offset: [0, 1.5], smoothing: 6, deadZone: [2, 1.5], bounded: true, min: [-7, -4], max: [94, 24], pixelSnap: true, main: true } });
E('远山', { Transform: T([20, -1, -5], [0, 0, 0], [1, 1, 1]), Sprite: sprite(G.hills, { size: [44, 9], pivot: [0.5, 0], sortingLayer: 'background', color: '#d8f0dc' }), Parallax: { factor: [0.3, 0.6] } }, { folder: '背景' });
E('远山2', { Transform: T([84, -1, -5]), Sprite: sprite(G.hills, { size: [44, 9], pivot: [0.5, 0], sortingLayer: 'background', color: '#d8f0dc', flipX: true }), Parallax: { factor: [0.3, 0.6] } }, { folder: '背景' });
for (const [i, [x, y, s]] of [[0, [4, 9, 2]], [1, [22, 11, 3]], [2, [45, 8, 2]], [3, [66, 10, 3]], [4, [88, 9, 2]]].map(([i, v]) => [i, v])) E('云' + (i + 1), { Transform: T([x, y, -4], [0, 0, 0], [s, s, 1]), Sprite: sprite(G.cloud, { size: [2, 1], pivot: [0.5, 0.5], sortingLayer: 'background', order: 1, opacity: 1 }), Parallax: { factor: [0.15, 0.4] } }, { folder: '背景' });
E('Level', { Transform: T([0, 0, 0]), Tilemap: { tileset: G.tileset, cellSize: [1, 1], layers: [
  { name: 'ground', z: 0, collide: true, visible: true, tint: '#ffffff', rows: rows(ground) },
  { name: 'walls', z: 0, collide: true, visible: true, tint: '#ffffff', rows: rows(walls) },
  { name: 'deco', z: -0.5, collide: false, visible: true, tint: '#ffffff', rows: rows(deco) },
] } });
E('Player', {
  Transform: T([1, 0, 1]),
  Sprite: sprite(G.player, { grid: [4, 2], size: [1, 1], sortingLayer: 'front' }),
  SpriteAnimator: clips([
    { name: 'idle', frames: [0, 1], fps: 3, loop: true, events: [] },
    { name: 'run', frames: [2, 3, 4, 5], fps: 12, loop: true, events: [{ frame: 1, name: 'step' }, { frame: 3, name: 'step' }] },
    { name: 'jump', frames: [6], fps: 1, loop: false, events: [] },
    { name: 'fall', frames: [7], fps: 1, loop: false, events: [] },
  ]),
  Collider2D: { shape: 'box', size: [0.7, 0.85], offset: [0, 0.425], points: [], friction: 0, restitution: 0, sensor: false, oneWay: false },
  CharacterController2D: { gravity: 38, maxFallSpeed: 22, maxSlope: 46, snapToGround: 0.15, skin: 0.02 },
  PlayerControl: {},
}, { tags: ['player'] });
E('出生点', { Transform: T([1, 0.5, 0]), SpawnPoint: { name: 'start' } });
// 金币：仅触发的圆形碰撞体，玩家碰到时脚本收到 aige.collision2d.enter 事件
const coinAt = [[5, 0.6], [6, 0.6], [7, 0.6], [12.5, 2.2], [22, 2.6], [27, 2.5], [31, 3.6], [32, 3.6], [37, 0.6], [43, 0.6], [47.5, 2.4], [57.5, 3.6], [63, 2.6], [65, 2.6], [72, 4.4], [80, 0.6], [82, 0.6]];
const coinCol = { shape: 'circle', size: [0.6, 0.6], offset: [0, 0], points: [], friction: 0, restitution: 0, sensor: true, oneWay: false };
coinAt.forEach(([x, y], i) => E('Coin' + (i + 1), { Transform: T([x, y, 0.5]), Sprite: sprite(G.coin, { grid: [4, 1], pivot: [0.5, 0.5], size: [0.75, 0.75], order: 2 }), SpriteAnimator: clips([{ name: 'spin', frames: [0, 1, 2, 3], fps: 8, loop: true, events: [] }]), Collider2D: coinCol, Coin: { value: 1 } }, { folder: '收集物', tags: ['coin'] }));
// 摆锤（转轴关节）：铁球是 dynamic 刚体 + 仅触发碰撞体，Joint2D(revolute) 连到世界上的枢轴 (27, 6.5)，开始时偏 60° 自己摆；
// 碰到玩家（hazard 标签）让玩家重生。铁链是铁球的子实体，跟着转
const PIV = [27, 6.5], LEN = 2.6, A0 = 60 * Math.PI / 180;
const bob = [PIV[0] + LEN * Math.sin(A0), PIV[1] - LEN * Math.cos(A0)];
const r4 = (n) => Math.round(n * 1e4) / 1e4;
const maceEnt = E('Mace', {
  Transform: T([r4(bob[0]), r4(bob[1]), 0.6]),
  Sprite: sprite(G.mace, { pivot: [0.5, 0.5], size: [0.9, 0.9], order: 3 }),
  RigidBody2D: { type: 'dynamic', mass: 4, linearDamping: 0, gravityScale: 1, lockRotation: false, ccd: false },
  Collider2D: { shape: 'circle', size: [0.75, 0.75], offset: [0, 0], points: [], friction: 0, restitution: 0, sensor: true, oneWay: false },
  Joint2D: { type: 'revolute', target: '', anchor: [r4(PIV[0] - bob[0]), r4(PIV[1] - bob[1])], targetAnchor: [0, 0], axis: [0, 1], limitsEnabled: false, limits: [0, 0], length: 0, stiffness: 0, damping: 0, motorSpeed: 0, collideConnected: false },
}, { folder: '机关', tags: ['hazard'] });
// 铁链：在铁球本地坐标里从铁球指向枢轴（铁球没有转动时），长 LEN
E('MaceChain', { Transform: T([r4((PIV[0] - bob[0]) / 2), r4((PIV[1] - bob[1]) / 2), -0.05], [0, 0, r4(A0 * 180 / Math.PI)]), Sprite: sprite(G.chain, { pivot: [0.5, 0.5], size: [0.25, LEN - 0.3], order: 2 }) }, { parent: maceEnt.id });
E('MacePivot', { Transform: T([PIV[0], PIV[1], 0.55]), Sprite: sprite(G.chain, { pivot: [0.5, 0.5], size: [0.4, 0.4], order: 4, color: '#b0bec5' }) }, { folder: '机关' });
[[36, 34, 44, 2.2], [78, 76, 86, 2.6]].forEach(([x, a, b, s], i) => E('Slime' + (i + 1), { Transform: T([x, 0, 0.8]), Sprite: sprite(G.slime, { grid: [2, 1], size: [1, 1] }), SpriteAnimator: clips([{ name: 'wobble', frames: [0, 1], fps: 4, loop: true, events: [] }]), Patrol: { min: a, max: b, speed: s, dir: 1 } }, { folder: '敌人', tags: ['hazard'] }));
E('Goal', { Transform: T([88, 0, 0.2]), Sprite: sprite(G.flag, { grid: [2, 1], size: [1, 2] }), SpriteAnimator: clips([{ name: 'wave', frames: [0, 1], fps: 3, loop: true, events: [] }]), Goal: { reached: false } }, { tags: ['goal'] });

if (existsSync(path.join(OUT, 'scenes'))) rmSync(path.join(OUT, 'scenes'), { recursive: true });
write('scenes/main.scene.json', { format: 'aige.scene/1', id: id('s'), settings: { background: '#7ec8f0', outlinerFolders: ['背景', '收集物', '机关', '敌人'] }, entities: ents });

// ---------------- 项目、设置、配表、界面 ----------------
write('project.json', {
  format: 'aige.project/1', name: 'platformer-2d', displayName: '2D 平台跳跃',
  engine: { version: '^0.1.0' }, template: { id: 'platformer-2d', version: '0.1.0' },
  startScene: 'scenes/main.scene.json', modules: {},
  units: { meter: 1, up: '+Y', forward: '-Z' },
  dimension: '2d', pixelsPerUnit: 16,
  orientation: 'landscape',
});
write('tsconfig.json', { extends: './.aige/tsconfig.base.json' });
write('gitignore.txt', 'build/\n.aige/\n');
write('settings/physics.json', { format: 'aige.settings.physics/1', gravity: [0, -9.81, 0] });
write('settings/rendering.json', { format: 'aige.settings.rendering/1', tier: 'auto', toneMapping: 'none', exposure: 1 });
write('settings/input.json', { format: 'aige.input/1', actions: {
  move: { type: 'axis2', keys: [{ up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD' }, { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' }] },
  jump: { type: 'button', keys: ['Space', 'KeyK', 'KeyZ'] },
  restart: { type: 'button', keys: ['KeyR'] },
}, touch: {"enabled":"auto","hand":"right","autoHide":true,"opacity":0.55,"controls":[{"type":"stick","action":"move"},{"type":"button","action":"jump","label":"跳"},{"type":"button","action":"restart","label":"重来"}]} });
write('design/workflow.json', { format: 'aige.workflow/1', stage: 'core-gameplay', stages: { concept: { status: 'done' }, 'core-gameplay': { status: 'active' } } });
write('tables/tuning.schema.json', { format: 'aige.table-schema/1', title: '手感参数', properties: {
  id: { type: 'string' },
  runSpeed: { type: 'number', minimum: 0, title: '跑速（米/秒）' },
  accel: { type: 'number', minimum: 0, title: '地面加速度（米/秒²）' },
  airAccel: { type: 'number', minimum: 0, title: '空中加速度（米/秒²）' },
  jumpSpeed: { type: 'number', minimum: 0, title: '起跳速度（米/秒）' },
  jumpCut: { type: 'number', minimum: 0, maximum: 1, title: '松开跳跃键时保留的上升速度比例' },
  coyoteTime: { type: 'number', minimum: 0, title: '离开平台后还能起跳的时间（秒）' },
  jumpBuffer: { type: 'number', minimum: 0, title: '落地前提前按跳的缓冲（秒）' },
  stompBounce: { type: 'number', minimum: 0, title: '踩敌人后弹起速度（米/秒）' },
  fallLimit: { type: 'number', title: '掉到这个高度以下就重生（米）' },
}, required: ['runSpeed', 'jumpSpeed'] });
write('tables/tuning.table.json', '[\n' + JSON.stringify({ id: 'default', runSpeed: 7, accel: 60, airAccel: 40, jumpSpeed: 14, jumpCut: 0.45, coyoteTime: 0.1, jumpBuffer: 0.12, stompBounce: 10, fallLimit: -8 }) + '\n]\n');
write('ui/hud.ui.json', {
  format: 'aige.ui/1', name: 'hud', ref: [1920, 1080], scale: 'height', visible: true, layer: 0, safePadding: [0, 0, 0, 0],
  vars: { coins: 0, total: coinAt.length, time: 0, deaths: 0, ended: false, endText: '' },
  widgets: [
    { id: 'coins', name: '金币', type: 'Text', anchor: 'top-left', pos: [40, 30], size: [600, 60], text: '金币 {var:coins} / {var:total}', wrap: false, style: { fontSize: 44, color: '#ffd54f', bold: true } },
    { id: 'time', name: '计时', type: 'Text', anchor: 'top-right', pos: [-40, 30], size: [500, 60], text: '{var:time|fixed1} 秒', wrap: false, style: { fontSize: 40, align: 'right', color: '#ffffff' } },
    { id: 'deaths', name: '失误', type: 'Text', anchor: 'top-left', pos: [40, 90], size: [600, 50], text: '失误 {var:deaths}', wrap: false, style: { fontSize: 30, color: '#e3f2fd' } },
    { id: 'help', name: '操作说明', type: 'Text', anchor: 'bottom', pos: [0, -24], size: [1400, 44], text: '← → 移动　空格跳跃（↓+空格 从木板落下）　R 重来', wrap: false, style: { fontSize: 28, align: 'center', color: '#ffffff' } },
    { id: 'end', name: '结算', type: 'Panel', anchor: 'center', pos: [0, 0], size: [900, 260], style: { bg: '#000000aa', radius: 16 }, bind: { visible: 'var:ended' }, layout: 'none', gap: 0, padding: [0, 0, 0, 0], align: 'center', justify: 'center', columns: 1, clip: false, children: [
      { id: 'endText', type: 'Text', anchor: 'center', pos: [0, 0], size: [860, 200], text: '{var:endText}', wrap: true, style: { fontSize: 52, align: 'center', valign: 'middle', color: '#ffffff', bold: true } },
    ] },
  ],
});
console.log('platformer-2d：' + ents.length + ' 个实体，' + ground.size + ' 个地面图块，' + coinAt.length + ' 个金币');