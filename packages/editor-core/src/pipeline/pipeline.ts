// 资产处理流水线（docs/06 第 3、4 节）：入库后在后台做规范检查、写 meta（检查结果、动画片段、音频信息），
// 再生成产物（优化 glb + LOD、KTX2）到 .aige/cache/assets/<guid>/。资产入库后立即可用，产物好了再自动换上。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { META_FORMAT, toFileText, type AssetArtifacts, type AssetMeta, type AssetValidation, type ValidationItem } from '@aige/core';
import type { AssetRecord, AssetService } from '../assets';
import { atomicWrite, readTextIfExists } from '../fsutil';
import { artifactKey, CACHE_DIR } from './key';
import { encodeKtx2, ktx2Unavailable } from './ktx2';
import { audioInfo, decodeImage, imageSize, isPot, resizeRgba } from '@aige/asset-convert';
import { inspectModel, normalizeClipNames, optimizeModel, type ModelStats } from '@aige/asset-convert';
import { mergeConfig, type PresetConfig, type RuleDef } from './presets';

export interface PipelineStatus { pending: number; running: string | null; done: number; failed: number }

const KTX_SIZES = [4096, 2048, 1024, 512];

export class AssetPipeline {
  private queue: string[] = [];
  private running: string | null = null;
  private again = new Set<string>();
  /** 强制重新检查和生成产物（重新导入） */
  private forced = new Set<string>();
  private done = 0;
  private failed = 0;
  private cfgCache: { stamp: string; cfg: PresetConfig } | null = null;
  private idle: (() => void)[] = [];
  /** 测试和单次命令行运行时关闭产物生成 */
  artifactsEnabled = true;
  log: (level: 'info' | 'warn' | 'error', msg: string) => void = () => {};

  constructor(readonly root: string, readonly assets: AssetService) {}

  status(): PipelineStatus { return { pending: this.queue.length, running: this.running, done: this.done, failed: this.failed }; }

  /** 读取项目的 assets/presets.json 和 assets/rules.json（按修改时间缓存） */
  async config(): Promise<PresetConfig> {
    const files = ['assets/presets.json', 'assets/rules.json'];
    const stats = await Promise.all(files.map((f) => fs.stat(path.join(this.root, f)).then((s) => s.mtimeMs, () => 0)));
    const stamp = stats.join('|');
    if (this.cfgCache?.stamp === stamp) return this.cfgCache.cfg;
    const read = async (f: string) => { const t = await readTextIfExists(path.join(this.root, f)); if (!t) return null; try { return JSON.parse(t); } catch { return { $error: f + ' 不是合法 JSON' }; } };
    const [p, r] = await Promise.all(files.map(read));
    const cfg = mergeConfig(p, r);
    for (const x of [p, r]) if (x?.$error) cfg.problems.push(x.$error);
    this.cfgCache = { stamp, cfg };
    return cfg;
  }

  /** 排队处理；同一个资产在队列里只有一份，正在处理时会在完成后再跑一次 */
  enqueue(guid: string, force = false): void {
    if (force) this.forced.add(guid);
    if (this.running === guid) { this.again.add(guid); return; }
    if (this.queue.includes(guid)) return;
    this.queue.push(guid);
    if (!this.running) void this.pump();
  }

  /** 等队列清空（测试和导出用） */
  whenIdle(): Promise<void> {
    if (!this.running && !this.queue.length) return Promise.resolve();
    return new Promise((r) => this.idle.push(r));
  }

  private async pump(): Promise<void> {
    while (this.queue.length) {
      const guid = this.queue.shift()!;
      this.running = guid;
      try { await this.process(guid); this.done++; } catch (e) { this.failed++; this.log('error', '资产处理失败 ' + (this.assets.index.get(guid)?.path ?? guid) + '：' + (e as Error).message); }
      this.running = null;
      if (this.again.delete(guid)) this.queue.push(guid);
    }
    for (const r of this.idle.splice(0)) r();
  }

