// 脚本构建（docs/04 第 13.4 节）：esbuild 增量构建 → lint → 清单提取 → 发布 build N。
// 构建串行执行；有还没构建的改动（按磁盘文件内容哈希判断）时才真正构建。
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import { setProjectComponents, type ComponentDef } from '@aige/core';
import { sortDiagnostics, type Diagnostic } from './diagnostics';
import { lintScript } from './lint';
import { extractManifest, type ScriptManifest } from './manifest';
import { BundleMap, mapStack, type MappedStack } from './sourcemap';
import { displayPath, listModuleFiles, resolveModules, rewriteMapSources, type ResolvedModule } from './modules';

export const SCRIPTS_DIR = 'scripts';
const OUT_DIR = '.aige/scripts';
const KEEP_BUILDS = 5;

export const bundleName = (id: number | string) => 'aige-scripts/build-' + id + '.js';

export interface PublishedBuild { id: number; code: string; mapText: string; manifest: ScriptManifest }

export interface BuildResult {
  /** 这一轮的结果：ok 已发布；failed 有阻止发布的错误 */
  status: 'ok' | 'failed';
  /** 当前有效版本（failed 时是上一个成功版本，可能为 null） */
  id: number | null;
  durationMs: number;
  /** build / lint / manifest 诊断（不含类型检查） */
  diagnostics: Diagnostic[];
  manifest: ScriptManifest | null;
  /** status = failed 时为 true：components / systems 来自上一个成功版本 */
  stale: boolean;
  /** 这一轮是否真正构建了（内容没变时复用上一次结果） */
  rebuilt: boolean;
  /** 本轮发布的新版本 */
  published: PublishedBuild | null;
}

/** 列出参与编译的脚本：scripts/**\/*.ts，排除 scripts/editor/** 和 *.d.ts，按路径字典序 */
export async function listScripts(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string) => {
    let items: import('node:fs').Dirent[];
    try { items = await fs.readdir(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const r = rel + '/' + it.name;
      if (it.isDirectory()) { if (r !== SCRIPTS_DIR + '/editor') await walk(r); }
      else if (it.name.endsWith('.ts') && !it.name.endsWith('.d.ts')) out.push(r);
    }
  };
  await walk(SCRIPTS_DIR);
  return out.sort();
}

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');

export interface ScriptBuilderOptions {
  root: string;
  /** 发布新版本后调用（Core 用来广播 scripts.built） */
  onPublished?: (b: PublishedBuild) => void;
  /** 引擎根目录（解析 project.json 里引用的引擎模块 <引擎>/modules/*）；不传时只能用项目里的本地模块 */
  engineHome?: string;
}

export class ScriptBuilder {
  readonly root: string;
  current: PublishedBuild | null = null;
  /** 上一次成功版本的清单（打开项目时从 .aige/scripts/manifest.json 读出，构建前用于校验） */
  manifest: ScriptManifest | null = null;
  last: BuildResult | null = null;
  private maps = new Map<number, BundleMap>();
  private ctx: esbuild.BuildContext | null = null;
  private lastHash = '';
  private nextId = 1;
  private running: Promise<BuildResult> | null = null;
  private lintCache = new Map<string, { hash: string; diags: Diagnostic[]; parseOk: boolean }>();
  /** 当前构建用到的模块（esbuild 插件按它解析 @aige/mod-xxx） */
  modules: ResolvedModule[] = [];
  private moduleDiags: Diagnostic[] = [];

  constructor(private opts: ScriptBuilderOptions) { this.root = path.resolve(opts.root); }

  private abs(rel: string) { return path.join(this.root, rel); }

  /** 读上一次成功构建的清单，先把项目组件登记上（脚本暂时坏了时场景校验不受影响） */
  async loadPrevious(): Promise<void> {
    try {
      const m = JSON.parse(await fs.readFile(this.abs(OUT_DIR + '/manifest.json'), 'utf8')) as ScriptManifest;
      this.manifest = m;
      this.nextId = (m.buildId ?? 0) + 1;
      setProjectComponents(m.components ?? []);
      const [code, mapText] = await Promise.all([fs.readFile(this.abs(OUT_DIR + '/build-' + m.buildId + '.js'), 'utf8'), fs.readFile(this.abs(OUT_DIR + '/build-' + m.buildId + '.js.map'), 'utf8')]);
      this.current = { id: m.buildId, code, mapText, manifest: m };
      this.maps.set(m.buildId, new BundleMap(mapText, OUT_DIR));
    } catch { /* 第一次打开或缓存不完整 */ }
  }

