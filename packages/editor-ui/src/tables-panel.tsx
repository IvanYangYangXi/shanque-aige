import { workflowDetail } from './display-messages';
import { translate, currentText, useText } from './i18n';
import { NumberInput, ColorInput } from './panels';
// 编辑器：配表面板、工作流面板、预制体信息、场景切换，以及运行时配表数据的同步（docs/05 第 1、6、7、10 节）。
// 所有修改都走 Core（table.write / prefab.* / scene.manage / workflow.update），撤销统一用 Ctrl+Z。
import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import type { EntityData, FieldDef } from '@aige/core';
import { tableStore, type ColumnDef, type TableIssue, type TableSchema } from '@aige/tables';
import * as A from './actions';
import { TerrainDialog, openTerrainDialog } from './terrain-dialog';
import { ask } from './overlays';
import type { Rpc } from './rpc';
import { addLocalLog, get, set, toast, useStore } from './store';

type Row = Record<string, unknown> & { id: string };
interface TableInfo { name: string; title?: string; rows: number; columns: number; errors: number; file: string }
interface CheckItem { id: string; label: string; kind: string; manual: boolean; status: 'pass' | 'fail' | 'pending' | 'unavailable'; detail?: string }

function workflowHint(h: string, wf: WorkflowStatus, tx: ReturnType<typeof useText>) {
  if (tx.locale === 'zh-CN') return h;
  if (h.startsWith('当前阶段「')) return 'Pending · ' + wf.checks.filter(c => c.status !== 'pass').map(c => tx.label(c.label)).join(', ');
  if (h.startsWith('阶段「') && wf.stages[wf.index]) return 'Checks passed. Run workflow_update(action="advance") to enter ' + tx.label(wf.stages[wf.index]!.label) + '.';
  return tx.label(h);
}

interface WorkflowStatus { stage: string; label: string; index: number; total: number; output: string; stages: { id: string; label: string; status: string }[]; checks: CheckItem[]; hints: string[] }

const useLane = create<{ tables: TableInfo[]; current: string | null; workflow: WorkflowStatus | null; tick: number }>(() => ({ tables: [], current: null, workflow: null, tick: 0 }));

let rpc: Rpc | null = null;
const call = async <T = any>(method: string, params: unknown = {}): Promise<T | null> => {
  try { return await rpc!.call<T>(method, params); }
  catch (e) {
    const err = e as { message: string; details?: { path: string; reason: string }[] };
    const msg = err.message + (err.details?.[0] ? '：' + err.details[0].path + ' ' + err.details[0].reason : '');
    toast(msg); addLocalLog('error', msg, 'editor');
    return null;
  }
};

async function refreshTables() {
  const r = await rpc?.call<{ tables: Record<string, Row[]> }>('table.all').catch(() => null);
  if (r) tableStore().replace(r.tables);
  const l = await rpc?.call<{ tables: TableInfo[] }>('table.list').catch(() => null);
  if (l) useLane.setState((s) => ({ tables: l.tables, current: s.current && l.tables.some((t) => t.name === s.current) ? s.current : l.tables[0]?.name ?? null, tick: s.tick + 1 }));
}

async function refreshWorkflow() {
  const w = await rpc?.call<WorkflowStatus>('workflow.status').catch(() => null);
  if (w) useLane.setState({ workflow: w });
}

/** 连上 Core 后装入配表；配表一变就替换运行时数据（运行中也立即生效，游戏状态不变） */
export function initTablesSync(r: Rpc) {
  rpc = r;
  r.onState((s) => { if (s === 'open') setTimeout(() => { void refreshTables(); void refreshWorkflow(); }, 0); });
  r.onEvent((e: { type: string; tables?: string[]; source?: string }) => {
    if (e.type === 'tables.changed') {
      void refreshTables().then(() => { if (get().playing) addLocalLog('info', translate('配表热更新：') + (e.tables ?? []).join('、') + translate('（运行中的数据已替换）'), 'runtime'); });
      void refreshWorkflow();
    } else if (e.type === 'workflow.changed' || e.type === 'history.changed' || e.type === 'prefabs.changed') void refreshWorkflow();
  });
  // 调试和自动化测试用：读取运行时配表数据
  const g = window as unknown as { __aige?: Record<string, unknown> };
  g.__aige = { ...(g.__aige ?? {}), tables: { get: (t: string, id: string) => tableStore().get(t, id) ?? null, rows: (t: string) => tableStore().rows(t), version: () => tableStore().version } };
}

