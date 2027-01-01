import { describe, expect, it, vi } from 'vitest';
import { en } from '../src/en';
import { historyLabel, workflowDetail } from '../src/display-messages';
import { labError } from '../src/robotics/lab-error';
import { loadLocale, setLocale, translator, useLocale } from '../src/i18n';

describe('editor locale', () => {
  it('preserves names, validation ranges and file paths in translated messages', () => {
    const english = translator('en');
    const chinese = translator('zh-CN');
    expect(historyLabel('重命名 保存 → 关闭', english)).toBe('Rename 保存 → 关闭');
    expect(historyLabel('重命名 保存 → 关闭', chinese)).toBe('重命名 保存 → 关闭');
    expect(historyLabel('机器人 · 写入鸭头关键帧', english)).toContain('Robotics');
    const detail = 'Bot 远山 3 局，通关率 0%，平均 2.5 秒（data/测试.json）：没有通关的局';
    const check = { id: 'bot-clear', manual: false, detail };
    expect(workflowDetail(check, english)).toBe('Bot 远山 · 3 runs · 0% cleared · mean 2.5 s (data/测试.json) · No clears');
    expect(workflowDetail(check, chinese)).toBe(detail);
    expect(labError('Error: kp 超出允许范围 0～2.5', english)).toBe('kp outside allowed range 0–2.5');
    expect(labError('Error: 仿真轨迹无效', english)).toBe('Invalid simulation trajectory.');
    expect(labError('自定义诊断', english)).toBe('自定义诊断');
  });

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