  /** 当前磁盘上脚本的内容哈希 */
  async diskHash(): Promise<{ hash: string; files: { rel: string; text: string }[]; moduleFiles: { rel: string; text: string; module: ResolvedModule }[] }> {
    const list = await listScripts(this.root);
    const files = await Promise.all(list.map(async (rel) => ({ rel, text: await fs.readFile(this.abs(rel), 'utf8').catch(() => '') })));
    // project.json 引用的模块：源码和项目脚本一起打包，改动也参与哈希
    const res = await resolveModules(this.root, this.opts.engineHome);
    this.modules = res.modules;
    this.moduleDiags = res.diagnostics;
    const moduleFiles: { rel: string; text: string; module: ResolvedModule }[] = [];
    for (const m of res.modules) for (const abs of await listModuleFiles(m)) moduleFiles.push({ rel: displayPath(this.root, abs, res.modules), text: await fs.readFile(abs, 'utf8').catch(() => ''), module: m });
    const all = [...moduleFiles, ...files];
    const sig = res.modules.map((m) => m.name + '@' + m.dir).join('|') + '#' + JSON.stringify(res.diagnostics.map((d) => d.message));
    return { hash: sha1(sig + '\u0002' + all.map((f) => f.rel + '\u0000' + f.text).join('\u0001')), files, moduleFiles };
  }

  /** 有还没构建的改动就构建；构建串行执行。force 时忽略哈希 */
  async ensureBuilt(force = false): Promise<BuildResult> {
    while (this.running) await this.running.catch(() => {});
    const p = this.doBuild(force);
    this.running = p;
    try { return await p; } finally { if (this.running === p) this.running = null; }
  }

  private async doBuild(force: boolean): Promise<BuildResult> {
    const t0 = performance.now();
    const { hash, files, moduleFiles } = await this.diskHash();
    if (!force && this.last && hash === this.lastHash) return { ...this.last, rebuilt: false, published: null };
    this.lastHash = hash;
    const diags: Diagnostic[] = [...this.moduleDiags];

    // 1. 入口：先按依赖顺序 import 模块，再按路径字典序 import 每个脚本
    const entryRel = OUT_DIR + '/entry.ts';
    const entryText = '// 由 Core 生成，不要手改\n' + this.modules.map((m) => "import '" + m.name + "';").join('\n') + (this.modules.length ? '\n' : '') + files.map((f) => "import '../../" + f.rel + "';").join('\n') + '\n';
    await fs.mkdir(this.abs(OUT_DIR), { recursive: true });
    if ((await fs.readFile(this.abs(entryRel), 'utf8').catch(() => '')) !== entryText) await fs.writeFile(this.abs(entryRel), entryText);

    // 2. lint（按内容哈希缓存）
    const packages = new Set(this.modules.map((m) => m.name));
    const pkgSig = [...packages].join(',');
    for (const f of [...moduleFiles, ...files]) {
      const h = sha1(pkgSig + '\u0000' + f.text);
      let c = this.lintCache.get(f.rel);
      const scope = 'module' in f ? (f as { module: ResolvedModule }).module.display + '/' : undefined;
      if (!c || c.hash !== h) { const r = lintScript(f.rel, f.text, { packages, scope }); c = { hash: h, diags: r.diagnostics, parseOk: r.parseOk }; this.lintCache.set(f.rel, c); }
      diags.push(...c.diags);
    }
    for (const k of [...this.lintCache.keys()]) if (!files.some((f) => f.rel === k) && !moduleFiles.some((f) => f.rel === k)) this.lintCache.delete(k);

    // 3. esbuild
    let code = '', mapText = '';
    if (!files.length && !this.modules.length) {
      // A blank project still publishes an empty manifest, including after deleting the last script.
      code = '"use strict";\n';
      mapText = JSON.stringify({ version: 3, sources: [], sourcesContent: [], mappings: '', names: [] });
    } else try {
      this.ctx ??= await esbuild.context(this.esbuildOptions(entryRel));
      const r = await this.ctx.rebuild();
      for (const o of r.outputFiles ?? []) { if (o.path.endsWith('.map')) mapText = o.text; else code = o.text; }
      mapText = rewriteMapSources(mapText, this.root, OUT_DIR, this.modules);
    } catch (e) {
      const errs = (e as esbuild.BuildFailure).errors ?? [{ text: String((e as Error)?.message ?? e), location: null }];
      for (const m of errs) diags.push(this.esbuildDiag(m));
    }

    const blocking = () => diags.some((d) => d.severity === 'error');
    let manifest: ScriptManifest | null = null;
    let published: PublishedBuild | null = null;
    // 4. 清单提取
    if (!blocking() && code) {
      const id = this.nextId;
      const map = new BundleMap(mapText, OUT_DIR);
      const r = extractManifest(code, bundleName(id), map);
      diags.push(...r.diagnostics);
      if (r.manifest && !blocking()) {
        // 5. 发布
        this.nextId++;
        manifest = { buildId: id, ...r.manifest };
        published = { id, code, mapText, manifest };
        this.maps.set(id, map);
        for (const k of [...this.maps.keys()]) if (k <= id - KEEP_BUILDS) this.maps.delete(k);
        await this.writeBuild(published);
        this.current = published;
        this.manifest = manifest;
        setProjectComponents(manifest.components as ComponentDef[]);
      }
    }
    const status: BuildResult['status'] = published ? 'ok' : 'failed';
    const result: BuildResult = {
      status, id: this.current?.id ?? null, durationMs: Math.round(performance.now() - t0), diagnostics: sortDiagnostics(diags),
      manifest: this.manifest, stale: status === 'failed', rebuilt: true, published,
    };
    this.last = result;
    if (published) this.opts.onPublished?.(published);
    return result;
  }

