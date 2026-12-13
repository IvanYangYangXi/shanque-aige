import { generateRoomGraph, graphSignature, type BiomeRow, type RoomRow } from '../src/graph';

import { encounterPool, selectEncounter, type Encounter } from '../src/encounters';
const types = ['combat', 'reward', 'shop', 'elite', 'boss'];

/** 将线性路线编译成一次局部更新。只预览，实际写入走 table_write 的校验和撤销。 */
export function planRoute(args: Record<string, unknown>, biomes: BiomeRow[], rooms: RoomRow[], encounters: Encounter[]) {
  const { biome, route, seed = 1 } = args;
  const row = biomes.find((b) => b.id === biome);
  if (!row) throw new Error('biome 请指定 biomes 表中的 id，可用：' + biomes.map((b) => b.id).join('、'));
  if (!Number.isSafeInteger(seed) || typeof seed !== 'number' || seed < 0 || seed > 0xffffffff) throw new Error('seed 需为 0 到 4294967295 的整数');
  if (!Array.isArray(route) || route.length < 2 || route.length > 64) throw new Error('route 需要 2～64 个房间类型，含起点和终点');
  const { waveCounts } = args;
  if (waveCounts !== undefined && (!Array.isArray(waveCounts) || waveCounts.length !== route.length)) {
    throw new Error('waveCounts 需与 route 等长，不限制的房间填 null');
  }
  const required: NonNullable<BiomeRow['required']> = [];
  for (const [depth, type] of route.entries()) {
    const field = 'route[' + depth + ']';
    if (!types.includes(type)) throw new Error(field + ' 可用类型：' + types.join('、'));
    if (!depth && type !== 'combat') throw new Error(field + ' 起点必须是 combat');
    if ((type === 'boss') !== (depth === route.length - 1)) throw new Error(field + ' 只有最后一间必须且可以是 boss');
    if (!rooms.some((r) => r.type === type && (!r.biome || r.biome === biome) && (r.weight ?? 1) > 0)) {
      throw new Error(field + ' 缺少可用的 ' + type + ' 房间，请检查 rooms 表的 type、biome 和 weight');
    }
    if (depth) required.push({ type, minDepth: depth, maxDepth: depth });
  }
  const patch = { id: row.id, length: route.length, required, branchChance: 0 };
  const graph = generateRoomGraph({ ...row, ...patch }, rooms, seed);
  const battles = graph.nodes.flatMap((node) => {
    const { depth, type } = node;
    const expected: unknown = waveCounts?.[depth];
    const field = 'waveCounts[' + depth + ']';
    if (!['combat', 'elite', 'boss'].includes(type)) {
      if (expected != null) throw new Error(field + ' 非战斗房请填 null');
      return [];
    }
    const pool = encounterPool(encounters, type, depth);
    if (!pool.length) throw new Error('route[' + depth + '] 深度 ' + depth + ' 没有正权重的 ' + type + ' 遭遇，请检查 encounters 表');
    const candidates = pool.map((e) => ({ id: e.id, waves: e.waves?.length ?? 0 }));
    if (expected != null) {
      if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 1) {
        throw new Error(field + ' 请填正整数或 null');
      }
      const conflicts = candidates.filter((c) => c.waves !== expected);
      if (conflicts.length) throw new Error(field + ' 要求 ' + expected + ' 波，encounters 表中不符合的候选：' +
        conflicts.map((c) => c.id + '（' + c.waves + ' 波）').join('、'));
    }
    return [{ depth, type, selected: selectEncounter(pool, node, seed), candidates }];
  });
  return { graph, battles, signature: graphSignature(graph), tableWrite: { table: 'biomes', upsert: [patch] } };
}
