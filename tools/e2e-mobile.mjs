// mobile 车道自测（docs/05 第 3.2 节、docs/04 第 12.2 / 13.2.6 节；真实 MCP stdio + Playwright/Edge 设备仿真）：
// 1. 编辑器设备预览：editor_view(device/orientation) 截图比例、刘海和圆角遮罩、16:9 / iPad / 安卓、快捷键 Shift+P / Shift+O、刷新后记住
// 2. 编辑器里运行：run_start(device, touch) → 设备安全区给游戏 UI、虚拟摇杆和按钮（鼠标模拟触屏）让角色移动、run_input 注入不受影响、run_observe 截图比例
// 3. Web 构建在手机仿真里：iPhone 横屏 T0 档位、DPR 上限、多点触控（摇杆 + 按钮同时按）、竖屏提示旋转、后台暂停；安卓、iPad 0 报错
// 4. 四个模板（类哈迪斯、塔防、2D 平台、空白 3D）在手机横屏下 0 报错；2D 平台用触屏按钮跳起来
// 用法：node tools/e2e-mobile.mjs [--root <项目父目录>] [--name m-e2e] [--playwright <playwright-core 目录>] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { createReadStream, promises as fs } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
  root: { type: 'string', default: path.resolve(engine, '../projects-mobile') },
  name: { type: 'string', default: 'm-e2e' },
  playwright: { type: 'string', default: 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core' },
  headed: { type: 'boolean', default: false },
} });
const { chromium } = createRequire(import.meta.url)(values.playwright);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0, passes = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passes++; else failures++; return cond; };
const t0 = Date.now();
const root = path.resolve(values.root);
await fs.mkdir(root, { recursive: true });
const stamp = new Date().toISOString().slice(5, 19).replace(/[-:T]/g, '');
const shots = path.join(root, '_shots-' + stamp);
await fs.mkdir(shots, { recursive: true });
const dirs = [];

const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-mobile', version: '0.1.0' });
await client.connect(transport);
let lastImages = [];
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 300000 });
  lastImages = r.content.filter((c) => c.type === 'image');
  const text = r.content.find((c) => c.type === 'text')?.text ?? '{}';
  try { return JSON.parse(text); } catch { return { ok: false, error: { code: 'MCP_INPUT', message: text } }; }
};
const ev = async (expr) => { const r = await call('run_eval', { expr }); if (!r.ok) console.log('    run_eval 失败：' + expr + ' → ' + JSON.stringify(r.error).slice(0, 300)); return r.ok ? r.data.value : undefined; };
const saveShot = async (file) => { if (!lastImages[0]) return null; const p = path.join(shots, file); await fs.writeFile(p, Buffer.from(lastImages[0].data, 'base64')); return p; };

function serve(dir) {
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.glb': 'model/gltf-binary', '.wasm': 'application/wasm' };
  const srv = http.createServer(async (req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const abs = path.join(dir, rel.endsWith('/') ? rel + 'index.html' : rel);
    try { const st = await fs.stat(abs); res.writeHead(200, { 'content-type': MIME[path.extname(abs)] ?? 'application/octet-stream', 'content-length': st.size }); createReadStream(abs).pipe(res); }
    catch { res.writeHead(404); res.end(); }
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ url: 'http://127.0.0.1:' + srv.address().port + '/', close: () => srv.close() })));
}

const tools = (await client.listTools()).tools;
const schemaOf = (n) => JSON.stringify(tools.find((t) => t.name === n)?.inputSchema ?? {});
check(schemaOf('editor_view').includes('iphone-15') && schemaOf('editor_view').includes('orientation') && schemaOf('run_start').includes('iphone-15') && schemaOf('run_start').includes('"touch"'), 'MCP：editor_view 和 run_start 有 device / orientation / touch 参数（共 ' + tools.length + ' 个工具）');

