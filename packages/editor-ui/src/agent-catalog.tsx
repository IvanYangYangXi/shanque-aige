import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import catalog from '@agent-catalog';
import { useText, type Locale } from './i18n';

export const catalogTitle = (locale: Locale) => locale === 'en' ? catalog.titleEn : catalog.title;
const entries = catalog.groups.flatMap(({ items, ...group }) =>
  items.map(item => ({ ...group, ...item })));
const roles = [...new Map(entries.map(e => [e.role, e.roleEn]))];

export function AgentCatalog({ onClose }: { onClose: () => void }) {
  const tx = useText();
  const en = tx.locale === 'en';
  const dialog = useRef<HTMLDialogElement>(null);
  const [role, select] = useState('');
  const [query, search] = useState('');
  const [feedback, setFeedback] = useState({ name: '', ok: false });
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);

  const terms = query.trim().toLowerCase().split(/\s+/);
  const matches = entries.filter(entry => {
    const text = Object.values(entry).join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  });
  const results = matches.filter(entry => !role || entry.role === role);

  async function copy(name: string, command: string) {
    try {
      await navigator.clipboard.writeText(command);
      setFeedback({ name, ok: true });
    } catch {
      setFeedback({ name, ok: false });
    }
  }

  return createPortal(
    <dialog className="agent-catalog" ref={dialog} aria-label={catalogTitle(tx.locale)}
      onClose={onClose} onKeyDown={e => e.stopPropagation()}>
      <header>
        <strong>{catalogTitle(tx.locale)}</strong>
        <input type="search" value={query} placeholder={tx('搜索岗位、分类、名称或用途')}
          aria-label={tx('搜索岗位、分类、名称或用途')} onChange={e => search(e.target.value)} />
        <button onClick={() => dialog.current?.close()}>{tx('关闭')}</button>
      </header>
      <nav>
        {[[ '', tx('全部') ], ...roles].map(([id, label]) =>
          <button key={id} aria-pressed={role === id} onClick={() => select(id)}>
            {en || !id ? label : id} <small>{id ? matches.filter(m => m.role === id).length : matches.length}</small>
          </button>)}
      </nav>
      <div className="catalog-list" key={role + '/' + query}>
        {!results.length && <p>{tx('没有匹配项，试试其他关键词或岗位。')}</p>}
        {results.map(entry => {
          const { name } = entry;
          const prompt = en ? entry.promptEn : entry.prompt;
          const command = (en ? 'Use $' : '使用 $') + name + (en ? '. ' : '，') + prompt;
          const active = feedback.name === name;
          return <article key={name}>
            <span>{en ? entry.roleEn : entry.role}<b>{en ? entry.categoryEn : entry.category}</b></span>
            <div>
              <strong>{en ? entry.titleEn : entry.title}</strong>
              <code>{name}</code>
              <p>{prompt}</p>
              {active && !feedback.ok && <>
                <small role="alert">{tx('复制失败，请手动选择文字复制')}</small>
                <textarea readOnly value={command} onFocus={e => e.currentTarget.select()} />
              </>}
            </div>
            <button aria-live="polite" onClick={() => void copy(name, command)}>
              {active && feedback.ok ? tx('已复制') : tx('复制提示词')}
            </button>
          </article>;
        })}
      </div>
      <footer>{tx('将提示词粘贴到已安装此库的 Agent 中。')}</footer>
    </dialog>, document.body);
}
