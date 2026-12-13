// 游戏界面文件服务（docs/03 第 4.8 节、docs/07 第 13 节）：扫描和监听 ui/*.ui.json，ui_edit 的校验和写入（一次调用一个可撤销事务），
// 外部修改（agent 直接改文件）也记一个可撤销事务；变化广播 uidoc.changed，编辑器 UI 画布和运行中的游戏据此热重载。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  applyUiEdit, emptyUiDoc, getComponentDef, listBindings, normalizeUiDoc, parseBinding, toFileText, UI_DIR, UI_NAME_RE, uiNameOf, uiPathOf, walkWidgets,
  UiEditError, UiFormatError, type Issue, type UiDoc, type UiEditOp,
} from '@aige/core';
import { CoreError } from './errors';
import { atomicWrite, readTextIfExists, toPosix } from './fsutil';
import type { TxnSource } from './history';
import type { ProjectService } from './project';
import { registerValidator, type ValidationIssue } from './validate';

export interface UiScreenInfo { name: string; path: string; widgets: number; visible: boolean; layer: number; ref: [number, number]; error: string | null }

interface Entry { path: string; name: string; text: string | null; doc: UiDoc | null; error: string | null; issues: Issue[] }

const services = new WeakMap<ProjectService, UiDocService>();

export function uiDocs(p: ProjectService): UiDocService {
  return services.get(p) ?? new UiDocService(p);
}

export class UiDocService {
  readonly entries = new Map<string, Entry>();
  ready: Promise<void>;
  /** 最近自己写过的内容（每个文件留最后几份）：文件监听读到这些内容时不当成外部修改（监听和连续写入有先后竞争） */
  private own = new Map<string, (string | null)[]>();

  constructor(readonly project: ProjectService) {
    services.set(project, this);
    project.fileHooks.add((rel) => this.onFs(rel));
    this.ready = this.scan();
  }

  private abs(rel: string): string { return path.join(this.project.root, rel); }

  async scan(): Promise<void> {
    this.entries.clear();
    const walk = async (dir: string): Promise<void> => {
      for (const it of await fs.readdir(this.abs(dir), { withFileTypes: true }).catch(() => [])) {
        const rel = dir + '/' + it.name;
        if (it.isDirectory()) await walk(rel);
        else if (rel.endsWith('.ui.json')) await this.load(rel);
      }
    };
    await walk(UI_DIR);
    this.publishProblems();
  }

  private async load(rel: string): Promise<Entry | null> {
    const name = uiNameOf(rel);
    if (!name) return null;
    const text = await readTextIfExists(this.abs(rel));
    if (text === null) { this.entries.delete(name); return null; }
    return this.setText(rel, name, text);
  }

  private setText(rel: string, name: string, text: string): Entry {
    const e: Entry = { path: rel, name, text, doc: null, error: null, issues: [] };
    try {
      const { doc, issues } = normalizeUiDoc(JSON.parse(text), name);
      e.issues = issues;
      if (issues.length) e.error = '界面文件有 ' + issues.length + ' 处问题：' + issues.slice(0, 3).map((i) => i.path + '：' + i.reason).join('；');
      else e.doc = doc;
    } catch (err) { e.error = '不是合法的 JSON：' + (err as Error).message; e.issues = [{ path: '', reason: e.error }]; }
    this.entries.set(name, e);
    return e;
  }

  private publishProblems(): void {
    const at = new Date().toISOString();
    this.project.replaceProblems('ui#', [...this.entries.values()].filter((e) => e.error).map((e) => ({ key: 'ui#' + e.path, problem: { kind: 'parse-error' as const, file: e.path, message: e.error!, at } })));
  }

