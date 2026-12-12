// 配表 / 校验 / 工作流 / 预制体 / 场景管理的端到端自测：真实 MCP（stdio）+ Playwright 打开编辑器页面（本机 Edge）。
// 用法：node tools/e2e-tables.mjs --root <项目父目录> [--name <项目名>] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' }, name: { type: 'string' }, headed: { type: 'boolean' }, playwright: { type: 'string' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-tables'));
const name = values.name ?? 'e2e-tables-' + Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0, passed = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passed++; else failures++; };
const waitFor = async (fn, ms = 5000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return v; await sleep(100); } };

const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-tables', version: '0.1.0' });
await client.connect(transport);
const call = async (tool, args = {}) => {
  const r = await client.callTool({ name: tool, arguments: args });
  return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
};
const tools = (await client.listTools()).tools.map((t) => t.name);
console.log('MCP 工具（' + tools.length + '）');
for (const t of ['table_query', 'table_write', 'project_validate', 'workflow_update', 'scene_manage']) check(tools.includes(t), '提供工具 ' + t);

console.log('1. 新建项目，agent 直接写表结构文件');
const created = await call('project_create', { name, displayName: '配表自测' });
check(created.ok, 'project_create：' + (created.data?.path ?? JSON.stringify(created.error)));
if (!created.ok) process.exit(1);
const dir = created.data.path;
const url = created.data.url;
await fs.mkdir(path.join(dir, 'tables'), { recursive: true });
await fs.writeFile(path.join(dir, 'tables/items.schema.json'), JSON.stringify({ format: 'aige.table-schema/1', title: '道具', properties: { id: { type: 'string' }, name: { type: 'string', title: '名字' }, price: { type: 'integer', minimum: 0 } }, required: ['name', 'price'] }, null, 2));
await fs.writeFile(path.join(dir, 'tables/monsters.schema.json'), JSON.stringify({ format: 'aige.table-schema/1', title: '怪物', properties: {
  id: { type: 'string' }, name: { type: 'string' }, hp: { type: 'number', minimum: 1 }, speed: { type: 'number', minimum: 0, default: 3 },
  kind: { type: 'enum', enum: ['melee', 'ranged'] }, drop: { type: 'rowRef', table: 'items', nullable: true }, tint: { type: 'color', default: '#ffffff' }, growth: { type: 'curve', default: [[0, 1], [10, 2]] },
}, required: ['name', 'hp', 'kind'] }, null, 2));
await sleep(500);
const list = await call('table_query', {});
check(list.ok && list.data.tables.length === 2, 'table_query 列出 2 张表');

console.log('2. table_write：校验后写入、稳定写盘、可撤销');
const w1 = await call('table_write', { table: 'items', upsert: [{ id: 'potion', name: '药水', price: 5 }, { id: 'gem', name: '宝石', price: 50 }] });
check(w1.ok && w1.txn, 'items 写入 2 行，txn=' + w1.txn);
const w2 = await call('table_write', { table: 'monsters', upsert: [{ id: 'slime', name: '史莱姆', hp: 30, kind: 'melee', drop: 'potion' }, { id: 'archer', name: '弓手', hp: 20, kind: 'ranged', drop: 'gem', speed: 2.5 }] });
check(w2.ok, 'monsters 写入 2 行');
const text = await fs.readFile(path.join(dir, 'tables/monsters.table.json'), 'utf8');
check(text.startsWith('[\n{"id":"archer","name":"弓手","hp":20,"speed":2.5,"kind":"ranged","drop":"gem"'), '按 id 排序、一行一条、键顺序按 Schema');
const bad = await call('table_write', { table: 'monsters', upsert: [{ id: 'bat', name: '蝙蝠', hp: 0, kind: 'flying', drop: 'sword' }] });
check(!bad.ok && bad.error.code === 'VALIDATION_FAILED' && bad.error.details.length === 3, '非法数据被拦截（hp 范围、enum、悬空 rowRef）：' + bad.error?.details?.map((d) => d.reason).join(' | '));
const del = await call('table_write', { table: 'items', delete: ['gem'] });
check(!del.ok && del.error.code === 'VALIDATION_FAILED', '删除被引用的行被拦截');
const dry = await call('table_write', { table: 'monsters', delete: ['archer'], dry_run: true });
check(dry.ok && dry.data.dryRun && dry.data.deleted[0] === 'archer', 'dry_run 返回影响');
const noConfirm = await call('table_write', { table: 'monsters', delete: ['archer'] });
check(!noConfirm.ok && noConfirm.error.code === 'CONFIRM_REQUIRED', '删除没有 confirm 时返回 CONFIRM_REQUIRED');
const delOk = await call('table_write', { table: 'monsters', delete: ['archer'], confirm: true });
const undo = await call('editor_undo', { action: 'undo', txn: delOk.txn });
const q1 = await call('table_query', { table: 'monsters', where: { hp: { gte: 10 } }, fields: ['hp'] });
check(undo.ok && q1.data.total === 2 && q1.data.schema.refs[0] === 'items', '撤销删除后 2 行；table_query 条件查询 + Schema 摘要');

