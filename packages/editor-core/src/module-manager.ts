import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseProject, toFileText } from '@aige/core';
import { readPlugin, resolveModules } from '@aige/scripting';
import { CoreError } from './errors';
import { atomicWrite, sha1 } from './fsutil';
import type { ProjectService } from './project';
import type { TxnSource } from './history';

const builtin = /^@aige\/mod-[a-z][a-z0-9-]*$/;

async function catalog(home: string) {
  const dir = path.join(home, 'modules');
  const items = [];
  for (const folder of (await fs.readdir(dir)).sort()) {
    if (!builtin.test('@aige/' + folder)) continue;
    const raw = await fs.readFile(path.join(dir, folder, 'package.json'), 'utf8').catch(() => null);
    if (!raw) continue;
    let pkg, plugin;
    try {
      pkg = JSON.parse(raw);
      if (!pkg || typeof pkg !== 'object') throw Error('无效 package.json');
      plugin = readPlugin(pkg.aige?.plugin);
    } catch (e) {
      items.push({ name: '@aige/' + folder, version: '', description: '', plugin: undefined, dependencies: [], error: (e as Error).message });
      continue;
    }
    items.push({ name: '@aige/' + folder, version: String(pkg.version), description: String(pkg.description ?? ''),
      ...(typeof pkg.descriptionEn === 'string' ? { descriptionEn: pkg.descriptionEn } : {}),
      ...(plugin ? { plugin } : {}),
      dependencies: Object.keys(pkg.dependencies ?? {}).filter((key) => builtin.test(key)) });
  }
  return items;
}

function names(input: unknown, key: string): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || !input.every((n) => typeof n === 'string' && builtin.test(n))) {
    throw new CoreError('VALIDATION_FAILED', key + ' 需要内置模块包名数组');
  }
  return [...new Set<string>(input)];
}

export class ModuleManager {
  private busy = false;
  constructor(private project: ProjectService, private home: string) {}

  async run(params: Record<string, unknown>, source: TxnSource) {
    if (this.busy) throw new CoreError('BUSY', '模块正在更新，请稍后重试');
    this.busy = true;
    try { return await this.plan(params, source); } finally { this.busy = false; }
  }

  private async plan(params: Record<string, unknown>, source: TxnSource) {
    const p = this.project;
    const file = path.join(p.root, 'project.json');
    const before = await fs.readFile(file, 'utf8');
    const parsed = parseProject(before);
    const doc = JSON.parse(before);
    const current: Record<string, string> = Array.isArray(doc.modules)
      ? Object.fromEntries(doc.modules.map((name: string) => [name, '*'])) : parsed.modules ?? {};
    const available = await catalog(this.home);
    const action = params.action ?? 'list';
    if (action === 'list') {
      const byCapability: Record<string, string[]> = Object.create(null);
      for (const item of available) for (const id of item.plugin?.provides ?? []) (byCapability[id] ??= []).push(item.name);
      return { available, byCapability, current, txn: null };
    }
    if (action !== 'preview' && action !== 'apply') throw new CoreError('VALIDATION_FAILED', 'action 需要 list、preview 或 apply');
    const add = names(params.add, 'add'), remove = names(params.remove, 'remove');
    if (!add.length && !remove.length) throw new CoreError('VALIDATION_FAILED', '请指定 add 或 remove');
    const next = { ...current };
    for (const key of remove) {
      if (add.includes(key) || !Object.hasOwn(current, key)) throw new CoreError('VALIDATION_FAILED', '不能移除：' + key);
      delete next[key];
    }
    for (const key of add) {
      const item = available.find((m) => m.name === key);
      if (!item) throw new CoreError('NOT_FOUND', '本机没有模块 ' + key);
      next[key] = item.version;
    }
    const resolved = await resolveModules(p.root, this.home, [], next);
    const conflicts = resolved.diagnostics.map((d) => d.message);
    for (const m of resolved.modules) {
      if (remove.includes(m.name)) conflicts.push(m.name + ' 仍被其他模块依赖，请同时移除上游模块');
      else if (!m.local && !Object.hasOwn(next, m.name)) next[m.name] = m.version;
    }
    if (remove.length) {
      const scripts = path.join(p.root, 'scripts');
      for (const rel of await fs.readdir(scripts, { recursive: true }).catch((e) => {
        if (e.code === 'ENOENT') return [] as string[];
        throw e;
      })) {
        if (!/\.[jt]sx?$/.test(rel)) continue;
        const text = await fs.readFile(path.join(scripts, rel), 'utf8');
        for (const key of remove) if (text.includes("'" + key + "'") || text.includes('"' + key + '"')) {
          conflicts.push('scripts/' + rel + ' 仍引用 ' + key);
        }
      }
    }
    const added = Object.keys(next).filter((k) => !(k in current));
    const updated = Object.keys(next).filter((k) => k in current && current[k] !== next[k]);
    const token = sha1(JSON.stringify([before, add, remove, next, conflicts, resolved.modules.map(m => m.plugin)]));
    const result = { current, next, added, updated, removed: remove, conflicts, token };
    if (action === 'preview') return { ...result, txn: null };
    if (conflicts.length) throw new CoreError('VALIDATION_FAILED', conflicts.join('；'));
    if (params.token !== token) throw new CoreError('CONFLICT', '配置已变化，请重新 preview 并传回 token');
    if (!added.length && !updated.length && !remove.length) return { ...result, txn: null };
    const after = toFileText({ ...doc, modules: next });
    parseProject(after);
    const write = async (expected: string, value: string) => {
      if (await fs.readFile(file, 'utf8') !== expected) throw new CoreError('CONFLICT', 'project.json 已被修改，请重新检查');
      await atomicWrite(file, value);
      await p.onFileChanged('project.json');
    };
    await write(before, after);
    const txn = p.history.push({ label: '调整玩法模块', source, scene: '', changes: [],
      custom: { undo: () => write(after, before), redo: () => write(before, after) } });
    p.emitEvent({ type: 'history.changed' });
    return { ...result, txn: txn.id };
  }
}
