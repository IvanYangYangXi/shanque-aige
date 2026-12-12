// 资源包 .aigepack（docs/06 第 6 节）：zip（资产文件、.meta、依赖清单 aigepack.json）。导入时冲突可以保留两份、覆盖或跳过。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { materialTextureRefs, newId, normalizeMaterial, ENGINE_VERSION, type AssetType } from '@aige/core';
import type { AssetRecord } from '../assets';
import { CoreError } from '../errors';
import type { FsOp } from '../history';
import type { ProjectService } from '../project';
import type { TxnSource } from '../history';

export const PACK_FORMAT = 'aige.pack/1';

export interface PackManifest {
  format: typeof PACK_FORMAT;
  createdAt: string;
  engineVersion: string;
  /** 用户选中的资产（其余是依赖） */
  roots: string[];
  assets: { guid: string; type: AssetType; path: string; deps: string[] }[];
  /** 包里的全部文件（相对项目根目录） */
  files: string[];
}

/** 资产的直接依赖：材质 → 贴图；模型 → 资源默认材质 */
async function depsOf(p: ProjectService, r: AssetRecord): Promise<string[]> {
  if (r.type === 'material') { try { const { doc } = await p.assets.readMaterial(r.guid); return materialTextureRefs(doc); } catch { return []; } }
  if (r.type === 'model') return Object.values(r.meta.materials ?? {});
  return [];
}

/** 资产附带的非资产文件：模型在自己的文件夹里时带上整个文件夹（外部贴图、.bin、.mtl） */
async function companions(p: ProjectService, r: AssetRecord): Promise<string[]> {
  if (r.type !== 'model') return [];
  const dir = path.posix.dirname(r.path);
  const others = [...p.assets.index.values()].filter((x) => x.type === 'model' && x.guid !== r.guid && path.posix.dirname(x.path) === dir);
  if (others.length || dir.split('/').length < 3) {
    if (!r.path.toLowerCase().endsWith('.gltf')) return [];
    // gltf 带外部 buffer 和图片
    try {
      const j = JSON.parse((await p.assets.readText(r.path)) ?? '{}') as { buffers?: { uri?: string }[]; images?: { uri?: string }[] };
      return [...(j.buffers ?? []), ...(j.images ?? [])].map((x) => x.uri).filter((u): u is string => !!u && !u.startsWith('data:')).map((u) => path.posix.join(dir, decodeURIComponent(u)));
    } catch { return []; }
  }
  const out: string[] = [];
  const walk = async (rel: string) => {
    for (const it of await fs.readdir(path.join(p.root, rel), { withFileTypes: true })) {
      const c = rel + '/' + it.name;
      if (it.isDirectory()) await walk(c); else out.push(c);
    }
  };
  await walk(dir);
  return out;
}

/** 选中项（GUID、资产路径或文件夹）展开成资产记录，并补齐依赖 */
export async function collectPack(p: ProjectService, items: string[], withDeps = true): Promise<{ roots: AssetRecord[]; all: AssetRecord[]; files: string[]; manifest: PackManifest }> {
  const roots: AssetRecord[] = [];
  for (const it of items) {
    const rec = p.assets.index.get(it) ?? [...p.assets.index.values()].find((x) => x.path === it);
    if (rec) { roots.push(rec); continue; }
    const { path: rel, dir } = await p.resolveItem(it);
    if (dir) roots.push(...p.assets.assetsUnder(rel));
  }
  if (!roots.length) throw new CoreError('VALIDATION_FAILED', '没有可以导出的资产', [], ['items 填资产 GUID、资产路径或文件夹路径']);
  const all = new Map<string, AssetRecord>();
  const deps = new Map<string, string[]>();
  const stack = [...roots];
  while (stack.length) {
    const r = stack.pop()!;
    if (all.has(r.guid)) continue;
    all.set(r.guid, r);
    const d = (await depsOf(p, r)).filter((g) => p.assets.index.has(g));
    deps.set(r.guid, d);
    if (withDeps) for (const g of d) stack.push(p.assets.index.get(g)!);
  }
  const files = new Set<string>();
  for (const r of all.values()) {
    files.add(r.path);
    files.add(r.path + '.meta');
    for (const c of await companions(p, r)) files.add(c);
  }
  const manifest: PackManifest = {
    format: PACK_FORMAT, createdAt: new Date().toISOString(), engineVersion: ENGINE_VERSION, roots: roots.map((r) => r.guid),
    assets: [...all.values()].map((r) => ({ guid: r.guid, type: r.type, path: r.path, deps: deps.get(r.guid) ?? [] })),
    files: [...files].sort(),
  };
  return { roots, all: [...all.values()], files: manifest.files, manifest };
}

