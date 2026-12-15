// 资产库（docs/06）：每个资产文件旁边一个 .meta（GUID 不变），场景只用 GUID 引用。
// 入库方式：放进 assets/_inbox/（自动），或者编辑器拖放上传、MCP asset_import（立即处理）。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  ASSET_TYPE_DIR, assetTypeOf, parseTileset, DEFAULT_MODEL_IMPORT, META_FORMAT, newId, normalizeMaterial, toFileText,
  type AssetArtifacts, type AssetMeta, type AssetType, type MaterialDoc,
} from '@aige/core';
import { AssetPipeline } from './pipeline/pipeline';
import { artifactKey, CACHE_DIR } from './pipeline/key';
import { inferPreset } from './pipeline/presets';
import { CoreError } from './errors';
import { atomicWrite, readTextIfExists, resolveInside, sha1, toPosix } from './fsutil';

export interface AssetRecord {
  guid: string;
  type: AssetType;
  /** 相对项目根目录的路径 */
  path: string;
  name: string;
  size: number;
  /** 内容版本：文件变了就变，编辑器用它刷新缓存 */
  version: string;
  meta: AssetMeta;
  /** 材质的预览信息 */
  preview?: { baseColor: string; metallic: number; roughness: number };
  /** 材质文件解析或校验的问题 */
  problems?: string[];
  /** 处理后的产物（和当前源文件、导入设置匹配时才有） */
  artifacts?: AssetArtifacts;
}

export interface AssetsChanged { added: string[]; changed: string[]; removed: string[]; /** 文件夹有增删 */ dirs?: boolean; /** 这一批里新入库的资产（asset-imported 事件） */ imported?: string[] }

export interface FolderInfo { path: string; /** 直接包含的资源数 */ assets: number }

export const ASSET_ROOTS = ['assets', 'materials'];
export const INBOX = 'assets/_inbox';
/** 扩展导入器处理过的原始数据文件放这里（不是资源，不进资产索引） */
export const EXT_DATA_DIR = 'assets/data';

/** 扩展导入器的处理结果：importer 是导入器 id；error 表示处理失败（文件留在 _inbox） */
export interface ExtImportOutcome { importer: string; result?: unknown; error?: string }
export interface ExtImported { file: string; importer: string; keptAs: string; result: unknown }
const INBOX_DELAY_MS = 1500;

const isMeta = (p: string) => p.endsWith('.meta');

export class AssetService {
  readonly index = new Map<string, AssetRecord>();
  private byPath = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  private inboxTimer: NodeJS.Timeout | null = null;
  /**
   * 编辑器扩展导入器（docs/05 第 8 节 registerImporter）：processInbox 认不出类型的文件交给它。
   * 返回 null 表示没有导入器认领这个扩展名（或编辑器页面没打开）。由 handlers/editor-ext.ts 设置。
   */
  extImporter: ((rel: string) => Promise<ExtImportOutcome | null>) | null = null;
  private pending: AssetsChanged = { added: [], changed: [], removed: [] };
  private flushTimer: NodeJS.Timeout | null = null;
  warnings: string[] = [];
  /** 后台处理：规范检查、meta 补充、产物（docs/06 第 3、4 节） */
  readonly pipeline: AssetPipeline;

  /** 新导入贴图的默认导入设置（2D 项目：nearest、不压缩）；null 表示按引擎默认 */
  textureDefaults: { filter?: 'linear' | 'nearest'; compress?: 'ktx2-etc1s' | 'ktx2-uastc' | 'none' } | null = null;

  constructor(readonly root: string, private emit: (c: AssetsChanged) => void) {
    this.pipeline = new AssetPipeline(root, this);
  }

