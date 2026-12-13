import type { SimSummary } from './summary';

export interface SimTarget {
  source: 'outcomes' | 'values' | 'totals' | 'samples';
  name: string;
  min?: number;
  max?: number;
}

/** 对结局检查比例，对数值检查汇总里的平均值。缺少采样时不允许误判为达标。 */
export function evaluateTargets(summary: SimSummary, targets: SimTarget[]) {
  const checks = targets.map((target) => {
    const { source, name, min, max } = target;
    let actual: number | null = null;
    let reason: string | undefined;
    if (source === 'outcomes') {
      if (Object.hasOwn(summary.outcomes, name) && summary.runs) actual = summary.outcomes[name]!.count / summary.runs;
      else if (summary.runs && (name === 'timeout' || name === 'error')) actual = 0;
    } else {
      const row = Object.hasOwn(summary[source], name) ? summary[source][name] : undefined;
      if (row?.n) {
        actual = row.mean;
        if (source === 'values' && row.n !== summary.runs) reason = '只有 ' + row.n + '/' + summary.runs + ' 局上报了终值';
      }
    }
    if (actual === null || !Number.isFinite(actual)) {
      const alternatives = (['outcomes', 'totals', 'values', 'samples'] as const)
        .filter((key) => key !== source && Object.hasOwn(summary[key], name));
      reason = alternatives.length ? '同名指标在 ' + alternatives.join('、') + '，请核对 source 后重试' : '没有观测到该结局或指标，请检查名称和上报逻辑';
    }
    else if (!reason && ((min !== undefined && actual < min) || (max !== undefined && actual > max))) reason = '超出目标区间';
    return { ...target, actual, pass: !reason, reason };
  });
  const clean = summary.runs > 0 && !summary.scriptErrors.length && !summary.errors.length && !summary.outcomes.error?.count;
  return { pass: clean && checks.length > 0 && checks.every((c) => c.pass), clean, checks };
}
