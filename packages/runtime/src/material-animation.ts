import * as T from 'three/webgpu';
import {decodeMotion,isMaterialPath,type MaterialPath,type MaterialParameter,type PropertyPath} from '@aige/core';
import type {AssetLibrary} from './assets';
import {MaterialHandle} from './materials';

type Channel={read:()=>number;write:(n:number)=>void};
type Values=Partial<Record<PropertyPath,number>>;

// A material slot may be referenced by several meshes of one model. Only animated
// slots own a material. The asset library remains the owner of shared textures.
export class MaterialAnimation {
  private guids=new Map<string,string>();
  guid(slot:string){return this.guids.get(slot);}
  private sharedOriginals=new Map<MaterialPath,number>();
  private slots=new Map<string,T.Material>();
  private channels=new Map<MaterialPath,Channel>();
  private release:Array<()=>void>=[];
  private animated:Set<string>;
  private paths:Set<string>;
  constructor(raw?:string,private sharedTarget=false,private restoreOnDispose=true){
    const paths=Object.keys(raw && raw.includes('Material.')?decodeMotion(raw)?.properties??{}:{});
    this.paths=new Set(paths);
    this.animated=new Set(paths.filter(isMaterialPath).map(p=>p.slice(9,p.lastIndexOf('.'))));
  }

  bind(slot:string,original:T.Material,lib?:AssetLibrary,guid?:string):T.Material{
    const cached=this.slots.get(slot);
    if(cached)return cached;
    if(guid)this.guids.set(slot,guid);
    const local=!this.sharedTarget && this.animated.has(slot);
    const shared=guid && lib?lib.material(guid):undefined;
    let handle=shared;
    let material=original;
    if(local && shared && lib){
      const instance=new MaterialHandle(lib,shared.doc);
      handle=instance;
      let alive=true;
      this.release.push(()=>{alive=false;instance.dispose();});
      // Structural changes are handled by SceneView.refreshAssets.
      const initial=shared.doc;
      void lib.materialReady(guid!).then(h=>{
        if(alive && h.doc!==initial)instance.update(h.doc);
      });
      material=instance.material;
    }else if(local){
      material=original.clone();
      this.release.push(()=>material.dispose());
    }
    this.slots.set(slot,material);
    const add=(param:MaterialParameter,read:()=>number,write:(n:number)=>void)=>{
      this.channels.set(`Material.${slot}.${param}`,{read,write});
    };
    const mat=material as T.MeshStandardMaterial;
    const u=handle?.animationUniforms;
    const rgb=(prefix:'base'|'emissive',color:T.Color)=>{
      if(!color)return;
      for(const axis of ['r','g','b'] as const){
        add((prefix+axis.toUpperCase()) as MaterialParameter,()=>color[axis],n=>{color[axis]=n;});
      }
    };
    rgb('base',u?.baseColor.value??mat.color);
    rgb('emissive',u?.emissive.value??mat.emissive);
    if(!u || !handle){
      add('roughness',()=>mat.roughness,n=>{mat.roughness=n;});
      add('metallic',()=>mat.metalness,n=>{mat.metalness=n;});
      add('emissiveStrength',()=>mat.emissiveIntensity,n=>{mat.emissiveIntensity=n;});
      if(this.paths.has('Material.'+slot+'.opacity') && !mat.transparent && !mat.alphaTest){
        mat.transparent=true;mat.depthWrite=false;
      }
      add('opacity',()=>mat.opacity,n=>{mat.opacity=n;});
    }else{
      const doc=handle.doc;
      const numeric=(p:MaterialParameter)=>add(p,()=>u[p].value,n=>{u[p].value=n;});
      numeric('emissiveStrength');
      if(doc.shading==='pbr'){
        numeric('roughness');numeric('metallic');
        if(doc.textures.normal)numeric('normalScale');
        if(doc.textures.ao || doc.textures.orm)numeric('aoStrength');
      }
      if(doc.alpha.mode!=='opaque')numeric('opacity');
      if(Object.values(doc.textures).some(Boolean)){
        for(const mapping of ['offset','tiling'] as const){
          for(const axis of ['x','y'] as const)add(`${mapping}${axis==='x'?'U':'V'}`,()=>u[mapping].value[axis],n=>{u[mapping].value[axis]=n;});
        }
        add('rotation',()=>u.rotation.value*180/Math.PI,n=>{u.rotation.value=n*Math.PI/180;});
      }
    }
    return material;
  }
  values(){
    const values:Partial<Record<MaterialPath,number>>={};
    for(const [path,c] of this.channels)values[path]=c.read();
    return values;
  }
  apply(values:Values,old:Values){
    for(const [path,channel] of this.channels){
      const value=values[path];
      if(value===undefined || !this.animated.has(path.slice(9,path.lastIndexOf('.'))))continue;
      old[path]=channel.read();
      if(this.sharedTarget && this.restoreOnDispose && !this.sharedOriginals.has(path))this.sharedOriginals.set(path,old[path]!);
      channel.write(value);
    }
  }
  dispose(){
    for(const [path,n] of this.sharedOriginals)this.channels.get(path)?.write(n);
    this.sharedOriginals.clear();
    for(const fn of this.release)fn();
    this.release=[];
  }
}
