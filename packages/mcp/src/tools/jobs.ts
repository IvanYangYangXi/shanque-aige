// job_status：查询长任务（烘焙、模拟、性能测试、批量导入）的进度、结果和错误，可以取消（docs/07 第 2 节）。
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolCtx } from './world';
import { perfNext, simNext } from './sim';
import { shareNext } from './share';

export function registerJobTools(server: McpServer, ctx: ToolCtx): void {
  const { core, wrap, ok } = ctx;
  server.registerTool('job_status', {
    title: '长任务状态',
    description: '查询长任务（navmesh_bake 等返回的 job_id）的状态：running / done / failed / cancelled、进度百分比、结果或错误。wait_ms > 0 时最多等这么久（任务结束会提前返回）；cancel=true 取消。不传 job_id 列出最近的任务。',
    inputSchema: {
      job_id: z.string().optional(),
      wait_ms: z.number().int().min(0).max(60000).optional().describe('最多等待毫秒数，默认 0（立即返回）'),
      cancel: z.boolean().optional(),
    },
    annotations: { readOnlyHint: false },
  }, wrap(async (a: { job_id?: string; wait_ms?: number; cancel?: boolean }) => {
    const c = await core();
    const r = await c.call('job.status', { id: a.job_id, wait: a.wait_ms, cancel: a.cancel }, Math.max(30000, (a.wait_ms ?? 0) + 10000));
    if (!a.job_id) return ok(r);
    const j = r.job as { id: string; status: string; kind: string };
    const next = j.status === 'running' ? ['任务还在运行：稍后再调用 job_status(job_id="' + j.id + '", wait_ms=5000)']
      : j.status === 'failed' ? ['按 error 修正后重新发起任务']
      : j.kind === 'sim_run' && j.status === 'done' ? simNext((j as { result?: unknown }).result)
      : j.kind === 'perf_profile' && j.status === 'done' ? perfNext((j as { result?: unknown }).result)
      : j.kind === 'project_share' && j.status === 'done' ? shareNext((j as { result?: Parameters<typeof shareNext>[0] }).result)
      : j.kind === 'navmesh_bake' && j.status === 'done' ? ['run_start 后脚本可以用 navigation.findPath 寻路；编辑器“视口 ▾ → 导航网格”可以查看覆盖范围'] : [];
    return ok(r, next);
  }));
}