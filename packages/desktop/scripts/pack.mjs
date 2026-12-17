// 打包 Windows 安装包（NSIS）：先把引擎文件（命令行和 Worker、编辑器界面、播放器、SDK 类型声明、模板、玩法模块、示例、运行时 npm 依赖）整理到 stage/，再用 electron-builder 打包到 release/。
// 前置：仓库根目录 pnpm build；本脚本会先跑 scripts/build.mjs。
// 下载镜像：ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ 、ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/（没设置时自动用这两个）
// 用法：node scripts/pack.mjs [--dir] [--stage-only]   （--dir 只生成免安装目录 release/win-unpacked，不做安装包；--stage-only 只整理 stage/）
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(dir, '..', '..');
process.env.ELECTRON_MIRROR ??= 'https://npmmirror.com/mirrors/electron/';
process.env.ELECTRON_BUILDER_BINARIES_MIRROR ??= 'https://npmmirror.com/mirrors/electron-builder-binaries/';

await import('./build.mjs');

// ZIP 发布使用隔离的暂存目录，不与本地 Electron 打包互相覆盖。
const stage = process.env.SHANQUE_ZIP_STAGE && process.argv.includes('--stage-only')
  ? path.resolve(process.env.SHANQUE_ZIP_STAGE) : path.join(dir, 'stage');
if (stage === path.join(dir, 'stage')) rmSync(stage, { recursive: true, force: true });
else if (existsSync(stage)) throw Error('暂存目录已存在');
const eng = path.join(stage, 'engine');
const need = (p) => { if (!existsSync(p)) { console.error('缺少 ' + p + '：先在仓库根目录执行 pnpm build'); process.exit(1); } return p; };
const noMap = (src) => !src.endsWith('.map');
const skipDev = (src) => noMap(src) && !/[\\/](node_modules|\.aige|build)([\\/]|$)/.test(path.relative(repo, src));
const copy = (rel, filter = skipDev) => cpSync(need(path.join(repo, rel)), path.join(eng, rel), { recursive: true, filter });

