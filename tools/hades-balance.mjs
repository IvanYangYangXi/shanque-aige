// 类哈迪斯模板数值平衡工具（hades2 车道）：真实 MCP stdio 调 sim_run，按模板新建项目后跑 N 局 rogue Bot，打印通过率和关键指标。
// 用法：node tools/hades-balance.mjs [--runs 100] [--root <项目父目录>] [--name balance] [--duration 300] [--seed 1] [--keep] [--no-bake] [--json <结果文件>]
//   不带 --keep 时把模板的 tables / prefabs / scenes / scripts 覆盖到项目里（改了模板或 gen.mjs 后直接重跑）。
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
  root: { type: 'string', default: path.resolve(engine, '../projects-hades2') },
  name: { type: 'string', default: 'balance' }, runs: { type: 'string', default: '100' }, duration: { type: 'string', default: '300' },
  seed: { type: 'string', default: '1' }, keep: { type: 'boolean', default: false }, scene: { type: 'string', default: 'scenes/dungeon.scene.json' },
  params: { type: 'string', default: '{}' }, json: { type: 'string' }, 'no-bake': { type: 'boolean', default: false },
} });
const root = path.resolve(values.root);
await fs.mkdir(root, { recursive: true });
const dir = path.join(root, values.name);
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-hades-balance', version: '0.1.0' });
await client.connect(transport);
const call = async (tool, args = {}) => {
  const r = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 900000 });
  return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
};
const exists = await fs.stat(path.join(dir, 'project.json')).then(() => true, () => false);
// 已有项目：把模板的配表、预制体、场景覆盖过去（不删目录），相当于从模板重建
if (exists && !values.keep) for (const d of ['tables', 'prefabs', 'scenes', 'scripts']) await fs.cp(path.join(engine, 'templates/roguelike-hades', d), path.join(dir, d), { recursive: true, force: true });
const op = exists ? await call('project_open', { path: dir }) : await call('project_create', { name: values.name, template: 'roguelike-hades' });
if (!op.ok) { console.error('打开项目失败', JSON.stringify(op.error)); process.exit(1); }
if ((!values.keep || !exists) && !values['no-bake']) {
  const nb = await call('navmesh_bake', { scene: values.scene, wait: true });
  const st = nb.data?.job?.result?.stats;
  console.log('导航网格：' + (nb.ok && st ? st.tiles + ' Tile、' + st.polygons + ' 多边形、' + st.islands + ' 个连通区域' : '烘焙失败 ' + JSON.stringify(nb.error ?? nb.data?.job?.error)));
}
const t0 = Date.now();
const r = await call('sim_run', { scene: values.scene, runs: Number(values.runs), seed: Number(values.seed), duration: Number(values.duration), bot: { name: 'rogue', params: JSON.parse(values.params) }, wait_ms: 600000 });
const wall = Date.now() - t0;
const job = r.data?.job;
if (!r.ok || job?.status !== 'done') { console.error('sim_run 失败', JSON.stringify(r.error ?? job?.error ?? job)); process.exit(1); }
const res = job.result, s = res.summary;
const fmt = (x) => (typeof x === 'number' ? Math.round(x * 100) / 100 : x);
console.log('局数 ' + s.runs + '，sim_run 墙钟 ' + (wall / 1000).toFixed(1) + ' 秒（模拟 ' + res.perf.wallMs + 'ms，' + res.perf.workers + ' 个 Worker，吞吐 ' + res.perf.throughput + ' 倍实时）');
for (const [o, v] of Object.entries(s.outcomes ?? {})) console.log('  ' + o + ': ' + v.count + ' 局（' + Math.round(v.rate * 100) + '%），用时均值 ' + fmt(v.duration?.mean) + ' 秒');
const pick = (k, n) => s[k]?.[n];
for (const n of ['rogue.rooms_cleared', 'rogue.damage_taken']) { const v = pick('totals', n); if (v) console.log('  ' + n + ' 均值 ' + fmt(v.mean) + ' P50 ' + fmt(v.p50)); }
const dd = pick('samples', 'rogue.death_depth'); if (dd) console.log('  死亡层数 均值 ' + fmt(dd.mean) + ' 直方图 ' + JSON.stringify(dd.histogram ?? dd.hist ?? ''));
for (const n of ['rogue.boss_enter_hp', 'rogue.boss_hp_left']) { const v = pick('samples', n); if (v) console.log('  ' + n + ' n ' + v.n + ' 均值 ' + fmt(v.mean) + ' P10 ' + fmt(v.p10) + ' P90 ' + fmt(v.p90)); }
const hb = s.shares?.['rogue.hurt_by']; if (hb) console.log('  承伤来源 ' + Object.entries(hb).sort((a, b) => b[1].share - a[1].share).map(([k, v]) => k + ' ' + Math.round(v.share * 100) + '%').join('、'));
const rs = pick('samples', 'rogue.room_seconds'); if (rs) console.log('  每房间用时 均值 ' + fmt(rs.mean) + ' P90 ' + fmt(rs.p90));
const dmg = s.shares?.['rogue.damage']; if (dmg) console.log('  伤害占比 ' + Object.entries(dmg).sort((a, b) => b[1].share - a[1].share).slice(0, 6).map(([k, v]) => k + ' ' + Math.round(v.share * 100) + '%').join('、'));
if (s.errors?.length || s.scriptErrors?.length) console.log('  脚本错误 ' + JSON.stringify(s.errors ?? s.scriptErrors).slice(0, 600));
if (values.json) await fs.writeFile(values.json, JSON.stringify(res, null, 2));
console.log('  未通过的种子 ' + res.perRun.filter((p) => p.outcome !== 'win').slice(0, 12).map((p) => p.seed + ':' + p.outcome + '@' + (p.totals?.['rogue.rooms_cleared'] ?? 0)).join(' '));
await client.close();
process.exit(0);