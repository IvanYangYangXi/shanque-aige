// td 车道自测（docs/10 M5 塔防模板；真实 MCP stdio + Playwright 打开编辑器页面，本机 Edge）：
// project_create(template=tower-defense) → script_check 0 错误 → project_validate → 编辑器扩展（放置网格、射程、刷格子）
// → run_start → run_input 移动建造光标建塔（含不能建造的格子被拒绝）→ 打完第 1 波 → run_eval 校验金币和生命
// → sim_run（塔防 Bot，默认 20 局）→ 对话式修改（table_write 调一种塔的伤害、加一个新敌人行并放进第 1 波）后运行不报错。
// 用法：node tools/e2e-td.mjs [--root <项目父目录>] [--name td-e2e] [--sim-runs 20] [--playwright <playwright-core 目录>] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
  root: { type: 'string', default: path.resolve(engine, '../projects-td') },
  name: { type: 'string', default: 'td-e2e' },
  'sim-runs': { type: 'string', default: '20' },
  playwright: { type: 'string', default: 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core' },
  headed: { type: 'boolean', default: false },
} });
const SIM_RUNS = Number(values['sim-runs']);
const { chromium } = createRequire(import.meta.url)(values.playwright);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0, passes = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passes++; else failures++; return cond; };
const t0 = Date.now();

// ---------- MCP ----------
const root = path.resolve(values.root);
await fs.mkdir(root, { recursive: true });
const projName = values.name + '-' + new Date().toISOString().slice(5, 19).replace(/[-:T]/g, '');
const dir = path.join(root, projName);
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-td', version: '0.1.0' });
await client.connect(transport);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 900000 }); // sim_run 100 局可能超过默认的 60 秒
  const text = r.content.find((c) => c.type === 'text')?.text ?? '{}';
  try { return JSON.parse(text); } catch { return { ok: false, error: { code: 'MCP_INPUT', message: text } }; }
};
const ev = async (expr) => { const r = await call('run_eval', { expr }); if (!r.ok) console.log('    run_eval 失败：' + expr + ' → ' + JSON.stringify(r.error).slice(0, 300)); return r.ok ? r.data.value : undefined; };
const input = async (steps, realtime = true) => { const r = await call('run_input', { steps, realtime }); if (!r.ok) console.log('    run_input 失败：' + JSON.stringify(r.error).slice(0, 300)); return r; };
const until = async (expr, ms = 8000, step = 250) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await ev(expr); if (v) return v; await sleep(step); } return v; };

// 地图约定（和模板生成器一致）：20×12 格，每格 2 米，网格中心在原点
const COLS = 20, ROWS = 12, CELL = 2;
const cellPos = (c, r) => [-(COLS * CELL) / 2 + (c + 0.5) * CELL, 0.3, -(ROWS * CELL) / 2 + (r + 0.5) * CELL];

const tools = (await client.listTools()).tools;
const pc = tools.find((t) => t.name === 'project_create');
check(JSON.stringify(pc?.inputSchema ?? {}).includes('tower-defense'), 'project_create 的 template 可选 tower-defense（模板列表来自引擎 templates/ 目录）');

console.log('1. 从模板新建项目');
const created = await call('project_create', { name: projName, displayName: '塔防自测', template: 'tower-defense' });
check(created.ok, 'project_create(template=tower-defense)' + (created.ok ? '' : '：' + JSON.stringify(created.error)));
const pj = JSON.parse(await fs.readFile(path.join(dir, 'project.json'), 'utf8'));
const mods = Object.keys(pj.modules);
check(['mod-build', 'mod-economy', 'mod-turret'].every((m) => mods.includes('@aige/' + m)), '新增模块：mod-build、mod-economy、mod-turret');
check(['mod-ai', 'mod-combat', 'mod-status', 'mod-encounter', 'mod-bot'].every((m) => mods.includes('@aige/' + m)), '复用模块：mod-ai、mod-combat、mod-status、mod-encounter、mod-bot');
const tq = await call('table_query', {});
const rowsOf = (n) => tq.data?.tables?.find((t) => t.name === n)?.rows ?? 0;
check(tq.ok && ['turrets', 'enemies', 'waves', 'economy', 'upgrades'].every((n) => rowsOf(n) > 0), '配表：' + tq.data?.tables?.map((t) => t.name + '(' + t.rows + ')').join('、'));
check(rowsOf('turrets') === 4 && rowsOf('waves') === 10 && rowsOf('enemies') === 6, '内容数量：4 种塔、6 种敌人、10 波');
const en = await call('table_query', { table: 'enemies', limit: 100 });
check(en.data?.rows?.filter((r) => r.boss).length === 1, '敌人里有 1 个 Boss：' + en.data?.rows?.filter((r) => r.boss).map((r) => r.name).join(''));
const tu = await call('table_query', { table: 'turrets', limit: 100 });
const T = Object.fromEntries((tu.data?.rows ?? []).map((r) => [r.id, r]));
check(T.arrow?.splash === 0 && T.cannon?.splash > 0 && T.frost?.status === 'slow' && T.ballista?.pierce > 0, '4 种塔：单体（箭塔）、范围（炮塔）、减速（冰塔）、穿透（弩车）');

