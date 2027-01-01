// 启动器自测（docs/02 第 2.1 节、docs/05 第 12 节）：真实 MCP stdio + Playwright。
// 覆盖：MCP 托管启动器 → project_create 登记最近项目、返回 launcherUrl → 编辑器页面 → 启动器停止后台，页面显示“后台已停止”遮罩、
// 守护不自动拉起 → 点“启动后台”重连 → 结束 Core 进程（崩溃）遮罩 + 守护拉起 → 帮助菜单重启后台 → 启动器页面列表、停止、
// 启动并打开编辑器 → 空闲退出（有页面连着不退出）→ 两个 MCP 只有一个托管、托管者退出后接手 → 非本机 Origin / Host / 无 token 被拒绝
// → aige:// 链接（注册、start 拉起 Core、恢复注册表原状）。
// 用法：node tools/e2e-launcher.mjs [--root <项目父目录>] [--port 7299] [--playwright <playwright-core 目录>] [--skip-protocol]
// 用临时的 AIGE_USER_DIR 和端口，不碰用户的 ~/.aige 和 7210。
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(engine, 'packages/cli/bin/aige.mjs');
const { values } = parseArgs({ options: { root: { type: 'string' }, port: { type: 'string', default: '7299' }, playwright: { type: 'string' }, 'skip-protocol': { type: 'boolean' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-launcher'));
const stamp = Date.now().toString(36);
const home = path.join(root, 'home-' + stamp);
const parent = path.join(root, 'run-' + stamp);
mkdirSync(home, { recursive: true });
mkdirSync(parent, { recursive: true });
const PORT = Number(values.port);
const L = 'http://127.0.0.1:' + PORT;
const env = { ...process.env, AIGE_USER_DIR: home, AIGE_LAUNCHER_PORT: String(PORT), AIGE_LOG_DIR: path.join(home, 'logs'), AIGE_NO_BROWSER: '1' };
delete env.AIGE_PROJECTS_ROOT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
let passed = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (!cond) failures++; else passed++; return cond; };
const waitFor = async (fn, ms = 15000, step = 200) => { const end = Date.now() + ms; for (;;) { try { const v = await fn(); if (v) return v; } catch { /* 重试 */ } if (Date.now() > end) return null; await sleep(step); } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

async function mcp(name) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp'], env, stderr: 'ignore' });
  const client = new Client({ name, version: '0.1.0' });
  await client.connect(transport);
  const call = async (tool, args = {}) => {
    const r = await client.callTool({ name: tool, arguments: args });
    const text = r.content.find((c) => c.type === 'text')?.text ?? '{}';
    try { return JSON.parse(text); } catch { return { ok: false, error: { message: text } }; }
  };
  return { client, call, transport };
}
const ping = async () => { try { const r = await fetch(L + '/api/ping'); return await r.json(); } catch { return null; } };
const token = () => JSON.parse(readFileSync(path.join(home, 'launcher.json'), 'utf8')).token;
const api = async (method, p, body) => { const r = await fetch(L + p, { method, headers: { 'content-type': 'application/json', 'x-aige-launcher-token': token() }, body: body ? JSON.stringify(body) : undefined }); return r.json(); };
const raw = (p, headers, method = 'GET', body) => new Promise((resolve) => {
  const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: t })); });
  req.on('error', (e) => resolve({ status: 0, text: e.message }));
  if (body) req.write(body);
  req.end();
});
const session = (dir) => { try { return JSON.parse(readFileSync(path.join(dir, '.aige', 'session.json'), 'utf8')); } catch { return null; } };
const lastExit = (dir) => { try { return JSON.parse(readFileSync(path.join(dir, '.aige', 'last-exit.json'), 'utf8')); } catch { return null; } };
const coreUp = async (dir) => { const s = session(dir); if (!s || !alive(s.pid)) return null; try { const r = await fetch('http://127.0.0.1:' + s.port + '/api/health', { headers: { 'x-aige-token': s.token } }); return r.ok ? s : null; } catch { return null; } };
const corePids = new Set();

