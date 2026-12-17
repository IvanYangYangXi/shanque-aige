import { reprojectFoliage, roadOwner, type HeightLayer, type TerrainChunk } from '@aige/core';
import type { WorldStore } from './store';

export function owners(store:WorldStore) {
  return new Set(store.st.doc.entities.filter(roadOwner).map(e=>e.id));
}

// 合成是同步操作；仅保留一份最大区块的临时空间，不进入工程或撤销快照。
let buffer={weight:new Float64Array(0),target:new Uint16Array(0)};
function roadBuffer(n:number){
  if(buffer.weight.length<n) buffer={weight:new Float64Array(n),target:new Uint16Array(n)};
  else buffer.weight.fill(0,0,n);
  return buffer;
}

/** 编辑时合成。雕刻增量先求和，道路按覆盖度选取，避免路肩叠加和接缝。 */
export function composeHeight(c:TerrainChunk,layers:HeightLayer[],active:Set<string>) {
  const stack=c.stack;
  if (!stack) return;
  const sum=new Float64Array(stack.base);
  // 仅在该块有可见道路时使用缓冲。复用同尺寸临时数组，避免每次合成为每个点分配 Map 元组。
  let roads:ReturnType<typeof roadBuffer>|undefined;
  for (const l of layers) {
    if (!l.visible || !l.opacity) continue;
    const data=stack.patches[l.id];
    if (!data?.length) continue;
    if (!l.owner) {
      for(let i=0;i<data.length;i+=2) sum[data[i]!]!+=l.opacity*data[i+1]!;
    } else if (l.detached || active.has(l.owner)) {
      roads??=roadBuffer(sum.length);
      for(let i=0;i<data.length;i+=3) {
        const index=data[i]!, w=data[i+2]!*l.opacity;
        if (roads.weight[index]!<=w) {
          roads.weight[index]=w;
          roads.target[index]=data[i+1]!;
        }
      }
    }
  }
  if(roads) {
    const {weight,target}=roads;
    for(let i=0;i<sum.length;i++){
      const w=weight[i]!;
      if(w) sum[i]=sum[i]!*(1-w)+target[i]!*w;
    }
  }
  for(let i=0;i<sum.length;i++) c.heights[i]=Math.max(0,Math.min(65535,Math.round(sum[i]!)));
  if(!Object.keys(stack.patches).length) c.stack=undefined;
}

export function replacePatch(c:TerrainChunk,id:string,data:number[]) {
  const patches={...c.stack?.patches};
  if(data.length) patches[id]=data;
  else delete patches[id];
  c.stack={base:c.stack?.base??c.heights.slice(),patches};
}

/** 仅改动当前雕刻层，快照与撤销记录共享未变更的底图和补丁。 */
export function sculpt(c:TerrainChunk,before:TerrainChunk,layer:HeightLayer|undefined,layers:HeightLayer[],active:Set<string>) {
  if(!layer && !before.stack) return;
  const base=before.stack?.base??before.heights;
  if(layer) {
    const changes=new Map<number,number>(), old=before.stack?.patches[layer.id]??[];
    for(let i=0;i<old.length;i+=2) changes.set(old[i]!,old[i+1]!);
    for(let i=0;i<c.heights.length;i++) {
      const d=c.heights[i]!-before.heights[i]!;
      if(d) changes.set(i,(changes.get(i)??0)+d);
    }
    const patch:number[]=[];
    for(const [i,v] of changes) if(v) patch.push(i,v);
    c.stack={base,patches:before.stack?.patches??{}};
    replacePatch(c,layer.id,patch);
  } else {
    const copy=base.slice();
    for(let i=0;i<copy.length;i++) copy[i]=Math.min(65535,Math.max(0,copy[i]!+c.heights[i]!-before.heights[i]!));
    c.stack={base:copy,patches:before.stack!.patches};
  }
  composeHeight(c,layers,active);
}

/** 删除与撤销使用同一份路面补丁。未加载场景重开时也按当前实体重新合成。 */
export function refreshRoadLayers(store:WorldStore,ids?:Set<string>) {
  const layers=store.settings.heightLayers??[];
  const affected=layers.filter(l=>l.owner && (!ids || ids.has(l.owner)));
  if(ids && !affected.length) return [];
  const active=owners(store), dirty:string[]=[], field=store.field();
  for(const [key,c] of store.terrain) {
    if(!c.stack || (ids && !affected.some(l=>c.stack!.patches[l.id]))) continue;
    const prev=c.heights.slice();
    composeHeight(c,layers,active);
    if(!prev.every((v,i)=>v===c.heights[i])) dirty.push(key);
  }
  if(dirty.length) {
    store.markTerrain(dirty);
    for(const key of dirty) {
      const plants=store.foliage.get(key);
      if(plants && reprojectFoliage(field,plants)) store.markFoliage([key]);
    }
  }
  return dirty;
}
