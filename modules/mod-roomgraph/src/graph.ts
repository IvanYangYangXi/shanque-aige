// 房间图生成（docs/09 第 6 节）：纯函数，同一个种子一定生成相同的结果（不依赖运行中的世界，编辑器的预览面板也用它）。
import { hashStr, seeded, weightedPick } from '@aige/mod-combat';

export interface RoomRow { id: string; prefab?: string; type: string; biome?: string; weight?: number; exits?: number; name?: string }
export interface BiomeRow {
  id: string; name?: string;
  /** 主路径长度（含起点和 Boss 房） */
  length: number;
  /** 房间类型权重，例如 { combat: 6, reward: 1, shop: 1 } */
  typeWeights?: Record<string, number>;
  /** 必出房间：{ type, minDepth, maxDepth }，例如商店在第 3～5 间；boss 固定在最后 */
  required?: { type: string; minDepth: number; maxDepth: number }[];
  /** 每个深度出现分支（两扇门二选一）的概率 */
  branchChance?: number;
  /** 野外场景（可选） */
  wildScene?: string;
}
export interface GraphNode { id: number; depth: number; type: string; room: string; next: number[]; branch?: boolean }
export interface RoomGraph { seed: number; biome: string; nodes: GraphNode[] }

/** 生成房间图：主路径 depth 0..length-1（0 是战斗房，最后是 boss 房），required 里的房间类型放进指定深度区间；
 *  有分支的深度多一个侧边节点，和主路径节点一起从上一层连过去、再连到下一层主节点 */
export function generateRoomGraph(biome: BiomeRow, rooms: readonly RoomRow[], seed: number): RoomGraph {
  const r = seeded(hashStr(biome.id + ':' + (seed >>> 0)));
  const len = Math.max(2, Math.floor(biome.length));
  const types: string[] = new Array(len).fill('');
  types[0] = 'combat';
  types[len - 1] = 'boss';
  for (const req of biome.required ?? []) {
    if (req.type === 'boss') continue;
    const lo = Math.max(1, req.minDepth), hi = Math.min(len - 2, req.maxDepth);
    const free: number[] = [];
    for (let d = lo; d <= hi; d++) if (!types[d]) free.push(d);
    if (free.length) types[free[Math.floor(r() * free.length)]!] = req.type;
  }
  const tw = Object.entries(biome.typeWeights ?? { combat: 1 }).filter(([k]) => k !== 'boss');
  for (let d = 1; d < len - 1; d++) if (!types[d]) types[d] = weightedPick(tw, ([, w]) => w, r)?.[0] ?? 'combat';
  const pickRoom = (type: string): string => {
    const list = rooms.filter((x) => x.type === type && (!x.biome || x.biome === biome.id));
    const fallback = rooms.filter((x) => x.type === type);
    return (weightedPick(list.length ? list : fallback, (x) => x.weight ?? 1, r) ?? rooms[0])?.id ?? '';
  };
  const nodes: GraphNode[] = [];
  const mainIds: number[] = [];
  for (let d = 0; d < len; d++) { const n: GraphNode = { id: nodes.length, depth: d, type: types[d]!, room: pickRoom(types[d]!), next: [] }; nodes.push(n); mainIds.push(n.id); }
  // 分支：在 1..len-2 的深度，多一个侧边节点（类型和主节点不同），上一层同时连向两者
  const sideAt = new Map<number, number>();
  for (let d = 1; d < len - 1; d++) {
    if (r() >= (biome.branchChance ?? 0.35)) continue;
    const alt = tw.filter(([k]) => k !== types[d]);
    const type = weightedPick(alt.length ? alt : tw, ([, w]) => w, r)?.[0] ?? 'combat';
    const n: GraphNode = { id: nodes.length, depth: d, type, room: pickRoom(type), next: [], branch: true };
    nodes.push(n);
    sideAt.set(d, n.id);
  }
  for (let d = 0; d < len - 1; d++) {
    const targets = [mainIds[d + 1]!, ...(sideAt.has(d + 1) ? [sideAt.get(d + 1)!] : [])];
    nodes[mainIds[d]!]!.next = [...targets];
    if (sideAt.has(d)) nodes[sideAt.get(d)!]!.next = [...targets];
  }
  return { seed: seed >>> 0, biome: biome.id, nodes };
}

/** 房间图的简短签名（测试和 e2e 比较“同种子同结果”用） */
export const graphSignature = (g: RoomGraph) => g.nodes.map((n) => n.id + ':' + n.type + ':' + n.room + '>' + n.next.join(',')).join('|');
