// 编辑器界面冒烟测试（Playwright）：右键飞行、描边开关、拖放导入、资源拖进视口、材质编辑。
// 用法：node tools/ui-smoke.mjs --url <编辑器地址> [--channel msedge|chrome] [--playwright <playwright-core 目录>] [--shots <截图目录>]
// 无头 Chromium 一般没有 WebGPU，会走 WebGL2 后端，正好覆盖 T0/T1 的渲染路径。
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { url: { type: 'string' }, playwright: { type: 'string' }, shots: { type: 'string' }, channel: { type: 'string', default: 'msedge' } } });
const pwDir = values.playwright ?? path.join(execSync('npm root -g').toString().trim(), '@playwright/cli/node_modules/playwright-core');
const { chromium } = createRequire(import.meta.url)(pwDir);
const shots = values.shots ?? '.';
let failures = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (!cond) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 默认用本机的 Edge（channel=msedge），不依赖 Playwright 自带浏览器的版本
const browser = await chromium.launch({ channel: values.channel, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(values.url);
await page.waitForSelector('.conn.open', { timeout: 20000 });
await page.waitForFunction(() => window.__aige?.camera() && window.__aige.state().stats.fps > 0, null, { timeout: 20000 });
const st = () => page.evaluate(() => { const s = window.__aige.state(); return { tool: s.tool, selection: s.selection, showOutline: s.showOutline, backend: s.stats.backend, assets: s.assets.map((a) => ({ guid: a.guid, path: a.path, type: a.type })), entities: s.doc.entities.map((e) => ({ id: e.id, name: e.name, components: e.components })) }; });
const cam = () => page.evaluate(() => window.__aige.camera());
console.log('渲染后端：' + (await st()).backend);
if (values.url.includes('backend=webgl2')) check((await st()).backend === 'WebGL2', '已强制使用 WebGL2 后端');

console.log('1. 按住右键飞行（UE 操作）');
await page.evaluate(() => {
  window.__evlog = [];
  for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'lostpointercapture', 'blur', 'focus', 'visibilitychange'])
    (t === 'visibilitychange' ? document : window).addEventListener(t, (e) => window.__evlog.push(t + (e.button !== undefined ? ':' + e.button : '') + '@' + Math.round(performance.now())), true);
});
const box = await page.locator('.viewport canvas').boundingBox();
const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
await page.mouse.move(cx, cy);
const c0 = await cam();
await page.mouse.down({ button: 'right' });
check((await cam()).flying, '按下右键进入飞行');
await page.keyboard.down('KeyW'); await sleep(600); await page.keyboard.up('KeyW');
const c1 = await cam();
const fwd = [c0.target[0] - c0.position[0], c0.target[1] - c0.position[1], c0.target[2] - c0.position[2]];
const moved = [c1.position[0] - c0.position[0], c1.position[1] - c0.position[1], c1.position[2] - c0.position[2]];
const dotp = fwd[0] * moved[0] + fwd[1] * moved[1] + fwd[2] * moved[2];
check(dotp > 0 && Math.hypot(...moved) > 1, '按住右键 + W 沿视线前进 ' + Math.hypot(...moved).toFixed(2) + ' m');
await page.keyboard.down('KeyE'); await sleep(400); await page.keyboard.up('KeyE');
const c2 = await cam();
const expectUp = 0.4 * c2.speed;
check(Math.abs(c2.position[1] - c1.position[1] - expectUp) < expectUp * 0.35, '按住右键 + E 0.4 秒上升 ' + (c2.position[1] - c1.position[1]).toFixed(2) + ' m（速度 ' + c2.speed + ' m/s，约 ' + expectUp.toFixed(2) + ' m，和帧率无关）');
await page.keyboard.down('KeyQ'); await sleep(30); await page.keyboard.up('KeyQ');
await sleep(100);
check((await cam()).position[1] < c2.position[1], '按住右键 + Q 短按 30ms 也会下降 ' + (c2.position[1] - (await cam()).position[1]).toFixed(3) + ' m');
check((await st()).tool === 'move', '飞行时按 E/Q 不切换工具（仍是 移动）');
const before = await cam();
await page.mouse.move(cx + 120, cy, { steps: 6 });
await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const after = await cam();
check(Math.hypot(after.position[0] - before.position[0], after.position[2] - before.position[2]) < 0.01 && Math.hypot(after.target[0] - before.target[0], after.target[2] - before.target[2]) > 0.1, '右键拖动原地转视角（相机位置不变，朝向改变）');
await page.mouse.wheel(0, -300);
const sp = (await cam()).speed;
await page.mouse.up({ button: 'right' });
check(!(await cam()).flying, '松开右键退出飞行');
if (failures) console.log('  事件记录：' + (await page.evaluate(() => window.__evlog.join(' '))));
await page.keyboard.press('KeyE');
check((await st()).tool === 'rotate', '松开右键后 E 恢复为旋转工具');
await page.keyboard.press('KeyW');
console.log('  飞行速度（滚轮调整后）：' + sp.toFixed(2) + ' m/s');

