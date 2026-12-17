// 类型检查（docs/04 第 13.4 节第 7 步）：子进程运行引擎自带的 TypeScript 7，只报告不阻止。
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Diagnostic } from './diagnostics';
import { resolveModules } from './modules';

/** 引擎构建出来的 SDK 类型声明 */
export function sdkTypesPath(engineHome: string): string {
  return path.join(engineHome, 'packages', 'sdk', 'dist', 'types', 'index.d.ts');
}

export function tscPath(engineHome: string): string | null {
  try {
    const req = createRequire(path.join(engineHome, 'package.json'));
    const p = path.join(path.dirname(req.resolve('typescript/package.json')), 'bin', 'tsc');
    return existsSync(p) ? p : null;
  } catch { return null; }
}

/** 生成 .aige/tsconfig.base.json：把 @aige/sdk 指向引擎的类型声明 */
export async function writeTsconfigBase(root: string, engineHome: string): Promise<void> {
  // project.json 引用的模块：@aige/mod-xxx 指到模块的入口源码（docs/04 第 13.11 节）
  const mods = (await resolveModules(root, engineHome).catch(() => ({ modules: [] }))).modules;
  const paths: Record<string, string[]> = { '@aige/sdk': [sdkTypesPath(engineHome).split(path.sep).join('/')] };
  for (const m of mods) paths[m.name] = [m.entry.split(path.sep).join('/')];
  const cfg = {
    compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', lib: ['ES2022', 'DOM', 'DOM.Iterable'], types: [],
      strict: true, noEmit: true, skipLibCheck: true, allowImportingTsExtensions: true, isolatedModules: true,
      paths,
    },
    include: ['../scripts/**/*.ts'],
    exclude: ['../scripts/editor/**'],
  };
  const file = path.join(root, '.aige', 'tsconfig.base.json');
  const text = JSON.stringify(cfg, null, 2) + '\n';
  const old = await fs.readFile(file, 'utf8').catch(() => null);
  if (old === text) return;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
}

/** 解析 tsc --pretty false 的输出：scripts/a.ts(3,10): error TS2304: Cannot find name 'x'. */
export function parseTscOutput(text: string, root: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/.exec(line);
    if (!m) { if (out.length && /^\s+/.test(line)) out[out.length - 1]!.message += ' ' + line.trim(); continue; }
    let file = m[1]!.replace(/\\/g, '/');
    if (path.isAbsolute(file)) file = path.relative(root, file).split(path.sep).join('/');
    const ln = Number(m[2]), col = Number(m[3]);
    out.push({ file, line: ln, col, endLine: ln, endCol: col, severity: m[4] === 'warning' ? 'warning' : 'error', source: 'ts', code: m[5]!, message: m[6]! });
  }
  return out;
}

export class TypeChecker {
  private proc: ChildProcess | null = null;
  constructor(private root: string, private engineHome: string) {}

  /** 新一轮开始时取消上一轮 */
  async run(): Promise<{ diagnostics: Diagnostic[]; ok: boolean; message?: string }> {
    this.cancel();
    const tsc = tscPath(this.engineHome);
    if (!tsc) return { diagnostics: [], ok: false, message: '找不到 TypeScript（引擎目录下的 node_modules/typescript）' };
    await writeTsconfigBase(this.root, this.engineHome);
    return new Promise((resolve) => {
      const p = spawn(process.execPath, [tsc, '-p', path.join('.aige', 'tsconfig.base.json'), '--noEmit', '--pretty', 'false'], { cwd: this.root, windowsHide: true });
      this.proc = p;
      let buf = '';
      p.stdout?.on('data', (d) => { buf += d.toString(); });
      p.stderr?.on('data', (d) => { buf += d.toString(); });
      p.on('error', (e) => resolve({ diagnostics: [], ok: false, message: e.message }));
      p.on('close', (code, signal) => {
        if (this.proc === p) this.proc = null;
        if (signal) { resolve({ diagnostics: [], ok: false, message: '已取消' }); return; }
        const diags = parseTscOutput(buf, this.root).filter((d) => d.file.startsWith('scripts/'));
        resolve({ diagnostics: diags, ok: code === 0 || diags.length > 0, message: code !== 0 && !diags.length ? buf.slice(0, 500) : undefined });
      });
    });
  }

  cancel(): void {
    if (this.proc) { this.proc.kill(); this.proc = null; }
  }
}