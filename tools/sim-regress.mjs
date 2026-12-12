// 模板回归（docs/10 第 3 节、docs/04 第 11.5 节）：对每个项目 / 模板跑固定种子的无头模拟，关键指标和基线比较，偏差超过阈值就报警（退出码 1）；
// 同时检查确定性（同一个种子跑两次结果完全相同）。走真实 MCP（stdio）的 sim_run。
//
// 项目里放 tests/sim-regress.json：
//   { "cases": [ { "name": "seek", "scene": "scenes/main.scene.json", "seeds": [1, 2, 3], "runs": 20, "seed": 1, "duration": 60,
//                  "bot": { "name": "aige.seek", "params": {} }, "metrics": [], "end": [],
//                  "check": { "outcomes.win.rate": { "abs": 0.05 }, "totals.pickup.count.mean": { "rel": 0.1 } } } ] }
//   check 不写时比较全部数值：outcomes.*.rate / duration.mean、totals.*.mean、values.*.mean、samples.*.mean、shares.*.*.share。
// 基线写在 tests/sim-baseline.json（--update 生成或更新，和模板一起提交）。
//
// 用法：
//   node tools/sim-regress.mjs --templates                 # templates/* 里带 tests/sim-regress.json 的模板（复制到临时目录后运行）
//   node tools/sim-regress.mjs --project <dir> [--update]  # 指定项目
//   node tools/sim-regress.mjs --selftest                  # 自测：建基线 → 原样重跑通过 → 改数值后报警
//   选项：--rel 0.1（默认相对阈值）--abs 0.01（接近 0 时的绝对阈值）--root <临时项目父目录>
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { GAME, SCENE_OPS } from './sim-fixtures.mjs';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
  templates: { type: 'boolean' }, project: { type: 'string', multiple: true }, update: { type: 'boolean' }, selftest: { type: 'boolean' },
  rel: { type: 'string', default: '0.1' }, abs: { type: 'string', default: '0.01' }, root: { type: 'string' },
} });
const REL = Number(values.rel), ABS = Number(values.abs);
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-sim', 'regress'));
await fs.mkdir(root, { recursive: true });

const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-sim-regress', version: '0.1.0' });
await client.connect(transport);
const call = async (tool, args = {}) => {
  const r = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 900000 });
  return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
};

/** 从汇总里取出要比较的数值：路径 → 值 */
export function flatten(s) {
  const out = {};
  for (const [o, v] of Object.entries(s.outcomes ?? {})) { out['outcomes.' + o + '.rate'] = v.rate; out['outcomes.' + o + '.duration.mean'] = v.duration.mean; }
  for (const k of ['totals', 'values', 'samples', 'watches']) for (const [n, v] of Object.entries(s[k] ?? {})) out[k + '.' + n + '.mean'] = v.mean;
  for (const [n, m] of Object.entries(s.shares ?? {})) for (const [k, v] of Object.entries(m)) out['shares.' + n + '.' + k + '.share'] = v.share;
  return out;
}

/** 比较：返回超出阈值的项 */
export function compare(base, cur, check) {
  const keys = check ? Object.keys(check) : [...new Set([...Object.keys(base), ...Object.keys(cur)])].sort();
  const bad = [];
  for (const k of keys) {
    const b = base[k], c = cur[k];
    const lim = check?.[k] ?? {};
    if (b === undefined || c === undefined) { bad.push({ key: k, base: b ?? null, current: c ?? null, reason: b === undefined ? '基线里没有' : '这次没有' }); continue; }
    const tol = Math.max(lim.abs ?? ABS, Math.abs(b) * (lim.rel ?? REL));
    if (Math.abs(c - b) > tol) bad.push({ key: k, base: b, current: c, reason: '偏差 ' + (Math.round((c - b) * 1000) / 1000) + ' 超过 ±' + (Math.round(tol * 1000) / 1000) });
  }
  return bad;
}

const strip = (r) => JSON.stringify({ ...r, wallMs: 0, setupMs: 0, speed: 0 });

