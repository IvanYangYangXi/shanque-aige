import path from 'node:path';
import { CoreError } from './errors';
import { ProjectService } from './project';
import { CoreServer, type CoreServerOptions } from './server';
import { probeSession, readSession } from './session';

export * from './errors';
export * from './history';
export * from './project';
export * from './server';
export * from './session';
export * from './create';
export * from './fsutil';

export interface StartCoreOptions extends CoreServerOptions {
  projectDir: string;
}

/** 启动 Core：同一个项目同一时间只允许一个 Core。 */
export async function startCore(o: StartCoreOptions): Promise<CoreServer> {
  const root = path.resolve(o.projectDir);
  if (o.writeSessionFile !== false) {
    const s = await readSession(root);
    if (s && s.pid !== process.pid && (await probeSession(s))) {
      throw new CoreError('BUSY', '这个项目已经有 Core 在运行（pid ' + s.pid + '）', [], ['编辑器地址：' + s.url]);
    }
  }
  const project = await ProjectService.open(root);
  const server = new CoreServer(project, o);
  await server.start();
  return server;
}
