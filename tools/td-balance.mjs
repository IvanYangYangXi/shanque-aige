// 塔防模板数值工具（final 车道）：真实 MCP stdio 调 sim_run。
//   1. 新手局：newbie Bot 只建 2 座塔（箭塔在 (4,3)、冰塔在 (6,4)，和 e2e-td 的位置相同），提前开第 1 波，统计第 1 波漏怪；
//   2. 塔防 Bot（td）跑 N 局：胜率、结束波次分布。
// 用法：node tools/td-balance.mjs [--root <项目父目录>] [--name tdbal] [--runs 100] [--newbie-runs 10] [--skip-td]
//        [--patch '{"enemies":[{"id":"colossus","hp":13000}]}']（试数值：覆盖模板配表后再用 table_write 改这些行，不改模板）
//   每次把模板的 tables / scenes / scripts / settings 覆盖到项目里（改了模板或 gen.mjs 后直接重跑）。
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
  root: { type: 'string', default: path.resolve(engine, '../wt/projects-final') },
  name: { type: 'string', default: 'tdbal' }, runs: { type: 'string', default: '100' }, 'newbie-runs': { type: 'string', default: '10' }, 'newbie-duration': { type: 'string', default: '70' },
  'skip-td': { type: 'boolean', default: false }, patch: { type: 'string', default: '' },
} });
const root = path.resolve(values.root);
await fs.mkdir(root, { recursive: true });
const dir = path.join(root, values.name);
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-td-balance', version: '0.1.0' });
await client.connect(transport);
const call = async (tool, args = {}) => {
  const r = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 900000 });
  return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
};
const exists = await fs.stat(path.join(dir, 'project.json')).then(() => true, () => false);
if (exists) for (const d of ['tables', 'scenes', 'scripts', 'settings']) await fs.cp(path.join(engine, 'templates/tower-defense', d), path.join(dir, d), { recursive: true, force: true });
const op = exists ? await call('project_open', { path: dir }) : await call('project_create', { name: values.name, template: 'tower-defense' });
if (!op.ok) { console.error('打开项目失败', JSON.stringify(op.error)); process.exit(1); }
// Core 已经在运行时，覆盖过去的配表靠文件监听重载：等它装入新数据再跑（否则 sim_run 拿到的是旧配表）
if (exists) await new Promise((r) => setTimeout(r, 4000));
await fs.writeFile(path.join(dir, 'scripts/newbie.ts'), [
  '// 新手 Bot（tools/td-balance.mjs 写入）：只建 2 座塔，然后提前开第 1 波',
  "import { defineBot } from '@aige/sdk';",
  "import { cellCenter, gridOf, specOf } from '@aige/mod-build';",
  "const PLAN: [number, number, string][] = [[4, 3, 'build1'], [6, 4, 'build3']];",
  'defineBot({',
  "  name: 'newbie', description: '新手：箭塔 (4,3)、冰塔 (6,4)，提前开第 1 波',",
  '  think(bot) {',
  '    const w = bot.world, grid = gridOf(w, null), me = bot.self();',
  '    if (!grid || !me) return;',
  '    const mem = bot.memory as { i?: number };',
  '    const i = mem.i ?? 0;',
  "    const phase = w.query(['TdGame'])[0]?.get<{ phase: string }>('TdGame')?.phase;",
  '    if (i < PLAN.length) {',
  '      const [c, r, act] = PLAN[i]!;',
  '      const [x, z] = cellCenter(specOf(grid), c, r);',
  '      const there = bot.moveTo([x, 0, z], { tolerance: 0.3 });',
  "      const bd = me.get<{ cell: [number, number] }>('Builder');",
  '      if (there && bd && bd.cell[0] === c && bd.cell[1] === r) { bot.press(act); mem.i = i + 1; }',
  '      return;',
  '    }',
  "    if (i === PLAN.length && phase === 'prep') { bot.press('nextWave'); mem.i = i + 1; }",
  '  },',
  '});',
  '',
].join('\n'));
for (const [table, rows] of Object.entries(values.patch ? JSON.parse(values.patch) : {})) {
  const w = await call('table_write', { table, upsert: rows });
  if (!w.ok) { console.error('table_write 失败', table, JSON.stringify(w.error)); process.exit(1); }
  console.log('  改表 ' + table + '：' + JSON.stringify(rows));
}
const chk = await call('script_check', {});
if (!chk.ok || chk.data.errors > 0) { console.error('脚本错误', JSON.stringify(chk.data?.diagnostics?.slice(0, 3) ?? chk.error)); process.exit(1); }
async function sim(args) {
  const r = await call('sim_run', { scene: 'scenes/main.scene.json', wait_ms: 600000, ...args });
  let job = r.data?.job;
  while (job?.status === 'running') { const j = await call('job_status', { job_id: job.id, wait_ms: 60000 }); job = j.data?.job ?? j.data; }
  if (job?.status !== 'done') { console.error('sim_run 失败', JSON.stringify(r.error ?? job)); process.exit(1); }
  return job.result.summary;
}
const out = {};
// 第 1 波的漏怪 / 击杀按波次指标（td.wave_leaked / td.wave_kills 的 w1）统计
const nb = await sim({ runs: Number(values['newbie-runs']), seed: 1, duration: Number(values['newbie-duration']), bot: { name: 'newbie' } });
const leaks = nb.shares?.['td.wave_leaked']?.w1?.perRun ?? 0, kills = nb.shares?.['td.wave_kills']?.w1?.perRun ?? 0;
out.newbie = { runs: nb.runs, w1Leaked: leaks, w1Kills: kills, byWave: { leaked: nb.shares?.['td.wave_leaked'], kills: nb.shares?.['td.wave_kills'] } };
console.log('新手 2 座塔，第 1 波：每局漏 ' + leaks + ' 个、击杀 ' + kills + ' 个（' + nb.runs + ' 局）' + (leaks + kills > 0 ? '' : '  ⚠ 第 1 波没打完，加大 --newbie-duration'));
if (!values['skip-td']) {
  const t0 = Date.now();
  const td = await sim({ runs: Number(values.runs), seed: 1, duration: 1200, bot: { name: 'td' } });
  const rate = (o) => td.outcomes?.[o]?.rate ?? 0;
  const fw = td.samples?.['td.final_wave'];
  out.td = { runs: td.runs, win: rate('win'), lose: rate('lose'), timeout: rate('timeout'), finalWave: fw, scriptErrors: td.scriptErrors?.length ?? 0, seconds: Math.round((Date.now() - t0) / 1000) };
  console.log('塔防 Bot ' + td.runs + ' 局：胜 ' + Math.round(rate('win') * 100) + '%、负 ' + Math.round(rate('lose') * 100) + '%、超时 ' + Math.round(rate('timeout') * 100) + '%；结束波次均值 ' + fw?.mean?.toFixed?.(2) + '，p10 ' + fw?.p10 + '，p50 ' + fw?.p50 + '；脚本错误 ' + out.td.scriptErrors + '；用时 ' + out.td.seconds + ' 秒');
  console.log('  漏怪（每局）：' + JSON.stringify(Object.fromEntries(Object.entries(td.shares?.['td.leaked'] ?? {}).map(([k, v]) => [k, v.perRun]))));
  console.log('  结束波次直方图：' + JSON.stringify(fw?.histogram));
}
await fs.writeFile(path.join(dir, '.aige', 'td-balance.json'), JSON.stringify(out, null, 2));
await client.close();
process.exit(0);