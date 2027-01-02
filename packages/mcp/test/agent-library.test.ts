import { afterEach, beforeEach, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createAgentLibrary } from '@aige/editor-core';
import { Hub } from '../src/hub';
import { projectEngine } from '../src/core-client';
import { recommend } from '../src/tools/agent-library';

const previous = process.env.AIGE_USER_DIR;
const repo = path.resolve(import.meta.dirname, '../../..');
let temp: string, project: string;
function build(id: string) {
  const home = path.join(temp, id);
  for (const part of ['cli', 'editor-ui']) mkdirSync(path.join(home, 'packages', part, 'dist'), {recursive:true});
  writeFileSync(path.join(home, 'packages/cli/dist/aige.mjs'), id);
  writeFileSync(path.join(home, 'packages/editor-ui/dist/editor.js'), 'ui');
  writeFileSync(path.join(home, 'packages/editor-ui/dist/index.html'), 'html');
  writeFileSync(path.join(home, 'package.json'), JSON.stringify({version:'0.1.0'}));
  cpSync(path.join(repo, 'skills'), path.join(home, 'skills'), {recursive:true});
  return home;
}
beforeEach(() => {
  temp = mkdtempSync(path.join(os.tmpdir(), 'aige-library-'));
  process.env.AIGE_USER_DIR = path.join(temp, 'profile');
  project = path.join(temp, 'demo');
  mkdirSync(project);
  writeFileSync(path.join(project, 'project.json'), JSON.stringify({format:'aige.project/1'}));
});
afterEach(() => {
  if (previous === undefined) delete process.env.AIGE_USER_DIR;
  else process.env.AIGE_USER_DIR = previous;
  rmSync(temp, {recursive:true, force:true, maxRetries:3});
});

it('follows the preferred or pinned build and refuses a broken pin', () => {
  const host = build('host'), other = build('other');
  const file = path.join(other, 'skills/skills.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  delete manifest.references; // pre-0.25
  manifest.version = '0.24.0';
  writeFileSync(file, JSON.stringify(manifest));
  const hub = new Hub(host, '0.1.0');
  const current = hub.resolve(project);
  const old = hub.register(other, 'old');
  const load = createAgentLibrary();
  const read = () => load(projectEngine(project, host)?.home ?? host, project);
  hub.prefer(old.build);
  expect(read().version).toBe('0.24.0');
  expect(read().entries.get('aige-guide')?.files.has('references/world.md')).toBe(true);
  hub.bind(project, current.build);
  expect(read().version).toBe(load(host).version);
  hub.bind(project, old.build);
  writeFileSync(path.join(other, 'packages/cli/dist/aige.mjs'), 'altered');
  expect(read).toThrow();
});

it('does not serve new files, changed files or linked references', () => {
  const home = build('restricted');
  const guide = path.join(home, 'skills/aige-guide');
  writeFileSync(path.join(guide,'references/unlisted.md'), 'private');
  writeFileSync(path.join(home,'skills/aige-assets/SKILL.md'), 'corrupt');
  const lib = createAgentLibrary()(home);
  expect(lib.entries.has('aige-assets')).toBe(false);
  expect(lib.entries.get('aige-guide')?.files.has('references/unlisted.md')).toBe(false);
  const links = path.join(home, 'skills/aige-cloud/references');
  rmSync(links, {recursive:true});
  symlinkSync(path.join(repo, 'skills/aige-cloud/references'), links, 'junction');
  expect(createAgentLibrary()(home).entries.has('aige-cloud')).toBe(false);
});

it('prioritizes real errors over workflow stage, and ignores local plugin instructions', () => {
  writeFileSync(path.join(project,'project.json'), JSON.stringify({modules:{'./modules/custom':'local'}}));
  const lib = createAgentLibrary()(repo, project);
  expect([...lib.entries.values()].every(e => e.info.source === 'engine')).toBe(true);
  expect(recommend(lib,{workflow:{stage:'art'}})).toContain('aige-assets');
  expect(recommend(lib,{workflow:{stage:'art'},scripts:{runtimeErrors:1}})[0]).toBe('aige-debug-loop');
  expect(recommend(lib,{scripts:{errors:1}})[0]).toBe('aige-debug-loop');
});
