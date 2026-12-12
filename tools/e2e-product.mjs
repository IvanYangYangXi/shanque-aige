// 产品化车道自测（真实 MCP stdio + Playwright/Edge）：
//   1. 独立运行：run_start mode=browser（Playwright 打开播放器地址）和 mode=window（Edge 应用窗口），run_observe 截图和状态、run_stop；
//   2. 错误上报：播放器里的未捕获异常写进本地错误日志；
//   3. project_build：Web 构建 → 资产裁剪 → 静态服务 → Edge 打开并截图，确认能运行、无报错；
//   4. report_export：问题报告 zip（日志、环境、项目摘要，不含资产）。
// 用法：node tools/e2e-product.mjs [--root <项目父目录>] [--shots <截图目录>] [--playwright <playwright-core 目录>] [--skip-window]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { createReadStream, promises as fs } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { crc32, deflateSync, inflateRawSync } from 'node:zlib';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' }, shots: { type: 'string' }, playwright: { type: 'string' }, 'skip-window': { type: 'boolean' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-product'));
const shots = path.resolve(values.shots ?? path.join(root, '_shots'));
const pwDir = values.playwright ?? 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core';
const { chromium } = createRequire(import.meta.url)(pwDir);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0, passed = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passed++; else failures++; };

// 测试用的用户目录和日志目录（不写真实的 ~/.aige）
// 每次一个新目录（里面有 Edge 的独立窗口用户数据，文件很多，不在测试里删除）
const home = path.join(root, '_e2e-home-' + Date.now().toString(36));
await fs.mkdir(shots, { recursive: true });
const env = { ...process.env, AIGE_USER_DIR: home, AIGE_LOG_DIR: path.join(home, 'logs') };

/** 生成一张纯色 PNG（RGB） */
function png(w, h, rgb) {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td) >>> 0); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3).map((_, i) => rgb[i % 3])]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function readZip(buf) {
  const out = [];
  let p = 0;
  while (p + 4 <= buf.length && buf.readUInt32LE(p) === 0x04034b50) {
    const method = buf.readUInt16LE(p + 8), size = buf.readUInt32LE(p + 18), nl = buf.readUInt16LE(p + 26), xl = buf.readUInt16LE(p + 28);
    const name = buf.subarray(p + 30, p + 30 + nl).toString('utf8');
    const s = p + 30 + nl + xl;
    out.push({ name, data: method === 8 ? inflateRawSync(buf.subarray(s, s + size)) : buf.subarray(s, s + size) });
    p = s + size;
  }
  return out;
}

function serve(dir) {
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.glb': 'model/gltf-binary' };
  const srv = http.createServer(async (req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const abs = path.join(dir, rel.endsWith('/') ? rel + 'index.html' : rel);
    try { const st = await fs.stat(abs); res.writeHead(200, { 'content-type': MIME[path.extname(abs)] ?? 'application/octet-stream', 'content-length': st.size }); createReadStream(abs).pipe(res); }
    catch { res.writeHead(404); res.end(); }
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ url: 'http://127.0.0.1:' + srv.address().port + '/', close: () => srv.close() })));
}

const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore', env });
const client = new Client({ name: 'aige-e2e-product', version: '0.1.0' });
await client.connect(transport);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const body = JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
  body.images = r.content.filter((c) => c.type === 'image');
  return body;
};
const tools = (await client.listTools()).tools.map((t) => t.name);
check(tools.includes('project_build') && tools.includes('report_export'), 'MCP 工具包含 project_build、report_export（共 ' + tools.length + ' 个）');

