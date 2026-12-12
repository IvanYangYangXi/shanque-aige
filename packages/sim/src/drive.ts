// 运行中驱动（perf_profile 用，docs/07 第 10.2 节）：让 Bot 操作游戏，或让主相机沿路径平移。纯逻辑，不依赖 Node 或 DOM，
// 编辑器页面和独立运行时播放器共用（从 @aige/sim/drive 导入）。
import type { BotDef, Vec3, World } from '@aige/core';
import { BotRunner } from './bot';
import { resolveBot } from './strategies';

export interface DriveParams { bot?: { name: string; params?: Record<string, unknown> } | null; camera?: { points: Vec3[]; seconds: number } | null }

/** 开始驱动；返回停止函数和说明。projectBots 是当前脚本 build 的 defineBot（ScriptHost.bots） */
export function startDrive(world: World, projectBots: readonly BotDef[], p: DriveParams, log?: (msg: string) => void): { stop(): void; info: Record<string, unknown> } {
  if (p.bot) {
    const def = resolveBot(p.bot.name, projectBots);
    if (!def) throw new Error('Bot 不存在：' + p.bot.name);
    const bot = new BotRunner(world, def, { params: p.bot.params, onError: (m) => log?.(m) });
    return { stop: () => bot.detach(), info: { bot: def.name } };
  }
  if (p.camera && p.camera.points?.length >= 2) {
    // 主相机实体（Camera.main，没有时取第一个带 Camera 的）的位置沿折线匀速移动，朝向保持不变
    const cams = world.query(['Camera', 'Transform']);
    const cam = cams.find((e) => e.get<{ main?: boolean }>('Camera').main) ?? cams[0];
    if (!cam) throw new Error('场景里没有相机实体（带 Camera 组件），不能按相机路径跑');
    const pts = p.camera.points;
    const seg: number[] = [0];
    for (let i = 1; i < pts.length; i++) seg.push(seg[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1], pts[i]![2] - pts[i - 1]![2]));
    const total = seg[seg.length - 1]!;
    const t0 = world.time.elapsed;
    const seconds = Math.max(0.001, p.camera.seconds);
    const hook = () => {
      const tr = cam.get<{ pos: Vec3 } | undefined>('Transform');
      if (!tr) return;
      const d = Math.min(1, (world.time.elapsed - t0) / seconds) * total;
      let i = 1;
      while (i < pts.length - 1 && seg[i]! < d) i++;
      const a = pts[i - 1]!, b = pts[i]!;
      const len = seg[i]! - seg[i - 1]!;
      const k = len > 0 ? Math.min(1, Math.max(0, (d - seg[i - 1]!) / len)) : 0;
      tr.pos = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    };
    world.beforeStep.push(hook);
    return { stop: () => { const k = world.beforeStep.indexOf(hook); if (k >= 0) world.beforeStep.splice(k, 1); }, info: { camera: cam.name } };
  }
  return { stop: () => {}, info: {} };
}
