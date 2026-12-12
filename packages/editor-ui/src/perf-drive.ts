// perf_profile 在编辑器页面里的驱动（docs/07 第 10.2 节）：运行中让 Bot 操作游戏，或让相机沿路径平移；重置帧统计。
// Bot 用 @aige/sim 的纯逻辑部分（和无头模拟同一套 BotRunner 与内置策略），项目 Bot 来自当前脚本 build。
import type { Vec3 } from '@aige/core';
import { BotRunner } from '@aige/sim/bot';
import { resolveBot } from '@aige/sim/strategies';
import * as A from './actions';
import type { Rpc } from './rpc';

interface DriveParams { bot?: { name: string; params?: Record<string, unknown> } | null; camera?: { points: Vec3[]; seconds: number } | null; reset?: boolean }

let active: { stop(): void } | null = null;

export function registerPerfDriveHandlers(rpc: Rpc): void {
  rpc.handle('ui.perfDrive', async (p: DriveParams) => {
    const rt = A.viewport()?.playRt;
    const world = rt?.world;
    if (!rt || !world) throw Object.assign(new Error('游戏没有在运行，先 run_start'), { code: 'NOT_RUNNING' });
    active?.stop();
    active = null;
    const out: Record<string, unknown> = {};
    if (p?.bot) {
      const def = resolveBot(p.bot.name, rt.session.scripts?.bots ?? []);
      if (!def) throw new Error('Bot 不存在：' + p.bot.name);
      const bot = new BotRunner(world, def, { params: p.bot.params, onError: (m) => console.warn(m) });
      active = { stop: () => bot.detach() };
      out.bot = def.name;
    } else if (p?.camera && p.camera.points?.length) {
      // 相机路径：主相机实体（Camera.main，没有时取第一个带 Camera 的）的位置沿折线匀速移动，朝向保持不变
      const cam = world.query(['Camera', 'Transform']).find((e) => e.get<{ main?: boolean }>('Camera').main) ?? world.query(['Camera', 'Transform'])[0];
      if (!cam) throw new Error('场景里没有相机实体（带 Camera 组件），不能按相机路径跑');
      const pts = p.camera.points;
      const seg: number[] = [0];
      for (let i = 1; i < pts.length; i++) seg.push(seg[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1], pts[i]![2] - pts[i - 1]![2]));
      const total = seg[seg.length - 1]!;
      const t0 = world.time.elapsed;
      const hook = () => {
        const tr = cam.get<{ pos: Vec3 }>('Transform');
        if (!tr) return;
        const u = Math.min(1, (world.time.elapsed - t0) / Math.max(0.001, p.camera!.seconds));
        const d = u * total;
        let i = 1;
        while (i < pts.length - 1 && seg[i]! < d) i++;
        const a = pts[Math.max(0, i - 1)]!, b = pts[Math.min(i, pts.length - 1)]!;
        const len = (seg[i] ?? 0) - (seg[i - 1] ?? 0);
        const k = len > 0 ? (d - seg[i - 1]!) / len : 0;
        tr.pos = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
      };
      world.beforeStep.push(hook);
      active = { stop: () => { const k = world.beforeStep.indexOf(hook); if (k >= 0) world.beforeStep.splice(k, 1); } };
      out.camera = cam.name;
    }
    if (p?.reset) rt.profiler.reset();
    return out;
  });
  rpc.handle('ui.perfReset', async () => { A.viewport()?.playRt?.profiler.reset(); return null; });
}
