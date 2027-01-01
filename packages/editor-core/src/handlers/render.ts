// 运行调试和性能采集的 Core RPC（docs/07 第 10 节）：run.control（暂停、单步、倍速、碰撞体可视化、档位）、run.perf（帧统计和归因）。
// 实际执行在编辑器页面（ui.runControl / ui.perf），Core 只做转发和校验。
import { CoreError } from '../errors';
import { isMaxFps } from '@aige/core';

export interface RenderHandlerContext {
  /** 取一个已连接的编辑器页面，没有时抛 EDITOR_UNAVAILABLE */
  editor(): unknown;
  request(editor: unknown, method: string, params: unknown, timeoutMs?: number): Promise<unknown>;
  running(): unknown;
}

type Method = (params: Record<string, unknown>) => Promise<unknown>;

const TIERS = ['auto', 'T0', 'T1', 'T2', 'T3'];

function notRunning(): CoreError {
  return new CoreError('NOT_RUNNING', '游戏没有在运行', [], ['先调用 run_start']);
}

export function renderHandlers(ctx: RenderHandlerContext): Record<string, Method> {
  return {
    'run.control': async (params) => {
      if (!ctx.running()) throw notRunning();
      const details: { path: string; reason: string }[] = [];
      const out: Record<string, unknown> = {};
      if (params.maxFps !== undefined) {
        if (!isMaxFps(params.maxFps)) details.push({ path: 'maxFps', reason: '必须是非负安全整数，0 表示不限帧' });
        else out.maxFps = params.maxFps;
      }
      if (params.pause !== undefined) { if (typeof params.pause !== 'boolean') details.push({ path: 'pause', reason: '必须是 true 或 false' }); else out.pause = params.pause; }
      if (params.step !== undefined) { const n = Number(params.step); if (!Number.isInteger(n) || n < 1 || n > 600) details.push({ path: 'step', reason: '必须是 1～600 的整数（固定步，每步 1/60 秒）' }); else out.step = n; }
      if (params.timeScale !== undefined) { const n = Number(params.timeScale); if (!(n >= 0.05 && n <= 10)) details.push({ path: 'timeScale', reason: '必须在 0.05～10 之间' }); else out.timeScale = n; }
      for (const k of ['colliders', 'triggers'] as const) if (params[k] !== undefined) { if (typeof params[k] !== 'boolean') details.push({ path: k, reason: '必须是 true 或 false' }); else out[k] = params[k]; }
      if (params.tier !== undefined) { if (!TIERS.includes(String(params.tier))) details.push({ path: 'tier', reason: '必须是 auto / T0 / T1 / T2 / T3' }); else out.tier = params.tier; }
      if (details.length) throw new CoreError('VALIDATION_FAILED', 'run_control 参数不合法', details);
      const ed = ctx.editor();
      return ctx.request(ed, 'ui.runControl', out);
    },
    'run.perf': async (params) => {
      if (!ctx.running()) throw notRunning();
      const ed = ctx.editor();
      const r = await ctx.request(ed, 'ui.perf', { profile: params.profile !== false, top: Number(params.top) || 10 }, 20000);
      if (!r) throw notRunning();
      return r;
    },
  };
}
