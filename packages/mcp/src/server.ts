// AIGE 的 MCP 适配进程（stdio）。只做转发，不保存业务状态；“当前项目”只是会话里的指针。
import { existsSync, promises as fs, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { openCloudSetup, supabaseTask, detectPlatform, platforms, addRecentProject, CoreError, createProject, createProjectShortcut, DEVICES, ensureProjectShortcut, launcherUrl, loadLauncherConfig, readLastExit } from '@aige/editor-core';
import { hostLauncher } from './launcher';
import { discoverProjects, uniqueEditor } from './discovery';
import { coreAlive, ensureCore, type CoreCallError, type CoreClient } from './core-client';
import { SCENE_EDIT_DOC } from './docs';
import { registerScriptTools, SDK_DOC } from './tools/scripts';
import { registerTablesTools } from './tools/tables';
import { registerEditorExtTools } from './tools/editor-ext';
import { registerAssetTools } from './tools/assets';
import { registerJobTools } from './tools/jobs';
import { registerWorldTools } from './tools/world';
import { registerRenderTools } from './tools/render';
import { registerProductTools } from './tools/product';
import { registerPerfTools, registerSimTools } from './tools/sim';
import { registerUiTools } from './tools/ui';
import { registerTwoDTools, TWO_D_DOC } from './tools/two-d';
import { registerShareTools } from './tools/share';
import { guideInstructions, recommend, registerAgentLibrary } from './tools/agent-library';

/** 设备预览参数（docs/05 第 3.2 节；editor_view 和 run_start 共用） */
const DEVICE_PARAMS = {
  device: z.enum(DEVICES.map((d) => d.id) as [string, ...string[]]).optional().describe('设备预览：free（铺满）/ 16:9 / 4:3 / 21:9 / iphone-15 / iphone-15-pro-max / iphone-se / android（20:9）/ fold（折叠屏展开）/ ipad / ipad-pro；编辑器会记住，下次打开还是这个设备'),
  orientation: z.enum(['portrait', 'landscape']).optional().describe('手机和平板的方向：portrait 竖屏 / landscape 横屏；不传时用项目推荐方向（project.json 的 orientation）'),
  touch: z.boolean().optional().describe('设备预览里模拟触屏：运行时显示虚拟摇杆和按钮（settings/input.json 的 touch），可以用鼠标操作'),
};

export interface McpOptions {
  engineHome: string;
  cliPath: string;
  /** 只有命令行显式传 --projects-root 时才有（自动化测试、桌面版）；Agent 里不传，项目目录由 agent 按会话工作空间传入 */
  projectsRoot?: string;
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

  // 启动器（docs/02 第 2.1 节）：每个 aige mcp 都尝试托管，占不到端口就每 5 秒重试（托管者退出后接手）。AIGE_NO_LAUNCHER=1 关闭。
  const launcherHost = process.env.AIGE_NO_LAUNCHER === '1' ? null : hostLauncher({ cliPath: o.cliPath, host: 'mcp', version: o.version, log: (m) => process.stderr.write('[aige-mcp] ' + m + '\n') });
  const launcherPort = (): number => { try { return launcherHost?.launcher.port ?? loadLauncherConfig().port; } catch { return 7210; } };
  const launcherFor = (dir: string) => launcherUrl(launcherPort(), dir);
  process.stdin.once('close', () => launcherHost?.stop());

  const core = async (): Promise<CoreClient> => {
    if (!current) throw new CoreError('NOT_FOUND', '当前 MCP 会话未绑定工程', [], ['先调用 project_status 自动发现，或 project_list 查看后用 project_open 指定工程']);
    if (client && !client.closed && client.session.project === current) return client;
    client?.close();
    client = await ensureCore(current, { cliPath: o.cliPath, engineHome: o.engineHome });
    return client;
  };

  const engineDir = path.resolve(o.engineHome);
  const inside = (child: string, parent: string) => { const r = path.relative(parent, child); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
  const resolveProject = (p: string): string => {
    if (path.isAbsolute(p)) return path.resolve(p);
    if (o.projectsRoot) return path.resolve(o.projectsRoot, p);
    throw new CoreError('VALIDATION_FAILED', 'path 必须是绝对路径', [{ path: 'path', reason: '传项目目录的绝对路径，例如 <当前会话工作空间>/' + p }], ['项目通常在当前会话的工作空间目录下；不知道在哪时问用户']);
  };
  /** 新建项目的父目录：显式 dir 优先；没有 dir 时只在启动参数给了 --projects-root 时用它，否则报错（不猜目录） */
  const parentDirFor = (dir: string | undefined): string => {
    if (dir) {
      if (!path.isAbsolute(dir)) throw new CoreError('VALIDATION_FAILED', 'dir 必须是绝对路径', [{ path: 'dir', reason: '传当前会话工作空间目录的绝对路径' }]);
      const d = path.resolve(dir);
      if (inside(d, engineDir)) throw new CoreError('VALIDATION_FAILED', '项目不能放在山雀引擎目录里：' + d, [{ path: 'dir', reason: '引擎目录 ' + engineDir + ' 只放引擎代码' }], ['把 dir 设为当前会话的工作空间目录，或问用户选一个目录']);
      return d;
    }
    if (o.projectsRoot) return o.projectsRoot;
    throw new CoreError('VALIDATION_FAILED', '缺少 dir：没有指定项目放在哪个目录', [{ path: 'dir', reason: '传当前会话工作空间目录的绝对路径' }], ['在已连接山雀的 Agent 中把 dir 设为当前会话的工作空间目录（Workspace Folder）', '没有工作空间时先问用户把项目放在哪个目录']);
  };

  const icon = path.join(engineDir, 'packages/editor-ui/dist/shanque-128.png');
  const icons = existsSync(icon) ? [{ src: 'data:image/png;base64,' + readFileSync(icon).toString('base64'), mimeType: 'image/png', sizes: ['128x128'] }] : undefined;
  const showEditor = '制作游戏时尽早在用户可见的预览区或浏览器打开工程 url，复用已有页面，让用户看到制作过程。交付前核对目标场景和 editorPages[].visible，保留山雀编辑器供用户试玩。用户明确要求无头运行时遵从其选择。';
  const instructions = guideInstructions +
    '山雀（AIGE）2D / 3D 游戏编辑器。先 project_status 自动连接唯一正在编辑的工程，未绑定时 project_list 查询，按用户目标 project_open（绝对路径）或 project_create（dir 传当前会话的工作空间目录）。' + showEditor + '先查 module_manage 和 editor_command 的可用能力，优先复用。新增插件默认不加面板，确认需要人工交互后再加。每一步之后调用 project_status，按 hints.next 和工作流检查清单（七阶段，workflow_update 推进）继续。摆放和修改场景只用 scene_edit（不要手写场景 JSON），场景文件用 scene_manage，配表用 table_query / table_write（改完表结构调用 project_validate），资源用 asset_import / asset_manage，材质用 material_create / material_edit；每次写操作都可以用 editor_undo 撤销；删除类操作先 dry_run 再 confirm。玩法脚本写在 scripts/**/*.ts（API 见 sdk_docs(topic=sdk)），写完用 script_check 检查；用 run_start 运行，run_observe 截图并看 scriptErrors，run_input 模拟操作，run_eval 读取状态，run_control 暂停单步。长任务（navmesh_bake 等）返回 job_id，用 job_status 等结果。发布用 project_build；分享给好友（网页链接、微信、小程序、小红书小工具）用 project_share，它只生成本地文件，发布和上传都要用户当轮确认。不适用于 Unreal/UE。';
  const server = new McpServer({ name: 'aige', title: '山雀-AI游戏编辑器', version: o.version, icons }, { instructions });

  const wrap = <A>(fn: (a: A) => Promise<ToolResult>) => async (a: A): Promise<ToolResult> => {
    try { return await fn(a); } catch (e) { return fail(e); }
  };

  const library = registerAgentLibrary(server, { wrap, ok }, engineDir, () => current, o.version, instructions);
  // ---------------- 项目 ----------------
  // 可用模板 = 引擎 templates/ 下带 project.json 的目录；说明取 README 标题后的第一段（模板内容不写在引擎代码里）
  const TEMPLATES = listTemplates(o.engineHome);
  const moduleDir = path.join(o.engineHome, 'modules');
  const availableModules = existsSync(moduleDir) ? readdirSync(moduleDir)
    .filter((id) => /^mod-[a-z][a-z0-9-]*$/.test(id) && existsSync(path.join(moduleDir, id, 'package.json')))
    .sort().map((id) => '@aige/' + id) : [];
  server.registerTool('project_create', {
    title: '新建项目',
    description: '从模板新建一个游戏项目并启动编辑器核心。返回项目路径和编辑器 url。' + showEditor + '模板（引擎 templates/ 目录，玩法来自引擎自带的 @aige/mod-* 模块）：' + TEMPLATES.map((t) => t.id + '（' + t.text + '）').join('、') + '。',
    inputSchema: {
      name: z.string().describe('项目目录名：小写字母、数字、- 或 _，例如 my-game'),
      displayName: z.string().optional().describe('显示名，可以用中文'),
      modules: z.array(z.string()).max(64).optional().describe('附加内置模块，自动补齐依赖。可用：' + availableModules.join('、')),
      template: z.enum(TEMPLATES.map((t) => t.id) as [string, ...string[]]).default('blank-3d'),
      dir: o.projectsRoot
        ? z.string().optional().describe('放项目的父目录（绝对路径）；不传则用 ' + o.projectsRoot)
        : z.string().describe('放项目的父目录（绝对路径，必填）：在已连接山雀的 Agent 中传当前会话的工作空间目录（Workspace Folder），项目建在 <dir>/<name>，工作空间里直接能看到；没有工作空间时先问用户选目录。不能放在山雀引擎目录里'),
    },
    annotations: { destructiveHint: false, idempotentHint: false },
  }, wrap(async (a) => {
    const dest = path.join(parentDirFor(a.dir), a.name);
    await createProject({ templateDir: path.join(o.engineHome, 'templates', a.template), dest, name: a.name, displayName: a.displayName, modules: a.modules, engineHome: o.engineHome });
    const shortcut = await createProjectShortcut({ projectDir: dest, cliPath: o.cliPath });
    current = dest;
    const c = await core();
    const info = await c.call('project.info');
    addRecentProject(dest, info.displayName);
    return ok({ path: dest, url: info.url, launcherUrl: launcherFor(dest), shortcut, scenes: info.scenes, activeScene: info.activeScene },
      [showEditor,
        shortcut ? '项目目录里有「打开山雀编辑器」快捷方式，双击也能启动后台并打开编辑器' : '本次没能生成项目快捷方式（不影响项目），可以手动执行 aige open --browser <项目目录>，或用启动器打开',
        '用 scene_edit 摆放物体', '用 sdk_docs 查看可用组件', '编辑器无法连接时，用 launcherUrl 启动并打开目标工程']);
  }));

  server.registerTool('project_open', {
    title: '打开项目',
    description: '打开已有项目（必要时启动编辑器核心），返回编辑器 url。' + showEditor + (o.projectsRoot ? 'path 可以是绝对路径，也可以是 ' + o.projectsRoot + ' 下的项目名。' : 'path 用项目目录的绝对路径（通常在当前会话的工作空间目录下）。'),
    inputSchema: { path: z.string().describe(o.projectsRoot ? '项目路径或项目名' : '项目目录的绝对路径') },
    annotations: { readOnlyHint: false },
  }, wrap(async (a) => {
    const dir = resolveProject(a.path);
    if (!existsSync(path.join(dir, 'project.json'))) {
      // 给出附近的山雀项目：先看这个目录里面（常见：传的是会话工作空间本身），再看它的上一级
      const projectsIn = async (p: string) => (await fs.readdir(p, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && existsSync(path.join(p, d.name, 'project.json'))).map((d) => path.join(p, d.name));
      const found = [...(await projectsIn(dir)), ...(await projectsIn(o.projectsRoot ?? path.dirname(dir)))];
      throw new CoreError('NOT_FOUND', '不是 AIGE 项目：' + dir, [], found.length ? ['附近的山雀项目：' + [...new Set(found)].join('、')] : ['用 project_create 新建项目']);
    }
    current = dir;
    // 搬移过的项目、功能上线前建的项目可能没有快捷方式：打开时幂等补建（已有则直接返回路径）
    const shortcut = await ensureProjectShortcut({ projectDir: dir, cliPath: o.cliPath });
    const info = await (await core()).call('project.info');
    addRecentProject(dir, info.displayName);
    return ok({ path: dir, url: info.url, launcherUrl: launcherFor(dir), shortcut, scenes: info.scenes, activeScene: info.activeScene },
      [showEditor, '调用 project_status 查看当前状态',
        shortcut ? '项目目录里有「打开山雀编辑器」快捷方式，双击也能启动后台并打开编辑器' : '本次没能生成项目快捷方式（不影响项目），可以手动执行 aige open --browser <项目目录>',
        '编辑器无法连接时，用 launcherUrl 启动并打开目标工程']);
  }));

  server.registerTool('cloud_supabase_setup', {
    title:'山雀云 · 打开 Windows 连接助手',
    description:'为当前工程打开简易数据库向导，自动识别已绑定项目。线上管理需 origin，支持环境变量或官方 OAuth。只打开窗口，不接收凭据、不自动部署。',
    inputSchema:{ref:z.string().regex(/^[a-z0-9]{20}$/).optional(),origin:z.string().url().optional(),returnUrl:z.string().url().optional(),readOnly:z.boolean().optional()},
  },wrap(async a=>{
    if(!current)throw new CoreError('VALIDATION_FAILED','请先打开工程，或使用 aige cloud setup 指定游戏目录');
    return ok(await openCloudSetup(o.engineHome,{...a,dirs:[current]}),['由用户在本机完成配置，检查通过后另行验证游戏服务。']);
  }));

  server.registerTool('cloud_supabase', {
    title: '山雀云 · Supabase MCP 接入',
    description: 'connect：按当前 Agent 客户端生成项目专属 MCP 配置和 OAuth 指引，不读取凭据。migration / function：生成待审核的 SQL / Edge Function 入参，不代替平台的 Supabase MCP 执行。verify：检查已部署服务的游戏、项目与来源。未打开项目可显式传 games。',
    inputSchema: {
      action:z.enum(['connect','migration','function','verify']), ref:z.string().regex(/^[a-z0-9]{20}$/),
      platform:z.enum(platforms).optional(), readOnly:z.boolean().optional(),
      games:z.array(z.object({gameId:z.string(),features:z.record(z.string(),z.boolean()).optional()})).max(32).optional(),
      origins:z.array(z.string()).max(20).optional(),
    },
    annotations: { readOnlyHint:true },
  }, wrap(async a=>ok(await supabaseTask(o.engineHome,{
    ...a, platform:a.platform??detectPlatform(server.server.getClientVersion()?.name),
  },current??undefined), ['可选当前平台的 Supabase MCP / OAuth 或本机环境变量。Windows 可用 cloud_supabase_setup。见 aige-cloud。'])));

  server.registerTool('cloud_settings', {
    title: '山雀云插件',
    description: '不传 project 时读取当前游戏的山雀云设置和本机默认值；传 project 只更新给出的字段，重启试玩或重新构建生效。游戏 ID 决定独立存档与榜单。endpoint 是服务根地址，不填凭据。',
    inputSchema: { project: z.object({
      enabled: z.boolean().optional(), emailOnly: z.boolean().optional(), gameId: z.string().optional(),
      mode: z.enum(['inherit','standalone','remote']).optional(), endpoint: z.string().optional(),
      features: z.object({
        guests:z.boolean().optional(), saves:z.boolean().optional(), leaderboard:z.boolean().optional(),
        stats:z.boolean().optional(), rewards:z.boolean().optional(), achievements:z.boolean().optional(), friends:z.boolean().optional(),
      }).optional(),
    }).optional() },
  }, wrap(async (a) => ok(await (await core()).call('cloud.settings',a), ['用 sdk_docs(topic="sdk") 查看登录、排行和存档示例'])));

  server.registerTool('project_list', {
    title: '发现山雀工程',
    description: '列出启动器最近工程的路径、后台运行状态和编辑器页面数（null 表示未知）。不启动或切换工程。',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, wrap(async () => {
    const projects = await discoverProjects(o.projectsRoot);
    return ok({ current, projects }, ['用 project_open(path) 指定工程，再调用 project_status']);
  }));

  server.registerTool('project_status', {
    title: '项目状态',
    description: '未绑定时自动连接最近工程中唯一有编辑器页面的工程。返回项目、场景、工作流、问题、编辑器页面、撤销历史与推荐指引。按需 skill_search 检索、skill_read 读取。',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, wrap(async () => {
    if (!current) {
      const projects = await discoverProjects(o.projectsRoot);
      current ??= uniqueEditor(projects) ?? null;
      if (!current) {
        const candidates = projects.filter(p => p.running !== false);
        throw new CoreError('NOT_FOUND', '当前 MCP 会话未绑定工程，无法确定唯一正在编辑的工程',
          candidates.map(p => ({ path: p.path, reason: p.editors === null ? '状态未知' : '编辑器页面数 ' + p.editors })),
          ['调用 project_list 查看最近工程，确认目标后用 project_open(path) 打开。仅在用户要新建时用 project_create']);
      }
    }
    const s = await (await core()).call('project.status');
    const hints = s.hints as string[];
    delete s.hints;
    s.launcherUrl = launcherFor(current!);
    try {
      const lib = library();
      const suggested = recommend(lib, s);
      s.agentLibrary = { version: lib.version, recommended: suggested, warnings: lib.warnings };
      if (suggested.length) hints.push('按需用 skill_read(name) 读取 ' + suggested.join('、') + '，其他目标用 skill_search 查询');
    } catch {
      s.agentLibrary = { recommended: [], warnings: ['当前引擎没有可用的内置创作指引'] };
    }
    // 编辑器页面没连上：可能是页面显示“无法连接”（Core 重启前打开的旧标签）或用户关掉了，给出不用终端的恢复办法
    if (!s.editors) hints.splice(Math.min(1, hints.length), 0, '编辑器页面打不开（显示无法连接或“后台已停止”）时，可用启动器 ' + s.launcherUrl + ' 恢复目标工程');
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
    description: '调整编辑器视口：选中实体、聚焦实体、切换相机预设（topdown 2.5D 俯视 / top 正上方 / front 前方 / home 归位），可选截取编辑器截图（不含变换手柄）。device / orientation 切换设备预览（手机竖屏、横屏、平板、16:9 等，编辑和运行中都生效，截图按设备比例并叠加刘海和安全区遮罩；free 恢复铺满），touch=true 运行时显示虚拟摇杆和按钮。传 ui 时切到 UI 编辑模式：打开 ui.screen 界面、按 ui.preset 预览分辨率（16:9 / 4:3 / 21:9 / phone-landscape / phone-portrait，或 <设备>:<portrait|landscape>，例如 iphone-15:portrait）、可选中控件 ui.select，截图是界面画布（含锚点和安全区参考线时 ui.guides=true）；ui.mode="scene" 切回场景视口。需要编辑器页面已打开。',
    inputSchema: {
      ui: z.object({
        screen: z.string().optional(),
        preset: z.string().optional(),
        select: z.array(z.string()).optional(),
        guides: z.boolean().optional(),
        mode: z.enum(['ui', 'scene']).optional(),
      }).optional().describe('UI 编辑模式：{ screen, preset, select, guides }；{ mode: "scene" } 切回场景'),
      select: z.array(z.string()).optional(),
      focus: z.union([z.string(), z.array(z.string())]).optional(),
      camera: z.enum(['topdown', 'top', 'front', 'home', '2d', '3d']).optional().describe('相机预设；2d：切到正交 2D 视图并显示全部内容（2D 项目默认就是），3d：切回 3D 视图'),
      ...DEVICE_PARAMS,
      mask: z.boolean().optional().describe('设备预览的圆角、刘海 / 灵动岛遮罩（默认开）'),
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
    description: '运行当前场景（带物理和项目脚本）。运行的是场景副本，停止后编辑数据不变。mode=viewport（默认）在编辑器视口里运行，需要编辑器页面已打开；mode=window 打开独立窗口运行（干净的运行时，更接近发布后的环境，不需要编辑器页面）；mode=browser 返回播放器地址 url，打开后开始运行。三种方式都可以用 run_observe 截图、读状态和日志，用 run_input 注入输入、run_eval 求值，脚本保存后自动热重载。有还没构建的脚本改动会先构建；脚本有语法、lint error 或清单错误时返回 SCRIPT_ERROR（类型错误不拦）。paused=true 时启动后停在第 0 帧。返回 build（脚本版本）和 actions（input.json 里的动作）。',
    inputSchema: {
      scene: z.string().optional(),
      mode: z.enum(['viewport', 'window', 'browser']).optional().describe('运行方式，默认 viewport'),
      seed: z.number().int().optional().describe('随机种子（rng 的主种子），默认 1'),
      timeScale: z.number().min(0.1).max(10).optional(),
      paused: z.boolean().optional().describe('true：启动后停在第 0 个固定步（确定性回放的起点），用 run_input(realtime=false) 推进或 run_control(pause=false) 继续'),
      ...DEVICE_PARAMS,
    },
  }, wrap(async (a) => { const r = await (await core()).call('run.start', a, 60000); return ok(r, r.waiting ? r.hints : r.paused ? ['已停在第 0 帧：用 run_input(realtime=false) 推进（推进完保持暂停），或 run_control(pause=false) 继续', '用 run_eval 读取初始状态'] : ['用 run_observe 查看 scriptErrors；用 run_input 模拟操作', '等 1～2 秒后用 run_observe(screenshot=true) 截图并读取日志']); }));

  server.registerTool('run_stop', {
    title: '停止运行',
    description: '停止运行（视口内、独立窗口或播放器页面都可以），恢复编辑状态；运行的是场景副本，编辑数据不变。',
    inputSchema: {},
  }, wrap(async () => ok(await (await core()).call('run.stop'))));

  server.registerTool('run_observe', {
    title: '观察运行',
    description: '截图（运行中截游戏画面，否则截编辑器视图）、读取运行状态快照、增量读取日志和报错。logsSince 传上次返回的 logCursor 可以只取新日志。运行中还返回 scriptErrors（脚本运行时报错：file、line、col、system、message、count、systemDisabled，修改脚本热重载成功后清空）、watches（debug.watch 的值）、frameTime（最近约 10 秒的帧时间）和 build（当前脚本版本）。',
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
  registerAssetTools(server, { core, wrap, ok });
  const slim = (r: Record<string, unknown>) => ({ guid: r.guid, type: r.type, path: r.path, size: r.size, meta: r.meta, preview: r.preview, problems: r.problems });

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
    description: '查询文档。topic=sdk：脚本 API（defineComponent / defineSystem / world / time / rng / input / events / debug、配表 tables、运行时 audio / ui / save / physics / scene / animation / camera / perf、寻路 navigation 和区域 regions）、lint 禁止项和当前项目 input.json 里的动作；components：全部组件的字段（含项目脚本定义的组件，带来源文件）；scene_edit：场景编辑操作格式；materials：材质格式、贴图槽、透明模式和材质特性（菲涅尔描边等）；ui：游戏界面格式（ui/*.ui.json）、控件属性、数据绑定、点击事件和 ui_edit 操作；2d：2D 项目（坐标约定、精灵 / 帧动画 / Tilemap / 2D 相机 / 2D 物理组件、图块集格式、tilemap_edit 操作、physics2d / sprites / tilemap / camera2d 脚本 API）。',
    inputSchema: { topic: z.enum(['sdk', 'components', 'scene_edit', 'materials', 'ui', '2d']).default('components') },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    if (a.topic === 'scene_edit') return ok({ markdown: SCENE_EDIT_DOC });
    if (a.topic === '2d') return ok({ markdown: TWO_D_DOC }, ['改 Tilemap 用 tilemap_edit', '精灵、相机、碰撞体用 scene_edit 加组件']);
    if (a.topic === 'sdk') {
      const r = await (await core()).call('docs.input');
      const actions = Object.entries(r.input.actions as Record<string, { type: string; keys: unknown[] }>).map(([k, v]) => '| ' + k + ' | ' + v.type + ' | ' + JSON.stringify(v.keys) + ' |');
      return ok({ markdown: SDK_DOC + '\n## 当前项目的输入动作（settings/input.json）\n| 动作 | 类型 | 按键 |\n|---|---|---|\n' + actions.join('\n') + '\n' });
    }
    if (a.topic === 'materials') return ok(await (await core()).call('docs.materials'));
    if (a.topic === 'ui') return ok(await (await core()).call('docs.ui'), ['用 ui_edit 搭界面，ui_query 查看结构和布局']);
    return ok(await (await core()).call('docs.components'));
  }));

  // ---------------- 脚本（docs/07 第 8 节） ----------------
  registerScriptTools(server, { core, ok, wrap });
  // ---------------- 配表、校验、工作流、场景管理（docs/07 第 9 节） ----------------
  registerTablesTools(server, { core, ok, wrap });
  registerEditorExtTools(server, { core, ok, wrap });
  registerJobTools(server, { core, wrap, ok });
  registerWorldTools(server, { core, wrap, ok });
  registerRenderTools(server, { core, ok, wrap });
  registerProductTools(server, { core, ok, wrap });
  registerSimTools(server, { core, wrap, ok });
  registerPerfTools(server, { core, wrap, ok });
  registerUiTools(server, { core, ok, wrap });
  registerTwoDTools(server, { core, ok, wrap });
  registerShareTools(server, { core, ok, wrap });

  // 守护：本会话打开过项目后，每 5 秒检查一次 Core，被杀掉就按原来的端口和 token 重新拉起，
  // 预览面板里的编辑器页面会自动重连。
  let reviving = false;
  const guard = setInterval(async () => {
    if (!current || reviving) return;
    reviving = true;
    try {
      if (!(await coreAlive(current))) {
        // 用户在启动器或编辑器里主动停止的不自动拉起（下一次工具调用会按需拉起）；重启由启动器自己完成
        const last = readLastExit(current);
        if (last && (last.reason === 'stopped' || (last.reason === 'restart' && Date.now() - Date.parse(last.at) < 20000))) return;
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
  process.stderr.write('[aige-mcp] 已启动，' + (o.projectsRoot ? '默认项目目录：' + o.projectsRoot : '新建项目要传 dir（会话工作空间目录）') + '\n');
}
/** 引擎自带的模板：templates/<id>/project.json；blank-3d 排第一 */
function listTemplates(engineHome: string): { id: string; text: string }[] {
  const dir = path.join(engineHome, 'templates');
  const out: { id: string; text: string }[] = [];
  let names: string[] = [];
  try { names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { /* 没有模板目录 */ }
  for (const id of names) {
    if (!existsSync(path.join(dir, id, 'project.json'))) continue;
    let text = id;
    try {
      const pj = JSON.parse(readFileSync(path.join(dir, id, 'project.json'), 'utf8')) as { displayName?: string };
      const readme = existsSync(path.join(dir, id, 'README.md')) ? readFileSync(path.join(dir, id, 'README.md'), 'utf8') : '';
      const para = readme.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#') && !l.startsWith('|'));
      text = (pj.displayName ?? id) + (para && id !== 'blank-3d' ? '：' + para.replace(/[。.]$/, '') : '');
    } catch { /* 忽略坏掉的模板说明 */ }
    out.push({ id, text });
  }
  if (!out.some((t) => t.id === 'blank-3d')) out.push({ id: 'blank-3d', text: '空白 3D' });
  return out.sort((a, b) => (a.id === 'blank-3d' ? -1 : b.id === 'blank-3d' ? 1 : a.id < b.id ? -1 : 1));
}
