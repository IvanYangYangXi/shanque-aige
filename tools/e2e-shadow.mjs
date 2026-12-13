// 编辑视口级联阴影验收（docs/04 第 7 节）：模拟「选择小物体 → 聚焦 → 拉远」的相机几何，
// 验证 CSM 的覆盖距离随相机到焦点放大、级数按后端适配、低画质切档能正确拆装代理光。
// 用法：node tools/e2e-shadow.mjs [--root <项目父目录>] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' }, headed: { type: 'boolean' }, shots: { type: 'string' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'wt', 'projects-shadow'));
mkdirSync(root, { recursive: true });
const name = 'shadow-e2e-' + Date.now();
const pwDir = 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core';
const { chromium } = createRequire(import.meta.url)(pwDir);
let failures = 0;
const check = (ok, msg) => { console.log((ok ? '  ✓ ' : '  ✕ ') + msg); if (!ok) failures++; };

const env = { ...process.env }; delete env.AIGE_PROJECTS_ROOT;
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp'], env, stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-shadow', version: '0.1.0' });
await client.connect(transport);
const call = async (n, args = {}) => { const r = await client.callTool({ name: n, arguments: args }); return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}'); };
const created = await call('project_create', { name, dir: root });
const opened = await call('project_open', { path: path.join(root, name) });
const url = opened.data?.url;
if (!created.ok || !url) throw new Error('新建/打开项目失败：' + JSON.stringify(created) + JSON.stringify(opened));

// 造几个会投影的实体：内容驱动覆盖要有可投影 AABB，同时留截图时可肉眼确认阴影 pass 在工作
const props = [[-8, 2, -6], [6, 3, 4], [0, 2, 10]];
const ops = props.map((pos, i) => ({ op: 'create', name: 'ShadowProp_' + i, components: { Transform: { pos, rot: [0, i * 20, 0], scale: [1, 1, 1] }, Primitive: { shape: 'box', size: [3, 4, 3], color: '#e9c46a', roughness: 0.8, castShadow: true } } }));
await call('scene_edit', { label: '阴影验收场景', ops });

