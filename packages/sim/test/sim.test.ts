// 无头模拟单元测试：一局、确定性、Bot（内置和项目）、事件指标、结束条件、汇总、脚本报错。
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { metricsOf, normalizeWorldSettings, TerrainChunk, World, type SceneDoc } from '@aige/core';
import { evaluateExpr } from '@aige/runtime/logic';
import { checkEvalExpr } from '../../scripting/src/evalcheck';
import { ScriptBuilder } from '../../scripting/src/builder';
import { histogram, quantile, runBatch, runOnce, sameResult, stats, summarize, type SimBatchSpec } from '../src/index';
import { COLLECT_SCRIPT, SCENE } from './fixture';

const dir = mkdtempSync(path.join(os.tmpdir(), 'aige-sim-'));
mkdirSync(path.join(dir, 'scripts'), { recursive: true });
const builder = new ScriptBuilder({ root: dir });
afterAll(() => builder.dispose());

async function bundle(src: string) {
  writeFileSync(path.join(dir, 'scripts/game.ts'), src);
  const r = await builder.ensureBuilt();
  expect(r.status, JSON.stringify(r.diagnostics)).toBe('ok');
  return { id: r.id!, code: builder.current!.code, components: r.manifest!.components, manifest: r.manifest! };
}

const spec = (b: Awaited<ReturnType<typeof bundle>>, extra: Partial<SimBatchSpec> = {}): SimBatchSpec => ({
  scene: SCENE as unknown as SceneDoc, scripts: { id: b.id, code: b.code, components: b.components }, duration: 60,
  bot: { name: 'aige.seek', params: { target: { components: ['Coin'] }, tolerance: 0.1 } },
  metrics: [{ name: 'ev.pickups', event: 'pickup.collected', by: 'kind' }, { name: 'ev.value', event: 'pickup.collected', kind: 'sum', field: 'value' }],
  ...extra,
});