const browser = await chromium.launch({ channel: 'msedge', headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'] });

/** 在页面里解码 PNG：尺寸和若干相对位置的像素 */
async function imgInfo(page, b64, pts) {
  return page.evaluate(async ({ b64, pts }) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const px = pts.map(([x, y]) => Array.from(g.getImageData(Math.min(img.width - 1, Math.round(x * img.width)), Math.min(img.height - 1, Math.round(y * img.height)), 1, 1).data.slice(0, 3)));
    const d = g.getImageData(0, 0, img.width, img.height).data; const set = new Set();
    for (let i = 0; i < d.length; i += 4 * 37) set.add((d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4));
    return { w: img.width, h: img.height, px, colors: set.size };
  }, { b64, pts });
}
const black = (p) => p && p[0] < 8 && p[1] < 8 && p[2] < 8;
const near = (a, b, tol = 0.02) => Math.abs(a - b) / b < tol;

// ---------------------------------------------------------------- 1. 编辑器设备预览
console.log('1. 编辑器设备预览（类哈迪斯模板）');
const hadesName = values.name + '-hades-' + stamp;
const hadesDir = path.join(root, hadesName);
dirs.push(hadesDir);
const created = await call('project_create', { name: hadesName, displayName: '手机自测（类哈迪斯）', template: 'roguelike-hades' });
check(created.ok, 'project_create(template=roguelike-hades)' + (created.ok ? '' : '：' + JSON.stringify(created.error)));
const pj = JSON.parse(await fs.readFile(path.join(hadesDir, 'project.json'), 'utf8'));
const inp = JSON.parse(await fs.readFile(path.join(hadesDir, 'settings/input.json'), 'utf8'));
check(pj.orientation === 'landscape' && inp.touch?.controls?.[0]?.type === 'stick', '模板 project.json 推荐横屏，input.json 带触屏配置（摇杆 + ' + (inp.touch?.controls?.length - 1) + ' 个按钮）');
const sc = await call('script_check', {});
check(sc.ok && sc.data.errors === 0, 'script_check 0 错误');
const open = await call('project_open', { path: hadesDir });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
await page.goto(open.data.url);
await page.waitForSelector('.conn.open', { timeout: 30000 });
await page.waitForFunction(() => window.__aige?.state().stats.fps > 0, null, { timeout: 30000 });
await page.evaluate(() => localStorage.removeItem('aige.device'));
await sleep(500);

const v1 = await call('editor_view', { device: 'iphone-15', orientation: 'portrait' });
const s1 = await saveShot('editor-iphone15-portrait.png');
const i1 = lastImages[0] ? await imgInfo(page, lastImages[0].data, [[0.004, 0.002], [0.5, 30 / 852], [0.5, 0.5]]) : null;
check(v1.ok && v1.data.device?.width === 393 && v1.data.device?.height === 852 && v1.data.device?.dpr === 3, 'editor_view(device=iphone-15, portrait)：393×852 @3x，安全区 ' + JSON.stringify(v1.data?.device?.safe));
check(i1 && near(i1.h / i1.w, 852 / 393), '截图按设备比例：' + i1?.w + '×' + i1?.h + '（' + (i1 ? (i1.h / i1.w).toFixed(3) : '?') + '，期望 ' + (852 / 393).toFixed(3) + '）' + s1);
check(i1 && black(i1.px[0]) && black(i1.px[1]) && !black(i1.px[2]), '截图里有圆角和灵动岛遮罩（左上角、灵动岛位置是黑的，中间有画面）');
const st1 = await page.evaluate(() => window.__aige.device());
check(near(st1.stage.h / st1.stage.w, 852 / 393) && st1.canvas && near(st1.canvas[1] / st1.canvas[0], 852 / 393), '视口舞台按比例留黑边居中：屏幕上 ' + Math.round(st1.stage.w) + '×' + Math.round(st1.stage.h) + '，画布 ' + st1.canvas?.join('×') + '（逻辑像素 × DPR ' + st1.pixelRatio + '）');
check(await page.evaluate(() => getComputedStyle(document.querySelector('.device-mask')).display !== 'none'), '遮罩层显示（圆角、刘海、安全区虚线）');

const v2 = await call('editor_view', { orientation: 'landscape' });
const i2 = lastImages[0] ? await imgInfo(page, lastImages[0].data, [[0.002, 0.004], [30 / 852, 0.5]]) : null;
await saveShot('editor-iphone15-landscape.png');
check(v2.ok && v2.data.device?.orientation === 'landscape' && i2 && near(i2.w / i2.h, 852 / 393) && black(i2.px[1]), '只改 orientation：横屏 ' + i2?.w + '×' + i2?.h + '，灵动岛转到左边');
for (const [dev, o, ratio] of [['16:9', undefined, 16 / 9], ['4:3', undefined, 4 / 3], ['21:9', undefined, 21 / 9], ['ipad', 'portrait', 768 / 1024], ['android', 'landscape', 915 / 412], ['iphone-se', 'portrait', 375 / 667], ['fold', 'portrait', 736 / 884]]) {
  const v = await call('editor_view', { device: dev, ...(o ? { orientation: o } : {}) });
  const im = lastImages[0] ? await imgInfo(page, lastImages[0].data, []) : null;
  const st = await page.evaluate(() => window.__aige.device().stage);
  check(v.ok && im && near(im.w / im.h, ratio, 0.03) && near(st.w / st.h, ratio, 0.03), 'device=' + dev + (o ? ' ' + o : '') + '：截图 ' + im?.w + '×' + im?.h + '，舞台 ' + Math.round(st.w) + '×' + Math.round(st.h));
}
const bad = await call('editor_view', { device: 'nokia-3310' });
check(!bad.ok, '不存在的设备被拒绝（' + (bad.error?.code ?? '') + '）');

// 快捷键和记住选择
await call('editor_view', { device: 'android', orientation: 'landscape', screenshot: false });
const outer = await page.evaluate(() => { const r = document.querySelector('.viewport').getBoundingClientRect(); return { w: r.width, h: r.height }; });
await page.mouse.click(10, 300); // 焦点离开输入框
await page.keyboard.press('Shift+P');
await sleep(300);
const freeSt = await page.evaluate(() => window.__aige.device());
check(freeSt.device === 'free' && Math.abs(freeSt.stage.w - outer.w) < 2 && Math.abs(freeSt.stage.h - outer.h) < 2, 'Shift+P：回到自由（舞台铺满 ' + Math.round(freeSt.stage.w) + '×' + Math.round(freeSt.stage.h) + '）');
await page.keyboard.press('Shift+P');
await page.keyboard.press('Shift+O');
await sleep(300);
const rot = await page.evaluate(() => window.__aige.device());
check(rot.device === 'android' && rot.orientation === 'portrait', 'Shift+P 回到上次的设备，Shift+O 切成竖屏：' + rot.device + ' ' + rot.orientation);
await page.reload();
await page.waitForSelector('.conn.open', { timeout: 30000 });
await page.waitForFunction(() => window.__aige?.state().stats.fps > 0, null, { timeout: 30000 });
await sleep(500);
const rem = await page.evaluate(() => window.__aige.device());
check(rem.device === 'android' && rem.orientation === 'portrait', '刷新页面后记住上次的选择：' + rem.device + ' ' + rem.orientation);
const menuOk = await page.locator('[data-testid=device-btn]').count();
check(menuOk === 1, '工具栏有“📱 设备 ▾”菜单');

// ---------------------------------------------------------------- 2. 编辑器里运行
console.log('2. 编辑器里运行（iPhone 15 横屏，模拟触屏）');
const rs = await call('run_start', { device: 'iphone-15', orientation: 'landscape', touch: true });
check(rs.ok && rs.data.device?.device === 'iphone-15' && rs.data.device?.orientation === 'landscape', 'run_start(device=iphone-15, landscape, touch)' + (rs.ok ? '' : '：' + JSON.stringify(rs.error)));
await page.waitForFunction(() => window.__aige.device().touch?.visible, null, { timeout: 15000 }).catch(() => {});
let ds = await page.evaluate(() => window.__aige.device());
check(ds.touch?.visible && ds.touch.controls[0]?.type === 'stick' && ds.touch.controls.some((c) => c.action === 'attack' && c.label === '攻击'), '运行中显示触屏控件：' + (ds.touch?.controls ?? []).map((c) => c.type + ':' + c.action).join('、'));
check(JSON.stringify(ds.uiSafe) === JSON.stringify([59, 0, 59, 21]) && !ds.uiTop, '游戏 UI 用设备安全区排版：' + JSON.stringify(ds.uiSafe) + '（设备框在运行工具栏下面，不再留 48 像素）');
const stick = ds.touch.controls[0];
check(stick.x - stick.size / 2 >= 59 && ds.touch.controls.filter((c) => c.type === 'button').every((c) => c.x + c.size / 2 <= 852 - 59 + 1), '摇杆和按钮都在安全区里（摇杆中心 x=' + stick.x + '）');
await sleep(1500);
const findPlayer = await ev("find('Player') !== null");
const x0 = await ev("get('Player','Transform').pos[0]");
const sb = await page.locator('.aige-touch .tc-stick').boundingBox();
await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
await page.mouse.down();
await page.mouse.move(sb.x + sb.width * 0.95, sb.y + sb.height / 2, { steps: 6 });
await sleep(150);
const during = await page.evaluate(() => window.__aige.device().input);
await sleep(900);
const x1 = await ev("get('Player','Transform').pos[0]");
await page.mouse.up();
await sleep(150);
const after = await page.evaluate(() => window.__aige.device().input);
check(findPlayer && during?.move?.[0] > 0.6 && Math.abs(during.move[1]) < 0.2, '鼠标拖动虚拟摇杆：move = ' + JSON.stringify(during?.move));
check(x1 - x0 > 1, '角色向右移动 ' + (x1 - x0).toFixed(2) + ' 米');
check(after?.move?.[0] === 0 && after?.move?.[1] === 0, '松开后摇杆归零');
const ab = await page.locator('.aige-touch .tc-btn[data-action=attack]').boundingBox();
await page.mouse.move(ab.x + ab.width / 2, ab.y + ab.height / 2);
await page.mouse.down();
await sleep(120);
const atk = await page.evaluate(() => window.__aige.device().input.attack);
await page.mouse.up();
await sleep(120);
const atk2 = await page.evaluate(() => window.__aige.device().input.attack);
check(atk === true && atk2 === false, '按住“攻击”按钮：attack = ' + atk + '，松开后 ' + atk2);
const xa = await ev("get('Player','Transform').pos[0]");
const ri = await call('run_input', { steps: [{ do: 'hold', action: 'move', value: [-1, 0], seconds: 0.7 }] });
const xb = await ev("get('Player','Transform').pos[0]");
check(ri.ok && xb < xa - 0.5, 'run_input 注入不受触屏影响：向左 ' + (xa - xb).toFixed(2) + ' 米' + (ri.ok ? '' : '：' + JSON.stringify(ri.error).slice(0, 200)));
const ob = await call('run_observe', { screenshot: true });
const io = lastImages[0] ? await imgInfo(page, lastImages[0].data, [[0.002, 0.004]]) : null;
await saveShot('editor-run-iphone15-landscape.png');
check(ob.ok && io && near(io.w / io.h, 852 / 393) && black(io.px[0]), 'run_observe 截图按设备比例（' + io?.w + '×' + io?.h + '），带圆角遮罩和触屏控件');
check(ob.ok && ob.data.scriptErrors.length === 0 && !ob.data.logs.some((l) => l.level === 'error'), '运行中 0 报错');
// 运行中换设备：像素比和安全区跟着变
await call('editor_view', { device: 'ipad', orientation: 'landscape', screenshot: false });
await sleep(400);
ds = await page.evaluate(() => window.__aige.device());
check(JSON.stringify(ds.uiSafe) === JSON.stringify([0, 0, 0, 0]) && ds.canvas && near(ds.canvas[0] / ds.canvas[1], 1024 / 768), '运行中切到 iPad 横屏：画布 ' + ds.canvas?.join('×') + '，安全区归零');
await call('editor_view', { device: 'free', screenshot: false });
await sleep(300);
ds = await page.evaluate(() => window.__aige.device());
check(ds.uiTop === '48px' && ds.touch?.visible === false, '切回自由：游戏 UI 重新避开运行工具栏（top ' + ds.uiTop + '），不是触屏设备时隐藏触屏控件');
await call('run_stop', {});
check(pageErrors.length === 0, '编辑器页面 0 个未捕获错误' + (pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''));
await page.close();

// ---------------------------------------------------------------- 3. Web 构建在手机仿真里
console.log('3. Web 构建（类哈迪斯）在手机仿真里');
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const DEV = {
  'iPhone 横屏': { viewport: { width: 852, height: 393 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: IPHONE_UA },
  '安卓横屏': { viewport: { width: 915, height: 412 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, userAgent: ANDROID_UA },
  'iPad 横屏': { viewport: { width: 1024, height: 768 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: IPHONE_UA.replace('iPhone', 'iPad') },
};
const b1 = await call('project_build', {});
check(b1.ok && b1.data.scripts, 'project_build（含脚本）：' + (b1.ok ? b1.data.files + ' 个文件' : JSON.stringify(b1.error)));
const game = JSON.parse(await fs.readFile(path.join(b1.data.outDir, 'game.json'), 'utf8'));
const html = await fs.readFile(path.join(b1.data.outDir, 'index.html'), 'utf8');
check(game.orientation === 'landscape' && game.settings.input.touch, 'game.json 带推荐方向 landscape 和触屏配置');
check(/user-scalable=no/.test(html) && /viewport-fit=cover/.test(html) && /100dvh/.test(html), 'index.html：viewport meta 禁止缩放、viewport-fit=cover、100dvh');
const srv = await serve(b1.data.outDir);

/** 打开 Web 版（手机仿真），等运行起来 */
async function openMobile(devName, url) {
  const ctx = await browser.newContext(DEV[devName]);
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto(url);
  await p.waitForFunction(() => window.__aigePlayer?.stats().running && window.__aigePlayer.stats().frame > 60, null, { timeout: 45000 });
  await sleep(800);
  return { ctx, p, errs, cdp: await ctx.newCDPSession(p) };
}
const touch = (cdp, type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y, id]) => ({ x, y, id, radiusX: 4, radiusY: 4, force: 1 })) });

