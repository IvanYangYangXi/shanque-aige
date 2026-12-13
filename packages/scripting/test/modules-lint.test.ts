// 引擎自带模块也会进项目脚本构建并被 lint（builder.ts 的 moduleFiles）。
// 模块自己触发 aige/no-module-state 之类的警告时，用户改项目数据也消不掉，项目恒有 warning。
import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { lintScript } from '../src/lint';

const MODULES = path.resolve(__dirname, '../../../modules');

describe('引擎自带模块的 lint', () => {
  it('所有 modules/*/src/index.ts 不产生 warning 级诊断', async () => {
    const dirs = (await fs.readdir(MODULES, { withFileTypes: true })).filter((d) => d.isDirectory() && d.name.startsWith('mod-'));
    expect(dirs.length).toBeGreaterThan(0);
    const bad: string[] = [];
    for (const d of dirs) {
      const file = path.join(MODULES, d.name, 'src/index.ts');
      const text = await fs.readFile(file, 'utf8').catch(() => null);
      if (text === null) continue;
      const r = lintScript('modules/' + d.name + '/src/index.ts', text, { packages: new Set(dirs.map((x) => '@aige/' + x.name)) });
      for (const diag of r.diagnostics.filter((x) => x.severity === 'warning')) bad.push(diag.file + ':' + diag.line + ' ' + diag.code + ' ' + diag.message);
    }
    expect(bad).toEqual([]);
  });
});
