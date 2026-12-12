// 脚本闭环自测（docs/04 第 13.9.1 节的 15 步）：真实 MCP（stdio）+ Playwright 打开编辑器页面（本机 Edge）。
// 用法：node tools/e2e-scripts.mjs --root <项目父目录> [--name m2-script-verify] [--playwright <playwright-core 目录>] [--channel msedge]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' }, name: { type: 'string' }, playwright: { type: 'string' }, channel: { type: 'string', default: 'msedge' }, headed: { type: 'boolean' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-scripts'));
const name = values.name ?? 'm2-script-verify-' + Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0, passed = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passed++; else failures++; return cond; };

const pwCandidates = [values.playwright, 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core', (() => { try { return path.join(execSync('npm root -g').toString().trim(), 'playwright/node_modules/playwright-core'); } catch { return null; } })()].filter(Boolean);
let chromium = null;
for (const p of pwCandidates) { try { chromium = createRequire(import.meta.url)(p).chromium; break; } catch { /* 下一个 */ } }
if (!chromium) { console.error('找不到 playwright-core，用 --playwright 指定目录'); process.exit(2); }

await fs.mkdir(root, { recursive: true });
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-scripts', version: '0.1.0' });
await client.connect(transport);
const call = async (tool, args = {}) => {
  const r = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 300000 });
  const body = JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
  body.images = r.content.filter((c) => c.type === 'image');
  return body;
};
const tools = (await client.listTools()).tools.map((t) => t.name);
console.log('MCP 工具（' + tools.length + '）');
check(['script_check', 'run_input', 'run_eval'].every((t) => tools.includes(t)), '新增工具 script_check、run_input、run_eval 已注册');

// ---------------- 用到的脚本 ----------------
const PLAYER = (v) => [
  "import { defineComponent, defineSystem, input, t, Transform, debug } from '@aige/sdk';",
  '',
  "export const PlayerMove = defineComponent('PlayerMove', { speed: t.number(4, { min: 0, label: '速度' }) });",
  v >= 3 ? "export const Score = defineComponent('Score', { value: t.number(0), combo: t.number(0) });" : "export const Score = defineComponent('Score', { value: t.number(0) });",
  '',
  'defineSystem({',
  "  name: 'PlayerMove',",
  "  phase: 'logic',",
  '  query: [PlayerMove, Transform],',
  '  update({ entities, dt }) {',
  "    const [x, y] = input.axis2('move');",
  '    for (const e of entities) {',
  '      const tr = e.get(Transform)!;',
  v >= 3 ? '      const speed = e.get(PlayerMove)!.speed * 2;' : '      const speed = e.get(PlayerMove)!.speed;',
  '      tr.pos[0] += x * speed * dt;',
  '      tr.pos[2] -= y * speed * dt;',
  "      debug.watch('player', [Math.round(tr.pos[0] * 100) / 100, Math.round(tr.pos[2] * 100) / 100]);",
  '    }',
  '  },',
  '});',
  '',
].join('\n');
const PICKUP = (v) => [
  ...(v === 1 ? ["import * as THREE from 'three';"] : []),
  "import { defineComponent, defineSystem, events, t, Transform, debug } from '@aige/sdk';",
  "import { Score } from './player';",
  '',
  "export const Coin = defineComponent('Coin', { value: t.number(1), radius: t.number(0.8) });",
  '',
  'defineSystem({',
  "  name: 'Pickup',",
  "  phase: 'logic',",
  "  after: ['PlayerMove'],",
  '  query: [Coin, Transform],',
  '  update({ world, entities }) {',
  "    const player = world.find(" + (v >= 3 ? "'Player'" : "'Hero'") + ');',
  '    const pp = player!.get(Transform)!.pos;',
  '    for (const c of entities) {',
  '      const cp = c.get(Transform)!.pos;',
  '      const coin = c.get(Coin)!;',
  v === 1 ? '      const d = new THREE.Vector3(pp[0], 0, pp[2]).distanceTo(new THREE.Vector3(cp[0], 0, cp[2]));' : '      const d = Math.hypot(pp[0] - cp[0], pp[2] - cp[2]);',
  '      if (d < coin.radius) {',
  '        const score = player!.get(Score)!;',
  '        score.value += coin.value;',
  "        events.emit('pickup.collected', { coin: c.name, score: score.value });",
  "        debug.watch('score', score.value);",
  ...(v >= 3 ? ["        debug.line(pp, cp, '#00ffff', 2);"] : []),
  '        world.destroy(c);',
  '      }',
  '    }',
  '  },',
  '});',
  '',
].join('\n');
const errLineOf = (src) => src.split('\n').findIndex((l) => l.includes('player!.get(Transform)')) + 1;

