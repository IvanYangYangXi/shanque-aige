import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { getComponentDef } from '@aige/core';
import { ScriptBuilder } from '../src/builder';

const dir = mkdtempSync(path.join(os.tmpdir(), 'aige-scripting-'));
mkdirSync(path.join(dir, 'scripts'), { recursive: true });
const write = (rel: string, text: string) => writeFileSync(path.join(dir, rel), text);
const builder = new ScriptBuilder({ root: dir });
afterAll(() => builder.dispose());

const PLAYER = [
  "import { defineComponent, defineSystem, input, t } from '@aige/sdk';",
  "export const PlayerMove = defineComponent('PlayerMove', { speed: t.number(4) });",
  "export const Score = defineComponent('Score', { value: t.number(0) });",
  '',
  'defineSystem({',
  "  name: 'PlayerMove', phase: 'logic', query: [PlayerMove, 'Transform'],",
  '  update({ entities, dt }) {',
  '    for (const e of entities) {',
  "      const [x, y] = input.axis2('move');",
  "      const p = e.get(PlayerMove)!;",
  "      const tr = e.get<{ pos: number[] }>('Transform');",
  '      tr.pos[0] += x * p.speed * dt; tr.pos[2] -= y * p.speed * dt;',
  '    }',
  '  },',
  '});',
].join('\n');

describe('脚本构建（docs/04 第 13.4 节）', () => {
  it('构建、提取清单、登记项目组件', async () => {
    write('scripts/player.ts', PLAYER);
    const r = await builder.ensureBuilt();
    expect(r.diagnostics).toEqual([]);
    expect(r.status).toBe('ok');
    expect(r.manifest!.components.map((c) => c.name)).toEqual(['PlayerMove', 'Score']);
    expect(r.manifest!.components[0]).toMatchObject({ source: 'scripts/player.ts', line: 2, builtin: false });
    expect(r.manifest!.systems[0]).toMatchObject({ name: 'PlayerMove', phase: 'logic', query: ['PlayerMove', 'Transform'], file: 'scripts/player.ts', line: 5 });
    expect(getComponentDef('Score')?.builtin).toBe(false);
    const again = await builder.ensureBuilt();
    expect(again.rebuilt).toBe(false);
  });

  it('lint error 阻止发布，组件用上一个成功版本', async () => {
    write('scripts/pickup.ts', "import * as THREE from 'three';\nconst v = new THREE.Vector3();\n");
    const r = await builder.ensureBuilt();
    expect(r.status).toBe('failed');
    expect(r.stale).toBe(true);
    expect(r.diagnostics.filter((d) => d.severity === 'error').map((d) => [d.code, d.file, d.line, d.col])).toEqual([['aige/no-restricted-import', 'scripts/pickup.ts', 1, 1]]);
    expect(r.manifest!.components.map((c) => c.name)).toContain('Score');
  });

  it('语法错误（source=build）带位置', async () => {
    write('scripts/pickup.ts', 'const a = ;\n');
    const r = await builder.ensureBuilt();
    const d = r.diagnostics.find((x) => x.source === 'build')!;
    expect(d).toMatchObject({ file: 'scripts/pickup.ts', line: 1, severity: 'error' });
  });

  it('清单错误：重名、内置组件重名、phase 不合法、query 未定义的组件、顶层异常', async () => {
    write('scripts/pickup.ts', [
      "import { defineComponent, defineSystem, t } from '@aige/sdk';",
      "defineComponent('Score', { v: t.number(0) });",
      "defineComponent('Transform', { v: t.number(0) });",
      "defineSystem({ name: 'Bad', phase: 'render-sync' as any, query: ['Nope'], update() {} });",
    ].join('\n'));
    const r = await builder.ensureBuilt();
    const msgs = r.diagnostics.filter((d) => d.source === 'manifest').map((d) => d.file + ':' + d.line + ' ' + d.message);
    // pickup.ts 按字典序排在 player.ts 前面，所以重复的是 player.ts 里的 Score
    expect(msgs.some((m) => m.startsWith('scripts/player.ts:3') && m.includes('重复定义') && m.includes('scripts/pickup.ts:2'))).toBe(true);
    expect(msgs.some((m) => m.startsWith('scripts/pickup.ts:3') && m.includes('内置组件重名'))).toBe(true);
    expect(msgs.some((m) => m.startsWith('scripts/pickup.ts:4') && m.includes('phase 不合法'))).toBe(true);
    expect(msgs.some((m) => m.includes('未定义的组件：Nope'))).toBe(true);

    write('scripts/pickup.ts', "import { rng } from '@aige/sdk';\n\nconst x = rng.next();\nexport { x };\n");
    const r2 = await builder.ensureBuilt();
    const d = r2.diagnostics.find((x) => x.source === 'manifest')!;
    expect(d).toMatchObject({ file: 'scripts/pickup.ts', line: 3 });
    expect(d.message).toContain('只能在系统');
  });

  it('运行时调用栈映射回源文件的行列', async () => {
    write('scripts/pickup.ts', "import { defineSystem } from '@aige/sdk';\ndefineSystem({ name: 'P', phase: 'logic', update() {\n  const o: any = undefined;\n  o.get(1);\n} });\n");
    const r = await builder.ensureBuilt();
    expect(r.status).toBe('ok');
    const id = r.id!;
    // 在 Node 里执行 bundle，触发异常，拿到真实的栈
    const sdk = await import('@aige/sdk');
    const host = await import('@aige/sdk/host');
    const systems: any[] = [];
    host.beginCollect({ component() {}, system(d) { systems.push(d); } });
    const vm = await import('node:vm');
    vm.runInNewContext(builder.current!.code, { __aige_sdk: sdk }, { filename: 'aige-scripts/build-' + id + '.js' });
    host.endCollect();
    let stack = '';
    try { systems.find((s) => s.name === 'P').update({}); } catch (e) { stack = (e as Error).stack!; }
    const m = await builder.mapRuntimeStack(id, stack);
    expect(m.top).toMatchObject({ file: 'scripts/pickup.ts', line: 4, col: 5 });
    expect(m.frames[0]).toMatch(/^scripts\/pickup\.ts:4:5/);
  });
});