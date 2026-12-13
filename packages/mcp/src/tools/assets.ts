// 资产相关的 MCP 工具（docs/07 第 3 节、docs/06）：asset_search、asset_import、asset_info、asset_update_meta、asset_manage。
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CoreClient } from '../core-client';

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
interface ToolResult { content: Content[]; isError?: boolean; [k: string]: unknown }
export interface AssetToolCtx {
  core: () => Promise<CoreClient>;
  wrap: <A>(fn: (a: A) => Promise<ToolResult>) => (a: A) => Promise<ToolResult>;
  ok: (data: unknown, next?: string[], extra?: { warnings?: string[]; txn?: string | null }) => ToolResult;
}

const STATUS = z.enum(['pass', 'warn', 'fail', 'unchecked']);

/** 列表里只返回 agent 需要的字段 */
const slim = (r: Record<string, unknown>) => {
  const meta = (r.meta ?? {}) as Record<string, unknown>;
  const v = meta.validation as { status?: string; items?: unknown[] } | undefined;
  const art = r.artifacts as { glb?: string; lods?: unknown[]; ktx2?: unknown[]; notes?: string[] } | undefined;
  return {
    guid: r.guid, type: r.type, path: r.path, size: r.size, preset: meta.preset, tags: meta.tags, source: meta.source,
    import: meta.import, materials: meta.materials, validation: v ? { status: v.status, items: v.items } : 'unchecked',
    animations: meta.animations, audio: meta.audio,
    artifacts: art ? { glb: !!art.glb, lods: art.lods?.length ?? 0, ktx2: art.ktx2?.length ?? 0, notes: art.notes } : undefined,
    preview: r.preview, problems: r.problems,
  };
};