// 1. 引擎文件。安装后的目录结构和仓库一致（engine/ = 仓库根目录的子集），Core 按 aige.mjs 往上三级找引擎根目录（packages/cli/src/main.ts 的 engineHome）
//    packages/cli/dist：aige.mjs + 同目录的 Worker 入口 nav-worker.mjs（navmesh_bake）、sim-worker.mjs（sim_run）
copy('packages/cli/dist', noMap);
copy('packages/cli/bin');
copy('skills');
copy('tools/skills');
copy('tools/mcp-install.mjs');
copy('tools/start-hub.mjs');
copy('Open-Shanque-Launcher.cmd');
for (const f of ['aige.mjs', 'nav-worker.mjs', 'sim-worker.mjs']) need(path.join(eng, 'packages/cli/dist', f));
//    编辑器界面（含 player/ 独立运行时、basis/ KTX2 转码器）
copy('packages/editor-ui/dist', noMap);
for (const f of ['index.html', 'shanque-128.png', 'player/shanque-128.png', 'editor.js', 'editor.css', 'player/index.html', 'player/player.js', 'basis/basis_transcoder.wasm']) need(path.join(eng, 'packages/editor-ui/dist', f));
//    SDK 类型声明：项目的 .aige/tsconfig.base.json 把 @aige/sdk 指到这里（类型检查用）
copy('packages/sdk/dist/types');
//    模板（只取目录，*.gen.mjs 是开发时的生成脚本）、玩法模块（project.json 的 modules 引用 <引擎>/modules/*）、示例
for (const t of readdirSync(path.join(repo, 'templates'), { withFileTypes: true })) if (t.isDirectory()) copy('templates/' + t.name);
for (const t of ['blank-3d', 'roguelike-hades', 'tower-defense']) need(path.join(eng, 'templates', t, 'project.json'));
copy('modules');
copy('packages/shanque-cloud/plugin.json');
copy('packages/shanque-cloud/shanque-128.png');
copy('brand/shanque.ico');
copy('skills');
copy('tools/skills');
need(path.join(eng,'packages/cli/dist/shanque-edge.js'));
copy('packages/shanque-cloud/README.md');
need(path.join(eng,'packages/cli/dist/game-server.mjs'));
need(path.join(eng,'packages/cli/dist/shanque-cloud.js'));
copy('examples');
writeFileSync(path.join(eng, 'package.json'), JSON.stringify({ name: 'aige-engine', version: JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')).version, private: true, description: '山雀-AI游戏编辑器 安装版引擎目录' }, null, 2) + '\n');

// 2. 运行时 npm 依赖：tools/build.mjs 里设为 external 的 esbuild、oxc-parser（带原生二进制），和类型检查用的 typescript（TS7 原生 tsc）。
//    按 pnpm 的真实目录解析，连同 dependencies / optionalDependencies（只带本机平台存在的那个）平铺到 engine/node_modules
const nm = path.join(eng, 'node_modules');
const findPkg = (name, from) => {
  for (let d = from; ; d = path.dirname(d)) {
    const p = path.join(d, 'node_modules', name);
    if (existsSync(path.join(p, 'package.json'))) return realpathSync(p);
    if (path.dirname(d) === d) return null;
  }
};
const copied = new Map();
const addPkg = (name, from, optional = false) => {
  const src = findPkg(name, from);
  if (!src) { if (optional) return; console.error('缺少运行时依赖 ' + name + '（从 ' + from + ' 找）：先 pnpm install'); process.exit(1); }
  const pj = JSON.parse(readFileSync(path.join(src, 'package.json'), 'utf8'));
  if (copied.has(name)) { if (copied.get(name) !== pj.version) console.warn('警告：' + name + ' 有两个版本 ' + copied.get(name) + ' / ' + pj.version + '，只带了前一个'); return; }
  copied.set(name, pj.version);
  cpSync(src, path.join(nm, name), { recursive: true, dereference: true, filter: (f) => !/[\\/](node_modules|\.bin)$/.test(f) || f === src });
  for (const d of Object.keys(pj.dependencies ?? {})) addPkg(d, src);
  for (const d of Object.keys(pj.optionalDependencies ?? {})) addPkg(d, src, true);
};
addPkg('esbuild', path.join(repo, 'packages/scripting'));
addPkg('oxc-parser', path.join(repo, 'packages/scripting'));
addPkg('typescript', repo);
console.log('运行时依赖：' + [...copied].map(([n, v]) => n + '@' + v).join('、'));

mkdirSync(path.join(stage, 'bin'), { recursive: true });
// 和 src/engine.ts 的 cliShimCmd() 保持一致
writeFileSync(path.join(stage, 'bin', 'aige.cmd'), ['@echo off', 'setlocal', 'set ELECTRON_RUN_AS_NODE=1', '"%~dp0..\\..\\AIGE.exe" "%~dp0..\\engine\\packages\\cli\\dist\\aige.mjs" %*', ''].join('\r\n'));
if (process.argv.includes('--stage-only')) { console.log('已整理到 ' + stage); process.exit(0); }

const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
const require = createRequire(path.join(dir, 'package.json'));
const { build, Platform } = require('electron-builder');
const onlyDir = process.argv.includes('--dir');
// 用 pnpm install 时 electron 包已经解压好的 dist，避免 electron-builder 再解压并整体改名（Windows 上目录被占用时会失败）
const electronDist = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
// 输出目录：默认 release/；可用 --out <目录名> 换一个（目录被占用、删不掉旧产物时用）
const outIdx = process.argv.indexOf('--out');
const output = outIdx > 0 ? process.argv[outIdx + 1] : 'release';
const r = await build({
  projectDir: dir,
  targets: Platform.WINDOWS.createTarget(onlyDir ? ['dir'] : ['nsis'], 1 /* x64 */),
  config: {
    appId: 'cn.aige.editor',
    productName: 'AIGE',
    executableName: 'AIGE',
    copyright: 'AIGE',
    electronVersion: pkg.devDependencies.electron,
    ...(existsSync(path.join(electronDist, 'electron.exe')) ? { electronDist } : {}),
    directories: { output, buildResources: 'build' },
    files: ['dist/**', 'package.json'],
    // electron-builder 默认不复制 extraResources 里的 node_modules 和 .gitkeep 之类的点文件：运行时依赖单独列一项，并都显式给 filter
    extraResources: [{ from: 'stage/engine', to: 'engine', filter: ['**/*'] }, { from: 'stage/engine/node_modules', to: 'engine/node_modules', filter: ['**/*'] }, { from: 'stage/bin', to: 'bin' }],
    asar: true,
    npmRebuild: false,
    nodeGypRebuild: false,
    // 写入 Windows 程序图标，首次打包时 electron-builder 可能需要下载资源编辑工具。
    win: { target: onlyDir ? 'dir' : 'nsis', icon: path.join(repo, 'brand/shanque.ico') },
    nsis: {
      oneClick: true,
      perMachine: false,
      runAfterFinish: true,
      createDesktopShortcut: true,
      shortcutName: '山雀 AIGE',
      include: 'build/installer.nsh',
      artifactName: 'AIGE-Setup-${version}.${ext}',
    },
  },
});
console.log('产物：\n' + r.map((f) => '  ' + f).join('\n'));