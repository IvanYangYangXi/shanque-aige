// 编辑器扩展（docs/05 第 8 节）的 Core 侧：构建模块的 editor/ 和项目的 scripts/editor/，
// 文件变化后重新构建并广播 editorExt.built（编辑器页面热加载）；editor.command 转给编辑器页面执行扩展注册的命令。
// server.ts 里一行合并：...editorExtHandlers(this)。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { EditorExtensionBuilder } from '@aige/scripting';
import { ModuleManager } from '../module-manager';
import { createAgentLibrary } from '../agent-library';
import { CoreError } from '../errors';
import type { CoreServer, Method } from '../server';

const DEBOUNCE_MS = 200;

export function editorExtHandlers(server: CoreServer): Record<string, Method> {
  const modules = new ModuleManager(server.project, server.scripts.engineHome);
  const library = createAgentLibrary();
  const builder = new EditorExtensionBuilder(server.project.root, server.scripts.engineHome);
  let timer: NodeJS.Timeout | null = null;
  const rebuild = async () => {
    const { bundle, rebuilt } = await builder.ensureBuilt();
    if (rebuilt) {
      for (const d of bundle.diagnostics.filter((x) => x.severity === 'error').slice(0, 5)) server.pushLog('error', '编辑器扩展构建失败：' + d.message, 'build', { file: d.file, line: d.line, col: d.col });
      if (bundle.status === 'ok') server.pushLog('info', '编辑器扩展已构建：' + bundle.sources.length + ' 个入口', 'core');
      server.broadcast({ type: 'editorExt.built', id: bundle.id, status: bundle.status, sources: bundle.sources });
    }
    return bundle;
  };
  server.project.fileHooks.add((rel: string) => {
    if (!(rel === 'project.json' || rel === 'scripts' || rel.startsWith('scripts/editor') || rel === 'modules' || rel.startsWith('modules/'))) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void rebuild().catch(() => {}); }, DEBOUNCE_MS);
  });

  // 资产 Inbox 流水线认不出类型的文件：交给编辑器页面里扩展登记的导入器（registerImporter）。
  // 导入器在页面里运行（能用 ctx.edit / ctx.call），所以要求编辑器页面已打开；没有页面或没有导入器认领时返回 null（文件留在 _inbox）。
  const MAX_IMPORT_BYTES = 8 * 1024 * 1024;
  server.project.assets.extImporter = async (rel) => {
    const ed = server.editors()[0];
    if (!ed) return null;
    const ext = path.posix.extname(rel).toLowerCase();
    if (!ext) return null;
    const abs = path.join(server.project.root, rel);
    const st = await fs.stat(abs).catch(() => null);
    if (!st?.isFile()) return null;
    if (st.size > MAX_IMPORT_BYTES) return { importer: '?', error: '文件超过 8 MB，扩展导入器只处理文本数据' };
    const text = await fs.readFile(abs, 'utf8');
    const r = (await server.request(ed, 'ui.extImport', { file: rel, ext, text }, 60000)) as { handled: boolean; importer?: string; result?: unknown; error?: string };
    if (!r?.handled) return null;
    server.pushLog(r.error ? 'error' : 'info', '扩展导入器 ' + r.importer + (r.error ? ' 处理失败：' + r.error : ' 已处理 ' + path.posix.basename(rel)), 'editor', { file: rel });
    return { importer: r.importer ?? '?', result: r.result, error: r.error };
  };

  return {
    'agent.catalog': async () => {
      const { entries, version, warnings } = library(server.scripts.engineHome, server.project.root);
      return { version, warnings, items: [...entries.values()].map(item => item.info) };
    },
    'modules.manage': async (params, c) => {
      if (params.action === 'apply' && server.running) throw new CoreError('BUSY', '请先停止运行');
      return modules.run(params, c.role === 'mcp' ? 'ai' : 'user');
    },
    /** 编辑器页面取扩展 bundle（没有扩展时 code 为空串） */
    'editorExt.bundle': async () => {
      const b = await rebuild();
      return { id: b.id, code: b.code, sources: b.sources, status: b.status, diagnostics: b.diagnostics };
    },
    /** 列出编辑器页面里已注册的扩展（需要页面打开） */
    'editorExt.list': async () => {
      const b = await rebuild();
      let registered: unknown = null;
      try { registered = await server.request(server.requireEditor(), 'ui.extList', {}, 10000); } catch { registered = null; }
      return { bundle: { id: b.id, status: b.status, sources: b.sources, diagnostics: b.diagnostics }, registered };
    },
    /** 执行扩展注册的命令（MCP 的 editor_command） */
    'editor.command': async (params) => {
      const id = typeof params.id === 'string' ? params.id : '';
      if (!id) throw new CoreError('VALIDATION_FAILED', '缺少命令 id', [{ path: 'id', reason: '用 editor_command(list=true) 查看可用命令' }]);
      const ed = server.requireEditor();
      await rebuild();
      const r = (await server.request(ed, 'ui.extCommand', { id, args: params.args ?? {} }, 60000)) as { ok: boolean; result?: unknown; error?: string; commands?: string[] };
      if (!r.ok) {
        if (r.commands) throw new CoreError('NOT_FOUND', '没有这个命令：' + id, r.commands.map((c) => ({ path: 'id', reason: '可用：' + c })), ['用 editor_command(list=true) 查看可用命令']);
        throw new CoreError('VALIDATION_FAILED', '命令执行出错：' + (r.error ?? '未知错误'));
      }
      return { id, result: r.result ?? null };
    },
  };
}
