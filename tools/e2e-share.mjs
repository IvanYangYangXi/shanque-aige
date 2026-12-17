// 分享车道自测（真实 MCP stdio + Playwright/Edge 手机仿真 + 小红书小工具本地模拟器）：
//   1. 四个模板各自：打开编辑器 → project_share(web)（封面取编辑器截图）→ 静态服务 + 手机仿真打开 0 报错、meta / 封面 / 图标 / 二维码页
//      → project_share(wechat-link) → 微信 UA 打开：自动改用 WebGL2、音频解锁、转发提示、0 报错；
//   2. wechat-miniprogram：工程结构校验（JSON、页面、lazyCodeLoading、web-view 链接、分享图）；
//   3. xiaohongshu：代码包结构校验（ZIP 根目录 index.html、大小、图标 1:1、封面 3:4、名称简介 ≤ 14）+ redapp dev 本地模拟器加载卡片；
//      游戏整包（xhsMode=game）在模拟器里被 CSP 拦下 WebAssembly（记录为已知限制）；
//   4. web-multiplayer：联机构建（net 车道没合并时返回 VALIDATION_FAILED，记为跳过）；
//   5. 编辑器“分享”对话框：选渠道 → 一键构建 → 本机试玩二维码。
// 结束时关掉本测试启动的 Core、静态服务、模拟器进程。
// 用法：node tools/e2e-share.mjs [--root <项目父目录>] [--templates blank-3d,platformer-2d] [--redapp <redapp 所在 npm prefix>] [--skip-sim]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createReadStream, existsSync, readFileSync, promises as fs } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { inflateRawSync } from 'node:zlib';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' }, shots: { type: 'string' }, playwright: { type: 'string' }, templates: { type: 'string' }, redapp: { type: 'string' }, 'skip-sim': { type: 'boolean' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-share'));
const shots = path.resolve(values.shots ?? path.join(root, '_shots'));
const pwDir = values.playwright ?? 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core';
const { chromium, devices } = createRequire(import.meta.url)(pwDir);
const TEMPLATES = (values.templates ?? 'blank-3d,roguelike-hades,tower-defense,platformer-2d').split(',');
const redappPrefix = path.resolve(values.redapp ?? path.join(root, '_redapp'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0, passed = 0, skipped = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passed++; else failures++; return cond; };
const skip = (msg) => { console.log('  - 跳过：' + msg); skipped++; };

const home = path.join(root, '_e2e-home-' + Date.now().toString(36));
await fs.mkdir(shots, { recursive: true });
const env = { ...process.env, AIGE_USER_DIR: home, AIGE_LOG_DIR: path.join(home, 'logs') };

function readZip(buf) {
  const out = [];
  let p = 0;
  while (p + 4 <= buf.length && buf.readUInt32LE(p) === 0x04034b50) {
    const method = buf.readUInt16LE(p + 8), size = buf.readUInt32LE(p + 18), nl = buf.readUInt16LE(p + 26), xl = buf.readUInt16LE(p + 28);
    const name = buf.subarray(p + 30, p + 30 + nl).toString('utf8');
    const s = p + 30 + nl + xl;
    out.push({ name, data: method === 8 ? inflateRawSync(buf.subarray(s, s + size)) : buf.subarray(s, s + size) });
    p = s + size;
  }
  return out;
}

/** png / jpg 尺寸 */
function imgSize(b) {
  if (b[0] === 0x89 && b[1] === 0x50) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), fmt: 'png' };
  if (b[0] === 0xff && b[1] === 0xd8) {
    let p = 2;
    while (p < b.length) {
      if (b[p] !== 0xff) { p++; continue; }
      const m = b[p + 1], len = b.readUInt16BE(p + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b.readUInt16BE(p + 7), h: b.readUInt16BE(p + 5), fmt: 'jpeg' };
      p += 2 + len;
    }
  }
  return null;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.glb': 'model/gltf-binary', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm' };
