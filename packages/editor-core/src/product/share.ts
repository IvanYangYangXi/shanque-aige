// 分享（docs/16）：把 Web 构建打磨成可以发给好友的版本，并生成微信小程序壳、小红书小工具代码包。
// - web / wechat-link：build/share/web（同一个目录、同一个链接）：分享卡片 meta、封面、图标、二维码页、微信内置浏览器适配脚本、包体积报告；
// - web-multiplayer：build/share/web-multiplayer（联机构建，Node 应用，server.mjs）；
// - wechat-miniprogram：build/share/wechat-miniprogram（web-view 壳，指向已发布的链接；打不开时显示备用页）；
// - xiaohongshu：build/share/xiaohongshu（小工具代码包 ZIP、图标、封面、提交草稿）。
// 这里只生成本地文件，不发布、不上传；发布由用户在 WorkBuddy 里确认后进行。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import qrcode from 'qrcode-generator';
import { coverFit, decodeImage, encodeJpeg, encodePng, flatten, imageSize, placeholderCover, qrToRgba, type Rgba } from '@aige/asset-convert';
import { CoreError } from '../errors';
import { atomicWrite } from '../fsutil';
import type { ProjectService } from '../project';
import { pruneStale, type WebBuildResult } from './web-build';
import { createZip } from './zip';

export const SHARE_TARGETS = ['web', 'web-multiplayer', 'wechat-link', 'wechat-miniprogram', 'xiaohongshu'] as const;
export type ShareTarget = typeof SHARE_TARGETS[number];
/** 分享设置（标题、简介、已发布的链接等），project_share 传入的值会写回这里 */
export const SHARE_SETTINGS_FILE = 'settings/share.json';
/** 这个目录里的文件原样复制到网页版根目录（例如微信业务域名校验文件 MP_verify_xxx.txt） */
export const SHARE_FILES_DIR = 'settings/share-files';
/** Web 构建重建时保留输出目录根下的文件（分享文件随后会重写；不逐个删再写，减少删除次数） */
export const keepShareFiles = (rel: string) => !rel.includes('/');
/** 上次分享时取到的编辑器截图（编辑器没打开时做封面） */
export const LAST_COVER_FILE = '.aige/share-cover.png';
/** 小红书小工具代码包限制（redapp-cli form-limits：ZIP ≤ 10 MiB，解压后 ≤ 30 MiB，根目录直接有 index.html） */
export const XHS_LIMITS = { zipBytes: 10 * 1024 * 1024, unzippedBytes: 30 * 1024 * 1024, nameChars: 14, sloganChars: 14, iconBytes: 5 * 1024 * 1024, coverBytes: 10 * 1024 * 1024 };

export interface ShareSettings {
  title?: string;
  description?: string;
  /** 网页版发布后的链接（“发布为应用”返回的分享链接） */
  publicUrl?: string;
  /** 联机版发布后的链接 */
  multiplayerUrl?: string;
  /** 封面图（相对项目根目录） */
  cover?: string;
  wechat?: { appId?: string };
  xiaohongshu?: { appName?: string; slogan?: string; version?: string };
}

export interface ShareParams {
  target: ShareTarget;
  title?: string;
  description?: string;
  publicUrl?: string;
  multiplayerUrl?: string;
  cover?: string;
  appId?: string;
  appName?: string;
  slogan?: string;
  version?: string;
  /** 小红书：card（游戏卡片，默认）/ game（整个网页版，受小工具 CSP 限制目前跑不起来） */
  xhsMode?: 'card' | 'game';
}

export interface ShareDeps {
  project: ProjectService;
  /** 播放器构建产物目录（share.js、share-shim.js 和 player.js 在一起） */
  playerDir: string;
  /** 调用 Core 的 project.build（同一把构建锁、同一份 last-build 记录） */
  build: (o: { outDir: string; multiplayer?: boolean }) => Promise<WebBuildResult>;
  /** 取一张游戏画面截图（编辑器视口），取不到返回 null */
  screenshot?: () => Promise<Uint8Array | null>;
  progress?: (pct: number, msg: string) => void;
}

export interface SizeReport {
  files: number;
  bytes: number;
  gzipBytes: number;
  byCategory: Record<string, { files: number; bytes: number; gzipBytes: number }>;
  largest: { path: string; bytes: number; gzipBytes: number }[];
}

export interface ShareCheck { id: string; ok: boolean; detail: string }

export interface ShareResult {
  target: ShareTarget;
  /** 产物目录（绝对路径） */
  outDir: string;
  /** 用户发布时要选的目录（web 类：网页版目录；小程序：小程序工程；小红书：代码包 ZIP） */
  publishDir?: string;
  publicUrl: string | null;
  title: string;
  description: string;
  cover: { source: 'param' | 'settings' | 'editor' | 'screenshot' | 'placeholder'; file: string };
  files: string[];
  size?: SizeReport;
  checks: ShareCheck[];
  warnings: string[];
  /** 需要用户自己做的事（扫码、确认发布、填 AppID 等） */
  userSteps: string[];
  /** 在 WorkBuddy 里可以直接说的话 */
  say: string[];
  qr?: { url: string; file: string }[];
  readme: string;
  durationMs: number;
}

const exists = (p: string) => fs.stat(p).then(() => true, () => false);
const readJson = async (p: string): Promise<any> => { try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return null; } };
const rel = (root: string, abs: string) => path.relative(root, abs).split(path.sep).join('/');
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** 按 JavaScript .length 计数（小红书表单就是这么算的） */
export const charCount = (s: string) => s.length;

export function isHttpUrl(s: string): boolean {
  try { const u = new URL(s); return u.protocol === 'https:' || u.protocol === 'http:'; } catch { return false; }
}

/** 二维码 PNG（离线生成，纠错等级 M；文本按 UTF-8 编码） */
export function qrPng(text: string, scale = 8): Uint8Array {
  const q = qrcode(0, 'M');
  q.addData(Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join(''), 'Byte');
  q.make();
  return encodePng(qrToRgba(q.getModuleCount(), (r, c) => q.isDark(r, c), scale, 4));
}

export async function readShareSettings(root: string): Promise<ShareSettings> {
  return (await readJson(path.join(root, SHARE_SETTINGS_FILE))) ?? {};
}

