import { describe, expect, it } from 'vitest';
import { planRoute } from '../editor/route';
import { generateRoomGraph, graphSignature } from '../src/graph';

const biome = { id: 'crypt', length: 7, branchChance: 1, wildScene: 'wild' };
const rooms = ['combat', 'reward', 'shop', 'boss'].map((type) => ({ id: 'r_' + type, type }));
const encounters = [{ roomTypes: ['combat'], maxDepth: 1 }, { roomTypes: ['boss'] }, { weight: 0 }];
const plan = (route: unknown, id = 'crypt') => planRoute({ biome: id, route }, [biome], rooms, encounters);

describe('roomgraph.planRoute', () => {
  it('只预览，补丁不覆盖无关列，写入后各个种子都复现指定顺序', () => {
    const route = ['combat', 'combat', 'shop', 'reward', 'boss'];
    const { tableWrite, signature } = plan(route);
    expect(biome.length).toBe(7);
    expect(tableWrite.table).toBe('biomes');
    expect(tableWrite.upsert[0]).not.toHaveProperty('wildScene');
    const row = { ...biome, ...tableWrite.upsert[0] };
    expect(graphSignature(generateRoomGraph(row, rooms, 1))).toBe(signature);
    for (let seed = 1; seed <= 50; seed++) {
      expect(generateRoomGraph(row, rooms, seed).nodes.map((n) => n.type)).toEqual(route);
    }
  });
  it('允许直达首领，拒绝错误的起终点及中途首领', () => {
    expect(plan(['combat', 'boss']).graph.nodes).toHaveLength(2);
    for (const route of [null, ['combat'], ['shop', 'boss'], ['combat', 'boss', 'boss'], ['combat', 'shop'], ['combat', 'typo', 'boss']]) {
      expect(() => plan(route)).toThrow(/route/);
    }
  });
  it('不静默回退到其他群系、房间或零权重遭遇', () => {
    expect(() => plan(['combat', 'boss'], 'other')).toThrow(/biome/);
    expect(() => plan(['combat', 'elite', 'boss'])).toThrow(/rooms/);
    expect(() => plan(['combat', 'shop', 'combat', 'boss'])).toThrow(/encounters/);
  });
});

describe('固定路线的波次约束', () => {
  const rows = [
    { id: 'intro', roomTypes: ['combat'], maxDepth: 0, waves: [{}] },
    { id: 'pair', roomTypes: ['combat'], minDepth: 2, waves: [{}, {}] },
    { id: 'ignored', weight: 0, waves: [] },
    { id: 'boss', roomTypes: ['boss'], waves: [{}] },
  ];
  const preview = (waveCounts: unknown, pool: Parameters<typeof planRoute>[3] = rows) => planRoute({
    biome: 'crypt', route: ['combat', 'shop', 'combat', 'boss'], waveCounts,
  }, [biome], rooms, pool);

  it('商店不算战斗，零权重不参与校验', () => {
    const result = preview([1, null, 2, 1]);
    expect(result.battles.map((b) => b.selected)).toEqual(['intro', 'pair', 'boss']);
    expect(result.battles[1]?.candidates).toEqual([{ id: 'pair', waves: 2 }]);
    expect(result.tableWrite).toEqual(preview(undefined).tableWrite);
  });

  it('即使当前种子没有抽中也会报告冲突', () => {
    const pool = [...rows, { id: 'rare', roomTypes: ['combat'], minDepth: 2, weight: 1e-9, waves: [{}] }];
    expect(preview(undefined, pool).battles[1]?.selected).toBe('pair');
    expect(() => preview([null, null, 2, null], pool)).toThrow(/waveCounts\[2\].*rare/);
  });

  it('拒绝错位、商店波次和非法数字', () => {
    for (const value of [null, [1], [1, 2, 2, 1], [0, null, 2, 1], [1, null, 1.5, 1], ['1', null, 2, 1]]) {
      expect(() => preview(value)).toThrow(/waveCounts/);
    }
  });
});
