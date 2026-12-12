// 无头模拟 Worker（worker_threads）：收到一批参数后，按主线程分配的种子一局一局地跑。
// 构建时打成 packages/cli/dist/sim-worker.mjs（和 aige.mjs 放在同一目录）。
import { parentPort } from 'node:worker_threads';
import { initPhysics } from '@aige/runtime/logic';
import { runOnce, type SimBatchSpec } from './run';

type Msg = { type: 'spec'; spec: SimBatchSpec } | { type: 'run'; seed: number; index: number } | { type: 'cancel' };

let spec: SimBatchSpec | null = null;
let cancelled = false;
/** 预热：收到参数后先跑一小段（10 秒游戏时间，结果丢弃），让 JIT 编译好热点代码，第一局的倍速不被冷启动拖慢 */
let warm: Promise<unknown> = Promise.resolve();
const port = parentPort;
if (!port) throw new Error('sim-worker 只能在 Worker 里运行');
// 脚本 Promise 回调里的异常（例如 ui.cards 之后）不能让整个 Worker 退出
process.on('unhandledRejection', (e) => { port.postMessage({ type: 'log', level: 'error', msg: '脚本异步回调出错：' + ((e as Error)?.message ?? String(e)) }); });
port.on('message', (m: Msg) => {
  if (m.type === 'spec') { spec = m.spec; cancelled = false; warm = runOnce({ ...m.spec, duration: Math.min(m.spec.duration, 10) }, 0x5eed).catch(() => null); return; }
  if (m.type === 'cancel') { cancelled = true; return; }
  if (m.type === 'run') {
    if (!spec) { port.postMessage({ type: 'fatal', error: '还没有收到模拟参数' }); return; }
    const s = spec;
    warm.then(() => runOnce(s, m.seed, { cancelled: () => cancelled }))
      .then((result) => port.postMessage({ type: 'result', index: m.index, result }))
      .catch((e: Error) => port.postMessage({ type: 'failed', index: m.index, seed: m.seed, error: e?.stack ?? String(e) }));
  }
});
// 先加载 Rapier（wasm），第一局不用等
void initPhysics().then(() => port.postMessage({ type: 'ready' }), () => port.postMessage({ type: 'ready' }));