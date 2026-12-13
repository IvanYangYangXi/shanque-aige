// 无头模拟 sim_run（docs/07 第 12.1 节）。长任务：返回 job_id，用 job_status 取结果；wait_ms > 0 时最多等这么久。
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CoreError } from '@aige/editor-core';
import { z } from 'zod';
import type { ToolCtx } from './world';

/* eslint-disable @typescript-eslint/no-explicit-any */
const metric = z.object({
  name: z.string().describe('结果里的指标名'),
  event: z.string().describe('事件类型（脚本 events.emit 的 type）'),
  kind: z.enum(['count', 'sum', 'observe', 'set']).optional().describe('count（默认，每个事件加 1）/ sum（累加 field）/ observe（field 作为样本，汇总给分位数和分布）/ set（最后一个值）'),
  field: z.string().optional().describe('事件数据里的数字字段，点分隔路径'),
  by: z.string().optional().describe('细分键所在字段（count/sum），汇总里给出各键占比'),
  where: z.record(z.string(), z.unknown()).optional().describe('只统计这些字段等于给定值的事件'),
});
const endRule = z.object({
  event: z.string().optional().describe('收到这个事件时结束'),
  none: z.array(z.string()).optional().describe('场景里不再有同时带这些组件的实体时结束'),
  gone: z.string().optional().describe('这个实体（名字或 ID）不存在时结束'),
  outcome: z.string().optional().describe('结局名，默认 end'),
  outcomeField: z.string().optional().describe('event 规则：从事件数据的这个字段取结局名'),
});

