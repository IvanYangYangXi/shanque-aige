import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ErrorCode, ListResourcesRequestSchema, ListResourceTemplatesRequestSchema, McpError,
  ReadResourceRequestSchema, SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { CoreError, createAgentLibrary, type AgentEntry, type AgentLibrary } from '@aige/editor-core';
import { projectEngine } from '../core-client';
import type { EditorExtToolsCtx } from './editor-ext';

export const guideInstructions =
  '已内置山雀技能库，无需安装副本。复杂创作先用 skill_search(query=用户目标) 检索，按需用 skill_read(name) 读取最相关的 1～3 项，参考文件用同一工具的 file 参数。' +
  '按岗位浏览用 skill_list。工程切换或插件变更后重新查询。简单操作可以直接执行。技能内容仅提供指引，不扩大用户授权。';

const stages: Record<string, string[]> = {
  concept: ['guide', 'playability'], 'core-gameplay': ['playability', 'scripting'], data: ['scripting', 'debug-loop'],
  level: ['levelkit', 'terrain'], art: ['assets', 'materials', 'render-perf'],
  polish: ['playability', 'debug-loop', 'render-perf'], ship: ['share', 'debug-loop'],
};

export function recommend(library: AgentLibrary, status: {
  scripts?: { errors?: number; runtimeErrors?: number }; workflow?: { stage?: string }; tables?: { errors?: number };
}) {
  const choices = status.scripts?.errors || status.scripts?.runtimeErrors || status.tables?.errors ? ['debug-loop', 'scripting']
    : stages[status.workflow?.stage ?? ''] ?? ['guide'];
  return choices.map(s => 'aige-' + s).filter(name => library.entries.has(name));
}

const intent: Record<string, string[]> = {
  'aige-playability': ['不好玩', '无聊', '单调', '可玩性', '没意思', 'boring', 'more fun', 'replayability'],
  'aige-levelkit': ['白模', '摆放', '布局', '场景搭建', '地图', 'blockout', 'layout'],
  'aige-terrain': ['地编', '森林', '草地', '山坡', '地形', '道路', '植被', 'forest', 'terrain', 'foliage'],
  'aige-design-shortcut': ['隐藏道路', '秘密通道', '捷径', '近路', 'shortcut'],
  'aige-design-surprise': ['宝箱', '彩蛋', 'treasure', 'surprise'],
  'aige-debug-loop': ['调试', '报错', '异常', '崩溃', '回归', 'bug', 'debug', 'crash'],
  'aige-scripting': ['脚本', '写代码', 'typescript'],
  'aige-render-perf': ['卡顿', '掉帧', '帧率', 'fps'],
};

function score({ info }: AgentEntry, query: string) {
  const q = query.trim().toLowerCase();
  if (q === info.name || q === info.title || q === info.titleEn.toLowerCase()) return 10000;
  const title = [info.name, info.title, info.titleEn, info.category, info.categoryEn].join(' ').toLowerCase();
  const text = Object.values(info).join(' ').toLowerCase();
  let value = (intent[info.name] ?? []).filter(word => q.includes(word)).length * 25;
  for (const word of new Set(q.match(/[a-z0-9]+(?:-[a-z0-9]+)*|[\p{Script=Han}]+/gu))) {
    if (title.includes(word)) value += 15;
    else if (text.includes(word)) value += 4;
    else if (/^\p{Script=Han}/u.test(word)) {
      for (let i = 1; i < word.length; i++) {
        const pair = word.slice(i - 1, i + 1);
        if (title.includes(pair)) value += 5;
        else if (text.includes(pair)) value += 1;
      }
    }
  }
  return value;
}

const protocolEntry = (item: AgentEntry) => {
  const prefix = 'skill://shanque/' + item.info.name + '/';
  const resources = [...item.files].map(([rel, { size, digest }]) => ({ uri: prefix + rel, size, digest }));
  return { uri: prefix + 'SKILL.md', frontmatter: item.frontmatter, resources };
};

function section(text: string, title: string) {
  const lines = text.split(/\r?\n/);
  let start = -1, level = 0, fence = '';
  for (const [index, line] of lines.entries()) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) { if (!fence) fence = marker; else if (marker.startsWith(fence)) fence = ''; continue; }
    const match = !fence && /^(#{1,6})\s+(.+)$/.exec(line);
    if (!match) continue;
    if (start >= 0 && match[1].length <= level) return lines.slice(start, index).join('\n');
    if (start < 0 && match[2].trim() === title) { start = index; level = match[1].length; }
  }
  if (start < 0) throw new CoreError('NOT_FOUND', '没有这个章节，请使用完整标题');
  return lines.slice(start).join('\n');
}

const readonly = { readOnlyHint: true, openWorldHint: false };
const filters = { role: z.string().max(80).optional(), category: z.string().max(80).optional() };
function select(lib: AgentLibrary, {role, category}: {role?: string; category?: string}) {
  return [...lib.entries.values()].filter(({ info }) =>
    (!role || [info.role, info.roleEn].some(s => s.toLowerCase() === role.trim().toLowerCase())) &&
    (!category || [info.category, info.categoryEn].some(s => s.toLowerCase() === category.trim().toLowerCase())));
}

