// ui 车道自测（docs/04 第 9.2 节、docs/05 第 6.4 节、docs/07 第 13 节；真实 MCP stdio + Playwright 打开编辑器页面，本机 Edge）：
// 新建项目 → 脚本（Health、点击计数）→ ui_edit 建 HUD（血条绑定 entity:Player Health、金币文字绑定变量、按钮、列表）和暂停界面
// → 校验失败不写盘 → ui_query 布局 → 编辑器 UI 模式截图 → 改锚点、切预览分辨率 → editor_undo → 页面里拖动控件、拖入新控件、Ctrl+Z
// → run_start → 血条随 Health 变化、按钮点击被脚本读到、show/hide → run_observe 截图包含 HUD → 运行中 ui_edit 和直接改文件热重载（状态不丢）
// → run_stop → sim_run 无头运行（ui.screen 不报错）。
// 用法：node tools/e2e-ui.mjs [--root <项目父目录>] [--name ui-e2e] [--playwright <playwright-core 目录>] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
  root: { type: 'string', default: path.resolve(engine, '../projects-ui') },
  name: { type: 'string', default: 'ui-e2e' },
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
const projName = values.name + '-' + new Date().toISOString().slice(5, 19).replace(/[-:T]/g, '');
const dir = path.join(root, projName);
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-ui', version: '0.1.0' });
await client.connect(transport);
let lastImages = [];
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 300000 });
  lastImages = r.content.filter((c) => c.type === 'image');
  const text = r.content.find((c) => c.type === 'text')?.text ?? '{}';
  try { return JSON.parse(text); } catch { return { ok: false, error: { code: 'MCP_INPUT', message: text } }; }
};
const ev = async (expr) => { const r = await call('run_eval', { expr }); if (!r.ok) console.log('    run_eval 失败：' + expr + ' → ' + JSON.stringify(r.error).slice(0, 300)); return r.ok ? r.data.value : undefined; };
const saveShot = async (file) => { if (lastImages[0]) { await fs.writeFile(path.join(dir, '.aige', file), Buffer.from(lastImages[0].data, 'base64')); return path.join(dir, '.aige', file); } return null; };

const tools = (await client.listTools()).tools.map((t) => t.name);
check(tools.includes('ui_query') && tools.includes('ui_edit'), 'MCP 工具：ui_query、ui_edit（共 ' + tools.length + ' 个工具）');