if (await ping()) { console.error('端口 ' + PORT + ' 已经有启动器在运行，换一个 --port'); process.exit(2); }

console.log('1. MCP 启动时托管启动器');
const A = await mcp('aige-e2e-launcher-a');
const pA = await waitFor(ping, 8000);
check(pA?.name === 'aige-launcher' && pA.host === 'mcp', '启动器端口可访问，托管者 mcp pid ' + pA?.pid);
check(existsSync(path.join(home, 'launcher.json')), 'launcher.json 已生成（端口、token）');

console.log('2. project_create 登记最近项目、返回 launcherUrl');
const created = await A.call('project_create', { name: 'launch-demo', displayName: '启动器测试', dir: parent });
check(created.ok, 'project_create ok');
const dir = created.data.path;
check(created.data.launcherUrl === L + '/?project=' + encodeURIComponent(dir), 'launcherUrl = ' + created.data.launcherUrl);
const recent = JSON.parse(readFileSync(path.join(home, 'recent-projects.json'), 'utf8'));
check(recent[0]?.path === dir && recent[0]?.name === '启动器测试', '最近项目登记了这个项目（recent-projects.json）');
const st0 = await A.call('project_status');
const fresh = await mcp('aige-discovery');
const unbound = await fresh.call('project_status');
check(unbound.error?.code === 'NOT_FOUND' && unbound.hints.next[0].includes('project_list'), '只有后台时不自动绑定');
const list = await fresh.call('project_list');
check(list.data?.current === null && list.data.projects.some(p => p.path === dir && p.running && p.editors === 0)
  && !JSON.stringify(list).includes(session(dir).token), '列出后台状态且不泄露令牌');
check((st0.hints?.next ?? []).some((h) => h.includes(L + '/?project=')), 'project_status 在没有编辑器页面时提示启动器地址');
corePids.add(session(dir)?.pid);
const opened = await A.call('project_open', { path: dir });
check(opened.ok && opened.data.launcherUrl.startsWith(L), 'project_open 返回 launcherUrl');
for (const result of [created, opened]) {
  check(result.hints.next.some(h => h.includes('用户可见') && h.includes('交付前')), '新建和接手工程均提示展示制作过程并保留编辑器');
}
check(st0.hints.next.some(h => h.includes('用户可见')), '未连接页面时提示主动展示工程');