  /** 界面名或路径 → 界面名 */
  nameOf(ref: string): string {
    const s = toPosix(String(ref ?? '').trim()).replace(/^\.\//, '');
    return uiNameOf(s) ?? uiNameOf(UI_DIR + '/' + s) ?? s.replace(/\.ui\.json$/, '').replace(/^ui\//, '');
  }

  list(): UiScreenInfo[] {
    return [...this.entries.values()].map((e) => {
      let n = 0;
      if (e.doc) walkWidgets(e.doc.widgets, () => n++);
      return { name: e.name, path: e.path, widgets: n, visible: e.doc?.visible ?? false, layer: e.doc?.layer ?? 0, ref: e.doc?.ref ?? [1920, 1080], error: e.error };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }

  get(ref: string): Entry {
    const name = this.nameOf(ref);
    const e = this.entries.get(name);
    if (!e) throw new CoreError('NOT_FOUND', '界面不存在：' + ref, [{ path: 'screen', reason: '可用：' + (this.list().map((x) => x.name).join('、') || '（还没有界面）') }], ['新建界面：ui_edit(screen="' + name + '", create=true, ops=[...])']);
    return e;
  }

  /** 全部能用的界面（运行时装入） */
  all(): UiDoc[] {
    return [...this.entries.values()].filter((e) => e.doc).map((e) => e.doc!);
  }

  /** 资产引用、绑定的组件：资产错误是 error，组件 / 字段找不到是 warning（脚本可能还没构建） */
  checkRefs(doc: UiDoc): { errors: Issue[]; warnings: Issue[] } {
    const errors: Issue[] = [], warnings: Issue[] = [];
    walkWidgets(doc.widgets, (w) => {
      const refs: [string, unknown][] = [['image', w.image], ['portrait', w.portrait], ['style.bgImage', w.style?.bgImage]];
      for (const [k, g] of refs) {
        if (typeof g !== 'string' || !g.startsWith('a_')) continue;
        const rec = this.project.assets.index.get(g);
        if (!rec) errors.push({ path: w.id + '.' + k, reason: '资产不存在：' + g });
        else if (rec.type !== 'texture') errors.push({ path: w.id + '.' + k, reason: rec.path + ' 不是贴图（' + rec.type + '）' });
      }
    });
    for (const b of listBindings(doc)) {
      const p = parseBinding(b.expr);
      if (!p || (p.ref.kind !== 'entity' && p.ref.kind !== 'tag')) continue;
      const def = getComponentDef(p.ref.component);
      if (!def) warnings.push({ path: b.id + '.' + b.prop, reason: '组件 ' + p.ref.component + ' 不存在（项目脚本里的组件要先 script_check 构建）：' + b.expr });
      else if (p.ref.path[0] && !(p.ref.path[0] in (def.fields ?? {}))) warnings.push({ path: b.id + '.' + b.prop, reason: '组件 ' + def.name + ' 没有字段 ' + p.ref.path[0] + '；可用：' + Object.keys(def.fields ?? {}).join('、') });
    }
    return { errors, warnings };
  }

  /** 写文件（null 删除）并广播 */
  private async write(rel: string, name: string, text: string | null, info: { source?: string; label?: string } = {}): Promise<void> {
    const list = this.own.get(rel) ?? [];
    list.push(text);
    this.own.set(rel, list.slice(-8));
    if (text === null) { await fs.rm(this.abs(rel), { force: true }); this.entries.delete(name); }
    else { await atomicWrite(this.abs(rel), text); this.setText(rel, name, text); }
    this.publishProblems();
    this.project.emitEvent({ type: 'uidoc.changed', name, path: rel, doc: this.entries.get(name)?.doc ?? null, ...info });
  }

  private pushTxn(label: string, source: TxnSource | 'external', rel: string, name: string, before: string | null, after: string | null, count: number): string {
    const txn = this.project.history.push({
      label: source === 'ai' ? 'AI：' + label : label, source, scene: '', changes: [],
      custom: { undo: () => this.write(rel, name, before, { source: 'undo', label: '撤销：' + label }), redo: () => this.write(rel, name, after, { source: 'redo', label: '重做：' + label }), count },
    });
    this.project.emitEvent({ type: 'history.changed' });
    return txn.id;
  }

  /**
   * ui_edit：一次调用一个事务。create=true 且界面不存在时新建（settings 是界面设置）；ops 为空时只新建。
   * dryRun 只校验不写盘。
   */
  async edit(o: { screen: string; ops?: UiEditOp[]; create?: boolean; settings?: Record<string, unknown>; label?: string; dryRun?: boolean }, source: TxnSource): Promise<{ txn: string | null; screen: string; path: string; created: boolean; refs: Record<string, string>; changed: { id: string; change: string }[]; warnings: string[]; doc: UiDoc }> {
    await this.ready;
    const name = this.nameOf(o.screen);
    if (!name || !UI_NAME_RE.test(name)) throw new CoreError('VALIDATION_FAILED', '界面名不合法：' + o.screen, [{ path: 'screen', reason: '用字母、数字、下划线、减号或中文，例如 hud、pause、upgrade-choice；可以有子目录 menu/main' }]);
    const rel = uiPathOf(name);
    const cur = this.entries.get(name);
    let base: UiDoc;
    let created = false;
    if (!cur) {
      if (!o.create) throw new CoreError('NOT_FOUND', '界面不存在：' + name, [{ path: 'screen', reason: '可用：' + (this.list().map((x) => x.name).join('、') || '（还没有界面）') }], ['新建：ui_edit(screen="' + name + '", create=true, ops=[...])']);
      const n = normalizeUiDoc({ ...emptyUiDoc(name), ...(o.settings ?? {}), format: 'aige.ui/1', name, widgets: [] }, name);
      if (n.issues.length) throw new CoreError('VALIDATION_FAILED', '界面设置无效（' + n.issues.length + ' 处）', n.issues.map((i) => ({ path: 'settings.' + i.path, reason: i.reason })));
      base = n.doc;
      created = true;
    } else if (!cur.doc) {
      throw new CoreError('VALIDATION_FAILED', '界面文件本身有问题，先修复：' + cur.error, cur.issues, ['直接改 ' + cur.path + ' 修正，或者 editor_undo 撤销上次修改']);
    } else base = cur.doc;
    let doc = base, refs: Record<string, string> = {}, changed: { id: string; change: string }[] = [];
    const ops = [...(o.ops ?? [])];
    if (!created && o.settings && Object.keys(o.settings).length) ops.unshift({ op: 'screen', set: o.settings });
    if (ops.length) {
      try { ({ doc, refs, changed } = applyUiEdit(base, ops)); } catch (e) {
        if (e instanceof UiEditError) throw new CoreError(e.code, e.message, e.details, ['按 details 修正后重试；控件属性见 sdk_docs(topic="ui")']);
        throw e;
      }
    }
    const { errors, warnings } = this.checkRefs(doc);
    if (errors.length) throw new CoreError('VALIDATION_FAILED', '界面引用的资产无效（' + errors.length + ' 处）', errors, ['用 asset_search(type="texture") 找贴图 GUID']);
    const after = toFileText(doc);
    const warn = warnings.map((w) => w.path + '：' + w.reason);
    if (o.dryRun) return { txn: null, screen: name, path: rel, created, refs, changed, warnings: warn, doc };
    if (!created && after === cur!.text) return { txn: null, screen: name, path: rel, created, refs, changed: [], warnings: ['界面没有变化', ...warn], doc };
    const label = o.label ?? (created ? '新建界面 ' + name : '编辑界面 ' + name + '（' + changed.length + ' 个控件）');
    const before = cur?.text ?? null;
    await this.write(rel, name, after, { source, label: source === 'ai' ? 'AI：' + label : label });
    const txn = this.pushTxn(label, source, rel, name, before, after, Math.max(1, changed.length));
    return { txn, screen: name, path: rel, created, refs, changed, warnings: warn, doc };
  }

  /** 删除界面文件（可撤销） */
  async remove(screen: string, confirm: boolean, source: TxnSource): Promise<{ txn: string | null; deleted: string; dryRun: boolean }> {
    await this.ready;
    const e = this.get(screen);
    if (!confirm) return { txn: null, deleted: e.path, dryRun: true };
    const before = e.text;
    await this.write(e.path, e.name, null);
    return { txn: this.pushTxn('删除界面 ' + e.name, source, e.path, e.name, before, null, 1), deleted: e.path, dryRun: false };
  }

  /** 文件监听：自己写的忽略；外部修改重新加载、广播，并记一个可撤销事务 */
  onFs(rel: string): boolean {
    if (rel !== UI_DIR && !rel.startsWith(UI_DIR + '/')) return false;
    const name = uiNameOf(rel);
    if (!name) { if (rel === UI_DIR) void this.scan().then(() => this.project.emitEvent({ type: 'uidoc.changed', name: null })); return true; }
    void (async () => {
      const text = await readTextIfExists(this.abs(rel));
      const cur = this.entries.get(name);
      const before = cur?.text ?? null;
      if (text === before || (this.own.get(rel) ?? []).includes(text)) return;
      if (text === null) this.entries.delete(name); else this.setText(rel, name, text);
      this.publishProblems();
      this.project.emitEvent({ type: 'uidoc.changed', name, path: rel, doc: this.entries.get(name)?.doc ?? null });
      this.pushTxn('外部修改：' + rel, 'external', rel, name, before, text, 1);
    })();
    return true;
  }
}

registerValidator({
  id: 'ui', label: '游戏界面：ui/*.ui.json 的格式、控件属性、绑定表达式、贴图引用',
  async run(p) {
    const s = uiDocs(p);
    await s.scan();
    const out: ValidationIssue[] = [];
    for (const e of s.entries.values()) {
      for (const i of e.issues) out.push({ severity: 'error', file: e.path, path: i.path, reason: i.reason });
      if (!e.doc) continue;
      const r = s.checkRefs(e.doc);
      for (const i of r.errors) out.push({ severity: 'error', file: e.path, path: i.path, reason: i.reason });
      for (const i of r.warnings) out.push({ severity: 'warning', file: e.path, path: i.path, reason: i.reason });
    }
    return out;
  },
});

export { UiFormatError };