// ---------------- 配表面板 ----------------

const issueFor = (issues: TableIssue[], table: string, id: string, col: string) => issues.filter((i) => i.path === table + '[' + id + '].' + col || i.path.startsWith(table + '[' + id + '].' + col + '.') || i.path.startsWith(table + '[' + id + '].' + col + '['));

function CellEditor({ col, value, refIds, onCommit }: { col: ColumnDef; value: unknown; refIds: string[]; onCommit: (v: unknown) => void }) {
  const tx = useText();
  const assets = useStore((s) => s.assets);
  const [text, setText] = useState('');
  const json = ['vec2', 'vec3', 'curve', 'array', 'object'].includes(col.type);
  useEffect(() => { setText(value === undefined ? '' : json ? JSON.stringify(value) : String(value ?? '')); }, [value, json]);
  switch (col.type) {
    case 'boolean': return <input type="checkbox" checked={!!value} onChange={(e) => onCommit(e.target.checked)} />;
    case 'enum': return <select value={String(value ?? '')} onChange={(e) => onCommit(e.target.value)}>{value === undefined && <option value="" />}{(col.enum ?? []).map((o) => <option key={o} value={o}>{o}</option>)}</select>;
    case 'integer': case 'number': return <NumberInput integer={col.type==='integer'} min={col.minimum} max={col.maximum}
      value={typeof value==='number'?value:NaN} onCommit={onCommit}/>;
    case 'color': return <ColorInput value={typeof value==='string'?value.slice(0,7):'#ffffff'}
      onCommit={v=>onCommit(v+(typeof value==='string'?value.slice(7):''))}/>;
    case 'rowRef': return (
      <span className="picker">
        <select value={String(value ?? '')} onChange={(e) => onCommit(e.target.value || null)}>
          <option value="">{col.nullable ? tx('（无）') : ''}</option>
          {typeof value === 'string' && value && !refIds.includes(value) && <option value={value}>{tx('缺失：')}{value}</option>}
          {refIds.map((id) => <option key={id} value={id}>{id}</option>)}
        </select>
        {typeof value === 'string' && value && <button className="mini" title={tx('跳到') + ' ' + col.table} onClick={() => useLane.setState({ current: col.table! })}>→</button>}
      </span>
    );
    case 'assetRef': {
      const opts = assets.filter((a) => !col.assetType || a.type === col.assetType);
      return <select value={String(value ?? '')} onChange={(e) => onCommit(e.target.value || null)}><option value="">{tx('（无）')}</option>{typeof value === 'string' && value && !opts.some((a) => a.guid === value) && <option value={value}>{tx('缺失：')}{value}</option>}{opts.map((a) => <option key={a.guid} value={a.guid}>{a.name}</option>)}</select>;
    }
    default: {
      const commit = () => {
        const old = value === undefined ? '' : json ? JSON.stringify(value) : String(value ?? '');
        if (text === old) return;
        let v: unknown = text;
        if (json) { try { v = JSON.parse(text); } catch { toast(tx('不是合法 JSON：') + text); setText(old); return; } }
        onCommit(v);
      };
      return <input className={json ? 'mono' : ''} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setText(value === undefined ? '' : json ? JSON.stringify(value) : String(value ?? '')); }} />;
    }
  }
}

