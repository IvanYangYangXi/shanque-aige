// 复用模块“公开 API 零修改”检查（docs/10 M5 验收）：
//   1. 源码：git diff <基线> -- modules/<模块>，复用模块的文件必须一字不差；
//   2. 公开 API：分别在基线和当前工作区用 tsc 生成模块的声明文件（.d.ts），逐个文件比较，并列出每个模块的导出清单。
// 基线默认是当前分支和 main 的分叉点（git merge-base HEAD main）。
// --fixes：允许这些模块有源码改动（修 bug，例如 mod-encounter 的掉落时序），但公开 API（声明文件）仍必须一字不差。
// 用法：node tools/check-module-api.mjs [--base <commit>] [--modules mod-ai,mod-combat,...] [--fixes mod-encounter] [--out <清单 json>]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
  base: { type: 'string' },
  modules: { type: 'string', default: 'mod-ai,mod-combat,mod-status,mod-encounter,mod-bot,mod-character,mod-ability,mod-reward' },
  out: { type: 'string' },
  fixes: { type: 'string', default: '' },
} });
const git = (...a) => execFileSync('git', a, { cwd: engine, encoding: 'utf8' }).trim();
const base = values.base ?? git('merge-base', 'HEAD', 'main');
const mods = values.modules.split(',').map((s) => s.trim()).filter(Boolean);
const fixes = new Set(values.fixes.split(',').map((s) => s.trim()).filter(Boolean));
let failed = 0;
console.log('基线 ' + base.slice(0, 8) + '（' + git('log', '-1', '--format=%s', base).slice(0, 60) + '）');

// 1. 源码
for (const m of mods) {
  const diff = git('diff', '--stat', base, '--', 'modules/' + m);
  if (diff && fixes.has(m)) console.log('  ✓ ' + m + ' 源码有修复（--fixes，公开 API 必须相同）：' + diff.split('\n').pop().trim());
  else if (diff) { failed++; console.log('  ✕ ' + m + ' 源码有改动：\n' + diff); } else console.log('  ✓ ' + m + ' 源码与基线相同');
}

// 2. 声明文件
const tmp = mkdtempSync(path.join(os.tmpdir(), 'aige-api-'));
const baseDir = path.join(tmp, 'base');
mkdirSync(baseDir);
execFileSync('git', ['archive', '--format=tar', '-o', path.join(tmp, 'base.tar'), base, 'modules', 'packages/sdk/types', 'packages/editor-sdk/src'], { cwd: engine });
execFileSync('tar', ['-xf', 'base.tar', '-C', 'base'], { cwd: tmp }); // 相对路径：GNU tar 会把 “C:” 当成远程主机
const tsc = path.join(engine, 'node_modules/typescript/bin/tsc');
const tsBin = existsSync(tsc) ? [process.execPath, [tsc]] : ['npx', ['tsc']];
function emit(rootDir, outDir) {
  const cfg = JSON.parse(readFileSync(path.join(rootDir, 'modules/tsconfig.json'), 'utf8'));
  cfg.compilerOptions = { ...cfg.compilerOptions, noEmit: false, declaration: true, emitDeclarationOnly: true, outDir, rootDir: path.join(rootDir, 'modules'), allowImportingTsExtensions: false };
  cfg.include = mods.map((m) => './' + m + '/src/**/*.ts');
  const file = path.join(rootDir, 'modules', 'tsconfig.api.json');
  writeFileSync(file, JSON.stringify(cfg));
  try { execFileSync(tsBin[0], [...tsBin[1], '-p', file], { cwd: rootDir, encoding: 'utf8', stdio: 'pipe' }); }
  catch (e) { console.log('  （tsc 输出）' + String(e.stdout ?? e.message).slice(0, 600)); }
  finally { rmSync(file, { force: true }); }
}
const outBase = path.join(tmp, 'api-base'), outHead = path.join(tmp, 'api-head');
emit(baseDir, outBase);
emit(engine, outHead);
const walk = (d) => (existsSync(d) ? readdirSync(d).flatMap((n) => { const p = path.join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; }) : []);
const report = { base, at: new Date().toISOString(), modules: {} };
for (const m of mods) {
  const a = walk(path.join(outBase, m)).filter((f) => f.endsWith('.d.ts')).map((f) => path.relative(path.join(outBase, m), f).replace(/\\/g, '/')).sort();
  const b = walk(path.join(outHead, m)).filter((f) => f.endsWith('.d.ts')).map((f) => path.relative(path.join(outHead, m), f).replace(/\\/g, '/')).sort();
  const changed = [...new Set([...a, ...b])].filter((f) => !a.includes(f) || !b.includes(f) || readFileSync(path.join(outBase, m, f), 'utf8') !== readFileSync(path.join(outHead, m, f), 'utf8'));
  const idx = path.join(outHead, m, 'src/index.d.ts');
  const text = existsSync(idx) ? readFileSync(idx, 'utf8') : '';
  const names = [...text.matchAll(/export (?:declare )?(?:const|function|interface|type|class|let)\s+([A-Za-z0-9_]+)/g)].map((x) => x[1]);
  const reexports = [...text.matchAll(/export \* from '([^']+)'/g)].map((x) => x[1]);
  report.modules[m] = { declarationFiles: b.length, exports: names, reexports, changed };
  if (!b.length) { failed++; console.log('  ✕ ' + m + ' 没有生成声明文件'); }
  else if (changed.length) { failed++; console.log('  ✕ ' + m + ' 公开 API 变化：' + changed.join('、')); }
  else console.log('  ✓ ' + m + ' 公开 API 相同（' + b.length + ' 个声明文件，' + names.length + ' 个导出' + (reexports.length ? '，再导出 ' + reexports.join('、') : '') + '）');
}
if (values.out) writeFileSync(values.out, JSON.stringify(report, null, 2) + '\n');
rmSync(tmp, { recursive: true, force: true });
console.log(failed ? '失败 ' + failed + ' 项' : '复用模块公开 API 零修改（' + mods.length + ' 个模块）');
process.exit(failed ? 1 : 0);