  private esbuildOptions(entryRel: string): esbuild.BuildOptions & { write: false } {
    const scriptsAbs = this.abs(SCRIPTS_DIR);
    const self = this;
    const inside = (dir: string, abs: string) => { const rel = path.relative(dir, abs); return !rel.startsWith('..') && !path.isAbsolute(rel); };
    return {
      absWorkingDir: this.root,
      entryPoints: [entryRel],
      outfile: OUT_DIR + '/bundle.js',
      bundle: true, format: 'iife', target: 'es2022', keepNames: true, platform: 'neutral',
      sourcemap: 'external', sourcesContent: true, write: false, logLevel: 'silent', charset: 'utf8',
      mainFields: ['module', 'main'],
      plugins: [{
        name: 'aige-scripts',
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) => {
            if (args.kind === 'entry-point') return undefined;
            if (args.path === '@aige/sdk') return { path: 'sdk', namespace: 'aige-sdk' };
            const mod = self.modules.find((m) => m.name === args.path);
            if (mod) return { path: mod.entry };
            if (args.path.startsWith('./') || args.path.startsWith('../')) {
              const abs = path.resolve(args.resolveDir, args.path);
              const rel = path.relative(scriptsAbs, abs);
              if (!rel.startsWith('..') && !path.isAbsolute(rel) && !rel.split(path.sep).includes('editor')) return undefined;
              // 模块内部的相对导入（不能进模块的 editor/）
              const owner = self.modules.find((m) => inside(m.dir, args.resolveDir));
              if (owner && inside(owner.dir, abs) && !inside(path.join(owner.dir, 'editor'), abs)) return undefined;
            }
            // 其他导入由 lint 报错（aige/no-restricted-import）；这里换成空模块，避免重复报“找不到模块”
            return { path: args.path, namespace: 'aige-blocked' };
          });
          b.onLoad({ filter: /.*/, namespace: 'aige-sdk' }, () => ({ contents: 'module.exports = __aige_sdk;', loader: 'js' }));
          b.onLoad({ filter: /.*/, namespace: 'aige-blocked' }, () => ({ contents: 'module.exports = {};', loader: 'js' }));
        },
      }],
    };
  }

  private esbuildDiag(m: { text: string; location?: esbuild.Location | null }): Diagnostic {
    const loc = m.location;
    const file = loc?.file ? loc.file.replace(/\\/g, '/') : 'scripts';
    const line = loc?.line ?? 1, col = (loc?.column ?? 0) + 1;
    return { file, line, col, endLine: line, endCol: col + (loc?.length ?? 0), severity: 'error', source: 'build', code: 'syntax', message: m.text, ...(loc?.lineText ? { snippet: loc.lineText.trim().slice(0, 200) } : {}) };
  }

  private async writeBuild(b: PublishedBuild): Promise<void> {
    const dir = this.abs(OUT_DIR);
    await fs.writeFile(path.join(dir, 'build-' + b.id + '.js'), b.code);
    await fs.writeFile(path.join(dir, 'build-' + b.id + '.js.map'), b.mapText);
    await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(b.manifest, null, 2) + '\n');
    // 只保留最近 5 个版本
    for (const n of await fs.readdir(dir)) {
      const m = /^build-(\d+)\.js(\.map)?$/.exec(n);
      if (m && Number(m[1]) <= b.id - KEEP_BUILDS) await fs.rm(path.join(dir, n), { force: true });
    }
  }

  /** 读某个版本的 source map（内存里没有时从磁盘读） */
  async mapOf(id: number): Promise<BundleMap | null> {
    const m = this.maps.get(id);
    if (m) return m;
    try {
      const text = await fs.readFile(this.abs(OUT_DIR + '/build-' + id + '.js.map'), 'utf8');
      const bm = new BundleMap(text, OUT_DIR);
      this.maps.set(id, bm);
      return bm;
    } catch { return null; }
  }

  /** 映射运行时的调用栈（stack 里的行号已经减去 new Function 的偏移） */
  async mapRuntimeStack(id: number, stack: string): Promise<MappedStack> {
    return mapStack(stack, bundleName(id), await this.mapOf(id));
  }

  async dispose(): Promise<void> {
    await this.ctx?.dispose().catch(() => {});
    this.ctx = null;
  }
}