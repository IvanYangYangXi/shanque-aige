// 编辑器扩展的构建（docs/05 第 8 节）：模块的 editor/index.ts + 项目的 scripts/editor/**/*.ts 打成一个 bundle，
// 编辑器页面执行它来注册检视器、面板、手柄、工具和命令。编辑器扩展可以用 DOM（只在编辑器页面里跑），不做 lint。
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import type { Diagnostic } from './diagnostics';
import { resolveModules, type ResolvedModule } from './modules';

export interface EditorBundle {
  id: number;
  code: string;
  /** 参与构建的入口（显示路径） */
  sources: string[];
  diagnostics: Diagnostic[];
  status: 'ok' | 'failed';
}

const posix = (p: string) => p.split(path.sep).join('/');

async function listEditorScripts(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string) => {
    let items: import('node:fs').Dirent[];
    try { items = await fs.readdir(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const r = rel + '/' + it.name;
      if (it.isDirectory()) await walk(r);
      else if ((it.name.endsWith('.ts') || it.name.endsWith('.tsx')) && !it.name.endsWith('.d.ts')) out.push(r);
    }
  };
  await walk('scripts/editor');
  return out.sort();
}

export class EditorExtensionBuilder {
  current: EditorBundle | null = null;
  private lastHash = '';
  private nextId = 1;
  private running: Promise<EditorBundle> | null = null;

  constructor(private root: string, private engineHome?: string) {}

  async ensureBuilt(force = false): Promise<{ bundle: EditorBundle; rebuilt: boolean }> {
    while (this.running) await this.running.catch(() => {});
    const before = this.current;
    const p = this.build(force);
    this.running = p;
    try { const b = await p; return { bundle: b, rebuilt: b !== before }; } finally { if (this.running === p) this.running = null; }
  }

  private async build(force: boolean): Promise<EditorBundle> {
    const { modules, diagnostics } = await resolveModules(this.root, this.engineHome);
    const scripts = await listEditorScripts(this.root);
    const entries: { abs: string; display: string }[] = [
      ...modules.filter((m) => m.editorEntry).map((m) => ({ abs: m.editorEntry!, display: m.display + '/' + posix(path.relative(m.dir, m.editorEntry!)) })),
      ...scripts.map((r) => ({ abs: path.join(this.root, r), display: r })),
    ];
    // 哈希：入口和它们目录下的全部文件内容
    const texts: string[] = [JSON.stringify(diagnostics)];
    for (const m of modules) texts.push(m.name + '@' + m.dir);
    const dirs = new Set<string>([...modules.flatMap((m) => [path.dirname(m.entry), ...(m.editorEntry ? [path.dirname(m.editorEntry)] : [])]), path.join(this.root, 'scripts', 'editor')]);
    for (const d of dirs) texts.push(...(await readTree(d)));
    const hash = createHash('sha1').update(texts.join('\u0001')).digest('hex');
    if (!force && this.current && hash === this.lastHash) return this.current;
    this.lastHash = hash;
    const diags: Diagnostic[] = [...diagnostics];
    let code = '';
    if (entries.length) {
      const entryText = '// 由 Core 生成，不要手改\n' + entries.map((e) => 'import ' + JSON.stringify(posix(e.abs)) + ';').join('\n') + '\n';
      try {
        const r = await esbuild.build({
          absWorkingDir: this.root,
          stdin: { contents: entryText, resolveDir: this.root, sourcefile: 'editor-entry.ts', loader: 'ts' },
          bundle: true, format: 'iife', target: 'es2022', platform: 'browser', write: false, logLevel: 'silent', charset: 'utf8', keepNames: true,
          sourcemap: 'inline', sourcesContent: false, jsx: 'automatic',
          plugins: [modulePlugin(modules)],
        });
        code = r.outputFiles?.[0]?.text ?? '';
      } catch (e) {
        for (const m of (e as esbuild.BuildFailure).errors ?? [{ text: String((e as Error)?.message ?? e), location: null }]) {
          const loc = m.location;
          diags.push({ file: loc?.file ? posix(loc.file) : 'scripts/editor', line: loc?.line ?? 1, col: (loc?.column ?? 0) + 1, endLine: loc?.line ?? 1, endCol: (loc?.column ?? 0) + 1, severity: 'error', source: 'build', code: 'syntax', message: m.text });
        }
      }
    }
    const failed = diags.some((d) => d.severity === 'error');
    const bundle: EditorBundle = { id: this.nextId++, code: failed ? (this.current?.code ?? '') : code, sources: entries.map((e) => e.display), diagnostics: diags, status: failed ? 'failed' : 'ok' };
    this.current = bundle;
    return bundle;
  }
}

async function readTree(dir: string): Promise<string[]> {
  const out: string[] = [];
  let items: import('node:fs').Dirent[];
  try { items = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const it of items.sort((a, b) => a.name.localeCompare(b.name))) {
    const abs = path.join(dir, it.name);
    if (it.isDirectory()) { if (it.name !== 'node_modules') out.push(...(await readTree(abs))); }
    else if (/\.(ts|tsx)$/.test(it.name)) out.push(abs + '\u0000' + (await fs.readFile(abs, 'utf8').catch(() => '')));
  }
  return out;
}

function modulePlugin(modules: ResolvedModule[]): esbuild.Plugin {
  return {
    name: 'aige-editor-ext',
    setup(b) {
      b.onResolve({ filter: /^@aige\/(sdk|editor-sdk)$/ }, (a) => ({ path: a.path, namespace: 'aige-global' }));
      b.onResolve({ filter: /.*/ }, (a) => {
        const m = modules.find((x) => x.name === a.path);
        return m ? { path: m.entry } : undefined;
      });
      b.onLoad({ filter: /.*/, namespace: 'aige-global' }, (a) => ({ contents: 'module.exports = ' + (a.path === '@aige/sdk' ? '__aige_sdk' : '__aige_editor_sdk') + ';', loader: 'js' }));
    },
  };
}
