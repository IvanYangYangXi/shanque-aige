// 分享（docs/16）：index.html 分享卡片 meta、二维码、图片裁剪、五个渠道的产物和检查、Core RPC（project.share 任务、share.serve、share.qr）。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { coverFit, cropToAspect, decodeImage, encodeJpeg, imageSize, placeholderCover } from '@aige/asset-convert';
import { buildWeb, checkMiniProgram, createProject, decorateIndexHtml, ProjectService, qrPng, readZip, runShare, startCore, type CoreServer } from '@aige/editor-core';

const TEMPLATE = path.resolve(__dirname, '../../../templates/blank-3d');
const PLAYER_HTML = path.resolve(__dirname, '../../player/index.html');

let tmp: string;
let playerDir: string;
/** 引擎构建过 net-server.mjs 时，Core RPC 用例也验证联机分享版；没构建过就验证友好的报错 */
let netServerReady = false;
beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'aige-share-'));
  playerDir = path.join(tmp, 'ui', 'player');
  await fs.mkdir(playerDir, { recursive: true });
  const engineServer = path.resolve(__dirname, '../../../packages/cli/dist/net-server.mjs');
  netServerReady = await fs.stat(engineServer).then(() => true, () => false);
  if (netServerReady) {
    await fs.mkdir(path.join(tmp, 'cli', 'dist'), { recursive: true });
    await fs.copyFile(engineServer, path.join(tmp, 'cli', 'dist', 'net-server.mjs'));
  }
  await fs.copyFile(PLAYER_HTML, path.join(playerDir, 'index.html'));
  await fs.writeFile(path.join(playerDir, 'player.js'), '// player');
  await fs.writeFile(path.join(playerDir, 'share.js'), '// share page');
  await fs.writeFile(path.join(playerDir, 'share-shim.js'), '// shim');
});
afterAll(async () => { await fs.rm(tmp, { recursive: true, force: true }).catch(() => {}); });

async function newProject(name: string, displayName = '分享测试'): Promise<ProjectService> {
  const dir = path.join(tmp, name);
  await createProject({ templateDir: TEMPLATE, dest: dir, name, displayName });
  return ProjectService.open(dir);
}

describe('分享卡片和图片', () => {
  it('decorateIndexHtml：标题、描述、og:image、图标、适配脚本；重复调用结果不变；转义', async () => {
    const src = await fs.readFile(PLAYER_HTML, 'utf8');
    const m = { title: '我的<游戏>', description: '好玩 & 简单', publicUrl: null };
    const a = decorateIndexHtml(src, m);
    expect(a).toContain('<title>我的&lt;游戏&gt;</title>');
    expect(a).toContain('<meta property="og:title" content="我的&lt;游戏&gt;">');
    expect(a).toContain('<meta name="description" content="好玩 &amp; 简单">');
    expect(a).toContain('<meta property="og:image" content="cover.jpg">');
    expect(a).toContain('<script src="share-shim.js"></script>');
    expect(a).not.toContain('href="data:,"');
    expect(decorateIndexHtml(a, m)).toBe(a);
    const b = decorateIndexHtml(a, { ...m, publicUrl: 'https://example.com/g' });
    expect(b).toContain('content="https://example.com/g/cover.jpg"');
    expect(b).toContain('<meta property="og:url" content="https://example.com/g/">');
    expect(b.match(/aige-share:begin/g)?.length).toBe(2);
    expect(b.indexOf('share-shim.js')).toBeLessThan(b.indexOf('player.js'));
  });

  it('qrPng：离线生成的二维码是正方形黑白 PNG，长链接版本更大', () => {
    const a = decodeImage(qrPng('https://example.com/a'))!;
    const b = decodeImage(qrPng('https://example.com/' + 'x'.repeat(200)))!;
    expect(a.width).toBe(a.height);
    expect(b.width).toBeGreaterThan(a.width);
    let dark = 0;
    for (let i = 0; i < a.data.length; i += 4) if (a.data[i] === 0) dark++;
    expect(dark).toBeGreaterThan(100);
    expect(a.data[0]).toBe(255); // 四周白边
  });

  it('coverFit / cropToAspect：按比例居中裁剪再缩放，小图放大；JPEG 能解回来', () => {
    const src = placeholderCover(1280, 720, 'x');
    expect(cropToAspect(src, 1).width).toBe(720);
    const c = coverFit(src, 1200, 630);
    expect([c.width, c.height]).toEqual([1200, 630]);
    const up = coverFit(placeholderCover(100, 100, 'y'), 300, 400);
    expect([up.width, up.height]).toEqual([300, 400]);
    const j = encodeJpeg(c, 80);
    expect(imageSize(j)).toMatchObject({ width: 1200, height: 630, format: 'jpeg' });
  });
});