  /** 是否需要处理：没有检查结果、检查结果过期、产物缺失或过期 */
  needsWork(rec: AssetRecord, key: string): boolean {
    if (!['model', 'texture', 'audio', 'hdri'].includes(rec.type)) return false;
    if ((rec.meta.validation as { key?: string } | undefined)?.key !== key) return true;
    if (this.artifactsEnabled && (rec.type === 'model' || rec.type === 'texture') && rec.artifacts?.key !== key) return true;
    return false;
  }

  private async process(guid: string): Promise<void> {
    const rec = this.assets.index.get(guid);
    if (!rec) return;
    const abs = path.join(this.root, rec.path);
    let st: import('node:fs').Stats;
    try { st = await fs.stat(abs); } catch { return; }
    const key = artifactKey(st, rec.meta);
    const cfg = await this.config();
    const force = this.forced.delete(guid);
    if (force || (rec.meta.validation as { key?: string } | undefined)?.key !== key) {
      const r = await checkAsset(rec, abs, cfg);
      await this.patchMeta(rec, (m) => {
        m.validation = { ...r.validation, key } as AssetValidation;
        if (r.animations) m.animations = r.animations; else delete m.animations;
        if (r.audio) m.audio = r.audio;
      });
    }
    if (!this.artifactsEnabled || (rec.type !== 'model' && rec.type !== 'texture')) return;
    const cur = this.assets.index.get(guid) ?? rec;
    if (!force && cur.artifacts?.key === key) return;
    const t0 = Date.now();
    const art = cur.type === 'model' ? await this.modelArtifacts(cur, abs, key, cfg) : await this.textureArtifacts(cur, abs, key, cfg);
    await atomicWrite(path.join(this.root, CACHE_DIR, guid, 'artifacts.json'), JSON.stringify(art, null, 2));
    await this.assets.refreshPaths([cur.path]);
    this.log('info', '产物已生成 ' + cur.path + '（' + (Date.now() - t0) + ' ms）' + (art.notes?.length ? '：' + art.notes.join('；') : ''));
  }

  /** 只改 meta 里流水线负责的字段；读最新的 meta 再写，避免覆盖用户刚做的修改 */
  private async patchMeta(rec: AssetRecord, fn: (m: AssetMeta) => void): Promise<void> {
    const metaAbs = path.join(this.root, rec.path + '.meta');
    // 读和写放在同一个写锁里：中间不会插进撤销/修改 meta 的写入
    const changed = await this.assets.writeExclusive(async () => {
      const text = await readTextIfExists(metaAbs);
      if (!text) return false;
      let m: AssetMeta;
      try { m = JSON.parse(text); } catch { return false; }
      if (m.format !== META_FORMAT || m.guid !== rec.guid) return false;
      fn(m);
      const after = toFileText(m);
      if (after === text) return false;
      await atomicWrite(metaAbs, after);
      return true;
    });
    if (changed) await this.assets.refreshPaths([rec.path]);
  }

  private dir(guid: string): string { return path.join(this.root, CACHE_DIR, guid); }

  private async clean(guid: string): Promise<void> {
    await fs.rm(this.dir(guid), { recursive: true, force: true });
    await fs.mkdir(this.dir(guid), { recursive: true });
  }

  private async modelArtifacts(rec: AssetRecord, abs: string, key: string, cfg: PresetConfig): Promise<AssetArtifacts> {
    const lods = rec.meta.import?.lod ?? (rec.meta.preset ? cfg.presets[rec.meta.preset]?.import?.lod : undefined) ?? [1, 0.5];
    await this.clean(rec.guid);
    const art: AssetArtifacts = { key, at: new Date().toISOString(), notes: [] };
    try {
      const o = await optimizeModel(abs, lods);
      art.notes!.push(...o.notes);
      const lv: NonNullable<AssetArtifacts['lods']> = [];
      for (let i = 0; i < o.levels.length; i++) {
        const f = 'lod' + i + '.glb';
        await fs.writeFile(path.join(this.dir(rec.guid), f), o.levels[i]!.bytes);
        lv.push({ ratio: o.levels[i]!.ratio, url: rec.guid + '/' + f, triangles: o.levels[i]!.triangles });
      }
      art.glb = lv[0]?.url;
      art.lods = lv;
      if (o.staticOnly) (art as AssetArtifacts & { runtime?: boolean }).runtime = false;
    } catch (e) {
      art.notes!.push('生成优化 glb 失败，运行时使用源文件：' + (e as Error).message);
    }
    return art;
  }

