// 联机车道自测（docs/15）：真实 MCP stdio 构建 + 本机启动 build/web/server.mjs + Playwright/Edge 多页面。
//   1. 联机竞技场示例：script_check → project_build(multiplayer) → server.mjs → 3 个页面用同一个邀请链接加入 → 各自注入输入、互相看到移动、金币计数一致
//      → 刷新页面重连保留角色、断线自动重连 → 满员拒绝 → 关闭 WebSocket（页面里没有 WebSocket）走 SSE 降级、长轮询降级 → 往返 +300ms 延迟下可玩（记录校正次数）
//   2. platformer-2d 模板开联机：2 个页面各控制一个角色、看到对方、合作收集金币
//   3. blank-3d 模板开联机（默认联机角色）：2 个页面看到对方移动
// 用法：node tools/e2e-net.mjs [--root <项目父目录>] [--only arena|platformer|blank] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' }, only: { type: 'string' }, headed: { type: 'boolean' }, playwright: { type: 'string' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-net'));
const shots = path.join(root, '_shots');
const pwDir = values.playwright ?? 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core';
const { chromium } = createRequire(import.meta.url)(pwDir);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0, passed = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passed++; else failures++; return cond; };
const only = values.only;
const home = path.join(root, '_e2e-home');
await fs.mkdir(shots, { recursive: true });
const env = { ...process.env, AIGE_USER_DIR: home, AIGE_LOG_DIR: path.join(home, 'logs') };
const report = {};

// ---------- MCP ----------
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore', env });
const client = new Client({ name: 'aige-e2e-net', version: '0.1.0' });
await client.connect(transport);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
};
const coreDirs = [];
async function prepare(dir, label) {
  coreDirs.push(dir);
  const o = await call('project_open', { path: dir });
  check(o.ok, label + '：project_open');
  const sc = await call('script_check', {});
  check(sc.ok && sc.data.errors === 0, label + '：script_check 0 错误' + (sc.data?.errors ? ' ' + JSON.stringify(sc.data.diagnostics.slice(0, 3)) : ''));
  const t0 = Date.now();
  const b = await call('project_build', { multiplayer: true });
  check(b.ok && b.data.multiplayer && b.data.scripts, label + '：project_build(multiplayer) ' + (b.data?.files ?? '?') + ' 个文件 ' + ((b.data?.bytes ?? 0) / 1048576).toFixed(1) + ' MB ' + (Date.now() - t0) + 'ms' + (b.ok ? '' : ' ' + JSON.stringify(b.error)));
  const out = b.data.outDir;
  const pkg = JSON.parse(await fs.readFile(path.join(out, 'package.json'), 'utf8'));
  const gj = JSON.parse(await fs.readFile(path.join(out, 'game.json'), 'utf8'));
  const st = await fs.stat(path.join(out, 'server.mjs'));
  check(pkg.scripts?.start === 'node server.mjs' && gj.multiplayer?.enabled === true && st.size > 1e6, label + '：build/web 有 server.mjs（' + (st.size / 1048576).toFixed(1) + ' MB）、package.json start 脚本、game.json.multiplayer');
  return out;
}

// ---------- 服务器 ----------
const servers = [];
async function startServer(dir, extraEnv = {}) {
  const p = spawn(process.execPath, ['server.mjs'], { cwd: dir, env: { ...process.env, PORT: '0', HOST: '127.0.0.1', ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  servers.push(p);
  let out = '';
  const url = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('服务器启动超时：' + out)), 20000);
    const on = (d) => { out += d; const m = /(http:\/\/127\.0\.0\.1:\d+\/)/.exec(out); if (m) { clearTimeout(t); resolve(m[1]); } };
    p.stdout.on('data', on); p.stderr.on('data', on);
    p.on('exit', (c) => reject(new Error('服务器退出 ' + c + '：' + out)));
  });
  p.stdout.on('data', (d) => { if (process.env.AIGE_E2E_VERBOSE) process.stdout.write('[server] ' + d); });
  return { url, proc: p, log: () => out };
}

