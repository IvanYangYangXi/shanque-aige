// 把配表、预制体、工作流、场景管理和全量校验挂到项目服务上（docs/03 第 4.2、4.5、4.7 节，docs/07，docs/08）。
// 只通过 ProjectService 的扩展点接入：fileHooks、editCheckers、editContext、entityView、docView。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { expandScene, type Issue, type SceneDoc } from '@aige/core';
import { CoreError } from './errors';
import { PrefabService } from './prefabs';
import type { ProjectService } from './project';
import { SceneManager } from './scenes';
import { TableService } from './tables';
import { checkEntity, registerValidator, validateProject, type ValidationIssue } from './validate';
import { registerWorkflowCheck, WORKFLOW_FILE, WorkflowService } from './workflow';

export interface TablesExt {
  tables: TableService;
  prefabs: PrefabService;
  workflow: WorkflowService;
  scenes: SceneManager;
  ready: Promise<void>;
}

const exts = new WeakMap<ProjectService, TablesExt>();

/** 取项目上的扩展服务（没挂过就挂上） */
export function tablesExt(p: ProjectService): TablesExt {
  return exts.get(p) ?? attachTablesExt(p);
}

export function attachTablesExt(p: ProjectService): TablesExt {
  const old = exts.get(p);
  if (old) return old;
  const tables = new TableService(p);
  const prefabs = new PrefabService(p);
  const ext: TablesExt = { tables, prefabs, workflow: new WorkflowService(p), scenes: new SceneManager(p), ready: Promise.resolve() };
  exts.set(p, ext);
  p.fileHooks.add((rel) => tables.onFs(rel));
  p.fileHooks.add((rel) => prefabs.onFs(rel));
  p.fileHooks.add((rel) => {
    if (rel !== WORKFLOW_FILE) return false;
    p.emitEvent({ type: 'workflow.changed' });
    return true;
  });
  p.editContext = { ...p.editContext, prefab: prefabs.resolve };
  p.editCheckers.push((changes) => tables.checkChanges(changes, prefabs.expand));
  p.entityView = (scene, list) => prefabs.viewEntries(scene, list);
  p.docView = (scene, doc) => prefabs.viewDoc(scene, doc);
  ext.ready = (async () => { await prefabs.scan(); await tables.scan(); })();
  return ext;
}

/**
 * 运行时 / 发布产物用的场景展开（docs/04 第 7、12 节）：场景文件只存 prefab + overrides，不展开存储。
 * 编辑器视图的 docView 会顺带记 shown（推子实体、删实例时联动），那是编辑器专用副作用；
 * 这里直接用 expandScene，并在预制体没解析开时报错，而不是静默发布一个少实体的黑屏包。
 */
export async function expandForRuntime(p: ProjectService, rel: string, doc: SceneDoc): Promise<SceneDoc> {
  const ext = tablesExt(p);
  await ext.ready;
  const issues: Issue[] = [];
  const view = expandScene(doc, ext.prefabs.resolve, issues);
  // expandInstance 在预制体不存在 / overrides 指向失效实体时记 issue 并原样返回实例，必须拦住而不是静默少实体
  if (issues.length) throw new CoreError('VALIDATION_FAILED', rel + ' 的预制体实例没能完整展开，运行时会少实体', issues.slice(0, 8).map((i) => ({ path: i.path, reason: i.reason })), ['检查 prefabs/ 下的预制体文件，或跑 project_validate 看具体错误']);
  // 展开后的根实体仍带 prefab / overrides（编辑器靠它识别实例、联动编辑）；运行时只消费展开后的普通实体，
  // 剥掉这两个标记，产物场景才真正自洽（播放器不处理 prefab，也不该看到实例标记）。
  const entities = view.entities.map((e) => {
    if (!e.prefab && !e.overrides) return e;
    const { prefab, overrides, ...rest } = e;
    void prefab; void overrides;
    return rest;
  });
  return { ...view, entities };
}

// ---------------- 内置校验器 ----------------

async function eachScene(p: ProjectService, fn: (rel: string, doc: import('@aige/core').SceneDoc) => void, out: ValidationIssue[]): Promise<void> {
  for (const rel of await p.listScenes()) {
    try { const st = await p.getScene(rel); fn(rel, st.doc); }
    catch (e) { out.push({ severity: 'error', file: rel, path: '', reason: (e as Error).message }); }
  }
}

registerValidator({
  id: 'scenes', label: '场景：组件 Schema、父子关系、资产引用、预制体实例',
  async run(p) {
    const out: ValidationIssue[] = [];
    const ext = tablesExt(p);
    await ext.ready;
    await eachScene(p, (rel, doc) => {
      const ids = new Set(doc.entities.map((e) => e.id));
      for (const e of doc.entities) {
        if (e.parent && !ids.has(e.parent)) out.push({ severity: 'error', file: rel, path: e.name, reason: '父实体不存在：' + e.parent });
        if (e.prefab && !ext.prefabs.resolve(e.prefab)) { out.push({ severity: 'error', file: rel, path: e.name, reason: '预制体不存在：' + e.prefab }); continue; }
      }
      const issues: { path: string; reason: string }[] = [];
      const view = expandScene(doc, ext.prefabs.resolve, issues);
      for (const i of issues) out.push({ severity: 'error', file: rel, path: i.path, reason: i.reason });
      for (const e of view.entities) checkEntity(p, e, rel, out);
    }, out);
    return out;
  },
});