  private async textureArtifacts(rec: AssetRecord, abs: string, key: string, cfg: PresetConfig): Promise<AssetArtifacts> {
    await this.clean(rec.guid);
    const art: AssetArtifacts = { key, at: new Date().toISOString(), notes: [] };
    const tex = { ...(rec.meta.preset ? cfg.presets[rec.meta.preset]?.import?.texture : undefined), ...(rec.meta.import?.texture ?? {}) };
    if (tex.compress === 'none') { art.notes!.push('导入设置 compress=none：不生成 KTX2'); return art; }
    const why = ktx2Unavailable();
    if (why) { art.notes!.push(why + '；保留原图'); return art; }
    const bytes = new Uint8Array(await fs.readFile(abs));
    const img = decodeImage(bytes);
    if (!img) { art.notes!.push((imageSize(bytes)?.format ?? '这种格式') + ' 不能在 Core 里解码（只支持 png / jpg），保留原图'); return art; }
    const normal = tex.normalMap ?? isNormalMapName(rec.path);
    const mode: 'etc1s' | 'uastc' = tex.compress === 'ktx2-etc1s' ? 'etc1s' : tex.compress === 'ktx2-uastc' || normal ? 'uastc' : 'etc1s';
    const big = Math.max(img.width, img.height);
    const top = Math.min(big, tex.maxSize ?? 4096);
    const sizes = [top, ...KTX_SIZES.filter((s) => s < top)];
    const out: NonNullable<AssetArtifacts['ktx2']> = [];
    for (const s of sizes) {
      const k = s / big;
      const w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
      const enc = await encodeKtx2(resizeRgba(img, w, h), { mode, srgb: !normal, normalMap: normal });
      const f = 'tex-' + Math.max(w, h) + '.ktx2';
      await fs.writeFile(path.join(this.dir(rec.guid), f), enc);
      out.push({ size: Math.max(w, h), url: rec.guid + '/' + f, mode });
    }
    art.ktx2 = out;
    if (top < big) art.notes!.push('原图 ' + big + ' 超过上限 ' + top + '，产物已缩小');
    return art;
  }
}

export const isNormalMapName = (p: string) => /(normal|nrm|_n\.|_nor\.|-n\.)/i.test(path.posix.basename(p));

// ---------------- 规范检查 ----------------
interface CheckResult { validation: AssetValidation; animations?: AssetMeta['animations']; audio?: AssetMeta['audio'] }

const ruleFor = (cfg: PresetConfig, preset: string | undefined): RuleDef => ({ ...cfg.rules.rules.default, ...(preset ? cfg.rules.rules[preset] ?? {} : {}) });

function statusOf(items: ValidationItem[]): AssetValidation['status'] {
  return items.some((i) => i.level === 'fail') ? 'fail' : items.length ? 'warn' : 'pass';
}

