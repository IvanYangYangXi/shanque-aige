// 安装版冒烟测试：用安装目录里的 aige.cmd（AIGE.exe 自带 Node）启动真实的 MCP（stdio），
// 从 roguelike-hades、tower-defense 模板新建项目 → script_check 0 错误（含 TS7 类型检查）→ navmesh_bake → sim_run 5 局，
// 并确认用的是安装目录里的引擎（Worker、玩法模块、SDK 类型声明、esbuild / oxc-parser / typescript 都来自安装目录）。
// 用法：node tools/smoke-installed.mjs --exe <安装目录>/AIGE.exe [--root <项目父目录>] [--direct]
//   --direct：不经过 aige.cmd，直接 AIGE.exe + ELECTRON_RUN_AS_NODE=1 运行 resources/engine/packages/cli/dist/aige.mjs
//   也可以用 --node <node.exe> --cli <aige.mjs> 测试未打包的 stage/engine 目录
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { exe: { type: 'string' }, root: { type: 'string' }, direct: { type: 'boolean' }, node: { type: 'string' }, cli: { type: 'string' }, runs: { type: 'string', default: '5' } } });
if (!values.exe && !values.cli) { console.log('用法见文件头注释'); process.exit(1); }
const RUNS = Number(values.runs);
const exe = values.exe ? path.resolve(values.exe) : null;
const cli = values.cli ? path.resolve(values.cli) : path.join(path.dirname(exe), 'resources', 'engine', 'packages', 'cli', 'dist', 'aige.mjs');
const installEngine = path.resolve(path.dirname(cli), '..', '..', '..');
const root = path.resolve(values.root ?? path.join(engine, '..', 'wt', 'projects-package'));
const tag = Date.now().toString(36);
const projects = path.join(root, 'smoke-' + tag);
await fs.mkdir(projects, { recursive: true });
let failures = 0, passed = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passed++; else failures++; };
const t0 = Date.now();

const env = { ...process.env, AIGE_USER_DIR: path.join(projects, '_home'), AIGE_LOG_DIR: path.join(projects, '_home', 'logs'), AIGE_PROJECTS_ROOT: projects };
delete env.AIGE_HOME; // 必须用安装目录里的引擎
let command, args;
if (values.cli) { command = values.node ? path.resolve(values.node) : process.execPath; args = [cli]; }
else if (values.direct) { command = exe; args = [cli]; env.ELECTRON_RUN_AS_NODE = '1'; }
else { command = process.env.ComSpec ?? 'cmd.exe'; args = ['/d', '/c', path.join(path.dirname(exe), 'resources', 'bin', 'aige.cmd')]; }
console.log('MCP 命令：' + command + ' ' + args.join(' ') + ' mcp --projects-root ' + projects);
const transport = new StdioClientTransport({ command, args: [...args, 'mcp', '--projects-root', projects], env, stderr: 'pipe' });
let stderr = '';
transport.stderr?.on('data', (d) => { stderr += d.toString(); });
const client = new Client({ name: 'aige-smoke-installed', version: '0.1.0' });
await client.connect(transport);
const call = async (name, a = {}) => {
  const r = await client.callTool({ name, arguments: a }, undefined, { timeout: 900000 });
  const text = r.content.find((c) => c.type === 'text')?.text ?? '{}';
  try { return JSON.parse(text); } catch { return { ok: false, error: text }; }
};
const waitJob = async (r) => {
  let job = r.data?.job;
  while (job?.status === 'running' || job?.status === 'queued') { const j = await call('job_status', { job_id: job.id, wait_ms: 60000 }); job = j.data?.job ?? j.data; }
  return job;
};
const tools = (await client.listTools()).tools.map((t) => t.name);
check(tools.length > 20 && ['project_create', 'script_check', 'navmesh_bake', 'sim_run'].every((t) => tools.includes(t)), 'MCP 连上安装版，工具 ' + tools.length + ' 个');

