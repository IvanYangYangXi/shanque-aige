import { generateRoomGraph, graphSignature, type BiomeRow, type RoomRow } from '../src/graph';

interface Encounter { roomTypes?: string[]; minDepth?: number; maxDepth?: number; weight?: number }
const types = ['combat', 'reward', 'shop', 'elite', 'boss'];

/** 将线性路线编译成一次局部更新。只预览，实际写入走 table_write 的校验和撤销。 */
export function planRoute(args: Record<string, unknown>, biomes: BiomeRow[], rooms: RoomRow[], encounters: Encounter[]) {
  const { biome, route, seed = 1 } = args;
  const row = biomes.find((b) => b.id === biome);
  if (!row) throw new Error('biome 请指定 biomes 表中的 id，可用：' + biomes.map((b) => b.id).join('、'));
  if (!Number.isSafeInteger(seed) || typeof seed !== 'number' || seed < 0 || seed > 0xffffffff) throw new Error('seed 需为 0 到 4294967295 的整数');
  if (!Array.isArray(route) || route.length < 2 || route.length > 64) throw new Error('route 需要 2～64 个房间类型，含起点和终点');
  const required: NonNullable<BiomeRow['required']> = [];
  for (const [depth, type] of route.entries()) {
    const field = 'route[' + depth + ']';
    if (!types.includes(type)) throw new Error(field + ' 可用类型：' + types.join('、'));
    if (!depth && type !== 'combat') throw new Error(field + ' 起点必须是 combat');
    if ((type === 'boss') !== (depth === route.length - 1)) throw new Error(field + ' 只有最后一间必须且可以是 boss');
    if (!rooms.some((r) => r.type === type && (!r.biome || r.biome === biome) && (r.weight ?? 1) > 0)) {
      throw new Error(field + ' 缺少可用的 ' + type + ' 房间，请检查 rooms 表的 type、biome 和 weight');
    }
    if (['combat', 'elite', 'boss'].includes(type) && !encounters.some((e) =>
      (e.weight ?? 1) > 0 && (!e.roomTypes?.length || e.roomTypes.includes(type)) &&
      depth >= (e.minDepth ?? 0) && depth <= (e.maxDepth ?? 999))) {
      throw new Error(field + ' 深度 ' + depth + ' 没有正权重的 ' + type + ' 遭遇，请检查 encounters 表');
    }
    if (depth) required.push({ type, minDepth: depth, maxDepth: depth });
  }
  const patch = { id: row.id, length: route.length, required, branchChance: 0 };
  const graph = generateRoomGraph({ ...row, ...patch }, rooms, seed);
  return { graph, signature: graphSignature(graph), tableWrite: { table: 'biomes', upsert: [patch] } };
}
