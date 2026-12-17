// 脚本 lint（docs/04 第 13.6.1 节）：oxc-parser 解析 TS 源码，带简单的作用域分析，
// 只检查当前文件里没有声明过的全局名字（局部变量叫 window 不会误报）。
import path from 'node:path';
import { parseSync } from 'oxc-parser';
import { LineIndex, type Diagnostic } from './diagnostics';

type Node = { type: string; start: number; end: number; [k: string]: any };

const DOM_GLOBALS = new Set(['window', 'document', 'navigator', 'location', 'localStorage', 'sessionStorage', 'indexedDB', 'fetch', 'XMLHttpRequest', 'WebSocket', 'Worker', 'Image', 'Audio', 'alert', 'requestAnimationFrame', 'cancelAnimationFrame', 'globalThis', 'self', 'process', 'require', 'Buffer', 'global']);
const TIMERS = new Set(['setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'requestIdleCallback', 'clearTimeout', 'clearInterval']);
const ALIAS_GUARDED = new Set(['Math', 'Date', 'performance']);
const DEFINERS = new Set(['defineComponent', 'defineSystem']);
const STATE_CTORS = new Set(['Map', 'Set', 'WeakMap', 'WeakSet', 'Array', 'Object']);

export interface LintRule { code: string; severity: 'error' | 'warning'; hint: string }
export const LINT_RULES: Record<string, LintRule> = {
  'aige/no-restricted-import': { code: 'aige/no-restricted-import', severity: 'error', hint: '引擎能力只从 @aige/sdk 取；距离之类的数学直接计算，例如 Math.hypot(dx, dz)' },
  'aige/no-dom': { code: 'aige/no-dom', severity: 'error', hint: '浏览器能力用 SDK 的 http.fetch / http.socket 或 web.current()?.window；无头时 web.current() 为 null' },
  'aige/no-math-random': { code: 'aige/no-math-random', severity: 'error', hint: '用 rng.next() / rng.range()（可复现）' },
  'aige/no-date-now': { code: 'aige/no-date-now', severity: 'error', hint: '游戏时间用 time.elapsed；浏览器真实毫秒用 clock.now()' },
  'aige/no-global-alias': { code: 'aige/no-global-alias', severity: 'error', hint: '直接写 Math.xxx，不要把 Math、Date、performance 赋值给变量或当参数传递' },
  'aige/no-timers': { code: 'aige/no-timers', severity: 'error', hint: '模拟倒计时减 dt；真实延时用 clock.after(ms, fn)，dispose 时取消' },
  'aige/no-eval': { code: 'aige/no-eval', severity: 'error', hint: '不能动态执行代码' },
  'aige/define-at-top-level': { code: 'aige/define-at-top-level', severity: 'error', hint: '把 defineComponent / defineSystem 放到文件顶层' },
  'aige/no-console': { code: 'aige/no-console', severity: 'warning', hint: '用 debug.log（带文件行号）' },
  'aige/no-module-state': { code: 'aige/no-module-state', severity: 'warning', hint: '状态放组件里；热重载后模块变量会重置' },
};

class Scope {
  names = new Set<string>();
  constructor(readonly parent: Scope | null) {}
  has(n: string): boolean { return this.names.has(n) || (this.parent?.has(n) ?? false); }
}

/** 收集绑定模式里的名字（a、{ a, b: c }、[a, ...b]、a = 1） */
function patternNames(p: Node | null, out: string[] = []): string[] {
  if (!p) return out;
  switch (p.type) {
    case 'Identifier': out.push(p.name); break;
    case 'ObjectPattern': for (const pr of p.properties) patternNames(pr.type === 'RestElement' ? pr.argument : pr.value, out); break;
    case 'ArrayPattern': for (const el of p.elements) patternNames(el, out); break;
    case 'RestElement': patternNames(p.argument, out); break;
    case 'AssignmentPattern': patternNames(p.left, out); break;
    case 'TSParameterProperty': patternNames(p.parameter, out); break;
  }
  return out;
}

const isFn = (n: Node) => n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression';

/** 把一个作用域里直接声明的名字加进去；var 往上提到函数作用域（这里简单处理：也算在当前块） */
function hoist(stmts: Node[], scope: Scope, fnScope: Scope): void {
  const visitVar = (n: Node | null): void => {
    if (!n || typeof n !== 'object') return;
    if (isFn(n) || n.type === 'ClassDeclaration' || n.type === 'ClassExpression') return;
    if (n.type === 'VariableDeclaration' && n.kind === 'var') for (const d of n.declarations) for (const x of patternNames(d.id)) fnScope.names.add(x);
    for (const k of Object.keys(n)) {
      if (k === 'type' || k === 'start' || k === 'end') continue;
      const v = n[k];
      if (Array.isArray(v)) v.forEach((c) => c && typeof c === 'object' && c.type && visitVar(c));
      else if (v && typeof v === 'object' && v.type) visitVar(v);
    }
  };
  for (let s of stmts) {
    if (!s) continue;
    if ((s.type === 'ExportNamedDeclaration' || s.type === 'ExportDefaultDeclaration') && s.declaration) s = s.declaration;
    if (s.type === 'VariableDeclaration') { if (s.kind !== 'var') for (const d of s.declarations) for (const x of patternNames(d.id)) scope.names.add(x); }
    else if ((s.type === 'FunctionDeclaration' || s.type === 'ClassDeclaration' || s.type === 'TSEnumDeclaration' || s.type === 'TSModuleDeclaration') && s.id?.name) scope.names.add(s.id.name);
    else if (s.type === 'ImportDeclaration') for (const sp of s.specifiers ?? []) scope.names.add(sp.local.name);
    visitVar(s);
  }
}

export interface LintResult { diagnostics: Diagnostic[]; parseOk: boolean }

/** 检查一个脚本文件。file 是相对项目根目录的路径（scripts/xxx.ts） */
export interface LintOptions {
  /** 相对导入必须留在这个目录里（默认 scripts/，且不能进 scripts/editor/）；模块文件是模块自己的目录 */
  scope?: string;
  /** 允许的包名导入（@aige/sdk 总是允许）：project.json 里声明的模块 */
  packages?: ReadonlySet<string>;
}

export function lintScript(file: string, text: string, opts: LintOptions = {}): LintResult {
  const out: Diagnostic[] = [];
  const res = parseSync(file, text, { sourceType: 'module', lang: 'ts' } as never);
  const li = new LineIndex(text);
  if (res.errors.length) return { diagnostics: [], parseOk: false };
  const report = (code: keyof typeof LINT_RULES, node: { start: number; end: number }, message: string) => {
    const r = LINT_RULES[code]!;
    const a = li.pos(node.start), b = li.pos(node.end);
    out.push({ file, line: a.line, col: a.col, endLine: b.line, endCol: b.col, severity: r.severity, source: 'lint', code, message, hint: r.hint, snippet: li.lineText(a.line).trim().slice(0, 200) });
  };

  const program = res.program as unknown as Node;
  // ---- 导入 ----
  const fileDir = path.posix.dirname(file);
  const checkSource = (src: Node, stmt: Node) => {
    const spec = String(src.value);
    if (spec === '@aige/sdk' || opts.packages?.has(spec)) return;
    const scope = opts.scope ?? 'scripts/';
    if (spec.startsWith('./') || spec.startsWith('../')) {
      const resolved = path.posix.normalize(path.posix.join(fileDir, spec));
      if (resolved.startsWith(scope) && !resolved.startsWith('scripts/editor/')) return;
      report('aige/no-restricted-import', stmt, '脚本只能导入 ' + scope + ' 里的文件，不能导入 ' + spec);
      return;
    }
    report('aige/no-restricted-import', stmt, '脚本只能从 @aige/sdk' + (opts.packages?.size ? ' 和 project.json 声明的模块' : '') + ' 导入，不能导入 ' + spec);
  };
  for (const s of program.body as Node[]) {
    if ((s.type === 'ImportDeclaration' || s.type === 'ExportAllDeclaration' || s.type === 'ExportNamedDeclaration') && s.source) checkSource(s.source, s);
    else if (s.type === 'TSImportEqualsDeclaration') report('aige/no-restricted-import', s, '脚本只能从 @aige/sdk 导入');
    // 顶层状态
    let d = s;
    if (d.type === 'ExportNamedDeclaration' && d.declaration) d = d.declaration;
    if (d.type === 'VariableDeclaration') {
      if (d.kind === 'let' || d.kind === 'var') report('aige/no-module-state', d, '顶层的 ' + d.kind + ' 是模块级状态，热重载后会重置');
      else for (const dec of d.declarations) {
        let init = dec.init;
        while (init && (init.type === 'TSAsExpression' || init.type === 'TSSatisfiesExpression')) init = init.expression;
        if (init && (init.type === 'ArrayExpression' || init.type === 'ObjectExpression' || (init.type === 'NewExpression' && init.callee.type === 'Identifier' && STATE_CTORS.has(init.callee.name)))) {
          report('aige/no-module-state', dec, '顶层用数组、对象或 new ' + (init.callee?.name ?? '') + ' 初始化的 const 是模块级状态，热重载后会重置');
        }
      }
    }
  }

  // ---- 作用域遍历 ----
  const SKIP = new Set(['type', 'start', 'end', 'decorators', 'typeAnnotation', 'returnType', 'typeParameters', 'typeArguments', 'superTypeArguments', 'implements']);
  let fnDepth = 0, blockDepth = 0;
  const globalRef = (id: Node, parent: Node | null, grand: Node | null) => {
    const name = id.name as string;
    // Math / Date / performance 的成员访问
    if (ALIAS_GUARDED.has(name)) {
      if (parent?.type === 'MemberExpression' && parent.object === id) {
        const prop = parent.computed ? (parent.property.type === 'Literal' ? String(parent.property.value) : null) : parent.property.name;
        if (name === 'Math' && (prop === 'random' || (parent.computed && prop === null))) { report('aige/no-math-random', parent, '逻辑里禁止使用 Math.random'); return; }
        if ((name === 'Date' || name === 'performance') && (prop === 'now' || (parent.computed && prop === null))) { report('aige/no-date-now', parent, '逻辑里禁止使用 ' + name + '.now'); return; }
        return;
      }
      if (name === 'Date' && (parent?.type === 'NewExpression' || parent?.type === 'CallExpression') && parent.callee === id) {
        if (parent.type === 'CallExpression' || parent.arguments.length === 0) report('aige/no-date-now', parent, parent.type === 'CallExpression' ? 'Date() 返回当前时间，逻辑里禁止使用' : '不带参数的 new Date() 是当前时间，逻辑里禁止使用');
        return;
      }
      if (name === 'Math' && parent?.type === 'VariableDeclarator' && parent.init === id && parent.id.type === 'ObjectPattern' && parent.id.properties.some((p: Node) => p.type !== 'RestElement' && (p.key?.name === 'random' || p.key?.value === 'random'))) {
        report('aige/no-math-random', parent, '逻辑里禁止使用 Math.random（解构写法）');
        return;
      }
      report('aige/no-global-alias', id, '不能把 ' + name + ' 赋值给变量或当参数传递');
      return;
    }
    if (name === 'console') { report('aige/no-console', parent?.type === 'MemberExpression' ? parent : id, 'console 会被转到 debug.log，建议直接用 debug.log'); return; }
    if (name === 'eval') { report('aige/no-eval', id, '禁止使用 eval'); return; }
    if (name === 'Function') { report('aige/no-eval', parent && (parent.type === 'NewExpression' || parent.type === 'CallExpression') ? parent : id, '禁止用 Function 动态创建函数'); return; }
    if (name === 'require' && parent?.type === 'CallExpression' && parent.callee === id) { report('aige/no-restricted-import', parent, '脚本不能用 require()，只能从 @aige/sdk 导入'); return; }
    if (TIMERS.has(name)) { report('aige/no-timers', id, '逻辑里禁止使用 ' + name); return; }
    if (DOM_GLOBALS.has(name) || /^HTML\w*Element$/.test(name)) { report('aige/no-dom', id, '脚本不能使用 ' + name + '（无头模拟里没有）'); return; }
    void grand;
  };

  const visit = (n: Node | null, scope: Scope, fnScope: Scope, parent: Node | null, grand: Node | null): void => {
    if (!n || typeof n !== 'object' || !n.type) return;
    const t = n.type;
    if (t.startsWith('TS')) {
      if (t === 'TSAsExpression' || t === 'TSSatisfiesExpression' || t === 'TSNonNullExpression' || t === 'TSTypeAssertion' || t === 'TSInstantiationExpression') visit(n.expression, scope, fnScope, n, parent);
      else if (t === 'TSEnumDeclaration') for (const m of n.body?.members ?? n.members ?? []) visit(m.initializer, scope, fnScope, n, parent);
      return;
    }
    switch (t) {
      case 'Identifier':
        if (!scope.has(n.name)) globalRef(n, parent, grand);
        return;
      case 'ImportDeclaration': case 'ExportAllDeclaration': return;
      case 'ExportNamedDeclaration': if (n.declaration) visit(n.declaration, scope, fnScope, n, parent); return;
      case 'ImportExpression': report('aige/no-restricted-import', n, '脚本不能用 import() 动态导入'); return;
      case 'MemberExpression':
        visit(n.object, scope, fnScope, n, parent);
        if (n.computed) visit(n.property, scope, fnScope, n, parent);
        return;
      case 'Property':
        if (n.computed) visit(n.key, scope, fnScope, n, parent);
        visit(n.value, scope, fnScope, n, parent);
        return;
      case 'MethodDefinition': case 'PropertyDefinition': case 'AccessorProperty':
        if (n.computed) visit(n.key, scope, fnScope, n, parent);
        visit(n.value, scope, fnScope, n, parent);
        return;
      case 'LabeledStatement': visit(n.body, scope, fnScope, n, parent); return;
      case 'BreakStatement': case 'ContinueStatement': return;
      case 'MetaProperty': return;
      case 'CallExpression':
        if (n.callee.type === 'Identifier' && DEFINERS.has(n.callee.name) && (fnDepth > 0 || blockDepth > 0)) report('aige/define-at-top-level', n, n.callee.name + ' 必须在文件顶层调用');
        break;
      case 'VariableDeclarator':
        // 声明的名字已经提升；只访问默认值和初始值
        visitPatternDefaults(n.id, scope, fnScope, n);
        visit(n.init, scope, fnScope, n, parent);
        return;
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression': {
        const fs = new Scope(scope);
        if (t === 'FunctionExpression' && n.id?.name) fs.names.add(n.id.name);
        for (const p of n.params ?? []) for (const x of patternNames(p)) fs.names.add(x);
        fnDepth++;
        for (const p of n.params ?? []) visitPatternDefaults(p, fs, fs, n);
        if (n.body?.type === 'BlockStatement' || n.body?.type === 'FunctionBody') { hoist(n.body.body, fs, fs); for (const s of n.body.body) visit(s, fs, fs, n.body, n); }
        else visit(n.body, fs, fs, n, parent);
        fnDepth--;
        return;
      }
      case 'ClassDeclaration': case 'ClassExpression': {
        const cs = new Scope(scope);
        if (n.id?.name) cs.names.add(n.id.name);
        visit(n.superClass, scope, fnScope, n, parent);
        fnDepth++;
        for (const m of n.body.body) visit(m, cs, fnScope, n.body, n);
        fnDepth--;
        return;
      }
      case 'BlockStatement': case 'StaticBlock': {
        const bs = new Scope(scope);
        hoist(n.body, bs, fnScope);
        blockDepth++;
        for (const s of n.body) visit(s, bs, fnScope, n, parent);
        blockDepth--;
        return;
      }
      case 'ForStatement': case 'ForInStatement': case 'ForOfStatement': {
        const bs = new Scope(scope);
        const init = n.init ?? n.left;
        if (init?.type === 'VariableDeclaration') for (const d of init.declarations) for (const x of patternNames(d.id)) bs.names.add(x);
        blockDepth++;
        for (const k of ['init', 'test', 'update', 'left', 'right', 'body']) visit(n[k], bs, fnScope, n, parent);
        blockDepth--;
        return;
      }
      case 'CatchClause': {
        const cs = new Scope(scope);
        for (const x of patternNames(n.param)) cs.names.add(x);
        visit(n.body, cs, fnScope, n, parent);
        return;
      }
      case 'SwitchStatement': case 'IfStatement': case 'WhileStatement': case 'DoWhileStatement': case 'TryStatement':
        blockDepth++;
        for (const k of Object.keys(n)) if (!SKIP.has(k)) visitChild(n[k], scope, fnScope, n, parent);
        blockDepth--;
        return;
    }
    for (const k of Object.keys(n)) if (!SKIP.has(k)) visitChild(n[k], scope, fnScope, n, parent);
  };
  const visitChild = (v: unknown, scope: Scope, fnScope: Scope, n: Node, parent: Node | null) => {
    if (Array.isArray(v)) for (const c of v) visit(c as Node, scope, fnScope, n, parent);
    else if (v && typeof v === 'object' && (v as Node).type) visit(v as Node, scope, fnScope, n, parent);
  };
  const visitPatternDefaults = (p: Node | null, scope: Scope, fnScope: Scope, parent: Node): void => {
    if (!p) return;
    if (p.type === 'AssignmentPattern') { visitPatternDefaults(p.left, scope, fnScope, p); visit(p.right, scope, fnScope, p, parent); }
    else if (p.type === 'ObjectPattern') for (const pr of p.properties) { if (pr.type === 'RestElement') visitPatternDefaults(pr.argument, scope, fnScope, p); else { if (pr.computed) visit(pr.key, scope, fnScope, pr, p); visitPatternDefaults(pr.value, scope, fnScope, pr); } }
    else if (p.type === 'ArrayPattern') for (const el of p.elements) visitPatternDefaults(el, scope, fnScope, p);
    else if (p.type === 'RestElement') visitPatternDefaults(p.argument, scope, fnScope, p);
  };

  const top = new Scope(null);
  hoist(program.body as Node[], top, top);
  for (const s of program.body as Node[]) visit(s, top, top, program, null);
  return { diagnostics: out, parseOk: true };
}
