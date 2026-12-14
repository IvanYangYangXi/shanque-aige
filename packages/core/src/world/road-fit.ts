import { chunkKey, worldBounds, type WorldSettings } from './format';
import { heightToU16, type TerrainChunk } from './terrain';

/** 在世界网格中只处理三角形包围盒。公共边界写入两侧，路肩只混合一次。 */
export function fitRoad(s: WorldSettings, triangles: number[][], shoulder: number, mutate: (key:string)=>TerrainChunk, record?:(key:string,index:number,target:number,weight:number)=>void) {
  const n = s.heightRes-1, step = s.chunkSize/n, { min, max } = worldBounds(s);
  const chunks = new Set(s.chunks);
  const rows = new Map<number, Map<number,{distance:number; height:number}>>();
  let budget = 25_000_000;
  for (const tri of triangles) {
    const [a,h,b,c,k,d,e,l,f] = tri as [number,number,number,number,number,number,number,number,number];
    const det = (c-a)*(f-b)-(d-b)*(e-a);
    if (Math.abs(det)<1e-10) continue;
    const x0 = Math.ceil(Math.max(min[0], Math.min(a,c,e)-shoulder)/step);
    const x1 = Math.floor(Math.min(max[0], Math.max(a,c,e)+shoulder)/step);
    const z0 = Math.ceil(Math.max(min[1], Math.min(b,d,f)-shoulder)/step);
    const z1 = Math.floor(Math.min(max[1], Math.max(b,d,f)+shoulder)/step);
    if (x1<x0 || z1<z0) continue;
    budget -= (x1-x0+1)*(z1-z0+1);
    if (budget<0) throw new Error('贴合范围过大，请分段操作或缩小路肩');
    for (let iz=z0; iz<=z1; iz++) {
      let row = rows.get(iz);
      if (!row) rows.set(iz,row=new Map());
      for (let ix=x0; ix<=x1; ix++) {
        const x=ix*step, z=iz*step;
        const u=((x-a)*(f-b)-(z-b)*(e-a))/det, v=((c-a)*(z-b)-(d-b)*(x-a))/det;
        let distance=0, height=h+u*(k-h)+v*(l-h);
        if (u< -1e-7 || v< -1e-7 || u+v>1.0000001) {
          if (!shoulder) continue;
          distance=Infinity;
          for (let i=0;i<9;i+=3) {
            const j=(i+3)%9, dx=tri[j]!-tri[i]!, dz=tri[j+2]!-tri[i+2]!;
            const px=x-tri[i]!, pz=z-tri[i+2]!;
            const t=Math.min(1,Math.max(0,(px*dx+pz*dz)/(dx*dx+dz*dz)));
            const r=Math.hypot(px-t*dx,pz-t*dz);
            if (r<distance) { distance=r; height=tri[i+1]!+t*(tri[j+1]!-tri[i+1]!); }
          }
          if (distance>=shoulder) continue;
        }
        if ((row.get(ix)?.distance ?? Infinity)>distance) row.set(ix,{distance,height});
      }
    }
  }
  const dirty=new Map<string,TerrainChunk>();
  for (const [z,row] of rows) for (const [x,sample] of row) {
    const t=shoulder ? sample.distance/shoulder : 0, blend=t*t*(3-2*t);
    const target=heightToU16(s,sample.height);
    for (let j=Math.ceil(z/n)-1;j<=Math.floor(z/n);j++) for (let i=Math.ceil(x/n)-1;i<=Math.floor(x/n);i++) {
      const key=chunkKey(i,j);
      if (!chunks.has(key)) continue;
      let chunk=dirty.get(key);
      if (!chunk) dirty.set(key,chunk=mutate(key));
      const index=(z-j*n)*(n+1)+x-i*n;
      if (record) { record(key,index,target,1-blend); continue; }
      chunk.heights[index]=Math.round(target*(1-blend)+chunk.heights[index]!*blend);
    }
  }
  if (!dirty.size && !record) throw new Error('路面没有覆盖地形采样点');
}
