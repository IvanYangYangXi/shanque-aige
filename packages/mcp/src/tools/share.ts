// project_share：把做好的游戏分享给好友（docs/16、docs/07 第 16 节）。只生成本地文件，不发布、不上传。
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolCtx } from './world';

interface ShareOut {
  target: string; outDir: string; publishDir?: string; publicUrl: string | null;
  checks: { id: string; ok: boolean; detail: string }[]; warnings: string[]; userSteps: string[]; say: string[];
}

/** 分享结果 → hints.next（job_status 拿到结果时也用这个） */
export function shareNext(r: ShareOut | undefined): string[] {
  if (!r) return [];
  const next: string[] = [];
  const failed = r.checks.filter((c) => !c.ok);
  if (failed.length) next.push('有 ' + failed.length + ' 项检查没通过（' + failed.map((c) => c.id).join('、') + '），先把 details 告诉用户');
  next.push('把 userSteps 原样告诉用户：哪些步骤要用户确认、扫码或填写；发布和上传都要用户在当轮明确同意，不要自己执行');
  if (r.target === 'web' || r.target === 'wechat-link' || r.target === 'web-multiplayer') {
    next.push('用户同意发布后，按 WorkBuddy“发布为应用”发布 ' + r.publishDir + (r.target === 'web-multiplayer' ? '（Node 应用，node server.mjs）' : '（静态站点，入口 index.html）') + '；拿到分享链接后调用 project_share(target="' + r.target + '", publicUrl=<链接>) 重新生成带链接的卡片和二维码');
  } else if (r.target === 'wechat-miniprogram') {
    next.push(r.publicUrl ? '按 WorkBuddy 小程序流程为 ' + r.outDir + ' 注册应用卡并预览（不是网页发布；不要调用 scaffold，工程已经生成）' : '先 project_share(target="web") 并发布网页版，拿到 https 链接后再生成小程序');
  } else if (r.target === 'xiaohongshu') {
    next.push('本地模拟器：按 redapp-cli 的 dev 流程打开 ' + r.outDir + '/package（不需要登录）；上传、预览、送审按 redapp-cli 流程，先扫码预览并得到用户“预览通过”再送审');
  }
  return next;
}

export function registerShareTools(server: McpServer, ctx: ToolCtx): void {
  const { core, wrap, ok } = ctx;
  server.registerTool('project_share', {
    title: '分享给好友',
    description: '把游戏打包成可以分享给好友的版本，输出到项目的 build/share/。只生成本地文件，不发布、不上传：发布和上传都要用户在当轮明确同意后按 WorkBuddy 的流程进行。\n' +
      '- web：网页版（build/share/web）：在 Web 构建基础上加分享卡片 meta（标题、描述、og:image）、封面（自动取编辑器截图）、图标、二维码页 share.html、微信内置浏览器适配、包体积报告；之后用“发布为应用”发布这个目录得到链接\n' +
      '- wechat-link：同一个网页版目录，外加微信里转发的说明（卡片规则、WebGL 回退、音频解锁）\n' +
      '- web-multiplayer：联机网页版（build/share/web-multiplayer，Node 应用 server.mjs）；联机功能没有合并时返回 VALIDATION_FAILED\n' +
      '- wechat-miniprogram：微信小程序工程（web-view 壳指向已发布的网页版；打不开时显示备用页）。web-view 需要用户自己的已认证非个人主体小程序并配置业务域名\n' +
      '- xiaohongshu：小红书小工具代码包 ZIP + 图标（1:1）+ 封面（3:4）+ submit/preview 草稿。默认 xhsMode=card（游戏卡片，链到网页版）；小工具的 CSP 不允许 WebAssembly，游戏整包（xhsMode=game）跑不起来\n' +
      '发布后拿到链接，再调用一次并传 publicUrl，生成带链接的卡片、二维码和小程序配置。长任务：wait_ms 内没结束就返回 job_id，用 job_status 等结果。',
    inputSchema: {
      target: z.enum(['web', 'web-multiplayer', 'wechat-link', 'wechat-miniprogram', 'xiaohongshu']),
      title: z.string().max(60).optional().describe('分享标题（默认项目显示名），写回 settings/share.json'),
      description: z.string().max(200).optional().describe('一句话介绍，写回 settings/share.json'),
      publicUrl: z.string().optional().describe('网页版发布后的分享链接（“发布为应用”返回的链接），写回 settings/share.json'),
      multiplayerUrl: z.string().optional().describe('联机版发布后的链接'),
      cover: z.string().optional().describe('封面图路径（png/jpg，相对项目根目录或绝对路径）；不传时用编辑器视口截图 → 最近的运行截图 → 占位图'),
      appId: z.string().optional().describe('微信小程序 AppID（用户自己的小程序）'),
      appName: z.string().optional().describe('小红书小工具名称（≤ 14 个字符）'),
      slogan: z.string().optional().describe('小红书小工具一句话简介（≤ 14 个字符）'),
      version: z.string().optional().describe('小红书小工具版本号，三段数字，默认 1.0.0'),
      xhsMode: z.enum(['card', 'game']).optional().describe('小红书：card 游戏卡片（默认）/ game 游戏整包（目前受 CSP 限制跑不起来）'),
      wait_ms: z.number().int().min(0).max(120000).default(60000).describe('最多等待多久（默认 60 秒）；超时返回 job_id'),
    },
  }, wrap(async (a: Record<string, unknown> & { wait_ms?: number }) => {
    const { wait_ms, ...rest } = a;
    const r = await (await core()).call<{ job: { id: string; status: string; progress: number; message?: string; result?: ShareOut; error?: unknown } }>('project.share', { ...rest, wait: wait_ms ?? 60000 }, (wait_ms ?? 60000) + 30000);
    const j = r.job;
    if (j.status === 'running') return ok({ job_id: j.id, status: j.status, progress: j.progress, message: j.message }, ['分享还在进行：调用 job_status(job_id="' + j.id + '", wait_ms=10000) 等结果']);
    if (j.status !== 'done') {
      const e = (j.error ?? {}) as { code?: string; message?: string; details?: unknown[] };
      throw { code: e.code ?? 'INTERNAL', message: e.message ?? ('分享任务' + (j.status === 'cancelled' ? '已取消' : '失败')), details: e.details ?? [], hints: e.code === 'VALIDATION_FAILED' && /server\.mjs/.test(e.message ?? '') ? ['先用 target="web" 分享单机网页版'] : ['按 error 修正后重新调用 project_share'] };
    }
    const res = j.result!;
    return ok({ job_id: j.id, ...res }, shareNext(res), { warnings: res.warnings });
  }));
}