console.log('0. 准备项目：摆放物体、导入两张贴图（一张用到，一张没用到）');
const name = 'product-e2e-' + Date.now().toString(36);
const created = await call('project_create', { name, displayName: '产品化自测' });
check(created.ok, 'project_create：' + (created.data?.path ?? JSON.stringify(created.error)));
const dir = created.data.path;
const srcDir = path.join(root, '_e2e-src');
await fs.mkdir(srcDir, { recursive: true });
await fs.writeFile(path.join(srcDir, 'used_orange.png'), png(16, 16, [240, 140, 40]));
await fs.writeFile(path.join(srcDir, 'unused_blue.png'), png(16, 16, [40, 80, 240]));
const imp = await call('asset_import', { paths: [path.join(srcDir, 'used_orange.png'), path.join(srcDir, 'unused_blue.png')] });
check(imp.ok && imp.data.imported.length === 2, '导入 2 张贴图');
const used = imp.data.imported.find((a) => a.path.includes('used_orange'));
const unused = imp.data.imported.find((a) => a.path.includes('unused_blue'));
const mat = await call('material_create', { name: 'Orange', material: { textures: { baseColor: used.guid }, params: { roughness: 0.6 } } });
check(mat.ok, 'material_create 用到贴图的材质');
const ops = [];
for (let i = 0; i < 6; i++) ops.push({ op: 'create', name: 'Crate_' + i, components: { Transform: { pos: [(i - 2.5) * 1.6, 4 + i, 0] }, Primitive: { shape: 'box', size: [1, 1, 1], color: '#ffffff', material: mat.data.guid }, RigidBody: { type: 'dynamic' }, Collider: {} } });
const edit = await call('scene_edit', { label: '摆放 6 个会下落的箱子', ops });
check(edit.ok, 'scene_edit 摆放 6 个动态箱子');

