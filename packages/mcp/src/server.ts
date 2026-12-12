// AIGE 的 MCP 适配进程（stdio）。只做转发，不保存业务状态；“当前项目”只是会话里的指针。
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { CoreError, createProject } from '@aige/editor-core';
import { coreAlive, ensureCore, type CoreCallError, type CoreClient } from './core-client';
import { SCENE_EDIT_DOC } from './docs';
import { registerScriptTools, SDK_DOC } from './tools/scripts';
import { registerTablesTools } from './tools/tables';

export interface McpOptions {
  engineHome: string;
  cliPath: string;
  projectsRoot: string;
  project?: string;
  version: string;
}

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
interface ToolResult { content: Content[]; isError?: boolean; [k: string]: unknown }

const vec3 = z.tuple([z.number(), z.number(), z.number()]);

function ok(data: unknown, next: string[] = [], extra: { warnings?: string[]; txn?: string | null; images?: Content[] } = {}): ToolResult {
  const body: Record<string, unknown> = { ok: true, data };
  if (extra.warnings?.length) body.warnings = extra.warnings;
  if (next.length) body.hints = { next };
  if (extra.txn) body.txn = extra.txn;
  return { content: [{ type: 'text', text: JSON.stringify(body, null, 2) }, ...(extra.images ?? [])] };
}

function fail(e: unknown): ToolResult {
  const ce = e instanceof CoreError ? { code: e.code, message: e.message, details: e.details, hints: e.hints }
    : (e as CoreCallError)?.code ? (e as CoreCallError)
    : { code: 'INTERNAL', message: (e as Error)?.message ?? String(e), details: [], hints: [] };
  const body = { ok: false, error: { code: ce.code, message: ce.message, details: ce.details?.length ? ce.details : undefined }, hints: ce.hints?.length ? { next: ce.hints } : undefined };
  return { content: [{ type: 'text', text: JSON.stringify(body, null, 2) }], isError: true };
}

/** 截图结果：文本里只留路径，图片单独作为 image 内容返回，agent 可以直接看。 */
function splitShot(shot: { dataUrl?: string } | undefined, root: string): Content[] {
  if (!shot?.dataUrl) return [];
  const m = /^data:(image\/\w+);base64,(.+)$/.exec(shot.dataUrl);
  delete shot.dataUrl;
  if ((shot as { path?: string }).path) (shot as { absPath?: string }).absPath = path.join(root, (shot as { path: string }).path);
  return m ? [{ type: 'image', data: m[2]!, mimeType: m[1]! }] : [];
}

