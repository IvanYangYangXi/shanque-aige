// 项目引用玩法模块（docs/04 第 13.11 节）：解析 project.json 的 modules、和项目脚本一起打包、组件进注册表、
// 报错位置映射到模块文件、编辑器扩展 bundle。
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EditorExtensionBuilder, resolveModules, ScriptBuilder } from '../src';

function project(modules: Record<string, string>) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'aige-mod-'));
  const w = (rel: string, text: string) => { mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); writeFileSync(path.join(dir, rel), text); };
  w('project.json', JSON.stringify({ format: 'aige.project/1', name: 'm', startScene: 'scenes/main.scene.json', modules }));
  w('engine/modules/mod-a/package.json', JSON.stringify({ name: '@aige/mod-a', version: '0.1.0' }));
  w('engine/modules/mod-a/src/index.ts', "import { defineComponent, t } from '@aige/sdk';\nimport { helper } from './util';\nexport const Hp = defineComponent('ModHp', { v: t.number(helper()) });\n");
  w('engine/modules/mod-a/src/util.ts', 'export const helper = () => 5;\n');
  w('engine/modules/mod-a/editor/index.ts', "import { registerPanel } from '@aige/editor-sdk';\nregisterPanel({ id: 'p', title: 'P', render() {} });\n");
  w('engine/modules/mod-b/package.json', JSON.stringify({ name: '@aige/mod-b', version: '0.1.0', dependencies: { '@aige/mod-a': '0.1.0' } }));
  w('engine/modules/mod-b/src/index.ts', "import { defineSystem } from '@aige/sdk';\nimport { Hp } from '@aige/mod-a';\ndefineSystem({ name: 'ModB', phase: 'logic', query: [Hp], update() {} });\n");
  w('scripts/game.ts', "import { defineSystem } from '@aige/sdk';\nimport { Hp } from '@aige/mod-a';\ndefineSystem({ name: 'Game', phase: 'logic', query: [Hp], update() {} });\n");
  return { dir, engine: path.join(dir, 'engine'), w };
}

describe('项目引用玩法模块', () => {
  it('按依赖顺序解析（被依赖的在前）', async () => {
    const p = project({ '@aige/mod-b': '0.1.0' });
    const r = await resolveModules(p.dir, p.engine);
    expect(r.diagnostics).toEqual([]);
    expect(r.modules.map((m) => m.name)).toEqual(['@aige/mod-a', '@aige/mod-b']);
  });
  it('不存在的模块报错（project.json）', async () => {
    const p = project({ '@aige/mod-zzz': '0.1.0' });
    const r = await resolveModules(p.dir, p.engine);
    expect(r.diagnostics[0]!.file).toBe('project.json');
  });
  it('模块和项目脚本打进同一个 bundle，组件和系统带模块路径', async () => {
    const p = project({ '@aige/mod-b': '0.1.0' });
    const b = new ScriptBuilder({ root: p.dir, engineHome: p.engine });
    const r = await b.ensureBuilt();
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(r.manifest!.components.map((c) => c.name)).toContain('ModHp');
    expect(r.manifest!.components.find((c) => c.name === 'ModHp')!.source).toBe('@aige/mod-a/src/index.ts');
    expect(r.manifest!.systems.map((s) => s.name)).toEqual(['ModB', 'Game']);
    expect(r.manifest!.systems[0]!.file).toBe('@aige/mod-b/src/index.ts');
    // 改模块源码触发重新构建
    p.w('engine/modules/mod-a/src/util.ts', 'export const helper = () => 6;\n');
    const r2 = await b.ensureBuilt();
    expect(r2.rebuilt).toBe(true);
    await b.dispose();
  });
  it('模块里的 lint 规则照常生效（Math.random 报在模块文件上）', async () => {
    const p = project({ '@aige/mod-a': '0.1.0' });
    p.w('engine/modules/mod-a/src/util.ts', 'export const helper = () => Math.random();\n');
    const b = new ScriptBuilder({ root: p.dir, engineHome: p.engine });
    const r = await b.ensureBuilt();
    const e = r.diagnostics.find((d) => d.code === 'aige/no-math-random');
    expect(e?.file).toBe('@aige/mod-a/src/util.ts');
    await b.dispose();
  });
  it('没有在 project.json 声明的模块不能导入', async () => {
    const p = project({});
    const b = new ScriptBuilder({ root: p.dir, engineHome: p.engine });
    const r = await b.ensureBuilt();
    expect(r.diagnostics.some((d) => d.code === 'aige/no-restricted-import' && d.file === 'scripts/game.ts')).toBe(true);
    await b.dispose();
  });
  it('编辑器扩展：模块的 editor/ 和项目的 scripts/editor/ 打成一个 bundle', async () => {
    const p = project({ '@aige/mod-a': '0.1.0' });
    p.w('scripts/editor/tools.ts', "import { registerCommand } from '@aige/editor-sdk';\nregisterCommand({ id: 'x', label: 'X', run: () => 1 });\n");
    const eb = new EditorExtensionBuilder(p.dir, p.engine);
    const { bundle } = await eb.ensureBuilt();
    expect(bundle.status).toBe('ok');
    expect(bundle.sources).toEqual(['@aige/mod-a/editor/index.ts', 'scripts/editor/tools.ts']);
    const calls: string[] = [];
    const esdk = { registerPanel: (d: { id: string }) => calls.push('panel:' + d.id), registerCommand: (d: { id: string }) => calls.push('cmd:' + d.id) };
    new Function('__aige_editor_sdk', '__aige_sdk', bundle.code)(esdk, {});
    expect(calls).toEqual(['panel:p', 'cmd:x']);
    // 内容没变时不重新构建
    expect((await eb.ensureBuilt()).rebuilt).toBe(false);
  });
});