/** 检查一个资产（docs/06 第 4 节） */
export async function checkAsset(rec: AssetRecord, abs: string, cfg: PresetConfig): Promise<CheckResult> {
  const items: ValidationItem[] = [];
  const preset = rec.meta.preset;
  const rule = ruleFor(cfg, preset);
  const stats: Record<string, unknown> = {};
  const name = path.posix.basename(rec.path);
  try {
    if (!new RegExp(cfg.rules.naming.pattern, 'u').test(name)) items.push({ code: 'naming', level: 'warn', message: '命名不规范：' + name + '（' + cfg.rules.naming.message + '）', fix: '重命名为 ' + suggestName(name) });
  } catch { /* 规则已在加载时校验 */ }
  let animations: AssetMeta['animations'];
  let audio: AssetMeta['audio'];
  if (rec.type === 'model') {
    let s: ModelStats | null = null;
    try { s = await inspectModel(abs); } catch (e) { items.push({ code: 'parse', level: 'fail', message: '模型无法解析：' + (e as Error).message }); }
    if (s) {
      Object.assign(stats, { triangles: s.triangles, vertices: s.vertices, meshes: s.meshes, materials: s.materials, bones: s.bones, skinned: s.skinned, size: s.size.map((n) => Math.round(n * 1000) / 1000), textures: s.textures, animations: s.animations.length });
      items.push(...checkModel(s, rule, cfg, rec.meta));
      if (s.animations.length) {
        const names = normalizeClipNames(s.animations.map((a) => a.name));
        animations = s.animations.map((a, i) => ({ name: names[i]!, original: a.name, duration: a.duration, channels: a.channels }));
      }
    }
  } else if (rec.type === 'texture') {
    const head = await readHead(abs, 64 * 1024);
    const sz = imageSize(head);
    if (!sz) items.push({ code: 'parse', level: 'fail', message: '无法读取图片尺寸（文件损坏或格式不支持）' });
    else {
      Object.assign(stats, { width: sz.width, height: sz.height, format: sz.format });
      items.push(...checkTexture(sz.width, sz.height, rule));
    }
  } else if (rec.type === 'audio') {
    const b = new Uint8Array(await fs.readFile(abs));
    audio = audioInfo(b, path.extname(abs).toLowerCase()) ?? undefined;
    if (!audio) items.push({ code: 'parse', level: 'fail', message: '无法读取音频信息（文件损坏或编码不支持）' });
    else {
      Object.assign(stats, audio);
      if (audio.duration <= 0) items.push({ code: 'duration', level: 'fail', message: '音频时长为 0' });
      if (audio.channels > 2) items.push({ code: 'channels', level: 'warn', message: '声道数 ' + audio.channels + '：游戏音效一般用单声道或立体声', fix: '转成立体声' });
    }
  }
  return { validation: { status: statusOf(items), items, stats, preset, checkedAt: new Date().toISOString() }, animations, audio };
}

function checkModel(s: ModelStats, rule: RuleDef, cfg: PresetConfig, meta: AssetMeta): ValidationItem[] {
  const out: ValidationItem[] = [];
  const k = (n: number) => (n >= 1000 ? Math.round(n / 100) / 10 + 'k' : String(n));
  if (rule.maxFaces && s.triangles > rule.maxFaces) out.push({ code: 'faces', level: 'fail', message: '面数 ' + k(s.triangles) + ' 超过上限 ' + k(rule.maxFaces), fix: '自动减面到 ' + k(rule.maxFaces) + '（设置 import.lod 后重新导入，或在 DCC 里减面）' });
  if (rule.maxBones && s.bones > rule.maxBones) out.push({ code: 'bones', level: 'fail', message: '骨骼数 ' + s.bones + ' 超过上限 ' + rule.maxBones });
  if (rule.maxMaterials && s.materials > rule.maxMaterials) out.push({ code: 'materials', level: 'warn', message: '材质数 ' + s.materials + ' 超过上限 ' + rule.maxMaterials + '（每个材质至少一次 Draw Call）', fix: '合并材质或贴图图集' });
  for (const t of s.textures) out.push(...checkTexture(t.width, t.height, rule, t.name));
  if (s.zeroScale.length) out.push({ code: 'zeroScale', level: 'fail', message: '节点缩放为 0：' + s.zeroScale.slice(0, 5).join('、') });
  if (s.negativeScale.length) out.push({ code: 'negativeScale', level: 'warn', message: '节点带负缩放（镜像，可能导致法线反向）：' + s.negativeScale.slice(0, 5).join('、'), fix: '在 DCC 里应用变换（Apply Transform）' });
  const extra = meta.import?.scale ?? 1;
  const max = Math.max(...s.size) * extra;
  if (!meta.import?.normalize && s.meshes > 0) {
    if (max > cfg.rules.bounds.maxSize) out.push({ code: 'bounds', level: 'warn', message: '包围盒最大边 ' + max.toFixed(1) + ' 米，可能用错了单位（例如厘米当成米，放大了 100 倍）', fix: 'import.scale 设为 ' + suggestScale(max) });
    else if (max > 0 && max < cfg.rules.bounds.minSize) out.push({ code: 'bounds', level: 'warn', message: '包围盒最大边只有 ' + max.toFixed(4) + ' 米，可能用错了单位', fix: 'import.scale 设为 ' + (Math.round(1 / max) || 100) });
  }
  if (rule.requireLod && meta.import?.lod && meta.import.lod.filter((r) => r < 1).length === 0) out.push({ code: 'lod', level: 'warn', message: '这个预设需要 LOD，但导入设置里没有 LOD 级别', fix: 'import.lod 设为 [1, 0.5, 0.25]' });
  return out;
}

