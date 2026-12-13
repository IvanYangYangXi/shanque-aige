// MCP 工具：editor_command —— 列出或执行编辑器扩展注册的命令（docs/05 第 8 节、docs/07 第 10 节）。
// 扩展来自 project.json 引用的模块（modules/<名字>/editor/）和项目的 scripts/editor/，在编辑器页面里执行，所以需要页面打开。
// server.ts 里一行注册：registerEditorExtTools(server, { core, ok, wrap })。
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CoreClient } from '../core-client';

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
interface ToolResult { content: Content[]; isError?: boolean; [k: string]: unknown }

export interface EditorExtToolsCtx {
  core: () => Promise<CoreClient>;
  ok: (data: unknown, next?: string[], extra?: { warnings?: string[]; txn?: string | null }) => ToolResult;
  wrap: <A>(fn: (a: A) => Promise<ToolResult>) => (a: A) => Promise<ToolResult>;
}

export function registerEditorExtTools(server: McpServer, ctx: EditorExtToolsCtx): void {
  const { core, ok, wrap } = ctx;
  server.registerTool('module_manage', {
    title: '项目模块管理',
    description: 'list 列出本机包、版本、依赖和当前声明。preview 传 add/remove 包名数组，检查 conflicts 和变更。apply 使用相同参数加预览返回的 token，支持 editor_undo。仅修改项目声明，不删除脚本或场景。移除前请检查场景组件引用。',
    inputSchema: {
      action: z.enum(['list', 'preview', 'apply']),
      add: z.array(z.string()).optional(), remove: z.array(z.string()).optional(), token: z.string().optional(),
    },
  }, wrap(async (a) => {
    const data = await (await core()).call<{ txn: string | null; conflicts?: string[] }>('modules.manage', a);
    return ok(data, data.conflicts?.length ? data.conflicts : [a.action === 'apply' ? '运行 script_check 和 project_validate' : '核对依赖后用 preview 返回的 token 应用'], { txn: data.txn });
  }));
  server.registerTool('editor_command', {
    title: '编辑器扩展命令',
    description: '列出（list=true）或执行编辑器扩展注册的命令。扩展来自 project.json 引用的玩法模块（例如模块提供的预览面板、放置工具）和项目的 scripts/editor/*.ts（import 自 @aige/editor-sdk），编辑器会热加载。需要编辑器页面已打开。',
    inputSchema: {
      list: z.boolean().optional().describe('true：列出已注册的命令、面板、检视器、手柄、工具和扩展构建状态'),
      id: z.string().optional().describe('要执行的命令 id（先 list 查看）'),
      args: z.record(z.string(), z.unknown()).optional().describe('命令参数（每个命令自己定义，见 list 返回的 description）'),
    },
    annotations: { destructiveHint: false },
  }, wrap(async (a) => {
    const c = await core();
    if (a.list || !a.id) {
      const r = await c.call('editorExt.list', {});
      const reg = r.registered as { commands?: { id: string }[] } | null;
      return ok(r, reg ? ['用 editor_command(id=…, args=…) 执行命令'] : ['编辑器页面没有打开：先用 project_open 拿到地址并打开，才能看到已注册的扩展']);
    }
    const r = await c.call('editor.command', { id: a.id, args: a.args ?? {} });
    return ok(r, ['命令里的场景修改都进撤销历史，可以用 editor_undo 撤销']);
  }));
}