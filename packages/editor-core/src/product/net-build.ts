// Web 构建的联机部分（docs/15 第 8 节）：project.json 的 multiplayer.enabled 或 aige build web --multiplayer 时，
// 在 build/web/ 里加上 server.mjs（联机服务器，单文件，Node ≥ 20）和 package.json（start 脚本，端口读 PORT）。
// 产物可以直接用“发布为应用”按 Node.js 应用发布：一个进程、一个端口，同时提供网页、WebSocket 和 HTTP 降级通道。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { netSettingsOf, type NetSettings } from '@aige/core';
import { CoreError } from '../errors';

/** 引擎里预先构建好的联机服务器（pnpm build 生成 packages/cli/dist/net-server.mjs）；playerDir 是 packages/editor-ui/dist/player */
export function netServerFileFor(playerDir: string): string {
  return path.resolve(playerDir, '..', '..', '..', 'cli', 'dist', 'net-server.mjs');
}

export interface NetBuildResult { server: string; packageJson: string; bytes: number; settings: Required<NetSettings> }

export async function writeNetServer(outDir: string, o: { name: string; serverFile: string; settings: NetSettings }): Promise<NetBuildResult> {
  const code = await fs.readFile(o.serverFile, 'utf8').catch(() => null);
  if (code === null) throw new CoreError('NOT_FOUND', '联机服务器还没有构建：' + o.serverFile, [], ['在引擎目录执行 pnpm build']);
  const server = path.join(outDir, 'server.mjs');
  await fs.writeFile(server, code, 'utf8');
  const pkg = {
    name: (o.name || 'aige-game').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'aige-game',
    version: '1.0.0',
    private: true,
    type: 'module',
    description: '山雀（AIGE）联机游戏：node server.mjs 启动，端口读 PORT 环境变量（默认 8080）',
    scripts: { start: 'node server.mjs' },
    engines: { node: '>=20' },
  };
  const packageJson = path.join(outDir, 'package.json');
  await fs.writeFile(packageJson, JSON.stringify(pkg, null, 2), 'utf8');
  return { server, packageJson, bytes: Buffer.byteLength(code) + Buffer.byteLength(JSON.stringify(pkg)), settings: netSettingsOf(o.settings) };
}
