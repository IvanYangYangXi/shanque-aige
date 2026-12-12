// 全量校验（project_validate，docs/07）：校验器注册接口 + 内置校验器。
// 其他模块（脚本类型检查、资产规范检查等）用 registerValidator 接进来，project_validate 会一起运行。
import { getComponentDef, normalizeComponent, type EntityData } from '@aige/core';
import type { ProjectService } from './project';

export interface ValidationIssue {
  severity: 'error' | 'warning';
  /** 出问题的文件（相对项目根目录） */
  file: string;
  /** 文件里的位置，例如 Player.Health.max、monsters[slime].hp */
  path: string;
  reason: string;
}

export interface Validator {
  /** 唯一 id，例如 scenes、tables、scripts */
  id: string;
  label: string;
  run(project: ProjectService): Promise<ValidationIssue[]>;
}

const registry = new Map<string, Validator>();

/** 注册（或替换同名的）校验器 */
export function registerValidator(v: Validator): void {
  registry.set(v.id, v);
}

export function listValidators(): { id: string; label: string }[] {
  return [...registry.values()].map((v) => ({ id: v.id, label: v.label }));
}

export interface ValidateReport {
  errors: number;
  warnings: number;
  validators: { id: string; label: string; errors: number; warnings: number; ms: number; failed?: string }[];
  issues: (ValidationIssue & { validator: string })[];
  truncated: boolean;
}

/** 运行全部（或指定的）校验器。单个校验器抛错不影响其他校验器 */
export async function validateProject(p: ProjectService, only?: string[], limit = 200): Promise<ValidateReport> {
  const all: (ValidationIssue & { validator: string })[] = [];
  const validators: ValidateReport['validators'] = [];
  for (const v of registry.values()) {
    if (only?.length && !only.includes(v.id)) continue;
    const t0 = Date.now();
    try {
      const list = await v.run(p);
      all.push(...list.map((i) => ({ ...i, validator: v.id })));
      validators.push({ id: v.id, label: v.label, errors: list.filter((i) => i.severity === 'error').length, warnings: list.filter((i) => i.severity === 'warning').length, ms: Date.now() - t0 });
    } catch (e) {
      all.push({ validator: v.id, severity: 'error', file: '', path: v.id, reason: '校验器出错：' + (e as Error).message });
      validators.push({ id: v.id, label: v.label, errors: 1, warnings: 0, ms: Date.now() - t0, failed: (e as Error).message });
    }
  }
  all.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1) || a.file.localeCompare(b.file));
  return {
    errors: all.filter((i) => i.severity === 'error').length,
    warnings: all.filter((i) => i.severity === 'warning').length,
    validators, issues: all.slice(0, limit), truncated: all.length > limit,
  };
}

/** 检查一个实体的组件：Schema（类型、范围、未知字段）和 assetRef 引用 */
export function checkEntity(p: ProjectService, e: EntityData, file: string, out: ValidationIssue[], refsOnly = false): void {
  for (const [name, data] of Object.entries(e.components ?? {})) {
    const def = getComponentDef(name);
    const where = e.name + '.' + name;
    if (!def) { if (!refsOnly) out.push({ severity: 'error', file, path: where, reason: '未知组件（脚本组件需要先通过 script_check 构建成功）' }); continue; }
    if (!refsOnly) for (const i of normalizeComponent(def, data, where).issues) out.push({ severity: 'error', file, path: i.path, reason: i.reason });
    if (!data || typeof data !== 'object') continue;
    for (const k of def.order) {
      const f = def.fields[k]!;
      const v = (data as Record<string, unknown>)[k];
      if (v === null || v === undefined) continue;
      const refs: [string, unknown][] = f.kind === 'assetRef' ? [['', v]] : f.kind === 'assetMap' && typeof v === 'object' ? Object.entries(v as object).map(([n, g]) => ['.' + n, g]) : [];
      for (const [sub, g] of refs) {
        const rec = p.assets.index.get(String(g));
        if (!rec) out.push({ severity: 'error', file, path: where + '.' + k + sub, reason: '资产不存在：' + String(g) });
        else if (!(f.assetKind === 'hdri' ? rec.type === 'hdri' || rec.type === 'texture' : rec.type === f.assetKind)) out.push({ severity: 'error', file, path: where + '.' + k + sub, reason: '需要 ' + f.assetKind + ' 类型的资产，' + rec.path + ' 是 ' + rec.type });
      }
    }
  }
}