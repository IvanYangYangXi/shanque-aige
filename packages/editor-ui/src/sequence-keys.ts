import {getComponentDef,propertySpec,poseGroups,sampleMotion,scalarAt,type Motion,type MotionKey,type PoseFrame,type PoseGroup,type PropertyPath} from '@aige/core';

export const groups=Object.keys(poseGroups) as PoseGroup[];
export const titles={position:'位置',rotation:'旋转',scale:'缩放'};
export type Row=PoseGroup|PropertyPath;
export const isGroup=(row:Row):row is PoseGroup=>Object.hasOwn(poseGroups,row);
export function title(row:Row){
  if(isGroup(row))return titles[row];
  const [component,field]=row.split('.');
  return getComponentDef(component!)?.fields[field!]?.label??propertySpec(row)[0];
}
export const same=(a:number,b:number)=>Math.abs(a-b)<1e-7;
export const rows=(m:Motion):Row[]=>[...groups,...Object.keys(m.properties??{}) as PropertyPath[]];
export const has=(k:PoseFrame,g:PoseGroup)=>k.groups?.includes(g)??true;
export function times(m:Motion,row?:Row):number[]{
  if(!row)return [...new Set(rows(m).flatMap(r=>times(m,r)))].sort((a,b)=>a-b);
  return (isGroup(row)?m.keys.filter(k=>has(k,row)):m.properties?.[row]??[]).map(k=>k.t);
}
export function insert(m:Motion,key:MotionKey,group?:PoseGroup):Motion{
  const prev=m.keys.find(k=>same(k.t,key.t));
  if(!prev && m.keys.length>=256)return m;
  const next:PoseFrame={...prev,...key,groups:undefined};
  if(group){
    if(prev)for(const g of groups)if(g!==group)for(const p of poseGroups[g])next[p]=prev[p];
    next.groups=prev && !prev.groups?undefined:[...new Set([...(prev?.groups??[]),group])];
  }
  return {...m,keys:[...m.keys.filter(k=>k!==prev),next].sort((a,b)=>a.t-b.t)};
}
export function put(m:Motion,u:number,base:(p:PropertyPath)=>number,row?:Row,pose=sampleMotion(m,u)){
  let next=!row || isGroup(row)?insert(m,{...pose,t:u},row):m;
  if((!row || isGroup(row)) && next===m)return m;
  const properties={...next.properties};
  for(const path of Object.keys(properties) as PropertyPath[]){
    if(row && path!==row)continue;
    const keys=properties[path]!;
    if(keys.some(k=>same(k.t,u)))continue;
    if(keys.length>=256)return m;
    const value=keys.length?scalarAt(keys,u,m.ease):base(path);
    properties[path]=[...keys,{t:u,value}].sort((a,b)=>a.t-b.t);
  }
  return {...next,properties};
}
export function erase(m:Motion,u:number,row?:Row):Motion{
  const properties={...m.properties};
  for(const path of Object.keys(properties) as PropertyPath[]){
    if(!row || row===path)properties[path]=properties[path]!.filter(k=>!same(k.t,u));
  }
  const keys=m.keys.flatMap(k=>{
    if(!same(k.t,u) || (row && (!isGroup(row) || !has(k,row))))return [k];
    const remaining=groups.filter(g=>row && row!==g && has(k,g));
    if(!remaining.length && k.t!==0 && k.t!==1)return [];
    const next={...k,groups:remaining};
    for(const side of ['incoming','outgoing','inWeight','outWeight'] as const){
      next[side]={...k[side]};
      for(const g of groups)if(!remaining.includes(g))for(const p of poseGroups[g])delete next[side]![p];
    }
    return [next];
  });
  return {...m,keys,properties};
}
export function move(m:Motion,u:number,to:number,row?:Row):Motion{
  if(same(u,to) || times(m,row).some(t=>same(t,to)))return m;
  let next=erase(m,u,row);
  const source=m.keys.find(k=>same(k.t,u));
  if(source && (!row || isGroup(row))){
    if(next.keys.length>=256 && !next.keys.some(k=>same(k.t,to)))return m;
    const target=next.keys.find(k=>same(k.t,to));
    const moved:PoseFrame={...sampleMotion(m,to),...target,t:to,groups:target?(target.groups??groups).slice():[]};
    for(const g of groups)if((!row || row===g) && has(source,g)){
      moved.groups!.push(g);
      for(const p of poseGroups[g]){
        moved[p]=source[p];
        for(const side of ['incoming','outgoing','inWeight','outWeight'] as const)
          moved[side]={...moved[side],[p]:source[side]?.[p]};
      }
    }
    if(!row){moved.groups=source.groups;moved.alpha=source.alpha;}
    next.keys=[...next.keys.filter(k=>k!==target),moved].sort((a,b)=>a.t-b.t);
  }
  for(const path of Object.keys(m.properties??{}) as PropertyPath[]){
    if(row && row!==path)continue;
    const k=m.properties![path]!.find(k=>same(k.t,u));
    if(k)next.properties![path]=[...next.properties![path]!,{...k,t:to}].sort((a,b)=>a.t-b.t);
  }
  return next;
}
