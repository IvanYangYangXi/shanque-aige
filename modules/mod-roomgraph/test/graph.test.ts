import { describe, expect, it } from 'vitest';
import { generateRoomGraph, graphSignature, type BiomeRow, type RoomRow } from '../src/graph';

const rooms: RoomRow[] = [
  { id: 'a', type: 'combat' }, { id: 'b', type: 'combat' }, { id: 'c', type: 'combat', weight: 3 },
  { id: 'r', type: 'reward' }, { id: 's', type: 'shop' }, { id: 'x', type: 'boss' },
];
const biome: BiomeRow = { id: 'crypt', length: 7, typeWeights: { combat: 6, reward: 1.5, shop: 0.5 }, required: [{ type: 'reward', minDepth: 2, maxDepth: 2 }, { type: 'shop', minDepth: 4, maxDepth: 5 }, { type: 'boss', minDepth: 6, maxDepth: 6 }], branchChance: 0.4 };

describe('房间图生成（docs/09 第 6 节）', () => {
  it('同一个种子生成相同的结果，不同种子不同', () => {
    const a = graphSignature(generateRoomGraph(biome, rooms, 7));
    expect(graphSignature(generateRoomGraph(biome, rooms, 7))).toBe(a);
    const others = new Set([1, 2, 3, 4, 5, 6, 8, 9].map((s) => graphSignature(generateRoomGraph(biome, rooms, s))));
    expect(others.size).toBeGreaterThan(3);
  });
  it('起点是战斗房、终点是 Boss 房，必出房间在指定深度，节点都能走到 Boss', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const g = generateRoomGraph(biome, rooms, seed);
      const main = g.nodes.filter((n) => !n.branch);
      expect(main[0]!.type).toBe('combat');
      expect(main[main.length - 1]!.type).toBe('boss');
      expect(main.length).toBe(7);
      expect(main[2]!.type).toBe('reward');
      expect(main.slice(4, 6).some((n) => n.type === 'shop')).toBe(true);
      // 从起点出发能到达 Boss
      const seen = new Set<number>([0]);
      const stack = [0];
      while (stack.length) for (const t of g.nodes[stack.pop()!]!.next) if (!seen.has(t)) { seen.add(t); stack.push(t); }
      expect(seen.has(main[main.length - 1]!.id)).toBe(true);
      // 每个节点的房间类型和 rooms 表一致
      for (const n of g.nodes) expect(rooms.find((r) => r.id === n.room)?.type).toBe(n.type);
    }
  });
  it('分支：有侧边节点时上一层有两扇门', () => {
    const g = generateRoomGraph({ ...biome, branchChance: 1 }, rooms, 3);
    const side = g.nodes.filter((n) => n.branch);
    expect(side.length).toBeGreaterThan(0);
    for (const s of side) {
      const prev = g.nodes.filter((n) => n.next.includes(s.id));
      expect(prev.length).toBeGreaterThan(0);
      for (const p of prev) expect(p.next.length).toBe(2);
    }
  });
});
