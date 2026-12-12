// 编辑器界面冒烟测试（Playwright）：右键飞行、描边开关、拖放导入、资源拖进视口、材质编辑。
// 用法：node tools/ui-smoke.mjs --url <编辑器地址> [--project <项目目录>] [--channel msedge|chrome] [--playwright <playwright-core 目录>] [--shots <截图目录>] [--slot-model <模型文件名片段>]
// 前置：先跑 e2e-assets（会建 Ball_Gold、RimFlash、Chrome 等），--sources 里要有一个带内嵌贴图材质的 glb；
// 默认用 poc/preview-panel/make-test-assets.js 生成的 poc-textured-cube.glb，可用 --slot-model 换成别的模型。
// 传 --project 时，测试结束后通过 MCP 删除测试中导入的资源（导入不进撤销历史）。
// 无头 Chromium 一般没有 WebGPU，会走 WebGL2 后端，正好覆盖 T0/T1 的渲染路径。
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { url: { type: 'string' }, playwright: { type: 'string' }, shots: { type: 'string' }, channel: { type: 'string', default: 'msedge' }, project: { type: 'string' }, 'slot-model': { type: 'string', default: 'poc-textured-cube' } } });
const slotModel = values['slot-model'];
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
const st = () => page.evaluate(() => { const s = window.__aige.state(); return { tool: s.tool, selection: s.selection, showOutline: s.viewSettings.outline, gameView: s.gameView, viewSettings: s.viewSettings, backend: s.stats.backend, assets: s.assets.map((a) => ({ guid: a.guid, path: a.path, type: a.type })), entities: s.doc.entities.map((e) => ({ id: e.id, name: e.name, parent: e.parent, folder: e.folder, hidden: e.hidden, components: e.components })) }; });
const cam = () => page.evaluate(() => window.__aige.camera());
/** 在资源浏览器里打开文件夹（点目录树） */
const openDir = async (d) => {
  await page.locator('.bottom .tabs button', { hasText: '资源' }).click();
  const seg = d.split('/');
  await page.locator('.folder-tree .row[title="' + seg[0] + '"]').click();
  for (let i = 2; i <= seg.length; i++) await page.locator('.asset-grid .tile.folder[title="' + seg.slice(0, i).join('/') + '"]').dblclick();
};
const dirOf = (p) => p.slice(0, p.lastIndexOf('/'));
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

console.log('1.1 层级列表多选');
const names = ['Prop_1', 'Prop_2', 'Prop_3', 'Prop_4'];
const idOf = async (n) => (await st()).entities.find((e) => e.name === n).id;
await page.locator('.left .row .name').getByText('Prop_1', { exact: true }).click();
await page.locator('.left .row .name').getByText('Prop_4', { exact: true }).click({ modifiers: ['Shift'] });
let sel = (await st()).selection;
const want = await Promise.all(names.map(idOf));
check(sel.length === 4 && want.every((x) => sel.includes(x)), 'Shift 点击选中 Prop_1 到 Prop_4（' + sel.length + ' 个）');
await page.locator('.left .row .name').getByText('Prop_2', { exact: true }).click({ modifiers: ['Control'] });
sel = (await st()).selection;
check(sel.length === 3 && !sel.includes(want[1]), 'Ctrl 点击取消 Prop_2');
await page.locator('.left .row .name').getByText('Prop_6', { exact: true }).click({ modifiers: ['Control', 'Shift'] });
sel = (await st()).selection;
check(sel.length === 6 && sel.includes(want[1]) && sel.includes(await idOf('Prop_6')), 'Ctrl+Shift 把起点 Prop_2 到 Prop_6 的范围追加到已选（共 ' + sel.length + ' 个）');
await page.keyboard.press('Escape');

