// 打包 Windows 安装包（NSIS）：先把引擎文件（命令行、编辑器界面、播放器、模板）整理到 stage/，再用 electron-builder 打包到 release/。
// 前置：仓库根目录 pnpm build；本脚本会先跑 scripts/build.mjs。
// 下载镜像：ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ 、ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/（没设置时自动用这两个）
// 用法：node scripts/pack.mjs [--dir]   （--dir 只生成免安装目录 release/win-unpacked，不做安装包）
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(dir, '..', '..');
process.env.ELECTRON_MIRROR ??= 'https://npmmirror.com/mirrors/electron/';
process.env.ELECTRON_BUILDER_BINARIES_MIRROR ??= 'https://npmmirror.com/mirrors/electron-builder-binaries/';

await import('./build.mjs');

const stage = path.join(dir, 'stage');
rmSync(stage, { recursive: true, force: true });
const eng = path.join(stage, 'engine');
const need = (p) => { if (!existsSync(p)) { console.error('缺少 ' + p + '：先在仓库根目录执行 pnpm build'); process.exit(1); } return p; };
const noMap = (src) => !src.endsWith('.map');
mkdirSync(path.join(eng, 'packages', 'cli', 'dist'), { recursive: true });
cpSync(need(path.join(repo, 'packages/cli/dist/aige.mjs')), path.join(eng, 'packages/cli/dist/aige.mjs'));
cpSync(need(path.join(repo, 'packages/editor-ui/dist')), path.join(eng, 'packages/editor-ui/dist'), { recursive: true, filter: noMap });
cpSync(path.join(repo, 'templates'), path.join(eng, 'templates'), { recursive: true });
mkdirSync(path.join(stage, 'bin'), { recursive: true });
// 和 src/engine.ts 的 cliShimCmd() 保持一致
writeFileSync(path.join(stage, 'bin', 'aige.cmd'), ['@echo off', 'setlocal', 'set ELECTRON_RUN_AS_NODE=1', '"%~dp0..\\..\\AIGE.exe" "%~dp0..\\engine\\packages\\cli\\dist\\aige.mjs" %*', ''].join('\r\n'));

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
    extraResources: [{ from: 'stage/engine', to: 'engine' }, { from: 'stage/bin', to: 'bin' }],
    asar: true,
    npmRebuild: false,
    nodeGypRebuild: false,
    // 不签名、不改 exe 资源（避免下载 winCodeSign；图标用 Electron 默认）
    win: { target: onlyDir ? 'dir' : 'nsis', signAndEditExecutable: false },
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
