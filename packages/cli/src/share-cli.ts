// aige share <渠道> [项目目录]（docs/16）：生成分享产物，只写本地文件，不发布、不上传。
// Core 在运行时交给 Core（project.share）；没有运行时在本进程里无头执行（封面取最近的截图或占位图）。
import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildWeb, CoreError, keepShareFiles, ProjectService, probeSession, readSession, runShare, SHARE_TARGETS, type ShareParams, type ShareResult, type ShareTarget } from '@aige/editor-core';
import { ensureCore } from '@aige/mcp';

export async function runShareCommand(rest: string[], env: { home: string; cliPath: string }): Promise<void> {
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
    url: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' }, cover: { type: 'string' },
    'app-id': { type: 'string' }, 'app-name': { type: 'string' }, slogan: { type: 'string' }, version: { type: 'string' }, mode: { type: 'string' },
  } });
  const [target, dirArg] = positionals;
  if (!target || !SHARE_TARGETS.includes(target as ShareTarget)) throw new CoreError('VALIDATION_FAILED', '用法：aige share <' + SHARE_TARGETS.join('|') + '> [项目目录] [--url <已发布的链接>] [--title ..] [--description ..] [--cover <图片>]');
  const dir = path.resolve(dirArg ?? process.cwd());
  const params: ShareParams = {
    target: target as ShareTarget, publicUrl: values.url, title: values.title, description: values.description, cover: values.cover,
    appId: values['app-id'], appName: values['app-name'], slogan: values.slogan, version: values.version,
    xhsMode: values.mode === 'game' ? 'game' : values.mode === 'card' ? 'card' : undefined,
  };
  let r: ShareResult;
  const s = await readSession(dir);
  if (s && (await probeSession(s))) {
    const c = await ensureCore(dir, { cliPath: env.cliPath });
    try {
      let job = (await c.call('project.share', { ...params, wait: 120000 }, 150000)).job;
      while (job.status === 'running') job = (await c.call('job.status', { id: job.id, wait: 30000 }, 40000)).job;
      if (job.status !== 'done') throw new CoreError('INTERNAL', '分享失败：' + JSON.stringify(job.error));
      r = job.result;
    } finally { c.close(); }
  } else {
    const p = await ProjectService.open(dir);
    const playerDir = path.join(env.home, 'packages', 'editor-ui', 'dist', 'player');
    try { r = await runShare({ project: p, playerDir, build: (o) => buildWeb(p, { playerDir, compileWith: env.home, outDir: o.outDir, keep: keepShareFiles }) }, params); } finally { await p.close(); }
  }
  const out = process.stdout;
  out.write('分享产物：' + r.outDir + '（' + r.durationMs + 'ms）\n');
  if (r.publishDir && r.publishDir !== r.outDir) out.write('发布 / 上传时用：' + r.publishDir + '\n');
  if (r.size) out.write('包体积：' + r.size.files + ' 个文件，' + (r.size.bytes / 1048576).toFixed(2) + ' MB（gzip 后约 ' + (r.size.gzipBytes / 1048576).toFixed(2) + ' MB）\n');
  for (const c of r.checks) out.write('  ' + (c.ok ? '✓ ' : '✕ ') + c.detail + '\n');
  for (const w of r.warnings) out.write('  注意：' + w + '\n');
  out.write('接下来：\n');
  r.userSteps.forEach((x, i) => out.write('  ' + (i + 1) + '. ' + x + '\n'));
  out.write('说明文件：' + path.join(dir, r.readme) + '\n');
}