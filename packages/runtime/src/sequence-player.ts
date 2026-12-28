import * as THREE from 'three/webgpu';
import {defaultsOf,getComponentDef,cameraAt,sectionWeights,type CameraCut,type SequenceClip,type SoundHandle} from '@aige/core';
import type {SceneView} from './scene-view';
import type {AudioEngine} from './audio';

export function sequenceCamera(view:SceneView,cuts:CameraCut[],time:number){
  const id=cameraAt(cuts,time);
  const lens=id && view.nodes.get(id)?.node.children.find(c=>c.userData.attachment==='camera');
  return lens instanceof THREE.PerspectiveCamera?lens:null;
}

export function modelClips(view:SceneView,id:string){
  const model=view.nodes.get(id)?.node.children.find(c=>c.userData.attachment==='model');
  const clips=new Map<string,THREE.AnimationClip>();
  model?.traverse(o=>{
    for(const clip of o.animations){
      const name=clip.name||'clip'+clips.size;
      if(!clips.has(name))clips.set(name,clip);
    }
  });
  return {model,clips};
}

interface Source {volume:number;pitch:number;bus:'music'|'sfx'|'ui';spatial:boolean;refDistance:number;maxDistance:number}
const sourceDefaults=defaultsOf(getComponentDef('AudioSource')!) as unknown as Source;

interface Rig {root:THREE.Object3D; mixer:THREE.AnimationMixer;actions:Map<string,THREE.AnimationAction>}
export class SequencePlayer {
  private rigs=new Map<string,Rig>();
  private sounds=new Map<string,{voice:SoundHandle;clip:SequenceClip;speed:number}>();
  private last=-1;
  private release(id:string){
    const rig=this.rigs.get(id);
    if(!rig)return;
    rig.mixer.stopAllAction();
    rig.mixer.uncacheRoot(rig.root);
    this.rigs.delete(id);
  }
  update(view:SceneView,clips:SequenceClip[],time:number,audio?:AudioEngine,speed=1){
    const active=clips.filter(c=>time>=c.start && time<c.start+c.length);
    const weights=sectionWeights(active,time);
    const seek=time<this.last || time-this.last>.35;
    this.last=time;
    for(const [id,entry] of this.sounds){
      if(!audio || seek || !active.includes(entry.clip) || speed!==entry.speed){
        entry.voice.stop();this.sounds.delete(id);
      }
    }
    type BoneClip=SequenceClip & {kind:'skeleton'};
    const owners=new Map<string,BoneClip[]>();
    for(const c of active){
      if(c.kind==='skeleton'){
        const list=owners.get(c.entity)??[];
        list.push(c);owners.set(c.entity,list);
      } else if(c.kind==='audio' && audio && speed>0){
        const raw=c.entity?view.nodes.get(c.entity)?.components.AudioSource:undefined;
        if(c.entity && !raw){
          this.sounds.get(c.id)?.voice.stop();this.sounds.delete(c.id);continue;
        }
        const source=raw?{...sourceDefaults,...raw as Partial<Source>}:undefined;
        const volume=c.volume*(source?.volume??1)*weights.get(c.id)!;
        const pitch=c.speed*(source?.pitch??1);
        const current=this.sounds.get(c.id);
        if(current)current.voice.setVolume(volume);
        else{
          const voice=audio.play(c.guid,{volume,pitch:pitch*speed,loop:c.loop,
            bus:source?.bus,at:source?.spatial?c.entity:undefined,
            refDistance:source?.refDistance,maxDistance:source?.maxDistance,
            offset:c.offset+(time-c.start)*pitch});
          this.sounds.set(c.id,{voice,clip:c,speed});
        }
      }
    }
    for(const id of this.rigs.keys())if(!owners.has(id))this.release(id);
    for(const [id,list] of owners){
      let rig=this.rigs.get(id);
      if(!rig || rig.root.parent!==view.nodes.get(id)?.node){
        this.release(id);
        const {model}=modelClips(view,id);
        if(!model)continue;
        rig={root:model,mixer:new THREE.AnimationMixer(model),actions:new Map()};
        this.rigs.set(id,rig);
      }
      for(const [key,action] of rig.actions){
        if(list.some(c=>c.id===key && c.clip===action.getClip().name))continue;
        action.stop();rig.mixer.uncacheAction(action.getClip());rig.actions.delete(key);
      }
      for(const c of list){
        let action=rig.actions.get(c.id);
        if(!action){
          const clip=modelClips(view,id).clips.get(c.clip);
          if(!clip)continue;
          // A repeated take needs its own action and local clock, sharing read-only tracks.
          action=rig.mixer.clipAction(new THREE.AnimationClip(c.clip,clip.duration,clip.tracks));
          action.setLoop(THREE.LoopOnce,1);action.clampWhenFinished=true;
          action.play();action.paused=true;
          rig.actions.set(c.id,action);
        }
        const elapsed=c.offset+(time-c.start)*c.speed,length=action.getClip().duration;
        action.time=c.loop && length>0?elapsed%length:Math.min(length,elapsed);
        action.setEffectiveWeight(weights.get(c.id)!);
      }
      rig.mixer.update(0);
      rig.root.updateMatrixWorld(true);
    }
  }
  dispose(){
    this.last=-1;
    for(const id of this.rigs.keys())this.release(id);
    for(const {voice} of this.sounds.values())voice.stop();
    this.sounds.clear();
  }
}