const m1 = await openMobile('iPhone 横屏', srv.url);
let ms = await m1.p.evaluate(() => window.__aigePlayer.mobile());
check(ms.touch?.visible && ms.touch.controls.length >= 4, '手机上自动显示触屏控件（' + ms.touch?.controls.map((c) => c.label || c.action).join('、') + '）');
check(ms.tier === 'T0' && ms.pixelRatio <= 1.0001, '性能档位自动检测为 T0（' + (ms.tierInfo?.reasons ?? []).join('；') + '），像素比 ' + ms.pixelRatio + '（DPR 3，T0 上限 1）');
check(!ms.rotateHint, '横屏：没有旋转提示');
const meta = await m1.p.evaluate(() => ({ h: document.getElementById('stage').getBoundingClientRect().height, vh: innerHeight, ta: getComputedStyle(document.body).touchAction }));
check(Math.abs(meta.h - meta.vh) < 2 && meta.ta === 'none', '舞台高度 = 可见高度（' + meta.h + '），页面 touch-action: none（禁止双击缩放）');
const sp = await m1.p.locator('.aige-touch .tc-stick').boundingBox();
const bp = await m1.p.locator('.aige-touch .tc-btn[data-action=attack]').boundingBox();
const px0 = await m1.p.evaluate(() => window.__aigePlayer.snapshot({ names: ['Player'] })?.entities[0]?.components.Transform.pos[0]);
const cx = sp.x + sp.width / 2, cy = sp.y + sp.height / 2;
await touch(m1.cdp, 'touchStart', [[cx, cy, 1]]);
for (let i = 1; i <= 6; i++) { await touch(m1.cdp, 'touchMove', [[cx + (sp.width * 0.45 * i) / 6, cy, 1]]); await sleep(16); }
await touch(m1.cdp, 'touchStart', [[cx + sp.width * 0.45, cy, 1], [bp.x + bp.width / 2, bp.y + bp.height / 2, 2]]);
await sleep(200);
const multi = await m1.p.evaluate(() => window.__aigePlayer.mobile().input);
await sleep(800);
const px1 = await m1.p.evaluate(() => window.__aigePlayer.snapshot({ names: ['Player'] })?.entities[0]?.components.Transform.pos[0]);
await touch(m1.cdp, 'touchEnd', []);
await sleep(200);
const rel = await m1.p.evaluate(() => window.__aigePlayer.mobile().input);
check(multi?.move?.[0] > 0.6 && multi?.attack === true, '多点触控：摇杆向右（move=' + JSON.stringify(multi?.move) + '）同时按住攻击（attack=' + multi?.attack + '）');
check(px1 - px0 > 1, '触摸拖动摇杆让角色移动 ' + (px1 - px0).toFixed(2) + ' 米');
check(rel?.move?.[0] === 0 && rel?.attack === false, '手指抬起后全部松开');
await m1.p.screenshot({ path: path.join(shots, 'web-iphone-landscape.png') });
// 竖屏：提示旋转
await m1.p.setViewportSize({ width: 393, height: 852 });
await sleep(400);
ms = await m1.p.evaluate(() => window.__aigePlayer.mobile());
const rotVis = await m1.p.evaluate(() => getComputedStyle(document.getElementById('rotate')).display);
await m1.p.screenshot({ path: path.join(shots, 'web-iphone-portrait-rotate.png') });
check(ms.rotateHint && rotVis === 'flex', '竖着拿：提示“请把手机横过来玩”');
await m1.p.setViewportSize({ width: 852, height: 393 });
await sleep(400);
check(!(await m1.p.evaluate(() => window.__aigePlayer.mobile().rotateHint)), '转回横屏：提示消失');
// 页面切到后台：暂停，回来继续
const bg = await m1.p.evaluate(async () => {
  const set = (v) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); };
  const rt = window.__aigePlayer.runtime();
  set('hidden');
  const f0 = rt.world.time.fixedFrame; await new Promise((r) => setTimeout(r, 400)); const f1 = rt.world.time.fixedFrame;
  const hidden = { paused: rt.paused, advanced: f1 - f0, audio: rt.audio.state };
  set('visible');
  await new Promise((r) => setTimeout(r, 300));
  return { hidden, resumed: !rt.paused };
});
check(bg.hidden.paused && bg.hidden.advanced === 0 && bg.resumed, '页面切到后台：游戏暂停（0 帧推进，音频 ' + bg.hidden.audio + '），回来继续');
check(m1.errs.length === 0, 'iPhone 横屏 0 报错' + (m1.errs.length ? '：' + m1.errs.slice(0, 3).join(' | ') : ''));
await m1.ctx.close();
for (const dn of ['安卓横屏', 'iPad 横屏']) {
  const m = await openMobile(dn, srv.url);
  const s = await m.p.evaluate(() => window.__aigePlayer.mobile());
  await m.p.screenshot({ path: path.join(shots, 'web-' + (dn.startsWith('安卓') ? 'android' : 'ipad') + '.png') });
  check(m.errs.length === 0 && s.touch?.visible && !s.rotateHint, dn + '：运行、触屏控件、0 报错' + (m.errs.length ? '：' + m.errs.slice(0, 2).join(' | ') : ''));
  await m.ctx.close();
}
// 设备模拟参数（桌面浏览器里按手机比例看）
{
  const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await p.goto(srv.url + '?device=iphone-15&orientation=landscape&touch=1');
  await p.waitForFunction(() => window.__aigePlayer?.stats().running && window.__aigePlayer.stats().frame > 30, null, { timeout: 45000 });
  const st = await p.evaluate(() => { const r = document.getElementById('stage').getBoundingClientRect(); return { w: r.width, h: r.height, m: window.__aigePlayer.mobile() }; });
  check(near(st.w / st.h, 852 / 393) && st.m.touch?.visible && st.m.device?.id === 'iphone-15', '播放器 ?device=iphone-15&orientation=landscape：舞台 ' + Math.round(st.w) + '×' + Math.round(st.h) + '，?touch=1 显示触屏控件');
  await p.close();
}
srv.close();

