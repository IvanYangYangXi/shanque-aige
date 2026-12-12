// 合并后的交叉点自测：同一次运行里配表热更新和脚本热重载共存、run_eval 读配表、project_validate 接入脚本和资产校验。
// 真实 MCP（stdio）+ Playwright 打开编辑器页面（本机 Edge）。
// 用法：node tools/e2e-cross.mjs --root <项目父目录> [--name <项目名>] [--channel msedge] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { png } from './make-pipeline-assets.mjs';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' }, name: { type: 'string' }, channel: { type: 'string', default: 'msedge' }, headed: { type: 'boolean', default: false }, pw: { type: 'string' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-cross'));
const name = values.name ?? 'cross-' + Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0, passed = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passed++; else failures++; return cond; };

await fs.mkdir(root, { recursive: true });
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-cross', version: '0.1.0' });
await client.connect(transport);
const call = async (tool, args = {}) => {
  const r = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 300000 });
  return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
};
const evalv = async (expr) => (await call('run_eval', { expr })).data?.value;
const until = async (fn, ok, ms = 5000) => { let v; const t0 = Date.now(); while (Date.now() - t0 < ms) { v = await fn(); if (ok(v)) return v; await sleep(100); } return v; };

const SCRIPT = (k) => [
  "import { defineComponent, defineSystem, t, tables } from '@aige/sdk';",
  '',
  "export const Tuned = defineComponent('Tuned', { v: t.number(0) });",
  '',
  'defineSystem({',
  "  name: 'ApplyTuning',",
  "  phase: 'logic',",
  '  query: [Tuned],',
  '  update({ entities }) {',
  "    const row = tables.get<{ id: string; speed: number }>('tuning', 'player');",
  '    for (const e of entities) e.get(Tuned)!.v = (row?.speed ?? -1) * ' + k + ';',
  '  },',
  '});',
  '',
].join('\n');