  private writeQueue: Promise<unknown> = Promise.resolve();
  /** 文件写入串行：事务写入（材质、meta、撤销重做）和流水线对 meta 的“读-改-写”互斥，
   *  避免流水线读到旧 meta、撤销写完之后又把旧值写回去 */
  writeExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.writeQueue.then(fn, fn);
    this.writeQueue = p.catch(() => {});
    return p;
  }

  /** 串行执行，避免入库和监听同时改同一个文件 */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  private notify(kind: 'added' | 'changed' | 'removed' | 'dirs' | 'imported', guid = ''): void {
    if (kind === 'dirs') this.pending.dirs = true;
    else if (kind === 'imported') (this.pending.imported ??= []).push(guid);
    else if (!this.pending[kind].includes(guid)) this.pending[kind].push(guid);
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      const c = this.pending;
      this.pending = { added: [], changed: [], removed: [] };
      this.emit(c);
    }, 30);
  }

  private abs(rel: string): string { return resolveInside(this.root, rel); }

  private async walk(rel: string): Promise<string[]> {
    const out: string[] = [];
    let items: import('node:fs').Dirent[];
    try { items = await fs.readdir(this.abs(rel), { withFileTypes: true }); } catch { return out; }
    for (const it of items) {
      const r = rel + '/' + it.name;
      if (it.isDirectory()) { if (r !== INBOX) out.push(...(await this.walk(r))); }
      else out.push(r);
    }
    return out;
  }

  async scan(): Promise<void> {
    await this.serial(async () => {
      for (const root of ASSET_ROOTS) for (const rel of await this.walk(root)) if (!isMeta(rel) && assetTypeOf(rel)) await this.refreshFile(rel, false);
    });
    await this.processInbox();
  }

  // ---------------- 记录 ----------------
  /** 读取（必要时创建）meta，更新索引。返回记录；文件不存在时移除记录。 */
  private async refreshFile(rel: string, announce = true, source?: AssetMeta['source'], init?: Partial<AssetMeta>): Promise<AssetRecord | null> {
    const type = assetTypeOf(rel);
    if (!type) return null;
    let st: import('node:fs').Stats;
    try { st = await fs.stat(this.abs(rel)); } catch { this.dropPath(rel, announce); return null; }
    if (!st.isFile()) return null;
    const metaRel = rel + '.meta';
    let meta: AssetMeta | null = null;
    const metaText = await readTextIfExists(this.abs(metaRel));
    if (metaText) { try { const m = JSON.parse(metaText) as AssetMeta; if (m.format === META_FORMAT && typeof m.guid === 'string' && /^a_/.test(m.guid)) meta = m; } catch { /* 损坏就重建 */ } }
    let rewrite = false;
    if (!meta && metaText === null && (await exists(this.abs(metaRel)))) {
      // meta 刚被移动进来（读和检查之间）：重新读取，不要生成新的 GUID
      try { const m = JSON.parse((await readTextIfExists(this.abs(metaRel))) ?? '') as AssetMeta; if (m.format === META_FORMAT && /^a_/.test(m.guid)) meta = m; } catch { /* 按损坏处理 */ }
    }
    if (!meta) {
      meta = { format: META_FORMAT, guid: newId('a'), type, tags: [], source: source ?? { kind: 'imported', originalName: path.basename(rel), at: new Date().toISOString() } };
      if (type === 'model') meta.import = { ...DEFAULT_MODEL_IMPORT };
      // 2D 项目：贴图默认 nearest 过滤、不压缩（像素风，docs/06 第 3 节）
      if (type === 'texture' && this.textureDefaults && !init?.import?.texture && !init?.preset) meta.import = { texture: { ...this.textureDefaults } };
      if (init?.preset) meta.preset = init.preset;
      if (init?.import) meta.import = { ...(meta.import ?? {}), ...init.import };
      if (init?.tags?.length) meta.tags = [...init.tags];
      rewrite = true;
    } else {
      // Repair incomplete sidecars without changing the GUID or losing custom fields.
      if (!meta.source || !['created','generated','imported'].includes(meta.source.kind) || !meta.source.at) {
        const prev=meta.source;
        meta.source={
          ...prev,
          kind: prev && ['created','generated','imported'].includes(prev.kind) ? prev.kind : 'imported',
          originalName: prev?.originalName ?? path.basename(rel),
          at: prev?.at ?? st.mtime.toISOString(),
        };
        rewrite=true;
      }
      if (!Array.isArray(meta.tags) || meta.tags.some(t=>typeof t!=='string')) {
        meta.tags=Array.isArray(meta.tags) ? meta.tags.filter(t=>typeof t==='string') : [];
        rewrite=true;
      }
      const owner = this.index.get(meta.guid);
      // 原位置的文件已经不在了：这是一次移动或重命名，保留 GUID（引用不断）
      if (owner && owner.path !== rel && !(await exists(this.abs(owner.path)))) this.byPath.delete(owner.path);
      else if (owner && owner.path !== rel) {
        // 复制了文件和 meta：给副本换一个 GUID，原文件的引用不受影响
        this.warnings.push(rel + ' 的 GUID 和 ' + owner.path + ' 重复，已为它生成新的 GUID');
        meta = { ...meta, guid: newId('a') };
        rewrite = true;
      }
      if (meta.type !== type) { meta = { ...meta, type }; rewrite = true; }
    }
    if (rewrite) await atomicWrite(this.abs(metaRel), toFileText(meta));
    const rec: AssetRecord = { guid: meta.guid, type, path: rel, name: path.basename(rel), size: st.size, version: '', meta };
    if (type === 'material') {
      const text = (await readTextIfExists(this.abs(rel))) ?? '';
      rec.version = sha1(text).slice(0, 12);
      try {
        const n = normalizeMaterial(JSON.parse(text));
        rec.preview = { baseColor: n.doc.params.baseColor, metallic: n.doc.params.metallic, roughness: n.doc.params.roughness };
        if (n.issues.length) rec.problems = n.issues.map((i) => i.path + '：' + i.reason);
      } catch (e) { rec.problems = ['不是合法 JSON：' + (e as Error).message]; }
    } else if (type === 'tileset') {
      const text = (await readTextIfExists(this.abs(rel))) ?? '';
      rec.version = sha1(text).slice(0, 12);
      const issues: { path: string; reason: string }[] = [];
      parseTileset(text, issues);
      if (issues.length) rec.problems = issues.map((i) => (i.path || '文件') + '：' + i.reason);
    } else {
      rec.version = st.size.toString(36) + '-' + Math.floor(st.mtimeMs).toString(36);
    }
    rec.version += '-' + sha1(JSON.stringify(meta)).slice(0, 6);
    // 产物：键和当前源文件、导入设置一致才用（否则是旧产物，等流水线重新生成）
    let key = '';
    if (type === 'model' || type === 'texture' || type === 'audio' || type === 'hdri') {
      key = artifactKey(st, meta);
      const artText = type === 'model' || type === 'texture' ? await readTextIfExists(this.abs(CACHE_DIR + '/' + meta.guid + '/artifacts.json')) : null;
      if (artText) { try { const art = JSON.parse(artText) as AssetArtifacts; if (art.key === key) { rec.artifacts = art; rec.version += '-' + sha1(art.at).slice(0, 4); } } catch { /* 坏文件按没有处理 */ } }
    }
    const prev = this.index.get(rec.guid);
    const oldGuid = this.byPath.get(rel);
    if (oldGuid && oldGuid !== rec.guid) this.dropPath(rel, announce);
    this.index.set(rec.guid, rec);
    this.byPath.set(rel, rec.guid);
    if (announce) {
      if (!prev) this.notify('added', rec.guid);
      else if (prev.version !== rec.version || prev.path !== rec.path) this.notify('changed', rec.guid);
    }
    if (key && this.pipeline.needsWork(rec, key)) this.pipeline.enqueue(rec.guid);
    return rec;
  }

  private dropPath(rel: string, announce: boolean): void {
    const g = this.byPath.get(rel);
    if (!g) return;
    this.byPath.delete(rel);
    if (this.index.get(g)?.path === rel) { this.index.delete(g); if (announce) this.notify('removed', g); }
  }

  /** 文件监听：只处理 assets/ 和 materials/ 下的变化 */
  onFsChange(rel: string): void {
    if (rel === INBOX || rel.startsWith(INBOX + '/')) {
      const first = rel.slice(INBOX.length + 1).split('/')[0] ?? '';
      if (first.startsWith('.')) return; // 上传中的临时目录，由上传方显式处理
      if (this.inboxTimer) clearTimeout(this.inboxTimer);
      this.inboxTimer = setTimeout(() => { this.inboxTimer = null; void this.processInbox(); }, INBOX_DELAY_MS);
      return;
    }
    void this.serial(async () => {
      const file = isMeta(rel) ? rel.slice(0, -'.meta'.length) : rel;
      if (assetTypeOf(file)) { await this.refreshFile(file); return; }
      this.notify('dirs');
      // 可能是目录被删除或移动：重新核对这个目录下的记录
      for (const p of [...this.byPath.keys()]) if (p.startsWith(rel + '/')) await this.refreshFile(p);
      for (const f of await this.walk(rel)) if (!isMeta(f) && assetTypeOf(f) && !this.byPath.has(f)) await this.refreshFile(f);
    });
  }

  // ---------------- 入库 ----------------
  private async uniquePath(rel: string): Promise<string> {
    const ext = rel.toLowerCase().endsWith('.material.json') ? '.material.json' : path.posix.extname(rel);
    const base = rel.slice(0, rel.length - ext.length);
    for (let i = 0; ; i++) {
      const cand = i === 0 ? rel : base + '_' + i + ext;
      try { await fs.access(this.abs(cand)); } catch { return cand; }
    }
  }

  private async move(fromRel: string, toRel: string): Promise<void> {
    await this.movePathRaw(fromRel, toRel);
  }

  /**
   * 移动文件（连同 .meta）或整个目录；目标的父目录不存在时自动创建。路径可以在 .aige/trash 下（删除和撤销删除用）。
   * 和文件监听的处理串行执行，并且先移 .meta 再移资源文件：否则监听可能在两步之间看到“没有 meta 的资源”，
   * 当成新文件生成新的 GUID 并覆盖原来的 meta，导致引用失效。
   */
  movePath(fromRel: string, toRel: string): Promise<void> {
    return this.serial(() => this.movePathRaw(fromRel, toRel));
  }

  private async movePathRaw(fromRel: string, toRel: string): Promise<void> {
    const from = resolveInside(this.root, fromRel), to = resolveInside(this.root, toRel);
    await fs.mkdir(path.dirname(to), { recursive: true });
    const isFile = (await fs.stat(from)).isFile();
    if (isFile && (await exists(from + '.meta'))) await renameRetry(from + '.meta', to + '.meta');
    await renameRetry(from, to);
  }

  /** 重新核对整个资源库：识别移动（GUID 不变）、新增、删除 */
  resync(): Promise<void> {
    return this.serial(async () => {
      for (const root of ASSET_ROOTS) for (const f of await this.walk(root)) if (!isMeta(f) && assetTypeOf(f)) await this.refreshFile(f);
      for (const p of [...this.byPath.keys()]) if (!(await exists(this.abs(p)))) this.dropPath(p, true);
      this.notify('dirs');
    });
  }

  // ---------------- 文件夹 ----------------
  /** 资源目录（assets/、materials/ 及其子目录，不含 _inbox），带直接包含的资源数 */
  async folders(): Promise<FolderInfo[]> {
    const out: FolderInfo[] = [];
    const walkDirs = async (rel: string) => {
      out.push({ path: rel, assets: 0 });
      let items: import('node:fs').Dirent[] = [];
      try { items = await fs.readdir(this.abs(rel), { withFileTypes: true }); } catch { /* 根目录还不存在 */ }
      for (const it of items) if (it.isDirectory() && !it.name.startsWith('.')) { const r = rel + '/' + it.name; if (r !== INBOX) await walkDirs(r); }
    };
    for (const root of ASSET_ROOTS) await walkDirs(root);
    const byDir = new Map(out.map((f) => [f.path, f] as const));
    for (const r of this.index.values()) { const f = byDir.get(path.posix.dirname(r.path)); if (f) f.assets++; }
    return out.sort((x, y) => x.path.localeCompare(y.path));
  }

  /** 校验资源目录或资源路径：必须在 assets/ 或 materials/ 下，不能是 _inbox，不能含 .. */
  checkPath(rel: string, what = '路径'): string {
    const p = toPosix(String(rel ?? '')).replace(/\/+$/, '').replace(/^\.\//, '');
    const seg = p.split('/');
    if (!p || seg.some((s) => s === '' || s === '.' || s === '..')) throw new CoreError('VALIDATION_FAILED', what + '无效：' + rel);
    if (!ASSET_ROOTS.includes(seg[0]!)) throw new CoreError('VALIDATION_FAILED', what + '必须在 assets/ 或 materials/ 下：' + rel);
    if (p === INBOX || p.startsWith(INBOX + '/')) throw new CoreError('VALIDATION_FAILED', '不能操作 ' + INBOX + '（投放区）');
    return p;
  }

  async isDir(rel: string): Promise<boolean> {
    try { return (await fs.stat(this.abs(rel))).isDirectory(); } catch { return false; }
  }

  async pathExists(rel: string): Promise<boolean> { return exists(this.abs(rel)); }

  /** 目录下所有资源的记录（递归） */
  assetsUnder(dir: string): AssetRecord[] {
    return [...this.index.values()].filter((r) => r.path.startsWith(dir + '/'));
  }

  /** 生成不重名的路径：name.ext → name_1.ext（.material.json 视为一个整体扩展名） */
  async freePath(rel: string): Promise<string> { return this.uniquePath(rel); }

  /**
   * 处理 _inbox：folder 指定时处理 _inbox/<folder> 下的条目（一次上传或导入的批次），否则处理 _inbox 下所有不以点开头的条目。
   * 规则（按条目逐个处理）：
   *   - 散文件：按类型移到 assets/models、assets/textures、assets/hdri、assets/audio、materials；
   *   - 目录：里面有模型 → 整个目录移到 assets/models/<第一个模型名>/（保持相对路径，FBX/glTF 的外部贴图不断）；
   *           没有模型 → 里面的文件按散文件处理。
   * 认不出类型的文件留在 _inbox 并给出警告。
   */
  async processInbox(folder?: string, source?: Partial<AssetMeta['source']>, targetDir?: string, preset?: string): Promise<{ imported: AssetRecord[]; skipped: string[]; extImported: ExtImported[] }> {
    const r = await this.processInboxFiles(folder, source, targetDir, preset);
    const extImported: ExtImported[] = [];
    // 认不出类型的文件交给编辑器扩展的导入器（registerImporter）：在串行队列之外调用，导入器里的 ctx.edit / table.write 不会和本队列互等
    if (r.skipped.length && this.extImporter) {
      for (const rel of [...r.skipped]) {
        let res: ExtImportOutcome | null = null;
        try { res = await this.extImporter(rel); } catch (e) { res = { importer: '?', error: (e as Error).message ?? String(e) }; }
        if (!res) continue;
        if (res.error) { this.warnings.push('扩展导入器 ' + res.importer + ' 处理 ' + rel + ' 失败（文件留在 _inbox）：' + res.error); continue; }
        // 原始数据文件移到 assets/data/（不是资源，不进资产索引），之后可以手动再导入
        const kept = await this.serial(async () => { const to = await this.uniquePath(EXT_DATA_DIR + '/' + path.posix.basename(rel)); await this.move(rel, to); return to; });
        r.skipped.splice(r.skipped.indexOf(rel), 1);
        extImported.push({ file: path.posix.basename(rel), importer: res.importer, keptAs: kept, result: res.result ?? null });
      }
      if (folder && !r.skipped.length) await fs.rm(this.abs(INBOX + '/' + folder), { recursive: true, force: true });
    }
    if (r.skipped.length) this.warnings.push('无法识别类型，留在 _inbox：' + r.skipped.join('、') + (this.extImporter ? '' : '（扩展导入器要在编辑器页面打开时才能处理）'));
    return { ...r, extImported };
  }

  private processInboxFiles(folder?: string, source?: Partial<AssetMeta['source']>, targetDir?: string, preset?: string): Promise<{ imported: AssetRecord[]; skipped: string[] }> {
    if (targetDir) targetDir = this.checkPath(targetDir, '导入目录');
    return this.serial(async () => {
      const cfg = await this.pipeline.config();
      if (preset && !cfg.presets[preset]) throw new CoreError('VALIDATION_FAILED', '未知的导入预设：' + preset + '；可用：' + Object.keys(cfg.presets).join('、'));
      const imported: AssetRecord[] = [];
      const skipped: string[] = [];
      const base = folder ? INBOX + '/' + folder : INBOX;
      let entries: string[];
      try { entries = (await fs.readdir(this.abs(base))).filter((n) => folder || !n.startsWith('.')).map((n) => base + '/' + n); } catch { entries = []; }
      const at = new Date().toISOString();
      const src = (name: string): AssetMeta['source'] => ({ kind: 'imported', ...source, originalName: name, at });
      /** 选预设（指定的 > _inbox 子目录 > 文件名前缀 > 内容），返回目标目录和新 meta 的初始值 */
      const decide = async (rel: string, type: AssetType, hint?: string): Promise<{ dir: string; init?: Partial<AssetMeta> }> => {
        let p = preset && cfg.presets[preset]!.types.includes(type) ? preset : null;
        if (!p && !preset) p = inferPreset(cfg, rel, type, { inboxFolder: hint, skinned: type === 'model' ? await looksSkinned(this.abs(rel)) : false }).preset;
        if (!p) return { dir: ASSET_TYPE_DIR[type] };
        const def = cfg.presets[p]!;
        return { dir: def.dir, init: { preset: p, import: JSON.parse(JSON.stringify(def.import ?? {})) } };
      };
      const add = async (to: string, name: string, init?: Partial<AssetMeta>) => {
        const r = await this.refreshFile(to, true, src(name), init);
        if (r) { imported.push(r); this.notify('imported', r.guid); }
      };
      const handle = async (entry: string, hint?: string): Promise<void> => {
        let st: import('node:fs').Stats;
        try { st = await fs.stat(this.abs(entry)); } catch { return; }
        const baseName = path.posix.basename(entry);
        if (targetDir) {
          // 指定了目录：文件和文件夹原样放进去（保持文件夹结构），不按类型分开；预设照常推断（只决定导入设置）
          if (isMeta(entry)) return;
          const to = await this.uniquePath(targetDir + '/' + baseName);
          const files0 = st.isFile() ? [entry] : (await this.walkAll(entry)).filter((f) => !isMeta(f));
          const inits = new Map<string, Partial<AssetMeta> | undefined>();
          for (const f of files0) { const ty = assetTypeOf(f); if (ty) inits.set(f.slice(entry.length), (await decide(f, ty, hint)).init); }
          await this.move(entry, to);
          for (const f of files0) {
            const rel = to + f.slice(entry.length);
            if (assetTypeOf(rel)) await add(rel, path.posix.basename(f), inits.get(f.slice(entry.length)));
          }
          this.notify('dirs');
          return;
        }
        if (st.isFile()) {
          if (isMeta(entry)) return;
          const type = assetTypeOf(entry);
          if (!type) { skipped.push(entry); return; }
          const d = await decide(entry, type, hint);
          const to = await this.uniquePath(d.dir + '/' + baseName);
          await this.move(entry, to);
          await add(to, baseName, d.init);
          return;
        }
        // _inbox/<预设名>/：里面的条目都按这个预设处理
        if (!hint && cfg.presets[baseName]) {
          for (const n of await fs.readdir(this.abs(entry))) await handle(entry + '/' + n, baseName);
          if (!(await fs.readdir(this.abs(entry)).catch(() => [])).length) await fs.rm(this.abs(entry), { recursive: true, force: true });
          return;
        }
        const files = (await this.walkAll(entry)).filter((f) => !isMeta(f));
        const model = files.find((f) => assetTypeOf(f) === 'model');
        if (model) {
          const name = path.posix.basename(model).replace(/\.[^.]+$/, '');
          const d = await decide(model, 'model', hint);
          const dir = await this.uniqueDir((d.init ? d.dir : 'assets/models') + '/' + name);
          for (const f of files) await this.move(f, dir + f.slice(entry.length));
          for (const f of files) {
            const to = dir + f.slice(entry.length);
            if (assetTypeOf(to)) await add(to, path.posix.basename(f), f === model ? d.init : undefined);
          }
        } else {
          for (const f of files) {
            const type = assetTypeOf(f);
            if (!type) { skipped.push(f); continue; }
            const d = await decide(f, type, hint);
            const to = await this.uniquePath(d.dir + '/' + path.posix.basename(f));
            await this.move(f, to);
            await add(to, path.posix.basename(f), d.init);
          }
        }
        if (!skipped.some((s) => s.startsWith(entry + '/'))) await fs.rm(this.abs(entry), { recursive: true, force: true });
      };
      for (const entry of entries) await handle(entry);
      if (folder && !skipped.length) await fs.rm(this.abs(base), { recursive: true, force: true });
      return { imported, skipped };
    });
  }

  private async walkAll(rel: string): Promise<string[]> {
    const out: string[] = [];
    for (const it of await fs.readdir(this.abs(rel), { withFileTypes: true })) {
      const r = rel + '/' + it.name;
      if (it.isDirectory()) out.push(...(await this.walkAll(r))); else out.push(r);
    }
    return out;
  }

  private async uniqueDir(rel: string): Promise<string> {
    for (let i = 0; ; i++) {
      const cand = i === 0 ? rel : rel + '_' + i;
      try { await fs.access(this.abs(cand)); } catch { return cand; }
    }
  }

  /** 把本机文件复制进 _inbox 的临时目录再入库（MCP asset_import 用） */
  async importLocal(files: string[], source?: Partial<AssetMeta['source']>, targetDir?: string, preset?: string): Promise<{ imported: AssetRecord[]; skipped: string[]; extImported: ExtImported[] }> {
    const folder = '.import-' + Date.now().toString(36);
    for (const f of files) {
      const abs = path.resolve(f);
      let st: import('node:fs').Stats;
      try { st = await fs.stat(abs); } catch { throw new CoreError('NOT_FOUND', '文件不存在：' + f); }
      const dest = this.abs(INBOX + '/' + folder + '/' + path.basename(abs));
      await fs.mkdir(path.dirname(dest), { recursive: true });
      if (st.isDirectory()) await fs.cp(abs, dest, { recursive: true }); else await fs.copyFile(abs, dest);
    }
    return this.processInbox(folder, source, targetDir, preset);
  }

  // ---------------- 查询 ----------------
  list(q: { type?: AssetType; query?: string; dir?: string; limit?: number; cursor?: string } = {}): { total: number; items: AssetRecord[]; nextCursor: string | null } {
    const kw = q.query?.toLowerCase();
    const dir = q.dir?.replace(/\/+$/, '');
    const all = [...this.index.values()]
      .filter((r) => (!dir || r.path.startsWith(dir + '/')) && (!q.type || r.type === q.type) && (!kw || r.path.toLowerCase().includes(kw) || r.meta.tags.some((t) => t.toLowerCase().includes(kw)) || (r.meta.source.prompt ?? '').toLowerCase().includes(kw)))
      .sort((a, b) => a.path.localeCompare(b.path));
    const limit = Math.min(Math.max(q.limit ?? 200, 1), 1000);
    const offset = q.cursor ? parseInt(q.cursor, 10) || 0 : 0;
    return { total: all.length, items: all.slice(offset, offset + limit), nextCursor: offset + limit < all.length ? String(offset + limit) : null };
  }

  get(guidOrPath: string): AssetRecord {
    const r = this.index.get(guidOrPath) ?? this.index.get(this.byPath.get(toPosix(guidOrPath)) ?? '');
    if (!r) throw new CoreError('NOT_FOUND', '资产不存在：' + guidOrPath, [], ['用 asset_search 查找资产']);
    return r;
  }

  async readMaterial(guid: string): Promise<{ rec: AssetRecord; text: string; doc: MaterialDoc }> {
    const rec = this.get(guid);
    if (rec.type !== 'material') throw new CoreError('VALIDATION_FAILED', '不是材质：' + rec.path);
    const text = (await readTextIfExists(this.abs(rec.path))) ?? '{}';
    let raw: unknown;
    try { raw = JSON.parse(text); } catch (e) { throw new CoreError('VALIDATION_FAILED', rec.path + ' 不是合法 JSON：' + (e as Error).message); }
    return { rec, text, doc: normalizeMaterial(raw).doc };
  }

  /** 撤销/重做或编辑后，按路径刷新记录 */
  async refreshPaths(paths: string[]): Promise<void> {
    await this.serial(async () => {
      for (const p of paths) {
        const file = isMeta(p) ? p.slice(0, -'.meta'.length) : p;
        await this.refreshFile(file);
      }
    });
  }

  readText(rel: string): Promise<string | null> { return readTextIfExists(this.abs(rel)); }
  async writeText(rel: string, text: string | null): Promise<void> {
    await this.writeExclusive(async () => {
      if (text === null) await fs.rm(this.abs(rel), { force: true });
      else await atomicWrite(this.abs(rel), text);
    });
  }

  async uniqueMaterialPath(name: string, dir = 'materials'): Promise<string> {
    const safe = name.trim().replace(/[\\/:*?"<>|]+/g, '_') || 'NewMaterial';
    return this.uniquePath(this.checkPath(dir, '材质目录') + '/' + safe + '.material.json');
  }
}
/** 粗判模型是否带骨骼（只看文件内容里的关键字，用来推断 character 预设） */
async function looksSkinned(abs: string): Promise<boolean> {
  try {
    const b = await fs.readFile(abs);
    const lower = abs.toLowerCase();
    if (lower.endsWith('.glb')) { const len = b.readUInt32LE(12); return b.subarray(20, 20 + len).includes('"skins"'); }
    if (lower.endsWith('.gltf')) return b.includes('"skins"');
    if (lower.endsWith('.fbx')) return b.includes('Cluster');
  } catch { /* 读不了就当没有 */ }
  return false;
}

async function exists(abs: string): Promise<boolean> {
  try { await fs.access(abs); return true; } catch { return false; }
}

/** Windows 上目录或文件被占用（文件监听、杀毒软件）时 rename 会短暂失败，重试几次 */
async function renameRetry(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try { await fs.rename(from, to); return; } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i >= 10 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e;
      await new Promise((r) => setTimeout(r, 30 * (i + 1)));
    }
  }
}