console.log('2. 脚本和校验');
const sc = await call('script_check', {});
check(sc.ok && sc.data.errors === 0, 'script_check 0 错误（warnings ' + sc.data?.warnings + '）' + (sc.data?.errors ? JSON.stringify(sc.data.diagnostics.slice(0, 3)) : ''));
if (sc.data?.warnings) console.log('    警告：' + sc.data.diagnostics.filter((d) => d.severity === 'warning').slice(0, 5).map((d) => d.file + ':' + d.line + ' ' + d.message).join('；'));
const comps = sc.data?.components ?? [], systems = (sc.data?.systems ?? []).map((s) => s.name);
check(['BuildGrid', 'Builder', 'PathAgent', 'Turret', 'Wallet', 'Health', 'AiBrain', 'TdGame'].every((c) => comps.includes(c)), '组件进了注册表（' + comps.length + ' 个）');
check(['Build.Input', 'Build.PathFollow', 'Turret.Fire', 'Economy.Run', 'Ai.Think', 'Status.Tick', 'Td.Waves'].every((s) => systems.includes(s)), '系统：建造、寻路、开火、经济、AI、状态、波次（' + systems.length + ' 个）');
const pv = await call('project_validate', {});
check(pv.ok && pv.data.errors === 0, 'project_validate 0 错误' + (pv.data?.errors ? JSON.stringify(pv.data.issues.slice(0, 3)) : ''));
// 场景文件里 Builder 只写了 slots、component（模板生成器有意不写全）：Core 加载场景后按 Schema 补齐
const sceneText = await fs.readFile(path.join(dir, 'scenes/main.scene.json'), 'utf8');
const bq = await call('scene_query', { name: 'Builder', fields: ['components.Builder', 'components.ControlIntent'] });
const bqB = bq.data?.items?.[0]?.components?.Builder;
check(!/"clamp"/.test(sceneText) && bqB?.clamp === true && bqB?.refund === 0.7 && bqB?.pointer === true && bqB?.table === 'turrets', '场景文件只写了部分字段，Core 按 Schema 补默认值：' + JSON.stringify(bqB));
const bots = await call('sim_run', { action: 'bots' });
check(bots.data?.project?.some((b) => b.name === 'td'), '项目 Bot：' + (bots.data?.project ?? []).map((b) => b.name + '（' + b.file + '）').join('、'));

