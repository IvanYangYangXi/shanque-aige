// 构建：Node 端打成单文件 packages/cli/dist/aige.mjs；编辑器界面打成 packages/editor-ui/dist/。
import { build, context } from 'esbuild';
import { existsSync, mkdtempSync, readdirSync, readFileSync, symlinkSync } from 'node:fs';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const watch = process.argv.includes('--watch');
// A copied pnpm workspace can still have junctions to an older checkout.
// Resolve workspace exports here and keep the live editor's dist intact.
const isolated = process.argv.includes('--isolated');
export const outputHome = isolated ? mkdtempSync(path.join(root, '.aige-preview-')) : root;
const r = (...p) => path.join(isolated && p[0].includes('/dist') ? outputHome : root, ...p);
const alias = {};
if (isolated) {
  for (const dir of readdirSync(r('packages'))) {
    const base = r('packages', dir);
    const manifest = path.join(base, 'package.json');
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    if (!pkg.name?.startsWith('@aige/')) continue;
    const entries = typeof pkg.exports === 'string' ? { '.': pkg.exports } : pkg.exports;
    for (const [key, target] of Object.entries(entries ?? {})) {
      if (typeof target === 'string' && key.startsWith('.') && !key.includes('*'))
        alias[pkg.name + key.slice(1)] = path.resolve(base, target);
    }
  }
  for (const name of ['@aige/core', '@aige/editor-core', '@aige/runtime']) {
    if (!alias[name] || !existsSync(alias[name])) throw Error('缺少本地源码入口 ' + name);
  }
  const deps = r('packages/cli/node_modules');
  if (existsSync(deps)) {
    mkdirSync(path.join(outputHome, 'packages/cli'), { recursive: true });
    symlinkSync(deps, path.join(outputHome, 'packages/cli/node_modules'), 'junction');
  }
}

mkdirSync(r('packages/cli/dist'), { recursive: true });
cpSync(r('packages/shanque-cloud/windows/setup.ps1'), r('packages/cli/dist/cloud-setup.ps1'));
await build({
  entryPoints:[r('packages/sdk/browser/usage.ts')], bundle:true, platform:'browser',
  format:'iife',target:'es2022',outfile:r('packages/cli/dist/usage.js')
});
for (const file of ['workshop.js', 'account.js', 'account.html', 'account.css']) {
  cpSync(r('packages/shanque-cloud/browser/' + file), r('packages/cli/dist/' + file));
}
const uiDist = r('packages/editor-ui/dist');
rmSync(uiDist, { recursive: true, force: true });
mkdirSync(uiDist, { recursive: true });
// SDK 的类型声明：项目的 .aige/tsconfig.base.json 把 @aige/sdk 指到这里（docs/04 第 13.3 节）
mkdirSync(r('packages/sdk/dist/types'), { recursive: true });
cpSync(r('packages/sdk/types/index.d.ts'), r('packages/sdk/dist/types/index.d.ts'));

const copyStatic = () => {
  const robot = path.join(uiDist, 'robotics');
  mkdirSync(robot, {recursive:true});
  for (const file of ['mujoco.js','mujoco.wasm'])
    cpSync(r('packages/runtime/node_modules/@mujoco/mujoco',file),path.join(robot,file));
  cpSync(r('packages/editor-ui/robotics.html'), path.join(robot,'index.html'));
  cpSync(r('assets/shanque.png'), path.join(uiDist, 'shanque.png'));
  cpSync(r('assets/shanque.ico'), path.join(uiDist, 'shanque.ico'));
  cpSync(r('brand/shanque-128.png'), path.join(uiDist, 'shanque-128.png'));
  cpSync(r('packages/editor-ui/index.html'), path.join(uiDist, 'index.html'));
  cpSync(r('packages/editor-ui/src/editor.css'), path.join(uiDist, 'editor.css'));
  // KTX2 转码器（basis_transcoder.js / .wasm），运行时 KTX2Loader 从 ./basis/ 加载
  cpSync(r('packages/runtime/node_modules/three/examples/jsm/libs/basis'), path.join(uiDist, 'basis'), { recursive: true });
};

const nodeOpts = {
  alias,
  entryPoints: [r('packages/cli/src/main.ts')],
  outfile: r('packages/cli/dist/aige.mjs'),
  bundle: true, platform: 'node', format: 'esm', target: 'node24', sourcemap: 'linked',
  // esbuild、oxc-parser 带原生二进制，不能打进单文件（脚本编译和 lint 在 Core 里用）
  external: ['bufferutil', 'utf-8-validate', 'esbuild', 'oxc-parser'],
  // @gltf-transform/functions 经 ndarray-pixels 引用 sharp（原生模块，打包后找不到二进制）。我们不用它的贴图压缩，替换成占位模块
  plugins: [{ name: 'no-sharp', setup(b) { b.onResolve({ filter: /^sharp$/ }, () => ({ path: 'sharp', namespace: 'aige-stub' })); b.onLoad({ filter: /.*/, namespace: 'aige-stub' }, () => ({ contents: "export default function sharp() { throw new Error('sharp 不可用：AIGE 用 ktx2-encoder 处理贴图'); }", loader: 'js' })); } }],
  banner: { js: "import { createRequire as __aigeCreateRequire } from 'node:module'; const require = __aigeCreateRequire(import.meta.url);" },
  logLevel: 'info',
};