let browser = null;
try {
  console.log('1. 新建项目，打开编辑器页面');
  const created = await call('project_create', { name, displayName: '交叉点自测' });
  if (!check(created.ok, 'project_create：' + (created.data?.path ?? JSON.stringify(created.error)))) throw new Error('stop');
  const dir = created.data.path;
  const pwDir = values.pw ?? 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core';
  const { chromium } = createRequire(import.meta.url)(pwDir);
  browser = await chromium.launch({ channel: values.channel, headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.goto(created.data.url);
  let editors = 0;
  for (let i = 0; i < 60 && !editors; i++) { await sleep(250); editors = (await call('project_status')).data?.editors ?? 0; }
  check(editors > 0, '编辑器页面已连接');

  console.log('2. 配表 tuning + 读配表的脚本');
  await fs.mkdir(path.join(dir, 'tables'), { recursive: true });
  await fs.writeFile(path.join(dir, 'tables/tuning.schema.json'), JSON.stringify({ format: 'aige.table-schema/1', title: '调参', properties: { id: { type: 'string' }, speed: { type: 'number', minimum: 0 } }, required: ['speed'] }, null, 2));
  await sleep(300);
  const w1 = await call('table_write', { table: 'tuning', upsert: [{ id: 'player', speed: 2 }] });
  check(w1.ok, 'table_write tuning.player.speed = 2' + (w1.ok ? '' : '：' + JSON.stringify(w1.error)));
  await fs.writeFile(path.join(dir, 'scripts/tuning.ts'), SCRIPT(1));
  const c1 = await call('script_check');
  check(c1.ok && c1.data.errors === 0 && c1.data.components.includes('Tuned'), 'script_check 0 错误（脚本从 @aige/sdk 导入 tables，类型检查通过）' + (c1.data?.errors ? '：' + JSON.stringify(c1.data.diagnostics.slice(0, 2)) : ''));
  const ed = await call('scene_edit', { label: '放一个读配表的实体', ops: [{ op: 'create', name: 'Thing', components: { Transform: { pos: [0, 1, 0] }, Primitive: { shape: 'box' }, Tuned: {} } }] });
  check(ed.ok, 'scene_edit 创建带 Tuned 组件的实体');

  console.log('3. 运行：配表热更新和脚本热重载在同一次运行里');
  const cur = (await call('run_observe', { screenshot: false })).data.logCursor;
  const rs = await call('run_start', { seed: 1 });
  check(rs.ok, 'run_start' + (rs.ok ? '' : '：' + JSON.stringify(rs.error)));
  const v1 = await until(() => evalv("get('Thing','Tuned').v"), (v) => v === 2);
  check(v1 === 2, '脚本读到配表：Tuned.v = ' + v1 + '（期望 2）');
  const tv = await evalv("tables.get('tuning','player').speed");
  check(tv === 2, 'run_eval 读运行中的配表：tables.get(tuning, player).speed = ' + tv);
  const rows = await evalv("tables.rows('tuning').length");
  check(rows === 1, 'run_eval tables.rows(tuning).length = ' + rows);

  await call('table_write', { table: 'tuning', upsert: [{ id: 'player', speed: 5 }] });
  const v2 = await until(() => evalv("get('Thing','Tuned').v"), (v) => v === 5);
  check(v2 === 5, '运行中改配表（table_write speed=5）后脚本立即用新值：' + v2);

  await fs.writeFile(path.join(dir, 'scripts/tuning.ts'), SCRIPT(10));
  const v3 = await until(() => evalv("get('Thing','Tuned').v"), (v) => v === 50, 8000);
  check(v3 === 50, '运行中改脚本（×10）热重载后仍读到配表：' + v3 + '（期望 50）');

  await fs.writeFile(path.join(dir, 'tables/tuning.table.json'), '[\n{"id":"player","speed":6}\n]\n');
  const v4 = await until(() => evalv("get('Thing','Tuned').v"), (v) => v === 60, 8000);
  check(v4 === 60, '脚本热重载之后再外部改配表文件，新值生效：' + v4 + '（期望 60）');

  const o = await call('run_observe', { screenshot: false, logsSince: cur });
  const logs = o.data?.logs ?? [];
  check(logs.some((l) => l.msg.includes('脚本已热重载')), '日志里有“脚本已热重载”');
  check((o.data?.scriptErrors ?? []).length === 0 && !logs.some((l) => l.level === 'error'), '运行中 0 报错（scriptErrors 为空、没有 error 日志）' + (logs.filter((l) => l.level === 'error').map((l) => '：' + l.msg).join('')));
  const stop = await call('run_stop');
  check(stop.ok, 'run_stop');

  console.log('4. project_validate：脚本诊断和资产规范检查');
  const pv = await call('project_validate', {});
  const ids = (pv.data?.available ?? []).map((v) => v.id);
  check(['scripts', 'assets', 'tables', 'scenes'].every((x) => ids.includes(x)), 'project_validate 的校验器：' + ids.join('、'));
  check(pv.data?.errors === 0, '当前项目 0 错误（' + pv.data?.errors + '）');
  await fs.writeFile(path.join(dir, 'scripts/bad.ts'), "import { defineSystem } from '@aige/sdk';\ndefineSystem({ name: 'Bad', phase: 'logic', update() { const n: number = 'x'; void n; } });\n");
  const pv2 = await call('project_validate', { only: ['scripts'] });
  const te = (pv2.data?.issues ?? []).find((i) => i.file === 'scripts/bad.ts' && i.severity === 'error');
  check(!!te && te.path.startsWith('2:'), '类型错误进 project_validate：' + (te ? te.file + ':' + te.path + ' ' + te.reason : JSON.stringify(pv2.data?.issues?.slice(0, 2))));
  await fs.rm(path.join(dir, 'scripts/bad.ts'));
  const src = path.join(dir, '.aige', 'spr_icon.png');
  await fs.writeFile(src, png(100, 60));
  const imp = await call('asset_import', { paths: [src], wait: true });
  check(imp.ok, 'asset_import 不合规的 sprite（100×60）');
  const pv3 = await call('project_validate', { only: ['assets', 'scripts'] });
  const ae = (pv3.data?.issues ?? []).filter((i) => i.validator === 'assets' && i.file.endsWith('spr_icon.png'));
  check(ae.some((i) => i.severity === 'error'), '资产检查 fail 进 project_validate：' + ae.map((i) => i.path + ' ' + i.reason).join('；'));
  check(!(pv3.data?.issues ?? []).some((i) => i.validator === 'scripts' && i.severity === 'error'), '删掉坏脚本后脚本 0 错误');
  check(pageErrors.length === 0, '编辑器页面没有未捕获的异常' + (pageErrors.length ? '：' + pageErrors.join('；') : ''));
  console.log('\n项目目录：' + dir);
} catch (e) {
  if (e.message !== 'stop') { console.error(e); failures++; }
} finally {
  await browser?.close();
  await client.close();
}
console.log(failures ? '\n' + passed + ' 项通过，失败 ' + failures + ' 项' : '\n全部通过（' + passed + ' 项）');
process.exit(failures ? 1 : 0);
