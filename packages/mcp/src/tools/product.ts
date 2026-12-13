// 产品化相关的 MCP 工具：project_build（Web 构建）、report_export（导出问题报告）。
// run_start 的 mode 参数在 server.ts 的 run_start 里（viewport / window / browser）。
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CoreClient } from '../core-client';

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
interface ToolResult { content: Content[]; isError?: boolean; [k: string]: unknown }

export interface ProductToolDeps {
  core: () => Promise<CoreClient>;
  ok: (data: unknown, next?: string[], extra?: { warnings?: string[] }) => ToolResult;
  wrap: <A>(fn: (a: A) => Promise<ToolResult>) => (a: A) => Promise<ToolResult>;
}

export function registerProductTools(server: McpServer, d: ProductToolDeps): void {
  server.registerTool('project_build', {
    title: '构建发布版本',
    description: '把项目构建成可以直接在浏览器里玩的静态站点，输出到项目的 build/web/（index.html + game.json + 用到的资产 + 运行时 + 项目脚本）。只带场景和配表引用到的资产；优先使用处理过的资产（.aige/cache）。构建完可以在 WorkBuddy 里用“发布为应用”把 build/web 发布成链接。目前同步执行，几秒内返回。',
    inputSchema: {
      target: z.enum(['web']).default('web'),
      scenes: z.array(z.string()).optional().describe('要发布的场景（默认 settings/build.json 的 scenes，再没有就是全部场景；起始场景总会带上）'),
      outDir: z.string().optional().describe('输出目录（相对项目根目录，必须在 build/ 下），默认 build/web'),
      multiplayer: z.boolean().optional().describe('联机版（docs/15）：额外输出 server.mjs + package.json，是一个 Node.js 应用（同一个端口提供网页和联机）。不写时按 project.json 的 multiplayer.enabled'),
    },
  }, d.wrap(async (a) => {
    const r = await (await d.core()).call('project.build', a, 600000);
    const next = r.multiplayer ? ['用“发布为应用”把 ' + r.outDir + ' 按 Node.js 应用发布（启动命令 node server.mjs，端口读 PORT）；发布后打开链接会自动建对局，右上角“复制邀请链接”发给好友', '本机试玩联机：命令行 aige serve --multiplayer "' + r.outDir + '"，开两个浏览器窗口打开同一个邀请链接'] : ['用“发布为应用”把 ' + r.outDir + ' 发布成在线链接（静态站点，入口 index.html）', '本机试玩：命令行 aige serve "' + r.outDir + '"'];
    if (!r.scripts) next.push('这次构建不含项目脚本；如果项目有脚本，先 script_check 确认构建成功再重新构建');
    const { warnings, ...data } = r;
    return d.ok(data, next, { warnings });
  }));

  server.registerTool('report_export', {
    title: '导出问题报告',
    description: '把本地错误日志、环境信息（系统、GPU、版本）、项目摘要（场景、资产数量、脚本列表，不含任何资产文件）打包成 zip，放在项目的 build/reports/。用户遇到崩溃或报错、需要反馈问题时使用。upload=true 时如果用户配置了上报地址（默认关闭）会同时上传。',
    inputSchema: {
      note: z.string().optional().describe('问题描述，写进报告的 README'),
      upload: z.boolean().default(false),
    },
    annotations: { readOnlyHint: true },
  }, d.wrap(async (a) => {
    const r = await (await d.core()).call('report.export', a, 60000);
    return d.ok(r, ['把 zip 的路径告诉用户：' + r.path + '（里面没有资产文件，可以放心发给开发者）']);
  }));
}
