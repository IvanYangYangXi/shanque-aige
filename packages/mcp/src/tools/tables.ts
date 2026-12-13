// MCP 工具：配表（table_query / table_write）、全量校验（project_validate）、工作流（workflow_update）、场景管理（scene_manage）。
// server.ts 里一行注册：registerTablesTools(server, { core, ok, wrap })。
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CoreClient } from '../core-client';

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
interface ToolResult { content: Content[]; isError?: boolean; [k: string]: unknown }

export interface TablesToolsCtx {
  core: () => Promise<CoreClient>;
  ok: (data: unknown, next?: string[], extra?: { warnings?: string[]; txn?: string | null }) => ToolResult;
  wrap: <A>(fn: (a: A) => Promise<ToolResult>) => (a: A) => Promise<ToolResult>;
}

const TABLE_DOC = `配表放在 tables/<表名>.schema.json（表结构）和 tables/<表名>.table.json（数据，一行一条，按 id 排序）。
表结构是 JSON Schema 的子集：{ "format": "aige.table-schema/1", "title": "...", "properties": { "id": { "type": "string" }, "hp": { "type": "number", "minimum": 1 }, ... }, "required": ["id", "hp"] }
列类型：string、number、integer、boolean、enum（"enum": [...]）、assetRef（"assetType": "model"）、rowRef（"table": "<表名>"，引用其他表的行 id）、vec2、vec3、color（#RRGGBB）、curve（[[t, 值], ...]）、array（"items"）、object（"properties"）。可选关键字：title、description、default、nullable、minimum、maximum、minLength、maxLength、pattern、minItems、maxItems。`;

