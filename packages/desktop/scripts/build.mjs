// 构建桌面版主进程：src/main.ts、src/preload.ts → dist/*.cjs，复制起始页。
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(dir, 'dist');
mkdirSync(dist, { recursive: true });
const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'], logLevel: 'info' };
await Promise.all([
  build({ ...common, entryPoints: [path.join(dir, 'src/main.ts')], outfile: path.join(dist, 'main.cjs') }),
  build({ ...common, entryPoints: [path.join(dir, 'src/preload.ts')], outfile: path.join(dist, 'preload.cjs') }),
]);
copyFileSync(path.join(dir, '../../brand/shanque-128.png'), path.join(dist, 'shanque-128.png'));
copyFileSync(path.join(dir, 'src/start.html'), path.join(dist, 'start.html'));
