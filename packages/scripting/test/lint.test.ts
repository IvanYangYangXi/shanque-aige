import { describe, expect, it } from 'vitest';
import { lintScript } from '../src/lint';

const codes = (src: string) => lintScript('scripts/a.ts', src).diagnostics.map((d) => d.code);
const hit = (src: string, code: string) => expect(codes(src)).toContain(code);
const miss = (src: string, code: string) => expect(codes(src)).not.toContain(code);

describe('lint 规则（docs/04 第 13.6.1 节）', () => {
  it('aige/no-restricted-import', () => {
    hit("import * as THREE from 'three';", 'aige/no-restricted-import');
    hit("import { x } from 'three/examples/foo';", 'aige/no-restricted-import');
    hit("import R from '@dimforge/rapier3d-compat';", 'aige/no-restricted-import');
    hit("import fs from 'node:fs';", 'aige/no-restricted-import');
    hit("import { bindWorld } from '@aige/sdk/host';", 'aige/no-restricted-import');
    hit("import { x } from '../outside';", 'aige/no-restricted-import');
    hit("const m = import('./b');", 'aige/no-restricted-import');
    hit("const m = require('fs');", 'aige/no-restricted-import');
    hit("export * from 'three';", 'aige/no-restricted-import');
    miss("import { defineComponent, t } from '@aige/sdk';", 'aige/no-restricted-import');
    miss("import { Coin } from './pickup';", 'aige/no-restricted-import');
    miss("import { Coin } from './sub/../pickup.ts';", 'aige/no-restricted-import');
  });
  it('诊断带位置、提示和代码行', () => {
    const d = lintScript('scripts/pickup.ts', "import * as THREE from 'three';\nconst a = 1;").diagnostics[0]!;
    expect(d).toMatchObject({ file: 'scripts/pickup.ts', line: 1, col: 1, endLine: 1, endCol: 32, severity: 'error', source: 'lint', code: 'aige/no-restricted-import', snippet: "import * as THREE from 'three';" });
    expect(d.hint).toBeTruthy();
  });
  it('aige/no-dom', () => {
    hit('export function f() { return window.innerWidth; }', 'aige/no-dom');
    hit('document.title;', 'aige/no-dom');
    hit('fetch("x");', 'aige/no-dom');
    hit('const g = globalThis;', 'aige/no-dom');
    hit('const el: any = HTMLCanvasElement;', 'aige/no-dom');
    hit('process.exit(1);', 'aige/no-dom');
    miss('function f(window: number) { return window + 1; }', 'aige/no-dom');
    miss('function f() { const document = 3; return document; }', 'aige/no-dom');
    miss('const o = { window: 1 }; o.window;', 'aige/no-dom');
    miss('let x: Window | undefined;', 'aige/no-dom');
  });
  it('aige/no-math-random', () => {
    hit('const a = Math.random();', 'aige/no-math-random');
    hit("const a = Math['random']();", 'aige/no-math-random');
    hit('const { random } = Math;', 'aige/no-math-random');
    miss('const a = Math.max(1, 2);', 'aige/no-math-random');
    miss('function f(Math: { random(): number }) { return Math.random(); }', 'aige/no-math-random');
  });
  it('aige/no-date-now', () => {
    hit('const a = Date.now();', 'aige/no-date-now');
    hit('const a = new Date();', 'aige/no-date-now');
    hit('const a = Date();', 'aige/no-date-now');
    hit('const a = performance.now();', 'aige/no-date-now');
    miss('const a = new Date(2020, 1, 1);', 'aige/no-date-now');
    miss('const a = Date.UTC(2020, 1);', 'aige/no-date-now');
  });
  it('aige/no-global-alias', () => {
    hit('const M = Math;', 'aige/no-global-alias');
    hit('f(Date);', 'aige/no-global-alias');
    hit('const p = performance;', 'aige/no-global-alias');
    miss('const a = Math.PI;', 'aige/no-global-alias');
  });
  it('aige/no-timers', () => {
    hit('setTimeout(() => 1, 10);', 'aige/no-timers');
    hit('setInterval(() => 1, 10);', 'aige/no-timers');
    hit('queueMicrotask(() => 1);', 'aige/no-timers');
    miss('function f(setTimeout: (f: () => void) => void) { setTimeout(() => {}); }', 'aige/no-timers');
  });
  it('aige/no-eval', () => {
    hit('eval("1");', 'aige/no-eval');
    hit('const f = new Function("return 1");', 'aige/no-eval');
    hit('const f = Function("return 1");', 'aige/no-eval');
    miss('const o = { eval: 1 }; o.eval;', 'aige/no-eval');
  });
  it('aige/define-at-top-level', () => {
    hit("import { defineSystem } from '@aige/sdk';\nfunction f() { defineSystem({ name: 'A', phase: 'logic', update() {} }); }", 'aige/define-at-top-level');
    hit("import { defineComponent } from '@aige/sdk';\nif (true) { defineComponent('A', {}); }", 'aige/define-at-top-level');
    miss("import { defineComponent, t } from '@aige/sdk';\nexport const A = defineComponent('A', { v: t.number(0) });", 'aige/define-at-top-level');
  });
  it('aige/no-console（warning）', () => {
    const d = lintScript('scripts/a.ts', 'console.log(1);').diagnostics;
    expect(d[0]).toMatchObject({ code: 'aige/no-console', severity: 'warning' });
    miss('const console = { log() {} }; console.log(1);', 'aige/no-console');
  });
  it('aige/no-module-state（warning）', () => {
    hit('let n = 0;', 'aige/no-module-state');
    hit('var n = 0;', 'aige/no-module-state');
    hit('const cache = new Map();', 'aige/no-module-state');
    hit('export const list = [];', 'aige/no-module-state');
    hit('const o = {} as Record<string, number>;', 'aige/no-module-state');
    miss('const SPEED = 4;', 'aige/no-module-state');
    miss('function f() { let n = 0; const m = new Map(); return [n, m]; }', 'aige/no-module-state');
  });
  it('语法错误时 lint 不报（由构建报告）', () => {
    expect(lintScript('scripts/a.ts', 'const = ;').parseOk).toBe(false);
  });
});
