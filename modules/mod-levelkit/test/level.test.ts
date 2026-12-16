import { describe, it, expect, vi } from 'vitest';
import { createRegistry, setActiveSdk, type EditorContext } from '@aige/editor-sdk';
import { inspectLevel, parsePlan, samplePlan, worldXZ } from '../src/index';
const { sdk, registry } = createRegistry();
setActiveSdk(sdk);
const { blockout } = await import('../editor/index');
setActiveSdk(null);

describe('levelkit', () => {
  it('finds an obstacle detour and converts centered cells to world XZ', () => {
    const p = { ...samplePlan(), rows: ['SWE','###','...'], origin: [12,8] as [number, number], cell: 3 };
    expect(inspectLevel(p).goals[0].path).toEqual([[0,0],[0,1],[1,1],[2,1],[2,0]]);
    expect(worldXZ(p,[2,0])).toEqual([15,5]);
  });
  it('does not wrap across rows or allow diagonal jumps', () => {
    const r = inspectLevel({ ...samplePlan(), rows: ['..S','E..','.C.'] });
    expect(r.ok).toBe(false);
    expect(r.unreachable).toEqual([[0,1],[1,2]]);
  });
  it('rejects a narrow bridge while both rooms fit', () => {
    const p = { ...samplePlan(), rows: ['###.###','#S###E#','###.###'], cell: 1, minWidth: 1.2 };
    expect(inspectLevel(p).narrow).toContainEqual([3,1]);
    expect(inspectLevel(p).ok).toBe(false);
    expect(inspectLevel({...p,minWidth:1}).ok).toBe(true);
  });
  it('rejects malformed inputs before writing', () => {
    for(const bad of [{cell:NaN},{origin:[1,Infinity]},{id:'../bad'},{rows:['S..','###','E']},{format:'aige.level/2'}]) {
      expect(()=>parsePlan({...samplePlan(),...bad})).toThrow();
    }
    expect(()=>blockout({...samplePlan(),rows:['SSE','###','###']})).toThrow(/入口/);
  });
  it('merges floors and retains marker positions and collider dimensions', () => {
    const ops = blockout({...samplePlan(),rows:['SME','WW#','..#'],cell:3});
    expect(ops).toHaveLength(7);
    expect(ops[0]).toMatchObject({components:{Collider:{size:[9,.25,3]},Transform:{pos:[0,-.125,-3]}}});
    expect(ops[2]).toMatchObject({components:{Transform:{pos:[0,.8,-3]}}});
  });
  it('exposes a read-only command and refuses wrong scene, duplicate and running writes', async () => {
    const edit=vi.fn(async()=>({txn:'test',refs:{}}));
    const scene={path:'scenes/a.scene.json',entities:[] as {tags:string[]}[]};
    let running = false;
    const ctx={running:()=>running, scene:()=>scene, edit} as unknown as EditorContext;
    const {plan}=registry.commands.get('levelkit.inspect')!.run(ctx) as {plan:unknown};
    const write=registry.commands.get('levelkit.place')!;
    await expect(write.run(ctx,{plan,scene:'wrong'})).rejects.toThrow();
    running=true;
    await expect(write.run(ctx,{plan,scene:scene.path})).rejects.toThrow();
    running=false;
    expect(edit).not.toHaveBeenCalled();
    const r=await write.run(ctx,{plan,scene:scene.path}) as {tag:string};
    scene.entities.push({tags:[r.tag]});
    await expect(write.run(ctx,{plan,scene:scene.path})).rejects.toThrow(/同名/);
    expect(edit).toHaveBeenCalledTimes(1);
  });
});