registerValidator({
  id: 'tables', label: '配表：Schema、数据类型、rowRef 悬空引用、assetRef',
  async run(p) {
    const ext = tablesExt(p);
    await ext.ready;
    return ext.tables.revalidate().map((i) => ({ severity: i.severity, file: i.path.startsWith('tables/') ? i.path.split('#')[0]! : 'tables/' + i.table + '.table.json', path: i.path, reason: i.reason }));
  },
});

registerValidator({
  id: 'component-rows', label: '场景组件里的配表引用（t.rowRef）',
  async run(p) {
    const out: ValidationIssue[] = [];
    const ext = tablesExt(p);
    await ext.ready;
    await eachScene(p, (rel, doc) => {
      for (const e of expandScene(doc, ext.prefabs.resolve).entities) for (const i of ext.tables.checkComponentRows(e.components, e.name)) out.push({ severity: 'error', file: rel, path: i.path, reason: i.reason });
    }, out);
    return out;
  },
});

registerValidator({
  id: 'prefabs', label: '预制体：文件格式、组件 Schema、资产和配表引用',
  async run(p) {
    const out: ValidationIssue[] = [];
    const ext = tablesExt(p);
    await ext.ready;
    for (const [rel, msg] of ext.prefabs.errors) out.push({ severity: 'error', file: rel, path: '', reason: msg });
    for (const x of ext.prefabs.list()) {
      const doc = ext.prefabs.resolve(x.id)!;
      for (const e of doc.entities) {
        checkEntity(p, e, x.path, out);
        for (const i of ext.tables.checkComponentRows(e.components, e.name)) out.push({ severity: 'error', file: x.path, path: i.path, reason: i.reason });
      }
    }
    return out;
  },
});

// ---------------- 工作流自动检查 ----------------

registerWorkflowCheck('doc-sections', async (p, def) => {
  const file = String(def.file ?? '');
  const text = await fs.readFile(path.join(p.root, file), 'utf8').catch(() => null);
  if (text === null) return { status: 'fail', detail: '缺少 ' + file };
  const heads = text.split(/\r?\n/).filter((l) => /^#{1,6}\s/.test(l)).join('\n');
  const missing = ((def.sections as string[]) ?? []).filter((s) => !heads.includes(s));
  return missing.length ? { status: 'fail', detail: file + ' 缺少章节：' + missing.join('、') } : { status: 'pass' };
});

registerWorkflowCheck('file-exists', async (p, def) => {
  const ok = await fs.stat(path.join(p.root, String(def.file ?? ''))).then(() => true, () => false);
  return ok ? { status: 'pass' } : { status: 'fail', detail: '缺少 ' + String(def.file) };
});

registerWorkflowCheck('tables-exist', async (p, def) => {
  const ext = tablesExt(p);
  await ext.ready;
  const n = ext.tables.list().length;
  const min = Number(def.min ?? 1);
  return n >= min ? { status: 'pass', detail: n + ' 张表' } : { status: 'fail', detail: '现在有 ' + n + ' 张表，至少需要 ' + min + ' 张（tables/<表名>.schema.json + .table.json）' };
});

registerWorkflowCheck('validate-errors-zero', async (p) => {
  const r = await validateProject(p, undefined, 5);
  return r.errors ? { status: 'fail', detail: 'project_validate 有 ' + r.errors + ' 个错误，例如 ' + r.issues.slice(0, 2).map((i) => i.file + ' ' + i.path + '：' + i.reason).join('；') } : { status: 'pass' };
});

registerWorkflowCheck('no-dangling-refs', async (p) => {
  const r = await validateProject(p, ['tables', 'component-rows', 'scenes', 'prefabs'], 500);
  const bad = r.issues.filter((i) => /悬空引用|资产不存在|没有 id 为|不存在：/.test(i.reason));
  return bad.length ? { status: 'fail', detail: bad.length + ' 处悬空引用，例如 ' + bad.slice(0, 2).map((i) => i.path + '：' + i.reason).join('；') } : { status: 'pass' };
});

registerWorkflowCheck('placeholder-ratio', async (p, def) => {
  let models = 0, visible = 0;
  const ext = tablesExt(p);
  await ext.ready;
  for (const rel of await p.listScenes()) {
    const st = await p.getScene(rel).catch(() => null);
    if (!st) continue;
    for (const e of expandScene(st.doc, ext.prefabs.resolve).entities) {
      if (e.components.Model) { models++; visible++; } else if (e.components.Primitive) visible++;
    }
  }
  const min = Number(def.min ?? 0.8);
  const ratio = visible ? models / visible : 0;
  const detail = '模型实体 ' + models + ' / 可见实体 ' + visible + '（' + Math.round(ratio * 100) + '%）';
  return ratio >= min ? { status: 'pass', detail } : { status: 'fail', detail };
});

registerWorkflowCheck('assets-no-fail', async (p) => {
  const bad = [...p.assets.index.values()].filter((a) => (a.meta as { validation?: { status?: string } }).validation?.status === 'fail');
  return bad.length ? { status: 'fail', detail: bad.length + ' 个资产检查不通过：' + bad.slice(0, 3).map((a) => a.path).join('、') } : { status: 'pass' };
});
