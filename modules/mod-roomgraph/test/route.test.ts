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