describe('runShare（五个渠道）', () => {
  it('web：Web 构建 + 分享文件 + 包体积报告，设置写回 settings/share.json；再次分享带上链接', async () => {
    const p = await newProject('web1');
    try {
      const deps = { project: p, playerDir, build: (o: { outDir: string }) => buildWeb(p, { playerDir, outDir: o.outDir }) };
      const r = await runShare(deps, { target: 'web', description: '一句话介绍' });
      expect(r.outDir).toBe(path.join(p.root, 'build', 'share', 'web'));
      expect(r.checks.every((c) => c.ok)).toBe(true);
      expect(r.cover.source).toBe('placeholder');
      for (const f of ['index.html', 'cover.jpg', 'icon-512.png', 'icon-192.png', 'apple-touch-icon.png', 'favicon.png', 'manifest.webmanifest', 'share.html', 'share.js', 'share-shim.js', 'share-report.json', 'game.json']) {
        await expect(fs.stat(path.join(r.outDir, f))).resolves.toBeTruthy();
      }
      expect(imageSize(await fs.readFile(path.join(r.outDir, 'cover.jpg')))).toMatchObject({ width: 1200, height: 630 });
      expect(r.size!.files).toBeGreaterThan(10);
      expect(r.size!.byCategory['运行时']!.files).toBe(3);
      expect(r.userSteps.join('\n')).toContain('明确同意');
      expect(JSON.parse(await fs.readFile(path.join(p.root, 'settings/share.json'), 'utf8'))).toEqual({ description: '一句话介绍' });
      // 校验文件放进 settings/share-files/ 会复制到网站根目录
      await fs.mkdir(path.join(p.root, 'settings/share-files'), { recursive: true });
      await fs.writeFile(path.join(p.root, 'settings/share-files/MP_verify_abc.txt'), 'abc');
      const r2 = await runShare(deps, { target: 'wechat-link', publicUrl: 'https://example.com/game/' });
      expect(r2.outDir).toBe(r.outDir);
      expect(await fs.readFile(path.join(r.outDir, 'MP_verify_abc.txt'), 'utf8')).toBe('abc');
      expect(r2.qr?.[0]?.url).toBe('https://example.com/game/');
      expect(await fs.readFile(path.join(r.outDir, 'index.html'), 'utf8')).toContain('https://example.com/game/cover.jpg');
      expect(r2.warnings.some((w) => w.includes('JS-SDK'))).toBe(true);
      await expect(runShare(deps, { target: 'web', publicUrl: 'ftp://x' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    } finally { await p.close(); }
  });

  it('web-multiplayer：没有 server.mjs 时 VALIDATION_FAILED；有时正常', async () => {
    const p = await newProject('mp1');
    try {
      await expect(runShare({ project: p, playerDir, build: (o) => buildWeb(p, { playerDir, outDir: o.outDir }) }, { target: 'web-multiplayer' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      const r = await runShare({
        project: p, playerDir,
        build: async (o) => { const b = await buildWeb(p, { playerDir, outDir: o.outDir }); await fs.writeFile(path.join(b.outDir, 'server.mjs'), '// server'); await fs.writeFile(path.join(b.outDir, 'package.json'), '{}'); return b; },
      }, { target: 'web-multiplayer' });
      expect(r.outDir.endsWith('web-multiplayer')).toBe(true);
      expect(r.size!.byCategory['联机服务']!.files).toBe(2);
      expect(r.say[0]).toContain('node server.mjs');
    } finally { await p.close(); }
  });

  it('wechat-miniprogram：原生工程结构、web-view 指向 https 链接、分享图 5:4；没有链接时提示先发布网页版', async () => {
    const p = await newProject('wx1');
    try {
      const deps = { project: p, playerDir, build: () => { throw new Error('不需要构建'); } };
      const r0 = await runShare(deps, { target: 'wechat-miniprogram' });
      expect(r0.checks.find((c) => c.id === 'mp-url')!.ok).toBe(false);
      expect(await fs.readFile(path.join(r0.outDir, 'config.js'), 'utf8')).toContain('gameUrl: ""');
      const r = await runShare(deps, { target: 'wechat-miniprogram', publicUrl: 'https://example.com/g/', appId: 'wx1234567890abcdef' });
      expect(r.checks.every((c) => c.ok)).toBe(true);
      expect(JSON.parse(await fs.readFile(path.join(r.outDir, 'project.config.json'), 'utf8')).appid).toBe('wx1234567890abcdef');
      expect(imageSize(await fs.readFile(path.join(r.outDir, 'images/share.jpg')))).toMatchObject({ width: 500, height: 400 });
      // 坏掉的工程能被检查出来
      await fs.rm(path.join(r.outDir, 'pages/fallback/fallback.wxml'));
      expect((await checkMiniProgram(r.outDir)).find((c) => c.id === 'mp-pages')!.ok).toBe(false);
    } finally { await p.close(); }
  });

  it('xiaohongshu：卡片 ZIP 根目录 index.html、图标 1:1、封面 3:4、草稿；名称超过 14 个字符时给建议不静默通过', async () => {
    const p = await newProject('xhs1', '一个名字特别特别特别长的小游戏项目');
    try {
      const deps = { project: p, playerDir, build: () => { throw new Error('卡片模式不需要构建'); } };
      const r = await runShare(deps, { target: 'xiaohongshu', publicUrl: 'https://example.com/g/' });
      const names = readZip(await fs.readFile(r.publishDir!)).map((e) => e.name).sort();
      expect(names).toEqual(['cover.jpg', 'index.html', 'qr.png']);
      const dir = path.dirname(r.publishDir!);
      const icon = imageSize(await fs.readFile(path.join(dir, 'icon.png')))!;
      const cover = imageSize(await fs.readFile(path.join(dir, 'cover.jpg')))!;
      expect(icon.width).toBe(icon.height);
      expect(cover.width * 4).toBe(cover.height * 3);
      const submit = JSON.parse(await fs.readFile(path.join(dir, 'submit.draft.json'), 'utf8'));
      expect(submit.appName.length).toBeLessThanOrEqual(14);
      expect(r.warnings.some((w) => w.includes('超过上限'))).toBe(true);
      expect(r.checks.every((c) => c.ok)).toBe(true);
      const html = await fs.readFile(path.join(dir, 'package/index.html'), 'utf8');
      expect(html).not.toMatch(/(src|href)="https?:/);
      await expect(runShare(deps, { target: 'xiaohongshu', version: '1.02.0' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    } finally { await p.close(); }
  });
});

describe('Core RPC', () => {
  let core: CoreServer;
  let ws: WebSocket;
  let seq = 0;
  const pending = new Map<number, (m: any) => void>();
  const call = <T = any>(method: string, params: unknown = {}): Promise<T> => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (m) => (m.error ? reject(Object.assign(new Error(m.error.message), { code: m.error.data?.code })) : resolve(m.result)));
    ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  });
  beforeAll(async () => {
    const dir = path.join(tmp, 'rpc1');
    await createProject({ templateDir: TEMPLATE, dest: dir, name: 'rpc1', displayName: 'RPC 分享' });
    core = await startCore({ projectDir: dir, uiDir: path.join(tmp, 'ui'), writeSessionFile: false });
    ws = new WebSocket('ws://127.0.0.1:' + core.port + '/ws?role=agent&token=' + core.token);
    await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
    ws.on('message', (d) => { const m = JSON.parse(d.toString()); if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)!(m); pending.delete(m.id); } });
  });
  afterAll(async () => { ws?.close(); await core?.stop(); });

  it('project.share 是长任务：wait 内结束直接带结果；share.serve 本机试玩；share.qr；share.status', async () => {
    const r = await call<{ job: { status: string; kind: string; result: { outDir: string; checks: { ok: boolean }[] } } }>('project.share', { target: 'web', wait: 30000 });
    expect(r.job.kind).toBe('project_share');
    expect(r.job.status).toBe('done');
    expect(r.job.result.checks.every((c) => c.ok)).toBe(true);
    const last = JSON.parse(await fs.readFile(path.join(core.project.root, '.aige/last-build.json'), 'utf8'));
    expect(last.outDir).toBe(r.job.result.outDir);
    const s = await call<{ url: string; qr: string; lan: boolean }>('share.serve', {});
    expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(s.qr.startsWith('data:image/png;base64,')).toBe(true);
    const html = await (await fetch(s.url)).text();
    expect(html).toContain('og:image');
    expect((await fetch(s.url + 'manifest.webmanifest')).headers.get('content-type')).toContain('manifest');
    const st = await call<{ local: { url: string } | null; targets: string[] }>('share.status');
    expect(st.local?.url).toBe(s.url);
    expect(st.targets).toHaveLength(5);
    expect((await call<{ stopped: boolean }>('share.stopServe')).stopped).toBe(true);
    const q = await call<{ qr: string }>('share.qr', { url: 'https://example.com' });
    expect(q.qr.startsWith('data:image/png')).toBe(true);
    await expect(call('project.share', { target: 'nope' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    // 联机功能合并后，引擎构建过 net-server.mjs 的话，Core 的联机分享版应该成功
    const mp = await call<{ job: { status: string; result?: { outDir: string }; error?: { code: string } } }>('project.share', { target: 'web-multiplayer', wait: 30000 });
    if (netServerReady) {
      expect(mp.job.status, JSON.stringify(mp.job)).toBe('done');
      expect(mp.job.result?.outDir).toContain('web-multiplayer');
    } else {
      expect(mp.job.error?.code).toBe('NOT_FOUND');
    }
  });
});
