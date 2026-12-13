// Core RPC：配表、全量校验、工作流、场景管理、预制体（docs/07）。server.ts 里一行合并进方法表。
import { CoreError } from '../errors';
import type { TxnSource } from '../history';
import type { ProjectService } from '../project';
import { tablesExt, attachTablesExt } from '../tables-ext';
import { listValidators, validateProject } from '../validate';
import { registerWorkflowCheck } from '../workflow';

type Handler = (params: Record<string, unknown>, client: { role: string }) => Promise<unknown>;

export interface TablesHandlerHost {
  project: ProjectService;
  /** 最近的运行日志（工作流的“运行 0 报错”检查用） */
  recentLogs(): { level: string; msg: string; source: string; seq: number }[];
}

const src = (c: { role: string }): TxnSource => (c.role === 'mcp' ? 'ai' : 'user');
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const strList = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : undefined);

/** project_status 里和本模块有关的部分：工作流检查清单、配表概况、预制体数量、下一步建议 */
export async function tablesStatus(p: ProjectService) {
  const ext = tablesExt(p);
  await ext.ready;
  const workflow = await ext.workflow.status();
  const tables = ext.tables.list();
  const tableErrors = tables.reduce((s, t) => s + t.errors, 0);
  const hints = [...workflow.hints];
  if (tableErrors) hints.push('配表有 ' + tableErrors + ' 个错误：用 project_validate 查看并修正');
  return { workflow, tables: { count: tables.length, errors: tableErrors, items: tables.slice(0, 30) }, prefabs: ext.prefabs.list().length, hints };
}

export function tablesHandlers(host: TablesHandlerHost): Record<string, Handler> {
  const p = host.project;
  const ext = attachTablesExt(p);
  registerWorkflowCheck('run-no-errors', async (proj) => {
    if (proj !== p) return { status: 'unavailable', detail: '没有运行记录' };
    const logs = host.recentLogs();
    let start = -1;
    for (let i = logs.length - 1; i >= 0; i--) if (logs[i]!.source === 'core' && logs[i]!.msg.startsWith('运行开始')) { start = i; break; }
    if (start < 0) return { status: 'pending', detail: '还没有运行过：run_start 运行一次再检查' };
    const errs = logs.slice(start).filter((l) => l.level === 'error');
    return errs.length ? { status: 'fail', detail: '最近一次运行有 ' + errs.length + ' 条报错：' + errs[0]!.msg.slice(0, 120) } : { status: 'pass' };
  });
  return {
    'table.list': async () => { await ext.ready; return { tables: ext.tables.list() }; },
    'table.query': async (params) => {
      await ext.ready;
      return ext.tables.query({ table: str(params.table), ids: strList(params.ids), where: params.where as Record<string, unknown> | undefined, fields: strList(params.fields), limit: Number(params.limit) || undefined, cursor: str(params.cursor) });
    },
    'table.write': async (params, c) => {
      await ext.ready;
      return ext.tables.write({
        table: String(params.table ?? ''), upsert: params.upsert as Record<string, unknown>[] | undefined, delete: strList(params.delete),
        replace: params.replace === true, unset: params.unset as { id: string; fields: string[] }[] | undefined,
        confirm: params.confirm === true, dryRun: params.dryRun === true || params.dry_run === true, label: str(params.label),
      }, src(c));
    },
    /** 运行时装入配表：全部表的行 */
    'table.all': async () => { await ext.ready; return { tables: ext.tables.allRows() }; },
    'table.schema': async (params) => {
      await ext.ready;
      const t = ext.tables.get(String(params.table ?? ''));
      return { table: t.name, schema: t.schema, issues: ext.tables.issues.filter((i) => i.table === t.name) };
    },
    'project.validate': async (params) => {
      await ext.ready;
      const r = await validateProject(p, strList(params.only), Math.min(Number(params.limit) || 200, 1000));
      return { ...r, available: listValidators() };
    },
    'workflow.status': async () => ext.workflow.status(),
    'workflow.update': async (params, c) => ext.workflow.update({ features: params.features, action: String(params.action ?? ''), stage: str(params.stage), check: str(params.check), reason: str(params.reason), force: params.force === true }, src(c)),
    'scene.manage': async (params, c) => {
      const s = ext.scenes;
      const path = str(params.path) ?? str(params.scene);
      switch (params.action) {
        case 'list': return { scenes: await p.listScenes(), activeScene: p.activeScene, startScene: p.manifest.startScene };
        case 'create': return s.create({ path: path ?? '', empty: params.empty === true, large: params.large === true, settings: params.settings as Record<string, unknown> | undefined, activate: params.activate !== false }, src(c));
        case 'duplicate': return s.duplicate({ from: str(params.from) ?? path, to: String(params.to ?? ''), activate: params.activate === true }, src(c));
        case 'rename': return s.rename({ from: str(params.from) ?? path, to: String(params.to ?? '') }, src(c));
        case 'delete': return s.remove({ path: path ?? '', confirm: params.confirm === true, dryRun: params.dryRun === true || params.dry_run === true }, src(c));
        case 'switch': return s.switchTo({ path: path ?? '' });
        case 'set_start': return s.setStart({ path: path ?? '' }, src(c));
        default: throw new CoreError('VALIDATION_FAILED', '未知操作：' + String(params.action), [{ path: 'action', reason: '可用：list、create、duplicate、rename、delete、switch、set_start' }]);
      }
    },
    'prefab.list': async () => { await ext.ready; return { prefabs: ext.prefabs.list() }; },
    'prefab.get': async (params) => {
      await ext.ready;
      const doc = ext.prefabs.resolve(String(params.prefab ?? ''));
      if (!doc) throw new CoreError('NOT_FOUND', '预制体不存在：' + String(params.prefab));
      return { path: ext.prefabs.pathOf(doc.id), doc };
    },
    'prefab.create': async (params, c) => { await ext.ready; return ext.prefabs.create({ scene: str(params.scene), id: String(params.id ?? ''), name: str(params.name), path: str(params.path), replace: params.replace !== false }, src(c)); },
    'prefab.apply': async (params, c) => { await ext.ready; return ext.prefabs.applyInstance({ scene: str(params.scene), id: String(params.id ?? '') }, src(c)); },
  };
}