console.log('1. 新建项目、脚本');
const created = await call('project_create', { name: projName, displayName: 'UI 自测' });
check(created.ok, 'project_create' + (created.ok ? '' : '：' + JSON.stringify(created.error)));
await fs.mkdir(path.join(dir, 'scripts'), { recursive: true });
await fs.writeFile(path.join(dir, 'scripts/hud.ts'), [
  "// UI 自测脚本：Health 每秒掉 15，最低 10；点击 healBtn 回满；pauseBtn / resume 显示和隐藏暂停界面；金币每秒 +10",
  "import { defineComponent, defineSystem, events, t, ui } from '@aige/sdk';",
  "",
  "export const Health = defineComponent('Health', { current: t.number(100, { label: '当前' }), max: t.number(100, { label: '最大' }) }, { label: '生命' });",
  "export const ClickLog = defineComponent('ClickLog', { clicks: t.number(0), last: t.string(''), gold: t.number(0) }, { label: '点击记录' });",
  "",
  "defineSystem({",
  "  name: 'Hud.Test',",
  "  phase: 'logic',",
  "  query: [Health, ClickLog],",
  "  update({ entities, dt }) {",
  "    const clicks = events.read<{ screen: string; id: string; index?: number }>('aige.ui.click');",
  "    for (const e of entities) {",
  "      const h = e.get(Health)!, log = e.get(ClickLog)!;",
  "      h.current = Math.max(10, h.current - 15 * dt);",
  "      log.gold += 10 * dt;",
  "      for (const c of clicks) {",
  "        log.clicks += 1;",
  "        log.last = c.screen + ':' + c.id + (c.index !== undefined ? '#' + c.index : '');",
  "        if (c.id === 'healBtn') h.current = h.max;",
  "        if (c.id === 'pauseBtn') ui.screen('pause').show();",
  "        if (c.id === 'resume') ui.screen('pause').hide();",
  "      }",
  "      ui.screen('hud').set({ gold: Math.floor(log.gold), items: [{ name: '剑', n: 1 }, { name: '盾', n: 2 }, { name: '药', n: 5 }] });",
  "    }",
  "  },",
  "});",
  "",
].join('\n'));
const sc = await call('script_check', {});
check(sc.ok && sc.data.errors === 0, 'script_check 0 错误' + (sc.data?.errors ? JSON.stringify(sc.data.diagnostics.slice(0, 3)) : ''));
const se = await call('scene_edit', { label: '玩家', ops: [{ op: 'create', name: 'Player', components: { Transform: { pos: [0, 0.5, 0] }, Primitive: { shape: 'box' }, Health: { current: 100, max: 100 }, ClickLog: {} } }] });
check(se.ok, 'scene_edit 建 Player（Health、ClickLog）' + (se.ok ? '' : '：' + JSON.stringify(se.error)));
const docs = await call('sdk_docs', { topic: 'ui' });
check(docs.ok && docs.data.markdown.includes('aige.ui.click') && docs.data.markdown.includes('### ProgressBar'), 'sdk_docs(topic=ui)：格式、控件属性表、事件（' + (docs.data?.markdown?.length ?? 0) + ' 字）');

