import { create } from 'zustand';
import { en } from './en';

export type Locale = 'zh-CN' | 'en';
type Message = keyof typeof en;
const preference = 'shanque.editor.locale';
const zh: Partial<Record<Message, string>> = {
  '新建来源': '新建', '开始仿真': '开始', '导入实验': '导入', '复制结果': '已复制', '控制点编号': '点 ', '帧数后缀': '帧',
  '关闭（禁用）': '关闭', '按高': '高', '复制文本': '复制', '缩放后缀': '缩放', '右括号': '）',
};

export function translator(locale: Locale) {
  const text = (key: Message): string => locale === 'en' ? en[key] : zh[key] ?? key;
  // Only use label for editor-owned metadata whose type is wider than Message.
  const label = (value: string) => Object.hasOwn(en, value) ? text(value as Message) : value;
  return Object.assign(text, { label, locale });
}

export function loadLocale(): Locale {
  try { return localStorage.getItem(preference) === 'en' ? 'en' : 'zh-CN'; }
  catch { return 'zh-CN'; }
}

export const useLocale = create<Locale>(() => loadLocale());
const translations = { 'zh-CN': translator('zh-CN'), en: translator('en') };
// Read at the time of the action, never capture the language at module load.
export function currentText() {
  return translations[useLocale.getState()];
}

export function translate(key: Message): string {
  return currentText()(key);
}

export function useText() {
  return translations[useLocale()];
}

export function setLocale(locale: Locale) {
  useLocale.setState(locale, true);
  try { localStorage.setItem(preference, locale); } catch { /* Keep the in-memory choice. */ }
}

function isLocale(value: unknown): value is Locale {
  return value === 'zh-CN' || value === 'en';
}

export function localizedUrl(url: string): string {
  const target = new URL(url, location.href);
  target.searchParams.set('lang', useLocale.getState());
  return target.href;
}

// The Hub and project run on different ports. Consume the preference once,
// keeping unrelated query parameters (including the project's session token).
export function initLocale(surface: 'editor' | 'lab') {
  const url = new URL(location.href);
  const choice = url.searchParams.get('lang');
  if (isLocale(choice)) {
    setLocale(choice);
    url.searchParams.delete('lang');
    history.replaceState(history.state, '', url);
  }
  const update = (locale: Locale) => {
    document.documentElement.lang = locale;
    document.title = surface === 'lab'
      ? locale === 'en' ? 'Shanque · Robotics Lab' : '山雀 · 机器人实验室'
      : locale === 'en' ? 'Shanque · AIGE Editor' : '山雀 · AIGE 编辑器';
  };
  update(useLocale.getState());
  useLocale.subscribe(update);
  window.addEventListener('storage', e => {
    if (e.key === preference && isLocale(e.newValue)) useLocale.setState(e.newValue, true);
  });
}
