import { expect, it } from 'vitest';
import { decodeMotion, motionPose, motionTime, restKey, sampleMotion, validMotion, type Motion } from '../src/motion';
import { applyUiEdit, emptyUiDoc, makeWidget, normalizeWidget } from '../src/ui-doc';

const clip: Motion = {duration:2, mode:'pingpong', ease:'linear', keys:[restKey,{...restKey,t:1,y:4,scale:2,rz:90,alpha:0}]};
it('samples forward and reverse, loops or holds the last key',()=>{
  expect(motionTime(clip,3)).toBe(.5);
  expect(motionTime({...clip,mode:'loop'},2)).toBe(0);
  expect(motionTime({...clip,mode:'once'},3)).toBe(1);
  expect(sampleMotion(clip,.5)).toMatchObject({y:2,scale:1.5,alpha:.5});
  expect(sampleMotion({...clip,ease:'smooth'},.25).y).toBe(.625);
});
it('composes offsets with the live transform',()=>{
  expect(motionPose({pos:[1,2,3],rot:[0,0,5],scale:[1,2,3]}, sampleMotion(clip,.5)))
    .toEqual({pos:[1,4,3],rot:[0,0,50],scale:[1.5,3,4.5]});
});
it('preserves UI tracks and rejects invalid input',()=>{
  expect(normalizeWidget({...makeWidget('Panel','box'),motion:clip},'box',[],new Set())?.motion).toEqual(clip);
  const doc = emptyUiDoc('hud',{widgets:[makeWidget('Panel','box')]});
  const saved = applyUiEdit(doc,[{op:'update',id:'box',set:{motion:clip}}]).doc;
  expect(saved.widgets[0]?.motion).toEqual(clip);
  expect(applyUiEdit(saved,[{op:'update',id:'box',unset:['motion']}]).doc.widgets[0]?.motion).toBeUndefined();
  expect(validMotion({...clip,keys:[restKey,...clip.keys]})).toBe(false);
  expect(decodeMotion('bad')).toBeNull();
  expect(validMotion({...clip,duration:0})).toBe(false);
});