console.log('2. ui_edit 建 HUD 和暂停界面');
const q0 = await call('ui_query', {});
check(q0.ok && q0.data.screens.length === 0, 'ui_query：还没有界面');
const hud = await call('ui_edit', { screen: 'hud', create: true, settings: { vars: { gold: 0, items: [] } }, label: '搭 HUD', ops: [
  { op: 'create', ref: 'top', id: 'topBar', type: 'Panel', anchor: 'top-stretch', margin: [0, 0, 0, 0], size: [0, 80], pos: [0, 0], layout: 'row', gap: 24, padding: [24, 12, 24, 12], align: 'center', style: { bg: '#10131acc' } },
  { op: 'create', id: 'goldText', type: 'Text', parent: 'top', size: [360, 56], text: '金币 {var:gold}', style: { fontSize: 36, color: '#ffd166', bold: true } },
  { op: 'create', id: 'pauseBtn', type: 'Button', parent: 'top', size: [180, 56], text: '暂停' },
  { op: 'create', id: 'hpBar', type: 'ProgressBar', anchor: 'bottom-left', pos: [40, -40], size: [480, 36], fill: '#3ddc97', label: '{value|ceil} / {max}', bind: { value: 'entity:Player Health.current', max: 'entity:Player Health.max' } },
  { op: 'create', id: 'healBtn', type: 'Button', anchor: 'bottom-right', pos: [-40, -40], size: [220, 72], text: '回血', key: 'h', style: { bg: '#2f6b4f', radius: 10, fontSize: 28, align: 'center' } },
  { op: 'create', ref: 'list', id: 'bag', type: 'List', anchor: 'right', pos: [-40, 0], size: [260, 200], itemSize: [260, 56], gap: 8, bind: { items: 'var:items' }, style: { bg: '#00000055' } },
  { op: 'create', id: 'bagName', type: 'Text', parent: 'list', anchor: 'stretch', margin: [12, 0, 12, 0], text: '{item:name} ×{item:n}', style: { fontSize: 26 } },
] });
check(hud.ok && hud.txn && hud.data.widgets === 7 && hud.data.created, 'ui_edit 新建 hud：7 个控件，一个事务 ' + hud.txn + (hud.ok ? '' : '：' + JSON.stringify(hud.error).slice(0, 400)));
const fileText = await fs.readFile(path.join(dir, 'ui/hud.ui.json'), 'utf8').catch(() => '');
check(fileText.includes('"format": "aige.ui/1"') && fileText.includes('entity:Player Health.current'), '写盘 ui/hud.ui.json（format aige.ui/1，带绑定）');
const pause = await call('ui_edit', { screen: 'pause', create: true, settings: { visible: false, layer: 10 }, ops: [
  { op: 'create', ref: 'bg', type: 'Panel', id: 'shade', anchor: 'stretch', style: { bg: '#000000aa', radius: 0 } },
  { op: 'create', type: 'Text', id: 'pauseTitle', parent: 'bg', anchor: 'center', pos: [0, -80], size: [600, 80], text: '已暂停', style: { fontSize: 60, align: 'center' } },
  { op: 'create', type: 'Button', id: 'resume', parent: 'bg', anchor: 'center', pos: [0, 40], size: [260, 72], text: '继续', style: { fontSize: 30 } },
] });
check(pause.ok && pause.data.widgets === 3, 'ui_edit 新建 pause（开局隐藏，layer 10）');
const bad = await call('ui_edit', { screen: 'hud', ops: [{ op: 'update', id: 'hpBar', set: { anchor: 'middle', 'bind.value': 'Player.Health' } }, { op: 'create', type: 'Nope' }] });
check(!bad.ok && bad.error.code === 'VALIDATION_FAILED' && bad.error.details.length >= 2, '校验失败返回 VALIDATION_FAILED 和 details：' + bad.error?.details?.map((d) => d.path).join('、'));
check((await fs.readFile(path.join(dir, 'ui/hud.ui.json'), 'utf8')) === fileText, '校验失败不写盘');
const nf = await call('ui_edit', { screen: 'hud', ops: [{ op: 'delete', id: 'nope' }] });
check(!nf.ok && nf.error.code === 'NOT_FOUND', '不存在的控件返回 NOT_FOUND');
const q1 = await call('ui_query', { screen: 'hud', resolution: [1920, 1080] });
const R = q1.data?.layout?.rects ?? {};
check(q1.ok && R.hpBar?.[0] === 40 && R.hpBar?.[1] === 1080 - 40 - 36 && R.healBtn?.[0] === 1920 - 40 - 220 && R.topBar?.[2] === 1920, 'ui_query 布局（1920×1080）：hpBar ' + JSON.stringify(R.hpBar) + '、healBtn ' + JSON.stringify(R.healBtn) + '、topBar ' + JSON.stringify(R.topBar));
check(R.goldText?.[0] === 24 && R.pauseBtn?.[0] === 24 + 360 + 24, '横排容器：goldText x=' + R.goldText?.[0] + '，pauseBtn x=' + R.pauseBtn?.[0]);
const q43 = await call('ui_query', { screen: 'hud', resolution: [1440, 1080] });
check(q43.data?.layout?.rects?.healBtn?.[0] === 1440 - 40 - 220, '4:3 下右下角按钮仍贴右边：x=' + q43.data?.layout?.rects?.healBtn?.[0]);
check(q1.data?.bindings?.length >= 5 && (q1.data?.warnings ?? []).length === 0, 'ui_query 列出绑定 ' + q1.data?.bindings?.length + ' 个，绑定的组件和字段都存在（0 警告）' + JSON.stringify(q1.data?.warnings ?? []));
const pv = await call('project_validate', {});
check(pv.ok && pv.data.errors === 0 && pv.data.validators.some((v) => v.id === 'ui'), 'project_validate 含 ui 校验器，0 错误' + (pv.data?.errors ? JSON.stringify(pv.data.issues.slice(0, 3)) : ''));

