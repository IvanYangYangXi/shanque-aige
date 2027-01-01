import { useText } from './i18n';
import { useRef, useState } from 'react';
import { getRpc } from './actions';

type Item = { name: string; version: string; dependencies: string[]; description: string; descriptionEn?: string; error?: string;
  plugin?: { api: number; kind: string; provides: string[]; requires: string[]; conflicts: string[]; tags: string[] } };
type Catalog = { current: Record<string, string>; available: Item[] };
type Plan = { added: string[]; removed: string[]; updated: string[]; conflicts: string[]; token: string };

export function ModuleButton() {
  const tx = useText();
  const box = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Catalog>();
  const [query, search] = useState('');
  const [filter, setFilter] = useState('all');
  const [chosen, choose] = useState<string[]>([]);
  const [updates, setUpdates] = useState<string[]>([]);
  const [plan, preview] = useState<Plan>();
  const [message, show] = useState('');
  const [busy, lock] = useState(false);
  async function run(action: 'list' | 'preview' | 'apply') {
    lock(true); show('');
    const current = Object.keys(data?.current ?? {});
    const add = chosen.filter((k) => !current.includes(k) || updates.includes(k));
    const remove = current.filter((k) => !chosen.includes(k));
    const rpc = getRpc();
    try {
      if (action === 'preview') {
        preview(await rpc.call<Plan>('modules.manage', { action, add, remove }));
        return;
      }
      if (action === 'apply') {
        await rpc.call('modules.manage', { action, add, remove, token: plan?.token });
        show(tx('已应用。可在工具栏撤销。请检查脚本与场景引用。'));
      }
      const result = await rpc.call<Catalog>('modules.manage', { action: 'list' });
      setUpdates([]); setData(result); choose(Object.keys(result.current)); preview(undefined);
    } catch (e) { show((e as Error).message); preview(undefined); }
    finally { lock(false); }
  }
  const dirty = data && (updates.length > 0 || chosen.some((n) => !(n in data.current)) || Object.keys(data.current).some((n) => !chosen.includes(n)));
  const shown = data?.available.filter(m => {
    if (filter === 'enabled' && !data.current[m.name]) return false;
    if (filter === 'plugin' && !m.plugin) return false;
    const text = [m.name, m.description, m.descriptionEn, m.plugin?.kind, ...m.plugin?.tags ?? [], ...m.plugin?.provides ?? [], ...m.dependencies].join(' ').toLowerCase();
    return query.trim().toLowerCase().split(/\s+/).every(term => text.includes(term));
  }) ?? [];
  return <>
    <button onClick={() => { box.current?.showModal(); search(''); setFilter('all'); void run('list'); }}>{tx('模块')}</button>
    <dialog ref={box} onKeyDown={(e) => e.stopPropagation()} style={{ background: 'var(--panel)', color: 'var(--text)', border: '1px solid var(--line)', borderRadius: 10, width: 680, maxWidth: '94vw', padding: 20 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <strong style={{ fontSize: 17 }}>{tx('玩法模块')}</strong>
        <input style={{ flex: 1, minWidth: 0, padding: 7 }} placeholder={tx('搜索名称、功能、能力或标签')} value={query} onChange={(e) => search(e.target.value)} />
        <select aria-label={tx('模块范围')} value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="all">{tx('全部')}</option><option value="plugin">{tx('标准插件')}</option><option value="enabled">{tx('已启用')}</option>
        </select>
        <button onClick={() => box.current?.close()}>{tx('关闭')}</button>
      </div>
      <p className="muted">{tx('勾选启用，取消勾选移除。先预览自动添加的依赖。移除不会删除项目中的脚本或组件。')}</p>
      <div style={{ height: '45vh', overflow: 'auto', borderBlock: '1px solid var(--line)' }}>
        {!busy && !shown.length && <p className="muted">{tx('没有匹配的模块')}</p>}
        {data && shown.map((m) =>
          <label key={m.name} style={{ display: 'flex', padding: '10px 6px', gap: 10, borderBottom: '1px solid var(--line)', cursor: 'pointer' }}>
            <input type="checkbox" disabled={busy || !!m.error && !data.current[m.name]} checked={chosen.includes(m.name)} onChange={(e) => {
              setUpdates(updates.filter((n) => n !== m.name));
              choose(e.target.checked ? [...chosen, m.name] : chosen.filter((n) => n !== m.name)); preview(undefined); show('');
            }} />
            <span style={{ flex: 1, whiteSpace: 'normal' }}>
              <b>{m.name}</b>　<span className="muted">{m.version}</span><br />{tx.locale === 'en' ? m.descriptionEn ?? m.description : m.description}
              {m.error && <div style={{color:'var(--err)'}}>{tx('清单异常：')}{m.error}</div>}
              {m.plugin && <div style={{marginTop:4}}>
                <span style={{color:'var(--ok)'}}>{m.plugin.provides.join(' · ')}</span>
                <span className="muted">　API {m.plugin.api} / {m.plugin.kind}　{m.plugin.tags.join(' · ')}</span>
                {!!m.plugin.requires.length && <div>{tx('需要')} {m.plugin.requires.join(' · ')}</div>}
                {!!m.plugin.conflicts.length && <div>{tx('互斥')} {m.plugin.conflicts.join(' · ')}</div>}
              </div>}
              {!!m.dependencies.length && <div className="muted">{tx('依赖')} {m.dependencies.join(' · ')}</div>}
            </span>
            <span style={{ color: 'var(--ok)' }}>{data.current[m.name] && tx('已启用') + ' ' + data.current[m.name]}</span>
            {!m.error && chosen.includes(m.name) && data.current[m.name] && data.current[m.name] !== m.version &&
              <button disabled={busy} onClick={(e) => {
                e.preventDefault(); preview(undefined); show('');
                setUpdates(updates.includes(m.name) ? updates.filter((n) => n !== m.name) : [...updates, m.name]);
              }}>{updates.includes(m.name) ? tx('取消更新') : tx('使用本机版本')}</button>}
          </label>)}
      </div>
      <div role="status" style={{ whiteSpace: 'normal', marginBlock: 12, maxHeight: '18vh', overflow: 'auto' }}>
        {message}
        {plan && <>
          {!!plan.added.length && <div>{tx('添加')}　{plan.added.join('、')}</div>}
          {!!plan.removed.length && <div>{tx('移除')}　{plan.removed.join('、')}</div>}
          {!!plan.updated.length && <div>{tx('更新')}　{plan.updated.join('、')}</div>}
          {plan.conflicts.map((c, i) => <div key={i} style={{ color: 'var(--err)' }}>{c}</div>)}
        </>}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
        <button disabled={busy || !dirty} onClick={() => void run('preview')}>{tx('预览变更')}</button>
        <button className="on" disabled={busy || !plan || !!plan.conflicts.length} onClick={() => void run('apply')}>{tx('应用变更')}</button>
      </div>
    </dialog>
  </>;
}
