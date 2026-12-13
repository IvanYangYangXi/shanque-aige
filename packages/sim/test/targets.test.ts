import { expect, it } from 'vitest';
import { evaluateTargets } from '../src/targets';
import { summarize } from '../src/summary';
import type { SimRunResult } from '../src/run';

function run(outcome: string, value: number): SimRunResult {
  return { outcome, duration: 10, totals: { moves: 4 }, values: { gold: value }, samples: { delay: [1, 3] },
    botActions: {}, by: {}, watches: {}, scriptErrors: [], speed: 1, setupMs: 1 } as unknown as SimRunResult;
}

it('解谜结局、经营终值、步数与采样均值使用同一接口', () => {
  const result = evaluateTargets(summarize([run('solved', 10), run('retry', 20)]), [
    { source: 'outcomes', name: 'solved', min: 0.5 }, { source: 'values', name: 'gold', min: 15, max: 15 },
    { source: 'totals', name: 'moves', max: 4 }, { source: 'samples', name: 'delay', max: 2 },
    { source: 'outcomes', name: 'timeout', max: 0 },
  ]);
  expect(result.checks.map((c) => c.actual)).toEqual([0.5, 15, 4, 2, 0]);
  expect(result.pass).toBe(true);
});

it('拼错指标、终值缺样、脚本报错和不达标时拒绝通过', () => {
  const s = summarize([run('done', 3), run('done', 5)]);
  const target = { source: 'values' as const, name: 'gold', min: 0 };
  expect(evaluateTargets(s, [{ ...target, name: 'missing' }]).pass).toBe(false);
  expect(evaluateTargets(s, [{ ...target, min: 5 }]).pass).toBe(false);
  expect(evaluateTargets(s, [{ ...target, name: 'moves' }]).checks[0]?.reason).toContain('totals');
  s.values.gold!.n = 1;
  expect(evaluateTargets(s, [target]).pass).toBe(false);
  s.values.gold!.n = 2;
  s.scriptErrors.push({} as never);
  expect(evaluateTargets(s, [target]).pass).toBe(false);
});
