import { expect, it } from 'vitest';
import { parseUiTemplate, uiTemplateDir } from '@aige/core';

it('keeps template files local and preserves script order', () => {
  expect(uiTemplateDir('Shop-2')).toBe('ui/views/Shop-2');
  const scripts = ['lib/setup.js', 'play.js'];
  expect(parseUiTemplate({ scripts })).toEqual({ scripts, markup: [], styles: [], images: {} });
  for (const bad of ['../x', 'a/b', '', true]) expect(() => uiTemplateDir(bad)).toThrow();
  for (const bad of ['../x.js', '/x.js', 'a\\b.js', 'a%2fb.js', 'https://x.js', 'private.json'])
    expect(() => parseUiTemplate({ scripts: [bad] })).toThrow();
  expect(() => parseUiTemplate({ images: { 'assets/icon.png': 'https://example.org' } })).toThrow();
  expect(() => parseUiTemplate({ markup: 'page.html' })).toThrow();
});