console.log('3. 打开编辑器页面、编辑器扩展');
const open = await call('project_open', { path: dir });
const browser = await chromium.launch({ channel: 'msedge', headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
await page.goto(open.data.url);
await page.waitForSelector('.conn.open', { timeout: 30000 });
await page.waitForFunction(() => window.__aige?.state().stats.fps > 0, null, { timeout: 30000 });
await sleep(1000);
const list = await call('editor_command', { list: true });
const reg = list.data?.registered;
check(list.ok && reg && reg.errors.length === 0, '编辑器扩展加载成功' + (reg?.errors?.length ? '：' + reg.errors[0] : ''));
check(['build.grid', 'turret.range'].every((g) => reg?.gizmos?.some((x) => x.id === g)), '手柄：放置网格、射程：' + reg?.gizmos?.map((g) => g.id).join('、'));
check(reg?.tools?.some((t) => t.id === 'build.paintTool'), '视口工具：刷格子');
const info = await call('editor_command', { id: 'build.gridInfo' });
const route = info.data?.result?.routes?.[0]?.length;
check(info.ok && info.data.result.cols === 20 && route > 30, '网格信息：20×12，出怪点到终点 ' + route + ' 格，' + JSON.stringify(info.data?.result?.counts));
const sc1 = await call('editor_command', { id: 'build.setCell', args: { c: 8, r: 5, kind: 'block' } });
check(sc1.ok && sc1.data.result.layout.split('/')[5][8] === 'x', '命令 build.setCell 改格子类型（进撤销历史）');
const und = await call('editor_undo', { action: 'undo' });
const layoutBack = await call('scene_query', { name: 'Map', fields: ['components.BuildGrid.layout'] });
check(und.ok && JSON.stringify(layoutBack.data).includes('/'), '撤销刷格子');

console.log('4. 运行、建塔');
const run = await call('run_start', { seed: 1, timeScale: 4 });
check(run.ok, 'run_start' + (run.ok ? '' : '：' + JSON.stringify(run.error)));
const ready = await until("get('Game','TdGame').phase === 'prep'", 10000);
check(ready === true, '开局进入准备阶段');
const gold0 = await ev("get('Game','Wallet').gold"), lives0 = await ev("get('Base','Health').current");
const bRun = await ev("get('Builder','Builder')");
const ci = await ev("get('Builder','ControlIntent')");
check(bRun?.clamp === true && bRun?.upgradeKey === 'turret' && bRun?.selected === 0 && Array.isArray(ci?.move), '运行时也补齐了没写的字段（Builder.clamp / upgradeKey / selected、ControlIntent.move）');
check(gold0 === 220 && lives0 === 20, '开局按 economy 表：金币 ' + gold0 + '、生命 ' + lives0);
// 路径格上建造会被拒绝
await input([{ do: 'moveTo', entity: 'Builder', to: cellPos(3, 2), tolerance: 0.3, timeout: 5 }, { do: 'press', action: 'build1' }, { do: 'wait', seconds: 0.2 }]);
check((await ev("get('Builder','Builder').last"))?.includes('not-buildable') && (await ev("get('Game','Wallet').gold")) === 220, '路径格上建造被拒绝（not-buildable），不扣钱');
// 箭塔、冰塔
await input([{ do: 'moveTo', entity: 'Builder', to: cellPos(4, 3), tolerance: 0.3, timeout: 5 }, { do: 'press', action: 'build1' }, { do: 'wait', seconds: 0.2 }]);
await input([{ do: 'moveTo', entity: 'Builder', to: cellPos(6, 4), tolerance: 0.3, timeout: 5 }, { do: 'press', action: 'build3' }, { do: 'wait', seconds: 0.2 }]);
const towers = await ev("query('Turret').map((e) => get(e.id, 'Turret').def)");
check(Array.isArray(towers) && towers.length === 2 && towers.includes('arrow') && towers.includes('frost'), 'run_input 建了 2 座塔：' + JSON.stringify(towers));
const gold1 = await ev("get('Game','Wallet').gold");
check(gold1 === 220 - T.arrow.cost - T.frost.cost, '建塔扣钱：' + gold0 + ' → ' + gold1);
// 同一格重复建造被拒绝
await input([{ do: 'press', action: 'build1' }, { do: 'wait', seconds: 0.2 }]);
check((await ev("get('Builder','Builder').status")) === 'building' && (await ev("count('Turret')")) === 2, '已有建筑的格子不能再建（光标状态 building）');

console.log('5. 打第 1 波');
await input([{ do: 'press', action: 'nextWave' }, { do: 'wait', seconds: 0.2 }]);
const started = await ev("get('Game','TdGame').wave");
check(started === 1, '按 nextWave 提前开始第 1 波');
const early = await ev("get('Game','Wallet').gold") - gold1;
const done = await until("(get('Game','TdGame').wave === 1 && get('Game','TdGame').phase === 'prep') || get('Game','TdGame').phase === 'lost'", 120000, 500);
const st = await ev("({ phase: get('Game','TdGame').phase, wave: get('Game','TdGame').wave, kills: get('Game','TdGame').kills, leaked: get('Game','TdGame').leaked, gold: get('Game','Wallet').gold, earned: get('Game','Wallet').earned, spent: get('Game','Wallet').spent, lives: get('Base','Health').current, shots: query('Turret').length })");
check(done === true && st?.phase === 'prep', '第 1 波打完，回到准备阶段：' + JSON.stringify(st));
const wq = await call('table_query', { table: 'waves', limit: 100 });
const w1 = (wq.data?.rows?.find((r) => r.id === 'w01')?.groups ?? []).reduce((n, g) => n + g.count, 0), bounty = 5, bonus = 20;
check(st && st.leaked === 0, '新手 2 座塔（箭塔 + 冰塔）守住第 1 波：漏 ' + st?.leaked);
check(st && st.kills + st.leaked === w1, '第 1 波 ' + w1 + ' 个敌人：击杀 ' + st?.kills + '、漏 ' + st?.leaked);
check(st && st.lives === 20 - st.leaked, 'run_eval 校验生命：20 − 漏怪 ' + st?.leaked + ' = ' + st?.lives);
check(st && st.gold === gold1 + early + st.kills * bounty + bonus, 'run_eval 校验金币：' + gold1 + ' + 提前开波 ' + early + ' + 击杀 ' + st?.kills + '×' + bounty + ' + 清波奖励 ' + bonus + ' = ' + st?.gold);
check(st && st.gold === 220 - st.spent + st.earned, '钱包收支一致：220 − 花费 ' + st?.spent + ' + 收入 ' + st?.earned);
// 升级
await input([{ do: 'moveTo', entity: 'Builder', to: cellPos(4, 3), tolerance: 0.3, timeout: 5 }, { do: 'press', action: 'upgrade' }, { do: 'wait', seconds: 0.2 }]);
const lv = await ev("query('Building').map((e) => get(e.id, 'Building')).find((b) => b.def === 'arrow')");
check(lv?.level === 2 && (await ev("get('Game','Wallet').gold")) === st.gold - 40, '升级箭塔到 2 级（扣 40）');
// 鼠标（暂停后用 realtime=false 推进，结果不受第 2 波影响）：
//   点 HUD 建造栏第 2 格（炮塔）→ Builder.selected = 1；run_input 把指针指向空格子、点左键 → 建造选中的炮塔；指向箭塔点左键 → 升级
await call('run_control', { pause: true });
const slots = page.locator('.aige-ui .slot');
if (await slots.count() >= 2) await slots.nth(1).click({ timeout: 5000 }).catch((err) => console.log('    点击建造栏失败：' + String(err.message).split('\n')[0]));
await input([{ do: 'wait', seconds: 0.05 }], false);
check((await ev("get('Builder','Builder').selected")) === 1, '点建造栏第 2 格选中炮塔（Builder.selected = 1；建造栏内容不变时不重建 DOM，点击才能落到同一个元素上）');
const spentM = await ev("get('Game','Wallet').spent");
await input([{ do: 'pointer', world: [cellPos(7, 6)[0], 0, cellPos(7, 6)[2]] }, { do: 'wait', seconds: 0.1 }, { do: 'press', action: 'place' }, { do: 'wait', seconds: 0.1 }], false);
const bm = await ev("get('Builder','Builder')");
const defs = await ev("query('Building').map((e) => get(e.id, 'Building').def + '@' + get(e.id, 'Building').cell.join(','))");
check(bm?.cell?.[0] === 7 && bm?.cell?.[1] === 6 && bm?.last === 'build cannon ok' && defs?.includes('cannon@7,6') && (await ev("get('Game','Wallet').spent")) === spentM + T.cannon.cost, '鼠标指向 (7,6) 点左键建造选中的炮塔：' + bm?.last + '，' + JSON.stringify(defs));
await input([{ do: 'press', action: 'place', pointer: [cellPos(4, 3)[0], 0, cellPos(4, 3)[2]] }, { do: 'wait', seconds: 0.1 }], false);
const bm2 = await ev("get('Builder','Builder')");
check(bm2?.cell?.[0] === 4 && bm2?.cell?.[1] === 3 && /upgrade/.test(bm2?.last ?? ''), '鼠标点在箭塔上是升级：' + bm2?.last);
await call('run_control', { pause: false });
// 真实鼠标：在视口画布上移动，光标跟着鼠标指着的格子走（input.pointerGround）
const boxes = await page.locator('canvas').evaluateAll((cs) => cs.map((c) => { const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }));
const vb = boxes.sort((a, b) => b.width * b.height - a.width * a.height)[0];
const cellAtMouse = async (fx, fy) => { await page.mouse.move(vb.x + vb.width * fx, vb.y + vb.height * fy); await sleep(500); return ev("get('Builder','Builder').cell"); };
const m1 = vb ? await cellAtMouse(0.4, 0.5) : null, m2 = vb ? await cellAtMouse(0.6, 0.62) : null;
check(Array.isArray(m1) && Array.isArray(m2) && m2[0] > m1[0] && m2[1] > m1[1], '真实鼠标在视口里移动，建造光标跟着走：' + JSON.stringify(m1) + ' → ' + JSON.stringify(m2));
await page.mouse.move(5, 5);
const hud = await page.evaluate(() => document.body.innerText);
check(/金币 \d+/.test(hud) && /生命 \d+ \/ 20/.test(hud) && /波次 \d+ \/ 10/.test(hud) && hud.includes('箭塔'), 'HUD：金币、生命、波次、建造栏（页面文字）');
await page.screenshot({ path: path.join(dir, '.aige', 'e2e-td-play.png') });
const obs = await call('run_observe', { logLimit: 200, screenshot: true });
check(obs.ok && obs.data.scriptErrors.length === 0 && !obs.data.logs.some((l) => l.level === 'error'), '运行中 0 报错' + (obs.data?.logs?.filter((l) => l.level === 'error').slice(0, 2).map((l) => l.msg).join('；') ?? ''));
const shot = obs.data?.screenshot;
if (shot?.path) console.log('    截图：' + shot.path);
await call('run_stop', {});

console.log('6. sim_run（塔防 Bot）');
const sim = await call('sim_run', { scene: 'scenes/main.scene.json', runs: SIM_RUNS, seed: 1, duration: 1200, bot: { name: 'td' }, wait_ms: 600000 });
let job = sim.data?.job;
// Core 单次最多等 60 秒：没跑完就用 job_status 继续等
while (job?.status === 'running') { const j = await call('job_status', { job_id: job.id, wait_ms: 60000 }); job = j.data?.job ?? j.data; }
check(sim.ok && job?.status === 'done', 'sim_run ' + SIM_RUNS + ' 局完成（' + (job?.status ?? JSON.stringify(sim.error)) + '）');
const sum = job?.result?.summary;
const rate = (o) => sum?.outcomes?.[o]?.rate ?? 0;
check(sum?.runs === SIM_RUNS, '汇总 ' + sum?.runs + ' 局：胜 ' + Math.round(rate('win') * 100) + '%、负 ' + Math.round(rate('lose') * 100) + '%、超时 ' + Math.round(rate('timeout') * 100) + '%');
check((sum?.scriptErrors?.length ?? 0) === 0 && (sum?.errors?.length ?? 0) === 0, '无头模拟 0 脚本错误');
const fw = sum?.samples?.['td.final_wave'];
check(!!fw && fw.n === SIM_RUNS - (sum?.outcomes?.timeout?.count ?? 0), '波次分布（td.final_wave）：均值 ' + fw?.mean?.toFixed?.(2) + '，p10 ' + fw?.p10 + '，p50 ' + fw?.p50 + '，p90 ' + fw?.p90);
console.log('    建造：' + JSON.stringify(sum?.shares?.['build.placed'] ? Object.fromEntries(Object.entries(sum.shares['build.placed']).map(([k, v]) => [k, Math.round(v.perRun * 10) / 10])) : null) + '；伤害占比：' + JSON.stringify(sum?.shares?.['turret.damage'] ? Object.fromEntries(Object.entries(sum.shares['turret.damage']).map(([k, v]) => [k, Math.round(v.share * 100) + '%'])) : null) + '；倍速 ' + Math.round(sum?.speed?.mean ?? 0));
const report = { at: new Date().toISOString(), runs: SIM_RUNS, outcomes: sum?.outcomes, finalWave: fw, waveHistogram: fw?.histogram, built: sum?.shares?.['build.placed'], damage: sum?.shares?.['turret.damage'], speed: sum?.speed };
await fs.writeFile(path.join(dir, '.aige', 'e2e-td-sim.json'), JSON.stringify(report, null, 2));

console.log('7. 对话式修改（table_write）');
const wDmg = await call('table_write', { table: 'turrets', upsert: [{ id: 'arrow', damage: 20 }] });
check(wDmg.ok, 'table_write 把箭塔伤害 8 → 20');
const wEn = await call('table_write', { table: 'enemies', upsert: [{ id: 'scout', name: '斥候', text: '新敌人', color: '#f72585', size: [0.7, 1.3, 0.7], hp: 30, armor: 0, speed: 3.6, behavior: 'melee', attack: null, special: null, cast: null, perception: 2, attackRange: 1.5, preferredDistance: 0, gold: 4, boss: false, leak: 1 }] });
check(wEn.ok, 'table_write 加一个新敌人行（斥候）');
const wWave = await call('table_write', { table: 'waves', upsert: [{ id: 'w01', groups: [{ enemy: 'grunt', count: 4, interval: 1.2, delay: 0 }, { enemy: 'scout', count: 3, interval: 1, delay: 2 }] }] });
check(wWave.ok, 'table_write 把斥候放进第 1 波');
const pv2 = await call('project_validate', {});
const sc2 = await call('script_check', {});
check(pv2.ok && pv2.data.errors === 0 && sc2.ok && sc2.data.errors === 0, '改表后 project_validate / script_check 0 错误');
const run2 = await call('run_start', { seed: 2, timeScale: 4 });
check(run2.ok, 'run_start（改表后）');
await until("get('Game','TdGame').phase === 'prep'", 10000);
await input([{ do: 'moveTo', entity: 'Builder', to: cellPos(4, 3), tolerance: 0.3, timeout: 5 }, { do: 'press', action: 'build1' }, { do: 'wait', seconds: 0.2 }]);
await input([{ do: 'moveTo', entity: 'Builder', to: cellPos(6, 4), tolerance: 0.3, timeout: 5 }, { do: 'press', action: 'build1' }, { do: 'wait', seconds: 0.2 }, { do: 'press', action: 'nextWave' }]);
const sawScout = await until("query('EnemyTag').some((e) => get(e.id, 'EnemyTag').enemy === 'scout')", 20000, 300);
check(sawScout === true, '第 1 波里出现了新敌人斥候');
const dmg = await ev("get(query('Turret')[0].id, 'Turret').damage");
check(dmg === 20, '箭塔伤害按新表生效：' + dmg);
const done2 = await until("(get('Game','TdGame').wave === 1 && get('Game','TdGame').phase === 'prep') || get('Game','TdGame').phase === 'lost'", 120000, 500);
check(done2 === true && (await ev("get('Game','TdGame').phase")) === 'prep', '改表后第 1 波打完：' + JSON.stringify(await ev("({ phase: get('Game','TdGame').phase, kills: get('Game','TdGame').kills, leaked: get('Game','TdGame').leaked })")));
const obs2 = await call('run_observe', { logLimit: 200 });
check(obs2.ok && obs2.data.scriptErrors.length === 0 && !obs2.data.logs.some((l) => l.level === 'error'), '改表后运行 0 报错' + (obs2.data?.logs?.filter((l) => l.level === 'error').slice(0, 2).map((l) => l.msg).join('；') ?? ''));
await call('run_stop', {});
console.log('8. 复用模块公开 API 零修改');
const { execFileSync } = await import('node:child_process');
let apiOut = '';
try { apiOut = execFileSync(process.execPath, [path.join(engine, 'tools/check-module-api.mjs'), '--fixes', 'mod-encounter', '--out', path.join(dir, '.aige', 'module-api.json')], { cwd: engine, encoding: 'utf8' }); } catch (err) { apiOut = String(err.stdout ?? err.message); }
check(/公开 API 零修改/.test(apiOut), 'tools/check-module-api.mjs：' + apiOut.trim().split('\n').pop());
check(pageErrors.length === 0, '页面 0 报错' + (pageErrors.length ? '：' + pageErrors.slice(0, 2).join('；') : ''));

await page.close();
await browser.close();
await client.close();
console.log((failures ? '失败 ' + failures + ' 项，' : '全部通过，') + '通过 ' + passes + ' 项，用时 ' + Math.round((Date.now() - t0) / 1000) + ' 秒（项目 ' + dir + '）');
process.exit(failures ? 1 : 0);