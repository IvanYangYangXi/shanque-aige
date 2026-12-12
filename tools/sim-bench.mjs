// 无头模拟压力测试（给 M3“Bot 跑 100 局 ≤ 5 分钟”留余量）：N 个追击单位（互相推开）+ 40 个动态刚体 + 玩家 + 战斗脚本 + aige.fight Bot，
// 每局最长 120 秒，跑 N 局，报告吞吐。用法：node tools/sim-bench.mjs [--runs 100] [--units 60] [--root <项目父目录>]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { runs: { type: 'string', default: '100' }, units: { type: 'string', default: '60' }, root: { type: 'string' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-sim'));
const RUNS = Number(values.runs), UNITS = Number(values.units);

const SCRIPT = [
  "import { defineComponent, defineSystem, input, t, Transform, metrics, rng, time, events } from '@aige/sdk';",
  "export const Hero = defineComponent('Hero', { hp: t.number(300), speed: t.number(6), cd: t.number(0) });",
  "export const Chaser = defineComponent('Chaser', { hp: t.number(30), speed: t.number(2.5), hit: t.number(0) });",
  "export const Spawn = defineComponent('Spawn', { n: t.number(" + UNITS + "), done: t.bool(false) });",
  "defineSystem({ name: 'Spawn', phase: 'logic', query: [Spawn], update({ world, entities }) {",
  "  for (const e of entities) { const s = e.get(Spawn)!; if (s.done) continue; s.done = true;",
  "    for (let i = 0; i < s.n; i++) { const a = rng.range(0, Math.PI * 2), r = rng.range(8, 20);",
  "      world.spawn({ name: 'U' + i, tags: ['unit'], components: { Chaser: { hp: rng.int(20, 40), speed: rng.range(1.5, 3) }, Transform: { pos: [Math.cos(a) * r, 0.5, Math.sin(a) * r] } } }); } } } });",
  "defineSystem({ name: 'HeroMove', phase: 'logic', after: ['Spawn'], query: [Hero, Transform], update({ entities, dt }) {",
  "  const [x, y] = input.axis2('move');",
  "  for (const e of entities) { const h = e.get(Hero)!; const p = e.get(Transform)!.pos; p[0] += x * h.speed * dt; p[2] -= y * h.speed * dt; h.cd = Math.max(0, h.cd - dt); } } });",
  "defineSystem({ name: 'Combat', phase: 'logic', after: ['HeroMove'], query: [Chaser, Transform], update({ world, entities, dt }) {",
  "  const hero = world.find('Player'); if (!hero) return; const h = hero.get(Hero)!; const hp = hero.get(Transform)!.pos;",
  "  const attacking = input.pressed('attack') && h.cd <= 0; if (attacking) { h.cd = 0.25; metrics.count('ability.use', 1, 'strike'); }",
  "  for (const c of entities) { const ch = c.get(Chaser)!; const p = c.get(Transform)!.pos; const dx = hp[0] - p[0], dz = hp[2] - p[2]; const d = Math.hypot(dx, dz) || 1;",
  "    if (d > 0.9) { p[0] += dx / d * ch.speed * dt; p[2] += dz / d * ch.speed * dt; }",
  "    for (const o of entities) { if (o === c) continue; const q = o.get(Transform)!.pos; const ex = p[0] - q[0], ez = p[2] - q[2]; const e2 = ex * ex + ez * ez; if (e2 < 0.36 && e2 > 1e-6) { const k = (0.6 - Math.sqrt(e2)) * 0.5; p[0] += ex * k; p[2] += ez * k; } }",
  "    ch.hit = Math.max(0, ch.hit - dt);",
  "    if (d < 1 && ch.hit <= 0) { ch.hit = 1; h.hp -= 4; metrics.sum('combat.damage_taken', 4, 'contact'); }",
  "    if (attacking && d < 2.2) { const dmg = rng.int(8, 14); ch.hp -= dmg; metrics.sum('combat.damage_dealt', dmg, 'strike'); if (ch.hp <= 0) { c.destroy(); metrics.count('combat.defeated'); events.emit('combat.defeated', {}); } }",
  "  }",
  "  if (h.hp <= 0) metrics.finish('lose'); else if (time.frame > 2 && world.query([Chaser]).length === 0) metrics.finish('win');",
  "  metrics.set('hero.hp', h.hp);",
  "} });",
  '',
].join('\n');

const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-sim-bench', version: '0.1.0' });
await client.connect(transport);
const call = async (tool, args = {}) => JSON.parse((await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 900000 })).content.find((c) => c.type === 'text')?.text ?? '{}');
try {
  const created = await call('project_create', { name: 'sim-bench-' + Date.now().toString(36) });
  const dir = created.data.path;
  await fs.mkdir(path.join(dir, 'scripts'), { recursive: true });
  await fs.writeFile(path.join(dir, 'scripts/bench.ts'), SCRIPT);
  await call('project_open', { path: dir });
  const sc = await call('script_check', {});
  if (sc.data?.errors) throw new Error('脚本错误：' + JSON.stringify(sc.data.diagnostics));
  const ed = await call('scene_edit', { label: '压力测试', ops: [
    { op: 'create', name: 'Player', tags: ['player'], components: { Transform: { pos: [0, 0.5, 0] }, Hero: {}, RigidBody: { type: 'kinematic' }, Collider: { shape: 'capsule', size: [0.6, 1.8, 0.6] } } },
    { op: 'create', name: 'Spawn', components: { Transform: {}, Spawn: {} } },
    { op: 'create', name: 'Ground', components: { Transform: { pos: [0, -0.5, 0] }, Collider: { shape: 'box', size: [80, 1, 80] } } },
    ...Array.from({ length: 40 }, (_v, i) => ({ op: 'create', name: 'Crate' + i, components: { Transform: { pos: [((i % 8) - 4) * 4, 3 + Math.floor(i / 8), (Math.floor(i / 8) - 2) * 4] }, RigidBody: { type: 'dynamic' }, Collider: { shape: 'box', size: [0.8, 0.8, 0.8] } } })),
  ] });
  if (!ed.ok) throw new Error('scene_edit：' + JSON.stringify(ed.error));
  const t0 = Date.now();
  const r = await call('sim_run', { runs: RUNS, duration: 120, bot: { name: 'aige.fight', params: { target: { components: ['Chaser'] }, range: 2 } }, wait_ms: 600000 });
  const res = r.data?.job?.result;
  if (!res) throw new Error(JSON.stringify(r));
  const s = res.summary;
  console.log(JSON.stringify({ units: UNITS, runs: res.runs, wallMs: Date.now() - t0, perf: res.perf, outcomes: Object.fromEntries(Object.entries(s.outcomes).map(([k, v]) => [k, { count: v.count, durationMean: v.duration.mean }])), damageTaken: s.totals['combat.damage_taken']?.mean, defeated: s.totals['combat.defeated']?.mean, abilityUse: s.shares['ability.use'], scriptErrors: s.scriptErrors.length }, null, 1));
} finally { await client.close(); }
