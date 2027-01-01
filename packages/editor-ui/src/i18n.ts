import { create } from 'zustand';
import { en } from './en';

export type Locale = 'zh-CN' | 'en';
type Message = keyof typeof en;
const preference = 'shanque.editor.locale';
const zh: Partial<Record<Message, string>> = { '关闭（禁用）': '关闭', '按高': '高', '复制文本': '复制', '缩放后缀': '缩放', '右括号': '）' };

export function translator(locale: Locale) {
  const text = (key: Message): string => locale === 'en' ? en[key] : zh[key] ?? key;
  // Only use label for editor-owned metadata whose type is wider than Message.
  const label = (value: string) => Object.hasOwn(en, value) ? text(value as Message) : value;
  return Object.assign(text, { label });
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

export function useText() {
  return translations[useLocale()];
}

export function setLocale(locale: Locale) {
  useLocale.setState(locale, true);
  try { localStorage.setItem(preference, locale); } catch { /* Keep the in-memory choice. */ }
}

function updateDocument(locale: Locale) {
  document.documentElement.lang = locale;
  document.title = locale === 'en' ? 'Shanque · AIGE Editor' : '山雀 · AIGE 编辑器';
}
if (typeof document !== 'undefined') {
  updateDocument(useLocale.getState());
  useLocale.subscribe(updateDocument);
}
