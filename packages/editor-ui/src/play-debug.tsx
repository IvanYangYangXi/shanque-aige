import { useText } from './i18n';
// Play 调试（docs/05 第 9 节）：暂停、单步、倍速、碰撞体/触发区可视化、性能档位切换和帧统计。
// 同时提供 Core 调用的 ui.runControl / ui.perf（MCP 的 run_control 和 run_observe.frameTime 走这里）。
import { useEffect, useState } from 'react';
import { services, type Tier } from '@aige/core';
import { frameTimeBrief, type PlayRuntime } from '@aige/runtime';
import * as A from './actions';
import type { Rpc } from './rpc';

export interface RunControl { pause?: boolean; step?: number; timeScale?: number; maxFps?: number; colliders?: boolean; triggers?: boolean; tier?: Tier | 'auto' }

function runtime(): PlayRuntime {
  const rt = A.viewport()?.playRt;
  if (!rt) throw Object.assign(new Error('游戏没有在运行，先 run_start'), { code: 'NOT_RUNNING' });
  return rt;
}

/** 执行调试控制，返回控制后的状态 */
export function applyRunControl(p: RunControl) {
  const rt = runtime();
  if (p.timeScale !== undefined) rt.timeScale = p.timeScale;
  if (p.maxFps !== undefined) rt.maxFps = p.maxFps;
  if (p.pause !== undefined) rt.pause(p.pause);
  if (p.step) rt.step(p.step);
  if (p.colliders !== undefined) rt.debug.colliders = p.colliders;
  if (p.triggers !== undefined) rt.debug.triggers = p.triggers;
  if (p.tier) rt.setTier(p.tier);
  return rt.debugState();
}

/** run_observe 用的精简帧统计（实现移到 @aige/runtime，播放器共用） */
export { frameTimeBrief };

export function registerPlayDebugHandlers(rpc: Rpc): void {
  rpc.handle('ui.runControl', async (p: RunControl) => applyRunControl(p ?? {}));
  rpc.handle('ui.perf', async (p: { profile?: boolean; top?: number; brief?: boolean }) => {
    const rt = A.viewport()?.playRt;
    if (!rt) return null;
    if (p?.profile) return rt.profile(p.top ?? 10);
    const r = rt.report();
    return p?.brief ? frameTimeBrief(r) : r;
  });
  // 调试和自动化测试用（只读状态 + 调试控制；脚本服务用来验证 SDK 在运行时可用）
  Object.assign(window as unknown as Record<string, unknown>, {
    __aigePlay: { state: () => A.viewport()?.playRt?.debugState() ?? null, report: () => A.viewport()?.playRt?.report() ?? null, profile: (top?: number) => A.viewport()?.playRt?.profile(top) ?? null, control: applyRunControl, services, runtime: () => A.viewport()?.playRt ?? null },
  });
}

const SPEEDS = [0.1, 0.25, 0.5, 1, 2, 4];

export function PlayDebugBar() {
  const tx = useText();
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 500); return () => clearInterval(t); }, []);
  const rt = A.viewport()?.playRt;
  if (!rt) return null;
  const r = rt.report();
  const ctl = (p: RunControl) => { try { applyRunControl(p); tick((x) => x + 1); } catch { /* 已停止 */ } };
  const k = (n: number) => (n >= 10000 ? Math.round(n / 1000) + 'k' : String(n));
  return (
    <div className="play-debug" data-testid="play-debug" style={{ position: 'absolute', left: '50%', top: 8, transform: 'translateX(-50%)', display: 'flex', gap: 6, alignItems: 'center', padding: '4px 8px', borderRadius: 6, background: 'rgba(20,23,29,.88)', border: '1px solid #3a404c', fontSize: 12, zIndex: 6, whiteSpace: 'nowrap' }}>
      <button data-act="pause" title={tx('暂停 / 继续')} onClick={() => ctl({ pause: !rt.paused })}>{rt.paused ? tx('▶ 继续') : tx('⏸ 暂停')}</button>
      <button data-act="step" title={tx('单步（1/60 秒）')} onClick={() => ctl({ step: 1 })}>{tx('⏭ 单步')}</button>
      <select data-act="speed" title={tx('时间倍速')} value={String(rt.timeScale)} onChange={(e) => ctl({ timeScale: Number(e.target.value) })}>
        {[...new Set([...SPEEDS, rt.timeScale])].sort((a, b) => a - b).map((s) => <option key={s} value={String(s)}>{s}×</option>)}
      </select>
      <select data-act="max-fps" aria-label={tx('渲染帧率上限')} title={tx('渲染帧率上限（不影响逻辑和物理步长）')} value={rt.maxFps} onChange={(e) => ctl({ maxFps: Number(e.target.value) })}>
        {[...new Set([30, 60, 90, 120, 144, 165, 240, rt.maxFps])].filter(Boolean).sort((a, b) => a - b).map((fps) => <option key={fps} value={fps}>{fps} FPS</option>)}
        <option value={0}>{tx('不限帧')}</option>
      </select>
      <label title={tx('显示碰撞体')}><input type="checkbox" data-act="colliders" checked={rt.debug.colliders} onChange={(e) => ctl({ colliders: e.target.checked })} />{tx('碰撞体')}</label>
      <label title={tx('显示触发区')}><input type="checkbox" data-act="triggers" checked={rt.debug.triggers} onChange={(e) => ctl({ triggers: e.target.checked })} />{tx('触发区')}</label>
      <select data-act="tier" title={tx('性能档位（自动检测：') + rt.tierInfo.auto + '；' + rt.tierInfo.reasons.join('；') + '）'} value={rt.tierInfo.override ? rt.settings.tier : 'auto'} onChange={(e) => ctl({ tier: e.target.value as Tier | 'auto' })}>
        <option value="auto">{tx('自动（')}{rt.tierInfo.auto}{tx('右括号')}</option>
        {(['T0', 'T1', 'T2', 'T3'] as const).map((t) => <option key={t} value={t}>{t}</option>)}
      </select>
      <span data-testid="play-stats" title={tx('帧时间平均 / P99；Draw Call；三角形；动态分辨率')}>{r.tier} · {r.frameTime.fps} fps · {r.frameTime.avg}/{r.frameTime.p99} ms · DC {r.drawCalls} · △ {k(r.triangles)} · {Math.round(r.resolutionScale * 100)}%</span>
    </div>
  );
}
