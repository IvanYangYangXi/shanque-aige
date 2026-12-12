// 长任务 RPC：job.status / job.list / job.cancel（docs/07 第 2 节）。
import { CoreError } from '../errors';
import type { CoreServer } from '../server';

type Handler = (params: Record<string, unknown>, client: { role: string }) => Promise<unknown>;

export function jobHandlers(server: CoreServer): Record<string, Handler> {
  const jobs = server.jobs;
  jobs.on((job) => server.project.notify({ type: 'job.changed', job }));
  return {
    'job.status': async (params) => {
      const id = typeof params.id === 'string' && params.id ? params.id : null;
      if (!id) return { jobs: jobs.list(Number(params.limit) || 20) };
      if (params.cancel === true) jobs.cancel(id);
      const wait = Math.min(Math.max(Number(params.wait) || 0, 0), 60000);
      return { job: wait > 0 ? await jobs.wait(id, wait) : jobs.get(id) };
    },
    'job.cancel': async (params) => {
      if (typeof params.id !== 'string') throw new CoreError('VALIDATION_FAILED', '缺少 id');
      return { job: jobs.cancel(params.id) };
    },
  };
}
