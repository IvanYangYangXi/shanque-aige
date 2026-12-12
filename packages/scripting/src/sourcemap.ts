// 把 bundle 里的位置映射回脚本源文件（docs/04 第 13.7 节）。行和列都从 1 开始，路径相对项目根目录。
import path from 'node:path';
import { originalPositionFor, TraceMap } from '@jridgewell/trace-mapping';

export interface MappedPos { file: string; line: number; col: number; name?: string | null }

export class BundleMap {
  private tm: TraceMap;
  /**
   * @param mapText  esbuild 生成的 source map
   * @param mapDir   source map 里 sources 相对的目录（相对项目根，例如 .aige/scripts）
   */
  constructor(mapText: string, private mapDir: string) {
    this.tm = new TraceMap(mapText);
  }

  /** bundle 的行列（从 1 开始）→ 源文件行列；落在 SDK 桩或者生成的入口文件里时返回 null */
  map(line: number, col: number): MappedPos | null {
    const p = originalPositionFor(this.tm, { line, column: Math.max(0, col - 1) });
    if (!p.source || p.line == null) return null;
    const file = path.posix.normalize(path.posix.join(this.mapDir, p.source.replace(/\\/g, '/')));
    // 项目脚本，或者 project.json 引用的模块（显示路径见 modules.ts 的 displayPath）
    if (!file.startsWith('scripts/') && !file.startsWith('@aige/mod-') && !file.startsWith('modules/')) return null;
    return { file, line: p.line, col: (p.column ?? 0) + 1, name: p.name };
  }
}

export interface StackFrame { fn: string; file: string; line: number; col: number }

/** 解析 V8 风格的调用栈（"at fn (file:line:col)" 或 "at file:line:col"） */
export function parseStack(stack: string): StackFrame[] {
  const out: StackFrame[] = [];
  for (const raw of stack.split('\n')) {
    const m = /^\s*at (?:(.*?) \()?(.*?):(\d+):(\d+)\)?\s*$/.exec(raw);
    if (!m) continue;
    out.push({ fn: m[1] ?? '', file: m[2]!, line: Number(m[3]), col: Number(m[4]) });
  }
  return out;
}

export interface MappedStack {
  /** 第一个落在 scripts/ 里的栈帧 */
  top: MappedPos | null;
  /** 映射后的栈（最多 8 帧，引擎内部的帧折叠成“(引擎)”） */
  frames: string[];
}

/** 映射整段调用栈：bundleName 是 bundle 在栈里的文件名（例如 aige-scripts/build-12.js） */
export function mapStack(stack: string, bundleName: string, map: BundleMap | null, lineOffset = 0): MappedStack {
  const frames: string[] = [];
  let top: MappedPos | null = null;
  for (const f of parseStack(stack)) {
    let label = '(引擎)';
    if (map && (f.file === bundleName || f.file.endsWith('/' + bundleName))) {
      const p = map.map(f.line - lineOffset, f.col);
      if (p) {
        top ??= p;
        label = p.file + ':' + p.line + ':' + p.col + (f.fn ? ' ' + f.fn : '');
      }
    }
    if (label === '(引擎)' && frames[frames.length - 1] === '(引擎)') continue;
    frames.push(label);
    if (frames.length >= 8) break;
  }
  return { top, frames };
}