function serve(dir) {
  const srv = http.createServer(async (req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const abs = path.join(dir, rel.endsWith('/') ? rel + 'index.html' : rel);
    try { const st = await fs.stat(abs); res.writeHead(200, { 'content-type': MIME[path.extname(abs)] ?? 'application/octet-stream', 'content-length': st.size }); createReadStream(abs).pipe(res); }
    catch { res.writeHead(404); res.end(); }
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ url: 'http://127.0.0.1:' + srv.address().port + '/', close: () => srv.close() })));
}

const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore', env });
const client = new Client({ name: 'aige-e2e-share', version: '0.1.0' });
await client.connect(transport);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const body = JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
  body.images = r.content.filter((c) => c.type === 'image');
  return body;
};
const tools = (await client.listTools()).tools;
const shareTool = tools.find((t) => t.name === 'project_share');
check(!!shareTool && JSON.stringify(shareTool.inputSchema).includes('xiaohongshu'), 'MCP 工具包含 project_share（共 ' + tools.length + ' 个），target 有 5 个渠道');

const browser = await chromium.launch({ channel: 'msedge', args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--autoplay-policy=user-gesture-required'] });
const projects = [];
// 无论测试怎样结束（包括中途抛错），都结束本测试启动的 Core（每个项目的 .aige/session.json 里的 pid）
let killed = 0;
const killCores = () => {
  for (const d of projects.splice(0)) {
    try { const s = JSON.parse(readFileSync(path.join(d, '.aige', 'session.json'), 'utf8')); process.kill(s.pid); killed++; } catch { /* 已退出 */ }
  }
};
process.on('exit', killCores);
const WECHAT_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UQ1A.240105.004; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.193 Mobile Safari/537.36 XWEB/1220067 MMWEBSDK/20240404 MMWEBID/1234 MicroMessenger/8.0.49.2600(0x28003133) WeChat/arm64 Weixin NetType/WIFI Language/zh_CN ABI/arm64';

/** 手机仿真打开网页版，等运行 60 帧，返回统计、报错和适配脚本状态 */
async function openMobile(url, { wechat = false, shot } = {}) {
  const ctx = await browser.newContext({ ...devices['Pixel 7'], ...(wechat ? { userAgent: WECHAT_UA } : {}) });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url);
  let ok = true;
  try { await page.waitForFunction(() => window.__aigePlayer?.stats().running && window.__aigePlayer.stats().frame > 60, null, { timeout: 60000 }); } catch { ok = false; }
  await page.touchscreen.tap(200, 300).catch(() => {});
  await sleep(600);
  const stats = await page.evaluate(() => window.__aigePlayer?.stats() ?? null);
  const share = await page.evaluate(() => window.__aigeShare?.info() ?? null);
  const tip = await page.locator('#aige-share-tip').count();
  const finalUrl = page.url();
  if (shot) await page.screenshot({ path: shot });
  await ctx.close();
  return { ok, stats, share, tip, errors, finalUrl };
}

for (const tpl of TEMPLATES) {
  console.log('\n== 模板 ' + tpl + ' ==');
  const name = 'share-' + tpl.replace(/[^a-z0-9]/g, '') + '-' + Date.now().toString(36);
  const created = await call('project_create', { name, displayName: '分享自测 ' + tpl, template: tpl });
  if (!check(created.ok, 'project_create(template=' + tpl + ')' + (created.ok ? '' : '：' + JSON.stringify(created.error)))) continue;
  const dir = created.data.path;
  projects.push(dir);
  const sc = await call('script_check', {});
  check(sc.ok && (sc.data?.errors ?? 0) === 0, 'script_check 0 错误');
  // 编辑器打开着时封面取视口截图
  const ep = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await ep.goto(created.data.url);
  await ep.waitForSelector('.conn.open', { timeout: 30000 });
  await ep.waitForFunction(() => window.__aige?.state().stats.fps > 0, null, { timeout: 60000 });
  await sleep(2500);

  const t0 = Date.now();
  const w = await call('project_share', { target: 'web', description: tpl + ' 的分享自测' });
  if (!check(w.ok && w.data.target === 'web', 'project_share(web)：' + (w.ok ? (Date.now() - t0) + 'ms，' + w.data.size.files + ' 个文件，' + (w.data.size.bytes / 1048576).toFixed(2) + ' MB（gzip ' + (w.data.size.gzipBytes / 1048576).toFixed(2) + ' MB）' : JSON.stringify(w.error)))) { await ep.close(); continue; }
  const out = w.data.outDir;
  check(w.data.cover.source === 'editor', '封面来自编辑器视口截图（' + w.data.cover.source + '）');
  const failed = w.data.checks.filter((c) => !c.ok);
  check(failed.length === 0, '检查全部通过（' + w.data.checks.length + ' 项）' + (failed.length ? '：' + failed.map((c) => c.detail).join('；') : ''));
  const html = await fs.readFile(path.join(out, 'index.html'), 'utf8');
  check(/<meta property="og:title" content="分享自测/.test(html) && /og:image" content="cover\.jpg"/.test(html) && /name="description" content="[^"]*分享自测/.test(html) && /share-shim\.js/.test(html), 'index.html 有标题、描述、og:image、适配脚本');
  const cover = imgSize(await fs.readFile(path.join(out, 'cover.jpg')));
  const icon = imgSize(await fs.readFile(path.join(out, 'icon-512.png')));
  check(cover?.w === 1200 && cover.h === 630 && cover.fmt === 'jpeg' && icon?.w === 512 && icon.h === 512, '封面 ' + cover?.w + '×' + cover?.h + ' jpg、图标 ' + icon?.w + '×' + icon?.h + ' png');
  check(existsSync(path.join(out, 'share.html')) && existsSync(path.join(out, 'share.js')) && existsSync(path.join(out, 'manifest.webmanifest')) && existsSync(path.join(out, 'share-report.json')), '有二维码页、清单、包体积报告');
  check(w.hints?.next?.some((n) => n.includes('发布为应用')) && w.data.userSteps.some((s) => s.includes('明确同意')), 'hints.next 提示发布为应用，userSteps 说明发布要用户同意');

  const srv = await serve(out);
  const m = await openMobile(srv.url, { shot: path.join(shots, tpl + '-mobile.png') });
  check(m.ok && m.stats?.mode === 'static' && m.errors.length === 0 && m.stats.errors === 0, '手机仿真（Pixel 7）运行网页版：' + (m.stats ? m.stats.backend + '，' + m.stats.fps + 'fps' : '没有运行') + (m.errors.length ? '；报错：' + m.errors.slice(0, 3).join(' | ') : '，0 报错'));
  check(m.share && !m.share.wechat && !m.share.backendForced && m.share.unlocked, '非微信浏览器不改渲染后端，触摸后音频已解锁');
  // 分享页：二维码
  const sp = await browser.newPage({ viewport: { width: 420, height: 860 } });
  await sp.goto(srv.url + 'share.html');
  await sp.waitForFunction(() => window.__aigeSharePage?.qr?.startsWith('data:image/'), null, { timeout: 10000 }).catch(() => {});
  const spInfo = await sp.evaluate(() => ({ ...window.__aigeSharePage, qrW: document.getElementById('qr')?.naturalWidth ?? 0 }));
  check(spInfo.gameUrl === srv.url && spInfo.qrW > 100, '二维码页显示本页链接的二维码（' + spInfo.qrW + 'px）');
  if (tpl === TEMPLATES[0]) await sp.screenshot({ path: path.join(shots, 'share-page.png') });
  await sp.close();
  srv.close();

  const wl = await call('project_share', { target: 'wechat-link' });
  check(wl.ok && wl.data.outDir === out && wl.data.warnings.some((x) => x.includes('JS-SDK')), 'project_share(wechat-link) 用同一个目录，并说明微信卡片规则' + (wl.ok ? '' : '：' + JSON.stringify(wl.error)));
  const srv2 = await serve(out);
  const wx = await openMobile(srv2.url, { wechat: true, shot: path.join(shots, tpl + '-wechat.png') });
  check(wx.ok && wx.errors.length === 0 && wx.stats?.errors === 0 && /webgl/i.test(wx.stats?.backend ?? ''), '微信 UA 打开：' + (wx.stats?.backend ?? '没有运行') + '，' + (wx.errors.length ? '报错：' + wx.errors.slice(0, 3).join(' | ') : '0 报错'));
  check(wx.share?.wechat && wx.share.backendForced && /backend=webgl2/.test(wx.finalUrl) && wx.tip === 1 && wx.share.unlocked, '微信适配：自动改用 WebGL2、显示“发送给朋友”提示、音频解锁（AudioContext ' + wx.share?.contexts + ' 个）');
  srv2.close();
  await ep.close();
}