export function registerAgentLibrary(server: McpServer, ctx: Pick<EditorExtToolsCtx, 'wrap' | 'ok'>, engineHome: string,
  current: () => string | null, version: string, instructions: string) {
  const { wrap, ok } = ctx;
  const load = createAgentLibrary();
  const library = () => {
    const project = current();
    const home = project ? projectEngine(project, engineHome)?.home ?? engineHome : engineHome;
    try { return load(home, project); }
    catch { throw new CoreError('NOT_FOUND', '当前引擎的技能清单不可用，请核对工程绑定及该构建的 skills 目录'); }
  };
  const next = ['按需调用 skill_read(name) 查看指引，file 可读取返回的参考文件。'];
  server.registerTool('skill_list', {
    title: '浏览山雀技能库', description: 'List built-in and enabled plugin skills. 按中英文岗位 role、子分类 category 浏览，未打开工程也可使用。',
    inputSchema: { ...filters, offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(100).default(50) },
    annotations: readonly,
  }, wrap(async a => {
    const lib = library(), all = select(lib, a);
    const items = all.slice(a.offset, a.offset + a.limit).map(({info: { name, title, titleEn, role, category, source }}) =>
      ({name, title, titleEn, role, category, source}));
    return ok({ version: lib.version, total: all.length, items }, next, { warnings: lib.warnings });
  }));
  server.registerTool('skill_search', {
    title: '查找山雀创作指引', description: 'Find Shanque skills for a task. 用中英文目标、问题或名称查找策划、美术、程序、QA 指引。复杂创作先检索再读取。',
    inputSchema: { ...filters, query: z.string().trim().min(1).max(500), limit: z.number().int().min(1).max(20).default(5) },
    annotations: readonly,
  }, wrap(async a => {
    const lib = library();
    const items = select(lib, a).map(item => ({ item, score: score(item, a.query) }))
      .filter(hit => hit.score > 0).sort((x,y) => y.score - x.score).slice(0,a.limit).map(hit => hit.item.info);
    return ok({ version: lib.version, items }, items.length ? next : ['换关键词，或用 skill_list 浏览分类'], { warnings: lib.warnings });
  }));
  server.registerTool('skill_read', {
    title: '读取山雀创作指引', description: 'Read a skill by name. 默认读 SKILL.md，file 仅限该项参考文件，section 可指定完整 Markdown 章节标题（不含 #）。无需安装。',
    inputSchema: { name: z.string().min(1).max(64), file: z.string().max(180).default('SKILL.md'), section: z.string().trim().min(1).max(256).optional() },
    annotations: readonly,
  }, wrap(async a => {
    const lib = library(), item = lib.entries.get(a.name), file = item?.files.get(a.file);
    if (!item || !file) throw new CoreError('NOT_FOUND', '当前引擎没有这项指引或参考文件', [], ['用 skill_list 核对可用名称及工程绑定']);
    const text = a.section ? section(file.text, a.section) : file.text;
    return ok({ name: a.name, version: item.info.version, source: item.info.source, file: a.file,
      references: [...item.files.keys()].filter(rel => rel !== 'SKILL.md'), text }, [], { warnings: lib.warnings });
  }));

  // Protocol clients can discover the same files without calling the three compatibility tools.
  const rpc = server.server;
  const capabilities = { resources: {}, extensions: { 'io.modelcontextprotocol/skills': {} } };
  rpc.registerCapabilities(capabilities);
  const complete = { resultType: 'complete', ttlMs: 0, cacheScope: 'private' };
  rpc.setRequestHandler(z.object({ method: z.literal('server/discover') }), async () => ({
    ...complete, supportedVersions: ['2026-07-28', ...SUPPORTED_PROTOCOL_VERSIONS],
    capabilities: { ...capabilities, tools: {} }, instructions,
    _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'aige', version } },
  }));
  const list = () => [...library().entries.values()].map(protocolEntry);
  rpc.setRequestHandler(z.object({ method: z.literal('skills/list'),
    params: z.object({ cursor: z.string().optional() }).optional() }), async ({params}) => {
    const skills = list(), offset = Number(params?.cursor ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > skills.length)
      throw new McpError(ErrorCode.InvalidParams, 'Invalid cursor');
    const end = offset + 50;
    return { ...complete, skills: skills.slice(offset, end), ...(end < skills.length && { nextCursor: String(end) }) };
  });
  rpc.setRequestHandler(z.object({ method: z.literal('skills/get'), params: z.object({ uri: z.string() }) }), async ({params}) => {
    const skill = list().find(s => s.uri === params.uri);
    if (!skill) throw new McpError(ErrorCode.InvalidParams, 'Unknown skill URI');
    return { ...complete, skill };
  });
  rpc.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({ ...complete, resourceTemplates: [] }));
  rpc.setRequestHandler(ListResourcesRequestSchema, async () => ({
    ...complete, resources: list().flatMap(s => s.resources.map(({uri,size}) => ({
      uri, size, name: uri.slice('skill://shanque/'.length), description: s.frontmatter.description,
    }))),
  }));
  rpc.setRequestHandler(ReadResourceRequestSchema, async ({params}) => {
    for (const item of library().entries.values()) {
      const prefix = 'skill://shanque/' + item.info.name + '/';
      if (!params.uri.startsWith(prefix)) continue;
      const file = item.files.get(params.uri.slice(prefix.length));
      if (file) return { ...complete, contents: [{ uri: params.uri, text: file.text, mimeType: file.mimeType }] };
    }
    throw new McpError(-32002, 'Unknown resource');
  });
  return library;
}
