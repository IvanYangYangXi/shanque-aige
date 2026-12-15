// 大场景、地形、植被、导航的 MCP 工具（docs/07 第 3 节：terrain_edit、foliage_scatter、navmesh_bake；新建大场景见 world_manage）。
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface ToolCtx {
  core: () => Promise<{ call<T = any>(method: string, params?: unknown, timeoutMs?: number): Promise<T> }>;
  wrap: <A>(fn: (a: A) => Promise<any>) => (a: A) => Promise<any>;
  ok: (data: unknown, next?: string[], extra?: { warnings?: string[]; txn?: string | null }) => any;
}

const xz = z.tuple([z.number(), z.number()]);
const rect = z.object({ min: xz, max: xz });

export function registerWorldTools(server: McpServer, ctx: ToolCtx): void {
  const { core, wrap, ok } = ctx;

  server.registerTool('world_manage', {
    title: '大场景',
    description: '大场景（野外、开放地图，分块存储：scenes/<name>/scene.json + chunks/ + terrain/ + foliage/）。\n' +
      '- create：新建，chunks=[x 方向块数, z 方向块数]（每块 chunkSize 米，默认 256），世界以原点为中心；可选 noise 给初始起伏；新建后成为当前场景\n' +
      '- info：区块、世界范围、高度范围、地形图层（paint 用的序号）、植被类型和数量、导航网格状态\n' +
      '- configure：修改 layers（1～16 层：name、color、texture 颜色 RGB + 高度 A 的资产 GUID、packed 法线 RG + 粗糙度 B + AO A 的资产 GUID、tiling 米，每像素只采样权重最高的三层）、foliage（植被类型）、streaming（loadRadius/unloadRadius 米）、nav（导航参数），可撤销\n' +
      '大场景里普通物体照常用 scene_edit 摆放（按位置自动存进对应区块），地形用 terrain_edit，植被用 foliage_scatter。',
    inputSchema: {
      action: z.enum(['create', 'info', 'configure']),
      name: z.string().optional().describe('create：目录名，例如 wild_forest'),
      chunks: xz.optional().describe('create：区块数 [x, z]，默认 [4, 4]（1024m×1024m）'),
      chunkSize: z.number().optional().describe('create：区块边长（米），默认 256'),
      baseHeight: z.number().optional().describe('create：初始地面高度（米）'),
      noise: z.object({ amount: z.number(), scale: z.number().optional(), seed: z.number().int().optional() }).optional().describe('create：初始起伏，amount 幅度（米），scale 特征尺寸（米）'),
      scene: z.string().optional().describe('info/configure：大场景路径，默认当前场景'),
      set: z.record(z.string(), z.unknown()).optional().describe('configure：{ layers?, foliage?, streaming?, nav? }'),
      label: z.string().optional(),
    },
  }, wrap(async (a: any) => {
    const c = await core();
    if (a.action === 'create') {
      const r = await c.call('world.create', a, 60000);
      return ok(r, ['把编辑器切到这个场景（project_open 的 url 里会自动显示当前场景）', 'terrain_edit 雕刻地形、绘制图层（layers 里的序号）', 'foliage_scatter 布置植被', 'navmesh_bake 烘焙导航网格']);
    }
    if (a.action === 'info') return ok(await c.call('world.info', a));
    const r = await c.call('world.configure', a);
    const { txn, ...data } = r;
    return ok(data, txn ? ['不满意可以 editor_undo(txn="' + txn + '")'] : [], { txn });
  }));

  server.registerTool('terrain_edit', {
    title: '编辑地形',
    description: '按区域雕刻或绘制地形，或导入高度图；整批是一个可撤销事务。每块高度网格随边长细分（默认 256 米、513×513 高度、256×256 权重），笔刷参数只影响作用范围。坐标是世界 [x, z]（米）。\n' +
      'ops 每项：{ op, center?: [x,z] | points?: [[x,z],...]（一笔）| region?: { min:[x,z], max:[x,z] }, radius?=5, falloff?=0.5（0 硬边～1 全衰减）, ... }\n' +
      '- raise / lower：amount 米（默认 1）\n- smooth：strength 0～1\n- flatten：压平到 height（不传取中心当前高度），strength 0～1\n- set：直接设到 height\n- noise：amount 幅度、scale 特征尺寸（米）、seed\n' +
      '- tint：color 为 #RRGGBB 乘色，白色恢复原色，strength 0～1\n- paint：绘制图层 layer（序号见 world_manage info 的 layers），strength 0～1，可选 slope:[最小坡度,最大坡度]（0～90 度，含端点），例如 [35,90] 只绘制陡坡\n- import：导入高度图 file（PNG 8/16 位灰度，项目内相对路径或本机绝对路径），range=[黑对应高度, 白对应高度]，region 默认整个世界\n' +
      '地形改动后该区域的植被会自动贴回地面；导航网格需要重新 navmesh_bake。',
    inputSchema: {
      scene: z.string().optional(),
      label: z.string().optional().describe('撤销历史里的说明'),
      heightLayer: z.string().optional().describe('雕刻目标：world_manage info 返回的可见且非道路的 heightLayers[].id，省略时写基础高度。纹理绘制使用 ops[].layer。'),
      ops: z.array(z.record(z.string(), z.unknown())).min(1).max(200),
    },
    annotations: { destructiveHint: true },
  }, wrap(async (a: any) => {
    const r = await (await core()).call('terrain.edit', a, 60000);
    const { txn, ...data } = r;
    return ok(data, ['editor_view(screenshot=true) 查看效果', '不满意可以 editor_undo(txn="' + txn + '")', '地形变了以后重新 navmesh_bake'], { txn });
  }));

  server.registerTool('foliage_scatter', {
    title: '布置植被',
    description: '按区域和规则批量布置植被（可撤销）。先在 types 里定义植被类型（或用 world_manage configure）：{ id, mesh: tree/pine/bush/grass/rock/flower（内置网格）, model?: 模型 GUID, color, scale:[min,max], cullDistance, fadeStart, lodDistance, obstacleRadius（>0 时阻挡导航） }。\n' +
      'rules 每条：{ type, density（每平方米株数：树 0.01～0.05、灌木 0.05～0.2、草 1～4）, region?: {min:[x,z],max:[x,z]}, polygon?: [[x,z],...], slope?: [最小,最大]（度）, height?: [最低,最高]（米）, layer?: { index, min }（图层权重 0～1）, minSpacing?（米）, scale?, seed? }\n' +
      'action：add 追加（默认）；replace 先清掉规则区域里同类型的再布置；erase 擦除 erase={ region?, polygon?, types? }。同样的参数和 seed 结果相同。',
    inputSchema: {
      scene: z.string().optional(),
      label: z.string().optional(),
      action: z.enum(['add', 'replace', 'erase']).default('add'),
      types: z.array(z.record(z.string(), z.unknown())).optional(),
      rules: z.array(z.record(z.string(), z.unknown())).optional(),
      erase: z.object({ region: rect.optional(), polygon: z.array(xz).optional(), polygons: z.array(z.array(xz)).optional(), types: z.array(z.string()).optional() }).optional(),
    },
    annotations: { destructiveHint: true },
  }, wrap(async (a: any) => {
    const r = await (await core()).call('foliage.scatter', a, 60000);
    const { txn, ...data } = r;
    return ok(data, ['editor_view(screenshot=true) 查看效果', '有 obstacleRadius 的植被会阻挡导航：布置后重新 navmesh_bake'], { txn });
  }));

  server.registerTool('navmesh_bake', {
    title: '烘焙导航网格',
    description: '烘焙导航网格（长任务，返回 job_id，用 job_status 查询）。小场景整张网格（地面需要有 Collider），大场景按 Tile 分块（地形 + 带 Collider 的静态物体 + obstacleRadius>0 的植被）。结果存在 .aige/cache/nav（派生数据），完成后返回覆盖统计：tiles、polygons、walkableArea（m²）、coverage（可走面积/地形面积）、islands（互不连通的区域数）、largestIslandRatio。nav 可以临时覆盖参数（agentRadius、agentHeight、agentMaxSlope、agentMaxClimb、cellSize）。',
    inputSchema: {
      scene: z.string().optional(),
      nav: z.record(z.string(), z.number()).optional(),
      wait: z.boolean().optional().describe('true 时等烘焙结束再返回（小场景可用）'),
    },
  }, wrap(async (a: any) => {
    const r = await (await core()).call('navmesh.bake', a, a.wait ? 300000 : 30000);
    const j = r.job;
    return ok(r, j.status === 'running' ? ['用 job_status(job_id="' + j.id + '", wait_ms=5000) 等待结果'] : j.status === 'done' ? ['coverage 偏低或 islands 多时检查坡度（agentMaxSlope）和障碍物'] : []);
  }));
}