async function runProject(dir, update) {
  const cfgPath = path.join(dir, 'tests/sim-regress.json');
  const cfg = JSON.parse(await fs.readFile(cfgPath, 'utf8'));
  const basePath = path.join(dir, 'tests/sim-baseline.json');
  const baseline = await fs.readFile(basePath, 'utf8').then((t) => JSON.parse(t)).catch(() => ({ cases: {} }));
  const opened = await call('project_open', { path: dir });
  if (!opened.ok) throw new Error('project_open 失败：' + JSON.stringify(opened.error));
  let failures = 0;
  for (const c of cfg.cases ?? []) {
    const { name, check, ...args } = c;
    const t0 = Date.now();
    const r = await call('sim_run', { ...args, wait_ms: 600000 });
    const job = r.data?.job;
    if (!r.ok || job?.status !== 'done') { console.log('  ✕ ' + name + '：sim_run 失败 ' + JSON.stringify(r.error ?? job?.error)); failures++; continue; }
    const res = job.result;
    const flat = flatten(res.summary);
    const errs = res.summary.scriptErrors?.length ?? 0;
    // 确定性：第一个种子再跑一次，结果必须完全相同
    const seed0 = (args.seeds ?? [args.seed ?? 1])[0];
    const again = await call('sim_run', { ...args, seeds: [seed0], runs: undefined, workers: 1, wait_ms: 600000 });
    const full = JSON.parse(await fs.readFile(path.join(dir, res.report), 'utf8'));
    const one = JSON.parse(await fs.readFile(path.join(dir, again.data.job.result.report), 'utf8'));
    const det = strip(full.runs.find((x) => x.seed === seed0)) === strip(one.runs[0]);
    const line = name + '：' + res.runs + ' 局，' + (Date.now() - t0) + 'ms，吞吐 ' + res.perf.throughput + ' 倍实时';
    if (!det) { console.log('  ✕ ' + line + '：确定性失败（种子 ' + seed0 + ' 两次结果不同）'); failures++; }
    if (errs) { console.log('  ✕ ' + line + '：脚本运行时错误 ' + errs + ' 个（' + res.summary.scriptErrors[0].message + '）'); failures++; }
    if (update) {
      baseline.cases[name] = { at: new Date().toISOString(), metrics: flat };
      console.log('  ✓ ' + line + '：基线已更新（' + Object.keys(flat).length + ' 项）');
      continue;
    }
    const b = baseline.cases?.[name];
    if (!b) { console.log('  ✕ ' + line + '：没有基线（先用 --update 生成）'); failures++; continue; }
    const bad = compare(b.metrics, flat, check);
    if (bad.length) { failures++; console.log('  ✕ ' + line + '：' + bad.length + ' 项超出阈值'); for (const x of bad.slice(0, 20)) console.log('      ' + x.key + '：基线 ' + x.base + ' → 现在 ' + x.current + '（' + x.reason + '）'); }
    else if (det && !errs) console.log('  ✓ ' + line + '：' + Object.keys(check ?? flat).length + ' 项都在阈值内，确定性通过');
  }
  if (update) await fs.writeFile(basePath, JSON.stringify(baseline, null, 2) + '\n');
  return failures;
}

let failures = 0;
try {
  if (values.selftest) {
    console.log('自测：新建项目 → 写基线 → 原样重跑 → 改数值后应报警');
    const name = 'regress-selftest-' + Date.now().toString(36);
    const created = await call('project_create', { name });
    const dir = created.data.path;
    await fs.mkdir(path.join(dir, 'scripts'), { recursive: true });
    await fs.writeFile(path.join(dir, 'scripts/game.ts'), GAME());
    await call('project_open', { path: dir });
    await call('script_check', {});
    await call('scene_edit', { label: '收集玩法', ops: SCENE_OPS });
    await fs.mkdir(path.join(dir, 'tests'), { recursive: true });
    await fs.writeFile(path.join(dir, 'tests/sim-regress.json'), JSON.stringify({ cases: [
      { name: 'seek', runs: 30, seed: 1, duration: 60, bot: { name: 'aige.seek', params: { target: { components: ['Coin'] }, tolerance: 0.1 } } },
      { name: 'greedy', runs: 30, seed: 100, duration: 60, bot: { name: 'Greedy' }, check: { 'outcomes.win.rate': { abs: 0.05 }, 'outcomes.win.duration.mean': { rel: 0.05 } } },
    ] }, null, 2));
    console.log('1. --update 生成基线');
    const f1 = await runProject(dir, true);
    console.log('2. 原样重跑');
    const f2 = await runProject(dir, false);
    console.log('3. 移动速度乘 0.8（玩法变了），应报警');
    await fs.writeFile(path.join(dir, 'scripts/game.ts'), GAME().replace('const v = e.get(Mover)!.speed;', 'const v = e.get(Mover)!.speed * 0.8;'));
    const f3 = await runProject(dir, false);
    const ok = f1 === 0 && f2 === 0 && f3 === 2;
    console.log((ok ? '✓' : '✕') + ' 自测：基线 ' + (f1 === 0 ? '通过' : '失败') + '，重跑 ' + (f2 === 0 ? '通过' : '失败') + '，改数值后报警 ' + f3 + ' 个用例（应为 2）');
    failures = ok ? 0 : 1;
  } else {
    const dirs = [...(values.project ?? []).map((p) => path.resolve(p))];
    if (values.templates) {
      for (const t of await fs.readdir(path.join(engine, 'templates'))) {
        const src = path.join(engine, 'templates', t);
        if (!(await fs.stat(path.join(src, 'tests/sim-regress.json')).then(() => true, () => false))) { console.log('- 模板 ' + t + '：没有 tests/sim-regress.json，跳过'); continue; }
        const dest = path.join(root, 'tpl-' + t + '-' + Date.now().toString(36));
        await fs.cp(src, dest, { recursive: true });
        dirs.push(dest);
        console.log('- 模板 ' + t + ' → ' + dest);
      }
    }
    if (!dirs.length) { console.log('没有要回归的项目（用 --templates、--project <dir> 或 --selftest）'); }
    for (const d of dirs) {
      console.log('项目 ' + d);
      failures += await runProject(d, !!values.update);
      // 模板的基线要写回模板目录
      if (values.update && values.templates && d.startsWith(root)) {
        const t = /tpl-(.+)-[a-z0-9]+$/.exec(path.basename(d))?.[1];
        if (t) await fs.copyFile(path.join(d, 'tests/sim-baseline.json'), path.join(engine, 'templates', t, 'tests/sim-baseline.json'));
      }
    }
  }
} finally {
  await client.close();
}
console.log(failures ? '回归失败：' + failures + ' 个用例' : '回归通过');
process.exit(failures ? 1 : 0);