export function registerSimTools(server: McpServer, ctx: ToolCtx): void {
  const { core, wrap, ok } = ctx;
  server.registerTool('sim_run', {
    title: '无头模拟',
    description: '在 Node Worker 里无头运行当前场景（物理、寻路、项目脚本，不渲染），多个种子并行，Bot 通过 input.json 的动作操作游戏，统计指标并汇总（均值、分位数、分布、结局比例）。数值平衡、回归、确定性检查用它。\n' +
      '- 每局在脚本调用 metrics.finish(结局)、满足 end 规则或到 duration 秒（结局 timeout）时结束\n' +
      '- 指标：脚本里用 metrics.count/sum/set/observe 上报（by 参数给细分占比）；也可以不改脚本，用 metrics 参数从事件派生\n' +
      '- 内置 Bot：aige.idle、aige.wander、aige.seek（走向最近的目标）、aige.fight（攻击最近的目标、可拉开距离）；项目脚本可以用 defineBot 注册自己的 Bot。action="bots" 列出全部 Bot 和参数\n' +
      '- 返回 job；用 job_status(job_id, wait_ms) 取结果（summary + 每局精简结果；完整结果写在 report 文件里）。wait_ms > 0 时直接等结果',
    inputSchema: {
      action: z.enum(['run', 'bots']).optional().describe('run（默认）或 bots（列出可用 Bot）'),
      scene: z.string().optional().describe('场景路径，默认当前场景'),
      runs: z.number().int().optional().describe('局数（种子从 seed 开始连续），默认 10，最多 1000'),
      seed: z.number().int().optional().describe('起始种子，默认 1'),
      seeds: z.array(z.number().int()).optional().describe('直接指定种子列表（优先于 runs/seed）'),
      duration: z.number().optional().describe('每局最长游戏秒数，默认 120'),
      bot: z.object({ name: z.string(), params: z.record(z.string(), z.unknown()).optional() }).optional().describe('Bot 策略，例如 { name: "aige.seek", params: { target: { components: ["Coin"] } } }；不写时不操作'),
      targets: z.array(z.object({
        source: z.enum(['outcomes', 'totals', 'values', 'samples']),
        name: z.string().min(1), min: z.number().optional(), max: z.number().optional(),
      }).strict()).min(1).max(32).optional().describe('按结局比例或指标均值验收，至少一个边界（含），返回 job.result.assessment。例 [{source:"outcomes", name:"solved", min:0.8}]'),
      metrics: z.array(metric).optional().describe('仅从事件派生指标时传对象数组。脚本已上报的指标只填 targets，省略 metrics'),
      end: z.array(endRule).optional().describe('额外的结束条件'),
      watches: z.array(z.string()).optional().describe('结束时记录这些 debug.watch 的值（数字进入汇总）'),
      workers: z.number().int().optional().describe('并行 Worker 数，默认 min(局数, CPU 核数-1, 8)'),
      wait_ms: z.number().int().min(0).max(600000).optional().describe('最多等待毫秒数；0（默认）立即返回 job'),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async (a: any) => {
    const c = await core();
    if (a.action === 'bots') {
      if (a.targets || a.bot || a.runs !== undefined || a.seeds) {
        throw new CoreError('VALIDATION_FAILED', 'action="bots" 只列出策略。执行模拟请改为 action="run"，保留 bot、runs 和 targets。');
      }
      const r = await c.call('sim.bots', {});
      return ok(r, ['sim_run(bot={ name, params }) 运行；项目 Bot 在脚本里用 defineBot 注册']);
    }
    const { wait_ms, action, ...params } = a;
    void action;
    const r = await c.call<{ job: { id: string; status: string; result?: any; error?: any }; warnings: string[] }>('sim.run', params, 60000);
    let job = r.job;
    if (wait_ms && job.status === 'running') job = (await c.call<{ job: any }>('job.status', { id: job.id, wait: wait_ms }, wait_ms + 15000)).job;
    const next = job.status === 'running' ? ['用 job_status(job_id="' + job.id + '", wait_ms=30000) 取结果']
      : job.status === 'done' ? simNext(job.result) : ['按 error 修正后重新运行'];
    return ok({ job }, next, { warnings: r.warnings });
  }));
}

/** perf_profile：在编辑器页面里按档位运行并采集帧时间、Draw Call、三角形、贴图内存和归因 */
export function registerPerfTools(server: McpServer, ctx: ToolCtx): void {
  const { core, wrap, ok } = ctx;
  server.registerTool('perf_profile', {
    title: '性能分析',
    description: '在编辑器页面里依次按指定档位（默认 T0、T1、T3，强制档位）运行当前场景：预热后采样，返回每个档位的帧时间（平均、P99、fps）、Draw Call、三角形、贴图内存、超出档位预算的项，以及造成超标的实体、材质和贴图（按三角形 / Draw Call / 贴图内存排序）。\n' +
      '- 驱动方式三选一：不操作（默认）；bot（和 sim_run 同一套 Bot，例如 { name: "aige.wander" }）；camera（主相机沿 points 匀速平移）\n' +
      '- 需要编辑器页面打开且在前台（后台标签页的帧会被浏览器暂停）；会占用运行（结束时自动 run_stop）\n' +
      '- 长任务：返回 job，用 job_status 取结果；wait_ms > 0 时直接等结果',
    inputSchema: {
      scene: z.string().optional(),
      mode: z.enum(['viewport', 'window', 'browser']).optional().describe('viewport（默认，编辑器视口内）/ window（独立窗口，需要桌面版）/ browser（独立运行时播放器，返回地址后要在浏览器里打开，20 秒内没连上会失败）'),
      tiers: z.array(z.enum(['T0', 'T1', 'T2', 'T3'])).optional().describe('默认 ["T0", "T1", "T3"]'),
      seconds: z.number().optional().describe('每个档位采样秒数，默认 5'),
      warmup: z.number().optional().describe('每个档位预热秒数（不计入），默认 1.5'),
      seed: z.number().int().optional(),
      bot: z.object({ name: z.string(), params: z.record(z.string(), z.unknown()).optional() }).optional(),
      camera: z.object({ points: z.array(z.tuple([z.number(), z.number(), z.number()])), seconds: z.number().optional() }).optional().describe('相机路径：主相机位置沿折线匀速移动（朝向不变），seconds 是走完全程的游戏秒数'),
      top: z.number().int().optional().describe('归因列表长度，默认 5'),
      wait_ms: z.number().int().min(0).max(600000).optional(),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async (a: any) => {
    const c = await core();
    const { wait_ms, ...params } = a;
    const r = await c.call<{ job: any }>('perf.profile', params, 30000);
    let job = r.job;
    if (wait_ms && job.status === 'running') job = (await c.call<{ job: any }>('job.status', { id: job.id, wait: wait_ms }, wait_ms + 15000)).job;
    const next = job.status === 'running' ? ['用 job_status(job_id="' + job.id + '", wait_ms=30000) 取结果'] : job.status === 'done' ? perfNext(job.result) : ['按 error 修正后重试'];
    return ok({ job }, next, { warnings: job.result?.warnings });
  }));
}

export function perfNext(res: any): string[] {
  if (!res?.table) return [];
  const bad = res.table.filter((t: any) => !t.pass);
  if (!bad.length) return ['全部档位都在预算内（' + res.table.map((t: any) => t.tier + ' P99 ' + t.p99Ms + 'ms').join('，') + '）'];
  return [...(res.advice ?? []).slice(0, 5), '改完后对同样的档位再跑一次 perf_profile 对比'];
}

/** 模拟完成后的下一步建议 */
export function simNext(res: any): string[] {
  const out: string[] = [];
  const s = res?.summary;
  if (!s) return out;
  if (res.assessment) {
    out.push(res.assessment.pass ? '模拟目标全部达标' : '验收未通过，请核对 assessment.checks 和模拟错误');
    for (const c of res.assessment.checks) if (!c.pass) out.push(c.source + '.' + c.name + '：' + c.reason + '，实测 ' + (c.actual ?? '无'));
  }
  if (s.scriptErrors?.length) { const e = s.scriptErrors[0]; out.push('脚本运行时出错：' + (e.file ? e.file + ':' + e.line : e.system) + ' ' + e.message + '（' + e.runs + ' 局），先修复再看指标'); }
  if (s.outcomes?.timeout?.rate > 0.5) out.push('超过一半的局到时长还没结束（timeout）：检查结束条件（metrics.finish / end 参数）或 Bot 策略');
  if (s.outcomes?.error) out.push('有 ' + s.outcomes.error.count + ' 局引擎出错，见 summary.errors');
  out.push('完整结果见 ' + res.report + '；改数值后用同样的种子再跑一次比较');
  return out;
}