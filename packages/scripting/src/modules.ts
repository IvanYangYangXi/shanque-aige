// 项目引用的模块（docs/03 第 4.1 节 project.json 的 modules 字段、docs/04 第 13.11 节）。
// 模块是普通 TS 包：只依赖 @aige/sdk（运行时代码）和 @aige/editor-sdk（编辑器扩展），编译时和项目脚本打进同一个 bundle。
//   "modules": { "@aige/mod-combat": "0.1.0", "./modules/my-mod": "local" }
// 引擎自带的模块在 <引擎>/modules/<包名去掉 @aige/>；"./" 开头的是项目里的本地模块（从官方模块 fork 出来的副本）。
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import type { Diagnostic } from './diagnostics';
import { pluginProblems, readPlugin, type PluginInfo } from './plugin';

export interface ResolvedModule {
  /** 导入名：引擎模块是包名（@aige/mod-xxx）；本地模块是 package.json 的 name（没有时为路径） */
  name: string;
  /** 模块根目录（绝对路径） */
  dir: string;
  /** 运行时入口（绝对路径） */
  entry: string;
  /** 编辑器扩展入口（绝对路径）；没有时为 null */
  editorEntry: string | null;
  /** 诊断和 source map 里显示的路径前缀（相对项目根）：引擎模块是包名，本地模块是相对路径 */
  display: string;
  local: boolean;
  version: string;
  plugin?: PluginInfo;
  dependencies?: string[];
}

interface ModulePkg { name?: string; version?: string; dependencies?: Record<string, string>; aige?: { entry?: string; editor?: string; plugin?: unknown } }

const readJson = async <T>(file: string): Promise<T | null> => { try { return JSON.parse(await fs.readFile(file, 'utf8')) as T; } catch { return null; } };
const posix = (p: string) => p.split(path.sep).join('/');

/** 引擎模块目录 */
export const engineModulesDir = (engineHome: string) => path.join(engineHome, 'modules');