export function TablesPanel() {
  const tx = useText();
  const { tables, current, tick } = useLane();
  const [data, setData] = useState<{ schema: TableSchema | null; rows: Row[]; issues: TableIssue[] } | null>(null);
  const [refIds, setRefIds] = useState<Record<string, string[]>>({});
  const [filter, setFilter] = useState('');
  useEffect(() => { if (!tables.length) void refreshTables(); }, []);
  useEffect(() => {
    if (!current) { setData(null); return; }
    let alive = true;
    void (async () => {
      const s = await rpc?.call<{ schema: TableSchema | null; issues: TableIssue[] }>('table.schema', { table: current }).catch(() => null);
      const q = await rpc?.call<{ rows: Row[] }>('table.query', { table: current, limit: 500 }).catch(() => null);
      if (!alive || !s || !q) return;
      setData({ schema: s.schema, rows: q.rows, issues: s.issues });
      const refs: Record<string, string[]> = {};
      for (const c of Object.values(s.schema?.properties ?? {})) {
        const t = c.type === 'rowRef' ? c.table : c.type === 'array' && c.items?.type === 'rowRef' ? c.items.table : undefined;
        if (t && !refs[t]) refs[t] = tableStore().rows(t).map((r) => r.id);
      }
      setRefIds(refs);
    })();
    return () => { alive = false; };
  }, [current, tick]);
  const write = (params: Record<string, unknown>) => call('table.write', { table: current, ...params });
  const addRow = async () => {
    const id = await ask({ title: tx('新增一行'), message: tx('id：人类可读、整张表内唯一（字母、数字、_ . -）'), input: '' });
    if (id) await write({ upsert: [{ id }] });
  };
  const delRow = async (id: string) => {
    const dry = await call<{ referrers: { table: string; row: string; path: string }[] }>('table.write', { table: current, delete: [id], dryRun: true });
    if (!dry) return;
    const ok = await ask({ title: tx('删除') + ' ' + current + ' ' + tx('的行') + ' ' + id + '？', message: tx('可以 Ctrl+Z 撤销'), details: dry.referrers.map((r) => tx('被') + ' ' + r.path + ' ' + tx('引用（删除会失败，先改引用）')), okLabel: tx('删除'), danger: true });
    if (ok !== null) await write({ delete: [id], confirm: true });
  };
  const rows = useMemo(() => (data?.rows ?? []).filter((r) => !filter || JSON.stringify(r).toLowerCase().includes(filter.toLowerCase())), [data, filter]);
  const cols = data?.schema?.order ?? [];
  return (
    <div className="tables-panel">
      <div className="tables-list">
        {tables.length === 0 && <div className="empty">{tx('还没有配表。在 tables/ 下写 &lt;表名&gt;.schema.json 和 &lt;表名&gt;.table.json，或者在已连接山雀的 Agent 中说：「帮我建一张怪物配表」')}</div>}
        {tables.map((t) => (
          <div key={t.name} className={'row' + (t.name === current ? ' sel' : '')} onClick={() => useLane.setState({ current: t.name })} title={t.file}>
            <span className="name">{t.title ? t.title + ' ' : ''}<span className="muted">{t.name}</span></span>
            <span className="muted">{t.rows}</span>
            {t.errors > 0 && <span className="badge err" title={tx('校验错误')}>{t.errors}</span>}
          </div>
        ))}
      </div>
      <div className="tables-grid">
        {current && data && <div className="tables-tools">
          <button onClick={addRow} disabled={!data.schema}>{tx('+ 新增行')}</button>
          <input placeholder={tx('筛选')} value={filter} onChange={(e) => setFilter(e.target.value)} />
          <span className="muted">{rows.length} / {data.rows.length} {tx('行 ·')} {data.issues.length ? data.issues.length + ' ' + tx('处问题（红色）') : tx('校验通过')}</span>
        </div>}
        {current && data && !data.schema && <div className="empty err-text">{tx('表结构有错误：')}{data.issues.slice(0, 3).map((i) => i.path + ' ' + i.reason).join('；')}</div>}
        {current && data?.schema && <table className="grid">
          <thead><tr>{cols.map((c) => <th key={c} title={[data.schema!.properties[c]!.type, data.schema!.properties[c]!.description].filter(Boolean).join('：')}>{data.schema!.properties[c]!.title ?? c}<div className="muted mono">{c}</div></th>)}<th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                {cols.map((c) => {
                  const iss = issueFor(data.issues, current, r.id, c);
                  const col = data.schema!.properties[c]!;
                  const refT = col.type === 'rowRef' ? col.table! : '';
                  return (
                    <td key={c} className={iss.length ? 'bad' : ''} title={iss.map((i) => i.reason).join('\n')} data-cell={r.id + '.' + c}>
                      {c === 'id' ? <span className="mono">{r.id}</span> : <CellEditor col={col} value={r[c]} refIds={refIds[refT] ?? []} onCommit={(v) => void write({ upsert: [{ id: r.id, [c]: v }] })} />}
                    </td>
                  );
                })}
                <td><button className="x" title={tx('删除这一行')} onClick={() => void delRow(r.id)}>×</button></td>
              </tr>
            ))}
          </tbody>
        </table>}
      </div>
    </div>
  );
}

