// perf_profile 在编辑器页面里的驱动（docs/07 第 10.2 节）：运行中让 Bot 操作游戏或让相机沿路径平移（@aige/sim/drive），重置帧统计。
import { startDrive, type DriveParams } from '@aige/sim/drive';
import * as A from './actions';
import type { Rpc } from './rpc';

let active: { stop(): void } | null = null;

export function registerPerfDriveHandlers(rpc: Rpc): void {
  rpc.handle('ui.perfDrive', async (p: DriveParams & { reset?: boolean }) => {
    const rt = A.viewport()?.playRt;
    const world = rt?.world;
    if (!rt || !world) throw Object.assign(new Error('游戏没有在运行，先 run_start'), { code: 'NOT_RUNNING' });
    active?.stop();
    const d = startDrive(world, rt.session.scripts?.bots ?? [], p ?? {}, (m) => console.warn(m));
    active = d;
    if (p?.reset) rt.profiler.reset();
    return d.info;
  });
  rpc.handle('ui.perfReset', async () => { A.viewport()?.playRt?.profiler.reset(); return null; });
}