// ---------------------------------------------------------------- 4. 四个模板在手机横屏下
console.log('4. 四个模板在手机横屏下（安卓仿真）');
for (const tpl of ['tower-defense', 'platformer-2d', 'blank-3d']) {
  const name = values.name + '-' + tpl + '-' + stamp;
  const d = path.join(root, name);
  dirs.push(d);
  const c = await call('project_create', { name, displayName: '手机自测 ' + tpl, template: tpl });
  if (!check(c.ok, 'project_create(' + tpl + ')' + (c.ok ? '' : '：' + JSON.stringify(c.error)))) continue;
  const chk = await call('script_check', {});
  const b = await call('project_build', {});
  if (!check(b.ok && (tpl === 'blank-3d' || (chk.ok && chk.data.errors === 0 && b.data.scripts)), tpl + '：script_check + project_build')) continue;
  const s = await serve(b.data.outDir);
  const m = await openMobile(tpl === 'platformer-2d' ? 'iPhone 横屏' : '安卓横屏', s.url);
  const st = await m.p.evaluate(() => window.__aigePlayer.mobile());
  check(st.touch?.visible && st.touch.controls[0]?.type === 'stick', tpl + '：触屏控件 ' + st.touch?.controls.map((x) => x.label || x.action).join('、'));
  if (tpl === 'platformer-2d') {
    const y = async () => m.p.evaluate(() => window.__aigePlayer.snapshot({ names: ['Player'] })?.entities[0]?.components.Transform.pos);
    const p0 = await y();
    const jb = await m.p.locator('.aige-touch .tc-btn[data-action=jump]').boundingBox();
    await touch(m.cdp, 'touchStart', [[jb.x + jb.width / 2, jb.y + jb.height / 2, 3]]);
    let top = p0[1];
    for (let i = 0; i < 12; i++) { await sleep(40); top = Math.max(top, (await y())[1]); }
    await touch(m.cdp, 'touchEnd', []);
    check(top - p0[1] > 0.5, '2D 平台：按触屏“跳”按钮，角色跳起 ' + (top - p0[1]).toFixed(2) + ' 米');
    const sb2 = await m.p.locator('.aige-touch .tc-stick').boundingBox();
    const q0 = await y();
    await touch(m.cdp, 'touchStart', [[sb2.x + sb2.width / 2, sb2.y + sb2.height / 2, 4]]);
    await touch(m.cdp, 'touchMove', [[sb2.x + sb2.width * 0.95, sb2.y + sb2.height / 2, 4]]);
    await sleep(700);
    const q1 = await y();
    await touch(m.cdp, 'touchEnd', []);
    check(q1[0] - q0[0] > 0.5, '2D 平台：摇杆向右跑 ' + (q1[0] - q0[0]).toFixed(2) + ' 米');
  }
  if (tpl === 'tower-defense') {
    const g0 = await m.p.evaluate(() => window.__aigePlayer.snapshot({ names: ['Builder'], components: ['Transform'] })?.entities[0]?.components.Transform.pos[0]);
    const sb3 = await m.p.locator('.aige-touch .tc-stick').boundingBox();
    await touch(m.cdp, 'touchStart', [[sb3.x + sb3.width / 2, sb3.y + sb3.height / 2, 5]]);
    await touch(m.cdp, 'touchMove', [[sb3.x + sb3.width * 0.95, sb3.y + sb3.height / 2, 5]]);
    await sleep(700);
    await touch(m.cdp, 'touchEnd', []);
    const g1 = await m.p.evaluate(() => window.__aigePlayer.snapshot({ names: ['Builder'], components: ['Transform'] })?.entities[0]?.components.Transform.pos[0]);
    check(g1 - g0 > 0.5, '塔防：摇杆移动建造光标 ' + (g1 - g0).toFixed(2) + ' 米');
  }
  await sleep(1500);
  await m.p.screenshot({ path: path.join(shots, 'web-' + tpl + '.png') });
  const errs = m.errs.concat((await m.p.evaluate(() => window.__aigePlayer.stats().errors)) ? ['stats.errors > 0'] : []);
  check(errs.length === 0, tpl + '：手机横屏 0 报错' + (errs.length ? '：' + errs.slice(0, 3).join(' | ') : ''));
  await m.ctx.close();
  s.close();
}

await browser.close();
await client.close();
// 结束本次启动的 Core 进程
for (const d of dirs) { try { const s = JSON.parse(await fs.readFile(path.join(d, '.aige/session.json'), 'utf8')); process.kill(s.pid); } catch { /* 已退出 */ } }
console.log('\nmobile 车道自测：通过 ' + passes + ' 项，失败 ' + failures + ' 项，用时 ' + Math.round((Date.now() - t0) / 1000) + ' 秒；截图 ' + shots);
process.exit(failures ? 1 : 0);