const cases = [
  { template: 'roguelike-hades', modules: 10, nav: ['scenes/dungeon.scene.json', 'scenes/wilds/scene.json'], sim: { scene: 'scenes/dungeon.scene.json', duration: 300, bot: { name: 'rogue' } } },
  // 塔防走建造网格寻路，场景里没有导航用的可行走表面：navmesh_bake 应该干净地返回 VALIDATION_FAILED
  { template: 'tower-defense', modules: 10, nav: [], navNone: 'scenes/main.scene.json', sim: { scene: 'scenes/main.scene.json', duration: 1200, bot: { name: 'td' } } },
];
const shutdownCores = [];
for (const c of cases) {
  console.log('== ' + c.template);
  const name = c.template + '-' + tag;
  const created = await call('project_create', { name, template: c.template });
  check(created.ok, 'project_create(template=' + c.template + ')' + (created.ok ? '：' + created.data.path : '：' + JSON.stringify(created.error)));
  if (!created.ok) continue;
  const dir = created.data.path;
  shutdownCores.push(dir);
  const pj = JSON.parse(await fs.readFile(path.join(dir, 'project.json'), 'utf8'));
  check(Object.keys(pj.modules ?? {}).length >= c.modules, 'project.json 引用 ' + Object.keys(pj.modules ?? {}).length + ' 个玩法模块');
  const t1 = Date.now();
  const sc = await call('script_check', {});
  const { diagnostics, ...rest } = sc.data ?? {};
  check(sc.ok && sc.data.errors === 0, 'script_check 0 错误（warnings ' + sc.data?.warnings + '，' + (Date.now() - t1) + 'ms）' + (sc.ok ? '' : JSON.stringify(sc.error)) + (sc.data?.errors ? JSON.stringify(diagnostics.slice(0, 3)) : ''));
  check(sc.ok && sc.data.components.length > 5 && sc.data.systems.length > 3, '模块的组件 ' + sc.data?.components?.length + ' 个、系统 ' + sc.data?.systems?.length + ' 个进了注册表（esbuild 打包模块成功）');
  check(sc.ok && !rest.typecheckNote, 'TS7 类型检查跑过（安装目录的 node_modules/typescript）' + (rest.typecheckNote ? '：' + rest.typecheckNote : ''));
  const base = JSON.parse(await fs.readFile(path.join(dir, '.aige', 'tsconfig.base.json'), 'utf8').catch(() => '{}'));
  const sdk = base.compilerOptions?.paths?.['@aige/sdk']?.[0] ?? '';
  const inInstall = (p) => path.resolve(p).toLowerCase().startsWith(installEngine.toLowerCase());
  check(sdk && inInstall(sdk) && await fs.stat(sdk).then(() => true, () => false), '@aige/sdk 类型声明指向安装目录且文件存在：' + sdk);
  const modPaths = Object.entries(base.compilerOptions?.paths ?? {}).filter(([k]) => k.startsWith('@aige/mod-')).map(([, v]) => v[0]);
  check(modPaths.length >= c.modules && modPaths.every(inInstall), '玩法模块从安装目录的 modules/ 解析（' + modPaths.length + ' 个）');
  for (const scene of c.nav) {
    const t2 = Date.now();
    const nb = await call('navmesh_bake', { scene, wait: true });
    const job = await waitJob(nb);
    const res = job?.result;
    check(nb.ok && job?.status === 'done' && res?.stats?.polygons > 0, 'navmesh_bake ' + scene + '：' + res?.stats?.tiles + ' Tile、' + res?.stats?.polygons + ' 多边形，' + (Date.now() - t2) + 'ms' + (nb.ok ? '' : '：' + JSON.stringify(nb.error)) + (job?.status !== 'done' ? '：' + JSON.stringify(job).slice(0, 300) : ''));
    check(res?.worker === true, '导航烘焙在 Worker（nav-worker.mjs）里运行：worker=' + res?.worker);
  }
  if (c.navNone) {
    const nb = await call('navmesh_bake', { scene: c.navNone, wait: true });
    const job = await waitJob(nb);
    check(job?.status === 'failed' && job.error?.code === 'VALIDATION_FAILED', 'navmesh_bake ' + c.navNone + '：塔防场景没有可行走表面，按预期返回 ' + job?.error?.code + '（' + job?.error?.message + '）');
  }
  const t3 = Date.now();
  const sim = await call('sim_run', { ...c.sim, runs: RUNS, seed: 1, wait_ms: 600000 });
  const sjob = await waitJob(sim);
  const sum = sjob?.result?.summary, perf = sjob?.result?.perf;
  check(sim.ok && sjob?.status === 'done' && sum?.runs === RUNS, 'sim_run ' + RUNS + ' 局完成（' + ((Date.now() - t3) / 1000).toFixed(1) + ' 秒）：' + JSON.stringify(Object.fromEntries(Object.entries(sum?.outcomes ?? {}).map(([k, v]) => [k, v.count]))) + (sim.ok ? '' : '：' + JSON.stringify(sim.error)) + (sjob?.status !== 'done' ? '：' + JSON.stringify(sjob).slice(0, 300) : ''));
  check(!sum?.outcomes?.error, '没有出错的对局');
  check((sum?.scriptErrors?.length ?? 0) === 0, '模拟中没有脚本报错' + (sum?.scriptErrors?.length ? '：' + JSON.stringify(sum.scriptErrors[0]).slice(0, 200) : ''));
  check(perf?.inWorker === true, '模拟在 Worker（sim-worker.mjs）里运行：workers ' + perf?.workers + '、inWorker ' + perf?.inWorker);
}

await client.close();
// 关掉这次测试拉起的 Core（否则卸载时 AIGE.exe 仍在运行）
for (const dir of shutdownCores) {
  const s = JSON.parse(await fs.readFile(path.join(dir, '.aige', 'session.json'), 'utf8').catch(() => '{}'));
  if (!s.port) continue;
  const ws = new WebSocket('ws://127.0.0.1:' + s.port + '/ws?role=tool&token=' + s.token);
  await new Promise((r) => { ws.onopen = () => { ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'core.shutdown', params: {} })); setTimeout(r, 500); }; ws.onerror = r; });
}
if (failures && stderr) console.log('MCP stderr（末尾）：\n' + stderr.slice(-2000));
console.log('\n' + (failures ? '失败 ' + failures + ' 项，' : '全部通过，') + '通过 ' + passed + ' 项，用时 ' + Math.round((Date.now() - t0) / 1000) + ' 秒');
process.exit(failures ? 1 : 0);