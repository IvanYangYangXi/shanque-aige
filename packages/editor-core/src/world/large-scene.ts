// 大场景（分块）读写：docs/03 第 4.3 节。内存里合并成一个 SceneDoc（编辑、撤销、查询都和普通场景一样），
// 写盘时按 entityChunks 的规则拆回 scene.json（常驻实体）和 chunks/x_z.json，只写内容变化了的文件。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { canonicalEntity, roadOwner, CHUNK_FORMAT, entityChunks, fillSceneDefaults, parseChunkKey, parseScene, serializeScene, toFileText, worldSettingsOf, FormatError, type EntityData, type SceneDoc } from '@aige/core';
import { atomicWrite, readTextIfExists, sha1 } from '../fsutil';

/** scenes/<名字>/scene.json 是大场景 */
export function isLargeScenePath(rel: string): boolean {
  return /^scenes\/(.+\/)?[^/]+\/scene\.json$/.test(rel);
}

export function largeSceneDir(rel: string): string {
  return rel.slice(0, -'/scene.json'.length);
}

/** 文件路径 → 上次写入（或读到）的内容哈希 */
export type LargeFiles = Map<string, string>;

export async function loadLargeScene(root: string, rel: string): Promise<{ doc: SceneDoc; files: LargeFiles; text: string } | null> {
  const text = await readTextIfExists(path.join(root, rel));
  if (text === null) return null;
  const doc = parseScene(text);
  const files: LargeFiles = new Map([[rel, sha1(text)]]);
  const dir = largeSceneDir(rel);
  let names: string[] = [];
  try { names = (await fs.readdir(path.join(root, dir, 'chunks'))).filter((n) => n.endsWith('.json')).sort(); } catch { /* 还没有区块文件 */ }
  const seen = new Set(doc.entities.map((e) => e.id));
  for (const n of names) {
    const crel = dir + '/chunks/' + n;
    const ctext = await fs.readFile(path.join(root, crel), 'utf8');
    files.set(crel, sha1(ctext));
    let raw: { format?: string; entities?: EntityData[] };
    try { raw = JSON.parse(ctext); } catch (e) { throw new FormatError(crel + ' 不是合法 JSON：' + (e as Error).message); }
    if (raw.format !== CHUNK_FORMAT || !Array.isArray(raw.entities)) throw new FormatError(crel + ' 格式错误', [{ path: 'format', reason: '必须是 ' + CHUNK_FORMAT + '，并带 entities 数组' }]);
    for (const e of raw.entities) {
      if (!e?.id || seen.has(e.id)) continue;
      seen.add(e.id);
      e.name ??= '';
      e.parent ??= null;
      doc.entities.push(e);
    }
  }
  fillSceneDefaults(doc);
  // 旧工程删路后可能仍勾选显示，但之前不会参与合成。迁移时保持原地貌。
  const layers=worldSettingsOf(doc)?.heightLayers;
  if(layers?.length){
    const active=new Set(doc.entities.filter(roadOwner).map(e=>e.id));
    for(const layer of layers) if(layer.owner && !layer.detached && !active.has(layer.owner)){
      layer.detached=true;
      layer.visible=false;
    }
  }
  return { doc, files, text };
}

/** 拆分成要写的文件：路径 → 文本 */
export function splitLargeScene(rel: string, doc: SceneDoc): Map<string, string> {
  const s = worldSettingsOf(doc);
  const dir = largeSceneDir(rel);
  const chunkOf = s ? entityChunks(s, doc.entities) : new Map<string, string | null>();
  const persistent: EntityData[] = [];
  const chunks = new Map<string, EntityData[]>();
  for (const e of doc.entities) {
    const k = chunkOf.get(e.id) ?? null;
    if (!k) persistent.push(e);
    else (chunks.get(k) ?? chunks.set(k, []).get(k)!).push(e);
  }
  const out = new Map<string, string>();
  out.set(rel, serializeScene({ ...doc, entities: persistent }));
  for (const [k, list] of [...chunks].sort((a, b) => a[0].localeCompare(b[0]))) {
    out.set(dir + '/chunks/' + k + '.json', toFileText({ format: CHUNK_FORMAT, chunk: parseChunkKey(k), entities: list.map(canonicalEntity) }));
  }
  return out;
}

/** 写盘：只写变化了的文件，删除不再有实体的区块文件。files 会被更新（先更新哈希再写，避免文件监听把自己的写入当成外部修改） */
export async function writeLargeScene(root: string, rel: string, doc: SceneDoc, files: LargeFiles): Promise<{ written: string[]; removed: string[] }> {
  const next = splitLargeScene(rel, doc);
  const written: string[] = [];
  const removed: string[] = [];
  for (const [f, text] of next) {
    const h = sha1(text);
    if (files.get(f) === h) continue;
    files.set(f, h);
    await atomicWrite(path.join(root, f), text);
    written.push(f);
  }
  for (const f of [...files.keys()]) {
    if (next.has(f) || !f.includes('/chunks/')) continue;
    files.delete(f);
    await fs.rm(path.join(root, f), { force: true });
    removed.push(f);
  }
  return { written, removed };
}

/** rel 是否属于某个已加载大场景的实体文件（scene.json 或 chunks/*.json），返回大场景路径 */
export function largeOwnerOf(rel: string, loaded: Iterable<string>): string | null {
  for (const key of loaded) {
    if (!isLargeScenePath(key)) continue;
    const dir = largeSceneDir(key);
    if (rel === key || (rel.startsWith(dir + '/chunks/') && rel.endsWith('.json'))) return key;
  }
  return null;
}