/** 解析 project.json 的 modules（含模块之间的依赖，按依赖顺序排列：被依赖的在前） */
export async function resolveModules(root: string, engineHome?: string | null, extra: readonly string[] = [], proposed?: Record<string, string>): Promise<{ modules: ResolvedModule[]; diagnostics: Diagnostic[] }> {
  const diags: Diagnostic[] = [];
  const pj = await readJson<{ modules?: Record<string, string> | string[] }>(path.join(root, 'project.json'));
  const raw = proposed ?? pj?.modules ?? {};
  const wanted: [string, string][] = Array.isArray(raw) ? raw.map((k) => [k, '*']) : Object.entries(raw);
  for (const key of extra) if (!wanted.some(([k]) => k === key)) wanted.push([key, '*']);
  const out: ResolvedModule[] = [];
  const seen = new Map<string, ResolvedModule>();
  const err = (message: string, hint?: string) => diags.push({ file: 'project.json', line: 1, col: 1, endLine: 1, endCol: 1, severity: 'error', source: 'manifest', code: 'aige/module', message, ...(hint ? { hint } : {}) });

  const visit = async (key: string, version: string, stack: string[]): Promise<void> => {
    const accepts = (actual: string) => version === '*' || version === 'workspace:*' || version === 'local' || version === actual;
    const mismatch = (actual: string) => err((stack.at(-1) ?? 'project.json') + ' 需要 ' + key + '@' + version + '，本机为 ' + actual);
    const cached = seen.get(key);
    if (cached) { if (!accepts(cached.version)) mismatch(cached.version); return; }
    if (stack.includes(key)) { err('模块循环依赖：' + [...stack, key].join(' → ')); return; }
    const local = key.startsWith('./') || key.startsWith('../');
    let dir: string;
    if (local) dir = path.resolve(root, key);
    else {
      if (!engineHome) { err('找不到引擎模块目录，无法解析模块 ' + key); return; }
      const short = key.replace(/^@aige\//, '');
      dir = path.join(engineModulesDir(engineHome), short);
    }
    const pkg = await readJson<ModulePkg>(path.join(dir, 'package.json'));
    if (!pkg) { err('模块不存在：' + key + '（' + posix(dir) + ' 下没有 package.json）', local ? '检查 project.json 的 modules 里的路径' : '可用的引擎模块在 <引擎>/modules/ 下'); return; }
    if (!local && pkg.version && !accepts(pkg.version)) mismatch(pkg.version);
    let plugin: PluginInfo | undefined;
    try { plugin = readPlugin(pkg.aige?.plugin); }
    catch (e) { err(key + '：' + (e as Error).message); return; }
    if (plugin && [pkg.aige?.entry, pkg.aige?.editor].some(p => p !== undefined && (typeof p !== 'string' || path.isAbsolute(p)))) {
      err(key + ' 插件入口必须为包内相对路径'); return;
    }
    const entry = path.join(dir, pkg.aige?.entry ?? 'src/index.ts');
    if (!existsSync(entry)) { err('模块 ' + key + ' 缺少入口文件 ' + posix(path.relative(dir, entry))); return; }
    const ed = path.join(dir, pkg.aige?.editor ?? 'editor/index.ts');
    const name = local ? (pkg.name ?? key) : key.startsWith('@') ? key : '@aige/' + key;
    if (plugin) {
      if (!pkg.name || pkg.name !== name || !/^@[a-z][a-z0-9-]*\/mod-[a-z][a-z0-9-]*$/.test(name)
        || !pkg.version || !/^\d+\.\d+\.\d+$/.test(pkg.version)) {
        err(key + ' 插件包名或版本不符合规范'); return;
      }
      for (const file of [entry, ...(pkg.aige?.editor !== undefined || existsSync(ed) ? [ed] : [])]) {
        const base = await fs.realpath(dir), abs = await fs.realpath(file).catch(() => '');
        const rel = path.relative(base, abs);
        if (!abs || path.isAbsolute(rel) || rel.startsWith('..') || !rel.endsWith('.ts') || !(await fs.stat(abs)).isFile()) {
          err(key + ' 插件入口无效或越界：' + file); return;
        }
      }
    }
    const m: ResolvedModule = { name, dir, entry, editorEntry: existsSync(ed) ? ed : null, display: local ? posix(path.relative(root, dir)) : name, local, version: pkg.version ?? version };
    // 先处理依赖（只看 @aige/mod- 开头的依赖）
    for (const [dep, required] of Object.entries(pkg.dependencies ?? {})) {
      if (/^@aige\/mod-/.test(dep)) await visit(dep, required, [...stack, key]);
    }
    if (plugin) { m.plugin = plugin; m.dependencies = Object.keys(pkg.dependencies ?? {}); }
    seen.set(key, m);
    out.push(m);
  };
  for (const [k, v] of wanted) await visit(k, v, []);
  for (const problem of pluginProblems(out)) err(problem);
  return { modules: out, diagnostics: diags };
}

/** 列出模块里的 .ts 源文件（排除 editor/、test/、*.d.ts），返回绝对路径 */
export async function listModuleFiles(m: ResolvedModule, editor = false): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string) => {
    let items: import('node:fs').Dirent[];
    try { items = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const abs = path.join(dir, it.name);
      if (it.isDirectory()) { if (!['node_modules', 'test', 'dist'].includes(it.name) && (editor || it.name !== 'editor')) await walk(abs); }
      else if (it.name.endsWith('.ts') && !it.name.endsWith('.d.ts') && !it.name.endsWith('.test.ts')) out.push(abs);
    }
  };
  if (editor) { if (m.editorEntry) await walk(path.dirname(m.editorEntry)); }
  else await walk(path.dirname(m.entry));
  return out.sort();
}

/** 绝对路径 → 显示路径（相对项目根；模块里的文件换成模块的显示前缀） */
export function displayPath(root: string, abs: string, modules: readonly ResolvedModule[]): string {
  for (const m of modules) {
    const rel = path.relative(m.dir, abs);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) return m.display + '/' + posix(rel);
  }
  return posix(path.relative(root, abs));
}

/** 把 source map 里的 sources 改写成显示路径（相对 mapDir），这样报错位置是“@aige/mod-xxx/src/a.ts:12” */
export function rewriteMapSources(mapText: string, root: string, mapDir: string, modules: readonly ResolvedModule[]): string {
  if (!modules.length || !mapText) return mapText;
  try {
    const m = JSON.parse(mapText) as { sources: string[] };
    const base = path.join(root, mapDir);
    m.sources = m.sources.map((s) => {
      if (/^[a-z-]+:/.test(s)) return s;
      const abs = path.resolve(base, s);
      const disp = displayPath(root, abs, modules);
      if (disp.startsWith('..')) return s;
      return posix(path.relative(base, path.join(root, disp)));
    });
    return JSON.stringify(m);
  } catch { return mapText; }
}
