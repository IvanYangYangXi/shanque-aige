// 导航烘焙 Worker 入口（构建成 packages/cli/dist/nav-worker.mjs）。
import { parentPort } from 'node:worker_threads';
import { bakeNav, type NavBakeInput } from './nav-bake';

parentPort?.on('message', async (msg: NavBakeInput) => {
  try {
    const r = await bakeNav(msg);
    parentPort!.postMessage({ ok: true, ...r }, [r.data.buffer as ArrayBuffer]);
  } catch (e) {
    parentPort!.postMessage({ ok: false, error: (e as Error).message ?? String(e) });
  }
});