const main = projects[0];
if (main) {
  console.log('\n== 微信小程序 ==');
  await call('project_open', { path: main });
  const mp = await call('project_share', { target: 'wechat-miniprogram', publicUrl: 'https://example.com/aige-share-e2e/' });
  check(mp.ok, 'project_share(wechat-miniprogram)' + (mp.ok ? '' : '：' + JSON.stringify(mp.error)));
  if (mp.ok) {
    const d = mp.data.outDir;
    const bad = mp.data.checks.filter((c) => !c.ok).map((c) => c.id);
    check(bad.length === 1 && bad[0] === 'mp-appid', '小程序检查：只有 AppID 未填写（' + mp.data.checks.length + ' 项，未通过 ' + bad.join('、') + '）');
    const app = JSON.parse(await fs.readFile(path.join(d, 'app.json'), 'utf8'));
    const cfg = JSON.parse(await fs.readFile(path.join(d, 'project.config.json'), 'utf8'));
    check(app.pages.length === 2 && app.lazyCodeLoading === 'requiredComponents' && cfg.compileType === 'miniprogram' && cfg.miniprogramRoot === './' && !('libVersion' in cfg), 'app.json / project.config.json 符合原生工程约束');
    check(readFileSync(path.join(d, 'pages/index/index.wxml'), 'utf8').includes('<web-view') && readFileSync(path.join(d, 'config.js'), 'utf8').includes('https://example.com/aige-share-e2e/'), 'index 页是 web-view，config.js 指向发布链接');
    const sh = imgSize(await fs.readFile(path.join(d, 'images/share.jpg')));
    check(sh?.w === 500 && sh.h === 400, '分享图 500×400（5:4）');
    check(!existsSync(path.join(main, 'build/share/web/project.config.json')) && !existsSync(path.join(main, 'build/share/web/app.json')), '网页版目录里没有小程序文件（发布网页版不会被识别成小程序）');
    check(mp.hints?.next?.some((n) => n.includes('应用卡')), 'hints.next：按小程序流程注册应用卡预览');
  }

  console.log('\n== 小红书小工具 ==');
  const xs = await call('project_share', { target: 'xiaohongshu', publicUrl: 'https://example.com/aige-share-e2e/', appName: '分享自测小游戏', slogan: '点开就能玩' });
  check(xs.ok, 'project_share(xiaohongshu)' + (xs.ok ? '' : '：' + JSON.stringify(xs.error)));
  let pkgDir = null;
  if (xs.ok) {
    const bad = xs.data.checks.filter((c) => !c.ok);
    check(bad.length === 0, '代码包检查全部通过（' + xs.data.checks.length + ' 项）' + (bad.length ? '：' + bad.map((c) => c.detail).join('；') : ''));
    const zip = await fs.readFile(xs.data.publishDir);
    const entries = readZip(zip).map((e) => e.name);
    check(entries.includes('index.html') && entries.every((n) => !n.includes('/') || !n.startsWith('package/')) && zip.length <= 10 * 1048576, 'ZIP 根目录直接有 index.html（' + entries.join('、') + '，' + (zip.length / 1024).toFixed(0) + ' KB）');
    const d = path.dirname(xs.data.publishDir);
    const ic = imgSize(await fs.readFile(path.join(d, 'icon.png')));
    const cv = imgSize(await fs.readFile(path.join(d, 'cover.jpg')));
    check(ic?.w === ic?.h && cv && cv.w * 4 === cv.h * 3, '图标 ' + ic?.w + '×' + ic?.h + '、封面 ' + cv?.w + '×' + cv?.h + '（3:4）');
    const submit = JSON.parse(await fs.readFile(path.join(d, 'submit.draft.json'), 'utf8'));
    check(submit.appName === '分享自测小游戏' && submit.slogan === '点开就能玩' && submit.version === '1.0.0' && Array.isArray(submit.categories) && Array.isArray(submit.authorizations), 'submit 草稿：名称 ' + submit.appName.length + '/14、简介 ' + submit.slogan.length + '/14、版本 1.0.0');
    pkgDir = path.join(d, 'package');
  }
  // 小工具模拟器（redapp dev，不登录、不上传）
  const redappCmd = path.join(redappPrefix, 'npm', process.platform === 'win32' ? 'redapp.cmd' : 'redapp');
  if (values['skip-sim']) skip('小工具模拟器（--skip-sim）');
  else if (!existsSync(redappCmd)) skip('小工具模拟器：没有找到 ' + redappCmd + '（按 redapp-cli 的 ensure-cli 安装到这个 npm prefix）');
  else if (pkgDir) {
    const simEnv = { ...process.env, npm_config_prefix: path.join(redappPrefix, 'npm'), npm_config_cache: path.join(redappPrefix, 'cache'), SKILLHUB_UPLOAD_HOME: path.join(redappPrefix, 'home'), PATH: path.join(redappPrefix, 'npm') + path.delimiter + process.env.PATH };
    const runSim = async (dir, label, inspect) => {
      const child = spawn(redappCmd, ['dev', '--dir', dir, '--no-open', '--agent'], { env: simEnv, shell: true, windowsHide: true });
      let outText = '';
      const url = await new Promise((resolve) => {
        const to = setTimeout(() => resolve(null), 120000);
        const on = (b) => { outText += b; const m = /RESULT_JSON:(\{.*\})/.exec(outText); if (m) { try { const j = JSON.parse(m[1]); if (j.status === 'ready') { clearTimeout(to); resolve(j.data.url); } } catch { /* 还没输出完整 */ } } };
        child.stdout.on('data', on); child.stderr.on('data', on);
      });
      try {
        if (!check(!!url, label + '：redapp dev 就绪 ' + (url ?? outText.slice(-300)))) return;
        const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
        const logs = [];
        page.on('console', (m) => logs.push(m.text()));
        await page.goto(url);
        let frame = null;
        for (let i = 0; i < 40 && !frame; i++) { await sleep(1000); frame = page.frames().find((f) => /\/app\/[^/]+\/index\.html/.test(f.url())) ?? null; }
        await sleep(8000);
        await inspect(page, frame, logs);
        await page.close();
      } finally {
        if (process.platform === 'win32') { try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* 已退出 */ } }
        else child.kill('SIGTERM');
        await sleep(2000); // 等模拟器释放对代码包目录的监听
      }
    };
    await runSim(pkgDir, '游戏卡片', async (page, frame, logs) => {
      check(!!frame, '模拟器里加载了小工具页面（' + (frame?.url().slice(0, 90) ?? '没有找到') + '）');
      if (!frame) return;
      const info = await frame.evaluate(() => ({ h1: document.querySelector('h1')?.textContent, cover: document.querySelector('img.cover')?.naturalWidth ?? 0, qr: document.querySelector('img.qr')?.naturalWidth ?? 0, play: !!document.getElementById('play') }));
      const csp = logs.filter((l) => /Content Security Policy|violates/i.test(l));
      check(info.h1?.startsWith('分享自测') && info.cover > 0 && info.qr > 0 && info.play && csp.length === 0, '卡片在模拟器里正常显示：标题「' + info.h1 + '」、封面 ' + info.cover + 'px、二维码 ' + info.qr + 'px、开始按钮，CSP 报错 ' + csp.length + ' 条');
      await page.screenshot({ path: path.join(shots, 'xhs-card-simulator.png') });
    });
    const xg = await call('project_share', { target: 'xiaohongshu', xhsMode: 'game' });
    const wasmCheck = xg.data?.checks?.find((c) => c.id === 'xhs-wasm');
    check(xg.ok && wasmCheck && !wasmCheck.ok, '游戏整包（xhsMode=game）：检查指出需要 WebAssembly（' + (wasmCheck?.detail ?? JSON.stringify(xg.error)) + '）');
    if (xg.ok) await runSim(path.join(path.dirname(xg.data.publishDir), 'package'), '游戏整包', async (page, frame, logs) => {
      const blocked = logs.some((l) => /WebAssembly/.test(l) && /Content Security Policy|unsafe-eval/.test(l));
      const st = frame ? await frame.evaluate(() => window.__aigePlayer?.stats() ?? null).catch(() => null) : null;
      check(blocked && !st?.running, '已知限制复现：小工具 CSP 拦下 WebAssembly，游戏整包无法运行（running=' + st?.running + '）');
      await page.screenshot({ path: path.join(shots, 'xhs-game-simulator.png') });
    });
  }

  console.log('\n== 联机网页版 ==');
  const mpw = await call('project_share', { target: 'web-multiplayer' });
  if (mpw.ok) {
    check(existsSync(path.join(mpw.data.outDir, 'server.mjs')) && existsSync(path.join(mpw.data.outDir, 'package.json')), 'project_share(web-multiplayer) 产出 server.mjs、package.json');
  } else if (mpw.error?.code === 'VALIDATION_FAILED' && /server\.mjs/.test(mpw.error.message)) {
    skip('联机构建（多人联机功能还没有合并：' + mpw.error.message + '）');
  } else check(false, 'project_share(web-multiplayer)：' + JSON.stringify(mpw.error));

  console.log('\n== 编辑器“分享”对话框 ==');
  const op = await call('project_open', { path: main });
  const ep = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await ep.goto(op.data.url);
  await ep.waitForSelector('.conn.open', { timeout: 30000 });
  await ep.click('button[title^="分享给好友"]');
  await ep.waitForSelector('.share-dialog', { timeout: 5000 });
  check(await ep.locator('.share-target').count() === 5, '对话框列出 5 个渠道');
  const prefill = await ep.locator('.share-fields input').nth(2).inputValue();
  check(prefill === 'https://example.com/aige-share-e2e/', '已发布的链接从 settings/share.json 预填');
  await ep.click('.share-target[data-target="wechat-link"]');
  await ep.click('.share-build');
  await ep.waitForSelector('.share-result, .share-err', { timeout: 120000 });
  const dlgErr = await ep.locator('.share-err').count() ? await ep.locator('.share-err').textContent() : null;
  check(!dlgErr, '对话框构建没有报错' + (dlgErr ? '：' + dlgErr : ''));
  const okCount = await ep.locator('.share-checks .ok').count();
  const badCount = await ep.locator('.share-checks .bad').count();
  check(okCount >= 5 && badCount === 0, '一键构建完成：检查 ' + okCount + ' 项通过、' + badCount + ' 项未通过');
  check((await ep.locator('.share-say .share-quote').first().textContent())?.includes('发布为应用'), '显示要在已连接山雀的 Agent 中说的话：' + (await ep.locator('.share-say .share-quote').first().textContent()));
  check(await ep.locator('.share-qr img[alt="分享链接二维码"]').count() === 1, '显示已发布链接的二维码');
  await ep.click('.share-qr button:has-text("本机试玩")');
  await ep.waitForSelector('.share-qr img[alt="试玩二维码"]', { timeout: 10000 });
  const localUrl = await ep.locator('.share-qr a').textContent();
  check(/^http:\/\/127\.0\.0\.1:\d+\/$/.test(localUrl ?? ''), '本机试玩地址和二维码：' + localUrl);
  const lp = await browser.newPage();
  const r = await lp.goto(localUrl);
  check(r?.ok() && (await lp.title()).startsWith('分享自测'), '本机试玩地址能打开（标题「' + (await lp.title()) + '」）');
  await lp.close();
  await ep.screenshot({ path: path.join(shots, 'share-dialog.png') });
  await ep.close();
}

await browser.close();
await client.close();
killCores();
console.log('\n结束 Core 进程 ' + killed + ' 个');
console.log('通过 ' + passed + ' 项' + (skipped ? '，跳过 ' + skipped + ' 项' : '') + (failures ? '，失败 ' + failures + ' 项' : '，全部通过'));
console.log('截图：' + shots);
process.exit(failures ? 1 : 0);