export function registerAssetTools(server: McpServer, { core, wrap, ok }: AssetToolCtx): void {
  server.registerTool('asset_search', {
    title: '搜索资产',
    description: '按类型（model / texture / hdri / material / audio / tileset 图块集）、检查状态（pass / warn / fail / unchecked）、标签、来源、预设筛选，并全文搜索名称、路径、标签、生成提示词。unused=true 只返回没有被场景、配表、预制体、脚本、材质引用的资产。返回 GUID；场景和材质只用 GUID 引用资产。',
    inputSchema: {
      type: z.enum(['model', 'texture', 'hdri', 'material', 'audio', 'tileset']).optional(),
      query: z.string().optional().describe('全文：多个词用空格分开，都要命中'),
      dir: z.string().optional().describe('只搜这个文件夹（含子文件夹），例如 assets/characters'),
      status: z.union([STATUS, z.array(STATUS)]).optional().describe('规范检查状态，例如 "fail" 或 ["warn","fail"]'),
      tag: z.string().optional(),
      source: z.enum(['imported', 'generated', 'created']).optional().describe('来源：导入 / AI 生成 / 编辑器里新建'),
      preset: z.string().optional().describe('导入预设，none 表示没有预设'),
      unused: z.boolean().optional().describe('只返回未使用的资产'),
      limit: z.number().int().min(1).max(500).optional(),
      cursor: z.string().optional(),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const r = await (await core()).call('asset.list', { ...a, status: a.status === undefined ? undefined : Array.isArray(a.status) ? a.status : [a.status], sourceKind: a.source });
    const next: string[] = [];
    if (r.nextCursor) next.push('用 cursor=' + r.nextCursor + ' 取下一页');
    if (r.items.some((x: { meta?: { validation?: { status?: string } } }) => x.meta?.validation?.status === 'fail')) next.push('有规范检查 fail 的资产：看 validation.items 的 fix 建议，构建时会报错');
    return ok({ total: r.total, items: r.items.map(slim), nextCursor: r.nextCursor }, next);
  }));

  server.registerTool('asset_import', {
    title: '导入资产',
    description: '把本机文件或文件夹导入项目（复制，不移动原文件）：glb / gltf / fbx / obj、png / jpg / webp、hdr / exr、wav / ogg / mp3。\n' +
      '- 导入预设 preset（character / building / prop / tile / foliage / sprite / ui，或项目 assets/presets.json 里的自定义预设）决定目标目录、尺寸规范化、轴心、朝向和检查规则；不传时按文件名前缀（ch_、bld_、prop_、tile_、fol_、spr_、ui_）或内容（带骨骼 → character）推断。\n' +
      '- 入库后在后台做规范检查（面数、骨骼、贴图尺寸、2 的幂、负缩放、包围盒、命名），结果写进 meta.validation；并生成优化 glb + LOD、KTX2 产物。wait=true 时等处理完再返回。\n' +
      '- 生成的资源请带上 source（工具、提示词），之后可以按原提示词重新生成。也可以直接把文件放进项目的 assets/_inbox/（或 _inbox/<预设名>/），1.5 秒后自动导入。\n' +
      '- 其他格式（例如 .csv 关卡数据）：编辑器扩展用 registerImporter 登记了这个扩展名时，交给扩展导入器处理（需要编辑器页面打开），结果在 extImported，原始文件移到 assets/data/。',
    inputSchema: {
      paths: z.array(z.string()).min(1).describe('本机绝对路径'),
      dir: z.string().optional().describe('导入到这个资源文件夹（原样放入，不按类型分开），例如 assets/characters；不传则按预设或类型放'),
      preset: z.string().optional().describe('导入预设，例如 character'),
      source: z.object({ kind: z.enum(['imported', 'generated']).optional(), tool: z.string().optional(), prompt: z.string().optional(), model: z.string().optional(), seed: z.union([z.string(), z.number()]).optional() }).optional(),
      wait: z.boolean().optional().describe('等规范检查和产物生成完成再返回（贴图多时可能要几十秒）'),
    },
  }, wrap(async (a) => {
    const c = await core();
    const r = await c.call('asset.import', a, 120000);
    let items = r.imported as Record<string, unknown>[];
    if (a.wait) {
      await c.call('asset.waitIdle', {}, 300000);
      const fresh = await Promise.all(items.map((x) => c.call('asset.list', { query: String(x.path), limit: 5 }).then((l: { items: Record<string, unknown>[] }) => l.items.find((y) => y.guid === x.guid) ?? x)));
      items = fresh;
    }
    const next = ['模型：scene_edit 新建实体 { Model: { asset: "<GUID>" } }', 'hdr/exr：设置 SkyLight { mode: "texture", texture: "<GUID>" }', '贴图：material_edit 设置 textures.<贴图槽>'];
    if (!a.wait) next.push('规范检查在后台进行：稍后用 asset_info 或 asset_search(status="fail") 查看结果');
    if (items.some((x) => ((x.meta as { validation?: { status?: string } })?.validation?.status) === 'fail')) next.unshift('有资产规范检查 fail：看 validation.items 里的 fix，修正后用 asset_manage(action="reimport") 重新导入');
    if (r.extImported?.length) next.unshift('有 ' + r.extImported.length + ' 个文件由编辑器扩展的导入器处理（extImported），原始文件保存在 assets/data/');
    return ok({ imported: items.map(slim), skipped: r.skipped, ...(r.extImported?.length ? { extImported: r.extImported } : {}) }, next, { warnings: r.warnings });
  }));

  server.registerTool('asset_info', {
    title: '资产详情',
    description: '查看资产的 meta（预设、导入设置、来源、标签、资源默认材质）、规范检查结果（validation：status 和每一项的 fix 建议）、动画片段、音频信息、产物（优化 glb、LOD、KTX2）、被谁引用（usedBy）和引用了谁（uses）。模型会返回 model.slots：每个材质槽的槽名、模型自带材质的参数和贴图（需要编辑器页面已打开）。',
    inputSchema: { guid: z.string().optional(), path: z.string().optional() },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const c = await core();
    const [info, refs] = await Promise.all([c.call('asset.info', a), c.call('asset.refs', a)]);
    const v = info.meta?.validation;
    return ok({ ...info, uses: refs.uses }, v?.status === 'fail' ? ['规范检查 fail：按 validation.items 的 fix 修正'] : []);
  }));

  server.registerTool('asset_update_meta', {
    title: '修改资产设置',
    description: '修改资产设置（可撤销）：预设 preset、导入缩放 import.scale（单位换算之后的额外缩放）、轴心 import.pivot（bottom-center / center / bottom-corner / origin）、朝向 import.rotationY（度）、尺寸规范化 import.normalize（{ mode: height|grid|fit, value } 或 null）、LOD import.lod（例如 [1, 0.5, 0.2]）、贴图 import.texture.maxSize / compress（ktx2-etc1s|ktx2-uastc|none）/ normalMap、资源默认材质 materials.<槽名>（材质 GUID 或 null），以及标签 tags。改导入设置后产物会自动重新生成。',
    inputSchema: { guid: z.string(), set: z.record(z.string(), z.unknown()).describe('例如 { "import.scale": 0.5 } 或 { "materials.Body": "a_..." }') },
  }, wrap(async (a) => { const r = await (await core()).call('asset.updateMeta', a); return ok(slim(r.asset), [], { txn: r.txn }); }));

  server.registerTool('asset_manage', {
    title: '管理资源和文件夹',
    description: '资源目录和批量操作（写操作都可撤销，GUID 不变，场景引用不受影响）：\n' +
      '- folders：列出资源文件夹和每个文件夹直接包含的资源数\n' +
      '- mkdir：新建文件夹 path\n' +
      '- move：把 items（资源 GUID、资源路径或文件夹路径）移动到文件夹 to\n' +
      '- rename：把 items[0] 重命名为 name（文件会自动保留扩展名）\n' +
      '- delete：删除 items。必须先 dry_run=true 查看会失效的引用并告诉用户，用户同意后再带 confirm=true；文件进入 .aige/trash，可撤销\n' +
      '- reimport：重新检查并重新生成产物（不改设置）\n' +
      '- preset：把 items 改成预设 preset（导入设置恢复成预设默认值）并重新导入；先 dry_run=true，再 confirm=true\n' +
      '- tag：给 items 打标签（add / remove / set）\n' +
      '- export：导出 items 到文件夹 to（默认 build/exports）：模型导出处理后的 glb，贴图导出原图和 KTX2\n' +
      '- pack_export：把 items（含依赖：材质的贴图、模型的默认材质）打成 .aigepack，to 是文件或文件夹（默认 build/packs/）\n' +
      '- pack_import：导入 .aigepack（file），on_conflict：keep-both（保留两份，换新 GUID）/ overwrite（覆盖，需要 confirm）/ skip；先 dry_run=true 看冲突\n' +
      '- presets：查看导入预设和检查规则（项目可用 assets/presets.json、assets/rules.json 覆盖）\n' +
      '- validate：汇总所有资产的规范检查结果（recheck=true 先全部重新检查）',
    inputSchema: {
      action: z.enum(['folders', 'mkdir', 'move', 'rename', 'delete', 'reimport', 'preset', 'tag', 'export', 'pack_export', 'pack_import', 'presets', 'validate']),
      items: z.array(z.string()).optional(),
      path: z.string().optional().describe('mkdir 的文件夹路径，例如 assets/characters/hero'),
      to: z.string().optional().describe('move 的目标文件夹；export / pack_export 的输出位置'),
      name: z.string().optional().describe('rename 的新名字；pack_export 的包名'),
      preset: z.string().nullable().optional().describe('preset 动作的预设名；null 表示去掉预设'),
      add: z.array(z.string()).optional(), remove: z.array(z.string()).optional(), set: z.array(z.string()).optional(),
      file: z.string().optional().describe('pack_import 的 .aigepack 路径'),
      on_conflict: z.enum(['keep-both', 'overwrite', 'skip']).optional(),
      recheck: z.boolean().optional(),
      wait: z.boolean().optional().describe('reimport / preset：等处理完成再返回'),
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
      case 'reimport': case 'preset': {
        const params: Record<string, unknown> = { items, dryRun: a.dry_run === true, confirm: a.confirm === true, wait: a.wait === true };
        if (a.action === 'preset') params.preset = a.preset ?? null;
        const r = await c.call('asset.reimport', params, 300000);
        const { txn, ...data } = r;
        return ok(data, r.dryRun ? ['告诉用户哪些资产的预设会改变，同意后带 confirm=true 执行'] : ['处理在后台进行：用 asset_info 查看新的 validation 和产物'], { txn });
      }
      case 'tag': { const r = await c.call('asset.tag', { items, add: a.add, remove: a.remove, set: a.set }); return ok({ items: r.items }, [], { txn: r.txn }); }
      case 'export': return ok(await c.call('asset.export', { items, to: a.to }, 120000));
      case 'pack_export': return ok(await c.call('asset.packExport', { items, to: a.to, name: a.name }, 120000), ['在另一个项目里用 asset_manage(action="pack_import", file=...) 导入']);
      case 'pack_import': {
        const r = await c.call('asset.packImport', { file: a.file, onConflict: a.on_conflict, dryRun: a.dry_run === true, confirm: a.confirm === true }, 120000);
        const { txn, ...data } = r;
        const conflicts = (r.plan?.assets ?? []).filter((x: { conflict: unknown }) => x.conflict).length;
        return ok(data, r.dryRun ? [conflicts ? '有 ' + conflicts + ' 个冲突：选择 on_conflict（keep-both / overwrite / skip）后再导入' : '没有冲突，可以直接导入'] : txn ? ['可以用 editor_undo(txn="' + txn + '") 撤销整个导入'] : [], { txn });
      }
      case 'presets': return ok(await c.call('asset.presets'));
      case 'validate': {
        const r = await c.call('asset.validate', { recheck: a.recheck === true }, 300000);
        return ok(r, r.summary.fail ? ['有 ' + r.summary.fail + ' 个资产 fail：构建时会报错，按每项的 fix 修正'] : []);
      }
    }
  }));
}