/** 把这次传入的标题、简介、链接等写回 settings/share.json（只写有变化的字段） */
async function saveShareSettings(root: string, cur: ShareSettings, p: ShareParams): Promise<ShareSettings> {
  const next: ShareSettings = JSON.parse(JSON.stringify(cur));
  if (p.title) next.title = p.title;
  if (p.description) next.description = p.description;
  if (p.publicUrl) next.publicUrl = p.publicUrl;
  if (p.multiplayerUrl) next.multiplayerUrl = p.multiplayerUrl;
  if (p.cover) next.cover = p.cover;
  if (p.appId) next.wechat = { ...next.wechat, appId: p.appId };
  if (p.appName || p.slogan || p.version) next.xiaohongshu = { ...next.xiaohongshu, ...(p.appName ? { appName: p.appName } : {}), ...(p.slogan ? { slogan: p.slogan } : {}), ...(p.version ? { version: p.version } : {}) };
  if (JSON.stringify(next) !== JSON.stringify(cur)) await atomicWrite(path.join(root, SHARE_SETTINGS_FILE), JSON.stringify(next, null, 2) + '\n');
  return next;
}

async function walkFiles(dir: string, base = dir): Promise<string[]> {
  const out: string[] = [];
  for (const it of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const abs = path.join(dir, it.name);
    if (it.isDirectory()) out.push(...(await walkFiles(abs, base)));
    else out.push(path.relative(base, abs).split(path.sep).join('/'));
  }
  return out.sort();
}

/** 包体积报告：总大小、gzip 后大小（近似首次加载流量）、按类别汇总、最大的 10 个文件 */
export async function sizeReport(dir: string): Promise<SizeReport> {
  const files = await walkFiles(dir);
  const byCategory: SizeReport['byCategory'] = {};
  const all: SizeReport['largest'] = [];
  let bytes = 0, gz = 0;
  for (const f of files) {
    const data = await fs.readFile(path.join(dir, f));
    const g = /\.(png|jpe?g|webp|ktx2|glb|mp3|ogg|zip)$/i.test(f) ? data.length : gzipSync(data, { level: 6 }).length;
    const cat = /^(player|share|share-shim)\.js$/.test(f) ? '运行时' : f.startsWith('scripts/') ? '项目脚本' : /\.scene\.json$/.test(f) || f.startsWith('project/scenes/') ? '场景' : f.startsWith('project/') ? '资产' : /^(server\.mjs|package\.json)$/.test(f) ? '联机服务' : '页面和分享';
    const c = (byCategory[cat] ??= { files: 0, bytes: 0, gzipBytes: 0 });
    c.files++; c.bytes += data.length; c.gzipBytes += g;
    bytes += data.length; gz += g;
    all.push({ path: f, bytes: data.length, gzipBytes: g });
  }
  all.sort((a, b) => b.bytes - a.bytes);
  return { files: files.length, bytes, gzipBytes: gz, byCategory, largest: all.slice(0, 10) };
}

// ---------- 封面和图标 ----------

interface Images { src: Rgba; source: ShareResult['cover']['source']; file: string }

async function loadCover(d: ShareDeps, settings: ShareSettings, p: ShareParams): Promise<Images> {
  const root = d.project.root;
  const tryFile = async (f: string | undefined, source: Images['source']): Promise<Images | null> => {
    if (!f) return null;
    const abs = path.resolve(root, f);
    const buf = await fs.readFile(abs).catch(() => null);
    if (!buf) { if (source === 'param') throw new CoreError('NOT_FOUND', '封面图不存在：' + f); return null; }
    const img = decodeImage(buf);
    if (!img) throw new CoreError('VALIDATION_FAILED', '封面图只支持 png / jpg：' + f);
    return { src: img, source, file: rel(root, abs) };
  };
  const a = (await tryFile(p.cover, 'param')) ?? (await tryFile(settings.cover, 'settings'));
  if (a) return a;
  const shot = d.screenshot ? await d.screenshot().catch(() => null) : null;
  const img = shot ? decodeImage(shot) : null;
  if (img) {
    // 留一份，编辑器没打开时（命令行、无头）下次分享还能用这张
    await writeImg(path.join(root, LAST_COVER_FILE), encodePng(img)).catch(() => {});
    return { src: img, source: 'editor', file: '编辑器视口截图' };
  }
  const lastCover = await tryFile(LAST_COVER_FILE, 'screenshot').catch(() => null);
  if (lastCover) return { ...lastCover, file: '上次分享时的编辑器截图（' + LAST_COVER_FILE + '）' };
  // 最近一次 run_observe / editor_view 留下的截图
  const dir = path.join(root, '.aige', 'screenshots');
  const shots = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => /\.(png|jpe?g)$/i.test(n)).sort();
  for (const n of shots.reverse().slice(0, 5)) {
    const r = await tryFile(path.join('.aige', 'screenshots', n), 'screenshot').catch(() => null);
    if (r) return r;
  }
  return { src: placeholderCover(1200, 675, d.project.manifest.name), source: 'placeholder', file: '自动生成的占位图' };
}

async function writeImg(abs: string, data: Uint8Array): Promise<void> {
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, data);
}

// ---------- 网页版 ----------

export interface WebMeta { title: string; description: string; publicUrl: string | null; themeColor?: string }

/** 往 index.html 里加分享卡片 meta、图标、清单和适配脚本（重复调用时先去掉上一次加的内容） */
export function decorateIndexHtml(html: string, m: WebMeta): string {
  html = html.replace(/<!-- aige-share:begin -->[\s\S]*?<!-- aige-share:end -->\n?/g, '');
  const abs = (f: string) => (m.publicUrl ? new URL(f, m.publicUrl.endsWith('/') ? m.publicUrl : m.publicUrl + '/').href : f);
  const t = escapeHtml(m.title), d = escapeHtml(m.description);
  const head = [
    '<!-- aige-share:begin -->',
    '<meta name="description" content="' + d + '">',
    '<meta property="og:type" content="website">',
    '<meta property="og:title" content="' + t + '">',
    '<meta property="og:description" content="' + d + '">',
    '<meta property="og:image" content="' + escapeHtml(abs('cover.jpg')) + '">',
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    m.publicUrl ? '<meta property="og:url" content="' + escapeHtml(abs('')) + '">' : '',
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta itemprop="name" content="' + t + '">',
    '<meta itemprop="description" content="' + d + '">',
    '<meta itemprop="image" content="' + escapeHtml(abs('icon-512.png')) + '">',
    '<meta name="theme-color" content="' + (m.themeColor ?? '#111317') + '">',
    '<meta name="apple-mobile-web-app-capable" content="yes">',
    '<meta name="mobile-web-app-capable" content="yes">',
    '<meta name="apple-mobile-web-app-title" content="' + t + '">',
    '<meta name="format-detection" content="telephone=no">',
    '<link rel="icon" type="image/png" href="favicon.png">',
    '<link rel="apple-touch-icon" href="apple-touch-icon.png">',
    '<link rel="manifest" href="manifest.webmanifest">',
    '<script src="share-shim.js"></script>',
    '<!-- aige-share:end -->',
  ].filter(Boolean).join('\n');
  html = html.replace(/<link rel="icon" href="(?:data:,|\.\/shanque-128\.png)">\n?/, '');
  html = html.replace(/<title>[\s\S]*?<\/title>/, '<title>' + t + '</title>\n' + head);
  // 微信老版本取正文第一张 ≥ 300px 的图片做分享缩略图（新版本不保证，见 docs/16）
  html = html.replace(/<body>\n?/, '<body>\n<!-- aige-share:begin -->\n<img src="icon-512.png" alt="" width="512" height="512" style="position:absolute;width:1px;height:1px;opacity:0;pointer-events:none">\n<!-- aige-share:end -->\n');
  return html;
}

