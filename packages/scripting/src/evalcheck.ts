// run_eval 表达式的静态检查（docs/07 第 8.3 节）：只接受单个只读表达式。
import { parseSync } from 'oxc-parser';

type Node = { type: string; start: number; end: number; [k: string]: any };

export const EVAL_NAMES = new Set(['find', 'get', 'query', 'count', 'time', 'input', 'events', 'watches', 'metrics', 'tables', 'camera', 'Math', 'Object', 'JSON', 'Number', 'String', 'Array', 'undefined', 'NaN', 'Infinity']);
const METHODS = new Set(['map', 'filter', 'find', 'findIndex', 'some', 'every', 'reduce', 'slice', 'includes', 'indexOf', 'join', 'at', 'flat', 'toFixed', 'toString', 'keys', 'values', 'entries']);
const STATIC_CALLS: Record<string, Set<string>> = {
  Object: new Set(['keys', 'values', 'entries']),
  JSON: new Set(['stringify']),
  Array: new Set(['isArray']),
  // 运行中的配表数据（只读副本）：tables.get(表, id)、tables.rows(表)
  tables: new Set(['get', 'rows']),
};
const FORBIDDEN_PROPS = new Set(['constructor', '__proto__', 'prototype', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__']);

export interface EvalIssue { col: number; reason: string }

/** 返回问题列表；为空表示可以求值 */
export function checkEvalExpr(expr: string): EvalIssue[] {
  if (typeof expr !== 'string' || !expr.trim()) return [{ col: 1, reason: '表达式不能为空' }];
  if (expr.length > 2000) return [{ col: 2001, reason: '表达式不能超过 2000 个字符' }];
  const src = '(' + expr + '\n)';
  const res = parseSync('eval.js', src, { sourceType: 'script', lang: 'js' } as never);
  if (res.errors.length) {
    const e = res.errors[0] as { message: string; labels?: { start: number }[] };
    return [{ col: Math.max(1, (e.labels?.[0]?.start ?? 1)), reason: '语法错误：' + e.message }];
  }
  const body = (res.program as unknown as Node).body as Node[];
  if (body.length !== 1 || body[0]!.type !== 'ExpressionStatement') return [{ col: 1, reason: '只接受单个表达式，不能有语句' }];
  const issues: EvalIssue[] = [];
  const bad = (n: Node, reason: string) => issues.push({ col: Math.max(1, n.start), reason });
  const propName = (m: Node): string | null => (m.computed ? (m.property.type === 'Literal' ? String(m.property.value) : null) : m.property.name);

  const visit = (n: Node | null, locals: Set<string>): void => {
    if (!n || typeof n !== 'object') return;
    switch (n.type) {
      case 'Literal': case 'TemplateElement': return;
      case 'Identifier':
        if (!locals.has(n.name) && !EVAL_NAMES.has(n.name)) bad(n, '不能使用名字 ' + n.name + '（可用：find、get、query、count、time、input、events、watches、metrics、tables、camera、Math 等）');
        return;
      case 'ParenthesizedExpression': visit(n.expression, locals); return;
      case 'TemplateLiteral': for (const e of n.expressions) visit(e, locals); return;
      case 'ArrayExpression': for (const e of n.elements) visit(e, locals); return;
      case 'ObjectExpression':
        for (const p of n.properties) {
          if (p.type === 'SpreadElement') { visit(p.argument, locals); continue; }
          if (p.kind !== 'init' || p.method) { bad(p, '对象字面量里不能定义方法或 getter / setter'); continue; }
          if (p.computed) visit(p.key, locals);
          visit(p.value, locals);
        }
        return;
      case 'SpreadElement': visit(n.argument, locals); return;
      case 'UnaryExpression': if (n.operator === 'delete') { bad(n, '不能用 delete'); return; } visit(n.argument, locals); return;
      case 'BinaryExpression': case 'LogicalExpression': visit(n.left, locals); visit(n.right, locals); return;
      case 'ConditionalExpression': visit(n.test, locals); visit(n.consequent, locals); visit(n.alternate, locals); return;
      case 'SequenceExpression': for (const e of n.expressions) visit(e, locals); return;
      case 'ChainExpression': visit(n.expression, locals); return;
      case 'MemberExpression': {
        const p = propName(n);
        if (p !== null && FORBIDDEN_PROPS.has(p)) { bad(n.property, '不能访问 ' + p); return; }
        if (n.object.type === 'Identifier' && n.object.name === 'Math' && p === 'random') { bad(n, '不能使用 Math.random'); return; }
        visit(n.object, locals);
        if (n.computed) visit(n.property, locals);
        return;
      }
      case 'CallExpression': {
        const c = n.callee.type === 'ChainExpression' ? n.callee.expression : n.callee;
        if (c.type === 'Identifier') {
          if (!['find', 'get', 'query', 'count', 'events', 'Number', 'String'].includes(c.name) && !locals.has(c.name)) { bad(c, '不能调用 ' + c.name); return; }
        } else if (c.type === 'MemberExpression') {
          const p = propName(c);
          const obj = c.object;
          if (obj.type === 'Identifier' && obj.name === 'Math' && !locals.has('Math')) { if (p === null || p === 'random') { bad(c, '不能使用 Math.random'); return; } }
          else if (obj.type === 'Identifier' && STATIC_CALLS[obj.name] && !locals.has(obj.name)) { if (p === null || !STATIC_CALLS[obj.name]!.has(p)) { bad(c, '不能调用 ' + obj.name + '.' + p); return; } }
          else if (p === null || !METHODS.has(p)) { bad(c.property, '只能调用只读方法：' + [...METHODS].join('、') + '（' + (p ?? '计算属性') + ' 不允许）'); return; }
          visit(c, locals);
        } else { bad(c, '只能调用命名函数或只读方法'); return; }
        for (const a of n.arguments) visit(a, locals);
        return;
      }
      case 'ArrowFunctionExpression': {
        if (!n.expression || n.body.type === 'BlockStatement' || n.body.type === 'FunctionBody') { bad(n, '箭头函数只能用简写形式，例如 e => e.Transform.pos'); return; }
        if (n.async) { bad(n, '不能用 async'); return; }
        const inner = new Set(locals);
        for (const p of n.params) { if (p.type !== 'Identifier') { bad(p, '箭头函数参数只能是简单名字'); return; } inner.add(p.name); }
        visit(n.body, inner);
        return;
      }
      case 'AssignmentExpression': bad(n, '不能赋值'); return;
      case 'UpdateExpression': bad(n, '不能用 ++ / --'); return;
      case 'NewExpression': bad(n, '不能用 new'); return;
      case 'ThisExpression': bad(n, '不能用 this'); return;
      case 'ImportExpression': bad(n, '不能用 import()'); return;
      case 'FunctionExpression': bad(n, '不能定义 function，改用简写箭头函数'); return;
      case 'TaggedTemplateExpression': bad(n, '不能用带标签的模板字符串'); return;
      case 'AwaitExpression': case 'YieldExpression': bad(n, '不能用 await / yield'); return;
      case 'ClassExpression': bad(n, '不能定义 class'); return;
      default: bad(n, '不允许的写法：' + n.type);
    }
  };
  visit(body[0]!.expression, new Set());
  return issues;
}