console.log('1.2 大纲：文件夹、显示隐藏、打组');
check((await page.locator('.left .panel-title').first().innerText()).startsWith('大纲'), '面板名称是“大纲”');
const snap0 = JSON.stringify((await st()).entities);
const folders0 = JSON.stringify(await page.evaluate(() => window.__aige.state().doc.settings.outlinerFolders ?? null));
const nTxn0 = await page.evaluate(() => window.__aige.state().history.filter((h) => !h.undone).length);
// 按 ID 定位行（场景里可能已经有同名对象，例如用户自己建的 Group）
const rowById = (id) => page.locator('.outliner .row[data-id="' + id + '"]');
const row = (n) => (n === 'Group' ? rowById(newGroupId) : page.locator('.outliner .row').filter({ has: page.locator('.name').getByText(n, { exact: true }) }).first());
let newGroupId = '';
await page.locator('.outliner button', { hasText: '+ 文件夹' }).click();
await page.locator('.dialog-input').fill('道具');
await page.keyboard.press('Enter');
await page.waitForSelector('.outliner .folder-row[title="道具"]', { timeout: 5000 });
check(true, '新建空文件夹“道具”（写入场景 settings）');
const p1 = await idOf('Prop_1');
const w1 = await page.evaluate((id) => window.__aige.worldPos(id), p1);
await row('Prop_1').dragTo(page.locator('.outliner .folder-row[title="道具"]'));
await sleep(500);
check((await st()).entities.find((e) => e.id === p1).folder === '道具', '把 Prop_1 拖进文件夹');
check(JSON.stringify(await page.evaluate((id) => window.__aige.worldPos(id), p1)) === JSON.stringify(w1), '放进文件夹不改变位置');
await row('Prop_1').locator('.eye').click();
await sleep(400);
check((await st()).entities.find((e) => e.id === p1).hidden === true && (await page.evaluate((id) => window.__aige.nodeShown(id), p1)) === false, '点眼睛隐藏 Prop_1（视口里不显示）');
await page.locator('.outliner .folder-row[title="道具"] .eye').click();
await sleep(400);
check(!(await st()).entities.find((e) => e.id === p1).hidden, '点文件夹的眼睛显示里面全部');
const p2 = await idOf('Prop_2'), p3 = await idOf('Prop_3');
const p2Parent0 = (await st()).entities.find((e) => e.id === p2).parent;
const w2 = await page.evaluate((id) => window.__aige.worldPos(id), p2), w3 = await page.evaluate((id) => window.__aige.worldPos(id), p3);
await row('Prop_2').click();
await row('Prop_3').click({ modifiers: ['Control'] });
await page.keyboard.press('Control+g');
await sleep(500);
await page.keyboard.press('Escape'); // 退出打组后的行内重命名
await sleep(200);
const s12 = await st();
const g = s12.entities.find((e) => e.id === s12.entities.find((x) => x.id === p2).parent);
newGroupId = g?.id ?? '';
check(!!g && g.name === 'Group' && s12.entities.find((e) => e.id === p3).parent === g.id, 'Ctrl+G 打组：Prop_2、Prop_3 挂到新的 Group 下');
check(JSON.stringify(await page.evaluate((id) => window.__aige.worldPos(id), p2)) === JSON.stringify(w2) && JSON.stringify(await page.evaluate((id) => window.__aige.worldPos(id), p3)) === JSON.stringify(w3), '打组后世界位置不变');
await row('Group').click();
await page.keyboard.press('KeyH');
await sleep(400);
check((await page.evaluate((id) => window.__aige.nodeShown(id), p2)) === false && (await row('Prop_2').getAttribute('class')).includes('is-hidden'), 'H 隐藏组，子对象一起隐藏（大纲里变暗）');
await page.keyboard.press('Control+h');
await sleep(400);
check((await page.evaluate((id) => window.__aige.nodeShown(id), p2)) === true, 'Ctrl+H 全部显示');
await row('Group').click();
await page.keyboard.press('Shift+KeyG');
await sleep(500);
const s13 = await st();
check(!s13.entities.some((e) => e.id === g.id) && s13.entities.find((e) => e.id === p2).parent === p2Parent0 && (await st()).gameView === false, 'Shift+G 解组（不会触发游戏视图）');
await row('Prop_4').dragTo(row('Prop_5'));
await sleep(500);
const p4 = await idOf('Prop_4');
check((await st()).entities.find((e) => e.id === p4).parent === (await idOf('Prop_5')), '把 Prop_4 拖到 Prop_5 上成为子对象');
await page.locator('.outliner .folder-row[title="道具"]').click({ button: 'right' });
await page.locator('.menu.ctx .item', { hasText: '删除文件夹' }).click();
await sleep(500);
check(!(await st()).entities.find((e) => e.id === p1).folder, '删除文件夹，里面的 Prop_1 保留并移到根');
await page.screenshot({ path: path.join(shots, 'ui-outliner.png') });
const nTxn1 = await page.evaluate(() => window.__aige.state().history.filter((h) => !h.undone).length);
for (let i = nTxn1 - nTxn0; i > 0; i--) { await page.keyboard.press('Control+z'); await sleep(250); }
await sleep(500);
check(JSON.stringify((await st()).entities) === snap0 && JSON.stringify(await page.evaluate(() => window.__aige.state().doc.settings.outlinerFolders ?? null)) === folders0, '撤销 ' + (nTxn1 - nTxn0) + ' 步后场景（含大纲文件夹）完全恢复');
await page.locator('.outliner .list').click({ position: { x: 5, y: 5 } }).catch(() => {});
await page.keyboard.press('Escape');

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
check((await st()).gameView === false, '默认是编辑视图');
await page.keyboard.press('KeyG');
check((await st()).gameView === true, '按 G 进入游戏视图');
await sleep(300);
await page.screenshot({ path: path.join(shots, 'ui-gameview.png') });
await page.keyboard.press('KeyG');
check((await st()).gameView === false, '再按 G 退出游戏视图');
await page.keyboard.press('KeyO');
check((await st()).showOutline === true, 'O 键不再切换描边');
await page.locator('button', { hasText: '视口 ▾' }).click();
await page.locator('.menu label', { hasText: '选中描边' }).click();
check((await st()).showOutline === false, '视口菜单里关闭“选中描边”');
await sleep(200);
await page.screenshot({ path: path.join(shots, 'ui-outline-off.png') });
await page.locator('.menu label', { hasText: '选中描边' }).click();
check((await st()).showOutline === true, '视口菜单里重新开启“选中描边”');
await page.locator('.menu label', { hasText: '网格' }).click();
check((await st()).viewSettings.grid === false, '视口菜单里关闭网格');
await page.locator('.menu label', { hasText: '网格' }).click();
await page.mouse.move(5, 300);

