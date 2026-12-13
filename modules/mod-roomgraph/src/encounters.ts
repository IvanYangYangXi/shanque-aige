import type { GraphNode } from './graph';

export interface Encounter {
  id?: string;
  roomTypes?: string[];
  minDepth?: number;
  maxDepth?: number;
  weight?: number;
  waves?: unknown[];
}

export function encounterPool(rows: readonly Encounter[], type: string, depth: number) {
  return rows.filter((e) => (e.weight ?? 1) > 0 &&
    (!e.roomTypes?.length || e.roomTypes.includes(type)) &&
    depth >= (e.minDepth ?? 0) && depth <= (e.maxDepth ?? 999));
}

export function selectEncounter(list: readonly Encounter[], node: GraphNode, seed: number): string | undefined {
  if (!list.length) return undefined;
  // 遭遇也由种子决定：同一张房间图、同一个节点总是同一个遭遇
  let h = (seed ^ Math.imul(node.id + 1, 2654435761)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 2246822507) >>> 0;
  const sum = list.reduce((s, e) => s + (e.weight ?? 1), 0);
  let x = (h / 4294967296) * sum;
  for (const e of list) { x -= e.weight ?? 1; if (x < 0) return e.id; }
  return list[list.length - 1]!.id;
}
