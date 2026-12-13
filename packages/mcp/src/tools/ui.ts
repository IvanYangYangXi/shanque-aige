// MCP 工具：游戏界面 ui_query / ui_edit（docs/07 第 13 节）。server.ts 里一行注册：registerUiTools(server, { core, ok, wrap })。
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolContext } from './scripts';

const vec2 = z.tuple([z.number(), z.number()]);

export function registerUiTools(server: McpServer, ctx: ToolContext): void {
  const { core, ok, wrap } = ctx;

  server.registerTool('ui_query', {
    title: '查看游戏界面',
    description: '读取游戏界面（ui/<名字>.ui.json）。不传 screen：列出全部界面（名字、控件数、开局是否显示、问题）。传 screen：返回界面设置和控件树（id、type、anchor、pos、size、style、bind……）、用到的绑定和绑定警告；resolution=[宽, 高] 时再返回这个分辨率下每个控件的矩形（参考像素，相对界面根区域 [x, y, 宽, 高]），用来检查布局。只读。格式和控件属性见 sdk_docs(topic="ui")。',
    inputSchema: {
      screen: z.string().optional().describe('界面名（hud）或路径（ui/hud.ui.json）'),
      resolution: vec2.optional().describe('预览分辨率，例如 [1920, 1080]、[1440, 1080]（4:3）、[2560, 1080]（21:9）、[1170, 2532]（手机竖屏）'),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const c = await core();
    if (!a.screen) {
      const r = await c.call('uiDoc.list');
      return ok(r, r.screens.length ? ['用 ui_query(screen="<名字>") 看控件树', '修改用 ui_edit'] : ['还没有界面：ui_edit(screen="hud", create=true, ops=[...]) 新建；格式见 sdk_docs(topic="ui")']);
    }
    const r = await c.call('uiDoc.get', { screen: a.screen, resolution: a.resolution });
    const next = r.error ? ['界面文件有问题：按 issues 修正（可以直接改文件，或 editor_undo 撤销上次修改）'] : ['用 ui_edit 修改（update 用 set 点路径）', '用 editor_view(ui={ screen: "' + r.name + '" }) 截图看效果'];
    return ok(r, next, { warnings: r.warnings });
  }));

  const op = z.object({
    op: z.enum(['create', 'update', 'delete', 'reparent', 'move', 'duplicate', 'screen']),
  }).passthrough();

  server.registerTool('ui_edit', {
    title: '编辑游戏界面',
    description: '批量编辑游戏界面 ui/<名字>.ui.json：先按 Schema 校验（控件类型、属性、锚点、绑定表达式、贴图引用），通过后写盘，整次调用是一个可撤销事务（editor_undo）。编辑器 UI 模式和运行中的游戏立即更新（不丢游戏状态）。\n' +
      '- 新建界面：create=true，settings 可设 ref（参考分辨率，默认 [1920,1080]）、scale（height / width / fit）、visible（开局显示）、layer、vars（变量默认值）\n' +
      '- ops：create（type、ref、id、parent、index + 属性，例如 { "op": "create", "ref": "hp", "id": "hpBar", "type": "ProgressBar", "anchor": "bottom-left", "pos": [40, -40], "size": [420, 32], "bind": { "value": "entity:Player Health.current", "max": "entity:Player Health.max" }, "label": "{value|ceil} / {max}" }）、update（id、set { 点路径: 值 }、unset）、delete、reparent（parent 为 null 是根）、move（index 调层级 / pos / by 平移）、duplicate、screen（改界面设置）。parent 可以引用同一批里 create 的 ref\n' +
      '- 控件：Panel（容器，layout none / row / column / grid）、Text、Image、Button、ProgressBar、ActionBar、List（数据驱动重复项）、Cards（选择卡片）、Dialog（对话框）\n' +
      '- 绑定：var:<变量>（脚本 ui.screen(名字).set）、entity:<实体名或 id> <组件>.<字段>、tag:<标签> <组件>.<字段>；文字里写 {var:gold}。按钮等点击时脚本用 events.read(\'aige.ui.click\') 读 { screen, id, index? }\n' +
      '完整属性表：sdk_docs(topic="ui")。',
    inputSchema: {
      screen: z.string().describe('界面名，例如 hud、pause、upgrade-choice（文件 ui/<名字>.ui.json）'),
      create: z.boolean().optional().describe('界面不存在时新建'),
      settings: z.record(z.string(), z.unknown()).optional().describe('界面设置：ref、scale、visible、layer、safePadding、vars'),
      ops: z.array(op).optional().describe('操作列表，按顺序执行，一批全部成功或全部不生效'),
      label: z.string().optional().describe('撤销历史里的说明'),
      dry_run: z.boolean().optional().describe('只校验，不写盘'),
      delete_screen: z.boolean().optional().describe('删除整个界面文件（先不带 confirm 看要删什么，用户同意后 confirm=true；可撤销）'),
      confirm: z.boolean().optional(),
    },
  }, wrap(async (a) => {
    const c = await core();
    if (a.delete_screen) {
      const r = await c.call('uiDoc.delete', { screen: a.screen, confirm: a.confirm === true });
      return ok(r, r.dryRun ? ['会删除 ' + r.deleted + '：告诉用户，同意后带 confirm=true 再调用'] : ['可以 editor_undo(txn="' + r.txn + '") 撤销'], { txn: r.txn });
    }
    const r = await c.call('uiDoc.edit', { screen: a.screen, create: a.create, settings: a.settings, ops: a.ops, label: a.label, dryRun: a.dry_run });
    const { txn, warnings, doc, ...data } = r;
    const next: string[] = [];
    if (txn) next.push('不满意可以 editor_undo(txn="' + txn + '") 撤销', '用 editor_view(ui={ screen: "' + r.screen + '" }) 截图检查布局；运行中的游戏已经热重载', '脚本里用 ui.screen("' + r.screen + '").set(变量, 值) 更新数据，events.read("aige.ui.click") 读按钮点击');
    else if (a.dry_run) next.push('校验通过（dry_run 没有写盘）：去掉 dry_run 再调用');
    return ok({ ...data, widgets: countWidgets(doc?.widgets ?? []) }, next, { txn, warnings });
  }));
}

function countWidgets(list: { children?: unknown[] }[]): number {
  let n = 0;
  for (const w of list) { n++; if (Array.isArray(w.children)) n += countWidgets(w.children as { children?: unknown[] }[]); }
  return n;
}