// ---------------- 工作流面板 ----------------

const ICON: Record<string, string> = { pass: '✓', fail: '✕', pending: '…', unavailable: '—' };

export function WorkflowPanel() {
  const tx = useText();
  const wf = useLane((s) => s.workflow);
  useEffect(() => { void refreshWorkflow(); }, []);
  if (!wf) return <div className="empty">{tx('读取工作流…')}</div>;
  const blocking = wf.checks.filter((c) => c.status !== 'pass');
  return (
    <div className="workflow-panel">
      <div className="wf-stages">
        {wf.stages.map((s, i) => <span key={s.id} className={'wf-stage ' + s.status + (s.id === wf.stage ? ' cur' : '')} title={s.id}>{i + 1} {tx.label(s.label)}</span>)}
      </div>
      <div className="wf-body">
        <div><b>{tx('当前阶段：')}{tx.label(wf.label)}</b> <span className="muted">（{wf.index}/{wf.total}{tx('）产出：')}{tx.label(wf.output)}</span></div>
        {wf.checks.map((c) => (
          <div key={c.id} className={'wf-check ' + c.status}>
            <span className="icon">{ICON[c.status]}</span>
            <span className="name">{tx.label(c.label)}{c.manual && <span className="muted">{tx('（人工确认）')}</span>}</span>
            {c.detail && c.status !== 'pass' && <span className="muted detail">{workflowDetail(c, tx)}</span>}
            {(c.manual || c.status === 'unavailable') && (c.status === 'pass'
              ? <button onClick={() => void call('workflow.update', { action: 'unconfirm', check: c.id })}>{tx('取消确认')}</button>
              : <button onClick={() => void call('workflow.update', { action: 'confirm', check: c.id })}>{tx('确认')}</button>)}
          </div>
        ))}
        <div className="wf-actions">
          <button disabled={blocking.length > 0} onClick={() => void call('workflow.update', { action: 'advance' })}>{tx('进入下一阶段')}</button>
          <button onClick={async () => { const reason = await ask({ title: tx('跳过阶段「') + tx.label(wf.label) + '」', message: tx('写一下原因（会记录在 design/workflow.json）'), input: '' }); if (reason) void call('workflow.update', { action: 'skip', reason }); }}>{tx('跳过…')}</button>
          <button disabled={wf.index <= 1} onClick={async () => { const reason = await ask({ title: tx('回到上一阶段'), message: tx('写一下原因'), input: '' }); if (reason) void call('workflow.update', { action: 'back', reason }); }}>{tx('回退…')}</button>
        </div>
        {wf.hints.map((h, i) => <div key={i} className="muted">· {workflowHint(h, wf, tx)}</div>)}
      </div>
    </div>
  );
}

// ---------------- 预制体（Details 里的信息、大纲右键菜单） ----------------

export async function createPrefabFromSelection() {
  const sel = get().selection;
  if (sel.length !== 1) { toast(translate('先选中一个对象（多个对象请先 Ctrl+G 打组）')); return; }
  const e = get().doc?.entities.find((x) => x.id === sel[0]);
  if (!e || e.prefab || e.fromInstance) { toast(translate('预制体实例不能再创建预制体（暂不支持嵌套）')); return; }
  const name = await ask({ title: '创建预制体', message: currentText()('会保存到 prefabs/<名字>.prefab.json，并把选中的对象换成预制体实例（可以撤销）'), input: e.name });
  if (!name) return;
  const r = await call<{ prefab: { path: string }; instance: string | null }>('prefab.create', { scene: get().scene, id: e.id, name });
  if (r) { toast(translate('已创建预制体') + ' ' + r.prefab.path); if (r.instance) A.select([r.instance]); }
}

