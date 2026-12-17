import { describe, expect, it } from 'vitest';
import { createRegistry, setActiveSdk, type EditorContext } from '@aige/editor-sdk';
import { exampleStory, parseStory, sampleStory, storyDuration } from '../src/index';
const {sdk,registry}=createRegistry();
setActiveSdk(sdk);
await import('../editor/index');
setActiveSdk(null);

describe('StoryKit',()=>{
  it('cuts on half-open boundaries and holds the last frame',()=>{
    const s=exampleStory(), d=storyDuration(s);
    expect(sampleStory(s,-1).camera).toEqual(s.shots[0].from);
    expect(sampleStory(s,s.shots[0].duration)).toMatchObject({index:1,u:0});
    expect(sampleStory(s,d+1)).toMatchObject({index:2,u:1,time:d,ended:true});
  });
  it('interpolates around the actor without cutting straight through the anchor',()=>{
    const s=exampleStory(),q=s.shots[0];
    q.from=[0,4,2,1,30];q.to=[180,4,3,1,50];
    const mid=sampleStory(s,q.duration/2);
    expect(mid.offset[0]).toBeCloseTo(4);
    expect(mid.offset[2]).toBeCloseTo(0);
    expect(mid.fov).toBe(40);
    q.curve='hold';
    expect(sampleStory(s,q.duration*.97).camera).toEqual(q.from);
  });
  it('preserves full turns and allows deterministic reverse scrubbing',()=>{
    const s=exampleStory(),q=s.shots[0];
    q.from[0]=0;q.to[0]=360;q.curve='linear';
    const a=sampleStory(s,.25*q.duration);
    sampleStory(s,200);
    expect(sampleStory(s,.25*q.duration)).toEqual(a);
    expect(a.camera[0]).toBe(90);
  });
  it('rejects bad versions, durations, camera marks, casts and lighting',()=>{
    const s=exampleStory();
    for(const bad of [{duration:0},{to:[0,2,1,1,180]},{from:[0,1,1,1]},{light:'red'},{power:NaN},{actor:1.5},{motion:'boom'}]){
      expect(()=>parseStory({...s,shots:[{...s.shots[0],...bad}]})).toThrow();
    }
    expect(()=>parseStory({...s,format:'aige.story/2'})).toThrow();
    expect(()=>parseStory({...s,shots:Array(97).fill(s.shots[0])})).toThrow();
    expect(()=>sampleStory(s,NaN)).toThrow();
  });
  it('round-trips dialogue as plain data and isolates copies',()=>{
    const s=exampleStory();s.shots[0].line='「门开了。」\n<下一班>';
    const copy=parseStory(JSON.parse(JSON.stringify(s)));
    expect(copy).toEqual(s);
    copy.shots[0].from[0]=99;
    expect(s.shots[0].from[0]).not.toBe(99);
  });
  it('shares duration and read speed with editor commands without a live scene',()=>{
    const ctx={} as EditorContext, story=exampleStory();
    story.shots[0].duration=.25;
    const check=registry.commands.get('storykit.inspect')!.run(ctx,{story}) as {duration:number;track:{fast:boolean}[]};
    expect(check.track[0].fast).toBe(true);
    expect(registry.commands.get('storykit.sample')!.run(ctx,{story,seconds:check.duration})).toMatchObject({ended:true});
    expect(registry.panels.has('storykit.sequencer')).toBe(true);
  });
});