function sharePageHtml(m: WebMeta): string {
  const t = escapeHtml(m.title), d = escapeHtml(m.description);
  return '<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>分享 · ' + t + '</title>\n' +
    '<meta property="og:title" content="' + t + '">\n<meta property="og:description" content="' + d + '">\n<meta property="og:image" content="cover.jpg">\n<link rel="icon" type="image/png" href="favicon.png">\n' +
    '<style>body{margin:0;background:#111317;color:#d8dde6;font:15px/1.6 system-ui,"Microsoft YaHei",sans-serif;display:flex;justify-content:center}main{max-width:520px;padding:20px;text-align:center}img.cover{width:100%;border-radius:10px}h1{font-size:22px;margin:14px 0 4px}p{color:#8a93a3;margin:4px 0 14px}#qr{background:#fff;border-radius:8px;padding:8px;width:220px;height:220px;margin:6px auto;display:block}#url{word-break:break-all;color:#7fb2ff;user-select:all}a.play,button{display:inline-block;margin:10px 6px;padding:10px 22px;border-radius:22px;border:0;background:#3d7eff;color:#fff;font-size:16px;text-decoration:none;cursor:pointer}button{background:#2a2f38}.tip{font-size:13px;color:#8a93a3}</style>\n</head>\n<body>\n<main>\n' +
    '<img class="cover" src="cover.jpg" alt="">\n<h1>' + t + '</h1>\n<p>' + d + '</p>\n<a class="play" href="./">开始游戏</a><button id="copy">复制链接</button>\n' +
    '<img id="qr" alt="二维码"' + (m.publicUrl ? ' src="qr.png"' : '') + '>\n<div id="url"></div>\n<p class="tip">手机扫码直接玩；在微信里点右上角「…」可以发送给朋友。</p>\n</main>\n<script src="share.js"></script>\n</body>\n</html>\n';
}

function webManifest(m: WebMeta, landscape: boolean): string {
  return JSON.stringify({
    name: m.title, short_name: m.title.slice(0, 12), description: m.description, start_url: './', display: 'fullscreen',
    orientation: landscape ? 'landscape' : 'any', background_color: '#111317', theme_color: m.themeColor ?? '#111317',
    icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png' }],
  }, null, 2) + '\n';
}

/** 给网页版目录加上分享用的文件；返回写入的文件（相对 dir） */
export async function decorateWeb(dir: string, img: Rgba, m: WebMeta, o: { playerDir: string; projectRoot: string; warnings: string[] }): Promise<string[]> {
  const written: string[] = [];
  const put = async (name: string, data: Uint8Array | string) => { await writeImg(path.join(dir, name), typeof data === 'string' ? new TextEncoder().encode(data) : data); written.push(name); };
  const flat = flatten(img);
  await put('cover.jpg', encodeJpeg(coverFit(flat, 1200, 630), 85));
  await put('icon-512.png', encodePng(coverFit(flat, 512, 512)));
  await put('icon-192.png', encodePng(coverFit(flat, 192, 192)));
  await put('apple-touch-icon.png', encodePng(coverFit(flat, 180, 180)));
  await put('favicon.png', encodePng(coverFit(flat, 48, 48)));
  await put('manifest.webmanifest', webManifest(m, img.width >= img.height));
  for (const f of ['share-shim.js', 'share.js']) {
    const src = path.join(o.playerDir, f);
    if (await exists(src)) { await fs.copyFile(src, path.join(dir, f)); written.push(f); }
    else o.warnings.push('没有找到 ' + f + '（播放器构建产物里缺少，先在引擎目录执行 pnpm build）：分享页二维码和微信适配不可用');
  }
  await put('share.html', sharePageHtml(m));
  if (m.publicUrl) await put('qr.png', qrPng(m.publicUrl));
  // settings/share-files/ 下的文件（例如微信业务域名校验文件）放到网站根目录
  const extra = path.join(o.projectRoot, SHARE_FILES_DIR);
  for (const f of await walkFiles(extra).catch(() => [] as string[])) {
    await fs.mkdir(path.dirname(path.join(dir, f)), { recursive: true });
    await fs.copyFile(path.join(extra, f), path.join(dir, f));
    written.push(f);
  }
  const indexAbs = path.join(dir, 'index.html');
  await fs.writeFile(indexAbs, decorateIndexHtml(await fs.readFile(indexAbs, 'utf8'), m), 'utf8');
  return written;
}

// ---------- 微信小程序（web-view 壳） ----------