export function registerTablesTools(server: McpServer, ctx: TablesToolsCtx): void {
  const { core, ok, wrap } = ctx;

  server.registerTool('table_query', {
    title: '查询配表',
    description: '查询配表行（带条件），同时返回表结构摘要（列名、类型、必填、引用了哪些表）和这张表的校验问题。不传 table 时列出全部表。\n' + TABLE_DOC,
    inputSchema: {
      table: z.string().optional().describe('表名，例如 monsters；不传则列出全部表'),
      ids: z.array(z.string()).optional().describe('只取这些 id 的行'),
      where: z.record(z.string(), z.unknown()).optional().describe('条件：{ 列: 值 } 表示相等；{ 列: { gt / gte / lt / lte / ne / in / contains: 值 } }，例如 { "hp": { "gte": 50 }, "kind": "melee" }'),
      fields: z.array(z.string()).optional().describe('只返回这些列（id 总会返回）'),
      limit: z.number().int().min(1).max(500).optional(),
      cursor: z.string().optional(),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const r = await (await core()).call('table.query', a);
    const next: string[] = [];
    if (!a.table) next.push(r.tables.length ? '用 table_query(table="<表名>") 查看表结构和数据' : '还没有配表：先写 tables/<表名>.schema.json，再用 table_write 写数据');
    else {
      if (r.nextCursor) next.push('还有更多行：cursor=' + r.nextCursor);
      if (r.errors) next.push('这张表有 ' + r.errors + ' 个校验错误（见 issues），用 table_write 修正');
      next.push('改数值用 table_write（校验后写入，可撤销）；游戏运行中修改会立即生效');
    }
    return ok(r, next);
  }));

  server.registerTool('table_write', {
    title: '写配表',
    description: '批量新增 / 修改 / 删除配表行：先按表结构校验（类型、范围、必填、rowRef 悬空引用、assetRef），通过后按 id 排序稳定写盘，整次调用是一个可撤销事务。游戏运行中写入会立即替换运行中的数据（保留游戏状态）。\n' +
      '- upsert：[{ "id": "...", 列: 值 }]。已有的行只改写出来的列；没有的行按表结构默认值新建\n' +
      '- unset：[{ "id": "...", "fields": ["列"] }] 去掉可选列\n' +
      '- delete：["id", ...] 删除行；replace=true 时 upsert 里已有的行整行替换。删除和整行替换必须先 dry_run=true 查看影响并告诉用户，同意后带 confirm=true\n' +
      '- 只拦截这次写入新引入的问题；表里原来就有的问题作为 warnings 返回',
    inputSchema: {
      table: z.string().describe('表名'),
      upsert: z.array(z.record(z.string(), z.unknown())).optional(),
      unset: z.array(z.object({ id: z.string(), fields: z.array(z.string()) })).optional(),
      delete: z.array(z.string()).optional(),
      replace: z.boolean().optional(),
      confirm: z.boolean().optional(),
      dry_run: z.boolean().optional(),
      label: z.string().optional().describe('撤销历史里的说明'),
    },
    annotations: { destructiveHint: true },
  }, wrap(async (a) => {
    const r = await (await core()).call('table.write', { ...a, dryRun: a.dry_run === true });
    const { txn, warnings, ...data } = r;
    const next = r.dryRun ? ['dry_run 不写盘：把 deleted / replaced / referrers 告诉用户，同意后带 confirm=true 再调用一次'] : txn ? ['游戏运行中会立即生效；不满意用 editor_undo(txn="' + txn + '") 撤销', '用 project_validate 做一次全量校验'] : [];
    return ok(data, next, { txn, warnings });
  }));

  server.registerTool('project_validate', {
    title: '全量校验',
    description: '全量校验项目：场景（组件 Schema、父子关系、资产引用、预制体实例）、配表（Schema、类型、rowRef 悬空引用、assetRef）、组件里的配表引用、预制体；以及其他模块注册的校验器。只读。改完表结构（tables/*.schema.json）后调用一次。',
    inputSchema: {
      only: z.array(z.string()).optional().describe('只运行这些校验器（id 见返回值 available），例如 ["tables"]'),
      limit: z.number().int().min(1).max(1000).optional().describe('最多返回多少条问题，默认 200'),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const r = await (await core()).call('project.validate', a);
    const next = r.errors ? ['按 issues 修正（file + path + reason）后再调用 project_validate，直到 errors 为 0'] : ['校验通过：调用 project_status 查看工作流检查清单'];
    return ok(r, next);
  }));

  server.registerTool('workflow_update', {
    title: '推进工作流',
    description: '七阶段创作流程（立项 concept → 核心玩法 core-gameplay → 配表 data → 关卡白盒 level → 美术资源 art → 打磨 polish → 发布 ship）。状态保存在 design/workflow.json，检查清单用 project_status 查看。\n' +
      '- configure：3D 项目按需调整专项验收，传 features 完整列表及 reason，[] 只保留通用检查。project_status 返回当前 features。不会安装模块或重置已完成阶段。\n' +
      '- advance：当前阶段的检查全部通过后进入下一阶段；确实要带着未通过项推进时 force=true 并写 reason\n' +
      '- confirm / unconfirm：人工确认检查项（check=检查项 id）。必须先询问用户，用户同意后再确认\n' +
      '- skip：跳过当前阶段（必须写 reason）；back：回到上一阶段或 stage 指定的阶段；goto：跳到 stage（都必须写 reason）\n' +
      '每次调用是一个可撤销事务。',
    inputSchema: {
      features: z.array(z.enum(['tables', 'navigation', 'startPath', 'procedural', 'models', 'timedClear', 'mortality'])).optional().describe('配表、导航覆盖、启动场景路径、种子关卡、模型替换、限时通关、死亡率'),
      action: z.enum(['configure', 'advance', 'confirm', 'unconfirm', 'skip', 'back', 'goto']),
      check: z.string().optional().describe('confirm / unconfirm 的检查项 id'),
      stage: z.string().optional().describe('back / goto 的目标阶段；confirm 默认是当前阶段'),
      reason: z.string().optional().describe('原因（skip、back、goto、force 必填）'),
      force: z.boolean().optional(),
    },
  }, wrap(async (a) => {
    const r = await (await core()).call('workflow.update', a);
    return ok(r.status, [r.label, ...r.status.hints], { txn: r.txn });
  }));

  server.registerTool('scene_manage', {
    title: '管理场景',
    description: '场景文件管理（除 switch 外都可撤销）：\n' +
      '- list：列出场景、当前场景、启动场景\n' +
      '- create：新建场景 path（名字或 scenes/ 下的路径，自动补 .scene.json），默认带地面、太阳、天光，empty=true 建空场景；默认切换过去。large=true 新建大场景 scenes/<名字>/scene.json（同 world_manage create：默认 4×4 个 64m 区块、平地、太阳和天光；之后用 terrain_edit / foliage_scatter 编辑）\n' +
      '- duplicate：复制 from（默认当前场景）到 to（新场景 id 和实体 id）\n' +
      '- rename：把 from（默认当前场景）改名为 to（场景 id 不变；是启动场景时同时更新 project.json）\n' +
      '- delete：删除 path（先 dry_run=true，用户同意后 confirm=true；移到 .aige/trash，可撤销；不能删除启动场景）\n' +
      '- switch：切换编辑器的当前场景；set_start：设为启动场景',
    inputSchema: {
      action: z.enum(['list', 'create', 'duplicate', 'rename', 'delete', 'switch', 'set_start']),
      path: z.string().optional(),
      from: z.string().optional(),
      to: z.string().optional(),
      empty: z.boolean().optional(),
      large: z.boolean().optional(),
      activate: z.boolean().optional().describe('create 默认切换到新场景；duplicate 默认不切换'),
      confirm: z.boolean().optional(),
      dry_run: z.boolean().optional(),
    },
    annotations: { destructiveHint: true },
  }, wrap(async (a) => {
    const r = await (await core()).call('scene.manage', { ...a, dryRun: a.dry_run === true });
    const { txn, ...data } = r ?? {};
    const next: string[] = [];
    if (a.action === 'delete' && r.dryRun) next.push('把要删除的场景告诉用户，同意后带 confirm=true 再调用');
    else if (txn) next.push('不满意可以 editor_undo(txn="' + txn + '") 撤销');
    if (a.action === 'create' || a.action === 'switch') next.push('用 scene_edit 摆放物体（不传 scene 时编辑当前场景）');
    return ok(data, next, { txn });
  }));
}