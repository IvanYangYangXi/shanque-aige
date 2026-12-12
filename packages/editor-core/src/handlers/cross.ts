// 三个功能之间的交叉点：脚本诊断、资产规范检查接入 project_validate（docs/07 第 9.3 节）和工作流检查“脚本构建 0 错误”。
// 校验器和工作流检查器是进程级注册表，按 ProjectService 找到对应的 Core（同一进程里可能有多个 Core，例如单测）。
import { registerValidator, type ValidationIssue } from '../validate';
import { registerWorkflowCheck } from '../workflow';
import { validateAssets } from '../pipeline/pipeline';
import type { ProjectService } from '../project';
import type { CoreServer } from '../server';

const servers = new WeakMap<ProjectService, CoreServer>();

/** Core 启动时调用一次 */
export function attachCrossChecks(server: CoreServer): void {
  servers.set(server.project, server);
}

/** 脚本诊断：构建 + lint 错误、类型检查（同一行已有构建/lint 错误时不重复报类型错误）、本次运行的运行时报错 */
async function scriptIssues(p: ProjectService, typecheck = true): Promise<ValidationIssue[]> {
  const server = servers.get(p);
  if (!server) return [];
  const S = server.scripts;
  const r = await S.rebuild();
  const diags = [...r.diagnostics];
  if (typecheck) {
    const t = await S.typecheck();
    const taken = new Set(diags.filter((d) => d.severity === 'error').map((d) => d.file + ':' + d.line));
    diags.push(...t.diags.filter((d) => !taken.has(d.file + ':' + d.line)));
  }
  const out: ValidationIssue[] = diags.map((d) => ({ severity: d.severity, file: d.file, path: d.line + ':' + d.col, reason: '[' + (d.code ?? d.source) + '] ' + d.message }));
  for (const e of S.scriptErrors.values()) out.push({ severity: 'error', file: e.file, path: e.line + ':' + e.col, reason: '运行时报错（' + e.system + '，' + e.count + ' 次）：' + e.message });
  return out;
}

registerValidator({ id: 'scripts', label: '脚本（构建、lint、类型检查、运行时报错）', run: (p) => scriptIssues(p) });

registerValidator({
  id: 'assets',
  label: '资产规范检查',
  async run(p) {
    const r = await validateAssets(p.assets, { status: ['warn', 'fail'] });
    const out: ValidationIssue[] = [];
    for (const a of r.items) {
      const items = a.items.filter((i) => i.level === 'fail' || i.level === 'warn');
      if (!items.length) out.push({ severity: a.status === 'fail' ? 'error' : 'warning', file: a.path, path: a.preset ?? a.type, reason: '资产检查 ' + a.status });
      for (const i of items) out.push({ severity: i.level === 'fail' ? 'error' : 'warning', file: a.path, path: i.code, reason: i.message + (i.fix ? '（可自动修复：' + i.fix + '）' : '') });
    }
    return out;
  },
});

registerWorkflowCheck('scripts-no-errors', async (p) => {
  if (!servers.get(p)) return { status: 'unavailable', detail: '脚本服务没有启动' };
  const errs = (await scriptIssues(p, false)).filter((i) => i.severity === 'error' && !i.reason.startsWith('运行时报错'));
  return errs.length ? { status: 'fail', detail: '脚本有 ' + errs.length + ' 个错误，例如 ' + errs.slice(0, 2).map((i) => i.file + ':' + i.path + ' ' + i.reason).join('；') } : { status: 'pass' };
});