export function miniProgramFiles(m: { title: string; description: string; url: string | null; appId: string | null; name: string }): Record<string, string> {
  const pageJson = (title: string) => JSON.stringify({ navigationBarTitleText: title, usingComponents: {} }, null, 2) + '\n';
  return {
    'project.config.json': JSON.stringify({
      description: m.title + '：网页版游戏的小程序外壳（web-view），由山雀分享生成',
      packOptions: { ignore: [{ type: 'folder', value: '.workbuddy' }], include: [] },
      setting: { bundle: false, es6: true, minified: true, postcss: true, urlCheck: true },
      compileType: 'miniprogram', appid: m.appId ?? 'touristappid', projectname: m.name, miniprogramRoot: './',
    }, null, 2) + '\n',
    'app.json': JSON.stringify({
      pages: ['pages/index/index', 'pages/fallback/fallback'],
      window: { navigationBarTitleText: m.title, navigationBarBackgroundColor: '#111317', navigationBarTextStyle: 'white', backgroundColor: '#111317' },
      style: 'v2', sitemapLocation: 'sitemap.json', lazyCodeLoading: 'requiredComponents',
    }, null, 2) + '\n',
    'sitemap.json': JSON.stringify({ desc: m.title + ' 站点地图', rules: [{ action: 'allow', page: '*' }] }, null, 2) + '\n',
    'app.js': 'App({\n  globalData: {},\n});\n',
    'app.wxss': 'page {\n  background: #111317;\n  color: #d8dde6;\n  font-size: 30rpx;\n}\n',
    'config.js': '// 网页版游戏的链接（“发布为应用”得到的分享链接，必须是 https，并且已配置为这个小程序的业务域名）\nmodule.exports = {\n  gameUrl: ' + JSON.stringify(m.url ?? '') + ',\n  title: ' + JSON.stringify(m.title) + ',\n  description: ' + JSON.stringify(m.description) + ',\n};\n',
    'pages/index/index.json': pageJson(m.title),
    'pages/index/index.wxml': '<web-view wx:if="{{url}}" src="{{url}}" binderror="onError"></web-view>\n',
    'pages/index/index.wxss': '/* web-view 铺满整个页面，不需要样式 */\n',
    'pages/index/index.js': [
      "const config = require('../../config.js');",
      '',
      'Page({',
      '  data: {',
      "    url: '',",
      '  },',
      '  onLoad() {',
      "    if (!config.gameUrl || config.gameUrl.indexOf('https://') !== 0) {",
      "      wx.redirectTo({ url: '/pages/fallback/fallback?reason=nourl' });",
      '      return;',
      '    }',
      '    this.setData({ url: config.gameUrl });',
      '  },',
      '  onError() {',
      '    // 业务域名没有配置、试用小程序或个人主体小程序不能打开网页：改为显示备用页',
      "    wx.redirectTo({ url: '/pages/fallback/fallback?reason=webview' });",
      '  },',
      '  onShareAppMessage() {',
      "    return { title: config.title, path: '/pages/index/index', imageUrl: '/images/share.jpg' };",
      '  },',
      '  onShareTimeline() {',
      "    return { title: config.title, imageUrl: '/images/share.jpg' };",
      '  },',
      '});',
      '',
    ].join('\n'),
    'pages/fallback/fallback.json': pageJson(m.title),
    'pages/fallback/fallback.wxml': [
      '<view class="wrap">',
      '  <image class="cover" src="/images/cover.jpg" mode="aspectFill"></image>',
      '  <view class="title">{{title}}</view>',
      '  <view class="desc">{{description}}</view>',
      '  <view wx:if="{{url}}" class="url" user-select="true">{{url}}</view>',
      '  <button wx:if="{{url}}" class="btn" bindtap="copy">复制游戏链接</button>',
      '  <view class="tip">{{tip}}</view>',
      '</view>',
      '',
    ].join('\n'),
    'pages/fallback/fallback.wxss': '.wrap { padding: 40rpx; text-align: center; }\n.cover { width: 100%; height: 360rpx; border-radius: 16rpx; }\n.title { font-size: 40rpx; font-weight: bold; margin-top: 24rpx; }\n.desc { color: #8a93a3; margin: 12rpx 0 24rpx; }\n.url { color: #7fb2ff; word-break: break-all; margin-bottom: 24rpx; }\n.btn { background: #3d7eff; color: #fff; border-radius: 40rpx; }\n.tip { color: #8a93a3; font-size: 24rpx; margin-top: 24rpx; }\n',
    'pages/fallback/fallback.js': [
      "const config = require('../../config.js');",
      '',
      'Page({',
      "  data: { title: config.title, description: config.description, url: config.gameUrl, tip: '' },",
      '  onLoad(query) {',
      "    const tip = query.reason === 'nourl'",
      "      ? '还没有填写网页版链接：在 config.js 里填入发布后的 https 链接。'",
      "      : '小程序里暂时打不开网页版（需要已认证的小程序并把游戏网址配置为业务域名）。复制链接后在浏览器里打开即可游玩。';",
      '    this.setData({ tip });',
      '  },',
      '  copy() {',
      "    wx.setClipboardData({ data: config.gameUrl, success: () => wx.showToast({ title: '已复制链接' }) });",
      '  },',
      '  onShareAppMessage() {',
      "    return { title: config.title, path: '/pages/index/index', imageUrl: '/images/share.jpg' };",
      '  },',
      '});',
      '',
    ].join('\n'),
  };
}

/** 小程序工程的结构检查（对应 WorkBuddy 小程序流程的原生工程约束） */
export async function checkMiniProgram(dir: string): Promise<ShareCheck[]> {
  const out: ShareCheck[] = [];
  const cfg = await readJson(path.join(dir, 'project.config.json'));
  out.push({ id: 'mp-config', ok: !!cfg && cfg.compileType === 'miniprogram' && !('libVersion' in cfg) && (await exists(path.join(dir, cfg.miniprogramRoot ?? './', 'app.json'))), detail: 'project.config.json：compileType=miniprogram，miniprogramRoot 指向 app.json 所在目录，不写 libVersion' });
  const app = await readJson(path.join(dir, 'app.json'));
  const pages: string[] = Array.isArray(app?.pages) ? app.pages : [];
  const missing: string[] = [];
  for (const pg of pages) for (const ext of ['.wxml', '.js', '.json']) if (!(await exists(path.join(dir, pg + ext)))) missing.push(pg + ext);
  out.push({ id: 'mp-pages', ok: pages.length > 0 && missing.length === 0, detail: 'app.json.pages ' + pages.length + ' 个页面' + (missing.length ? '，缺少 ' + missing.join('、') : '，每页都有 .wxml / .js / .json') });
  out.push({ id: 'mp-lazy', ok: app?.lazyCodeLoading === 'requiredComponents', detail: 'app.json 有 "lazyCodeLoading": "requiredComponents"' });
  let strict = true;
  for (const f of await walkFiles(dir)) if (f.endsWith('.json') && (await readJson(path.join(dir, f))) === null) strict = false;
  out.push({ id: 'mp-json', ok: strict, detail: '所有 JSON 严格合法（无注释、无尾逗号）' });
  const imgs = ['images/share.jpg', 'images/cover.jpg'];
  const imgOk = (await Promise.all(imgs.map((f) => exists(path.join(dir, f))))).every(Boolean);
  out.push({ id: 'mp-images', ok: imgOk, detail: '分享图 images/share.jpg（5:4）和封面 images/cover.jpg' });
  return out;
}

// ---------- 小红书小工具 ----------

