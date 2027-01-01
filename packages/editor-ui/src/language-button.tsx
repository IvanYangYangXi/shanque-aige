import { useLocale, setLocale } from './i18n';

export function LanguageButton() {
  const locale = useLocale();
  const english = locale === 'en';
  const label = english ? 'Switch to Simplified Chinese' : '切换为英语';
  return <button className="language" data-testid="language" title={label} aria-label={label}
    onClick={() => setLocale(english ? 'zh-CN' : 'en')}>
    <svg aria-hidden="true" viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4">
      <circle cx="10" cy="10" r="8"/><ellipse cx="10" cy="10" rx="3.7" ry="8"/><path d="M2 10h16"/>
    </svg>
    <span lang={english ? 'zh-CN' : 'en'}>{english ? '中文' : 'EN'}</span>
  </button>;
}