let browser = null;
try {
  // 1
  console.log('1. project_create、project_open，打开编辑器页面');
  const created = await call('project_create', { name, displayName: '脚本闭环自测' });
  if (!check(created.ok, 'project_create：' + (created.data?.path ?? JSON.stringify(created.error)))) throw new Error('stop');
  const dir = created.data.path;
  const opened = await call('project_open', { path: dir });
  check(opened.ok, 'project_open');
  for (const f of ['settings/input.json', 'tsconfig.json', 'scripts/.gitkeep']) check(await fs.stat(path.join(dir, f)).then(() => true, () => false), '模板自带 ' + f);
  browser = await chromium.launch({ channel: values.channel, headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.goto(opened.data.url);
  let editors = 0;
  for (let i = 0; i < 60 && !editors; i++) { await sleep(250); editors = (await call('project_status')).data?.editors ?? 0; }
  check(editors > 0, '编辑器页面已连接');

  // 2、3
  console.log('2-3. 写第一版脚本（错误 A：import three），script_check');
  await fs.writeFile(path.join(dir, 'scripts/player.ts'), PLAYER(1));
  await fs.writeFile(path.join(dir, 'scripts/pickup.ts'), PICKUP(1));
  const c1 = await call('script_check');
  const e1 = c1.data?.diagnostics?.filter((d) => d.severity === 'error') ?? [];
  check(c1.ok && c1.data.errors === 1, 'errors = 1（实际 ' + c1.data?.errors + '：' + e1.map((d) => d.code + ' ' + d.file + ':' + d.line).join('；') + '）');
  check(e1[0]?.code === 'aige/no-restricted-import' && e1[0]?.file === 'scripts/pickup.ts' && e1[0]?.line === 1 && e1[0]?.col === 1, 'code = aige/no-restricted-import，scripts/pickup.ts:1:1');
  check(!!e1[0]?.hint && !!e1[0]?.snippet, '诊断带 hint 和 snippet');
  check(c1.hints?.next?.[0]?.includes('scripts/pickup.ts:1'), 'hints.next 指向 scripts/pickup.ts:1');

  // 4
  console.log('4. 改成直接计算距离，script_check');
  await fs.writeFile(path.join(dir, 'scripts/pickup.ts'), PICKUP(2));
  const t4 = Date.now();
  const c2 = await call('script_check');
  check(c2.ok && c2.data.errors === 0, 'errors = 0（含类型检查，' + (Date.now() - t4) + 'ms）' + (c2.data?.errors ? '：' + JSON.stringify(c2.data.diagnostics.slice(0, 3)) : ''));
  check(['PlayerMove', 'Score', 'Coin'].every((n) => c2.data?.components?.includes(n)), 'components 含 PlayerMove、Score、Coin');
  check(['PlayerMove', 'Pickup'].every((n) => c2.data?.systems?.some((s) => s.name === n)), 'systems 含 PlayerMove、Pickup');
  const t4b = Date.now();
  const c2b = await call('script_check', { typecheck: false });
  check(c2b.ok && Date.now() - t4b < 300, 'script_check(typecheck=false) ' + (Date.now() - t4b) + 'ms（目标 ≤ 300ms）');
  const docs = await call('sdk_docs', { topic: 'components' });
  check(docs.ok && docs.data.markdown.includes('## Coin') && docs.data.markdown.includes('scripts/pickup.ts'), 'sdk_docs(components) 含项目组件 Coin 和来源文件');
  const sdkDoc = await call('sdk_docs', { topic: 'sdk' });
  check(sdkDoc.ok && sdkDoc.data.markdown.includes('defineSystem') && sdkDoc.data.markdown.includes('| move | axis2'), 'sdk_docs(sdk) 含 API 和 input.json 的动作');

  // 5
  console.log('5. scene_edit：Player 和 3 个金币（错误 B：Pickup 里找的是 Hero）');
  const coins = [[3, 0.5, 0], [3, 0.5, -3], [0, 0.5, -3]];
  const edit = await call('scene_edit', { label: '摆放玩家和金币', ops: [
    { op: 'create', name: 'Player', components: { Transform: { pos: [0, 0.5, 0] }, Primitive: { shape: 'capsule', size: [0.6, 1, 0.6], color: '#4a90e2' }, PlayerMove: {}, Score: {} } },
    ...coins.map((pos, i) => ({ op: 'create', name: 'Coin_' + (i + 1), components: { Transform: { pos }, Primitive: { shape: 'sphere', size: [0.5, 0.5, 0.5], color: '#ffd400', metallic: 0, roughness: 0.6 }, Coin: {} } })),
  ] });
  check(edit.ok && edit.data.changed.length === 4, 'scene_edit 成功（项目组件参与校验）' + (edit.ok ? '' : JSON.stringify(edit.error)));
  const bad = await call('scene_edit', { label: '错字段', ops: [{ op: 'update', id: edit.data?.refs ? Object.values(edit.data.changed)[0].id : 'x', components: { Score: { nope: 1 } } }] });
  check(!bad.ok && bad.error.code === 'VALIDATION_FAILED', '项目组件的未知字段被 scene_edit 拒绝');
  await sleep(400);
  const det = await page.evaluate(() => { const s = window.__aige.state(); return s.componentsVersion; });
  check(det > 0, '编辑器页面收到了项目组件（Details 面板）');

  // 6
  console.log('6. run_start(seed=7)');
  const cursor6 = (await call('run_observe', { screenshot: false })).data.logCursor;
  const run = await call('run_start', { seed: 7 });
  check(run.ok && typeof run.data.build?.id === 'number' && run.data.actions?.includes('move'), 'run_start 返回 build.id=' + run.data?.build?.id + '、actions 含 move' + (run.ok ? '' : '：' + JSON.stringify(run.error)));
  if (!run.ok) throw new Error('stop');
  const shot0 = await call('run_observe', { screenshot: true });

  // 7
  console.log('7. run_observe：拿到带“文件:行”的报错');
  await sleep(800);
  const o7 = await call('run_observe', { screenshot: false, logsSince: cursor6 });
  const se = o7.data?.scriptErrors ?? [];
  const expectLine = errLineOf(PICKUP(2));
  check(se.length === 1, 'scriptErrors 恰好 1 条（' + se.length + '）');
  check(se[0]?.file === 'scripts/pickup.ts' && se[0]?.line === expectLine && se[0]?.system === 'Pickup' && se[0]?.systemDisabled === true, '报错位置 ' + se[0]?.file + ':' + se[0]?.line + ':' + se[0]?.col + '（期望第 ' + expectLine + ' 行），system=Pickup，已停用；' + se[0]?.message);
  const errLogs = (o7.data?.logs ?? []).filter((l) => l.level === 'error');
  check(errLogs.length === 1, 'error 级日志只有 1 条（' + errLogs.length + '）');
  check(errLogs[0]?.stack?.[0]?.startsWith('scripts/pickup.ts:' + expectLine) && errLogs[0]?.stack?.[0]?.includes('Pickup.update'), '日志带映射后的栈：' + errLogs[0]?.stack?.join(' | '));
  check(o7.hints?.next?.[0]?.includes('scripts/pickup.ts:' + expectLine), 'hints.next 提示修改 scripts/pickup.ts:' + expectLine);
  const cursor8 = o7.data.logCursor;

  // 8
  console.log("8. 不停止运行，把 'Hero' 改成 'Player'");
  const t8 = Date.now();
  await fs.writeFile(path.join(dir, 'scripts/pickup.ts'), PICKUP(3));
  let reload = null;
  for (let i = 0; i < 100 && !reload; i++) { await sleep(25); const o = await call('run_observe', { screenshot: false, logsSince: cursor8 }); reload = o.data.logs.find((l) => l.msg.includes('脚本已热重载')); }
  const dt8 = Date.now() - t8;
  check(!!reload && dt8 <= 500, '日志出现“' + (reload?.msg ?? '（没有）') + '”，用时 ' + dt8 + 'ms（目标 ≤ 500ms）');
  const o8 = await call('run_observe', { screenshot: false, logsSince: cursor8 });
  check(o8.data.scriptErrors.length === 0, 'run_observe 的 scriptErrors 为空');
  check(o8.data.build.appliedToRun === o8.data.build.id, 'build.appliedToRun = ' + o8.data.build.appliedToRun);

  // 9
  console.log('9. run_input：moveTo Player → Coin_1、Coin_2、Coin_3');
  const r9 = await call('run_input', { steps: [1, 2, 3].map((i) => ({ do: 'moveTo', entity: 'Player', to: 'Coin_' + i })) });
  check(r9.ok && r9.data.steps.every((s) => s.status === 'done'), '3 步都是 done：' + (r9.data?.steps ?? []).map((s) => s.status + '/' + s.frames + '帧').join('、') + (r9.ok ? '' : JSON.stringify(r9.error)));

  // 10
  console.log('10. run_eval');
  const score = await call('run_eval', { expr: "get('Player','Score').value" });
  const left = await call('run_eval', { expr: "count('Coin')" });
  check(score.ok && score.data.value === 3, "get('Player','Score').value = " + score.data?.value);
  check(left.ok && left.data.value === 0, "count('Coin') = " + left.data?.value);
  const ev = await call('run_eval', { expr: "events('pickup.collected').length" });
  check(ev.ok && ev.data.value >= 0, 'events() 可用（' + ev.data?.value + '）');
  const rej = await call('run_eval', { expr: "find('Player').name = 'x'" });
  check(!rej.ok && rej.error.code === 'EVAL_REJECTED', '赋值表达式返回 EVAL_REJECTED');
  const failE = await call('run_eval', { expr: "get('Nobody','Score').value" });
  check(!failE.ok && failE.error.code === 'EVAL_FAILED', '求值异常返回 EVAL_FAILED');
  const w = await call('run_observe', { screenshot: false });
  check(w.data.watches?.score === 3, 'debug.watch：watches.score = ' + w.data.watches?.score);

  // 11
  console.log('11. 运行中给 Score 加字段 combo，PlayerMove 速度乘 2');
  const p11 = (await call('run_eval', { expr: "find('Player').Transform.pos" })).data.value;
  const t11 = (await call('run_eval', { expr: 'time.elapsed' })).data.value;
  const cur11 = (await call('run_observe', { screenshot: false })).data.logCursor;
  await fs.writeFile(path.join(dir, 'scripts/player.ts'), PLAYER(3));
  let rl11 = null;
  for (let i = 0; i < 80 && !rl11; i++) { await sleep(50); const o = await call('run_observe', { screenshot: false, logsSince: cur11 }); rl11 = o.data.logs.find((l) => l.msg.includes('脚本已热重载')); }
  check(!!rl11 && rl11.msg.includes('combo'), '热重载日志带迁移信息：' + rl11?.msg);
  const s11 = (await call('run_eval', { expr: "get('Player','Score')" })).data.value;
  const p11b = (await call('run_eval', { expr: "find('Player').Transform.pos" })).data.value;
  const t11b = (await call('run_eval', { expr: 'time.elapsed' })).data.value;
  check(s11?.value === 3 && s11?.combo === 0, 'Score.value = 3、Score.combo = 0（' + JSON.stringify(s11) + '）');
  check(p11b.every((v, i) => Math.abs(v - p11[i]) < 1e-6), 'Player 位置不变：' + JSON.stringify(p11b));
  check(t11b > t11, 'time.elapsed 继续累加（' + t11 + ' → ' + t11b + '）');

  // 12
  console.log('12. run_input：hold move [1, 0] 1 秒，realtime = false');
  const x0 = (await call('run_eval', { expr: "find('Player').Transform.pos[0]" })).data.value;
  const r12 = await call('run_input', { steps: [{ do: 'hold', action: 'move', value: [1, 0], seconds: 1 }], realtime: false });
  const x1 = (await call('run_eval', { expr: "find('Player').Transform.pos[0]" })).data.value;
  check(r12.ok && r12.data.steps[0].status === 'done' && r12.data.steps[0].frames === 60, 'hold 执行 60 个固定步');
  check(Math.abs(x1 - x0 - 8) < 0.01, 'Player 的 x 增加 ' + (x1 - x0).toFixed(4) + '（期望 8）');
  const bad12 = await call('run_input', { steps: [{ do: 'hold', action: 'fly', seconds: 1 }] });
  check(!bad12.ok && bad12.error.code === 'VALIDATION_FAILED' && JSON.stringify(bad12.error.details).includes('move'), '不存在的动作返回 VALIDATION_FAILED，details 列出已有动作');
  // 原始按键经过 input.json 映射
  const xk0 = (await call('run_eval', { expr: "find('Player').Transform.pos[0]" })).data.value;
  const rk = await call('run_input', { steps: [{ do: 'key', code: 'KeyD', seconds: 0.5 }], realtime: false });
  const xk1 = (await call('run_eval', { expr: "find('Player').Transform.pos[0]" })).data.value;
  check(rk.ok && Math.abs(xk1 - xk0 - 4) < 0.01, 'run_input key KeyD 0.5 秒：x 增加 ' + (xk1 - xk0).toFixed(3) + '（期望 4）');
  // 真实键盘（视口获得焦点时）
  await page.locator('canvas').first().focus();
  const xr0 = (await call('run_eval', { expr: "find('Player').Transform.pos[0]" })).data.value;
  await page.keyboard.down('KeyA'); await sleep(500); await page.keyboard.up('KeyA'); await sleep(100);
  const xr1 = (await call('run_eval', { expr: "find('Player').Transform.pos[0]" })).data.value;
  check(xr0 - xr1 > 1.5, '真实键盘按住 A 0.5 秒：x 减少 ' + (xr0 - xr1).toFixed(2));
  // 运行中修改 input.json 立即生效
  const inputPath = path.join(dir, 'settings/input.json');
  const inputJson = JSON.parse(await fs.readFile(inputPath, 'utf8'));
  inputJson.actions.fly = { type: 'button', keys: ['KeyF'] };
  await fs.writeFile(inputPath, JSON.stringify(inputJson, null, 2));
  let fly = null;
  for (let i = 0; i < 20 && !fly?.ok; i++) { await sleep(100); fly = await call('run_input', { steps: [{ do: 'press', action: 'fly' }], realtime: false }); }
  check(fly?.ok, '运行中给 input.json 加动作 fly 后立即可用');


  // 13
  console.log('13. 确定性：同一段输入（realtime = false）跑两遍');
  const seq = [...[1, 2, 3].map((i) => ({ do: 'moveTo', entity: 'Player', to: 'Coin_' + i })), { do: 'hold', action: 'move', value: [0.6, 0.8], seconds: 0.7 }, { do: 'press', action: 'jump' }, { do: 'wait', seconds: 0.2 }];
  const results = [];
  for (let k = 0; k < 2; k++) {
    await call('run_stop');
    const rs = await call('run_start', { seed: 7 });
    if (!rs.ok) { check(false, 'run_start 失败：' + JSON.stringify(rs.error)); break; }
    const ri = await call('run_input', { steps: seq, realtime: false });
    const st = (await call('run_eval', { expr: "({ pos: find('Player').Transform.pos, score: get('Player','Score') })" })).data.value;
    results.push(JSON.stringify(st));
    console.log('    第 ' + (k + 1) + ' 遍：' + results[k] + '，步骤 ' + ri.data?.steps?.map((s) => s.status).join('/'));
  }
  check(results.length === 2 && results[0] === results[1], '两遍结束时 Player 位置和分数完全相同');
  // debug.line：吃金币时画的辅助线（保留 2 秒游戏时间）
  const dd = await page.evaluate(() => window.__aige.debugDrawCount());
  check(dd > 0, 'debug.line 画出的辅助线在运行画面里（' + dd + ' 条）');

  // 14
  console.log('14. run_observe：第 8 步之后没有新的 error；截图里没有金币');
  const o14 = await call('run_observe', { screenshot: true, logsSince: cursor8 });
  const newErr = o14.data.logs.filter((l) => l.level === 'error');
  check(newErr.length === 0, '第 8 步之后新增 error 为 0' + (newErr.length ? '：' + newErr.map((l) => l.msg).join('；') : ''));
  const located = o14.data.logs.concat(o7.data.logs).filter((l) => (l.source === 'script' || l.source === 'build') && (l.level === 'error' || l.level === 'warn'));
  check(located.every((l) => l.file && l.line && l.col), 'source 为 script / build 的 error、warn 日志都带 file、line、col（' + located.length + ' 条）');
  const yellow = async (img) => page.evaluate(async (b64) => {
    const im = new Image(); im.src = 'data:image/png;base64,' + b64; await im.decode();
    const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
    const g = c.getContext('2d'); g.drawImage(im, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data; let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 170 && d[i + 1] > 140 && d[i + 2] < 90 && d[i] - d[i + 2] > 120) n++;
    return n;
  }, img.data);
  const y0 = shot0.images[0] ? await yellow(shot0.images[0]) : -1;
  const y1 = o14.images[0] ? await yellow(o14.images[0]) : -1;
  check(y0 > 50 && y1 < y0 * 0.05, '截图里的金币像素：运行开始 ' + y0 + ' → 吃完后 ' + y1);
  if (o14.images[0]) await fs.writeFile(path.join(dir, '.aige', 'e2e-scripts-final.png'), Buffer.from(o14.images[0].data, 'base64'));
  // 运行中把脚本改坏：游戏继续用旧版本，日志里有 source=build 的错误（带位置）
  const applied14 = o14.data.build.appliedToRun;
  const good = await fs.readFile(path.join(dir, 'scripts/pickup.ts'), 'utf8');
  await fs.writeFile(path.join(dir, 'scripts/pickup.ts'), good.replace('const d = Math.hypot', 'const d = = Math.hypot'));
  let o14b = null;
  for (let i = 0; i < 30; i++) { await sleep(100); o14b = await call('run_observe', { screenshot: false, logsSince: o14.data.logCursor }); if (o14b.data.build.status === 'failed') break; }
  const be = o14b.data.logs.find((l) => l.source === 'build' && l.level === 'error');
  check(o14b.data.build.status === 'failed' && o14b.data.build.appliedToRun === applied14 && be?.file === 'scripts/pickup.ts' && be?.line > 0, '运行中改坏脚本：build.status = failed，游戏继续用 build ' + o14b.data.build.appliedToRun + '，日志 ' + be?.file + ':' + be?.line + ':' + be?.col + ' ' + be?.msg);
  await fs.writeFile(path.join(dir, 'scripts/pickup.ts'), good);
  await call('script_check', { typecheck: false });
  const st14 = await call('project_status');
  check(st14.ok && st14.data.scripts?.errors === 0 && st14.data.scripts?.build?.id >= 1, 'project_status.scripts：' + JSON.stringify(st14.data?.scripts));

  // 15
  console.log('15. run_stop；运行时错误码');
  const stop = await call('run_stop');
  check(stop.ok, 'run_stop 成功');
  const nr = await call('run_eval', { expr: '1' });
  check(!nr.ok && nr.error.code === 'NOT_RUNNING', '没有运行时 run_eval 返回 NOT_RUNNING');
  await fs.writeFile(path.join(dir, 'scripts/bad.ts'), "const a = Math.random();\nexport { a };\n");
  const se15 = await call('run_start', { seed: 1 });
  check(!se15.ok && se15.error.code === 'SCRIPT_ERROR' && se15.error.details?.[0]?.code === 'aige/no-math-random', '有 lint error 时 run_start 返回 SCRIPT_ERROR（' + se15.error?.details?.[0]?.path + '）');
  const st15 = await call('project_status');
  check(st15.data.scripts.errors === 1 && st15.data.problems.some((p) => p.kind === 'script') && st15.hints.next[0].includes('scripts/bad.ts'), 'project_status 的问题列表和 hints.next 里有脚本错误');
  await fs.rm(path.join(dir, 'scripts/bad.ts'));
  await call('script_check', { typecheck: false });
  check(pageErrors.length === 0, '编辑器页面没有未捕获的异常' + (pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''));
  console.log('\n项目目录：' + dir);
} catch (e) {
  if (e?.message !== 'stop') { console.error(e); failures++; }
} finally {
  await browser?.close().catch(() => {});
  await client.close().catch(() => {});
}
console.log(failures ? '\n失败 ' + failures + ' 项（通过 ' + passed + ' 项）' : '\n全部通过（' + passed + ' 项）');
process.exit(failures ? 1 : 0);