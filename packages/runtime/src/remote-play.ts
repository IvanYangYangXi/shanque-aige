// 编辑器视口和独立运行时播放器共用的调试桥处理（docs/07 第 8.2 节 run_input、第 10.2 节 frameTime）。
// 两边收到 Core 的 ui.input / ui.perf 时调用这里，行为保持一致。
import type { PlaySession } from './play';
import { validateSteps, type InputStep } from './inject';
import type { PerfReport } from './profiler';

export interface InputRequest { steps: InputStep[]; realtime?: boolean; wait?: boolean }

/** 执行 run_input：realtime=false 时连续执行固定步；实时推进时真实时间连续 2 秒没有推进就返回 stalled */
export async function handleInputRequest(play: PlaySession | null | undefined, p: InputRequest, nextFrames: (n: number) => Promise<void>, isPaused: () => boolean = () => false): Promise<Record<string, unknown>> {
  if (!play?.world) throw new Error('没有在运行');
  const world = play.world;
  // 暂停中（run_start paused=true 或 run_control pause）实时输入不会推进：先校验，再直接说明怎么做（不等 2 秒 stalled）
  if (p.realtime !== false && isPaused()) {
    const issues = validateSteps(world, p.steps);
    if (issues.length) return { issues };
    return { completed: false, paused: true, frames: 0, gameSeconds: 0, steps: [], reason: '运行处于暂停状态：用 realtime=false 推进（推进完保持暂停），或 run_control(pause=false) 继续' };
  }
  const { issues, driver } = play.startInput(p.steps);
  if (!driver) return { issues };
  const f0 = world.time.fixedFrame;
  const summary = (extra: Record<string, unknown> = {}) => ({ completed: driver.completed && driver.results.every((r) => r.status !== 'aborted'), frames: driver.frames, gameSeconds: Math.round((world.time.fixedFrame - f0) / 60 * 1000) / 1000, steps: driver.results, ...extra });
  if (p.realtime === false) {
    const run = play.runHeadless(driver);
    if (p.wait === false) return { started: true, steps: driver.results.length };
    await run;
    await nextFrames(1);
    return summary({ realtime: false });
  }
  if (p.wait === false) return { started: true, steps: driver.results.length };
  let lastFrame = world.time.fixedFrame, lastAt = performance.now();
  while (!driver.completed) {
    await Promise.race([driver.done, new Promise((r) => setTimeout(r, 250))]);
    if (driver.completed || !play.world) break;
    if (world.time.fixedFrame !== lastFrame) { lastFrame = world.time.fixedFrame; lastAt = performance.now(); }
    else if (performance.now() - lastAt > 2000) { driver.abort(); return summary({ completed: false, stalled: true, reason: '运行页面在后台被浏览器暂停，固定步没有推进；用 realtime=false 重试' }); }
  }
  return summary({ realtime: true });
}

/** run_observe 用的精简帧统计 */
export function frameTimeBrief(r: PerfReport) {
  return { tier: r.tier, backend: r.backend, avgMs: r.frameTime.avg, p99Ms: r.frameTime.p99, maxMs: r.frameTime.max, fps: r.frameTime.fps, samples: r.frameTime.samples, logicMs: r.logicMs, renderMs: r.renderMs, drawCalls: r.drawCalls, triangles: r.triangles, resolutionScale: r.resolutionScale, paused: r.paused, timeScale: r.timeScale, over: r.over };
}