function checkTexture(w: number, h: number, rule: RuleDef, label = ''): ValidationItem[] {
  const out: ValidationItem[] = [];
  const pre = label ? '贴图 ' + label + '：' : '';
  if (rule.maxTextureSize && Math.max(w, h) > rule.maxTextureSize) out.push({ code: 'textureSize', level: 'warn', message: pre + '尺寸 ' + w + '×' + h + ' 超过上限 ' + rule.maxTextureSize, fix: '压缩贴图到 ' + rule.maxTextureSize + '（KTX2 产物自动缩小）' });
  if (!isPot(w) || !isPot(h)) out.push({ code: 'pot', level: rule.requirePot ? 'fail' : 'warn', message: pre + '尺寸 ' + w + '×' + h + ' 不是 2 的幂', fix: '缩放到 ' + nearPot(w) + '×' + nearPot(h) });
  return out;
}

const nearPot = (n: number) => 2 ** Math.round(Math.log2(Math.max(1, n)));
const suggestScale = (max: number) => (max > 1000 ? 0.001 : max > 50 ? 0.01 : 0.1);
const suggestName = (n: string) => n.replace(/\s+/g, '_').replace(/[^A-Za-z0-9_\-.\u4e00-\u9fa5]/g, '');

async function readHead(abs: string, n: number): Promise<Uint8Array> {
  const fh = await fs.open(abs, 'r');
  try { const b = Buffer.alloc(n); const { bytesRead } = await fh.read(b, 0, n, 0); return new Uint8Array(b.buffer, b.byteOffset, bytesRead); } finally { await fh.close(); }
}

// ---------------- 给 project_validate 用的接口 ----------------
export interface AssetValidationReport {
  summary: { total: number; pass: number; warn: number; fail: number; unchecked: number };
  items: { guid: string; path: string; type: string; preset?: string; status: 'pass' | 'warn' | 'fail' | 'unchecked'; items: ValidationItem[] }[];
}

/**
 * 汇总资产规范检查结果（docs/06 第 4 节）。project_validate 调用它；fail 的资产在构建时报错。
 * recheck=true 时先对所有需要检查的资产重新检查（等流水线处理完）。
 */
export async function validateAssets(assets: AssetService, opts: { recheck?: boolean; status?: ('pass' | 'warn' | 'fail' | 'unchecked')[] } = {}): Promise<AssetValidationReport> {
  if (opts.recheck && assets.pipeline) {
    for (const r of assets.index.values()) if (['model', 'texture', 'audio', 'hdri'].includes(r.type)) assets.pipeline.enqueue(r.guid);
    await assets.pipeline.whenIdle();
  }
  const out: AssetValidationReport = { summary: { total: 0, pass: 0, warn: 0, fail: 0, unchecked: 0 }, items: [] };
  for (const r of [...assets.index.values()].sort((a, b) => a.path.localeCompare(b.path))) {
    if (!['model', 'texture', 'audio', 'hdri'].includes(r.type)) continue;
    const v = r.meta.validation;
    const status = v?.status ?? 'unchecked';
    out.summary.total++;
    out.summary[status]++;
    if (opts.status && !opts.status.includes(status)) continue;
    out.items.push({ guid: r.guid, path: r.path, type: r.type, preset: r.meta.preset, status, items: (v?.items ?? []).map((i) => (typeof i === 'string' ? { code: 'legacy', level: 'warn' as const, message: i } : i)) });
  }
  return out;
}