const browser = await chromium.launch({ channel: 'msedge', headless: !values.headed, args: ['--use-angle=swiftshader', '--disable-features=WebGPU', '--force-device-scale-factor=1'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
await page.goto(url + '&noguide=1');
await page.waitForSelector('.conn.open', { timeout: 30000 });
await page.waitForFunction(() => window.__aige?.shadow?.()?.editor?.mode === 'csm', null, { timeout: 15000 });
const shadow = () => page.evaluate(() => window.__aige.shadow());
const choose = async (mode) => { await page.getByRole('button', { name: '视口 ▾' }).click(); await page.locator('[data-gfx="' + mode + '"]').click(); await page.waitForTimeout(400); };

console.log('1. 编辑视口用的是级联阴影，不是单张自适应阴影');
let d = await shadow();
const g = await page.evaluate(() => window.__aige.gfx());
check(d.editor.mode === 'csm', '编辑器阴影方式 = csm（不是 single）：' + d.editor.mode);
check(d.editor.cascades === 2 && g.software === true, '软件渲染按后端适配 2 级：' + d.editor.cascades);
check(d.editor.mapSize === 512, '阴影贴图沿用后端尺寸 512²：' + d.editor.mapSize);
check(d.single === null, '原方向光已让位给世界空间代理光（single = null）');
check(d.runtime === null, '未运行时不创建运行时 CSM');
// 接触处亮线不是偏置造成的（零偏置仍在），是第一级 texel 太大；只给近处那一级提精度
const lv = d.editor.levels;
check(lv.length === 2 && lv[0].mapSize === 2048 && lv[1].mapSize === 512,
  '软件渲染只把第一级提到 2048²、其余级保持 512²：' + lv.map((l) => l.mapSize).join(','));
check(lv[0].texel <= 0.05, '第一级 texel ' + lv[0].texel.toFixed(4) + 'm ≤ 0.05m（接触处不露亮线）');
// 内容驱动覆盖：阴影范围按可投影实体 AABB 收紧，而不是按相机 far=4000 的空视锥
check(d.editor.contentBox !== null, '内容驱动覆盖：已算出可投影实体 AABB');
check(d.editor.fade === false, 'CSM 末端渐隐已关闭（否则场景最远物体会落在渐隐区，表现为远处阴影消失）');
check(lv.at(-1).texel <= 2, '最远级 texel ' + lv.at(-1).texel.toFixed(4) + 'm ≤ 2m（内容裁剪，不随空视锥膨胀）');

console.log('2. 聚焦小物体后拉远：覆盖距离随相机到焦点放大，焦点始终在 CSM 覆盖内');
// 小物体在原点附近，聚焦后 target 固定在包围盒中心；拉远时 target 不动、相机沿视线后退（EditorCamera.dolly）。
const target = [0, 0.5, 0];
const dir = [0.45, -0.45, 0.77]; // 视线朝下（相机在焦点的斜上方），与默认 home 视角同侧
const len = Math.hypot(...dir);
const u = dir.map((n) => n / len);
console.log('  dist   覆盖距离 maxFar   分割点 breaks   阴影深度 far   焦点在覆盖内');
for (const dist of [1.4, 20, 60, 90, 150, 300, 600]) {
  const pos = target.map((t, i) => t - u[i] * dist);
  await page.evaluate(({ pos, target }) => window.__aige.world.setCamera(pos, target), { pos, target });
  await page.waitForTimeout(700); // 相机变化触发 500ms 逐帧重画，CSM 每帧更新
  if (values.shots) { mkdirSync(values.shots, { recursive: true }); await page.screenshot({ path: path.join(values.shots, 'dist-' + dist + '.png') }); }
  d = await shadow();
  const e = d.editor;
  const ok = e.maxFar >= dist && e.breaks.length === e.cascades && e.breaks[0] > 0 && e.breaks.at(-1) === 1 && e.shadowFar >= e.maxFar;
  console.log('  ' + String(dist).padStart(5) + String(e.maxFar.toFixed(0)).padStart(14) + '   ' + e.breaks.map((b) => b.toFixed(3)).join(', ').padEnd(20) + String(e.shadowFar.toFixed(0)).padStart(10) + (ok ? '   ✓' : '   ✕'));
  check(ok, 'dist=' + dist + ' 时 CSM 覆盖完整（maxFar=' + e.maxFar.toFixed(0) + '）');
  check(e.levels.at(-1).texel <= 2, 'dist=' + dist + ' 时最远级 texel ' + e.levels.at(-1).texel.toFixed(4) + 'm ≤ 2m（不随相机 far 膨胀）');
  // CSM 的分割硬边界是 min(camera.far, maxFar)：内容框最远深度超出去就完全不参与任何级联
  const camPos = d.camera.position, camTarget = d.camera.target;
  const view = camTarget.map((v, i) => v - camPos[i]), viewLen = Math.hypot(...view), vk = view.map((v) => v / viewLen);
  let dFar = 0;
  for (const x of [e.contentBox.min[0], e.contentBox.max[0]])
    for (const y of [e.contentBox.min[1], e.contentBox.max[1]])
      for (const z of [e.contentBox.min[2], e.contentBox.max[2]])
        dFar = Math.max(dFar, (x - camPos[0]) * vk[0] + (y - camPos[1]) * vk[1] + (z - camPos[2]) * vk[2]);
  check(e.maxFar >= dFar, 'dist=' + dist + ' 时 maxFar ' + e.maxFar.toFixed(0) + ' ≥ 内容最远深度 ' + dFar.toFixed(0) + '（远处物体在分割内）');
}

console.log('2.5 接触偏移按每级 texel 自适应（固定 bias 会把阴影推离物体，接触处漏光）');
d = await shadow();
check(d.editor.levels.length === d.editor.cascades, '每一级阴影相机都有诊断数据：' + d.editor.levels.length + ' 级');
for (const [i, l] of d.editor.levels.entries()) {
  // 按 texel 自适应的接触偏移：normalBias = 0.25 texel，bias = 0.1 texel 的归一化深度（near = 1）
  const expectBias = -(0.1 * l.texel) / (l.far - 1);
  check(Math.abs(l.normalBias - 0.25 * l.texel) < 1e-6 && Math.abs(l.bias - expectBias) < 1e-8,
    '级 ' + i + '：texel=' + l.texel.toFixed(4) + '、normalBias=' + l.normalBias.toFixed(4) + '、bias=' + l.bias.toExponential(3));
}

console.log('3. 画质切档时 CSM 正确拆装（画质档管阴影开关，后端适配管级数）');
await choose('low');
d = await shadow();
check(d.editor === null, '低画质关阴影：CSM 控制器已销毁');
check(d.single !== null, '原方向光已恢复（single 有值）');
await choose('normal');
d = await shadow();
check(d.editor?.mode === 'csm' && d.single === null, '切回正常画质：CSM 重新建立');

console.log('4. 静止时仍按需渲染，没有因为 CSM 变成每帧重画');
await page.waitForTimeout(800); // 等切档菜单的 0.5 秒交互期结束，避免把交互期逐帧算进静止帧数
const draws0 = (await page.evaluate(() => window.__aige.gfx())).draws;
await page.waitForTimeout(1200);
const draws1 = (await page.evaluate(() => window.__aige.gfx())).draws;
check(draws1 - draws0 <= 3, '静止 1.2 秒只画 ' + (draws1 - draws0) + ' 帧');

console.log('5. 点「运行」后 T0 单张阴影的范围按世界坐标算（运行时主相机是实体子节点）');
await page.locator('button.play').click();
await page.waitForFunction(() => !!window.__aige?.shadow?.()?.runtime?.mode, null, { timeout: 15000 });
await page.waitForTimeout(1500);
d = await shadow();
const rv = d.runtimeView;
check(d.runtime?.tier === 'T0' && d.runtime?.mode === 'single', '运行时自动档位 T0 走单张自适应阴影：' + JSON.stringify(d.runtime));
check(!!rv?.single && !!rv?.camera, '诊断能读到运行时自己的主相机与阴影灯');
if (rv?.single && rv?.camera) {
  const cp = rv.camera.position, cd = rv.camera.direction;
  const t = cd[1] < -0.05 ? -cp[1] / cd[1] : 15;
  const focus = cp.map((v, i) => v + cd[i] * Math.min(t, 80));
  const dist = Math.hypot(...focus.map((v, i) => v - cp[i]));
  const expectHalf = Math.min(Math.max(dist * 0.9, 4), d.runtime.maxFar);
  check(Math.abs(rv.single.half - expectHalf) < 0.01,
    'half ' + rv.single.half.toFixed(2) + 'm = 世界空间相机到地面焦点距离 ' + dist.toFixed(2) + 'm × 0.9（不是本地坐标塌到 4m）');
  check(rv.single.half > 4, '阴影覆盖没有塌到下限 4m（十米外物体也有阴影）');
  check(Math.abs(rv.single.texel - (2 * rv.single.half) / rv.single.mapSize) < 1e-6, 'texel 与 half / 贴图边长一致');
  check(Math.abs(rv.single.far - (rv.single.half + 60 + rv.single.half * 2 + 20)) < 0.01, '阴影相机 far 随 half 同步放宽');
}
await page.locator('button.play').click(); // 停止运行，恢复编辑视口
check(errors.length === 0, '0 个未捕获错误' + (errors.length ? '：' + errors.slice(0, 2).join(' | ') : ''));

console.log(failures ? '\n失败 ' + failures + ' 项' : '\n全部通过');
await browser.close();
await client.close();
if (failures) process.exitCode = 1;
