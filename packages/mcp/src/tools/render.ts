// 运行调试工具（docs/07 第 10 节）：run_control。帧时间由 run_observe 的 frameTime 返回；perf_profile 由 sim 车道基于 run.perf 实现。
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { CoreClient } from '../core-client';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ok = (data: unknown, next?: string[]) => any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Wrap = <A>(fn: (a: A) => Promise<any>) => (a: A) => Promise<any>;

export function registerRenderTools(server: McpServer, d: { core: () => Promise<CoreClient>; ok: Ok; wrap: Wrap }): void {
  server.registerTool('run_control', {
    title: '运行调试控制',
    description: '控制正在运行的游戏（视口内或 run_start 的独立运行时）：暂停/继续、单步（固定步 1/60 秒）、时间倍速、显示碰撞体和触发区、切换性能档位（T0～T3 或 auto）。只影响这次运行，不改项目数据。需要先 run_start。',
    inputSchema: {
      pause: z.boolean().optional().describe('true 暂停，false 继续'),
      step: z.number().int().min(1).max(600).optional().describe('暂停并单步推进 N 个固定步'),
      timeScale: z.number().min(0.05).max(10).optional(),
      maxFps: z.number().int().nonnegative().optional().describe('渲染帧率上限，默认 60，可设 120、144 等，0 跟随设备。不影响逻辑步长和倍速。'),
      colliders: z.boolean().optional().describe('显示碰撞体（绿色；角色控制器青色）'),
      triggers: z.boolean().optional().describe('显示触发区（黄色：仅触发碰撞体、传送点范围）'),
      tier: z.enum(['auto', 'T0', 'T1', 'T2', 'T3']).optional().describe('性能档位；auto 恢复自动检测结果'),
    },
  }, d.wrap(async (a) => {
    const r = await (await d.core()).call('run.control', a);
    const next = ['用 run_observe(screenshot=true) 查看画面；frameTime 字段是最近约 10 秒的帧时间'];
    if ((a as { step?: number }).step) next.unshift('已单步；再次调用 step 继续单步，pause=false 恢复运行');
    return d.ok(r, next);
  }));
}
