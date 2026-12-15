import type { Material, Mesh } from 'three/webgpu';

export interface MaterialPartition {
  /** Index count for indexed geometry, vertex count otherwise. */
  count: number;
  material: Material;
}

/** For generated triangles only. Imported meshes retain their authored groups. */
export function applyMaterialPartitions(mesh: Mesh, partitions: readonly MaterialPartition[]) {
  const g=mesh.geometry;
  const total=g.index?.count ?? g.getAttribute('position').count;
  let count=0;
  const slots: Material[]=[];
  const ranges: {start:number;count:number;slot:number}[]=[];
  for(const part of partitions) {
    if(!Number.isSafeInteger(part.count) || part.count<0 || part.count%3) throw Error('分区必须包含完整的三角形');
    if(!part.count) continue;
    let slot=slots.indexOf(part.material);
    if(slot<0) slot=slots.push(part.material)-1;
    const last=ranges.at(-1);
    if(last && last.slot===slot) last.count+=part.count;
    else ranges.push({start:count,count:part.count,slot});
    count+=part.count;
  }
  if(!slots.length || count!==total) throw Error('分区必须恰好覆盖整个网格');
  g.clearGroups();
  if(slots.length===1) { mesh.material=slots[0]; return; }
  for(const range of ranges) g.addGroup(range.start,range.count,range.slot);
  mesh.material=slots;
}
