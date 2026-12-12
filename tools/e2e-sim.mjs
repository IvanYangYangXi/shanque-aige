// 无头模拟和性能分析自测（docs/04 第 11 节、docs/07 第 10 节）：真实 MCP（stdio）。
// 空白项目 + 收集玩法脚本 + Bot → sim_run 100 局 → 指标汇总；倍速 ≥ 20 倍实时；确定性；错误路径；perf_profile T0/T1/T3。
// 用法：node tools/e2e-sim.mjs [--root <项目父目录>] [--runs 100] [--no-perf] [--playwright <playwright-core 目录>]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' }, name: { type: 'string' }, runs: { type: 'string', default: '100' }, 'no-perf': { type: 'boolean' }, playwright: { type: 'string' }, channel: { type: 'string', default: 'msedge' }, headed: { type: 'boolean' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-sim'));
const name = values.name ?? 'sim-verify-' + Date.now().toString(36);
const RUNS = Number(values.runs);
let failures = 0, passed = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passed++; else failures++; return cond; };

export const GAME = (bug = false) => [
  "import { defineComponent, defineSystem, defineBot, input, t, Transform, events, metrics, rng, time } from '@aige/sdk';",
  '',
  "export const Mover = defineComponent('Mover', { speed: t.number(5) });",
  "export const Coin = defineComponent('Coin', { value: t.number(1) });",
  "export const Spawner = defineComponent('Spawner', { count: t.number(8), radius: t.number(8), done: t.bool(false) });",
  '',
  'defineSystem({',
  "  name: 'Spawn', phase: 'logic', query: [Spawner],",
  '  update({ world, entities }) {',
  '    for (const e of entities) {',
  '      const s = e.get(Spawner)!;',
  '      if (s.done) continue;',
  '      s.done = true;',
  '      for (let i = 0; i < s.count; i++) {',
  "        world.spawn({ name: 'Coin_' + i, components: { Coin: { value: rng.int(1, 3) }, Transform: { pos: [rng.range(-s.radius, s.radius), 0.5, rng.range(-s.radius, s.radius)] } } });",
  '      }',
  '    }',
  '  },',
  '});',
  '',
  'defineSystem({',
  "  name: 'Move', phase: 'logic', after: ['Spawn'], query: [Mover, Transform],",
  '  update({ entities, dt }) {',
  "    const [x, y] = input.axis2('move');",
  '    for (const e of entities) { const p = e.get(Transform)!.pos; const v = e.get(Mover)!.speed; p[0] += x * v * dt; p[2] -= y * v * dt; }',
  "    if (input.pressed('dash')) metrics.count('player.action', 1, 'dash');",
  '  },',
  '});',
  '',
  'defineSystem({',
  "  name: 'Pickup', phase: 'logic', after: ['Move'], query: [Coin, Transform],",
  '  update({ world, entities }) {',
  "    const player = world.find('Player');",
  bug ? "    const hero = world.find('Hero')!.get(Transform)!;" : '',
  '    if (!player) return;',
  '    const pp = player.get(Transform)!.pos;',
  '    for (const c of entities) {',
  '      const cp = c.get(Transform)!.pos;',
  '      if (Math.hypot(cp[0] - pp[0], cp[2] - pp[2]) < 0.6) {',
  '        const v = c.get(Coin)!.value;',
  "        events.emit('pickup.collected', { value: v, kind: v >= 2 ? 'big' : 'small' });",
  "        metrics.count('pickup.count', 1, v >= 2 ? 'big' : 'small');",
  "        metrics.sum('pickup.value', v);",
  "        metrics.observe('pickup.time', time.elapsed);",
  '        c.destroy();',
  '      }',
  '    }',
  "    if (time.frame > 2 && world.query([Coin]).length === 0) metrics.finish('win');",
  '  },',
  '});',
  '',
  'defineBot({',
  "  name: 'Greedy',",
  "  description: '总是走向价值最高的收集物（同价值取最近），远时冲刺',",
  '  think(bot) {',
  "    const all = bot.all({ components: ['Coin'] });",
  '    if (!all.length) return;',
  "    const best = all[bot.choose(all, (e, i) => (e.get(Coin)?.value ?? 0) * 100 - i)]!;",
  '    bot.moveTo(best, { tolerance: 0.1 });',
  "    if (bot.distanceTo(best) > 6) bot.press('dash');",
  '  },',
  '});',
  '',
].join('\n');

