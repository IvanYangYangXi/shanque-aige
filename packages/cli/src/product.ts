// aige build web / serve / report（docs/04 第 12 节、docs/05 第 11 节）。
// Core 在运行时通过 Core 执行（Core 是项目数据唯一写入者）；没有运行时在本进程里以无头方式打开项目。
import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildWeb, CoreError, exportReport, ProjectService, probeSession, readSession, serveStatic, type ReportResult, type WebBuildResult } from '@aige/editor-core';
import { ensureCore } from '@aige/mcp';
import { startNetServer } from '@aige/net-server';

export interface ProductCliEnv { home: string; cliPath: string }

async function withProject<T>(dir: string, env: ProductCliEnv, viaCore: (call: (m: string, p: unknown) => Promise<any>) => Promise<T>, local: (p: ProjectService) => Promise<T>): Promise<T> {
  const s = await readSession(dir);
  if (s && (await probeSession(s))) {
    const c = await ensureCore(dir, { cliPath: env.cliPath });
    try { return await viaCore((m, p) => c.call(m, p, 600000)); } finally { c.close(); }
  }
  const p = await ProjectService.open(dir);
  try { return await local(p); } finally { await p.close(); }
}

/** 本机跑联机服务器（和 build/web/server.mjs 同一份代码，在本进程里运行） */
async function serveNet(dir: string, port?: string): Promise<void> {
  const h = await startNetServer({ dir, port: port ? Number(port) : 7300, log: (l, m) => process.stdout.write((l === 'error' ? '错误：' : '') + m + '\n') });
  process.stdout.write('联机试玩地址：' + h.url + '（打开后自动建对局，右上角复制邀请链接给另一个窗口；Ctrl+C 结束）\n');
  await new Promise(() => {});
}

const mb = (n: number) => (n / 1048576).toFixed(2) + ' MB';

export async function runProductCommand(cmd: string, rest: string[], env: ProductCliEnv): Promise<void> {
  if (cmd === 'build') {
    const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { out: { type: 'string' }, scene: { type: 'string', multiple: true }, serve: { type: 'boolean' }, port: { type: 'string' }, multiplayer: { type: 'boolean' } } });
    const [target, dirArg] = positionals;
    if (target !== 'web') throw new CoreError('VALIDATION_FAILED', '用法：aige build web [项目目录]（目前只支持 web）');
    const dir = path.resolve(dirArg ?? process.cwd());
    const playerDir = path.join(env.home, 'packages', 'editor-ui', 'dist', 'player');
    const r = await withProject<WebBuildResult>(dir, env,
      (call) => call('project.build', { target: 'web', outDir: values.out, scenes: values.scene, multiplayer: values.multiplayer }),
      (p) => buildWeb(p, { playerDir, compileWith: env.home, outDir: values.out, scenes: values.scene, multiplayer: values.multiplayer }));
    process.stdout.write('Web 构建完成：' + r.outDir + '\n  场景 ' + r.scenes.length + ' 个；资产 ' + r.assets.included + ' 个（裁剪掉 ' + r.assets.excluded + ' 个，使用处理过的产物 ' + r.assets.processed + ' 个）；脚本 ' + (r.scripts ? 'build ' + r.scripts.buildId : '无') + '\n  ' + r.files + ' 个文件，' + mb(r.bytes) + '，' + r.durationMs + 'ms\n');
    for (const w of r.warnings) process.stdout.write('  警告：' + w + '\n');
    if (r.multiplayer) process.stdout.write('  联机：server.mjs + package.json（最多 ' + r.multiplayer.maxPlayers + ' 人）；启动：cd 到输出目录执行 ' + r.multiplayer.start + '\n');
    if (values.serve && r.multiplayer) { await serveNet(r.outDir, values.port); return; }
    if (values.serve) {
      const srv = await serveStatic(r.outDir, values.port ? Number(values.port) : 0);
      process.stdout.write('试玩地址：' + srv.url + '（Ctrl+C 结束）\n');
      await new Promise(() => {});
    }
    return;
  }
  if (cmd === 'serve') {
    const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { port: { type: 'string' }, multiplayer: { type: 'boolean' } } });
    if (values.multiplayer) { await serveNet(path.resolve(positionals[0] ?? 'build/web'), values.port); return; }
    const srv = await serveStatic(path.resolve(positionals[0] ?? 'build/web'), values.port ? Number(values.port) : 0);
    process.stdout.write('静态服务：' + srv.url + '（Ctrl+C 结束）\n');
    await new Promise(() => {});
    return;
  }
  if (cmd === 'report') {
    const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { note: { type: 'string' }, upload: { type: 'boolean' } } });
    const dir = path.resolve(positionals[0] ?? process.cwd());
    const r = await withProject<ReportResult>(dir, env,
      (call) => call('report.export', { note: values.note, upload: values.upload === true }),
      (p) => exportReport({ project: p, note: values.note, upload: values.upload === true }));
    process.stdout.write('问题报告：' + r.path + '（' + (r.bytes / 1024).toFixed(1) + ' KB，' + r.files.length + ' 个文件）\n');
    if (r.uploaded === true) process.stdout.write('已上传\n');
    else if (r.uploaded === false) process.stdout.write('没有上传：' + r.uploadError + '\n');
  }
}
