// Optional adapter for an existing Fly app. The build directory stays provider-neutral.
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { CoreError } from '@aige/editor-core';

export async function publishWeb(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    app: { type: 'string' }, region: { type: 'string' }, 'dry-run': { type: 'boolean' },
  } });
  const [provider, folder] = positionals;
  const app = values.app, region = values.region;
  if (provider !== 'fly' || !app || !/^[a-z0-9][a-z0-9-]{1,61}$/.test(app) || !region || !/^[a-z]{3}$/.test(region))
    throw new CoreError('VALIDATION_FAILED', 'aige publish fly <Web 构建目录> --app <已有应用> --region <三字区域> [--dry-run]');
  const dir = path.resolve(folder || 'build/web');
  for (const file of ['index.html', 'game.json', 'game-services.json', 'server.mjs', 'Dockerfile'])
    if (!(await fs.stat(path.join(dir, file)).catch(() => null))?.isFile()) throw new CoreError('NOT_FOUND', '请先构建启用 accounts 的 Web 项目，缺少 ' + file);
  const config = [
    'app = "' + app + '"', 'primary_region = "' + region + '"',
    '[build]', '  dockerfile = "Dockerfile"',
    '[http_service]', '  internal_port = 8080', '  force_https = true',
    '  auto_start_machines = true', '  auto_stop_machines = "stop"',
    '[[mounts]]', '  source = "aige_data"', '  destination = "/data"', '',
  ].join('\n');
  const url = 'https://' + app + '.fly.dev/';
  if (values['dry-run']) {
    process.stdout.write('预演，未上传：' + dir + '\n目标：' + url + '\n' + config);
    return;
  }
  // Never pass arbitrary project scripts to a shell. Only invoke the installed provider CLI.
  const file = path.join(dir, 'aige-fly.toml');
  await fs.writeFile(file, config, { flag: 'wx' });
  try {
    await new Promise<void>((resolve, reject) => {
      const proc = spawn('flyctl', ['deploy', '--config', file, '--remote-only', '--ha=false'], { cwd: dir, stdio: 'inherit', windowsHide: true });
      proc.on('error', reject);
      proc.on('exit', code => code === 0 ? resolve() : reject(new Error('flyctl 发布失败：' + code)));
    });
    const settings = JSON.parse(await fs.readFile(path.join(dir,'game-services.json'),'utf8'));
    const result = await fetch(url + 'api/game/' + (settings.cloud ? settings.cloud.gameId + '/' : '') + 'me', { signal: AbortSignal.timeout(20000) });
    if (!result.ok || !('user' in (await result.json() as object))) throw new Error('应用已部署，账号服务尚未通过检查：' + url);
    process.stdout.write('已发布：' + url + '\n');
  } finally { await fs.unlink(file); }
}