await fs.mkdir(root, { recursive: true });
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-sim', version: '0.1.0' });
await client.connect(transport);
const call = async (tool, args = {}) => {
  const r = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 600000 });
  const body = JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
  body.images = r.content.filter((c) => c.type === 'image');
  return body;
};
const tools = (await client.listTools()).tools.map((t) => t.name);
console.log('MCP 工具（' + tools.length + '）');
check(tools.includes('sim_run') && tools.includes('job_status'), 'sim_run、job_status 已注册');

const report = { at: new Date().toISOString(), runs: RUNS };
let dir = '';
let browser = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function openPage(url, backend) {
  if (!browser) {
    const pwCandidates = [values.playwright, 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core', (() => { try { return path.join(execSync('npm root -g').toString().trim(), 'playwright/node_modules/playwright-core'); } catch { return null; } })()].filter(Boolean);
    let chromium = null;
    for (const p of pwCandidates) { try { chromium = createRequire(import.meta.url)(p).chromium; break; } catch { /* 下一个 */ } }
    if (!chromium) throw new Error('找不到 playwright-core，用 --playwright 指定目录');
    browser = await chromium.launch({ channel: values.channel, headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'] });
  }
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.errors = [];
  page.on('pageerror', (err) => page.errors.push(String(err)));
  await page.goto(url + (backend === 'webgl2' ? '&backend=webgl2' : ''));
  let editors = 0;
  for (let i = 0; i < 80 && !editors; i++) { await sleep(250); editors = (await call('project_status')).data?.editors ?? 0; }
  return { page, editors };
}
try {
  console.log('1. 新建空白项目、写收集玩法脚本');
  const created = await call('project_create', { name, displayName: '无头模拟自测' });
  if (!check(created.ok, 'project_create：' + (created.data?.path ?? JSON.stringify(created.error)))) throw new Error('stop');
  dir = created.data.path;
  const opened = await call('project_open', { path: dir });
  check(opened.ok, 'project_open');
  await fs.mkdir(path.join(dir, 'scripts'), { recursive: true });
  await fs.writeFile(path.join(dir, 'scripts/game.ts'), GAME());
  const sc = await call('script_check', {});
  check(sc.ok && sc.data.errors === 0 && sc.data.systems.length === 3, 'script_check：errors = 0，3 个系统' + (sc.ok ? '' : JSON.stringify(sc.error)));

  console.log('2. scene_edit：Player、Spawner、地面');
  const edit = await call('scene_edit', { label: '收集玩法', ops: [
    { op: 'create', name: 'Player', tags: ['player'], components: { Transform: { pos: [0, 0.5, 0] }, Primitive: { shape: 'capsule', size: [0.6, 1, 0.6], color: '#4a90e2' }, Mover: {} } },
    { op: 'create', name: 'Spawner', components: { Transform: { pos: [0, 0, 0] }, Spawner: { count: 8, radius: 8 } } },
    { op: 'create', name: 'Ground', components: { Transform: { pos: [0, -0.05, 0] }, Primitive: { shape: 'box', size: [20, 0.1, 20], color: '#777777' }, Collider: { shape: 'auto' } } },
  ] });
  check(edit.ok, 'scene_edit 成功' + (edit.ok ? '' : JSON.stringify(edit.error)));

  console.log('3. sim_run action=bots');
  const bots = await call('sim_run', { action: 'bots' });
  const builtin = bots.data?.builtin?.map((b) => b.name) ?? [];
  check(['aige.idle', 'aige.wander', 'aige.seek', 'aige.fight'].every((n) => builtin.includes(n)), '内置 Bot：' + builtin.join('、'));
  check(bots.data?.project?.[0]?.name === 'Greedy' && bots.data.project[0].file === 'scripts/game.ts', '项目 Bot Greedy（scripts/game.ts:' + bots.data?.project?.[0]?.line + '）');

  console.log('4. sim_run ' + RUNS + ' 局（aige.seek，事件派生指标）');
  const t0 = Date.now();
  const run = await call('sim_run', { runs: RUNS, seed: 1, duration: 60, bot: { name: 'aige.seek', params: { target: { components: ['Coin'] }, tolerance: 0.1 } }, metrics: [{ name: 'ev.pickups', event: 'pickup.collected', by: 'kind' }, { name: 'ev.value', event: 'pickup.collected', kind: 'observe', field: 'value' }], wait_ms: 300000 });
  const wall = Date.now() - t0;
  const job = run.data?.job;
  check(run.ok && job?.status === 'done', 'job 完成：' + job?.id + '（' + (job?.status ?? JSON.stringify(run.error)) + '），总耗时 ' + wall + 'ms');
  const res = job?.result;
  const s = res?.summary;
  check(res?.runs === RUNS, '局数 = ' + res?.runs);
  check(s?.outcomes?.win?.count === RUNS, '结局 win = ' + s?.outcomes?.win?.count + ' / ' + RUNS);
  check(s?.totals?.['pickup.count']?.mean === 8 && s?.totals?.['ev.pickups']?.mean === 8, '每局拾取 8 个（脚本指标和事件指标一致）');
  const share = s?.shares?.['pickup.count'] ?? {};
  check(Math.abs(Object.values(share).reduce((a, x) => a + x.share, 0) - 1) < 0.01 && share.big && share.small, '细分占比：big ' + share.big?.share + '、small ' + share.small?.share);
  check(s?.samples?.['ev.value']?.histogram?.counts?.length > 0, '样本分布：ev.value 均值 ' + s?.samples?.['ev.value']?.mean);
  check(s?.outcomes?.win?.duration?.p50 > 0, '通关时间：均值 ' + s?.outcomes?.win?.duration?.mean + ' 秒，P50 ' + s?.outcomes?.win?.duration?.p50 + '，P90 ' + s?.outcomes?.win?.duration?.p90);
  check(res?.perf?.inWorker === true && res?.perf?.workers >= 1, 'Worker 池：' + res?.perf?.workers + ' 个 Worker');
  check(s?.speed?.min >= 20, '单局倍速 ≥ 20 倍实时：最低 ' + s?.speed?.min + '，中位 ' + s?.speed?.p50 + '（每局准备 P50 ' + s?.setupMs?.p50 + 'ms）');
  check(res?.perf?.throughput >= 20, '整体吞吐：' + res?.perf?.throughput + ' 倍实时（' + res?.perf?.gameSeconds + ' 游戏秒 / ' + res?.perf?.wallMs + 'ms）');
  const full = JSON.parse(await fs.readFile(path.join(dir, res.report), 'utf8'));
  check(full.runs.length === RUNS && full.runs[0].samples?.['pickup.time']?.length === 8, '完整结果写进 ' + res.report);
  report.batch = { wallMs: wall, perf: res?.perf, winDuration: s?.outcomes?.win?.duration, speed: s?.speed };

  console.log('5. 确定性：同种子两次结果完全相同');
  const a = await call('sim_run', { seeds: [7, 7, 8], duration: 60, bot: { name: 'Greedy' }, wait_ms: 120000 });
  const ar = JSON.parse(await fs.readFile(path.join(dir, a.data.job.result.report), 'utf8')).runs;
  const strip = (r) => JSON.stringify({ ...r, wallMs: 0, setupMs: 0, speed: 0 });
  check(strip(ar[0]) === strip(ar[1]), '同一批里种子 7 两局完全相同（Greedy Bot，duration ' + ar[0].duration.toFixed(3) + '）');
  check(strip(ar[0]) !== strip(ar[2]), '种子 8 结果不同');
  const b = await call('sim_run', { seeds: [7], duration: 60, bot: { name: 'Greedy' }, workers: 1, wait_ms: 60000 });
  const br = JSON.parse(await fs.readFile(path.join(dir, b.data.job.result.report), 'utf8')).runs;
  check(strip(br[0]) === strip(ar[0]), '另一次 sim_run（不同 Worker）种子 7 结果仍相同');
  check((ar[0].botActions.dash ?? 0) === (ar[0].totals['player.action'] ?? 0) && (ar[0].botActions.dash ?? 0) > 0, 'Bot 通过动作层操作：press dash ' + ar[0].botActions.dash + ' 次 = 游戏统计的 dash 次数');

  console.log('6. 超时和错误路径');
  const idle = await call('sim_run', { runs: 3, duration: 5, bot: { name: 'aige.idle' }, wait_ms: 60000 });
  check(idle.data?.job?.result?.summary?.outcomes?.timeout?.count === 3, 'idle Bot：3 局都是 timeout');
  check((idle.hints?.next ?? []).some((h) => h.includes('timeout')), 'hints 提示检查结束条件');
  const badBot = await call('sim_run', { runs: 1, bot: { name: 'Nope' } });
  check(!badBot.ok && badBot.error.code === 'VALIDATION_FAILED' && /aige\.seek/.test(JSON.stringify(badBot.error.details)), 'Bot 不存在 → VALIDATION_FAILED，列出可用 Bot');
  const badMetric = await call('sim_run', { runs: 1, metrics: [{ name: 'x', event: 'y', kind: 'sum' }] });
  check(!badMetric.ok && badMetric.error.code === 'VALIDATION_FAILED', 'sum 指标缺 field → VALIDATION_FAILED');
  await fs.writeFile(path.join(dir, 'scripts/game.ts'), GAME(true));
  const err = await call('sim_run', { runs: 4, duration: 3, bot: { name: 'aige.seek', params: { target: { components: ['Coin'] } } }, wait_ms: 60000 });
  const se = err.data?.job?.result?.summary?.scriptErrors?.[0];
  check(se?.file === 'scripts/game.ts' && se.line > 0 && se.system === 'Pickup' && se.runs === 4, '脚本运行时错误映射到 ' + se?.file + ':' + se?.line + '（系统 ' + se?.system + '，' + se?.runs + ' 局）');
  check((err.hints?.next ?? [])[0]?.includes('scripts/game.ts:'), 'hints 提示先修复脚本');
  await fs.writeFile(path.join(dir, 'scripts/game.ts'), GAME());
  await fs.writeFile(path.join(dir, 'scripts/broken.ts'), "import { defineSystem } from '@aige/sdk';\ndefineSystem({ name: 'X', phase: 'logic', update() { Math.random(); } });\n");
  const blocked = await call('sim_run', { runs: 1 });
  check(!blocked.ok && blocked.error.code === 'SCRIPT_ERROR', '脚本有 lint 错误 → SCRIPT_ERROR');
  await fs.rm(path.join(dir, 'scripts/broken.ts'));

  console.log('7. job_status 和取消');
  const long = await call('sim_run', { runs: 200, duration: 600, bot: { name: 'aige.idle' } });
  const jid = long.data?.job?.id;
  check(long.ok && long.data.job.status === 'running', '不等待时立即返回 job ' + jid);
  const busy = await call('sim_run', { runs: 1 });
  check(!busy.ok && busy.error.code === 'BUSY', '同时只能跑一个 sim_run（BUSY）');
  await new Promise((r) => setTimeout(r, 1500));
  const st = await call('job_status', { job_id: jid });
  check(st.data?.job?.progress >= 0 && st.data.job.status === 'running', 'job_status：进度 ' + st.data?.job?.progress + '%，' + st.data?.job?.message);
  const cancel = await call('job_status', { job_id: jid, cancel: true });
  const after = await call('job_status', { job_id: jid, wait_ms: 20000 });
  check(cancel.ok && after.data?.job?.status === 'cancelled', '取消后状态 cancelled');

  if (!values['no-perf']) {
    console.log('8. perf_profile');
    const noEd = await call('perf_profile', { tiers: ['T3'], seconds: 1 });
    check(!noEd.ok && noEd.error.code === 'EDITOR_UNAVAILABLE', '没有编辑器页面 → EDITOR_UNAVAILABLE');
    const bad = await call('perf_profile', { seconds: 999, camera: { points: [[0, 0, 0]] } });
    check(!bad.ok && bad.error.code === 'VALIDATION_FAILED' && bad.error.details?.length === 2, '采样秒数超范围、相机路径少于 2 点 → VALIDATION_FAILED');
    const { page, editors } = await openPage(opened.data.url);
    check(editors > 0, '编辑器页面已连接（WebGPU）');
    const t1 = Date.now();
    const pr = await call('perf_profile', { tiers: ['T0', 'T1', 'T3'], seconds: 3, warmup: 1, bot: { name: 'Greedy' }, wait_ms: 180000 });
    const pj = pr.data?.job;
    check(pr.ok && pj?.status === 'done', 'perf_profile（Bot Greedy 驱动）完成：' + (pj?.status ?? JSON.stringify(pr.error)) + '，' + (Date.now() - t1) + 'ms' + (pj?.error ? ' ' + JSON.stringify(pj.error) : ''));
    const tb = pj?.result?.table ?? [];
    check(tb.map((t) => t.tier).join(',') === 'T0,T1,T3', '三个档位都有结果：' + tb.map((t) => t.tier).join('、'));
    for (const t of tb) check(t.fps > 0 && t.drawCalls > 0 && t.triangles > 0 && t.budgetP99Ms > 0, t.tier + '（' + t.backend + '）：' + t.fps + ' fps，平均 ' + t.avgMs + 'ms，P99 ' + t.p99Ms + 'ms（预算 ' + t.budgetP99Ms + '），DC ' + t.drawCalls + '，三角形 ' + t.triangles + '，贴图 ' + t.textureMB + 'MB，' + (t.pass ? '在预算内' : '超预算：' + t.over.join('；')));
    const tiersRes = pj?.result?.tiers ?? [];
    check(tiersRes.every((t) => t.byEntity?.length > 0 && t.byMaterial?.length > 0), '每个档位都有按实体、材质的归因（第一名：' + tiersRes[0]?.byEntity?.[0]?.name + '）');
    check(tiersRes.every((t) => t.frameTime.samples >= 30), '每个档位采样帧数 ≥ 30（' + tiersRes.map((t) => t.frameTime.samples).join('/') + '）');
    check((pj?.result?.warnings ?? []).some((w) => w.includes('WebGL2')), 'WebGPU 页面上测 T0/T1 时提示以 WebGL2 为准');
    check(await fs.stat(path.join(dir, pj?.result?.report ?? 'x')).then(() => true, () => false), '报告写进 ' + pj?.result?.report);
    const st2 = await call('project_status');
    check(!st2.data?.running, '结束后自动 run_stop');
    report.perf = { webgpu: tb };
    const cam = await call('perf_profile', { tiers: ['T3'], seconds: 2, warmup: 0.5, camera: { points: [[0, 8, 10], [10, 8, 10], [10, 8, -10]] }, wait_ms: 60000 });
    check(cam.ok && cam.data.job.status === 'done' && cam.data.job.result.drive === 'camera', '相机路径驱动（T3）完成：P99 ' + cam.data?.job?.result?.table?.[0]?.p99Ms + 'ms');
    check(page.errors.length === 0, '页面 0 报错' + (page.errors.length ? '：' + page.errors.slice(0, 2).join(' | ') : ''));
    await page.close();
    await sleep(800);
    const gl = await openPage(opened.data.url, 'webgl2');
    check(gl.editors > 0, '编辑器页面已连接（WebGL2）');
    const pg = await call('perf_profile', { tiers: ['T0', 'T1'], seconds: 3, warmup: 1, bot: { name: 'aige.wander' }, wait_ms: 120000 });
    const gt = pg.data?.job?.result?.table ?? [];
    check(pg.ok && gt.length === 2 && gt.every((t) => t.backend === 'WebGL2'), 'WebGL2：' + gt.map((t) => t.tier + ' ' + t.fps + ' fps，P99 ' + t.p99Ms + 'ms，DC ' + t.drawCalls).join('；'));
    check(!(pg.data?.job?.result?.warnings ?? []).some((w) => w.includes('WebGL2 为准')), 'WebGL2 页面上没有后端提示');
    report.perf.webgl2 = gt;
    await gl.page.close();

    console.log('9. perf_profile mode=browser（独立运行时播放器）');
    const pb = await call('perf_profile', { mode: 'browser', tiers: ['T3'], seconds: 2, warmup: 0.5, bot: { name: 'aige.seek', params: { target: { components: ['Coin'] } } } });
    let url = null, players = [];
    for (let i = 0; i < 50 && !url; i++) { await sleep(200); const js = await call('job_status', { job_id: pb.data?.job?.id }); url = /请打开 (\S+)/.exec(js.data?.job?.message ?? '')?.[1] ?? null; }
    check(!!url, 'job 进度里给出播放器地址');
    if (url) {
      const pl = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      pl.errors = [];
      pl.on('pageerror', (err) => pl.errors.push(String(err)));
      await pl.goto(url);
      players.push(pl);
    }
    const pbr = await call('job_status', { job_id: pb.data?.job?.id, wait_ms: 60000 });
    const pt = pbr.data?.job?.result?.table?.[0];
    check(pbr.data?.job?.status === 'done' && pt?.fps > 0 && pt?.drawCalls > 0, '播放器里 T3：' + pt?.fps + ' fps，P99 ' + pt?.p99Ms + 'ms，DC ' + pt?.drawCalls + (pbr.data?.job?.error ? ' ' + JSON.stringify(pbr.data.job.error) : ''));
    check(players.every((x) => x.errors.length === 0), '播放器页面 0 报错');
    for (const x of players) await x.close().catch(() => {});
  }
} catch (e) {
  if (e.message !== 'stop') { console.error(e); failures++; }
} finally {
  if (dir) { await fs.mkdir(path.join(dir, '.aige'), { recursive: true }); await fs.writeFile(path.join(dir, '.aige/e2e-sim.json'), JSON.stringify(report, null, 2)); }
  await browser?.close();
  await client.close();
}
console.log((failures ? '失败 ' + failures + ' 项，' : '全部通过，') + '通过 ' + passed + ' 项');
process.exit(failures ? 1 : 0);