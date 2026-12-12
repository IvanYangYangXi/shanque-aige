import { describe, expect, it } from 'vitest';
import { checkEvalExpr } from '../src/evalcheck';

describe('run_eval 静态检查（docs/07 第 8.3 节）', () => {
  it('允许只读表达式', () => {
    for (const e of [
      "get('Player','Score').value", "count('Coin')", "query('Coin').map(e => e.Transform.pos)",
      'time.elapsed > 1 ? input.move : watches', "find('Player')?.Transform.pos[0].toFixed(2)",
      'Math.max(1, 2) + Number("3")', "Object.keys(get('Player','Score'))", "events('pickup.collected').length",
      '[1, 2, 3].filter(x => x > 1).reduce((a, b) => a + b, 0)', '({ a: 1, b: [1, 2] })',
      "tables.get('tuning', 'player').speed", "tables.rows('tuning').length",
    ]) expect(checkEvalExpr(e), e).toEqual([]);
  });
  it('拒绝有副作用或危险的写法', () => {
    for (const e of [
      'a = 1', "get('P','Score').value = 3", 'x++', 'delete watches.a', 'new Date()', 'this', "import('fs')",
      'function () { return 1 }', 'query().map(e => { return e })', 'Math.random()', 'window', 'process.exit()',
      "query().map(e => e.constructor)", "[].push(1)", "get('P','S').toString.call(1)", '1; 2', 'eval("1")', 'Function("x")',
      "tables.set('tuning', 1)", "tables.get.call(1)",
    ]) expect(checkEvalExpr(e).length, e).toBeGreaterThan(0);
  });
  it('列号指向出错的位置', () => {
    expect(checkEvalExpr('1 + window')[0]!.col).toBe(5);
  });
});