console.log('3. 编辑器页面');
const pwDir = values.playwright ?? 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core';
const { chromium } = await import(pathToFileURL(path.join(pwDir, 'index.mjs')).href);
const browser = await chromium.launch({ channel: 'msedge', args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'] });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 860 } });
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(created.data.url);
check(await page.locator('.conn.open').waitFor({ timeout: 30000 }).then(() => true, () => false), '编辑器已连接');
const attached = await fresh.call('project_status');
check(attached.data?.editors === 1 && (await fresh.call('project_list')).data.current === dir, '新会话自动绑定唯一已连接的工程');
await fresh.client.close();
const shots = path.join(parent, 'shots');
mkdirSync(shots, { recursive: true });

console.log('4. 启动器“停止后台” → 页面遮罩“后台已停止”（原因：被停止），守护不自动拉起');
const pid1 = session(dir).pid;
const stopR = await api('POST', '/api/stop', { project: dir });
check(stopR.ok && stopR.stopped, '/api/stop ok');
check(!alive(pid1), 'Core 进程已退出（pid ' + pid1 + '）');
check(lastExit(dir)?.reason === 'stopped', 'last-exit.json 原因 stopped');
const overlay = page.locator('.backend-down');
check(await overlay.waitFor({ timeout: 5000 }).then(() => true, () => false), '页面显示遮罩');
const overlayText = await overlay.innerText().catch(() => '');
check(overlayText.includes('后台已停止') && overlayText.includes('被停止'), '遮罩标题“后台已停止”，原因“被停止”');
await page.screenshot({ path: path.join(shots, '1-stopped.png') });
await sleep(7000);
check(!(await coreUp(dir)), 'MCP 守护没有自动拉起被停止的 Core（等了 7 秒）');

console.log('5. 点“启动后台” → 页面重连、可用');
await page.getByRole('button', { name: '启动后台' }).click();
check(await page.locator('.conn.open').waitFor({ timeout: 20000 }).then(() => true, () => false), '页面重新连上');
check(!(await overlay.isVisible()), '遮罩消失');
const s2 = await coreUp(dir);
check(!!s2 && s2.pid !== pid1 && s2.port === session(dir).port, '新 Core pid ' + s2?.pid + '，端口不变');
corePids.add(s2?.pid);
const ed = await A.call('scene_edit', { label: '启动器测试：摆个箱子', ops: [{ op: 'create', name: 'LauncherBox', components: { Transform: { pos: [0, 0.5, 0] }, Primitive: { shape: 'box' } } }] });
check(ed.ok, 'MCP 工具调用正常（scene_edit）');
const v = await A.call('editor_view', { screenshot: false });
check(v.ok, '编辑器页面可用（editor_view 由页面响应）');

console.log('6. 结束 Core 进程（模拟崩溃）→ MCP 守护按原端口和 token 拉起 → 页面自动重连');
process.kill(s2.pid);
const s3 = await waitFor(async () => { const x = await coreUp(dir); return x && x.pid !== s2.pid ? x : null; }, 20000, 500);
check(!!s3 && s3.port === s2.port, '守护拉起了新 Core（pid ' + s3?.pid + '，端口不变）');
corePids.add(s3?.pid);
check(await waitFor(async () => (await page.locator('.conn.open').count()) > 0, 20000), '页面自动重连');

console.log('7. 帮助菜单“后台状态 / 重启后台”');
await page.getByRole('button', { name: '帮助 ▾' }).click();
await page.getByText('后台状态…').click();
const dlg = page.getByRole('dialog', { name: '后台状态' });
check(await dlg.waitFor({ timeout: 5000 }).then(() => true, () => false), '后台状态对话框');
check(await waitFor(async () => (await dlg.innerText()).includes('pid ' + s3?.pid), 5000), '显示 pid ' + s3?.pid);
check(await waitFor(async () => (await dlg.innerText()).includes('运行中'), 5000), '启动器：运行中');
await page.screenshot({ path: path.join(shots, '2-status.png') });
await dlg.getByRole('button', { name: '重启后台' }).click();
// CLI 支持进程内重启，PID 可以保持不变。
const s4 = await waitFor(async () => { const s = await coreUp(dir); return s && s.startedAt !== s3?.startedAt ? s : null; }, 20000);
check(!!s4, '重启后是新的 Core（pid ' + s4?.pid + '）');
corePids.add(s4?.pid);
check(await waitFor(async () => (await page.locator('.conn.open').count()) > 0 && !(await overlay.isVisible()), 20000), '页面重新连上');

console.log('8. 启动器页面：列表、停止、启动并打开编辑器');
const lp = await ctx.newPage();
await lp.goto(L + '/?project=' + encodeURIComponent(dir));
const item = lp.locator('article.focus');
check(await waitFor(async () => (await item.innerText()).includes('运行中'), 8000), '列表显示这个项目“运行中”（并高亮）');
check((await item.innerText()).includes('启动器测试'), '显示项目名称');
await lp.screenshot({ path: path.join(shots, '3-launcher-running.png') });
lp.once('dialog', dialog => dialog.accept());
await item.getByRole('button', { name: '停止', exact: true }).click();
check(await waitFor(async () => (await item.innerText()).includes('未运行'), 15000), '点“停止后台”后显示未运行');
check(!(await coreUp(dir)), 'Core 已停止');
check(await overlay.waitFor({ timeout: 5000 }).then(() => true, () => false), '编辑器页面同时显示遮罩');
await item.getByRole('button', { name: '启动工程' }).click();
check(await lp.waitForURL(/\/editor\/\?token=/, { timeout: 20000 }).then(() => true, () => false), '跳转到编辑器地址');
check(await lp.locator('.conn.open').waitFor({ timeout: 30000 }).then(() => true, () => false), '启动器打开的编辑器已连接');
check(await page.locator('.conn.open').waitFor({ timeout: 20000 }).then(() => true, () => false), '原来的编辑器页面也自动重连');
corePids.add(session(dir)?.pid);
await lp.close();

console.log('9. 两个 MCP：只有一个托管，托管者退出后另一个接手');
const Bm = await mcp('aige-e2e-launcher-b');
await sleep(1500);
const p1 = await ping();
check(p1?.pid === pA.pid, '第二个 MCP 启动后托管者不变（pid ' + p1?.pid + '）');
await A.client.close();
const taken = await waitFor(async () => { const p = await ping(); return p && p.pid !== pA.pid ? p : null; }, 15000, 500);
check(!!taken && taken.host === 'mcp', '托管者退出后另一个 MCP 接手（pid ' + taken?.pid + '）');

console.log('10. 没有守护时结束 Core → 遮罩“后台已停止”（意外退出）→ 点“启动后台”（经接手的启动器）→ 重连');
const s10 = await coreUp(dir);
// Windows 上关闭 stdio 宿主有时已一并结束其子进程。
if (s10) process.kill(s10.pid);
check(await overlay.waitFor({ timeout: 8000 }).then(() => true, () => false), '遮罩出现');
check((await overlay.innerText().catch(() => '')).includes('意外退出'), '原因：意外退出或被结束');
await page.screenshot({ path: path.join(shots, '4-crashed.png') });
await page.getByRole('button', { name: '启动后台' }).click();
check(await page.locator('.conn.open').waitFor({ timeout: 20000 }).then(() => true, () => false), '页面重新连上');
corePids.add(session(dir)?.pid);

console.log('11. 空闲退出：有编辑器页面连着不退出，页面关掉后退出（原因 idle）');
await api('POST', '/api/stop', { project: dir });
const r11 = spawnSync(process.execPath, [cli, 'open', dir, '--idle-exit', '3'], { env, encoding: 'utf8' });
check(r11.status === 0, 'aige open --idle-exit 3');
corePids.add((await coreUp(dir))?.pid);
check(await waitFor(async () => (await page.locator('.conn.open').count()) > 0, 20000), '页面连上新 Core');
await sleep(5000);
check(!!(await coreUp(dir)), '有编辑器页面连着：空闲 3 秒后 Core 仍在运行');
await page.close();
const gone = await waitFor(async () => !(await coreUp(dir)), 12000, 500);
check(!!gone, '页面关掉后 Core 空闲退出');
check(lastExit(dir)?.reason === 'idle', 'last-exit.json 原因 idle');

console.log('12. 安全：非本机 Origin、伪造 Host、没有 token 都被拒绝');
const body = JSON.stringify({ project: dir });
const evil = await raw('/api/start', { origin: 'https://evil.example.com', 'x-aige-launcher-token': token(), 'content-type': 'application/json' }, 'POST', body);
check(evil.status === 403, '非本机 Origin → 403');
check(!(await coreUp(dir)), '没有因此拉起 Core');
const pre = await raw('/api/start', { origin: 'https://evil.example.com', 'access-control-request-method': 'POST' }, 'OPTIONS');
check(pre.status === 403 && !pre.headers['access-control-allow-origin'], '非本机来源的 CORS 预检被拒绝');
const okPre = await raw('/api/start', { origin: 'http://127.0.0.1:12345', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-aige-launcher-token' }, 'OPTIONS');
check(okPre.status === 204 && okPre.headers['access-control-allow-origin'] === 'http://127.0.0.1:12345', '本机来源（编辑器页面）预检通过');
const host = await raw('/', { host: 'evil.example.com:' + PORT });
check(host.status === 403, '伪造 Host（DNS 重绑定）→ 403');
const noTok = await raw('/api/projects', {});
check(noTok.status === 401, '没有 token → 401');
const notProj = await api('POST', '/api/start', { project: home });
check(!notProj.ok && notProj.error.code === 'NOT_FOUND', '不含 project.json 的目录被拒绝');

console.log('13. aige:// 链接');
const link = 'aige://open?project=' + encodeURIComponent(dir);
// 协议处理命令本身（注册表里登记的就是这条命令行）：不依赖注册表也能验证
const h = spawnSync(process.execPath, [cli, 'open', '--url', link], { env, encoding: 'utf8' });
const hUp = await coreUp(dir);
check(h.status === 0 && !!hUp, 'aige open --url aige://open?project=… 拉起了 Core（pid ' + hUp?.pid + '）');
corePids.add(hUp?.pid);
const bad = spawnSync(process.execPath, [cli, 'open', '--url', 'aige://open?project=' + encodeURIComponent(home)], { env, encoding: 'utf8' });
check(bad.status !== 0 && bad.stderr.includes('project.json'), '指向非项目目录的链接被拒绝');
await api('POST', '/api/stop', { project: dir });
if (process.platform !== 'win32' || values['skip-protocol']) console.log('  - 跳过注册表测试');
else {
  const st = spawnSync(process.execPath, [cli, 'protocol', 'status'], { env, encoding: 'utf8' });
  if (st.status !== 0 && /reg\.exe/.test(st.stderr)) console.log('  - 跳过注册表测试：' + st.stderr.split('\n')[0].trim() + '（需要在能运行 reg.exe 的环境里执行 node tools/e2e-launcher.mjs）');
  else {
    const before = st.stdout.trim();
    const prevCmd = /^已注册 aige:\/\/ 链接：(.+)$/.exec(before)?.[1] ?? null;
    try {
      const ins = spawnSync(process.execPath, [cli, 'protocol', 'install'], { env, encoding: 'utf8' });
      check(ins.status === 0 && ins.stdout.includes('已注册'), 'aige protocol install');
      const stat = spawnSync(process.execPath, [cli, 'protocol', 'status'], { env, encoding: 'utf8' }).stdout;
      check(stat.includes('open --url'), 'protocol status：' + stat.trim());
      execFileSync('cmd.exe', ['/d', '/c', 'start', '""', link], { env, windowsHide: true });
      const up = await waitFor(() => coreUp(dir), 20000, 500);
      check(!!up, 'start aige://open?project=… 拉起了 Core（pid ' + up?.pid + '）');
      corePids.add(up?.pid);
    } finally {
      if (prevCmd) {
        execFileSync('reg.exe', ['add', 'HKCU\\Software\\Classes\\aige\\shell\\open\\command', '/ve', '/d', prevCmd, '/f'], { windowsHide: true });
        console.log('  - 已恢复测试前的 aige:// 注册');
      } else {
        const un = spawnSync(process.execPath, [cli, 'protocol', 'uninstall'], { env, encoding: 'utf8' });
        check(un.status === 0, '测试后卸载 aige:// 注册（恢复原状）');
      }
      const after = spawnSync(process.execPath, [cli, 'protocol', 'status'], { env, encoding: 'utf8' }).stdout.trim();
      check(after === before, '注册表和测试前一致：' + after);
    }
  }
}

check(pageErrors.length === 0, '页面没有未捕获异常' + (pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''));
await browser.close();
await Bm.client.close();
await sleep(1000);
// 结束本测试拉起的 Core
const s = session(dir);
if (s) corePids.add(s.pid);
for (const pid of corePids) if (pid && alive(pid)) { try { process.kill(pid); } catch { /* 已退出 */ } }
await sleep(500);
check(![...corePids].some((pid) => pid && alive(pid)), '测试拉起的 Core 都已结束');
check(!(await ping()), '启动器随 MCP 退出而关闭');
console.log(failures ? '\n失败 ' + failures + ' 项（通过 ' + passed + ' 项）' : '\n全部通过（' + passed + ' 项）');
process.exit(failures ? 1 : 0);
