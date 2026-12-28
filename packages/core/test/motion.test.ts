import { expect, it } from 'vitest';
import { decodeMotion, sampleProperties, motionPose, motionTime, restKey, sampleMotion, validMotion, type Motion } from '../src/motion';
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

it('samples each transform group between its own keys and holds missing endpoints',()=>{
  const m:Motion={...clip,keys:[
    {...restKey,groups:['position','scale']},
    {...restKey,t:.25,y:100,rz:45,groups:['rotation']},
    {...restKey,t:.75,y:3,rz:999,groups:['position']},
    {...restKey,t:1,scale:2,groups:['scale']}
  ]};
  expect(decodeMotion(JSON.stringify(m))).toEqual(m);
  expect(sampleMotion(m,.25)).toMatchObject({y:1,rz:45,scale:1.25});
  expect(sampleMotion(m,1)).toMatchObject({y:3,rz:45,scale:2});
  expect(validMotion({...m,keys:[{...restKey,groups:['typo']},clip.keys[1]]})).toBe(false);
});

it('an empty property lane leaves the component at its original value',()=>{
  const m:Motion={...clip,properties:{'Camera.fov':[]}};
  expect(validMotion(m)).toBe(true);
  expect(sampleProperties(m,.5)).toEqual({});
});