console.log('2. 选中描边开关');
const s0 = await st();
const ball = s0.entities.find((e) => e.name === 'Ball_Gold');
await page.evaluate(() => { const c = window.__aige.camera(); return c; });
await page.locator('button', { hasText: '俯视' }).click();
await page.locator('button', { hasText: '聚焦' }).click();
let p = await page.evaluate((id) => window.__aige.screenOf(id), ball.id);
// 先确保 Ball_Gold 在画面里：选中它再聚焦
await page.evaluate(() => {});
await page.mouse.click(p.x, p.y);
await sleep(200);
let s1 = await st();
if (!s1.selection.includes(ball.id)) {
  await page.keyboard.press('Escape');
  check(false, '点击 Ball_Gold 选中（当前选中：' + s1.selection.join(',') + '）');
} else check(true, '点击视口选中 Ball_Gold');
await page.keyboard.press('KeyF');
await sleep(400);
await page.screenshot({ path: path.join(shots, 'ui-outline-on.png') });
await page.keyboard.press('KeyO');
check((await st()).showOutline === false, '按 O 关闭描边');
await sleep(200);
await page.screenshot({ path: path.join(shots, 'ui-outline-off.png') });
await page.locator('button', { hasText: '描边' }).click();
check((await st()).showOutline === true, '工具栏按钮重新开启描边');

console.log('3. 从系统拖入文件导入（模拟 drop 事件）');
const tex = s0.assets.find((a) => a.type === 'texture');
const glb = s0.assets.find((a) => a.type === 'model' && a.path.endsWith('.glb'));
const nAssets = s0.assets.length, nEnt = s0.entities.length;
await page.evaluate(async ({ texPath, glbPath, x, y }) => {
  const get = async (p, name) => new File([await (await fetch('/project/' + p.split('/').map(encodeURIComponent).join('/'))).blob()], name);
  const dt = new DataTransfer();
  dt.items.add(await get(glbPath, 'dropped-cube.glb'));
  const canvas = document.querySelector('.viewport canvas');
  for (const type of ['dragenter', 'dragover', 'drop']) canvas.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true, clientX: x, clientY: y }));
  const dt2 = new DataTransfer();
  dt2.items.add(await get(texPath, 'dropped-tex.png'));
  for (const type of ['dragenter', 'dragover', 'drop']) document.querySelector('.bottom').dispatchEvent(new DragEvent(type, { dataTransfer: dt2, bubbles: true, cancelable: true, clientX: 50, clientY: 850 }));
}, { texPath: tex.path, glbPath: glb.path, x: cx, y: cy });
await page.waitForFunction((n) => window.__aige.state().assets.length >= n + 2, nAssets, { timeout: 15000 }).catch(() => {});
await sleep(800);
const s3 = await st();
const newAssets = s3.assets.filter((a) => !s0.assets.some((b) => b.guid === a.guid));
check(newAssets.some((a) => /^assets\/models\/dropped-cube(_\d+)?\.glb$/.test(a.path)), '拖入的 glb 入库到 assets/models/（重名自动加 _N）');
check(newAssets.some((a) => /^assets\/textures\/dropped-tex(_\d+)?\.png$/.test(a.path)), '拖入的 png 入库到 assets/textures/');
const placed = s3.entities.filter((e) => !s0.entities.some((b) => b.id === e.id));
check(placed.length === 1 && placed[0].components.Model?.asset === newAssets.find((a) => a.type === 'model')?.guid, '拖到视口里的单个模型直接放进场景：' + placed.map((e) => e.name).join(','));

