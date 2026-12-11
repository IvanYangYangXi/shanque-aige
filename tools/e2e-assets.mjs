// 资产、材质、天光自测（真实 MCP stdio）。需要编辑器页面已打开。
// 用法：node tools/e2e-assets.mjs --project <项目目录> --sources <放 glb/fbx 的目录> [--checker <png>]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { project: { type: 'string' }, sources: { type: 'string' }, checker: { type: 'string' } } });
const dir = path.resolve(values.project);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (!cond) failures++; };

/** 生成一张 128×64 的 Radiance HDR 天空（不压缩的扫描线），用来测 hdr 天光 */
async function makeHdr(file) {
  const w = 128, h = 64;
  const head = Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ' + h + ' +X ' + w + '\n', 'ascii');
  const px = Buffer.alloc(w * h * 4);
  const rgbe = (r, g, b, o) => {
    const v = Math.max(r, g, b);
    if (v < 1e-32) { px.fill(0, o, o + 4); return; }
    const e = Math.ceil(Math.log2(v)); const s = 256 / Math.pow(2, e);
    px[o] = Math.min(255, r * s); px[o + 1] = Math.min(255, g * s); px[o + 2] = Math.min(255, b * s); px[o + 3] = e + 128;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const t = 1 - y / (h - 1); // 1 = 天顶
    const sunD = Math.hypot((x - w * 0.7) / w, (y - h * 0.25) / h);
    const sun = sunD < 0.03 ? 40 : 0;
    const sky = t > 0.5 ? [0.35 + (1 - t) * 0.6, 0.55 + (1 - t) * 0.5, 1.2] : [0.25, 0.2, 0.15];
    rgbe(sky[0] + sun, sky[1] + sun, sky[2] + sun * 0.9, (y * w + x) * 4);
  }
  await fs.writeFile(file, Buffer.concat([head, px]));
}

const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--project', dir], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-assets', version: '0.1.0' });
await client.connect(transport);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const body = JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
  body.images = r.content.filter((c) => c.type === 'image');
  return body;
};
const shot = async (name, args = {}) => {
  const v = await call('editor_view', { screenshot: true, ...args });
  if (v.images[0]) await fs.writeFile(path.join(dir, '.aige', name), Buffer.from(v.images[0].data, 'base64'));
  return v;
};

console.log('1. 导入模型、贴图、HDR');
const src = path.resolve(values.sources);
const models = (await fs.readdir(src)).filter((n) => /\.(glb|fbx)$/i.test(n)).map((n) => path.join(src, n));
const hdr = path.join(os.tmpdir(), 'aige-test-sky.hdr');
await makeHdr(hdr);
const paths = [...models, hdr, ...(values.checker ? [values.checker] : [])];
const imp = await call('asset_import', { paths, source: { kind: 'imported', tool: 'e2e' } });
check(imp.ok && imp.data.imported.length === paths.length, 'asset_import 导入 ' + (imp.data?.imported.length ?? 0) + '/' + paths.length + '：' + (imp.data?.imported ?? []).map((a) => a.path).join('、'));
const byType = (t) => imp.data.imported.filter((a) => a.type === t);
const tex = byType('texture')[0];

console.log('2. 新建材质');
const mk = async (name, material) => { const r = await call('material_create', { name, material }); check(r.ok, 'material_create ' + name + (r.ok ? '' : '：' + JSON.stringify(r.error))); return r.data?.guid; };
const chrome = await mk('Chrome', { params: { baseColor: '#e8e8e8', metallic: 1, roughness: 0.08 } });
const gold = await mk('BrushedGold', { params: { baseColor: '#ffc356', metallic: 1, roughness: 0.35 } });
const rim = await mk('RimFlash', { params: { baseColor: '#3a1010', roughness: 0.6 }, features: { rim: { enabled: true, color: '#ff3030', intensity: 3, power: 2.5, flash: true, flashSpeed: 1.5 } } });
const ghost = await mk('DitherGhost', { params: { baseColor: '#5fb0ff', opacity: 0.45 }, alpha: { mode: 'dither' } });
const checker = tex ? await mk('Checker', { params: { roughness: 0.7 }, textures: { baseColor: tex.guid }, mapping: { tiling: [3, 3] } }) : null;
const bad = await call('material_edit', { guid: chrome, set: { 'textures.orm': byType('model')[0]?.guid } });
check(!bad.ok && bad.error.code === 'VALIDATION_FAILED', '贴图槽填模型 GUID 被拒绝：' + (bad.error?.details?.[0]?.reason ?? ''));

