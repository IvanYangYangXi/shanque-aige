import type * as THREE from 'three/webgpu';
import type { MaterialDoc,MaterialParent,TextureSlot } from '@aige/core';
import { buildRoadSurface } from './road-material';

type Node = any;
export interface ParentContext {
  base: THREE.MeshStandardNodeMaterial | THREE.MeshBasicNodeMaterial;
  doc: MaterialDoc;
  tex: (slot:TextureSlot,coords?:Node)=>Node;
  baseRgb:Node;
  tBase:Node;
  opacity:Node;
  emissive:Node;
}
interface ParentImplementation {
  structureKey?: (doc:MaterialDoc)=>unknown;
  build?: (ctx:ParentContext)=>{
    uniforms:Record<string,Node>;
    variants:THREE.Material[];
  };
}

// Exhaustive mapping: a new schema entry must also choose a runtime implementation.
export const materialParents: Record<MaterialParent,ParentImplementation>={
  post:{}, // Screen-space implementation lives in ColorGrade.
  standard:{},
  road:{
    structureKey: d=>d.features.roadSurface.edgeWidth,
    build:buildRoadSurface,
  },
};