console.log('3. 外部改文件制造悬空引用 → 问题列表 + project_validate');
await fs.writeFile(path.join(dir, 'tables/monsters.table.json'), text.replace('"drop":"potion"', '"drop":"ghost"'));
const v1 = await waitFor(async () => { const v = await call('project_validate', {}); return v.data?.errors ? v : null; });
check(v1?.data.issues.some((i) => i.reason.includes('悬空引用') && i.path === 'monsters[slime].drop'), 'project_validate 报出悬空引用 monsters[slime].drop');
const st1 = await call('project_status');
check(st1.data.problems.some((p) => p.file === 'tables/monsters.table.json'), '问题列表里有配表问题');
await call('table_write', { table: 'monsters', upsert: [{ id: 'slime', drop: 'potion' }] });
const v2 = await call('project_validate', {});
check(v2.ok && v2.data.errors === 0, '修正后 project_validate 0 错误（校验器：' + v2.data.validators.map((x) => x.id).join('、') + '）');

console.log('4. 预制体：agent 写预制体文件 → scene_edit instantiate + overrides');
const ENC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ulid = () => Array.from({ length: 26 }, () => ENC[Math.floor(Math.random() * 32)]).join('');
const pid = 'a_' + ulid(), rootId = 'e_' + ulid(), bulbId = 'e_' + ulid();
const prefab = { format: 'aige.prefab/1', id: pid, name: 'Lamp', entities: [
  { id: rootId, name: 'Lamp', parent: null, components: { Transform: { pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, Primitive: { shape: 'cylinder', size: [0.3, 2, 0.3], color: '#888888' } } },
  { id: bulbId, name: 'Bulb', parent: rootId, components: { Transform: { pos: [0, 2.2, 0] }, Primitive: { shape: 'sphere', size: [0.5, 0.5, 0.5], color: '#ffee88' }, Light: { type: 'point', intensity: 5 } } },
] };
await fs.mkdir(path.join(dir, 'prefabs'), { recursive: true });
await fs.writeFile(path.join(dir, 'prefabs/lamp.prefab.json'), JSON.stringify(prefab, null, 2));
await sleep(400);
const inst = await call('scene_edit', { label: '放两盏灯', ops: [
  { op: 'instantiate', ref: 'a', prefab: 'prefabs/lamp.prefab.json', name: 'Lamp_A', at: { pos: [-3, 0, 0] } },
  { op: 'instantiate', ref: 'b', prefab: pid, name: 'Lamp_B', at: { pos: [3, 0, 0] }, overrides: [{ path: 'components.Primitive.color', value: '#ff3333' }, { entity: bulbId, path: 'components.Light.intensity', value: 9 }] },
] });
check(inst.ok && inst.data.changed.length === 2, 'instantiate 2 个实例');
await sleep(500);
const disk = JSON.parse(await fs.readFile(path.join(dir, 'scenes/main.scene.json'), 'utf8'));
const lb = disk.entities.find((e) => e.name === 'Lamp_B');
check(lb?.prefab === pid && lb.overrides.length === 2 && !disk.entities.some((e) => e.name === 'Bulb'), '场景文件只保存 prefab + overrides，不展开');
const exp = await call('scene_query', { nameContains: 'Bulb', expandPrefabs: true, fields: ['components.Light.intensity'] });
check(exp.data.total === 2 && exp.data.items.map((x) => x.components.Light.intensity).sort().join(',') === '5,9', '展开后 2 个子实体，覆盖生效（5 / 9）');
const badOv = await call('scene_edit', { label: '非法覆盖', ops: [{ op: 'update', id: inst.data.refs.a, set: { 'components.Primitive.color': 'red' } }] });
check(!badOv.ok && badOv.error.code === 'VALIDATION_FAILED', '非法覆盖值被拦截');

console.log('5. 工作流：检查清单、确认、推进、跳过');
const s0 = await call('project_status');
check(s0.data.workflow.stage === 'concept' && s0.data.workflow.checks.length === 2, 'project_status 返回当前阶段和检查清单');
const adv0 = await call('workflow_update', { action: 'advance' });
check(!adv0.ok && adv0.error.code === 'VALIDATION_FAILED', '检查没通过时不能推进');
await fs.mkdir(path.join(dir, 'design'), { recursive: true });
await fs.writeFile(path.join(dir, 'design/concept.md'), '# 配表自测\n## 类型\n## 视角\n## 核心循环\n## 目标体验\n## 范围\n');
await call('workflow_update', { action: 'confirm', check: 'concept-confirmed' });
const adv1 = await call('workflow_update', { action: 'advance' });
check(adv1.ok && adv1.data.stage === 'core-gameplay', '确认后推进到 core-gameplay');
const skip = await call('workflow_update', { action: 'skip', reason: '自测：先做配表' });
check(skip.ok && skip.data.stage === 'data' && skip.data.checks.every((c) => c.status === 'pass'), '跳过（带原因）进入 data，配表阶段检查全部通过');
const wf = JSON.parse(await fs.readFile(path.join(dir, 'design/workflow.json'), 'utf8'));
check(wf.stages['core-gameplay'].status === 'skipped' && wf.stages['core-gameplay'].reason === '自测：先做配表', 'workflow.json 记录跳过原因');

console.log('6. scene_manage');
const sc = await call('scene_manage', { action: 'create', path: 'level2' });
check(sc.ok && sc.data.activeScene === 'scenes/level2.scene.json', '新建并切换到 level2');
const dup = await call('scene_manage', { action: 'duplicate', from: 'level2', to: 'level3' });
const ren = await call('scene_manage', { action: 'rename', from: 'level3', to: 'arena' });
const dd = await call('scene_manage', { action: 'delete', path: 'arena', dry_run: true });
const dc = await call('scene_manage', { action: 'delete', path: 'arena', confirm: true });
const ls = await call('scene_manage', { action: 'list' });
check(dup.ok && ren.ok && dd.data.dryRun && dc.ok && ls.data.scenes.join(',') === 'scenes/level2.scene.json,scenes/main.scene.json', '复制、重命名、删除（dry_run + confirm）');
await call('scene_manage', { action: 'switch', path: 'main' });

console.log('7. 编辑器页面：运行中改配表立即生效（保留游戏状态）、配表面板、预制体传播');
const pwPath = values.playwright ?? 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core';
const { chromium } = createRequire(import.meta.url)(pwPath);
const browser = await chromium.launch({ channel: 'msedge', headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
await page.goto(url);
await page.waitForSelector('.conn.open', { timeout: 30000 });
await page.waitForFunction(() => window.__aige?.state().stats.fps > 0, null, { timeout: 30000 });
await page.waitForFunction(() => window.__aige?.tables?.get('monsters', 'slime'), null, { timeout: 10000 });
check(true, '编辑器页面已打开（' + await page.evaluate(() => window.__aige.state().stats.backend) + '），运行时配表已装入');
const run = await call('run_start', {});
check(run.ok, 'run_start');
await sleep(3000); // 开始运行后的头几帧要编译着色器（新的灯光组合），等画面稳定再计时
const o1 = await call('run_observe', { screenshot: false, state: { components: ['Transform', 'Light'] } });
const hp1 = await page.evaluate(() => window.__aige.tables.get('monsters', 'slime').hp);
const childInRun = o1.data.state?.entities?.filter((e) => e.id.includes('~')) ?? [];
check(hp1 === 30 && childInRun.length === 2, '运行中读到 hp=30；运行时展开了预制体子实体（' + childInRun.length + ' 个）');
const w3 = await call('table_write', { table: 'monsters', upsert: [{ id: 'slime', hp: 99 }], label: '运行中调数值' });
const hp2 = await waitFor(() => page.evaluate(() => window.__aige.tables.get('monsters', 'slime').hp === 99 ? 99 : 0), 3000);
await sleep(1000);
const o2 = await call('run_observe', { screenshot: false, state: { ids: [] } });
check(w3.ok && hp2 === 99 && o2.data.running && o2.data.state.time > o1.data.state.time + 0.5, 'table_write 后运行中的数据立即变成 99，游戏没有重启（time ' + o1.data.state.time.toFixed(2) + ' → ' + o2.data.state.time.toFixed(2) + '）');
const cur = await fs.readFile(path.join(dir, 'tables/monsters.table.json'), 'utf8');
await fs.writeFile(path.join(dir, 'tables/monsters.table.json'), cur.replace('"hp":99', '"hp":77'));
const hp3 = await waitFor(() => page.evaluate(() => window.__aige.tables.get('monsters', 'slime').hp === 77 ? 77 : 0), 3000);
check(hp3 === 77, '外部改配表文件后运行中的数据也立即替换');
const logs = await call('run_observe', { screenshot: false });
check(logs.data.logs.some((l) => l.msg.startsWith('配表热更新')) && logs.data.errors === 0, '日志里有“配表热更新”，0 报错');
await call('run_stop');
// 预制体改动传播到编辑器里的实例
prefab.entities[1].components.Primitive.color = '#00ff88';
await fs.writeFile(path.join(dir, 'prefabs/lamp.prefab.json'), JSON.stringify(prefab, null, 2));
const colors = await waitFor(() => page.evaluate(() => { const es = window.__aige.state().doc.entities.filter((e) => e.name === 'Bulb'); return es.length === 2 && es.every((e) => e.components.Primitive.color === '#00ff88') ? es.length : 0; }), 3000);
check(colors === 2, '外部改预制体文件 → 编辑器里 2 个实例的子实体都更新');
// 配表面板：表格视图、校验错误标红
await page.click('.bottom .tabs button:has-text("配表")');
await page.waitForSelector('table.grid tbody tr', { timeout: 5000 });
await page.click('.tables-list .row:has-text("monsters")');
await page.waitForFunction(() => document.querySelectorAll('table.grid tbody tr').length === 2, null, { timeout: 5000 });
const cell = page.locator('td[data-cell="slime.hp"] input');
await cell.fill('-5');
await cell.press('Enter');
await sleep(500);
const after = await page.evaluate(() => window.__aige.tables.get('monsters', 'slime').hp);
check(after === 77, '面板里输入非法值被 Core 拦截（仍是 77）');
await cell.fill('55');
await cell.press('Enter');
const hp4 = await waitFor(() => page.evaluate(() => window.__aige.tables.get('monsters', 'slime').hp === 55 ? 55 : 0), 3000);
check(hp4 === 55, '面板里改单元格写入成功（55）');
await page.keyboard.press('Control+z');
const hp5 = await waitFor(() => page.evaluate(() => window.__aige.tables.get('monsters', 'slime').hp === 77 ? 77 : 0), 3000);
check(hp5 === 77, 'Ctrl+Z 撤销面板里的修改');
await fs.writeFile(path.join(dir, 'tables/monsters.table.json'), (await fs.readFile(path.join(dir, 'tables/monsters.table.json'), 'utf8')).replace('"drop":"potion"', '"drop":"ghost"'));
await page.waitForSelector('td.bad[data-cell="slime.drop"]', { timeout: 5000 }).then(() => check(true, '悬空引用的单元格标红'), () => check(false, '悬空引用的单元格标红'));
await page.screenshot({ path: path.join(dir, '.aige', 'e2e-tables-panel.png') });
await page.click('.bottom .tabs button:has-text("工作流")');
await page.waitForSelector('.wf-check', { timeout: 5000 });
const wfText = await page.textContent('.workflow-panel');
check(wfText.includes('当前阶段：配表') && wfText.includes('没有悬空引用'), '工作流面板显示当前阶段和检查清单');
await page.screenshot({ path: path.join(dir, '.aige', 'e2e-workflow-panel.png') });
check(pageErrors.length === 0, '页面 0 报错' + (pageErrors.length ? '：' + pageErrors.join(' | ') : ''));
await browser.close();
await client.close();
console.log('\n项目目录：' + dir + '\n截图：.aige/e2e-tables-panel.png、.aige/e2e-workflow-panel.png');
console.log(failures ? '\n通过 ' + passed + ' 项，失败 ' + failures + ' 项' : '\n全部通过（' + passed + ' 项）');
process.exit(failures ? 1 : 0);