// ---------- 浏览器 ----------
const browser = await chromium.launch({ channel: 'msedge', headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--autoplay-policy=no-user-gesture-required'] });
const errorsOf = new Map();
async function openPage(url, o = {}) {
  const ctx = await browser.newContext({ viewport: { width: 640, height: 400 } });
  if (o.noWebSocket) await ctx.addInitScript(() => { Object.defineProperty(window, 'WebSocket', { value: undefined, configurable: true, writable: true }); });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  errorsOf.set(page, errs);
  await page.goto(url);
  return page;
}
const net = (page) => page.evaluate(() => window.__aigeNet?.info() ?? null);
async function connected(page, timeout = 30000) {
  await page.waitForFunction(() => window.__aigeNet?.info().state === 'connected' && window.__aigePlayer?.stats().running, null, { timeout });
  return net(page);
}
const ents = (page, comp) => page.evaluate((c) => window.__aigeNet.entities(c), comp);
const hold = (page, action, v) => page.evaluate(([a, x]) => window.__aigeNet.hold(a, x), [action, v]);
const release = (page) => page.evaluate(() => window.__aigeNet.release());
const posOf = (list, pred) => list.find(pred)?.components.Transform.pos ?? null;
async function until(fn, timeout = 10000, step = 200) { const t0 = Date.now(); while (Date.now() - t0 < timeout) { const v = await fn(); if (v) return v; await sleep(step); } return null; }

try {
  // =============== 1. 联机竞技场 ===============
  if (!only || only === 'arena') {
    console.log('1. 联机竞技场示例（examples/multiplayer-arena）');
    const dir = path.join(root, 'arena-' + Date.now().toString(36));
    await fs.cp(path.join(engine, 'examples/multiplayer-arena'), dir, { recursive: true });
    const out = await prepare(dir, '竞技场');
    const srv = await startServer(out, { AIGE_NET_RECONNECT: '30' });
    const info = await (await fetch(srv.url + 'net/info')).json();
    check(info.transports.includes('ws') && info.settings.maxPlayers === 4, '服务器同一端口提供网页和 /net/info：' + srv.url + '，通道 ' + info.transports.join('/'));
    const html = await (await fetch(srv.url)).text();
    check(html.includes('player.js'), '同一端口提供 index.html');

    const A = await openPage(srv.url + '?name=A');
    const ia = await connected(A);
    const code = ia.code;
    const invite = await A.evaluate(() => location.href);
    check(/^[A-Z0-9]{4}$/.test(code) && invite.includes('join=' + code), 'A 自动建对局 ' + code + '，地址栏变成邀请链接 ' + invite.replace(srv.url, '/'));
    const B = await openPage(srv.url + '?join=' + code + '&name=B');
    const C = await openPage(srv.url + '?join=' + code + '&name=C');
    const [ib, ic] = [await connected(B), await connected(C)];
    check(ib.code === code && ic.code === code && new Set([ia.you, ib.you, ic.you]).size === 3 && ia.transport === 'ws', '3 个页面用同一个邀请链接加入：' + [ia.you, ib.you, ic.you].join('、') + '（WebSocket）');
    const three = await until(async () => { for (const p of [A, B, C]) if ((await ents(p, 'Brawler')).length !== 3) return false; return true; }, 8000);
    check(three, '每个页面都看到 3 个角色');

    // A 向右、B 向上移动 1.2 秒
    const owner = (list, you) => list.find((e) => e.components.Replicated?.owner === you);
    const a0 = owner(await ents(C, 'Brawler'), ia.you).components.Transform.pos;
    const b0 = owner(await ents(C, 'Brawler'), ib.you).components.Transform.pos;
    await hold(A, 'move', [1, 0]); await hold(B, 'move', [0, 1]);
    await sleep(1200);
    await release(A); await release(B);
    await sleep(600);
    const aC = owner(await ents(C, 'Brawler'), ia.you).components.Transform.pos;
    const bC = owner(await ents(C, 'Brawler'), ib.you).components.Transform.pos;
    const aA = owner(await ents(A, 'Brawler'), ia.you).components.Transform.pos;
    check(aC[0] - a0[0] > 3 && Math.abs(aC[2] - a0[2]) < 0.5, 'C 看到 A 向右移动 ' + (aC[0] - a0[0]).toFixed(2) + ' 米');
    check(b0[2] - bC[2] > 3, 'C 看到 B 向前（-Z）移动 ' + (b0[2] - bC[2]).toFixed(2) + ' 米');
    check(Math.hypot(aA[0] - aC[0], aA[2] - aC[2]) < 0.2, 'A 自己（本地预测）和 C 看到的 A 停下后位置一致（差 ' + Math.hypot(aA[0] - aC[0], aA[2] - aC[2]).toFixed(3) + ' 米）');

    // 让 A、B 去抢金币
    async function seekGold(page, you, ms) {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const list = await ents(page);
        const me = owner(list, you)?.components.Transform.pos;
        const golds = list.filter((e) => e.components.Gold).map((e) => e.components.Transform.pos);
        if (me && golds.length) {
          golds.sort((p, q) => Math.hypot(p[0] - me[0], p[2] - me[2]) - Math.hypot(q[0] - me[0], q[2] - me[2]));
          const g = golds[0];
          const dx = g[0] - me[0], dz = g[2] - me[2], l = Math.hypot(dx, dz) || 1;
          await hold(page, 'move', [dx / l, -dz / l]);
        }
        await sleep(120);
      }
      await release(page);
    }
    await Promise.all([seekGold(A, ia.you, 5000), seekGold(B, ib.you, 5000)]);
    await sleep(800);
    const totals = [];
    for (const p of [A, B, C]) {
      const list = await ents(p);
      const arena = list.find((e) => e.name === 'Arena').components.Arena.total;
      const coins = Object.fromEntries(list.filter((e) => e.components.Brawler).map((e) => [e.components.Replicated.owner, e.components.Brawler.coins]));
      totals.push({ arena, coins });
    }
    const sum = Object.values(totals[0].coins).reduce((s, x) => s + x, 0);
    check(totals[0].arena >= 2 && totals.every((t) => JSON.stringify(t) === JSON.stringify(totals[0])) && sum === totals[0].arena, '金币计数 3 个页面一致：共 ' + totals[0].arena + ' 个 ' + JSON.stringify(totals[0].coins));
    await A.screenshot({ path: path.join(shots, 'arena-A.png') });
    await C.screenshot({ path: path.join(shots, 'arena-C.png') });

    // 刷新 B（同一个标签页的 sessionStorage 里有 token）→ 重连保留角色
    const bCoins = totals[0].coins[ib.you];
    await B.reload();
    const ib2 = await connected(B);
    const keep = await until(async () => { const l = await ents(B, 'Brawler'); const me = owner(l, ib.you); return l.length === 3 && me ? me : null; }, 8000);
    check(ib2.you === ib.you && keep && keep.components.Brawler.coins === bCoins, 'B 刷新页面后用同一身份重连（' + ib2.you + '），角色和金币（' + bCoins + '）保留，仍是 3 个角色');
    // C 断线（不发 bye）→ 自动重连
    await C.evaluate(() => window.__aigeNet.drop());
    const rc = await until(async () => { const i = await net(C); return i.state === 'connected' && i.stats.reconnects >= 1 ? i : null; }, 10000);
    check(rc && rc.you === ic.you, 'C 断线后自动重连，身份不变（重连 ' + (rc?.stats.reconnects ?? 0) + ' 次）');

    // 第 4 个：页面里没有 WebSocket → 降级 SSE
    const D = await openPage(srv.url + '?join=' + code + '&name=D', { noWebSocket: true });
    const id = await connected(D);
    check(id.transport === 'sse', 'D 页面没有 WebSocket：自动降级为 ' + id.transport);
    const d0 = owner(await ents(A, 'Brawler'), id.you)?.components.Transform.pos;
    await hold(D, 'move', [-1, 0]); await sleep(1000); await release(D); await sleep(600);
    const d1 = owner(await ents(A, 'Brawler'), id.you)?.components.Transform.pos;
    check(d0 && d1 && d0[0] - d1[0] > 2.5, 'D（SSE + POST）移动，A 看到它向左移动 ' + (d0 && d1 ? (d0[0] - d1[0]).toFixed(2) : '?') + ' 米');
    // 满员：第 5 个被拒绝
    const E = await openPage(srv.url + '?join=' + code + '&name=E&transport=poll');
    const full = await until(async () => { const i = await net(E); return i && i.state === 'failed' ? i : null; }, 15000);
    const ebar = await E.evaluate(() => document.getElementById('aige-net')?.textContent ?? '');
    check(!!full && ebar.includes('已满'), '第 5 个玩家被拒绝：' + ebar.slice(0, 40));
    // C 离开 → 长轮询的 E 能加入
    await C.evaluate(() => window.__aigeNet.leave());
    await sleep(500);
    await E.reload();
    const ie = await connected(E);
    check(ie.transport === 'poll', 'C 离开后 E 用长轮询加入');
    const e0 = owner(await ents(B, 'Brawler'), ie.you)?.components.Transform.pos;
    await hold(E, 'move', [0, -1]); await sleep(1000); await release(E); await sleep(800);
    const e1 = owner(await ents(B, 'Brawler'), ie.you)?.components.Transform.pos;
    const cGone = !owner(await ents(B, 'Brawler'), ic.you);
    check(e0 && e1 && e1[2] - e0[2] > 2.5 && cGone, 'E（长轮询）移动 ' + (e0 && e1 ? (e1[2] - e0[2]).toFixed(2) : '?') + ' 米，离开的 C 的角色已移除');
    const errs = [A, B, D, E].flatMap((p) => errorsOf.get(p)).filter((x) => !x.includes('对局已满'));
    check(errs.length === 0, '页面 0 报错' + (errs.length ? '：' + errs.slice(0, 3).join(' | ') : ''));
    report.arena = { code, bytesInA: (await net(A)).stats.bytesIn, snapshotsA: (await net(A)).stats.snapshots };
    for (const p of [A, B, C, D, E]) await p.context().close();

    // 延迟：两个页面各加 150ms 单向延迟（往返 +300ms）
    const L1 = await openPage(srv.url + '?name=L1&lag=150');
    const il1 = await connected(L1);
    const L2 = await openPage(srv.url + '?join=' + il1.code + '&name=L2&lag=150');
    const il2 = await connected(L2);
    await sleep(1500);
    const rtt = (await net(L1)).stats.rtt;
    const t0 = Date.now();
    const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, -1]];
    for (const d of dirs) { await hold(L1, 'move', d); await hold(L2, 'move', [-d[0], -d[1]]); await sleep(500); }
    // 互相冲过去撞（推挤和撞开只在服务器上算，客户端靠校正）
    const chase = async (page, me, other, ms) => {
      const t1 = Date.now();
      while (Date.now() - t1 < ms) {
        const l = await ents(page, 'Brawler');
        const a = owner(l, me)?.components.Transform.pos, b = owner(l, other)?.components.Transform.pos;
        if (a && b) { const dx = b[0] - a[0], dz = b[2] - a[2], n = Math.hypot(dx, dz) || 1; await hold(page, 'move', [dx / n, -dz / n]); if (n < 2.5) { await hold(page, 'dash', true); await sleep(60); await hold(page, 'dash', false); } }
        await sleep(100);
      }
      await release(page);
    };
    await Promise.all([chase(L1, il1.you, il2.you, 4000), chase(L2, il2.you, il1.you, 4000)]);
    await sleep(1500);
    const s1 = (await net(L1)).stats;
    const me1 = owner(await ents(L1, 'Brawler'), il1.you).components.Transform.pos;
    const seen1 = owner(await ents(L2, 'Brawler'), il1.you).components.Transform.pos;
    const gap = Math.hypot(me1[0] - seen1[0], me1[2] - seen1[2]);
    check(rtt >= 280 && gap < 0.3 && s1.corrections + s1.snaps > 0, '往返 +300ms 延迟（实测 RTT ' + rtt + 'ms）下移动 3 秒、互相冲撞 4 秒：停下后 L1 自己和 L2 看到的位置差 ' + gap.toFixed(3) + ' 米；预测校正 ' + s1.corrections + ' 次、瞬移 ' + s1.snaps + ' 次、最大偏差 ' + s1.maxError + ' 米');
    report.lag = { rtt, corrections: s1.corrections, snaps: s1.snaps, maxError: s1.maxError, seconds: (Date.now() - t0) / 1000 };
    await L1.screenshot({ path: path.join(shots, 'arena-lag.png') });
    for (const p of [L1, L2]) await p.context().close();
    report.arenaServerLog = srv.log().split('\n').slice(-6).join('\n');
  }
  // =============== 2. platformer-2d ===============
  if (!only || only === 'platformer') {
    console.log('2. platformer-2d 模板开联机（2 人合作收集）');
    const name = 'plat-' + Date.now().toString(36);
    const cr = await call('project_create', { name, template: 'platformer-2d' });
    check(cr.ok, 'project_create(platformer-2d)');
    const dir = path.join(root, name);
    const out = await prepare(dir, '2D 平台跳跃');
    const srv = await startServer(out);
    const A = await openPage(srv.url + '?name=A');
    const ia = await connected(A);
    const B = await openPage(srv.url + '?join=' + ia.code + '&name=B');
    const ib = await connected(B);
    const two = await until(async () => (await ents(A, 'PlayerControl')).length === 2 && (await ents(B, 'PlayerControl')).length === 2, 8000);
    check(two, '两个页面都看到 2 个角色（第一个用场景里的 Player，第二个复制出来）');
    const owner = (list, you) => list.find((e) => e.components.Replicated?.owner === you);
    const b0 = owner(await ents(A, 'PlayerControl'), ib.you)?.components.Transform.pos;
    await hold(B, 'move', [1, 0]); await sleep(900); await release(B); await sleep(700);
    const b1 = owner(await ents(A, 'PlayerControl'), ib.you)?.components.Transform.pos;
    const bSelf = owner(await ents(B, 'PlayerControl'), ib.you)?.components.Transform.pos;
    check(b0 && b1 && b1[0] - b0[0] > 2, 'A 看到 B 向右跑了 ' + (b0 && b1 ? (b1[0] - b0[0]).toFixed(2) : '?') + ' 米');
    check(b1 && bSelf && Math.hypot(b1[0] - bSelf[0], b1[1] - bSelf[1]) < 0.25, 'B 自己（预测）和 A 看到的 B 位置一致（差 ' + (b1 && bSelf ? Math.hypot(b1[0] - bSelf[0], b1[1] - bSelf[1]).toFixed(3) : '?') + ' 米）');
    // A 一路向右跑跳 6 秒收金币
    const coinsBefore = (await ents(B, 'Coin')).length;
    const t0 = Date.now();
    await hold(A, 'move', [1, 0]);
    while (Date.now() - t0 < 6000) { await hold(A, 'jump', true); await sleep(350); await hold(A, 'jump', false); await sleep(150); }
    await release(A); await sleep(800);
    const view = async (p) => { const l = await ents(p); return { coinsLeft: l.filter((e) => e.components.Coin).length, team: l.filter((e) => e.components.PlayerControl).reduce((s, e) => s + e.components.PlayerControl.coins, 0), total: l.find((e) => e.components.PlayerControl)?.components.PlayerControl.total }; };
    const va = await view(A), vb = await view(B);
    check(va.team > 0 && JSON.stringify(va) === JSON.stringify(vb) && vb.coinsLeft + vb.team === vb.total && vb.coinsLeft < coinsBefore, '合作收集：两个页面金币一致（全队 ' + vb.team + ' 个，场上剩 ' + vb.coinsLeft + ' 个）' + (JSON.stringify(va) === JSON.stringify(vb) ? '' : ' A=' + JSON.stringify(va) + ' B=' + JSON.stringify(vb)) + '，开始时 ' + coinsBefore + ' 个');
    await A.screenshot({ path: path.join(shots, 'platformer-A.png') });
    await B.screenshot({ path: path.join(shots, 'platformer-B.png') });
    const errs = [A, B].flatMap((p) => errorsOf.get(p));
    check(errs.length === 0, '页面 0 报错' + (errs.length ? '：' + errs.slice(0, 3).join(' | ') : ''));
    for (const p of [A, B]) await p.context().close();
  }

  // =============== 3. blank-3d（默认联机角色） ===============
  if (!only || only === 'blank') {
    console.log('3. blank-3d 模板开联机（默认联机角色）');
    const name = 'blank-' + Date.now().toString(36);
    const cr = await call('project_create', { name, template: 'blank-3d' });
    check(cr.ok, 'project_create(blank-3d)');
    const dir = path.join(root, name);
    coreDirs.push(dir);
    await call('project_open', { path: dir });
    const b = await call('project_build', { multiplayer: true });
    check(b.ok && b.data.multiplayer, 'project_build(multiplayer)：没有脚本也能输出联机服务器');
    const srv = await startServer(b.data.outDir);
    const A = await openPage(srv.url);
    const ia = await connected(A);
    const B = await openPage(srv.url + '?join=' + ia.code);
    const ib = await connected(B);
    const two = await until(async () => (await ents(A, 'NetAvatar')).length === 2 && (await ents(B, 'NetAvatar')).length === 2, 8000);
    check(two, '两个页面都看到 2 个默认联机角色（胶囊体）');
    const owner = (list, you) => list.find((e) => e.components.Replicated?.owner === you);
    const a0 = owner(await ents(B, 'NetAvatar'), ia.you)?.components.Transform.pos;
    await hold(A, 'move', [0, 1]); await sleep(1000); await release(A); await sleep(700);
    const a1 = owner(await ents(B, 'NetAvatar'), ia.you)?.components.Transform.pos;
    check(a0 && a1 && a0[2] - a1[2] > 3, 'B 看到 A 向前走了 ' + (a0 && a1 ? (a0[2] - a1[2]).toFixed(2) : '?') + ' 米');
    await B.screenshot({ path: path.join(shots, 'blank3d-B.png') });
    const errs = [A, B].flatMap((p) => errorsOf.get(p));
    check(errs.length === 0, '页面 0 报错' + (errs.length ? '：' + errs.slice(0, 3).join(' | ') : ''));
    for (const p of [A, B]) await p.context().close();
  }
} catch (e) {
  failures++;
  console.error('  ✕ 异常：' + ((e && e.stack) || e));
} finally {
  await browser.close().catch(() => {});
  for (const p of servers) p.kill();
  await client.close().catch(() => {});
  for (const dir of coreDirs) { try { const s = JSON.parse(await fs.readFile(path.join(dir, '.aige/session.json'), 'utf8')); process.kill(s.pid); } catch { /* Core 已退出 */ } }
}
console.log(JSON.stringify(report, null, 1));
console.log(failures ? '失败 ' + failures + ' 项，通过 ' + passed + ' 项' : '全部通过（' + passed + ' 项）');
process.exit(failures ? 1 : 0);
