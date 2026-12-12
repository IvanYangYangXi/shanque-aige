// 资产管线的 Core RPC（docs/06）：搜索筛选、引用、未使用资产、预设与重新导入、标签、导出、资源包、规范检查。
// server.ts 里合并进方法表（同名方法覆盖旧实现：asset.list、asset.import）。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { materialTextureRefs, toFileText, type AssetMeta, type AssetType } from '@aige/core';
import type { AssetRecord } from '../assets';
import { CoreError } from '../errors';
import type { FileChange, TxnSource } from '../history';
import type { ProjectService } from '../project';
import { CACHE_DIR } from '../pipeline/key';
import { exportPack, importPack, type ConflictMode } from '../pipeline/pack';
import { validateAssets } from '../pipeline/pipeline';

type Params = Record<string, unknown>;
type Caller = { role: string };
type Method = (params: Params, c: Caller) => Promise<unknown>;

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : []);
const who = (c: Caller): TxnSource => (c.role === 'mcp' ? 'ai' : 'user');
const IGNORED_DIRS = new Set(['.aige', 'node_modules', 'build', '.git', 'dist']);

/** 项目里所有可能引用资产的文本（场景用内存里的最新版本；配表、预制体、脚本、材质、其他 meta 的默认材质） */
async function referenceCorpus(p: ProjectService): Promise<{ file: string; text: string }[]> {
  const out: { file: string; text: string }[] = [];
  const scenes = new Set(await p.listScenes());
  for (const s of scenes) { const st = await p.getScene(s).catch(() => null); if (st) out.push({ file: s, text: JSON.stringify(st.doc) }); }
  const walk = async (rel: string) => {
    let items: import('node:fs').Dirent[];
    try { items = await fs.readdir(path.join(p.root, rel), { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const r = rel ? rel + '/' + it.name : it.name;
      if (it.isDirectory()) { if (!IGNORED_DIRS.has(it.name) && r !== 'assets/_inbox') await walk(r); continue; }
      if (scenes.has(r) || r.endsWith('.meta')) continue;
      if (!/\.(json|ts|js|mjs|tsx)$/i.test(it.name)) continue;
      const text = await fs.readFile(path.join(p.root, r), 'utf8').catch(() => '');
      if (text.includes('a_')) out.push({ file: r, text });
    }
  };
  await walk('');
  // 模型 meta 的资源默认材质
  for (const r of p.assets.index.values()) if (r.meta.materials && Object.keys(r.meta.materials).length) out.push({ file: r.path + '.meta', text: JSON.stringify(r.meta.materials) });
  return out;
}

/** 没有被任何场景、配表、预制体、脚本、材质或模型默认材质引用的资产 */
export async function unusedAssets(p: ProjectService, types?: AssetType[]): Promise<AssetRecord[]> {
  const corpus = await referenceCorpus(p);
  return [...p.assets.index.values()]
    .filter((r) => (!types?.length || types.includes(r.type)) && !corpus.some((c) => c.file !== r.path && c.text.includes(r.guid)))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** 资产引用了谁：材质 → 贴图，模型 → 资源默认材质 */
async function usesOf(p: ProjectService, r: AssetRecord): Promise<{ guid: string; path: string; type: string; via: string }[]> {
  const out: { guid: string; path: string; type: string; via: string }[] = [];
  const push = (g: string, via: string) => { const x = p.assets.index.get(g); out.push({ guid: g, path: x?.path ?? '（缺失）', type: x?.type ?? 'missing', via }); };
  if (r.type === 'material') { try { const { doc } = await p.assets.readMaterial(r.guid); for (const [slot, g] of Object.entries(doc.textures)) if (g) push(g, 'textures.' + slot); } catch { /* 坏材质 */ } }
  if (r.type === 'model') for (const [slot, g] of Object.entries(r.meta.materials ?? {})) push(g, 'materials.' + slot);
  return out;
}

export interface AssetQuery {
  type?: AssetType; query?: string; dir?: string; limit?: number; cursor?: string;
  /** 检查状态：pass / warn / fail / unchecked（可以多选） */
  status?: string[]; tag?: string; sourceKind?: string; preset?: string; unused?: boolean;
}

/** 搜索：名称、路径、标签、生成提示词、原文件名、预设（全文，不区分大小写），加各种筛选 */
export async function searchAssets(p: ProjectService, q: AssetQuery): Promise<{ total: number; items: AssetRecord[]; nextCursor: string | null }> {
  const kw = q.query?.toLowerCase().trim();
  const dir = q.dir?.replace(/\/+$/, '');
  const unused = q.unused ? new Set((await unusedAssets(p)).map((r) => r.guid)) : null;
  const all = [...p.assets.index.values()].filter((r) => {
    if (dir && !r.path.startsWith(dir + '/')) return false;
    if (q.type && r.type !== q.type) return false;
    if (q.status?.length && !q.status.includes(r.meta.validation?.status ?? 'unchecked')) return false;
    if (q.tag && !r.meta.tags.includes(q.tag)) return false;
    if (q.sourceKind && r.meta.source.kind !== q.sourceKind) return false;
    if (q.preset && (r.meta.preset ?? '') !== (q.preset === 'none' ? '' : q.preset)) return false;
    if (unused && !unused.has(r.guid)) return false;
    if (kw) {
      const hay = [r.path, r.meta.tags.join(' '), r.meta.source.prompt ?? '', r.meta.source.originalName ?? '', r.meta.source.tool ?? '', r.meta.preset ?? ''].join('\n').toLowerCase();
      if (!kw.split(/\s+/).every((w) => hay.includes(w))) return false;
    }
    return true;
  }).sort((a, b) => a.path.localeCompare(b.path));
  const limit = Math.min(Math.max(q.limit ?? 200, 1), 1000);
  const offset = q.cursor ? parseInt(q.cursor, 10) || 0 : 0;
  return { total: all.length, items: all.slice(offset, offset + limit), nextCursor: offset + limit < all.length ? String(offset + limit) : null };
}

async function resolveAssets(p: ProjectService, items: string[]): Promise<AssetRecord[]> {
  const out = new Map<string, AssetRecord>();
  for (const it of items) {
    const rec = p.assets.index.get(it) ?? [...p.assets.index.values()].find((x) => x.path === it);
    if (rec) { out.set(rec.guid, rec); continue; }
    const r = await p.resolveItem(it);
    if (r.dir) for (const x of p.assets.assetsUnder(r.path)) out.set(x.guid, x);
  }
  if (!out.size) throw new CoreError('NOT_FOUND', '没有找到资产：' + items.join('、'), [], ['用 asset_search 查找资产']);
  return [...out.values()];
}

/** 批量改 meta，作为一个可撤销事务 */
async function metaTxn(p: ProjectService, recs: AssetRecord[], label: string, source: TxnSource, fn: (m: AssetMeta, r: AssetRecord) => void): Promise<string | null> {
  const files: FileChange[] = [];
  for (const r of recs) {
    const rel = r.path + '.meta';
    const before = await p.assets.readText(rel);
    const m = JSON.parse(JSON.stringify(r.meta)) as AssetMeta;
    fn(m, r);
    const after = toFileText(m);
    if (after !== before) files.push({ path: rel, before, after });
  }
  return files.length ? p.fileTxn(label, source, files) : null;
}

export function assetPipelineMethods(p: ProjectService): Record<string, Method> {
  return {
    'asset.list': async (params) => searchAssets(p, {
      type: str(params.type) as AssetType | undefined, query: str(params.query), dir: str(params.dir), limit: Number(params.limit) || undefined, cursor: str(params.cursor),
      status: strList(params.status), tag: str(params.tag), sourceKind: str(params.sourceKind), preset: str(params.preset), unused: params.unused === true,
    }),
    'asset.import': async (params) => {
      const files = Array.isArray(params.paths) ? params.paths.map(String) : [];
      if (!files.length) throw new CoreError('VALIDATION_FAILED', 'paths 不能为空');
      const r = await p.assets.importLocal(files, (params.source as Record<string, string>) ?? undefined, str(params.dir), str(params.preset));
      return { imported: r.imported, skipped: r.skipped, ...(r.extImported.length ? { extImported: r.extImported } : {}), warnings: p.assets.warnings.splice(0) };
    },
    'asset.refs': async (params) => {
      const rec = p.assets.get(String(params.guid ?? params.path ?? ''));
      return { guid: rec.guid, usedBy: await p.referencesOf(rec.guid), usedByMaterials: rec.type === 'texture' ? await p.materialsUsing(rec.guid) : [], uses: await usesOf(p, rec) };
    },
    'asset.unused': async (params) => {
      const items = await unusedAssets(p, strList(params.types) as AssetType[]);
      return { total: items.length, items };
    },
    'asset.presets': async () => {
      const cfg = await p.assets.pipeline.config();
      return { presets: cfg.presets, rules: cfg.rules, problems: cfg.problems, files: ['assets/presets.json', 'assets/rules.json'] };
    },
    'asset.pipeline': async () => p.assets.pipeline.status(),
    'asset.validate': async (params) => validateAssets(p.assets, { recheck: params.recheck === true, status: strList(params.status) as never }),
    'asset.waitIdle': async () => { await p.assets.pipeline.whenIdle(); return p.assets.pipeline.status(); },
    /** 改预设并重新导入（导入设置恢复成预设默认值，重新检查、重新生成产物）。改预设需要 confirm */
    'asset.reimport': async (params, c) => {
      const recs = await resolveAssets(p, strList(params.items));
      const preset = params.preset === undefined ? undefined : params.preset === null || params.preset === '' || params.preset === 'none' ? null : String(params.preset);
      const cfg = await p.assets.pipeline.config();
      if (preset && !cfg.presets[preset]) throw new CoreError('VALIDATION_FAILED', '未知的导入预设：' + preset, [], ['可用：' + Object.keys(cfg.presets).join('、')]);
      const bad = preset ? recs.filter((r) => !cfg.presets[preset]!.types.includes(r.type)) : [];
      if (bad.length) throw new CoreError('VALIDATION_FAILED', '预设 ' + preset + ' 只适用于 ' + cfg.presets[preset!]!.types.join('/'), bad.map((r) => ({ path: r.path, reason: '类型是 ' + r.type })));
      const plan = recs.map((r) => ({ guid: r.guid, path: r.path, from: r.meta.preset ?? null, to: preset === undefined ? r.meta.preset ?? null : preset }));
      if (params.dryRun === true) return { dryRun: true, txn: null, items: plan };
      let txn: string | null = null;
      if (preset !== undefined) {
        if (params.confirm !== true) throw new CoreError('CONFIRM_REQUIRED', '改预设会把 ' + recs.length + ' 个资产的导入设置恢复成预设默认值，需要确认', plan.map((x) => ({ path: x.path, reason: (x.from ?? '无预设') + ' → ' + (x.to ?? '无预设') })), ['先 dry_run 查看，告诉用户后带 confirm=true 重试；可以撤销']);
        txn = await metaTxn(p, recs, '改预设并重新导入：' + (preset ?? '无预设'), who(c), (m, r) => {
          const keepScale = m.import?.scale;
          if (preset) { m.preset = preset; m.import = { ...(r.type === 'model' ? { scale: keepScale ?? 1, pivot: 'bottom-center' as const } : {}), ...JSON.parse(JSON.stringify(cfg.presets[preset]!.import ?? {})) }; }
          else { delete m.preset; if (r.type === 'model') m.import = { scale: keepScale ?? 1, pivot: 'bottom-center' }; else delete m.import; }
        });
      }
      for (const r of recs) p.assets.pipeline.enqueue(r.guid, true);
      if (params.wait === true) await p.assets.pipeline.whenIdle();
      return { dryRun: false, txn, items: plan.map((x) => ({ ...x, validation: p.assets.index.get(x.guid)?.meta.validation?.status ?? null })) };
    },
    /** 打标签：add / remove / set（批量，可撤销） */
    'asset.tag': async (params, c) => {
      const recs = await resolveAssets(p, strList(params.items));
      const add = strList(params.add), remove = strList(params.remove);
      const set = params.set === undefined ? null : strList(params.set);
      const txn = await metaTxn(p, recs, '标签：' + [...add.map((x) => '+' + x), ...remove.map((x) => '-' + x), ...(set ? ['=' + set.join(',')] : [])].join(' '), who(c), (m) => {
        let tags = set ?? m.tags;
        tags = [...new Set([...tags, ...add])].filter((t) => !remove.includes(t));
        m.tags = tags;
      });
      return { txn, items: recs.map((r) => ({ guid: r.guid, path: r.path, tags: p.assets.index.get(r.guid)?.meta.tags ?? [] })) };
    },
    /** 导出单个（或几个）资产：模型导出处理后的 glb（没有产物时导出源文件），贴图导出原图 + KTX2 */
    'asset.export': async (params) => {
      const recs = await resolveAssets(p, strList(params.items));
      const to = path.resolve(p.root, str(params.to) ?? 'build/exports');
      await fs.mkdir(to, { recursive: true });
      const files: string[] = [];
      const processed = params.processed !== false;
      for (const r of recs) {
        const base = path.posix.basename(r.path).replace(/(\.material\.json|\.[^.]+)$/, '');
        if (processed && r.type === 'model' && r.artifacts?.glb) {
          const dst = path.join(to, base + '.glb');
          await fs.copyFile(path.join(p.root, CACHE_DIR, r.artifacts.glb), dst); files.push(dst);
        } else {
          const dst = path.join(to, path.posix.basename(r.path));
          await fs.copyFile(path.join(p.root, r.path), dst); files.push(dst);
        }
        if (processed && r.type === 'texture' && r.artifacts?.ktx2?.length) {
          const k = [...r.artifacts.ktx2].sort((a, b) => b.size - a.size)[0]!;
          const dst = path.join(to, base + '.ktx2');
          await fs.copyFile(path.join(p.root, CACHE_DIR, k.url), dst); files.push(dst);
        }
      }
      return { dir: to, files };
    },
    'asset.packExport': async (params) => {
      const items = strList(params.items);
      const name = (str(params.name) ?? path.posix.basename(items[0] ?? 'pack').replace(/\.[^.]+$/, '')).replace(/[\\/:*?"<>|]+/g, '_');
      const out = str(params.to) ? path.resolve(p.root, str(params.to)!) : path.join(p.root, 'build', 'packs', name + '.aigepack');
      const file = out.toLowerCase().endsWith('.aigepack') ? out : path.join(out, name + '.aigepack');
      const r = await exportPack(p, items, file, params.deps !== false);
      return { file: r.file, bytes: r.bytes, assets: r.manifest.assets.map((a) => ({ guid: a.guid, path: a.path, type: a.type, root: r.manifest.roots.includes(a.guid) })), files: r.manifest.files.length };
    },
    'asset.packImport': async (params, c) => {
      const file = str(params.file);
      if (!file) throw new CoreError('VALIDATION_FAILED', 'file 必须是 .aigepack 文件的路径');
      const mode = (['keep-both', 'overwrite', 'skip'].includes(String(params.onConflict)) ? params.onConflict : 'keep-both') as ConflictMode;
      const r = await importPack(p, path.resolve(p.root, file), mode, { dryRun: params.dryRun === true, confirm: params.confirm === true, source: who(c) });
      return { txn: r.txn, dryRun: params.dryRun === true, onConflict: mode, plan: r.plan, imported: r.imported };
    },
  };
}

export { materialTextureRefs };