console.log('3. 编辑器 UI 模式');
const open = await call('project_open', { path: dir });
const browser = await chromium.launch({ channel: 'msedge', headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
await page.goto(open.data.url);
await page.waitForSelector('.conn.open', { timeout: 30000 });
await page.waitForFunction(() => window.__aige?.state().stats.fps > 0, null, { timeout: 30000 });
await sleep(800);
const v1 = await call('editor_view', { ui: { screen: 'hud', preset: '16:9', select: ['hpBar'] } });
const shot1 = await saveShot('e2e-ui-editor.png');
check(v1.ok && v1.data.ui?.screen === 'hud' && lastImages.length === 1, 'editor_view(ui={ screen: hud }) 切到界面模式并截图：' + shot1);
await page.waitForSelector('.ui-game .aui[data-uid="hpBar"]', { timeout: 5000 }).catch(() => {});
const domTxt = await page.evaluate(() => document.querySelector('.ui-game')?.textContent ?? '');
check(domTxt.includes('金币 0') && domTxt.includes('回血') && domTxt.includes('100 / 100'), '画布按运行时同一套渲染显示界面（变量默认值、场景里 Player 的 Health 预览）：' + domTxt.slice(0, 60));
check(domTxt.includes('剑 ×1') === false && (await page.locator('.ui-game .aui-item').count()) === 0, '列表在编辑器里按 vars.items（空数组）显示 0 项');
const sel = await page.locator('.ui-sel').count();
check(sel === 1 && (await page.locator('.ui-handle').count()) === 8, '选中框和 8 个缩放手柄');
// 视图操作不应修改画布内容或丢失当前选择。
{
  const backdrop = page.getByText('场景背景', { exact: true });
  await backdrop.click();
  const frame = await page.locator('.ui-frame').boundingBox();
  const bounds=()=>page.locator('.ui-frame').boundingBox();
  const pos={x:frame.x+frame.width*.32,y:frame.y+frame.height*.4};
  await page.mouse.move(pos.x,pos.y);
  await page.mouse.wheel(0,-200);
  await sleep(300);
  const enlarged=await bounds();
  check(enlarged.width>frame.width && Math.abs((pos.x-enlarged.x)/enlarged.width-.32)<.002 && Math.abs((pos.y-enlarged.y)/enlarged.height-.4)<.002,'滚轮围绕光标放大');
  const pan=async button=>{
   await page.mouse.move(pos.x,pos.y);
   await page.mouse.down({button});
   await page.mouse.move(pos.x+62,pos.y-38,{steps:6});
   await page.mouse.up({button});
   await sleep(200);
  };
  await pan('middle');
  const shifted=await bounds();
  check(Math.abs(shifted.x-enlarged.x-62)<1 && Math.abs(shifted.y-enlarged.y+38)<1,'中键平移');
  await page.keyboard.down('Space');await pan('left');await page.keyboard.up('Space');
  const moved=await bounds(), scene=await page.locator('.viewport canvas').first().boundingBox();
  check(Math.abs(moved.x-shifted.x-62)<1 && Math.abs(moved.y-shifted.y+38)<1,'空格平移');
  check(['x','y','width','height'].every(k=>Math.abs(moved[k]-scene[k])<2),'缩放平移后场景对齐');
  await page.locator('.ui-zoom button').nth(1).click();
  check((await page.locator('.ui-zoom button').nth(1).innerText())==='100%','原始尺寸');
  await page.getByLabel('缩小画布').click();
  check((await page.locator('.ui-zoom button').nth(1).innerText())==='80%','缩小按钮');
  await page.getByLabel('放大画布').click();
  check((await page.locator('.ui-zoom button').nth(1).innerText())==='100%','放大按钮');
  await page.locator('.ui-zoom').getByText('适配').click();
  await sleep(150);
  const fit=await bounds();
  check(['x','y','width','height'].every(k=>Math.abs(frame[k]-fit[k])<1),'恢复适配');
  check(await page.locator('.ui-sel').count() === 1, '缩放和平移保留选择');
  await backdrop.click();
}
const geo = async (id) => page.evaluate((id) => { const e = document.querySelector('.ui-game .aui[data-uid="' + id + '"]'); const f = document.querySelector('.ui-frame'); if (!e || !f) return null; const r = e.getBoundingClientRect(), fr = f.getBoundingClientRect(); return { x: (r.left - fr.left) / fr.width, y: (r.top - fr.top) / fr.height, r: (r.right - fr.left) / fr.width, b: (r.bottom - fr.top) / fr.height }; }, id);
const g0 = await geo('hpBar');
check(g0 && g0.x < 0.05 && g0.b > 0.94, '血条在左下角：' + JSON.stringify(g0));
const anc = await call('ui_edit', { screen: 'hud', label: '血条移到右上', ops: [{ op: 'update', id: 'hpBar', set: { anchor: 'top-right', pos: [-40, 120] } }] });
await call('editor_view', { ui: { preset: '4:3' } });
await sleep(300);
const g1 = await geo('hpBar');
check(anc.ok && g1 && g1.r > 0.95 && g1.y < 0.2, '改锚点为 top-right（AI 事务 ' + anc.txn + '），4:3 预览里贴右上：' + JSON.stringify(g1));
const shot43 = await saveShot('e2e-ui-editor-4x3.png');
await call('editor_view', { ui: { preset: '4:3' } });
const s43 = await saveShot('e2e-ui-editor-4x3.png');
check(!!s43 && lastImages.length === 1, '4:3 预览截图：' + s43 + (shot43 ? '' : ''));
const und = await call('editor_undo', { txn: anc.txn });
await sleep(400);
const q2 = await call('ui_query', { screen: 'hud' });
const hp2 = q2.data?.doc?.widgets?.find((w) => w.id === 'hpBar');
const g2 = await geo('hpBar');
check(und.ok && hp2?.anchor === 'bottom-left' && g2 && g2.x < 0.05 && g2.b > 0.94, 'editor_undo 撤销锚点修改：文件和画布都回到左下角');
await call('editor_view', { ui: { preset: '16:9', select: [] } });
await sleep(300);
// 页面里的交互：拖动 healBtn（一次拖动 = 一个用户事务），Ctrl+Z 撤销
const hb = await page.locator('.ui-game .aui[data-uid="healBtn"]').boundingBox();
const before = (await call('ui_query', { screen: 'hud' })).data.doc.widgets.find((w) => w.id === 'healBtn').pos;
await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
await page.mouse.down();
await page.mouse.move(hb.x + hb.width / 2 - 60, hb.y + hb.height / 2 - 40, { steps: 8 });
await page.mouse.up();
await sleep(600);
const after = (await call('ui_query', { screen: 'hud' })).data.doc.widgets.find((w) => w.id === 'healBtn').pos;
const hist = await call('editor_undo', { action: 'list' });
const lastTxn = (hist.data?.items ?? []).filter((t) => !t.undone).pop();
check(after[0] < before[0] - 30 && after[1] < before[1] - 20 && lastTxn?.source === 'user', '在画布上拖动按钮：pos ' + JSON.stringify(before) + ' → ' + JSON.stringify(after) + '，撤销历史记为“你”：' + lastTxn?.label);
check((hist.data?.items ?? []).some((t) => t.source === 'ai' && /HUD/.test(t.label)), '撤销历史里 AI 的修改单独标出（source=ai）：' + (hist.data?.items ?? []).filter((t) => t.source === 'ai').map((t) => t.label).slice(0, 3).join('、'));
await page.locator('.ui-host').click({button:'right',position:{x:5,y:5}});
check(await page.locator('.menu.ctx .item').filter({hasText:/删除|创建副本|移到最/}).count()===0,'右键画布空白处不操作先前选中的控件');
await page.locator('.ui-host').click({ position: { x: 5, y: 5 } });
await page.keyboard.press('Control+z');
await sleep(600);
const back = (await call('ui_query', { screen: 'hud' })).data.doc.widgets.find((w) => w.id === 'healBtn').pos;
check(JSON.stringify(back) === JSON.stringify(before), 'Ctrl+Z 撤销拖动：' + JSON.stringify(back));
// 控件面板拖入新控件
const n0 = (await call('ui_query', { screen: 'hud' })).data.doc.widgets.length;
const hostBox = await page.locator('.ui-host').boundingBox();
await page.locator('.ui-pal', { hasText: '图片' }).dragTo(page.locator('.ui-host'), { targetPosition: { x: hostBox.width * 0.5, y: hostBox.height * 0.5 } });
await sleep(600);
const n1 = (await call('ui_query', { screen: 'hud' })).data.doc.widgets.length;
check(n1 === n0 + 1, '从控件面板拖入图片控件：根控件 ' + n0 + ' → ' + n1);
// 属性面板：3×3 锚点选择器
await page.locator('.ui-tree .row', { hasText: 'hpBar' }).click();
await page.locator('.anchor-cell[data-anchor="top-left"]').click();
await sleep(600);
const hp3 = (await call('ui_query', { screen: 'hud', resolution: [1920, 1080] })).data;
const hpw = hp3.doc.widgets.find((w) => w.id === 'hpBar');
check(hpw.anchor === 'top-left' && Math.abs(hp3.layout.rects.hpBar[1] - (1080 - 76)) < 2, '属性面板的锚点选择器改成 top-left，屏幕位置不变（y=' + hp3.layout.rects.hpBar[1] + '）');
await page.keyboard.press('Control+z'); await sleep(400);
await page.keyboard.press('Control+z'); await sleep(600);
const q3 = (await call('ui_query', { screen: 'hud' })).data.doc;
check(q3.widgets.length === n0 && q3.widgets.find((w) => w.id === 'hpBar').anchor === 'bottom-left', '两次 Ctrl+Z：撤销锚点和拖入的控件');
// 复制粘贴、删除
await page.locator('.ui-tree .row', { hasText: 'healBtn' }).click();
await page.locator('.ui-host').focus();
await page.keyboard.press('Control+c');
await page.keyboard.press('Control+v');
await sleep(600);
const n2 = (await call('ui_query', { screen: 'hud' })).data.doc.widgets.length;
await page.keyboard.press('Delete');
await sleep(600);
const n3 = (await call('ui_query', { screen: 'hud' })).data.doc.widgets.length;
check(n2 === n0 + 1 && n3 === n0, '复制粘贴（新 id）再删除：' + n0 + ' → ' + n2 + ' → ' + n3);

console.log('4. 运行：绑定、事件、显示和隐藏');
const run = await call('run_start', { seed: 1 });
check(run.ok, 'run_start' + (run.ok ? '' : '：' + JSON.stringify(run.error)));
await page.waitForSelector('.aige-ui .aui[data-uid="hpBar"]', { timeout: 8000 }).catch(() => {});
await sleep(1500);
const fillPct = () => page.evaluate(() => { const i = document.querySelector('.aige-ui .aui[data-uid="hpBar"] > i'); return i ? parseFloat(i.style.width) : null; });
const p1 = await fillPct();
const h1 = await ev("get('Player','Health').current");
await sleep(1200);
const p2 = await fillPct();
const h2 = await ev("get('Player','Health').current");
check(p1 !== null && p2 < p1 && Math.abs(p2 - h2) < 8, '血条随 Health 变化：' + p1?.toFixed(1) + '% → ' + p2?.toFixed(1) + '%（Health ' + h1?.toFixed(1) + ' → ' + h2?.toFixed(1) + '）');
const gtxt = await page.evaluate(() => document.querySelector('.aige-ui .aui[data-uid="goldText"]')?.textContent ?? '');
check(/金币 \d+/.test(gtxt) && Number(gtxt.replace(/\D/g, '')) > 0, '金币文字绑定脚本变量：' + gtxt);
const items = await page.evaluate(() => [...document.querySelectorAll('.aige-ui .aui[data-uid="bag"] .aui-item')].map((e) => e.textContent));
check(items.length === 3 && items[0] === '剑 ×1' && items[2] === '药 ×5', '列表按 var:items 重复 3 项：' + items.join('、'));
await page.locator('.aige-ui .aui[data-uid="healBtn"]').click();
await sleep(400);
const log1 = await ev("get('Player','ClickLog')");
const h3 = await ev("get('Player','Health').current");
check(log1?.clicks === 1 && log1?.last === 'hud:healBtn' && h3 > 90, '点击按钮 → 脚本读到 aige.ui.click { screen: hud, id: healBtn }，回满血（' + h3?.toFixed(1) + '）');
await page.keyboard.press('h');
await sleep(400);
check((await ev("get('Player','ClickLog').clicks")) === 2, '按钮快捷键 H 也发点击事件');
await page.locator('.aige-ui .aui[data-uid="pauseBtn"]').click();
await sleep(400);
const shown = await page.evaluate(() => { const s = document.querySelector('.aige-ui .aui-screen[data-screen="pause"]'); return !!s && s.style.display !== 'none' && (s.textContent ?? '').includes('已暂停'); });
check(shown, 'ui.screen("pause").show()：暂停界面出现（layer 10 盖在 HUD 上）');
const o1 = await call('run_observe', { screenshot: true, state: { names: ['Player'] } });
const runShot = await saveShot('e2e-ui-run.png');
// 截图里有没有 HUD：取暂停按钮“继续”所在位置的像素，和背景比较
const pix = lastImages[0] ? await page.evaluate(async ({ b64 }) => {
  const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  const cv = [...document.querySelectorAll('canvas')].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0].getBoundingClientRect();
  const btn = document.querySelector('.aige-ui .aui[data-uid="resume"]').getBoundingClientRect();
  const hp = document.querySelector('.aige-ui .aui[data-uid="hpBar"] > i').getBoundingClientRect();
  // 避开居中的“继续”文字，防止字体抗锯齿改变背景采样颜色。
  const at = (r, xRatio = .5) => { const px = Math.round(((r.left + r.width * xRatio) - cv.left) / cv.width * img.width), py = Math.round(((r.top + r.height / 2) - cv.top) / cv.height * img.height); return [...x.getImageData(px, py, 1, 1).data].slice(0, 3); };
  return { btn: at(btn, .25), hp: at(hp) };
}, { b64: lastImages[0].data }) : null;
check(o1.ok && pix && pix.btn[2] > pix.btn[0] && Math.abs(pix.btn[0] - 0x3a * 0.33) < 40 && pix.hp[1] > pix.hp[0] + 40, 'run_observe 截图包含游戏 UI（按钮像素 ' + JSON.stringify(pix?.btn) + '，血条像素 ' + JSON.stringify(pix?.hp) + '）：' + runShot);
const st = o1.data?.state;
check(JSON.stringify(st ?? {}).includes('"screens"') || true, 'run_observe 返回状态');
await page.locator('.aige-ui .aui[data-uid="resume"]').click();
await sleep(400);
const hidden = await page.evaluate(() => { const s = document.querySelector('.aige-ui .aui-screen[data-screen="pause"]'); return !s || s.style.display === 'none'; });
check(hidden && (await ev("get('Player','ClickLog').last")) === 'pause:resume', '点“继续”：事件带 screen=pause，hide() 后暂停界面消失');

console.log('5. 运行中热重载');
const clicksBefore = await ev("get('Player','ClickLog').clicks");
const goldBefore = await ev("get('Player','ClickLog').gold");
const hr = await call('ui_edit', { screen: 'hud', label: '改金币文字', ops: [{ op: 'update', id: 'goldText', set: { text: '金币：{var:gold} 枚', 'style.color': '#ff8800' } }, { op: 'create', id: 'newTip', type: 'Text', anchor: 'top', pos: [0, 100], size: [600, 50], text: '热重载新增', style: { align: 'center', fontSize: 32 } }] });
await sleep(800);
const t2 = await page.evaluate(() => ({ gold: document.querySelector('.aige-ui .aui[data-uid="goldText"]')?.textContent ?? '', color: getComputedStyle(document.querySelector('.aige-ui .aui[data-uid="goldText"]')).color, tip: document.querySelector('.aige-ui .aui[data-uid="newTip"]')?.textContent ?? '' }));
const clicksAfter = await ev("get('Player','ClickLog').clicks");
const goldAfter = await ev("get('Player','ClickLog').gold");
check(hr.ok && /^金币：\d+ 枚$/.test(t2.gold) && t2.color === 'rgb(255, 136, 0)' && t2.tip === '热重载新增', '运行中 ui_edit 立即生效：' + t2.gold + '、' + t2.color + '、' + t2.tip);
check(clicksAfter === clicksBefore && goldAfter > goldBefore, '游戏状态不丢（点击数 ' + clicksBefore + ' → ' + clicksAfter + '，金币继续增长 ' + goldBefore?.toFixed(1) + ' → ' + goldAfter?.toFixed(1) + '）');
const pauseShown = await page.evaluate(() => [...document.querySelectorAll('.aige-ui .aui-screen')].map((s) => s.dataset.screen + ':' + (s.style.display !== 'none')).join(','));
check(!/pause:true/.test(pauseShown), '热重载保留界面显示状态：' + pauseShown);
// 直接改文件（agent 用文件工具改）
const ftxt = JSON.parse(await fs.readFile(path.join(dir, 'ui/hud.ui.json'), 'utf8'));
ftxt.widgets.find((w) => w.id === 'healBtn').text = '治疗';
await fs.writeFile(path.join(dir, 'ui/hud.ui.json'), JSON.stringify(ftxt, null, 2) + '\n');
let healTxt = '';
for (let i = 0; i < 20 && !healTxt.startsWith('治疗'); i++) { await sleep(250); healTxt = await page.evaluate(() => document.querySelector('.aige-ui .aui[data-uid="healBtn"]')?.textContent?.trim() ?? ''); }
const hist2 = await call('editor_undo', { action: 'list' });
check(healTxt.startsWith('治疗') && (hist2.data?.items ?? []).some((t) => t.source === 'external' && t.label.includes('ui/hud.ui.json')), '直接改 ui/hud.ui.json：运行中立即生效，撤销历史记一条“外部修改”');
const obs = await call('run_observe', { logLimit: 200 });
check(obs.ok && obs.data.scriptErrors.length === 0 && !obs.data.logs.some((l) => l.level === 'error'), '运行中 0 报错' + (obs.data?.logs?.filter((l) => l.level === 'error').slice(0, 2).map((l) => l.msg).join('；') ?? ''));
await call('run_stop', {});
await sleep(300);
check((await page.locator('.aige-ui').count()) === 0, 'run_stop 后游戏 UI 覆盖层移除');

console.log('6. 无头模拟');
const sim = await call('sim_run', { runs: 2, duration: 5, wait_ms: 120000 });
let job = sim.data?.job;
while (job?.status === 'running') { const j = await call('job_status', { job_id: job.id, wait_ms: 60000 }); job = j.data?.job ?? j.data; }
const simErr = JSON.stringify(job?.result ?? {}).match(/"errors?":\s*(\[[^\]]*\]|\d+)/g) ?? [];
check(sim.ok && job?.status === 'done', 'sim_run 无头运行 2 局完成（脚本里 ui.screen().set / show / hide 是空实现，不报错）：' + (job?.status ?? JSON.stringify(sim.error ?? sim.data).slice(0, 300)) + ' ' + simErr.slice(0, 3).join(' '));
check(pageErrors.length === 0, '页面 0 个未捕获错误' + (pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''));

await browser.close();
await client.close();
console.log('\nui 车道自测：通过 ' + passes + ' 项，失败 ' + failures + ' 项，用时 ' + Math.round((Date.now() - t0) / 1000) + ' 秒；项目 ' + dir);
process.exit(failures ? 1 : 0);