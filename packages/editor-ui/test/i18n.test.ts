import { describe, expect, it, vi } from 'vitest';
import { en } from '../src/en';
import { loadLocale, setLocale, translator, useLocale } from '../src/i18n';

describe('editor locale', () => {
  it('uses exact display keys and preserves unknown strings', () => {
    expect(translator('zh-CN')('关闭（禁用）')).toBe('关闭');
    expect(translator('en')('关闭（禁用）')).toBe('Off');
    expect(translator('en')('关闭')).toBe('Close');
    for (const name of ['玩家的场景', 'Player', 'toString', '__proto__']) {
      expect(translator('en').label(name)).toBe(name);
    }
    for (const [key, value] of Object.entries(en)) {
      expect(value.trim()).not.toBe('');
      const slots = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
      expect(slots(value), key).toEqual(slots(key));
    }
  });

  it('defaults to Chinese and stays usable without storage', () => {
    const storage = { getItem: vi.fn(() => 'invalid'), setItem: vi.fn() };
    vi.stubGlobal('localStorage', storage);
    try {
      expect(loadLocale()).toBe('zh-CN');
      storage.getItem.mockReturnValue('en');
      expect(loadLocale()).toBe('en');
      storage.getItem.mockImplementation(() => { throw Error('denied'); });
      storage.setItem.mockImplementation(() => { throw Error('denied'); });
      expect(loadLocale()).toBe('zh-CN');
      setLocale('en');
      expect(useLocale.getState()).toBe('en');
    } finally {
      setLocale('zh-CN');
      vi.unstubAllGlobals();
    }
  });
});