export async function exportPack(p: ProjectService, items: string[], outFile: string, withDeps = true): Promise<{ file: string; manifest: PackManifest; bytes: number }> {
  const { manifest } = await collectPack(p, items, withDeps);
  const entries: Record<string, Uint8Array> = { 'aigepack.json': strToU8(JSON.stringify(manifest, null, 2)) };
  for (const f of manifest.files) {
    try { entries[f] = new Uint8Array(await fs.readFile(path.join(p.root, f))); } catch { /* 缺失的附带文件跳过 */ }
  }
  const zip = zipSync(entries, { level: 6 });
  await fs.mkdir(path.dirname(outFile), { recursive: true });
  await fs.writeFile(outFile, zip);
  return { file: outFile, manifest, bytes: zip.length };
}

export type ConflictMode = 'keep-both' | 'overwrite' | 'skip';

export interface PackImportPlan {
  assets: { guid: string; path: string; type: string; conflict: null | 'guid' | 'path'; action: 'add' | 'keep-both' | 'overwrite' | 'skip'; newGuid?: string; to: string; replaces?: string }[];
  files: number;
}

/** 导入资源包：先算计划（dry_run 只返回计划），再作为一个可撤销的文件事务执行 */
export async function importPack(p: ProjectService, file: string, mode: ConflictMode, o: { dryRun?: boolean; confirm?: boolean; source: TxnSource }): Promise<{ txn: string | null; plan: PackImportPlan; imported: string[] }> {
  let zip: Record<string, Uint8Array>;
  try { zip = unzipSync(new Uint8Array(await fs.readFile(file))); } catch (e) { throw new CoreError('VALIDATION_FAILED', '不是有效的 .aigepack：' + (e as Error).message); }
  if (!zip['aigepack.json']) throw new CoreError('VALIDATION_FAILED', '不是有效的 .aigepack：缺少 aigepack.json');
  const manifest = JSON.parse(strFromU8(zip['aigepack.json'])) as PackManifest;
  if (manifest.format !== PACK_FORMAT) throw new CoreError('VALIDATION_FAILED', '资源包格式不支持：' + manifest.format);
  for (const f of Object.keys(zip)) {
    if (f === 'aigepack.json' || f.endsWith('/')) continue;
    p.assets.checkPath(f, '包内文件路径'); // 只能在 assets/、materials/ 下，不能有 ..
  }
  const plan: PackImportPlan = { assets: [], files: Object.keys(zip).length - 1 };
  const remap = new Map<string, string>();
  const taken = new Set<string>();
  const freePath = async (rel: string) => {
    let cand = await p.assets.freePath(rel);
    for (let i = 2; taken.has(cand); i++) cand = await p.assets.freePath(rel.replace(/(\.material\.json|\.[^./]+)$/, '_' + i + '$1'));
    taken.add(cand);
    return cand;
  };
  for (const a of manifest.assets) {
    const byGuid = p.assets.index.get(a.guid);
    const pathTaken = await p.assets.pathExists(a.path);
    const conflict = byGuid ? 'guid' as const : pathTaken ? 'path' as const : null;
    let action: PackImportPlan['assets'][number]['action'] = conflict ? mode : 'add';
    let to = a.path;
    let newGuid: string | undefined;
    if (action === 'keep-both') { newGuid = newId('a'); remap.set(a.guid, newGuid); to = pathTaken || byGuid?.path === a.path ? await freePath(a.path) : a.path; }
    plan.assets.push({ guid: a.guid, path: a.path, type: a.type, conflict, action, newGuid, to, replaces: action === 'overwrite' ? byGuid?.path ?? a.path : undefined });
    taken.add(to);
  }
  if (o.dryRun) return { txn: null, plan, imported: [] };
  const conflicts = plan.assets.filter((x) => x.conflict);
  if (conflicts.length && mode === 'overwrite' && !o.confirm) {
    throw new CoreError('CONFIRM_REQUIRED', '覆盖 ' + conflicts.length + ' 个已有资产需要确认', conflicts.map((c) => ({ path: c.replaces ?? c.path, reason: '会被包里的版本覆盖（原文件进回收站，可撤销）' })), ['先用 dry_run=true 查看计划，告诉用户后带 confirm=true 重试']);
  }
  // 解到临时目录（GUID 改写在这里做），再用一个文件事务移进项目：撤销时整批移回
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const tmp = '.aige/tmp/pack-' + stamp;
  const byPath = new Map(plan.assets.map((x) => [x.path, x]));
  const rewrite = (text: string) => { let s = text; for (const [from, to] of remap) s = s.split(from).join(to); return s; };
  const ops: FsOp[] = [];
  const placed = new Set<string>();
  const skipFiles = new Set<string>();
  for (const x of plan.assets) if (x.action === 'skip') { skipFiles.add(x.path); skipFiles.add(x.path + '.meta'); }
  for (const x of plan.assets) if (x.action === 'overwrite') {
    const old = x.replaces!;
    if (await p.assets.pathExists(old)) ops.push({ kind: 'move', from: old, to: '.aige/trash/' + stamp + '/' + old });
    if (old !== x.path && (await p.assets.pathExists(x.path))) ops.push({ kind: 'move', from: x.path, to: '.aige/trash/' + stamp + '/' + x.path });
  }
  for (const [f, bytes] of Object.entries(zip)) {
    if (f === 'aigepack.json' || f.endsWith('/') || skipFiles.has(f)) continue;
    const isMetaFile = f.endsWith('.meta');
    const assetPath = isMetaFile ? f.slice(0, -5) : f;
    const a = byPath.get(assetPath);
    const dest = a ? (isMetaFile ? a.to + '.meta' : a.to) : f;
    let data = bytes;
    if (remap.size && (isMetaFile || f.endsWith('.json'))) data = strToU8(rewrite(strFromU8(bytes)));
    const abs = path.join(p.root, tmp, dest);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, data);
    if (!a && !isMetaFile && (await p.assets.pathExists(dest))) continue; // 附带文件已经存在：保留项目里的
    if (isMetaFile) continue; // .meta 跟着资产文件一起移动
    ops.push({ kind: 'move', from: tmp + '/' + dest, to: dest });
    placed.add(dest);
  }
  if (!ops.length) return { txn: null, plan, imported: [] };
  const label = '导入资源包 ' + path.basename(file) + '（' + plan.assets.filter((x) => x.action !== 'skip').length + ' 个资产）';
  const txn = await p.fsTxn(label, o.source, ops);
  await fs.rm(path.join(p.root, tmp), { recursive: true, force: true }).catch(() => {});
  const imported = plan.assets.filter((x) => x.action !== 'skip').map((x) => x.newGuid ?? x.guid);
  return { txn, plan, imported };
}

/** 材质文本里引用的贴图（打包和引用查询共用） */
export function materialRefsFromText(text: string): string[] {
  try { return materialTextureRefs(normalizeMaterial(JSON.parse(text)).doc); } catch { return []; }
}