export async function runMcpServer(o: McpOptions): Promise<void> {
  let current: string | null = o.project ? path.resolve(o.project) : null;
  let client: CoreClient | null = null;

  const core = async (): Promise<CoreClient> => {
    if (!current) throw new CoreError('NOT_FOUND', '还没有打开项目', [], ['先调用 project_create 新建，或 project_open 打开已有项目']);
    if (client && !client.closed && client.session.project === current) return client;
    client?.close();
    client = await ensureCore(current, { cliPath: o.cliPath });
    return client;
  };

  const resolveProject = (p: string): string => {
    if (path.isAbsolute(p)) return p;
    return path.resolve(o.projectsRoot, p);
  };

  const server = new McpServer({ name: 'aige', title: '山雀-AI游戏编辑器', version: o.version }, {
    instructions: '山雀（AIGE）3D 游戏编辑器。先 project_create / project_open，把返回的 url 打开到预览面板；摆放和修改场景只用 scene_edit（不要手写场景 JSON）；每次写操作都可以用 editor_undo 撤销；用 run_start + run_observe 运行并截图检查。玩法脚本写在 scripts/**/*.ts（API 见 sdk_docs(topic=sdk)），写完用 script_check 检查，运行中用 run_input 模拟操作、run_eval 读取状态。不适用于 Unreal/UE。',
  });

  const wrap = <A>(fn: (a: A) => Promise<ToolResult>) => async (a: A): Promise<ToolResult> => {
    try { return await fn(a); } catch (e) { return fail(e); }
  };

  // ---------------- 项目 ----------------
  server.registerTool('project_create', {
    title: '新建项目',
    description: '从模板新建一个游戏项目并启动编辑器核心。返回项目路径和编辑器 url（请用预览面板打开 url）。M1 只有 blank-3d 模板。',
    inputSchema: {
      name: z.string().describe('项目目录名：小写字母、数字、- 或 _，例如 my-game'),
      displayName: z.string().optional().describe('显示名，可以用中文'),
      template: z.enum(['blank-3d']).default('blank-3d'),
      dir: z.string().optional().describe('放项目的父目录（绝对路径）；不传则用默认项目目录 ' + o.projectsRoot),
    },
    annotations: { destructiveHint: false, idempotentHint: false },
  }, wrap(async (a) => {
    const dest = path.join(a.dir ? path.resolve(a.dir) : o.projectsRoot, a.name);
    await createProject({ templateDir: path.join(o.engineHome, 'templates', a.template), dest, name: a.name, displayName: a.displayName });
    current = dest;
    const c = await core();
    const info = await c.call('project.info');
    return ok({ path: dest, url: info.url, scenes: info.scenes, activeScene: info.activeScene },
      ['把 url 打开到 WorkBuddy 预览面板（编辑器会实时显示你的修改）', '用 scene_edit 摆放物体', '用 sdk_docs 查看可用组件']);
  }));

  server.registerTool('project_open', {
    title: '打开项目',
    description: '打开已有项目（必要时启动编辑器核心），返回编辑器 url。path 可以是绝对路径，也可以是默认项目目录下的项目名。',
    inputSchema: { path: z.string().describe('项目路径或项目名') },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const dir = resolveProject(a.path);
    if (!existsSync(path.join(dir, 'project.json'))) {
      const names = await fs.readdir(o.projectsRoot).catch(() => [] as string[]);
      throw new CoreError('NOT_FOUND', '不是 AIGE 项目：' + dir, [], names.length ? ['默认项目目录下有：' + names.join('、')] : ['用 project_create 新建项目']);
    }
    current = dir;
    const info = await (await core()).call('project.info');
    return ok({ path: dir, url: info.url, scenes: info.scenes, activeScene: info.activeScene }, ['把 url 打开到 WorkBuddy 预览面板', '调用 project_status 查看当前状态']);
  }));

  server.registerTool('project_status', {
    title: '项目状态',
    description: '当前项目、场景、工作流阶段、问题列表（冲突、解析错误）、编辑器页面是否打开、最近的撤销历史和下一步建议。',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, wrap(async () => {
    const s = await (await core()).call('project.status');
    const hints = s.hints as string[];
    delete s.hints;
    return ok(s, hints);
  }));

  server.registerTool('project_resolve_conflict', {
    title: '解决文件冲突',
    description: '场景文件被外部修改、同时编辑器里还有未写盘改动时会产生冲突（写操作返回 CONFLICT）。keep=disk 采用磁盘版本（编辑器版本另存为 .conflict-backup.json），keep=memory 用编辑器版本覆盖磁盘。先询问用户再调用。',
    inputSchema: { scene: z.string().optional().describe('场景路径，默认当前场景'), keep: z.enum(['disk', 'memory']) },
  }, wrap(async (a) => ok(await (await core()).call('project.resolveConflict', a), ['调用 project_status 确认问题已清除'])));

  // ---------------- 场景 ----------------
  server.registerTool('scene_query', {
    title: '查询实体',
    description: '按名称、组件、标签、区域查询场景里的实体。用 fields 只取需要的字段可以减少输出，例如 ["name","components.Transform.pos"]。',
    inputSchema: {
      scene: z.string().optional().describe('场景路径，默认当前场景'),
      ids: z.array(z.string()).optional(),
      name: z.string().optional().describe('名称精确匹配'),
      nameContains: z.string().optional().describe('名称包含（不区分大小写）'),
      components: z.array(z.string()).optional().describe('必须同时拥有这些组件'),
      tag: z.string().optional(),
      parent: z.string().nullable().optional().describe('父实体 id；null 表示只查根实体'),
      folder: z.string().optional().describe('大纲文件夹（含子文件夹）'),
      region: z.object({ min: vec3, max: vec3 }).optional().describe('按 Transform.pos 过滤的包围盒'),
      fields: z.array(z.string()).optional(),
      limit: z.number().int().min(1).max(500).optional(),
      cursor: z.string().optional(),
      expandPrefabs: z.boolean().optional().describe('true：按展开后的实体查询（预制体实例的子实体也会列出，组件是覆盖后的值）；默认返回存储的数据（实例只有 prefab、Transform、overrides）'),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const r = await (await core()).call('scene.query', a);
    return ok(r, r.nextCursor ? ['还有更多结果：用 cursor=' + r.nextCursor + ' 取下一页'] : []);
  }));

  server.registerTool('scene_edit', {
    title: '编辑场景',
    description: '批量编辑场景，整批作为一个可撤销的事务（撤销历史里标为“AI：<label>”）。摆放、修改、删除物体都用它，禁止手写场景 JSON。\n' + SCENE_EDIT_DOC,
    inputSchema: {
      scene: z.string().optional().describe('场景路径，默认当前场景'),
      label: z.string().describe('这次修改的简短说明，会显示在撤销历史里，例如“摆放 10 个箱子”'),
      ops: z.array(z.record(z.string(), z.unknown())).min(1).describe('操作列表，见工具说明'),
    },
    annotations: { destructiveHint: true },
  }, wrap(async (a) => {
    const r = await (await core()).call('scene.edit', a);
    const next = r.txn
      ? ['用 editor_view(screenshot=true) 截图检查摆放效果', '不满意可以 editor_undo(txn="' + r.txn + '") 撤销这次修改']
      : [];
    if (r.running) next.push('游戏正在运行，运行的是旧副本：run_stop 后重新 run_start 才能看到改动');
    const { txn, warnings, ...data } = r;
    return ok(data, next, { txn, warnings });
  }));

  // ---------------- 编辑器 ----------------
  server.registerTool('editor_undo', {
    title: '撤销 / 重做',
    description: 'action=undo 撤销（txn 指定时撤销到该事务为止，含它之后的所有事务）；action=redo 重做；action=list 查看撤销历史。AI 的每次 scene_edit 都是一个事务。',
    inputSchema: {
      action: z.enum(['undo', 'redo', 'list']).default('undo'),
      txn: z.string().optional().describe('事务 id，例如 t_12'),
    },
  }, wrap(async (a) => {
    const c = await core();
    if (a.action === 'list') return ok(await c.call('history.list', { limit: 30 }));
    const r = a.action === 'undo' ? await c.call('history.undo', { txn: a.txn }) : await c.call('history.redo', { txn: a.txn });
    return ok(r, ['用 editor_view(screenshot=true) 确认结果']);
  }));

  server.registerTool('editor_view', {
    title: '编辑器视图',
    description: '调整编辑器视口：选中实体、聚焦实体、切换相机预设（topdown 2.5D 俯视 / top 正上方 / front 前方 / home 归位），可选截取编辑器截图（不含变换手柄）。需要编辑器页面已打开。',
    inputSchema: {
      select: z.array(z.string()).optional(),
      focus: z.union([z.string(), z.array(z.string())]).optional(),
      camera: z.enum(['topdown', 'top', 'front', 'home']).optional(),
      screenshot: z.boolean().default(true),
      maxSize: z.number().int().min(256).max(2048).optional(),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const c = await core();
    const r = await c.call('editor.view', a);
    const images = splitShot(r?.screenshot, current!);
    return ok(r, [], { images });
  }));

  // ---------------- 运行 ----------------
  server.registerTool('run_start', {
    title: '开始运行',
    description: '在编辑器视口里运行当前场景（视口内运行，带物理和项目脚本）。运行的是场景副本，停止后编辑数据不变。有还没构建的脚本改动会先构建；脚本有语法、lint error 或清单错误时返回 SCRIPT_ERROR（类型错误不拦）。返回 build（脚本版本）和 actions（input.json 里的动作）。需要编辑器页面已打开。',
    inputSchema: {
      scene: z.string().optional(),
      seed: z.number().int().optional().describe('随机种子（rng 的主种子），默认 1'),
      timeScale: z.number().min(0.1).max(10).optional(),
    },
  }, wrap(async (a) => ok(await (await core()).call('run.start', a, 40000), ['用 run_observe 查看 scriptErrors；用 run_input 模拟操作', '等 1～2 秒后用 run_observe(screenshot=true) 截图'])));

  server.registerTool('run_stop', {
    title: '停止运行',
    description: '停止视口内的运行，恢复编辑状态。',
    inputSchema: {},
  }, wrap(async () => ok(await (await core()).call('run.stop'))));

  server.registerTool('run_observe', {
    title: '观察运行',
    description: '截图（运行中截游戏画面，否则截编辑器视图）、读取运行状态快照、增量读取日志和报错。logsSince 传上次返回的 logCursor 可以只取新日志。',
    inputSchema: {
      screenshot: z.boolean().default(true),
      maxSize: z.number().int().min(256).max(2048).optional(),
      state: z.object({ ids: z.array(z.string()).optional(), names: z.array(z.string()).optional(), components: z.array(z.string()).optional() }).optional().describe('需要运行状态快照时传，例如 {"names":["Player"],"components":["Transform"]}'),
      logsSince: z.number().int().optional(),
      logLimit: z.number().int().min(1).max(500).optional(),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const r = await (await core()).call('run.observe', a);
    const images = splitShot(r.screenshot, current!);
    const next: string[] = [];
    for (const e of (r.scriptErrors ?? []).slice(0, 3)) next.push('修改 ' + e.file + ':' + e.line + '（系统 ' + e.system + ' 已停用），保存后会自动热重载，再用 run_observe 确认 scriptErrors 为空');
    if (r.build?.status === 'failed') next.push('脚本构建失败，游戏还在用旧版本运行：用 script_check 查看诊断');
    if (r.errors && !next.length) next.push('日志里有 ' + r.errors + ' 条报错，先看 logs 里 level=error 的条目');
    return ok(r, next, { images });
  }));

  // ---------------- 资产 ----------------
  const slim = (r: Record<string, unknown>) => ({ guid: r.guid, type: r.type, path: r.path, size: r.size, meta: r.meta, preview: r.preview, problems: r.problems });
  server.registerTool('asset_search', {
    title: '搜索资产',
    description: '按类型（model / texture / hdri / material / audio）和关键字（路径、标签、生成提示词）搜索项目资产，返回 GUID。场景和材质只用 GUID 引用资产。',
    inputSchema: {
      type: z.enum(['model', 'texture', 'hdri', 'material', 'audio']).optional(),
      query: z.string().optional(),
      dir: z.string().optional().describe('只搜这个文件夹（含子文件夹），例如 assets/characters'),
      limit: z.number().int().min(1).max(500).optional(),
      cursor: z.string().optional(),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const r = await (await core()).call('asset.list', a);
    return ok({ total: r.total, items: r.items.map(slim), nextCursor: r.nextCursor }, r.nextCursor ? ['用 cursor=' + r.nextCursor + ' 取下一页'] : []);
  }));

  server.registerTool('asset_import', {
    title: '导入资产',
    description: '把本机文件或文件夹导入项目（复制，不移动原文件）：glb / gltf / fbx / obj、png / jpg / webp、hdr / exr、wav / ogg / mp3。文件夹里有模型时整个文件夹作为一个模型目录导入（保留外部贴图的相对路径）。也可以直接把文件放进项目的 assets/_inbox/，1.5 秒后自动导入。生成的资源请带上 source（工具、提示词）。',
    inputSchema: {
      paths: z.array(z.string()).min(1).describe('本机绝对路径'),
      dir: z.string().optional().describe('导入到这个资源文件夹（原样放入，不按类型分开），例如 assets/characters；不传则按类型放进 assets/models、assets/textures 等'),
      source: z.object({ kind: z.enum(['imported', 'generated']).optional(), tool: z.string().optional(), prompt: z.string().optional() }).optional(),
    },
  }, wrap(async (a) => {
    const r = await (await core()).call('asset.import', a, 120000);
    const next = ['模型：scene_edit 新建实体 { Model: { asset: "<GUID>" } }', 'hdr/exr：设置 SkyLight { mode: "texture", texture: "<GUID>" }', '贴图：material_edit 设置 textures.<贴图槽>'];
    return ok({ imported: r.imported.map(slim), skipped: r.skipped }, next, { warnings: r.warnings });
  }));

  server.registerTool('asset_info', {
    title: '资产详情',
    description: '查看资产的 meta（导入缩放、轴心、来源、资源默认材质）、材质问题、被哪些实体引用、被哪些材质引用（贴图）。模型会返回 model.slots：每个材质槽的槽名（key）、模型自带材质的参数和贴图（含缺失的贴图）、资源默认材质（需要编辑器页面已打开）。',
    inputSchema: { guid: z.string().optional(), path: z.string().optional() },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => ok(await (await core()).call('asset.info', a))));

  server.registerTool('asset_update_meta', {
    title: '修改资产设置',
    description: '修改资产设置（可撤销）：模型的导入缩放 import.scale（在自动单位换算之后的额外缩放）、轴心 import.pivot（bottom-center / center / origin）、资源默认材质 materials.<槽名>（材质 GUID 或 null，对所有实例生效；槽名用 asset_info 查看），以及标签 tags。',
    inputSchema: { guid: z.string(), set: z.record(z.string(), z.unknown()).describe('例如 { "import.scale": 0.5 } 或 { "materials.Body": "a_..." }') },
  }, wrap(async (a) => { const r = await (await core()).call('asset.updateMeta', a); return ok(slim(r.asset), [], { txn: r.txn }); }));

  server.registerTool('asset_manage', {
    title: '管理资源和文件夹',
    description: '资源目录管理（都可撤销，GUID 不变，场景引用不受影响）：\n' +
      '- folders：列出资源文件夹（assets/、materials/ 下）和每个文件夹直接包含的资源数\n' +
      '- mkdir：新建文件夹 path\n' +
      '- move：把 items（资源 GUID、资源路径或文件夹路径）移动到文件夹 to\n' +
      '- rename：把 items[0] 重命名为 name（文件会自动保留扩展名）\n' +
      '- delete：删除 items（文件夹连同里面的资源）。必须先 dry_run=true 查看会失效的引用并告诉用户，用户同意后再带 confirm=true 执行；删除的文件进入项目的 .aige/trash，可以用 editor_undo 撤销',
    inputSchema: {
      action: z.enum(['folders', 'mkdir', 'move', 'rename', 'delete']),
      items: z.array(z.string()).optional(),
      path: z.string().optional().describe('mkdir 的文件夹路径，例如 assets/characters/hero'),
      to: z.string().optional().describe('move 的目标文件夹'),
      name: z.string().optional().describe('rename 的新名字'),
      confirm: z.boolean().optional(),
      dry_run: z.boolean().optional(),
    },
    annotations: { destructiveHint: true },
  }, wrap(async (a) => {
    const c = await core();
    const items = a.items ?? [];
    switch (a.action) {
      case 'folders': return ok(await c.call('asset.folders'));
      case 'mkdir': { const r = await c.call('asset.mkdir', { path: a.path }); return ok({ path: r.path }, [], { txn: r.txn }); }
      case 'move': { const r = await c.call('asset.move', { items, to: a.to }); return ok({ moved: r.moved }, [], { txn: r.txn, warnings: r.warnings }); }
      case 'rename': { const r = await c.call('asset.rename', { item: items[0], name: a.name }); return ok({ from: r.from, to: r.to }, [], { txn: r.txn }); }
      case 'delete': {
        const r = await c.call('asset.delete', { items, confirm: a.confirm === true, dryRun: a.dry_run === true });
        const { txn, ...data } = r;
        return ok(data, r.dryRun ? ['把 references 列给用户看，用户同意后再带 confirm=true 删除'] : ['可以用 editor_undo(txn="' + txn + '") 撤销'], { txn });
      }
    }
  }));

  // ---------------- 材质 ----------------
  server.registerTool('material_create', {
    title: '新建材质',
    description: '在 materials/ 下新建材质（可撤销），返回 GUID。material 是初始内容，格式见 sdk_docs(topic="materials")，例如 { "params": { "baseColor": "#c0c4cc", "metallic": 1, "roughness": 0.2 } }。',
    inputSchema: { name: z.string().describe('文件名（不含扩展名）'), material: z.record(z.string(), z.unknown()).optional(), dir: z.string().optional().describe('放在哪个文件夹，默认 materials') },
  }, wrap(async (a) => {
    const r = await (await core()).call('asset.createMaterial', a);
    return ok(slim(r.asset), ['赋给物体：scene_edit update set { "components.Primitive.material": "' + r.asset.guid + '" }（模型用 components.Model.material）'], { txn: r.txn });
  }));

  server.registerTool('material_edit', {
    title: '修改材质',
    description: '修改材质参数（校验后写入，可撤销）。set 用点路径：params.baseColor / params.metallic / params.roughness / textures.<槽> / mapping.tiling / alpha.mode（opaque|mask|dither|blend）/ features.rim.enabled / features.rim.flash 等。unset 恢复默认值。字段见 sdk_docs(topic="materials")。',
    inputSchema: {
      guid: z.string(),
      set: z.record(z.string(), z.unknown()).optional(),
      unset: z.array(z.string()).optional(),
      label: z.string().optional().describe('撤销历史里的说明'),
    },
  }, wrap(async (a) => {
    const r = await (await core()).call('asset.editMaterial', a);
    return ok(slim(r.asset), r.txn ? ['用 editor_view(screenshot=true) 查看效果'] : [], { txn: r.txn, warnings: r.txn ? [] : ['材质没有变化'] });
  }));

  // ---------------- 文档 ----------------
  server.registerTool('sdk_docs', {
    title: 'SDK 文档',
    description: '查询文档。topic=sdk：脚本 API（defineComponent / defineSystem / world / time / rng / input / events / debug）和当前项目 input.json 里的动作；components：全部组件的字段（含项目脚本定义的组件，带来源文件）；scene_edit：场景编辑操作格式；materials：材质格式、贴图槽、透明模式和材质特性（菲涅尔描边等）。',
    inputSchema: { topic: z.enum(['sdk', 'components', 'scene_edit', 'materials']).default('components') },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    if (a.topic === 'scene_edit') return ok({ markdown: SCENE_EDIT_DOC });
    if (a.topic === 'sdk') {
      const r = await (await core()).call('docs.input');
      const actions = Object.entries(r.input.actions as Record<string, { type: string; keys: unknown[] }>).map(([k, v]) => '| ' + k + ' | ' + v.type + ' | ' + JSON.stringify(v.keys) + ' |');
      return ok({ markdown: SDK_DOC + '\n## 当前项目的输入动作（settings/input.json）\n| 动作 | 类型 | 按键 |\n|---|---|---|\n' + actions.join('\n') + '\n' });
    }
    if (a.topic === 'materials') return ok(await (await core()).call('docs.materials'));
    return ok(await (await core()).call('docs.components'));
  }));

  // ---------------- 脚本（docs/07 第 8 节） ----------------
  registerScriptTools(server, { core, ok, wrap });
  // ---------------- 配表、校验、工作流、场景管理（docs/07 第 9 节） ----------------
  registerTablesTools(server, { core, ok, wrap });

  // 守护：本会话打开过项目后，每 5 秒检查一次 Core，被杀掉就按原来的端口和 token 重新拉起，
  // 预览面板里的编辑器页面会自动重连。
  let reviving = false;
  const guard = setInterval(async () => {
    if (!current || reviving) return;
    reviving = true;
    try {
      if (!(await coreAlive(current))) {
        process.stderr.write('[aige-mcp] Core 不在运行，重新拉起：' + current + '\n');
        client?.close();
        client = null;
        await core();
      }
    } catch (e) {
      process.stderr.write('[aige-mcp] 重新拉起 Core 失败：' + ((e as Error).message ?? e) + '\n');
    } finally {
      reviving = false;
    }
  }, 5000);
  guard.unref();

  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write('[aige-mcp] 已启动，默认项目目录：' + o.projectsRoot + '\n');
}