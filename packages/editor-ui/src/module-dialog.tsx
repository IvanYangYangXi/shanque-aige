import { useRef, useState } from 'react';
import { getRpc } from './actions';

type Item = { name: string; version: string; dependencies: string[]; description: string };
type Catalog = { current: Record<string, string>; available: Item[] };
type Plan = { added: string[]; removed: string[]; updated: string[]; conflicts: string[]; token: string };

export function ModuleButton() {
  const box = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Catalog>();
  const [query, search] = useState('');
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
        show('已应用。可在工具栏撤销。请检查脚本与场景引用。');
      }
      const result = await rpc.call<Catalog>('modules.manage', { action: 'list' });
      setUpdates([]); setData(result); choose(Object.keys(result.current)); preview(undefined);
    } catch (e) { show((e as Error).message); preview(undefined); }
    finally { lock(false); }
  }
  const dirty = data && (updates.length > 0 || chosen.some((n) => !(n in data.current)) || Object.keys(data.current).some((n) => !chosen.includes(n)));
  return <>
    <button onClick={() => { box.current?.showModal(); search(''); void run('list'); }}>模块</button>
    <dialog ref={box} onKeyDown={(e) => e.stopPropagation()} style={{ background: 'var(--panel)', color: 'var(--text)', border: '1px solid var(--line)', borderRadius: 10, width: 680, maxWidth: '94vw', padding: 20 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <strong style={{ fontSize: 17 }}>玩法模块</strong>
        <input style={{ flex: 1, padding: 7 }} placeholder="搜索名称或功能" value={query} onChange={(e) => search(e.target.value)} />
        <button onClick={() => box.current?.close()}>关闭</button>
      </div>
      <p className="muted">勾选启用，取消勾选移除。先预览自动添加的依赖。移除不会删除项目中的脚本或组件。</p>
      <div style={{ height: '45vh', overflow: 'auto', borderBlock: '1px solid var(--line)' }}>
        {data?.available.filter((m) => (m.name + m.description).toLowerCase().includes(query.toLowerCase())).map((m) =>
          <label key={m.name} style={{ display: 'flex', padding: '10px 6px', gap: 10, borderBottom: '1px solid var(--line)', cursor: 'pointer' }}>
            <input type="checkbox" disabled={busy} checked={chosen.includes(m.name)} onChange={(e) => {
              setUpdates(updates.filter((n) => n !== m.name));
              choose(e.target.checked ? [...chosen, m.name] : chosen.filter((n) => n !== m.name)); preview(undefined); show('');
            }} />
            <span style={{ flex: 1, whiteSpace: 'normal' }}>
              <b>{m.name}</b>　<span className="muted">{m.version}</span><br />{m.description}
              {!!m.dependencies.length && <div className="muted">依赖 {m.dependencies.join(' · ')}</div>}
            </span>
            <span style={{ color: 'var(--ok)' }}>{data.current[m.name] && '已启用 ' + data.current[m.name]}</span>
            {chosen.includes(m.name) && data.current[m.name] && data.current[m.name] !== m.version &&
              <button disabled={busy} onClick={(e) => {
                e.preventDefault(); preview(undefined); show('');
                setUpdates(updates.includes(m.name) ? updates.filter((n) => n !== m.name) : [...updates, m.name]);
              }}>{updates.includes(m.name) ? '取消更新' : '使用本机版本'}</button>}
          </label>)}
      </div>
      <div role="status" style={{ whiteSpace: 'normal', marginBlock: 12, maxHeight: '18vh', overflow: 'auto' }}>
        {message}
        {plan && <>
          {!!plan.added.length && <div>添加　{plan.added.join('、')}</div>}
          {!!plan.removed.length && <div>移除　{plan.removed.join('、')}</div>}
          {!!plan.updated.length && <div>更新　{plan.updated.join('、')}</div>}
          {plan.conflicts.map((c, i) => <div key={i} style={{ color: 'var(--err)' }}>{c}</div>)}
        </>}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
        <button disabled={busy || !dirty} onClick={() => void run('preview')}>预览变更</button>
        <button className="on" disabled={busy || !plan || !!plan.conflicts.length} onClick={() => void run('apply')}>应用变更</button>
      </div>
    </dialog>
  </>;
}
