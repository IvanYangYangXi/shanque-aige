// 资产管线自测（docs/06）：真实 MCP stdio + Playwright 打开编辑器页面。
// 覆盖：_inbox 投放到场景可用的计时（< 5 秒）、预设推断、规范检查 fail/warn、glb/LOD 与 KTX2 产物（运行时实际加载、按档位选尺寸）、
// 资源包导出再导入到另一个项目、未使用资产查找。测试素材全部程序化生成（tools/make-pipeline-assets.mjs）。
// 用法：node tools/e2e-assets-pipeline.mjs --root <放测试项目的目录> [--channel msedge] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { png, sphereGlb, wav } from './make-pipeline-assets.mjs';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' }, channel: { type: 'string', default: 'msedge' }, headed: { type: 'boolean', default: false }, pw: { type: 'string' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-assets'));
await fs.mkdir(root, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const results = [];
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); results.push({ ok: !!cond, msg }); if (!cond) failures++; };

const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-assets-pipeline', version: '0.1.0' });
await client.connect(transport);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
};

const stamp = Date.now().toString(36);
console.log('0. 新建项目并打开编辑器页面');
const created = await call('project_create', { name: 'pipe-' + stamp, displayName: '资产管线自测' });
check(created.ok, 'project_create：' + (created.data?.path ?? JSON.stringify(created.error)));
const dir = created.data.path;
const pwDir = values.pw ?? 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core';
const { chromium } = createRequire(import.meta.url)(pwDir);
const browser = await chromium.launch({ channel: values.channel, headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(created.data.url);
await page.waitForFunction(() => !!window.__aigeAssets, null, { timeout: 30000 });
check(true, '编辑器页面已打开，资产库就绪');

console.log('1. 把 glb 放进 _inbox，计时到场景里可用（目标 < 5 秒）');
const inbox = path.join(dir, 'assets/_inbox');
await fs.mkdir(inbox, { recursive: true });
const t0 = Date.now();
await fs.writeFile(path.join(inbox, 'prop_crate.glb'), sphereGlb({ segments: 6, name: 'Crate' }));
let crate = null;
while (Date.now() - t0 < 10000 && !crate) { await sleep(100); const s = await call('asset_search', { query: 'prop_crate' }); crate = s.data?.items?.[0] ?? null; }
const tFound = Date.now() - t0;
const placed = crate && await call('scene_edit', { label: '放置 inbox 模型', ops: [{ op: 'create', ref: 'c', name: 'Crate', components: { Transform: { pos: [0, 0, 0] }, Model: { asset: crate.guid } } }] });
const loaded = crate && await page.evaluate(async (g) => { const t = await window.__aigeAssets.model(g); return t.triangles; }, crate.guid).catch((e) => 'ERR ' + e.message);
const tUsable = Date.now() - t0;
check(crate && placed?.ok && typeof loaded === 'number' && tUsable < 5000, '_inbox → 入库 ' + tFound + ' ms → 场景里放置并加载完成 ' + tUsable + ' ms（' + loaded + ' 三角面）');
check(crate?.path === 'assets/props/prop_crate.glb' && crate?.preset === 'prop', '前缀 prop_ 推断为 prop 预设，放进 assets/props/');

console.log('2. 预设推断：_inbox/<预设>/ 子目录、带骨骼 → character');
await fs.mkdir(path.join(inbox, 'tile'), { recursive: true });
await fs.writeFile(path.join(inbox, 'tile', 'floor.glb'), sphereGlb({ segments: 4, radius: 2 }));
await fs.writeFile(path.join(inbox, 'hero.glb'), sphereGlb({ segments: 10, radius: 0.9, skinned: true, yOffset: 0.9 }));
let tile = null, hero = null;
for (let i = 0; i < 100 && !(tile && hero); i++) { await sleep(100); tile = (await call('asset_search', { query: 'floor.glb' })).data.items[0]; hero = (await call('asset_search', { query: 'hero.glb' })).data.items[0]; }
check(tile?.preset === 'tile' && tile?.path === 'assets/tiles/floor.glb' && tile?.import?.pivot === 'bottom-corner', '_inbox/tile/ → tile 预设（' + tile?.path + '，轴心 ' + tile?.import?.pivot + '）');
check(hero?.preset === 'character' && hero?.import?.normalize?.value === 1.8 && hero?.import?.rotationY === 180, '带骨骼的模型 → character 预设（高度 1.8m、朝 -Z）');

console.log('3. asset_import：规范检查 fail / warn、产物');
const src = path.join(root, '.src-' + stamp);
await fs.mkdir(src, { recursive: true });
const files = {
  'prop_dense.glb': sphereGlb({ segments: 40, name: 'Dense' }),
  'wall paint.png': png(1500, 1500),
  'spr_icon.png': png(100, 60),
  'brick_normal.png': png(256, 256, { normal: true }),
  'click.wav': wav(0.25, 2),
};
for (const [n, b] of Object.entries(files)) await fs.writeFile(path.join(src, n), b);
const tImp = Date.now();
const imp = await call('asset_import', { paths: Object.keys(files).map((n) => path.join(src, n)), wait: true, source: { kind: 'generated', tool: 'e2e', prompt: '砖墙 法线 测试' } });
check(imp.ok && imp.data.imported.length === 5, 'asset_import(wait) 导入 5 个，用时 ' + (Date.now() - tImp) + ' ms');
const get = (n) => imp.data.imported.find((x) => x.path.endsWith(n));
const dense = get('prop_dense.glb'), wall = get('wall paint.png'), icon = get('spr_icon.png'), normal = get('brick_normal.png'), click = get('click.wav');
check(dense?.validation?.status === 'fail' && dense.validation.items.some((i) => i.code === 'faces' && i.fix), 'prop 面数超限 → fail（带自动修复建议）：' + dense?.validation?.items?.map((i) => i.message).join('；'));
check(wall?.validation?.status === 'warn' && ['pot', 'naming'].every((c) => wall.validation.items.some((i) => i.code === c)), '非 2 的幂 + 文件名有空格 → warn：' + wall?.validation?.items?.map((i) => i.code).join('、'));
check(icon?.preset === 'sprite' && icon?.validation?.status === 'fail', 'sprite 要求 2 的幂 → fail');
check(click?.audio?.channels === 2 && Math.abs(click.audio.duration - 0.25) < 0.01, '音频元数据：' + JSON.stringify(click?.audio));
check(dense?.artifacts?.glb && dense.artifacts.lods >= 2, '模型产物：优化 glb + ' + dense?.artifacts?.lods + ' 级 LOD');
check(wall?.artifacts?.ktx2 >= 2 && normal?.artifacts?.ktx2 >= 1, '贴图产物：KTX2 ' + wall?.artifacts?.ktx2 + ' 个尺寸（颜色 ETC1S），法线 ' + normal?.artifacts?.ktx2 + ' 个（UASTC）');
const info = await call('asset_info', { guid: normal.guid });
check(info.data?.artifacts?.ktx2?.[0]?.mode === 'uastc', '法线贴图用 UASTC：' + info.data?.artifacts?.ktx2?.map((k) => k.size + ' ' + k.mode).join('、'));
const heroInfo = await call('asset_info', { guid: hero.guid });
check(heroInfo.data?.meta?.animations?.map((a) => a.name).join(',') === 'walk_cycle,idle', '动画片段统一命名写进 meta：' + heroInfo.data?.meta?.animations?.map((a) => a.original + '→' + a.name).join('、'));
const fails = await call('asset_search', { status: 'fail' });
check(fails.ok && fails.data.items.map((x) => x.path).sort().join() === ['assets/props/prop_dense.glb', 'assets/sprites/spr_icon.png'].join(), 'asset_search(status=fail)：' + fails.data.items.map((x) => x.path).join('、'));
const byPrompt = await call('asset_search', { query: '砖墙 法线' });
check(byPrompt.data?.total === 5, '全文搜索生成提示词命中 ' + byPrompt.data?.total);

console.log('4. 运行时优先加载产物、按档位选 KTX2 尺寸');
await page.evaluate(async () => { await new Promise((r) => setTimeout(r, 300)); });
const rt = await page.evaluate(async ({ dense, wall }) => {
  const lib = window.__aigeAssets;
  const m = await lib.model(dense);
  const t2 = await lib.texture(wall, true);
  const s2 = t2.userData.ktx2?.size ?? null;
  lib.setTier('T0');
  const t0 = await lib.texture(wall, true);
  const s0 = t0.userData.ktx2?.size ?? null;
  lib.setTier('T2');
  let lod = false; m.root.traverse((o) => { if (o.isLOD) lod = true; });
  return { stats: { ...lib.stats }, s2, s0, lod, tri: m.triangles };
}, { dense: dense.guid, wall: wall.guid });
check(rt.stats.artifactModels > 0 && rt.lod, '模型从优化 glb 加载并带 LOD（artifactModels=' + rt.stats.artifactModels + '）');
check(rt.s2 === 1500 && rt.s0 === 1024, 'KTX2 按档位选尺寸：T2 用 ' + rt.s2 + '，T0 用 ' + rt.s0);

console.log('5. 未使用资产');
const unused = await call('asset_search', { unused: true, type: 'model' });
const up = unused.data.items.map((x) => x.path);
check(up.includes('assets/props/prop_dense.glb') && !up.includes('assets/props/prop_crate.glb'), '未使用的模型：' + up.join('、') + '（放进场景的 crate 不在里面）');

console.log('6. 资源包导出 → 导入到另一个项目');
const mat = await call('material_create', { name: 'Brick', material: { textures: { baseColor: wall.guid, normal: normal.guid } } });
await call('asset_update_meta', { guid: dense.guid, set: { 'materials.Dense_Mat': mat.data.guid } });
const pack = await call('asset_manage', { action: 'pack_export', items: [dense.guid], name: 'dense-kit' });
check(pack.ok && pack.data.assets.length === 4, 'pack_export：' + pack.data?.file + '（' + pack.data?.assets?.map((a) => a.path).join('、') + '）');
const other = await call('project_create', { name: 'pipe-other-' + stamp });
const dry = await call('asset_manage', { action: 'pack_import', file: pack.data.file, dry_run: true });
check(dry.ok && dry.data.plan.assets.length === 4 && dry.data.plan.assets.every((a) => !a.conflict), 'pack_import dry_run：4 个资产、无冲突');
const pi = await call('asset_manage', { action: 'pack_import', file: pack.data.file });
check(pi.ok && pi.txn && pi.data.imported.length === 4, 'pack_import 导入 4 个（可撤销 ' + pi.txn + '）');
const again = await call('asset_manage', { action: 'pack_import', file: pack.data.file, dry_run: true });
check(again.data.plan.assets.every((a) => a.conflict === 'guid'), '再导一次：全部 GUID 冲突');
const ow = await call('asset_manage', { action: 'pack_import', file: pack.data.file, on_conflict: 'overwrite' });
check(!ow.ok && ow.error.code === 'CONFIRM_REQUIRED', '覆盖需要 confirm');
const kb = await call('asset_manage', { action: 'pack_import', file: pack.data.file, on_conflict: 'keep-both' });
const mats = await call('asset_search', { type: 'material' });
check(kb.ok && mats.data.total === 2, '保留两份：材质 ' + mats.data.total + ' 个（新 GUID）');
const copyModel = (await call('asset_search', { type: 'model' })).data.items.find((x) => !pack.data.assets.some((a) => a.guid === x.guid));
const copyMat = mats.data.items.find((x) => x.guid !== mat.data.guid);
check(copyModel && copyModel.materials?.Dense_Mat === copyMat?.guid, '副本的引用改写成新 GUID（模型默认材质 → 新材质）');

console.log('7. 批量：打标签、改预设并重新导入');
await call('project_open', { path: dir });
const tag = await call('asset_manage', { action: 'tag', items: [dense.guid, crate.guid], add: ['场景道具'] });
check(tag.ok && (await call('asset_search', { tag: '场景道具' })).data.total === 2, 'tag：2 个资产打上“场景道具”');
const pd = await call('asset_manage', { action: 'preset', items: [dense.guid], preset: 'building', dry_run: true });
const pr = await call('asset_manage', { action: 'preset', items: [dense.guid], preset: 'building', confirm: true, wait: true });
const dense2 = (await call('asset_info', { guid: dense.guid })).data;
check(pd.ok && pr.ok && dense2.meta.preset === 'building' && dense2.meta.validation.status !== 'fail', '改成 building 预设并重新导入：检查变为 ' + dense2.meta.validation.status + '（building 面数上限 50k）');
const ex = await call('asset_manage', { action: 'export', items: [dense.guid, wall.guid] });
check(ex.ok && ex.data.files.some((f) => f.endsWith('.glb')) && ex.data.files.some((f) => f.endsWith('.ktx2')), '导出单个资产：' + ex.data.files.map((f) => path.basename(f)).join('、'));

console.log('8. 资源浏览器：检查状态筛选、角标、列表视图、3D 预览');
await page.selectOption('select[title="规范检查状态"]', 'fail');
await page.waitForTimeout(300);
const failTiles = await page.$$eval('.asset-grid .tile', (els) => els.map((e) => e.querySelector('.tile-name')?.textContent));
const failBadges = await page.$$eval('.asset-grid .vbadge.fail', (els) => els.length);
check(failTiles.length === 1 && failTiles[0] === 'spr_icon.png' && failBadges === 1, '按“不合格”筛选：' + failTiles.join('、') + '（角标 ' + failBadges + ' 个；prop_dense 改成 building 后已通过）');
await page.selectOption('select[title="规范检查状态"]', '');
await page.fill('.asset-tools input[placeholder^="搜索"]', 'prop_dense');
await page.waitForTimeout(300);
await page.click('.asset-grid .tile');
await page.click('button:has-text("3D 预览")');
await page.waitForSelector('.preview-canvas', { timeout: 10000 });
await page.waitForTimeout(1500);
await page.click('.preview3d label:has-text("线框") input');
await page.click('.preview3d label:has-text("UV") input');
await page.waitForTimeout(800);
const prevErr = await page.$eval('.preview3d', (el) => el.querySelector('.problems')?.textContent ?? '');
await page.screenshot({ path: path.join(dir, '.aige', 'e2e-preview3d.png') });
check(!prevErr, '3D 预览（线框 + UV）打开无报错：.aige/e2e-preview3d.png');
await page.click('.preview3d button:has-text("关闭")');
await page.click('button:has-text("☰ 列表")');
await page.fill('.asset-tools input[placeholder^="搜索"]', '');
await page.selectOption('select[title="来源"]', 'generated');
await page.waitForTimeout(300);
const rows = await page.$$eval('.asset-table tbody tr', (els) => els.length);
check(rows === 5, '列表视图 + 按来源“生成”筛选：' + rows + ' 行');
await page.click('button:has-text("▦ 网格")');

const obs = await call('run_observe', { screenshot: false, logLimit: 300 });
const errs = (obs.data?.logs ?? []).filter((l) => l.level === 'error');
check(errs.length === 0 && pageErrors.length === 0, '编辑器日志 0 报错' + (errs.length || pageErrors.length ? '：' + [...errs.map((l) => l.msg), ...pageErrors].join(' | ').slice(0, 600) : ''));
await page.screenshot({ path: path.join(dir, '.aige', 'e2e-assets-pipeline.png') });
await browser.close();
await client.close();
console.log('\n' + results.filter((r) => r.ok).length + '/' + results.length + ' 项通过' + (failures ? '，失败 ' + failures + ' 项' : ''));
process.exit(failures ? 1 : 0);