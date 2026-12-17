import { it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { resolveModules, ScriptBuilder, pluginProblems, readPlugin } from '../src';

const info = { api: 1, kind: 'gameplay', provides: ['counter.basic'] };
it('checks conflicts, dependencies and api without relying on registration order', () => {
  const a = { name: 'a', display: 'a', plugin: readPlugin(info) };
  const b = { name: 'b', display: 'b', plugin: readPlugin({ ...info, provides: ['loot.bank'], requires: ['counter.basic'] }) };
  expect(pluginProblems([b, a])[0]).toContain('直接依赖');
  expect(pluginProblems([{ ...b, dependencies: ['a'] }, a])).toEqual([]);
  expect(pluginProblems([b])[0]).toContain('缺少能力');
  expect(pluginProblems([a, { ...a, name: 'b' }])[0]).toContain('能力冲突');
  expect(pluginProblems([{ ...b, dependencies: ['a'], plugin: readPlugin({ ...info, provides: ['loot.bank'], conflicts: ['counter.basic'] }) }, a])[0]).toContain('互斥');
  expect(() => readPlugin({ ...info, api: 2 })).toThrow('API');
  expect(() => readPlugin({ ...info, provides: ['bad'] })).toThrow('provides');
});
it('builds the actual plugin pair and rejects an out-of-package local entry', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aige-plugins-'));
  const engineHome = path.resolve(__dirname, '../../..');
  const b = new ScriptBuilder({ root, engineHome });
  try {
    await mkdir(path.join(root, 'scripts'));
    await writeFile(path.join(root, 'project.json'), JSON.stringify({ modules: { '@aige/mod-response': '0.1.0', '@aige/mod-expedition': '0.1.0' } }));
    await writeFile(path.join(root, 'scripts/main.ts'), "import { respond } from '@aige/mod-response'; import { settleCargo } from '@aige/mod-expedition'; export const api = {respond,settleCargo};");
    expect((await b.ensureBuilt()).diagnostics.filter(x => x.severity === 'error')).toEqual([]);
    await mkdir(path.join(root, 'bad'));
    await writeFile(path.join(root, 'bad/package.json'), JSON.stringify({ name: '@test/mod-bad', version: '1.0.0', aige: { plugin: info, entry: '../scripts/main.ts' } }));
    expect((await resolveModules(root, engineHome, [], { './bad': 'local' })).diagnostics[0]?.message).toContain('越界');
  } finally { await b.dispose(); await rm(root, { recursive: true, force: true }); }
});