// 导航烘焙 Worker：Core 在 worker_threads 里运行（和 aige.mjs 放在同一目录）
const navWorkerOpts = { ...nodeOpts, entryPoints: [r('packages/editor-core/src/world/nav-worker.ts')], outfile: r('packages/cli/dist/nav-worker.mjs') };
// 无头模拟 Worker（docs/04 第 11 节）：Core 的 sim_run 在 worker_threads 里运行（和 aige.mjs 放在同一目录）
const simWorkerOpts = { ...nodeOpts, entryPoints: [r('packages/sim/src/worker.ts')], outfile: r('packages/cli/dist/sim-worker.mjs') };
// 联机服务器（docs/15）：单文件，Web 构建开联机时复制成 build/web/server.mjs（不依赖 node_modules，ws 的可选原生加速包不打进去）
const netServerOpts = { ...nodeOpts, entryPoints: [r('packages/net-server/src/main.ts')], outfile: r('packages/cli/dist/net-server.mjs'), sourcemap: false, minify: true, plugins: [] };

// Public client for games with their own web page and game loop.
const cloudClientOpts = {
  entryPoints: [r('packages/shanque-cloud/src/client.ts')], bundle:true, platform:'browser', target:'es2022',
  format:'iife', globalName:'ShanqueCloud', outfile:r('packages/cli/dist/shanque-cloud.js'),
};
const edgeOpts = {
  entryPoints: [r('packages/shanque-cloud/src/edge-entry.ts')], bundle:true, platform:'neutral', target:'es2022',
  format:'esm', outfile:r('packages/cli/dist/shanque-edge.js'),
  plugins:[{ name:'edge-deps', setup(b) {
    b.onResolve({filter:/^postgres$/},()=>({path:'npm:postgres@3.4.7',external:true}));
  }}],
};
const gameServerOpts = { ...nodeOpts, entryPoints: [r('packages/editor-core/src/product/game-main.ts')], outfile: r('packages/cli/dist/game-server.mjs'), sourcemap: false, plugins: [] };

const threeWebgpu = {
  name: 'three-webgpu',
  setup(b) {
    b.onResolve({ filter: /^three$/ }, async (args) => b.resolve('three/webgpu', { kind: args.kind, resolveDir: args.resolveDir }));
  },
};

const uiOpts = {
  alias,
  entryPoints: [r('packages/editor-ui/src/main.tsx')],
  outfile: path.join(uiDist, 'editor.js'),
  bundle: true, platform: 'browser', format: 'esm', target: 'chrome120', sourcemap: 'linked',
  jsx: 'automatic', minify: !watch, define: { 'process.env.NODE_ENV': watch ? '"development"' : '"production"' },
  logLevel: 'info',
  plugins: [threeWebgpu, { name: 'copy-static', setup(b) { b.onEnd(copyStatic); } }],
};

// 独立运行时播放器（packages/player）：放在编辑器界面目录的 player/ 下，Core 以 /editor/player/ 提供，Web 构建从这里复制
const playerDist = path.join(uiDist, 'player');
const playerOpts = {
  ...uiOpts,
  entryPoints: [r('packages/player/src/main.ts')],
  outfile: path.join(playerDist, 'player.js'),
  sourcemap: watch ? 'linked' : false,
  plugins: [threeWebgpu, { name: 'copy-player', setup(b) { b.onEnd(() => { mkdirSync(playerDist, { recursive: true }); cpSync(r('brand/shanque-128.png'), path.join(playerDist, 'shanque-128.png')); cpSync(r('packages/player/index.html'), path.join(playerDist, 'index.html')); }); } }],
};

// 分享版网页的两个小脚本（docs/16）：share-shim.js（微信适配、音频解锁）、share.js（分享页二维码），project_share 从这里复制
const shareOpts = {
  alias,
  entryPoints: { 'share-shim': r('packages/player/src/share-shim.ts'), share: r('packages/player/src/share-page.ts') },
  outdir: playerDist, bundle: true, platform: 'browser', format: 'iife', target: 'chrome90', minify: !watch, logLevel: 'info',
};

// 机器人工作台按需打开。Web 游戏和普通编辑器入口均不引用 WASM。
const robotOpts = {
  ...uiOpts, outfile: undefined, outdir: path.join(uiDist,'robotics'),
  entryPoints: {
    lab: r('packages/editor-ui/src/robotics/lab.tsx'),
    worker: r('packages/runtime/src/robotics-worker.ts'),
    kernel: r('packages/runtime/src/robotics.ts'),
  },
  plugins: [{name:'robot-engine', setup(b) {
    b.onResolve({filter:/^@mujoco\/mujoco$/},()=>({path:'./mujoco.js',external:true}));
  }}],
};
if (watch) {
  const ctxs = await Promise.all([context(robotOpts), context(nodeOpts), context(uiOpts), context(navWorkerOpts), context(playerOpts), context(simWorkerOpts), context(netServerOpts), context(gameServerOpts), context(cloudClientOpts), context(edgeOpts), context(shareOpts)]);
  await Promise.all(ctxs.map((x) => x.watch()));
  console.log('watching…');
} else {
  await Promise.all([build(robotOpts), build(nodeOpts), build(uiOpts), build(navWorkerOpts), build(playerOpts), build(simWorkerOpts), build(netServerOpts), build(gameServerOpts), build(cloudClientOpts), build(edgeOpts), build(shareOpts)]);
  if (isolated) await build({
    ...nodeOpts, entryPoints: [r('packages/asset-convert/src/model.ts')],
    outfile: r('packages/cli/dist/check-model.mjs'),
  });

}