console.log('2.1 颜色实时预览（拖动颜色选择器时不写盘）');
const sky = s0.entities.find((e) => e.components.SkyLight);
if (sky) {
  await page.locator('.left .row', { hasText: sky.name }).click();
  // 天光可能被之前的自测（e2e-assets 第 5 步）切成了贴图模式：先切回 6 方向颜色，本节结束时撤销
  const skyWasTexture = (sky.components.SkyLight.mode ?? 'colors') !== 'colors';
  if (skyWasTexture) {
    await page.locator('.sky .field', { hasText: '来源' }).locator('select').selectOption('colors');
    await page.waitForSelector('.sky-lobes', { timeout: 5000 });
    console.log('  （天光原为贴图模式，已临时切到 6 方向颜色）');
  }
  const upInput = page.locator('.sky-row-up input[type=color]');
  const orig = await upInput.inputValue();
  await upInput.evaluate((el) => { el.value = '#ff0000'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await sleep(150);
  const live = await page.evaluate((id) => window.__aige.viewComponents(id)?.SkyLight?.up, sky.id);
  const stored = (await st()).entities.find((e) => e.id === sky.id).components.SkyLight.up;
  check(live === '#ff0000' && stored === orig, '拖动中：视口已用 #ff0000（' + live + '），场景数据仍是 ' + stored);
  await upInput.evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, orig);
  await sleep(300);
  check((await page.evaluate((id) => window.__aige.viewComponents(id)?.SkyLight?.up, sky.id)) === orig, '选回原色关闭：撤回预览，不产生修改');

  console.log('2.2 天光 6 个方向独立控制');
  await page.waitForSelector('.sky-lobes', { timeout: 5000 });
  check(await page.locator('.sky-dot').count() === 6, '天光面板：全景图上有 6 个方向点');
  const north0 = await page.evaluate(() => window.__aige.envSample(0, 0, -1));
  const eDir0 = (await st()).entities.find((e) => e.id === sky.id).components.SkyLight.eastDir ?? [90, 0];
  const eastColor = page.locator('.sky-row-east input[type=color]');
  const eOrig = await eastColor.inputValue();
  await eastColor.evaluate((el) => { el.value = '#ff0000'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
  await sleep(600);
  const eastAz = page.locator('.sky-row-east input[type=range]').first();
  await eastAz.evaluate((el) => { el.value = '0'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await sleep(200);
  const northLive = await page.evaluate(() => window.__aige.envSample(0, 0, -1));
  const storedDir = (await st()).entities.find((e) => e.id === sky.id).components.SkyLight.eastDir;
  check(northLive[0] > north0[0] * 1.3 && northLive[0] > northLive[2], '拖动“东”的方位角到 0°（北）：北面实时变红 ' + north0.join(',') + ' → ' + northLive.join(',') + '，未提交（' + JSON.stringify(storedDir ?? [90, 0]) + '）');
  const east1 = await page.evaluate(() => window.__aige.envSample(1, 0, 0));
  check(east1[0] < northLive[0], '东面不再是红色（' + east1.join(',') + '）：方向不是固定的 6 个轴');
  await eastAz.evaluate((el) => el.dispatchEvent(new Event('change', { bubbles: true })));
  await sleep(600);
  check(JSON.stringify((await st()).entities.find((e) => e.id === sky.id).components.SkyLight.eastDir) === JSON.stringify([0, eDir0[1]]), '松开滑条才提交 eastDir = [0, ' + eDir0[1] + ']（仰角不变）');
  await page.screenshot({ path: path.join(shots, 'ui-sky-lobes.png') });
  await page.keyboard.press('Control+z'); await sleep(500);
  await page.keyboard.press('Control+z'); await sleep(500);
  const back = (await st()).entities.find((e) => e.id === sky.id).components.SkyLight;
  check(back.east === eOrig && JSON.stringify(back.eastDir ?? [90, 0]) === JSON.stringify(eDir0), 'Ctrl+Z 两次恢复颜色和方向（' + eOrig + '，' + JSON.stringify(eDir0) + '）');
  if (skyWasTexture) {
    await page.keyboard.press('Control+z'); await sleep(500);
    check((await st()).entities.find((e) => e.id === sky.id).components.SkyLight.mode === sky.components.SkyLight.mode, '撤销临时切换，天光恢复为 ' + sky.components.SkyLight.mode + ' 模式');
  }
} else check(false, '场景里没有天光');

const chromeMat = s0.assets.find((a) => a.path === 'materials/Chrome.material.json');
await openDir('materials');
await page.locator('.tile', { hasText: 'Chrome.material.json' }).click();
const baseInput = page.locator('.right .comp', { hasText: '基础参数' }).locator('.field', { hasText: '基础色' }).locator('input[type=color]');
const bOrig = await baseInput.inputValue();
await baseInput.evaluate((el) => { el.value = '#00ff00'; el.dispatchEvent(new Event('input', { bubbles: true })); });
await sleep(150);
const fileNow = await page.evaluate(async () => (await (await fetch('/project/materials/Chrome.material.json?x=' + Date.now())).json()).params.baseColor);
check((await page.evaluate((g) => window.__aige.materialDoc(g)?.params.baseColor, chromeMat.guid)) === '#00ff00' && fileNow === bOrig, '材质颜色拖动中实时生效，文件未改（' + fileNow + '）');
await baseInput.evaluate((el) => { el.dispatchEvent(new Event('change', { bubbles: true })); });
await sleep(800);
const fileAfter = await page.evaluate(async () => (await (await fetch('/project/materials/Chrome.material.json?x=' + Date.now())).json()).params.baseColor);
check(fileAfter === '#00ff00', '关闭颜色选择器才提交写盘');
await page.keyboard.press('Control+z');
await sleep(800);
check((await page.evaluate(async () => (await (await fetch('/project/materials/Chrome.material.json?x=' + Date.now())).json()).params.baseColor)) === bOrig, 'Ctrl+Z 撤销颜色');

console.log('3. 从系统拖入文件导入（模拟 drop 事件）');
await openDir('assets');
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
  const g = document.querySelector('.asset-grid').getBoundingClientRect();
  for (const type of ['dragenter', 'dragover', 'drop']) document.querySelector('.asset-grid').dispatchEvent(new DragEvent(type, { dataTransfer: dt2, bubbles: true, cancelable: true, clientX: g.right - 20, clientY: g.bottom - 10 }));
}, { texPath: tex.path, glbPath: glb.path, x: box.x + box.width * 0.2, y: box.y + box.height * 0.8 });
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
await openDir('materials');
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

console.log('4.1 模型缩略图');
await openDir('assets');
await page.locator('.asset-tools select').selectOption('model');
const nModels = (await st()).assets.filter((a) => a.type === 'model').length;
await page.waitForFunction((n) => document.querySelectorAll('.asset-grid img.thumb.model').length >= n, nModels, { timeout: 60000 }).catch(() => {});
const thumbs = await page.evaluate(async () => {
  const out = [];
  for (const img of document.querySelectorAll('.asset-grid img.thumb.model')) {
    await img.decode().catch(() => {});
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 10) n++;
    out.push(Math.round((n / (d.length / 4)) * 100));
  }
  return out;
});
check(thumbs.length === nModels && thumbs.every((p) => p > 3), '所有模型都有缩略图（' + thumbs.length + '/' + nModels + '，画面覆盖率 ' + thumbs.join('%、') + '%）');
await page.screenshot({ path: path.join(shots, 'ui-thumbs.png') });
await page.locator('.asset-tools select').selectOption('');

console.log('5.0 撤销拖入时放置的模型');
const hist = await page.evaluate(() => window.__aige.state().history.filter((h) => !h.undone).map((h) => h.label));
check(hist.some((l) => l.startsWith('放置模型 dropped-cube')), '撤销历史里有“放置模型 dropped-cube”');
// 焦点还在复选框上：Ctrl+Z 也要生效（撤销最近一个未撤销的事务，也就是放置模型）
const placedId = placed[0]?.id;
await page.keyboard.press('Control+z');
await sleep(600);
check(!(await st()).entities.some((e) => e.id === placedId), '焦点在复选框上按 Ctrl+Z，撤销了放置的模型');

console.log('5.1 模型材质槽');
const glbAsset = (await st()).assets.find((a) => a.type === 'model' && a.path.split('/').pop().includes(slotModel));
if (!glbAsset) { console.log('  ✕ 找不到材质槽测试用的模型（文件名含 ' + slotModel + '），先用 e2e-assets 导入 make-test-assets.js 生成的素材'); process.exit(1); }
const slotName = glbAsset.path.split('/').pop().replace(/\.[^.]+$/, '');
await openDir(dirOf(glbAsset.path));
await page.locator('.tile', { hasText: slotModel }).first().click();
await page.waitForSelector('.right .comp-title:has-text("材质槽")', { timeout: 15000 });
const slotCount = await page.locator('.right .slot').count();
check(slotCount > 0, '资源属性列出模型自带材质槽：' + slotCount + ' 个');
const chips = await page.locator('.right .tex-chip:not(.missing)').count();
check(chips > 0, '材质槽显示自带贴图缩略图：' + chips + ' 张');
await page.locator('.right .tex-chip:not(.missing)').first().click();
await page.waitForSelector('.viewer-canvas', { timeout: 10000 });
await page.waitForFunction(() => document.querySelector('.viewer-foot') && !document.querySelector('.viewer-stage .empty'), null, { timeout: 10000 });
const px = async () => page.evaluate(() => { const c = document.querySelector('.viewer-canvas'); const d = c.getContext('2d').getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data; return [...d]; });
const rgba = await px();
await page.keyboard.press('KeyR');
const red = await px();
check(red[0] === rgba[0] && red[1] === rgba[0] && red[2] === rgba[0] && red[3] === 255, '贴图查看器 R 通道显示为灰度（中心像素 ' + rgba.join(',') + ' → ' + red.join(',') + '）');
await page.keyboard.press('KeyA');
const al = await px();
check(al[0] === rgba[3], 'A 通道显示透明度（' + al[0] + '）');
await page.screenshot({ path: path.join(shots, 'ui-viewer.png') });
await page.keyboard.press('Escape');
check(await page.locator('.viewer').count() === 0, 'Esc 关闭查看器');

const modelEnt = (await st()).entities.find((e) => e.components.Model?.asset === glbAsset.guid);
await page.locator('.left .row', { hasText: modelEnt.name }).click();
await page.waitForSelector('.right .slots .slot', { timeout: 15000 });
const srcText = await page.locator('.right .slots .badge').first().innerText();
check(srcText === '模型自带', 'Details 显示每个槽正在使用的材质和来源：' + srcText);
const slotKey = await page.locator('.right .slots .slot .strong').first().innerText();
const rimGuid = (await st()).assets.find((a) => a.path === 'materials/RimFlash.material.json').guid;
await page.locator('.right .slots .slot').first().locator('select').selectOption(rimGuid);
await sleep(800);
const over = (await st()).entities.find((e) => e.id === modelEnt.id).components.Model.slots;
check(over[slotKey] === rimGuid, '按槽覆盖写入 Model.slots.' + slotKey);
check((await page.locator('.right .slots .badge').first().innerText()) === '实例按槽覆盖', '来源变成“实例按槽覆盖”');
await page.screenshot({ path: path.join(shots, 'ui-slot-override.png') });
await page.keyboard.press('Escape');
await page.keyboard.press('Control+z');
await sleep(600);

await openDir(dirOf(glbAsset.path));
await page.locator('.tile', { hasText: slotModel }).first().click();
await page.waitForSelector('.right .comp-title:has-text("材质槽")', { timeout: 15000 });
const nMat0 = (await st()).assets.filter((a) => a.type === 'material').length;
await page.locator('.right button', { hasText: '全部转为可编辑材质' }).click();
await page.waitForFunction((n) => window.__aige.state().assets.filter((a) => a.type === 'material').length >= n + 1, nMat0, { timeout: 20000 }).catch(() => {});
await sleep(1500);
const s51 = await st();
const meta = (await page.evaluate((g) => window.__aige.state().assets.find((a) => a.guid === g).meta, glbAsset.guid));
const newMats = Object.values(meta.materials ?? {});
check(newMats.length === slotCount, '转换后每个槽都有资源默认材质：' + newMats.length + '/' + slotCount);
const firstMat = await page.evaluate(async (g) => { const a = window.__aige.state().assets.find((x) => x.guid === g); return (await (await fetch('/project/' + a.path + '?x=' + Date.now())).json()); }, newMats[0]);
check(!!firstMat.textures?.baseColor, '转换出的材质带基础色贴图（' + Object.keys(firstMat.textures ?? {}).join('、') + '）');
await page.locator('.left .row', { hasText: modelEnt.name }).click();
await sleep(400);
check((await page.locator('.right .slots .badge').first().innerText()) === '资源默认', 'Details 来源变成“资源默认”');
await page.screenshot({ path: path.join(shots, 'ui-slot-extracted.png') });

console.log('6. 清理：撤销转换材质产生的事务');
for (let i = 0; i < 6; i++) {
  const top = await page.evaluate(() => window.__aige.state().history.filter((h) => !h.undone).at(-1)?.label ?? '');
  if (!(top.startsWith('修改资产设置 ' + slotName) || top.startsWith('新建材质 ' + slotName))) break;
  await page.locator('.right').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press('Control+z');
  await sleep(500);
}
check(!Object.keys((await page.evaluate((g) => window.__aige.state().assets.find((a) => a.guid === g).meta, glbAsset.guid)).materials ?? {}).length, '撤销后模型没有资源默认材质');
console.log('4.2 资源目录与右键菜单');
await openDir('assets');
await page.locator('.folder-tree .row .name').getByText('textures', { exact: true }).click();
check((await page.evaluate(() => window.__aige.state().assetDir)) === 'assets/textures', '目录树点击打开 assets/textures');
await page.locator('.asset-grid').click({ button: 'right', position: { x: 600, y: 120 } });
await page.locator('.menu.ctx .item', { hasText: '新建文件夹' }).click();
await page.locator('.dialog-input').fill('ui_test');
await page.keyboard.press('Enter');
await page.waitForFunction(() => window.__aige.state().assetDir === 'assets/textures/ui_test', null, { timeout: 5000 }).catch(() => {});
check((await page.evaluate(() => window.__aige.state().folders.map((f) => f.path))).includes('assets/textures/ui_test'), '空白处右键 → 新建文件夹 ui_test，并自动打开');
await page.locator('.crumbs a', { hasText: 'textures' }).click();
const texTile = page.locator('.tile', { hasText: 'dropped-tex' }).first();
const texName = (await texTile.locator('.tile-name').innerText()).trim();
const texGuid = (await st()).assets.find((a) => a.path === 'assets/textures/' + texName).guid;
await texTile.dragTo(page.locator('.tile.folder', { hasText: 'ui_test' }));
await page.waitForFunction((g) => window.__aige.state().assets.find((a) => a.guid === g)?.path.includes('/ui_test/'), texGuid, { timeout: 5000 }).catch(() => {});
check((await st()).assets.find((a) => a.guid === texGuid).path === 'assets/textures/ui_test/' + texName, '把贴图拖到文件夹上移动进去，GUID 不变');
check(await page.locator('.drop').count() === 0, '拖放结束后没有残留的高亮');
await page.locator('.tile.folder', { hasText: 'ui_test' }).dblclick();
await page.locator('.tile', { hasText: texName }).click({ button: 'right' });
const menuItems = await page.locator('.menu.ctx .item').allInnerTexts();
check(['查看通道', '重命名', '复制 GUID', '复制路径', '在系统文件夹中显示', '删除'].every((k) => menuItems.some((m) => m.includes(k))), '资源右键菜单：' + menuItems.map((m) => m.split('\n')[0]).join(' / '));
await page.locator('.menu.ctx .item', { hasText: '重命名' }).click();
await page.locator('.dialog-input').fill('renamed');
await page.keyboard.press('Enter');
await page.waitForFunction((g) => window.__aige.state().assets.find((a) => a.guid === g)?.name === 'renamed.png', texGuid, { timeout: 5000 }).catch(() => {});
check((await st()).assets.find((a) => a.guid === texGuid).path.endsWith('/renamed.png'), '重命名为 renamed（自动保留 .png）');
await page.locator('.tile', { hasText: 'renamed.png' }).click();
await page.keyboard.press('Delete');
await page.waitForSelector('.dialog', { timeout: 5000 });
const dlg = await page.locator('.dialog').innerText();
check(dlg.includes('删除 renamed.png') && dlg.includes('撤销'), '按 Delete 弹出删除确认（' + dlg.split('\n')[0] + '）');
check((await st()).entities.length === (await st()).entities.length && (await page.locator('.dialog').count()) === 1, '确认前没有删除');
await page.locator('.dialog button', { hasText: '删除' }).click();
await page.waitForFunction((g) => !window.__aige.state().assets.some((a) => a.guid === g), texGuid, { timeout: 5000 }).catch(() => {});
check(!(await st()).assets.some((a) => a.guid === texGuid), '确认后删除（移到回收站）');
await page.keyboard.press('Control+z');
await page.waitForFunction((g) => window.__aige.state().assets.some((a) => a.guid === g), texGuid, { timeout: 5000 }).catch(() => {});
const restored = (await st()).assets.some((a) => a.guid === texGuid);
check(restored, 'Ctrl+Z 恢复删除的资源（GUID 不变）');
await page.locator('.crumbs a', { hasText: 'textures' }).click();
await page.locator('.folder-tree .row .name').getByText('ui_test', { exact: true }).click({ button: 'right' });
await page.locator('.menu.ctx .item', { hasText: '删除' }).click();
await page.locator('.dialog button', { hasText: '删除' }).click();
await page.waitForFunction(() => !window.__aige.state().folders.some((f) => f.path.endsWith('/ui_test')), null, { timeout: 5000 }).catch(() => {});
check(!(await page.evaluate(() => window.__aige.state().folders.map((f) => f.path))).some((p) => p.endsWith('/ui_test')), '目录树右键删除文件夹（连同里面的资源）');
await page.screenshot({ path: path.join(shots, 'ui-folders.png') });
await page.locator('.folder-tree .row .name').getByText('assets', { exact: true }).click();

check(errors.length === 0, '页面 0 报错' + (errors.length ? '：' + errors.slice(0, 5).join(' | ') : ''));
const leftovers = (await page.evaluate(() => window.__aige.state().assets.map((a) => a.path))).filter((p) => !s0.assets.some((a) => a.path === p));
await browser.close();
if (values.project && leftovers.length) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const engine = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const client = new Client({ name: 'ui-smoke-cleanup', version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--project', path.resolve(values.project)], stderr: 'ignore' }));
  const r = await client.callTool({ name: 'asset_manage', arguments: { action: 'delete', items: leftovers, confirm: true } });
  console.log('清理测试导入的 ' + leftovers.length + ' 个资源：' + (r.isError ? '失败 ' + r.content[0].text : '完成'));
  await client.close();
}
console.log(failures ? '\n失败 ' + failures + ' 项' : '\n全部通过');
process.exit(failures ? 1 : 0);