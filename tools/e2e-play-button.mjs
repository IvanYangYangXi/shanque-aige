// AIGE-08 验收：编辑器工具栏 ▶ 与 MCP run_start 走同一条 Core 入口，项目脚本 bundle 必须下发。
// 对照用户现场：点 ▶ 后 core 日志有「运行开始：…（脚本 build N）」、mod-character 生成 Player、
// find('Player') 不为 null、count('PlayerCharacter')===1、watches 有值、0 页面报错。
// 用法：node tools/e2e-play-button.mjs [--root <项目父目录>]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'wt', 'projects-play-button'));
mkdirSync(root, { recursive: true });
const name = 'play-button-' + Date.now();
const pwDir = 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core';
const { chromium } = createRequire(import.meta.url)(pwDir);
let failures = 0;
const check = (ok, msg) => { console.log((ok ? '  ✓ ' : '  ✕ ') + msg); if (!ok) failures++; };

const env = { ...process.env }; delete env.AIGE_PROJECTS_ROOT;
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp'], env, stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-play-button', version: '0.1.0' });
await client.connect(transport);
const call = async (n, args = {}) => { const r = await client.callTool({ name: n, arguments: args }); return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}'); };
const ev = async (expr) => { const r = await call('run_eval', { expr }); return r.ok ? r.data.value : undefined; };
const until = async (expr, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await ev(expr); if (v) return v; await new Promise((r) => setTimeout(r, 300)); }
  return undefined;
};

const created = await call('project_create', { name, dir: root, template: 'roguelike-hades' });
const opened = await call('project_open', { path: path.join(root, name) });
const url = opened.data?.url;
if (!created.ok || !url) throw new Error('新建/打开类哈迪斯项目失败：' + JSON.stringify(created.error ?? opened.error));
const status0 = await call('project_status');
check(status0.data?.workflow?.stage === 'core-gameplay', '模板工作流阶段为 core-gameplay（AIGE-03）');

const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=swiftshader', '--disable-features=WebGPU', '--force-device-scale-factor=1'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
await page.goto(url + '&noguide=1');
await page.waitForSelector('.conn.open', { timeout: 30000 });
await page.waitForFunction(() => !!window.__aige?.gfx?.(), null, { timeout: 15000 });
const playBtn = page.locator('button.play');

console.log('1. 点工具栏 ▶ 运行：脚本 bundle 下发、mod-character 生成玩家');
check((await playBtn.textContent())?.includes('▶ 运行'), '初始按钮为「▶ 运行」');
await playBtn.click();
await page.waitForFunction(() => document.querySelector('button.play')?.textContent?.includes('■ 停止'), null, { timeout: 45000 });
check(true, '按钮变为「■ 停止」（Core 的 ui.run 已回到本页 viewport.startPlay）');
const player = await until("count('PlayerCharacter') > 0", 20000);
check(player === true || player === 1 || (typeof player === 'number' && player > 0), 'count(PlayerCharacter) > 0：' + JSON.stringify(player));
check((await ev("find('Player') !== null")) === true, "find('Player') 不为 null（生成了玩家实体）");
check((await ev("get('Player','Health').max === 100")) === true, '玩家按 characters 表生成（生命 100）');

console.log('2. Core 运行状态、日志与脚本版本与 run_start 一致');
const obs = await call('run_observe', { screenshot: false, logLimit: 200 });
check(obs.ok && obs.data?.running !== null && obs.data?.running !== undefined, 'Core running 已登记：' + JSON.stringify(obs.data?.running));
check(!!obs.data?.build?.id, 'run_observe 的脚本 build.id = ' + obs.data?.build?.id);
const runLog = (obs.data?.logs ?? []).find((l) => typeof l.msg === 'string' && l.msg.includes('运行开始') && l.msg.includes('脚本 build'));
check(!!runLog, 'core 日志有「运行开始：…（脚本 build ' + (obs.data?.build?.id ?? '?') + '）」：' + (runLog?.msg ?? '无'));
check(Object.keys(obs.data?.watches ?? {}).length > 0, 'watches 非空：' + JSON.stringify(obs.data?.watches));
check((obs.data?.scriptErrors ?? []).length === 0, '运行中没有脚本报错');
check(errors.length === 0, '页面 0 报错：' + (errors.slice(0, 2).join(' | ') || '无'));

console.log('3. 点 ■ 停止：Core running 清空、按钮复原');
await playBtn.click();
await page.waitForFunction(() => document.querySelector('button.play')?.textContent?.includes('▶ 运行'), null, { timeout: 20000 });
check((await page.locator('button.play').textContent())?.includes('▶ 运行'), '按钮复原为「▶ 运行」');
const status1 = await call('project_status');
check(status1.data?.running === null, 'project_status.running 为 null');
check(errors.length === 0, '停止后页面 0 报错');

console.log('\n' + (failures ? '失败 ' + failures + ' 项' : '全部通过'));
await browser.close();
await transport.close();
process.exit(failures ? 1 : 0);