function xhsCardHtml(m: { title: string; description: string; url: string | null }): string {
  const t = escapeHtml(m.title), d = escapeHtml(m.description), u = m.url ? escapeHtml(m.url) : '';
  return '<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n<title>' + t + '</title>\n' +
    '<style>html,body{margin:0;background:#111317;color:#e8ecf2;font:15px/1.6 -apple-system,system-ui,"PingFang SC","Microsoft YaHei",sans-serif}main{max-width:520px;margin:0 auto;padding:16px 18px 28px;text-align:center}' +
    '.cover{width:100%;aspect-ratio:3/4;object-fit:cover;border-radius:14px;display:block}h1{font-size:22px;margin:14px 0 2px}p{color:#9aa3b2;margin:2px 0 12px}' +
    '.play{display:block;width:100%;margin:12px 0 8px;padding:12px 0;border:0;border-radius:24px;background:#ff2442;color:#fff;font-size:17px;font-weight:600}' +
    '.qr{width:180px;height:180px;background:#fff;border-radius:8px;padding:6px;margin:8px auto 4px;display:block}.url{color:#7fb2ff;word-break:break-all;user-select:all;-webkit-user-select:all;font-size:13px}.tip{font-size:12px;color:#8a93a3;margin-top:8px}</style>\n</head>\n<body>\n<main>\n' +
    '<img class="cover" src="cover.jpg" alt="">\n<h1>' + t + '</h1>\n<p>' + d + '</p>\n' +
    (u ? '<button class="play" id="play">开始游戏</button>\n<img class="qr" src="qr.png" alt="游戏二维码">\n<div class="url" id="url">' + u + '</div>\n<div class="tip">如果没有跳转：长按复制上面的链接，到浏览器里打开；或用另一台手机扫码。</div>\n' : '<div class="tip">游戏网页版还没有发布。</div>\n') +
    '</main>\n<script>\n(function(){var b=document.getElementById("play");if(!b)return;var u=' + JSON.stringify(m.url ?? '') + ';b.onclick=function(){try{window.location.href=u}catch(e){}};})();\n</script>\n</body>\n</html>\n';
}

export interface XhsPackageCheck { zipBytes: number; unzippedBytes: number; files: number; checks: ShareCheck[] }