console.log('4. 资源拖进视口：材质赋给物体');
const rimMat = s3.assets.find((a) => a.path === 'materials/RimFlash.material.json');
const target = s3.entities.find((e) => e.name === 'Ball_Gold');
p = await page.evaluate((id) => window.__aige.screenOf(id), target.id);
await page.evaluate(({ guid, x, y }) => {
  const dt = new DataTransfer();
  dt.setData('application/x-aige-asset', guid);
  const el = document.querySelector('.viewport');
  for (const type of ['dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true, clientX: x, clientY: y }));
}, { guid: rimMat.guid, x: p.x, y: p.y });
await sleep(800);
const s4 = await st();
check(s4.entities.find((e) => e.id === target.id).components.Primitive.material === rimMat.guid, '把 RimFlash 拖到 Ball_Gold 上完成赋材质');
await page.screenshot({ path: path.join(shots, 'ui-rim.png') });
await page.keyboard.press('Control+z');
await sleep(600);
check((await st()).entities.find((e) => e.id === target.id).components.Primitive.material !== rimMat.guid, 'Ctrl+Z 撤销赋材质');

console.log('5. 资源属性：材质编辑');
await page.locator('.bottom .tabs button', { hasText: '资源' }).click();
await page.locator('.tile', { hasText: 'Chrome.material.json' }).click();
await page.waitForSelector('.right .comp-title:has-text("菲涅尔描边")', { timeout: 5000 });
check(await page.locator('.right .panel-title', { hasText: '资源属性' }).count() === 1, '选中资源后右侧切到“资源属性”，Details 不显示资源参数');
const readRim = () => page.evaluate(async () => !!(await (await fetch('/project/materials/Chrome.material.json?x=' + Date.now())).json()).features?.rim?.enabled);
const rim0 = await readRim();
// 复选框是受控组件：状态在 Core 写盘、资产刷新后才更新，所以用 click 再检查文件
await page.locator('.right .comp-title:has-text("菲涅尔描边") input[type=checkbox]').click();
await sleep(800);
check((await readRim()) === !rim0, '点击“菲涅尔描边”开关写入材质文件（' + rim0 + ' → ' + !rim0 + '）');
await page.keyboard.press('Control+z');
await sleep(600);
check((await readRim()) === rim0, 'Ctrl+Z 撤销材质修改');

console.log('6. 清理：撤销拖入时放置的模型');
const hist = await page.evaluate(() => window.__aige.state().history.filter((h) => !h.undone).map((h) => h.label));
check(hist.some((l) => l.startsWith('放置模型 dropped-cube')), '撤销历史里有“放置模型 dropped-cube”');
// 焦点还在复选框上：Ctrl+Z 也要生效（撤销最近一个未撤销的事务，也就是放置模型）
const placedId = placed[0]?.id;
await page.keyboard.press('Control+z');
await sleep(600);
check(!(await st()).entities.some((e) => e.id === placedId), '焦点在复选框上按 Ctrl+Z，撤销了放置的模型');
check(errors.length === 0, '页面 0 报错' + (errors.length ? '：' + errors.slice(0, 5).join(' | ') : ''));
await browser.close();
console.log(failures ? '\n失败 ' + failures + ' 项' : '\n全部通过');
process.exit(failures ? 1 : 0);