console.log('3. 天光：半球光换成 6 方向颜色天光');
const sky = await call('scene_query', { components: ['Light'], fields: ['name', 'components.Light.type'] });
const hemi = sky.data.items.find((e) => e.components.Light.type === 'hemisphere');
const existingSky = await call('scene_query', { components: ['SkyLight'] });
let skyId = existingSky.data.items[0]?.id;
if (!skyId) {
  const r = hemi
    ? await call('scene_edit', { label: '半球光换成天光', ops: [{ op: 'update', id: hemi.id, name: 'SkyLight', components: { Light: null, SkyLight: {} } }] })
    : await call('scene_edit', { label: '新建天光', ops: [{ op: 'create', ref: 's', name: 'SkyLight', components: { SkyLight: {} } }] });
  check(r.ok, '天光已设置');
  skyId = hemi?.id ?? r.data.refs.s;
}

console.log('4. 摆放材质球和模型');
await call('scene_edit', { label: '清理旧的测试物体', ops: (await call('scene_query', { tag: 'e2e-assets' })).data.items.map((e) => ({ op: 'delete', id: e.id })).concat([{ op: 'create', name: '_noop' }]) });
const noop = await call('scene_query', { name: '_noop' });
if (noop.data.items[0]) await call('scene_edit', { label: '清理', ops: [{ op: 'delete', id: noop.data.items[0].id }] });
const mats = [['Chrome', chrome], ['Gold', gold], ['Rim', rim], ['Ghost', ghost], ['Checker', checker]].filter((x) => x[1]);
const ops = mats.map(([n, g], i) => ({ op: 'create', name: 'Ball_' + n, tags: ['e2e-assets'], components: { Transform: { pos: [i * 2.4 - (mats.length - 1) * 1.2, 1, -7] }, Primitive: { shape: 'sphere', size: [2, 2, 2], material: g } } }));
byType('model').forEach((m, i) => ops.push({ op: 'create', name: 'Model_' + path.basename(m.path).replace(/\.[^.]+$/, ''), tags: ['e2e-assets'], components: { Transform: { pos: [i * 4 - 4, 0, 6] }, Model: { asset: m.guid } } }));
const placed = await call('scene_edit', { label: '摆放材质球和导入的模型', ops });
check(placed.ok && placed.data.changed.length === ops.length, 'scene_edit 放置 ' + ops.length + ' 个实体');
const wrongRef = await call('scene_edit', { label: '错误引用', ops: [{ op: 'create', components: { Model: { asset: chrome } } }] });
check(!wrongRef.ok && wrongRef.error.code === 'VALIDATION_FAILED', 'Model.asset 填材质 GUID 被拒绝');

await sleep(2500);
for (const m of byType('model')) {
  const info = await call('asset_info', { guid: m.guid });
  check(info.ok && info.data.usedBy.length === 1, '模型 ' + path.basename(m.path) + ' 被 1 个实体引用');
}
const balls = await call('scene_query', { nameContains: 'Ball_' });
const v1 = await shot('e2e-materials.png', { select: [balls.data.items.find((e) => e.name === 'Ball_Gold').id], camera: 'home' });
check(v1.ok && v1.images.length === 1, '截图（6 方向颜色天光 + 选中描边）：.aige/e2e-materials.png');

console.log('5. 天光换成 HDR 贴图并显示为背景');
const hdri = byType('hdri')[0];
const e5 = await call('scene_edit', { label: '天光使用 HDR', ops: [{ op: 'update', id: skyId, set: { 'components.SkyLight.mode': 'texture', 'components.SkyLight.texture': hdri.guid, 'components.SkyLight.background': true } }] });
check(e5.ok, 'SkyLight 切换为贴图模式');
await sleep(1500);
const v2 = await shot('e2e-hdr.png', { select: [] });
check(v2.ok, '截图（HDR 天光作背景）：.aige/e2e-hdr.png');

console.log('6. 材质修改与撤销');
const e6 = await call('material_edit', { guid: chrome, set: { 'params.roughness': 0.5 }, label: '镜面变磨砂' });
check(e6.ok && e6.txn, 'material_edit 可撤销（' + e6.txn + '）');
const u6 = await call('editor_undo', { action: 'undo', txn: e6.txn });
check(u6.ok, '撤销材质修改');
const after = JSON.parse(await fs.readFile(path.join(dir, 'materials/Chrome.material.json'), 'utf8'));
check(after.params.roughness === 0.08, '材质文件已恢复（roughness=' + after.params.roughness + '）');

const obs = await call('run_observe', { screenshot: false, logLimit: 200 });
const errs = (obs.data?.logs ?? []).filter((l) => l.level === 'error');
check(errs.length === 0, '编辑器日志 0 报错' + (errs.length ? '：' + errs.map((l) => l.msg).join(' | ').slice(0, 600) : ''));
await client.close();
console.log(failures ? '\n失败 ' + failures + ' 项' : '\n全部通过');
process.exit(failures ? 1 : 0);