describe('无头模拟', () => {
  it('清单收集 defineBot', async () => {
    const b = await bundle(COLLECT_SCRIPT());
    expect(b.manifest.bots?.map((x) => x.name)).toEqual(['Greedy']);
    expect(b.manifest.bots?.[0]).toMatchObject({ file: 'scripts/game.ts' });
  });

  it('内置 seek Bot 拿完全部收集物，脚本 finish 结束本局；事件指标与脚本指标一致', async () => {
    const b = await bundle(COLLECT_SCRIPT());
    const r = await runOnce(spec(b), 1);
    expect(r.error).toBeUndefined();
    expect(r.outcome).toBe('win');
    expect(r.totals['pickup.count']).toBe(8);
    expect(r.totals['ev.pickups']).toBe(8);
    expect(r.totals['ev.value']).toBe(r.totals['pickup.value']);
    expect(r.by['ev.pickups']).toEqual(Object.fromEntries(Object.entries(r.by['pickup.count']!)));
    expect(r.samples['pickup.time']).toHaveLength(8);
    expect(r.duration).toBeGreaterThan(1);
    expect(r.duration).toBeLessThan(60);
    expect(r.speed).toBeGreaterThan(20);
    expect(r.scriptErrors).toEqual([]);
  });

  it('确定性：同种子两次结果完全相同，不同种子不同', async () => {
    const b = await bundle(COLLECT_SCRIPT());
    const a1 = await runOnce(spec(b), 42);
    const a2 = await runOnce(spec(b), 42);
    const c = await runOnce(spec(b), 43);
    expect(sameResult(a1, a2)).toBe(true);
    expect(sameResult(a1, c)).toBe(false);
  });

  it('项目 Bot（defineBot）：press 动作计数、动作层注入', async () => {
    const b = await bundle(COLLECT_SCRIPT());
    const r = await runOnce(spec(b, { bot: { name: 'Greedy' } }), 3);
    expect(r.outcome).toBe('win');
    expect(r.botActions.dash ?? 0).toBe(r.totals['player.action'] ?? 0);
  });

  it('结束条件 none / 超时；idle Bot 到时长结束为 timeout', async () => {
    const b = await bundle(COLLECT_SCRIPT());
    const idle = await runOnce(spec(b, { bot: { name: 'idle' }, duration: 2 }), 1);
    expect(idle.outcome).toBe('timeout');
    expect(idle.frames).toBe(120);
    const ev = await runOnce(spec(b, { end: [{ event: 'pickup.collected', outcome: 'first' }] }), 1);
    expect(ev.outcome).toBe('first');
    expect(ev.totals['ev.pickups']).toBe(1);
  });

  it('脚本运行时错误：系统停用并按系统合并', async () => {
    const b = await bundle(COLLECT_SCRIPT({ bug: true }));
    const r = await runOnce(spec(b, { duration: 3 }), 1);
    expect(r.scriptErrors).toHaveLength(1);
    expect(r.scriptErrors[0]).toMatchObject({ system: 'Pickup', count: 1 });
    const mapped = await builder.mapRuntimeStack(b.id, r.scriptErrors[0]!.stack);
    expect(mapped.top?.file).toBe('scripts/game.ts');
  });

  it('多局汇总：结局比例、分位数、占比、倍速', async () => {
    const b = await bundle(COLLECT_SCRIPT());
    const out = await runBatch(spec(b), [1, 2, 3, 4, 5, 6]);
    expect(out.results).toHaveLength(6);
    const s = summarize(out.results);
    expect(s.outcomes.win?.count).toBe(6);
    expect(s.totals['pickup.count']?.mean).toBe(8);
    const shares = s.shares['pickup.count']!;
    expect(Object.values(shares).reduce((a, x) => a + x.share, 0)).toBeCloseTo(1, 2);
    expect(s.samples['pickup.time']?.n).toBe(48);
    expect(s.speed.min).toBeGreaterThan(20);
  });

  it('游戏 UI 的选择交给 Bot 的 choose；物理查询用真实 Rapier', async () => {
    const src = [
      "import { defineComponent, defineSystem, defineBot, t, metrics, ui, physics, time } from '@aige/sdk';",
      "export const Asker = defineComponent('Asker', { asked: t.bool(false), picked: t.number(-1), reported: t.bool(false) });",
      "defineSystem({ name: 'Ask', phase: 'logic', query: [Asker], update({ entities }) {",
      "  for (const e of entities) { const a = e.get(Asker)!; if (a.asked || time.frame < 5) continue; a.asked = true;",
      "    ui.cards({ title: '选一个', options: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] }).then((i) => { a.picked = i; });",
      "    const hit = physics.raycast([0, 5, 0], [0, -1, 0], 20);",
      "    metrics.set('ray.distance', hit ? hit.distance : -1);",
      "  }",
      "  for (const e of entities) { const a = e.get(Asker)!; if (a.picked >= 0 && !a.reported) { a.reported = true; metrics.count('choice', 1, String(a.picked)); metrics.set('choice.frame', time.frame); } }",
      "  if (time.frame === 30) metrics.finish('done');",
      "} });",
      "defineBot({ name: 'PickLast', think() {}, choose(_b, req) { return req.options.length - 1; } });",
    ].join('\n');
    const b = await bundle(src);
    const scene = { ...SCENE, entities: [...SCENE.entities.filter((e) => e.name === 'Ground'), { id: 'e_a', name: 'Asker', parent: null, tags: [], components: { Transform: { pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, Asker: { asked: false } } }] };
    const r = await runOnce({ scene: scene as unknown as SceneDoc, scripts: { id: b.id, code: b.code, components: b.components }, duration: 2, bot: { name: 'PickLast' } }, 1);
    expect(r.outcome).toBe('done');
    expect(r.by.choice).toEqual({ '2': 1 });
    expect(r.botActions['choice:cards']).toBe(1);
    expect(r.values['choice.frame']).toBe(6); // 第 5 步提问，选择结果在下一步就能读到
    expect(r.values['ray.distance']).toBeCloseTo(5, 3);
  });

  it('大场景地形：高度场碰撞体在无头里生效', async () => {
    const b = await bundle([
      "import { defineComponent, defineSystem, Transform, metrics } from '@aige/sdk';",
      "export const Probe = defineComponent('Probe', {});",
      "defineSystem({ name: 'Probe', phase: 'post-logic', query: [Probe, Transform], update({ entities }) { for (const e of entities) metrics.set('y', e.get(Transform)!.pos[1]); } });",
    ].join('\n'));
    const settings = normalizeWorldSettings({ chunkSize: 16, chunks: ['0_0'] } as never);
    const chunk = TerrainChunk.flat('0_0', settings, 2);
    const scene = { format: 'aige.scene/1', id: 's_t', settings: {}, entities: [{ id: 'e_box', name: 'Box', parent: null, tags: [], components: { Transform: { pos: [8, 6, 8], rot: [0, 0, 0], scale: [1, 1, 1] }, RigidBody: { type: 'dynamic', mass: 1, linearDamping: 0, angularDamping: 0, gravityScale: 1, lockRotation: true }, Collider: { shape: 'box', size: [1, 1, 1], offset: [0, 0, 0], friction: 0.5, restitution: 0, sensor: false }, Probe: {} } }] };
    const base = { scene: scene as unknown as SceneDoc, scripts: { id: b.id, code: b.code, components: b.components }, duration: 3 };
    const without = await runOnce(base, 1);
    const withTerrain = await runOnce({ ...base, terrain: { settings, chunks: [{ key: '0_0', heights: chunk.heights }] } }, 1);
    expect(without.values.y).toBeLessThan(-10);
    expect(withTerrain.values.y).toBeCloseTo(2.5, 1);
  });

  it('run_eval 能读 metrics', () => {
    const w = new World(1);
    metricsOf(w).count('a.b', 2, 'x');
    expect(checkEvalExpr("metrics.totals['a.b']")).toEqual([]);
    expect(evaluateExpr(w, "metrics.totals['a.b']").value).toBe(2);
    expect(evaluateExpr(w, 'metrics.by').value).toEqual({ 'a.b': { x: 2 } });
  });

  it('统计函数', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(stats([1, 2, 3, 4, 5])).toMatchObject({ n: 5, mean: 3, min: 1, p50: 3, max: 5 });
    expect(histogram([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 5).counts).toEqual([2, 2, 2, 2, 3]);
  });
});