export function PrefabInfo({ entity }: { entity: EntityData }) {
  const tx = useText();
  const [path, setPath] = useState<string | null>(null);
  const inst = entity.fromInstance ? get().doc?.entities.find((x) => x.id === entity.fromInstance) : entity.prefab ? entity : null;
  useEffect(() => { if (inst?.prefab) void rpc?.call<{ path: string }>('prefab.get', { prefab: inst.prefab }).then((r) => setPath(r.path), () => setPath(null)); }, [inst?.prefab]);
  if (!inst) return null;
  const local = entity.fromInstance ? entity.id.slice(entity.id.indexOf('~') + 1) : undefined;
  const overrides = (inst.overrides ?? []).filter((o) => (o.entity ?? undefined) === local);
  return (
    <div className="comp prefab-info">
      <div className="comp-title"><span>{tx('◆ 预制体')}{entity.fromInstance ? tx('实例的子对象') : tx('实例')}</span></div>
      <div className="field"><label>{tx('预制体')}</label><span className="mono sel-text" title={inst.prefab}>{path ?? inst.prefab}</span></div>
      {entity.fromInstance && <div className="muted">{tx('修改组件会记为实例')} {inst.name} {tx('的覆盖；不能单独删除或移动')}</div>}
      {overrides.length === 0 && <div className="muted">{tx('没有覆盖（和预制体一致）')}</div>}
      {overrides.map((o) => (
        <div key={o.path} className="field override"><label title={o.path}>{o.path.replace(/^components\./, '')}</label><span className="mono" title={JSON.stringify(o.value)}>{JSON.stringify(o.value)}</span><button className="mini" title={tx('还原为预制体的值')} onClick={() => void A.edit('还原覆盖' + ' ' + o.path, [{ op: 'update', id: entity.id, unset: [o.path] }])}>{tx('还原')}</button></div>
      ))}
      {!entity.fromInstance && (inst.overrides?.length ?? 0) > 0 && <button onClick={() => void call('prefab.apply', { scene: get().scene, id: inst.id })} title={tx('把这个实例的全部覆盖写进预制体，其他实例跟着更新')}>{tx('应用到预制体')}</button>}
    </div>
  );
}

/** Details 里的配表行引用（t.rowRef）：下拉选择表里的行 */
export function RowRefPicker({ def, value, onCommit }: { def: FieldDef; value: string | null; onCommit: (v: string | null) => void }) {
  const tx = useText();
  useLane((s) => s.tick);
  const ids = tableStore().rows(def.table ?? '').map((r) => r.id);
  const missing = !!value && !ids.includes(value);
  return (
    <span className="picker">
      <select value={value ?? ''} className={missing ? 'bad' : ''} onChange={(e) => onCommit(e.target.value || null)} title={missing ? tx('配表') + ' ' + def.table + ' ' + tx('里没有这一行') : def.table}>
        <option value="">{tx('（无）')}</option>
        {missing && <option value={value!}>{tx('缺失：')}{value}</option>}
        {ids.map((id) => <option key={id} value={id}>{id}</option>)}
      </select>
      {value && <button className="mini" title={tx('在配表面板打开') + ' ' + def.table} onClick={() => { useLane.setState({ current: def.table! }); set({ bottomTab: 'tables' as never }); }}>→</button>}
    </span>
  );
}

// ---------------- 场景切换（工具栏） ----------------

export function SceneSwitcher() {
  const tx = useText();
  const project = useStore((s) => s.project);
  const scene = useStore((s) => s.scene);
  if (!project) return null;
  const onChange = async (v: string) => {
    if (v === '+terrain') return openTerrainDialog();
    if (v === '+') {
      const name = await ask({ title: tx('新建场景'), message: tx('场景名（保存为 scenes/<名字>.scene.json，带地面、太阳和天光）'), input: '' });
      if (name) await call('scene.manage', { action: 'create', path: name });
      return;
    }
    if (v && v !== scene) await call('scene.manage', { action: 'switch', path: v });
  };
  return (
    <div className="group scene-picker">
      <TerrainDialog />
      <select className="scene-switch" aria-label={tx('当前场景')} value={scene ?? ''} title={tx('当前场景')} onChange={(e) => void onChange(e.target.value)}>
        {project.scenes.map((s) => <option key={s} value={s}>{s.replace(/^scenes\//, '').replace(/\.scene\.json$/, '')}{s === project.startScene ? tx('（启动）') : ''}</option>)}
        <option value="+">{tx('+ 新建普通场景…')}</option>
        <option value="+terrain">{tx('+ 新建地形场景…')}</option>
      </select>
    </div>
  );
}
