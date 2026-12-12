// 运行时脚本宿主（packages/runtime/src/scripts.ts）在 Node 里的集成测试：加载、报错停用、热重载迁移、run_input、run_eval。
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { World } from '@aige/core';
import { ScriptHost, functionLineOffset, type ScriptErrorReport } from '../../runtime/src/scripts';
import { InputDriver } from '../../runtime/src/inject';
import { evaluateExpr } from '../../runtime/src/evaluate';
import { ScriptBuilder } from '../src/builder';

const dir = mkdtempSync(path.join(os.tmpdir(), 'aige-host-'));
mkdirSync(path.join(dir, 'scripts'), { recursive: true });
const builder = new ScriptBuilder({ root: dir });
afterAll(() => builder.dispose());

const SRC = (v: number) => [
  "import { defineComponent, defineSystem, input, t, Transform, events, debug } from '@aige/sdk';",
  "export const Mover = defineComponent('Mover', { speed: t.number(4)" + (v >= 2 ? ", combo: t.number(0)" : '') + ' });',
  'defineSystem({',
  "  name: 'Move', phase: 'logic', query: [Mover, Transform],",
  '  update({ world, entities, dt }) {',
  "    const [x] = input.axis2('move');",
  '    for (const e of entities) { e.get(Transform)!.pos[0] += x * e.get(Mover)!.speed * dt; }',
  v === 1 ? "    world.find('Nobody')!.get(Mover);" : "    debug.watch('n', entities.length);",
  '  },',
  '});',
  '',
].join('\n');

async function bundle(v: number) {
  writeFileSync(path.join(dir, 'scripts/a.ts'), SRC(v));
  const r = await builder.ensureBuilt();
  expect(r.status).toBe('ok');
  return { id: r.id!, code: builder.current!.code, components: r.manifest!.components };
}

describe('运行时脚本宿主', () => {
  it('行号偏移探针', () => { expect(functionLineOffset()).toBeGreaterThanOrEqual(1); });

  it('出错的系统停用并报告映射前的栈；热重载后恢复、迁移数据、保留状态', async () => {
    const w = new World(7);
    const e = w.spawn({ name: 'P', components: { Mover: { speed: 4 } } });
    const errors: ScriptErrorReport[] = [];
    const infos: string[] = [];
    const host = new ScriptHost(w, { onError: (x) => errors.push(x), onLog: () => {}, onInfo: (_l, m) => infos.push(m) });
    const b1 = await bundle(1);
    host.load(b1);
    w.stepFixed(5);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.system).toBe('Move');
    expect(host.disabled.has('Move')).toBe(true);
    const mapped = await builder.mapRuntimeStack(b1.id, errors[0]!.stack);
    expect(mapped.top).toMatchObject({ file: 'scripts/a.ts', line: 8 });

    const rngBefore = w.rng.state();
    const b2 = await bundle(2);
    host.reload(b2);
    expect(host.disabled.size).toBe(0);
    expect(infos.at(-1)).toContain('Mover 新增字段 combo');
    expect(e.get('Mover')).toEqual({ speed: 4, combo: 0 });
    expect(w.rng.state()).toBe(rngBefore);

    // run_input：hold move [1, 0] 1 秒 → x 增加 4
    const x0 = e.get('Transform').pos[0];
    const d = new InputDriver(w, [{ do: 'hold', action: 'move', value: [1, 0], seconds: 1 }]);
    for (let i = 0; i < 100 && !d.completed; i++) w.stepFixed(1);
    expect(d.results[0]).toMatchObject({ status: 'done', frames: 60 });
    expect(e.get('Transform').pos[0] - x0).toBeCloseTo(4, 6);
    expect(evaluateExpr(w, "get('P','Mover').combo").value).toBe(0);
    expect(evaluateExpr(w, 'watches').value).toEqual({ n: 1 });
    host.dispose();
  });
});
