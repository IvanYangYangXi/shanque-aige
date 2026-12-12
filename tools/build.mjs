// 构建：Node 端打成单文件 packages/cli/dist/aige.mjs；编辑器界面打成 packages/editor-ui/dist/。
import { build, context } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const watch = process.argv.includes('--watch');
const r = (...p) => path.join(root, ...p);

const uiDist = r('packages/editor-ui/dist');
rmSync(uiDist, { recursive: true, force: true });
mkdirSync(uiDist, { recursive: true });
const copyStatic = () => {
  cpSync(r('packages/editor-ui/index.html'), path.join(uiDist, 'index.html'));
  cpSync(r('packages/editor-ui/src/editor.css'), path.join(uiDist, 'editor.css'));
};

const nodeOpts = {
  entryPoints: [r('packages/cli/src/main.ts')],
  outfile: r('packages/cli/dist/aige.mjs'),
  bundle: true, platform: 'node', format: 'esm', target: 'node24', sourcemap: 'linked',
  external: ['bufferutil', 'utf-8-validate'],
  banner: { js: "import { createRequire as __aigeCreateRequire } from 'node:module'; const require = __aigeCreateRequire(import.meta.url);" },
  logLevel: 'info',
};

const threeWebgpu = {
  name: 'three-webgpu',
  setup(b) {
    b.onResolve({ filter: /^three$/ }, async (args) => b.resolve('three/webgpu', { kind: args.kind, resolveDir: args.resolveDir }));
  },
};

const uiOpts = {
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
  plugins: [threeWebgpu, { name: 'copy-player', setup(b) { b.onEnd(() => { mkdirSync(playerDist, { recursive: true }); cpSync(r('packages/player/index.html'), path.join(playerDist, 'index.html')); }); } }],
};

if (watch) {
  const [a, b, c] = await Promise.all([context(nodeOpts), context(uiOpts), context(playerOpts)]);
  await Promise.all([a.watch(), b.watch(), c.watch()]);
  console.log('watching…');
} else {
  await Promise.all([build(nodeOpts), build(uiOpts), build(playerOpts)]);
}