/** 小红书代码包检查（form-limits + 本地模拟器实测的 CSP） */
export async function checkXhsPackage(pkgDir: string, zip: Buffer, o: { appName: string; slogan: string; icon: Uint8Array; cover: Uint8Array; publicUrl: string | null }): Promise<XhsPackageCheck> {
  const files = await walkFiles(pkgDir);
  let unzipped = 0, usesWasm = false, usesWorker = false;
  const external = new Set<string>();
  for (const f of files) {
    const buf = await fs.readFile(path.join(pkgDir, f));
    unzipped += buf.length;
    if (/\.(html|js|css)$/.test(f)) {
      const s = buf.toString('utf8');
      if (/WebAssembly\.(instantiate|compile|Module)/.test(s)) usesWasm = true;
      if (/new Worker\(/.test(s)) usesWorker = true;
      if (f.endsWith('.html')) for (const mm of s.matchAll(/(?:src|href)=["'](https?:\/\/[^"']+)["']/g)) external.add(mm[1]!);
    }
  }
  const iconSize = imageSize(o.icon), coverSize = imageSize(o.cover);
  const checks: ShareCheck[] = [
    { id: 'xhs-index', ok: files.includes('index.html'), detail: 'ZIP 根目录直接有 index.html（不套一层目录）' },
    { id: 'xhs-zip-size', ok: zip.length > 0 && zip.length <= XHS_LIMITS.zipBytes, detail: 'ZIP ' + (zip.length / 1048576).toFixed(2) + ' MiB（上限 10 MiB）' },
    { id: 'xhs-unzipped-size', ok: unzipped <= XHS_LIMITS.unzippedBytes, detail: '解压后 ' + (unzipped / 1048576).toFixed(2) + ' MiB（上限 30 MiB）' },
    { id: 'xhs-paths', ok: files.every((f) => !f.includes('..') && !f.startsWith('/') && /^[\x20-\x7e]+$/.test(f)), detail: '路径都是相对路径、没有 ..、只用 ASCII 字符' },
    { id: 'xhs-wasm', ok: !usesWasm, detail: usesWasm ? '用到 WebAssembly：小工具页面的 CSP 没有 wasm-unsafe-eval，物理引擎（Rapier）加载失败（本地模拟器实测）' : '不需要 WebAssembly' },
    { id: 'xhs-worker', ok: !usesWorker, detail: usesWorker ? '用到 Web Worker：CSP worker-src 为 none' : '不需要 Web Worker' },
    { id: 'xhs-external', ok: external.size === 0, detail: external.size ? '页面引用了外部资源（CSP 只允许包内文件和小红书域名）：' + [...external].join('、') : '页面不引用外部资源（CSP 只允许包内文件和小红书域名）' },
    { id: 'xhs-name', ok: o.appName.trim().length > 0 && charCount(o.appName) <= XHS_LIMITS.nameChars, detail: '名称「' + o.appName + '」' + charCount(o.appName) + '/14' },
    { id: 'xhs-slogan', ok: o.slogan.trim().length > 0 && charCount(o.slogan) <= XHS_LIMITS.sloganChars, detail: '简介「' + o.slogan + '」' + charCount(o.slogan) + '/14' },
    { id: 'xhs-icon', ok: iconSize?.format === 'png' && iconSize.width === iconSize.height && o.icon.length <= XHS_LIMITS.iconBytes, detail: '图标 ' + (iconSize ? iconSize.width + '×' + iconSize.height + ' ' + iconSize.format : '?') + '，' + (o.icon.length / 1024).toFixed(0) + ' KB（PNG/JPG、1:1、≤ 5 MiB）' },
    { id: 'xhs-cover', ok: !!coverSize && coverSize.width * 4 === coverSize.height * 3 && o.cover.length <= XHS_LIMITS.coverBytes, detail: '封面 ' + (coverSize ? coverSize.width + '×' + coverSize.height : '?') + '，' + (o.cover.length / 1024).toFixed(0) + ' KB（PNG/JPG、3:4、≤ 10 MiB）' },
    { id: 'xhs-link', ok: !!o.publicUrl, detail: o.publicUrl ? '卡片指向网页版：' + o.publicUrl : '还没有网页版链接：卡片上没有“开始游戏”' },
  ];
  return { zipBytes: zip.length, unzippedBytes: unzipped, files: files.length, checks };
}

/** 名称 / 简介：超过 14 个字符时不静默截断，给出截断后的建议并警告 */
function fit14(s: string, what: string, warnings: string[]): string {
  if (charCount(s) <= 14) return s;
  let cut = '';
  for (const ch of Array.from(s)) { if (charCount(cut + ch) > 14) break; cut += ch; }
  warnings.push(what + '「' + s + '」' + charCount(s) + '/14 超过上限，草稿里先用「' + cut + '」，请和用户确认（project_share 传 appName / slogan 覆盖）');
  return cut;
}

/** 3:4 封面尺寸：宽取 480～960 之间、不超过源图能裁出的宽度，宽是 3 的倍数（保证高是整数） */
function xhsCoverSize(src: Rgba): [number, number] {
  const maxW = Math.min(src.width, Math.floor(src.height * 3 / 4));
  const w = Math.max(480, Math.min(960, maxW)) - (Math.max(480, Math.min(960, maxW)) % 3);
  return [w, w * 4 / 3];
}

// ---------- 主流程 ----------

export async function runShare(d: ShareDeps, params: ShareParams): Promise<ShareResult> {
  const t0 = Date.now();
  const p = d.project;
  const root = p.root;
  const target = params.target;
  if (!SHARE_TARGETS.includes(target)) throw new CoreError('VALIDATION_FAILED', 'target 必须是 ' + SHARE_TARGETS.join(' / '));
  for (const k of ['publicUrl', 'multiplayerUrl'] as const) {
    if (params[k] && !isHttpUrl(params[k]!)) throw new CoreError('VALIDATION_FAILED', k + ' 必须是 http(s) 链接：' + params[k]);
  }
  if (params.version && !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(params.version)) throw new CoreError('VALIDATION_FAILED', '版本号必须是三段数字（例如 1.0.0），每段除 0 外不以 0 开头：' + params.version);
  const progress = d.progress ?? (() => {});
  const warnings: string[] = [];
  const settings = await saveShareSettings(root, await readShareSettings(root), params);
  const title = settings.title ?? p.manifest.displayName ?? p.manifest.name;
  const description = settings.description ?? title + ' · 用山雀做的小游戏，点开就能玩';
  const shareRoot = path.join(root, 'build', 'share');
  progress(5, '准备封面');
  const cover = await loadCover(d, settings, params);
  if (cover.source === 'placeholder') warnings.push('没有找到游戏截图，封面用了自动生成的占位图：打开编辑器（或先 run_observe 截一张图）后重新分享，或者传 cover 指定图片');
  const files: string[] = [];
  const checks: ShareCheck[] = [];
  const userSteps: string[] = [];
  const say: string[] = [];
  const qr: { url: string; file: string }[] = [];
  let outDir = shareRoot, publishDir: string | undefined, size: SizeReport | undefined;
  const publicUrl = settings.publicUrl ?? null;

  const buildWebVersion = async (multiplayer: boolean) => {
    const dir = path.join(shareRoot, multiplayer ? 'web-multiplayer' : 'web');
    progress(15, multiplayer ? '联机构建' : 'Web 构建');
    const b = await d.build({ outDir: rel(root, dir), multiplayer });
    warnings.push(...b.warnings);
    if (multiplayer && !(await exists(path.join(dir, 'server.mjs')))) {
      throw new CoreError('VALIDATION_FAILED', '联机构建还不可用：project_build 没有产出 server.mjs（多人联机功能还没有合并到这个版本）', [], ['先用 target="web" 分享单机网页版']);
    }
    progress(60, '生成分享卡片、图标和二维码页');
    const url = multiplayer ? settings.multiplayerUrl ?? null : publicUrl;
    const written = await decorateWeb(dir, cover.src, { title, description, publicUrl: url }, { playerDir: d.playerDir, projectRoot: root, warnings });
    progress(80, '统计包体积');
    size = await sizeReport(dir);
    await fs.writeFile(path.join(dir, 'share-report.json'), JSON.stringify({ target, builtAt: new Date().toISOString(), title, description, publicUrl: url, size }, null, 2) + '\n');
    files.push(...['index.html', ...written, 'share-report.json'].map((f) => rel(root, path.join(dir, f))));
    if (url) qr.push({ url, file: rel(root, path.join(dir, 'qr.png')) });
    const html = await fs.readFile(path.join(dir, 'index.html'), 'utf8');
    checks.push({ id: 'meta', ok: /og:title/.test(html) && /og:image/.test(html) && /name="description"/.test(html), detail: 'index.html 有标题、描述、og:image 分享卡片信息' });
    checks.push({ id: 'cover', ok: await exists(path.join(dir, 'cover.jpg')), detail: '封面 cover.jpg 1200×630（来源：' + cover.file + '）' });
    checks.push({ id: 'icons', ok: (await Promise.all(['icon-512.png', 'icon-192.png', 'apple-touch-icon.png', 'favicon.png'].map((f) => exists(path.join(dir, f))))).every(Boolean), detail: '图标 512 / 192 / 180 / 48' });
    checks.push({ id: 'share-page', ok: await exists(path.join(dir, 'share.html')), detail: '二维码页 share.html（打开后显示本页链接的二维码）' });
    const total = size.gzipBytes / 1048576;
    checks.push({ id: 'first-load', ok: total <= 20, detail: '首次加载约 ' + total.toFixed(1) + ' MB（gzip 后；手机 4G 下建议 ≤ 20 MB）' });
    return dir;
  };

  if (target === 'web' || target === 'wechat-link') {
    outDir = publishDir = await buildWebVersion(false);
    const accounts = await exists(path.join(outDir, 'game-services.json'));
    say.push('把 ' + outDir + ' 发布为应用' + (accounts ? '（Node 24，node server.mjs，持久卷挂载到 AIGE_DATA_DIR）' : ''));
    if (accounts) userSteps.push('账号与存档需要运行 Node 服务，不能只上传静态文件。可直接用 Dockerfile 构建并为 /data 挂持久卷。');
    userSteps.push('本机试玩确认没问题（编辑器“分享”里点“本机试玩”，或命令行 aige serve "' + outDir + '"）');
    userSteps.push('在 WorkBuddy 里说“把 ' + rel(root, outDir) + ' 发布为应用”——每次发布都要你在当轮明确同意；再次发布会覆盖同一个链接。只发布 build/share/web 这个目录，不要发布整个 build/share（里面的小程序工程会让发布变成注册小程序）');
    if (target === 'wechat-link') {
      userSteps.push('拿到分享链接后，用微信打开链接 → 右上角「…」→「发送给朋友」/「分享到朋友圈」；先发给自己试一次');
      warnings.push('微信里分享卡片的标题取网页标题；没有接入公众号 JS-SDK 时，卡片的图片和描述由微信决定（og:image 不保证生效），见 docs/16 第 3 节');
    } else {
      userSteps.push('拿到分享链接后发给好友即可；电脑上打开 链接/share.html 可以显示二维码给手机扫');
    }
    if (!publicUrl) {
      userSteps.push('把分享链接告诉我（project_share 传 publicUrl），我会重新生成带完整链接的分享卡片和二维码');
      say.push('（发布后）我的游戏链接是 <分享链接>，重新生成分享卡片');
    }
  } else if (target === 'web-multiplayer') {
    outDir = publishDir = await buildWebVersion(true);
    say.push('把 ' + outDir + ' 发布为应用（Node 应用，启动命令 node server.mjs）');
    userSteps.push('本机试玩：在这个目录执行 node server.mjs，两个浏览器窗口打开同一个地址');
    userSteps.push('在 WorkBuddy 里说“把 ' + rel(root, outDir) + ' 发布为应用”（联机版是 Node 应用：同一个端口提供网页和 WebSocket，监听 PORT 环境变量）');
  } else if (target === 'wechat-miniprogram') {
    outDir = publishDir = path.join(shareRoot, 'wechat-miniprogram');
    progress(30, '生成小程序工程');
    const previous = await walkFiles(outDir);
    const appId = settings.wechat?.appId ?? null;
    const url = publicUrl && publicUrl.startsWith('https://') ? publicUrl : null;
    if (publicUrl && !url) warnings.push('web-view 只能打开 https 链接：' + publicUrl);
    const mp = miniProgramFiles({ title, description, url, appId, name: p.manifest.name });
    for (const [f, text] of Object.entries(mp)) { await writeImg(path.join(outDir, f), new TextEncoder().encode(text)); files.push(rel(root, path.join(outDir, f))); }
    const flat = flatten(cover.src);
    await writeImg(path.join(outDir, 'images', 'share.jpg'), encodeJpeg(coverFit(flat, 500, 400), 85));
    await writeImg(path.join(outDir, 'images', 'cover.jpg'), encodeJpeg(coverFit(flat, 750, 420), 82));
    files.push(rel(root, path.join(outDir, 'images/share.jpg')), rel(root, path.join(outDir, 'images/cover.jpg')));
    await pruneStale(outDir, previous.filter((f) => !(f in mp) && f !== 'images/share.jpg' && f !== 'images/cover.jpg' && !f.startsWith('.workbuddy/') && !/\.genie$/.test(f)));
    progress(70, '检查工程结构');
    checks.push(...(await checkMiniProgram(outDir)));
    checks.push({ id: 'mp-url', ok: !!url, detail: url ? 'web-view 指向 ' + url : '还没有网页版的 https 链接：小程序会显示备用页' });
    checks.push({ id: 'mp-appid', ok: !!appId, detail: appId ? 'AppID ' + appId : '没有 AppID（touristappid）：只能预览；web-view 需要已认证的非个人主体小程序' });
    if (!url) userSteps.push('先发布网页版（target="web"）拿到 https 分享链接，再用 project_share(target="wechat-miniprogram", publicUrl=<链接>) 重新生成');
    userSteps.push('在 WorkBuddy 里说“把 ' + rel(root, outDir) + ' 这个小程序生成预览”：WorkBuddy 的小程序流程会注册应用卡，你在预览面板右上角「分享」里选择试用或绑定已有小程序');
    userSteps.push('要在小程序里直接玩：需要你自己的企业/组织主体小程序（试用小程序和个人主体不能用 web-view）→ 微信公众平台「开发管理 → 开发设置 → 业务域名」添加游戏网址的域名 → 下载校验文件放到项目的 ' + SHARE_FILES_DIR + '/ → 重新分享 web 并发布，再把 AppID 传给 project_share(appId=...)');
    userSteps.push('没有满足上面的条件时，小程序显示备用页（封面 + 复制链接），好友复制后在浏览器里玩');
    say.push('把 ' + outDir + ' 这个小程序生成预览');
  } else if (target === 'xiaohongshu') {
    outDir = path.join(shareRoot, 'xiaohongshu');
    const mode = params.xhsMode ?? 'card';
    const pkgDir = path.join(outDir, 'package');
    const previous = await walkFiles(outDir);
    const produced = new Set<string>();
    await fs.mkdir(pkgDir, { recursive: true });
    const flat = flatten(cover.src);
    const [cw, ch] = xhsCoverSize(flat);
    const coverJpg = encodeJpeg(coverFit(flat, cw, ch), 85);
    const icon = encodePng(coverFit(flat, 512, 512));
    if (mode === 'game') {
      progress(15, '构建网页版（整包）');
      const web = await buildWebVersion(false);
      for (const f of await walkFiles(web)) {
        if (f === 'share-report.json') continue;
        await fs.mkdir(path.dirname(path.join(pkgDir, f)), { recursive: true });
        await fs.copyFile(path.join(web, f), path.join(pkgDir, f));
        produced.add('package/' + f);
      }
      warnings.push('小红书小工具的页面 CSP 不允许 WebAssembly、Web Worker 和外部网络请求（本地模拟器实测）：游戏整包在小工具里会因为物理引擎加载失败而无法运行，默认请用 xhsMode="card"');
    } else {
      progress(30, '生成游戏卡片');
      if (!publicUrl) warnings.push('还没有网页版链接：卡片上没有“开始游戏”。先发布网页版，再用 publicUrl 重新生成');
      await writeImg(path.join(pkgDir, 'index.html'), new TextEncoder().encode(xhsCardHtml({ title, description, url: publicUrl })));
      await writeImg(path.join(pkgDir, 'cover.jpg'), coverJpg);
      produced.add('package/index.html').add('package/cover.jpg');
      if (publicUrl) { await writeImg(path.join(pkgDir, 'qr.png'), qrPng(publicUrl, 6)); produced.add('package/qr.png'); }
    }
    // 上一次生成、这次没有的文件（例如从 game 换成 card 模式）先删掉，ZIP 只打这次的内容
    await pruneStale(outDir, previous.filter((f) => f.startsWith('package/') && !produced.has(f)));
    progress(70, '打包 ZIP');
    const xs = settings.xiaohongshu ?? {};
    const version = xs.version ?? '1.0.0';
    const appName = fit14(xs.appName ?? title, '名称', warnings);
    const slogan = fit14(xs.slogan ?? (charCount(description) <= 14 ? description : '点开就能玩的小游戏'), '简介', warnings);
    const pkgFiles = await walkFiles(pkgDir);
    const zip = createZip(await Promise.all(pkgFiles.map(async (f) => ({ name: f, data: await fs.readFile(path.join(pkgDir, f)) }))));
    const slug = p.manifest.name.replace(/[^A-Za-z0-9_-]/g, '-') || 'game';
    const zipAbs = path.join(outDir, slug + '-' + version + '.zip');
    await fs.writeFile(zipAbs, zip);
    await fs.writeFile(path.join(outDir, 'icon.png'), icon);
    await fs.writeFile(path.join(outDir, 'cover.jpg'), coverJpg);
    const md5 = createHash('md5').update(zip).digest('hex');
    const submit = { appName, slogan, iconFileId: '<上传 icon.png 后的 fileId>', coverFileId: '<上传 cover.jpg 后的 fileId>', version, pkgFileId: '<上传 ZIP 后的 fileId>', md5: '<上传 ZIP 后回执里的 md5>', categories: ['<redapp config 返回的类目 code，选 1 个>'], authorizations: [] as string[] };
    const preview = { pkgFileId: '<上传 ZIP 后的 fileId>', md5: '<上传 ZIP 后回执里的 md5>', appName, iconFileId: '<上传 icon.png 后的 fileId>', version };
    await fs.writeFile(path.join(outDir, 'submit.draft.json'), JSON.stringify(submit, null, 2) + '\n');
    await fs.writeFile(path.join(outDir, 'preview.draft.json'), JSON.stringify(preview, null, 2) + '\n');
    progress(85, '检查代码包');
    const chk = await checkXhsPackage(pkgDir, zip, { appName, slogan, icon, cover: coverJpg, publicUrl: mode === 'card' ? publicUrl : 'n/a' });
    checks.push(...chk.checks);
    await fs.writeFile(path.join(outDir, 'check.json'), JSON.stringify({ mode, zip: rel(root, zipAbs), localMd5: md5, ...chk }, null, 2) + '\n');
    // 旧版本号的 ZIP 等不再需要的文件
    await pruneStale(outDir, previous.filter((f) => !f.startsWith('package/') && !['icon.png', 'cover.jpg', 'submit.draft.json', 'preview.draft.json', 'check.json'].includes(f) && f !== path.basename(zipAbs)));
    files.push(...[zipAbs, path.join(outDir, 'icon.png'), path.join(outDir, 'cover.jpg'), path.join(outDir, 'submit.draft.json'), path.join(outDir, 'preview.draft.json'), path.join(outDir, 'check.json')].map((f) => rel(root, f)));
    publishDir = zipAbs;
    if (publicUrl && mode === 'card') qr.push({ url: publicUrl, file: rel(root, path.join(pkgDir, 'qr.png')) });
    userSteps.push('本地模拟器试运行：在 WorkBuddy 里说“用小红书小工具模拟器打开 ' + rel(root, pkgDir) + '”（redapp dev，不需要登录）');
    userSteps.push('上传和送审要你确认并扫码：登录扫码 → 上传 ZIP、图标、封面 → 生成预览二维码 → 你用手机扫码体验并回复“预览通过，可以送审” → 送审（submitted 只表示已接收，审核通过后才会发布）');
    userSteps.push('名称「' + appName + '」' + charCount(appName) + '/14、简介「' + slogan + '」' + charCount(slogan) + '/14：如果要改，直接告诉我');
    say.push('用 redapp-cli 把 ' + zipAbs + ' 上传到小红书小工具，先生成预览二维码给我扫');
  }

  const readme = shareReadme({ target, title, outDir, publishDir, publicUrl, userSteps, warnings, checks, size });
  await fs.mkdir(shareRoot, { recursive: true });
  const readmeAbs = path.join(shareRoot, 'README-' + target + '.md');
  await fs.writeFile(readmeAbs, readme, 'utf8');
  files.push(rel(root, readmeAbs));
  await atomicWrite(path.join(root, '.aige', 'last-share.json'), JSON.stringify({ at: new Date().toISOString(), target, outDir, publishDir, publicUrl, failedChecks: checks.filter((c) => !c.ok).map((c) => c.id) }, null, 2) + '\n').catch(() => {});
  progress(99, '完成');
  return { target, outDir, publishDir, publicUrl, title, description, cover: { source: cover.source, file: cover.file }, files, size, checks, warnings, userSteps, say, qr: qr.length ? qr : undefined, readme: rel(root, readmeAbs), durationMs: Date.now() - t0 };
}

const TARGET_NAMES: Record<ShareTarget, string> = { web: '网页链接', 'web-multiplayer': '联机网页版', 'wechat-link': '微信转发链接', 'wechat-miniprogram': '微信小程序', xiaohongshu: '小红书小工具' };

function shareReadme(r: { target: ShareTarget; title: string; outDir: string; publishDir?: string; publicUrl: string | null; userSteps: string[]; warnings: string[]; checks: ShareCheck[]; size?: SizeReport }): string {
  const q = '\u0060';
  const lines = ['# ' + r.title + ' · 分享到' + TARGET_NAMES[r.target], '', '由山雀 project_share 生成（' + new Date().toISOString() + '）。这里只有本地文件，还没有发布或上传任何东西。', '', '- 产物目录：' + q + r.outDir + q];
  if (r.publishDir) lines.push('- 发布 / 上传时用：' + q + r.publishDir + q);
  lines.push('- 网页版链接：' + (r.publicUrl ?? '（还没有，发布后告诉山雀）'), '', '## 接下来', '');
  r.userSteps.forEach((s, i) => lines.push((i + 1) + '. ' + s));
  lines.push('', '## 检查', '', '| 项 | 结果 | 说明 |', '|---|---|---|');
  for (const c of r.checks) lines.push('| ' + c.id + ' | ' + (c.ok ? '通过' : '**未通过**') + ' | ' + c.detail.replace(/\|/g, '/') + ' |');
  if (r.size) {
    lines.push('', '## 包体积', '', '共 ' + r.size.files + ' 个文件，' + (r.size.bytes / 1048576).toFixed(2) + ' MB（gzip 后约 ' + (r.size.gzipBytes / 1048576).toFixed(2) + ' MB）', '', '| 类别 | 文件数 | 大小 | gzip 后 |', '|---|---|---|---|');
    for (const [k, v] of Object.entries(r.size.byCategory)) lines.push('| ' + k + ' | ' + v.files + ' | ' + (v.bytes / 1048576).toFixed(2) + ' MB | ' + (v.gzipBytes / 1048576).toFixed(2) + ' MB |');
  }
  if (r.warnings.length) { lines.push('', '## 注意', ''); for (const w of r.warnings) lines.push('- ' + w); }
  lines.push('');
  return lines.join('\n');
}