const browser = await chromium.launch({ channel: 'msedge', args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'] });

console.log('1. 独立运行：mode=browser');
let r = await call('run_start', { mode: 'browser' });
check(r.ok && r.data.waiting && /\/editor\/player\/index\.html\?token=/.test(r.data.url), 'run_start(mode=browser) 返回播放器地址');
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
await page.goto(r.data.url);
await page.waitForFunction(() => window.__aigePlayer?.stats().running && window.__aigePlayer.stats().frame > 30, null, { timeout: 30000 });
const pst = await page.evaluate(() => window.__aigePlayer.stats());
check(pst.mode === 'core', '播放器以 Core 模式运行，渲染后端 ' + pst.backend);
const editorLoaded = await page.evaluate(() => !!document.querySelector('#root') || !!window.__aige);
check(!editorLoaded, '播放器页面没有加载编辑器界面');
await sleep(1500);
let obs = await call('run_observe', { screenshot: true, state: { components: ['Transform'] } });
check(obs.ok && obs.data.mode === 'browser' && obs.images.length === 1 && obs.data.screenshot.view === 'game', 'run_observe 从浏览器播放器截图：' + (obs.data?.screenshot?.absPath ?? JSON.stringify(obs.error)));
const ys = (o) => o.data?.state?.entities?.filter((e) => e.name.startsWith('Crate_')).map((e) => e.components.Transform.pos[1]) ?? [];
check(ys(obs).length === 6 && ys(obs).every((y) => y < 1.5), '物理在独立运行时生效（y=' + ys(obs).map((y) => y.toFixed(2)).join(', ') + '）');
if (obs.images[0]) await fs.writeFile(path.join(shots, 'player-browser.png'), Buffer.from(obs.images[0].data, 'base64'));
const st1 = await call('project_status');
check(st1.data.running?.mode === 'browser', 'project_status.running.mode = browser');

console.log('2. 错误上报：播放器里的未捕获异常写进本地日志');
await page.evaluate(() => setTimeout(() => { throw new Error('e2e-player-boom'); }, 0));
await sleep(800);
obs = await call('run_observe', { screenshot: false });
check(obs.data.logs.some((l) => l.level === 'error' && l.msg.includes('e2e-player-boom')), 'run_observe 日志里有播放器报错');
const logFiles = await fs.readdir(path.join(home, 'logs')).catch(() => []);
const logText = (await Promise.all(logFiles.map((f) => fs.readFile(path.join(home, 'logs', f), 'utf8')))).join('');
check(logText.includes('e2e-player-boom') && logText.includes(dir.replaceAll('\\', '\\\\')), '本地错误日志（' + logFiles.join('、') + '）记录了这条异常和项目路径');
r = await call('run_stop');
check(r.ok && r.data.mode === 'browser', 'run_stop 停止浏览器运行');
await sleep(300);
check(await page.evaluate(() => !window.__aigePlayer.stats().running), '播放器收到停止指令');
await page.close();

if (!values['skip-window']) {
  console.log('3. 独立运行：mode=window（Edge 应用窗口）');
  const t0 = Date.now();
  r = await call('run_start', { mode: 'window', width: 960, height: 600 });
  check(r.ok && r.data.running, 'run_start(mode=window) 打开独立窗口并连上 Core（' + (r.data?.window ?? JSON.stringify(r.error)) + '，' + (Date.now() - t0) + 'ms）');
  if (r.ok) {
    await sleep(2000);
    obs = await call('run_observe', { screenshot: true, state: { components: ['Transform'] } });
    check(obs.ok && obs.data.mode === 'window' && obs.images.length === 1, 'run_observe 从独立窗口截图：' + (obs.data?.screenshot?.absPath ?? JSON.stringify(obs.error)));
    check(ys(obs).length === 6 && ys(obs).every((y) => y < 1.5), '独立窗口里物理生效');
    if (obs.images[0]) await fs.writeFile(path.join(shots, 'player-window.png'), Buffer.from(obs.images[0].data, 'base64'));
    r = await call('run_stop');
    check(r.ok && r.data.mode === 'window', 'run_stop 关闭独立窗口');
    await sleep(1500);
    const st2 = await call('project_status');
    check(!st2.data.running, '停止后 project_status.running 为空');
  }
}

console.log('4. Web 构建');
const b = await call('project_build', {});
check(b.ok, 'project_build：' + (b.data ? b.data.files + ' 个文件，' + (b.data.bytes / 1048576).toFixed(2) + ' MB，' + b.data.durationMs + 'ms' : JSON.stringify(b.error)));
const out = b.data.outDir;
const has = async (rel) => fs.stat(path.join(out, rel)).then(() => true, () => false);
check(await has('index.html') && await has('player.js') && await has('game.json'), '产物有 index.html、player.js、game.json');
const game = JSON.parse(await fs.readFile(path.join(out, 'game.json'), 'utf8'));
check(game.assets.some((a) => a.guid === used.guid) && game.assets.some((a) => a.guid === mat.data.guid), '用到的材质和贴图被带上');
check(!game.assets.some((a) => a.guid === unused.guid) && !(await has('project/' + unused.path)), '没用到的贴图被裁剪掉（excluded=' + b.data.assets.excluded + '）');
check(b.data.scripts === null, '没有脚本构建产物时跳过脚本');
const srv = await serve(out);
const wp = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const webErrors = [];
wp.on('pageerror', (e) => webErrors.push(String(e)));
wp.on('console', (m) => { if (m.type() === 'error') webErrors.push(m.text()); });
await wp.goto(srv.url);
await wp.waitForFunction(() => window.__aigePlayer?.stats().running && window.__aigePlayer.stats().frame > 60, null, { timeout: 30000 });
await sleep(1500);
const ws = await wp.evaluate(() => window.__aigePlayer.stats());
check(ws.mode === 'static' && ws.running, 'Web 构建在 Edge 里运行（静态模式，' + ws.backend + '，' + ws.fps + 'fps）');
const fallen = await wp.evaluate(() => window.__aigePlayer.snapshot({ components: ['Transform'] }).entities.filter((e) => e.name.startsWith('Crate_')).map((e) => e.components.Transform.pos[1]));
check(fallen.length === 6 && fallen.every((y) => y < 1.5), 'Web 版物理生效');
const shotBuf = await wp.screenshot({ path: path.join(shots, 'web-build.png') });
// 用页面截图统计颜色（WebGPU 画布在帧外读不到内容），并找橙色贴图的像素
const colors = await wp.evaluate(async (b64) => {
  const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
  const c = document.createElement('canvas'); c.width = 160; c.height = 90;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0, 160, 90);
  const d = g.getImageData(0, 0, 160, 90).data; const set = new Set(); let orange = 0;
  for (let i = 0; i < d.length; i += 4) { set.add((d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4)); if (d[i] > 150 && d[i + 1] > 60 && d[i + 1] < 160 && d[i + 2] < 90) orange++; }
  return { spread: set.size, orange };
}, shotBuf.toString('base64'));
check(colors.spread > 8, '画面不是空白（' + colors.spread + ' 种颜色）');
check(colors.orange > 20, '材质贴图生效（橙色像素 ' + colors.orange + ' 个）');
check(webErrors.length === 0 && ws.errors === 0, 'Web 版无报错' + (webErrors.length ? '：' + webErrors.join(' | ') : ''));
await wp.close();
srv.close();

console.log('5. 导出问题报告');
const rep = await call('report_export', { note: 'e2e 自测' });
check(rep.ok && rep.data.path.endsWith('.zip'), 'report_export：' + (rep.data?.path ?? JSON.stringify(rep.error)) + '（' + ((rep.data?.bytes ?? 0) / 1024).toFixed(1) + ' KB）');
const entries = readZip(await fs.readFile(rep.data.path)).map((e) => e.name);
check(['env.json', 'project/summary.json', 'project/project.json'].every((n) => entries.includes(n)) && entries.some((n) => n.startsWith('logs/')), 'zip 里有 env.json、项目摘要、日志（' + entries.join('、') + '）');
check(!entries.some((n) => /\.(png|jpg|glb|gltf|fbx|hdr|exr|material\.json)$/i.test(n)), 'zip 里不含资产文件');
const summary = JSON.parse(readZip(await fs.readFile(rep.data.path)).find((e) => e.name === 'project/summary.json').data.toString('utf8'));
check(summary.assets.total === 3 && summary.scenes[0].entities > 6, '项目摘要：3 个资产、场景 ' + summary.scenes[0].entities + ' 个实体');

console.log('6. 编辑器：新手引导、帮助菜单导出问题报告、视口内运行（mode 默认 viewport）');
const open = await call('project_open', { path: dir });
const ep = await browser.newPage({ viewport: { width: 1400, height: 900 } });
await ep.goto(open.data.url);
await ep.waitForSelector('.conn.open', { timeout: 20000 });
await ep.waitForFunction(() => window.__aige?.state().stats.fps > 0, null, { timeout: 20000 });
check(!(await ep.locator('.guide').count()), '自动化环境下引导不自动弹出（不挡视口）');
await ep.click('button[title="帮助"]');
await ep.click('.menu .item:has-text("新手引导")');
await ep.waitForSelector('.guide', { timeout: 5000 });
const steps = [];
for (let i = 0; i < 3; i++) { steps.push(await ep.locator('.guide-head b').textContent()); await ep.click(i < 2 ? '.guide-foot button.on:has-text("下一步")' : '.guide-foot button.on:has-text("开始")'); }
check(steps.length === 3 && steps[2].startsWith('3 / 3') && !(await ep.locator('.guide').count()), '新手引导 3 步：' + steps.join(' → '));
const before = (await fs.readdir(path.join(dir, 'build', 'reports'))).length;
await ep.click('button[title="帮助"]');
await ep.click('.menu .item:has-text("导出问题报告")');
await ep.waitForFunction(() => window.__aige.state().toast?.text?.startsWith('问题报告已导出'), null, { timeout: 15000 });
check((await fs.readdir(path.join(dir, 'build', 'reports'))).length === before + 1, '帮助 → 导出问题报告生成新的 zip');
const vr = await call('run_start', {});
check(vr.ok && vr.data.mode === 'viewport' && vr.data.running, 'run_start 不带 mode 时仍在视口内运行');
await sleep(1200);
const vo = await call('run_observe', { screenshot: true });
check(vo.ok && vo.data.screenshot?.view === 'game' && !vo.data.mode, '视口内运行的 run_observe 走编辑器页面');
await call('run_stop');
await ep.close();

await browser.close();
await client.close();
console.log('\n通过 ' + passed + ' 项' + (failures ? '，失败 ' + failures + ' 项' : '，全部通过'));
console.log('截图：' + shots);
process.exit(failures ? 1 : 0);
