import { describe, it, expect, vi } from 'vitest';
import { createRegistry, setActiveSdk, type EditorContext } from '@aige/editor-sdk';
import { inspectAtlas, parseAtlas, sampleAtlas, atlasXYZ, inspectLevel, parsePlan, samplePlan, worldXZ } from '../src/index';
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

describe('multi-floor navigation',()=>{
  it.each([0,1])('has a reachable main path, side goals and a real multi-zone return route in sample %i',i=>{
    const plan=sampleAtlas(i),r=inspectAtlas(JSON.parse(JSON.stringify(plan)));
    expect(r.ok).toBe(true);expect(r.reachable).toBe(r.floor);
    expect(r.goals.every(g=>g.path.length&&String(g.path.at(-1))===String(g.at))).toBe(true);
    expect(r.loopZones.length).toBeGreaterThanOrEqual(3);
    expect(r.loop[0]).toEqual(r.loop.at(-1));
    expect(new Set(r.loop.map(a=>a[0])).size).toBe(2);
    expect(new Set(r.loop.map(String)).size).toBe(r.loop.length-1);
    for(const path of [r.loop,r.main,...r.goals.map(g=>g.path)])for(let n=1;n<path.length;n++){
      const a=path[n-1],b=path[n];
      if(a[0]===b[0]&&Math.abs(a[1]-b[1])+Math.abs(a[2]-b[2])===1)continue;
      expect(plan.links.some(l=>[l.a,l.b].map(String).sort().join(':')===[a,b].map(String).sort().join(':'))).toBe(true);
    }
  });
  it('removing both links isolates a whole deck; leaving one keeps it accessible',()=>{
    const p=sampleAtlas();
    p.links.pop();expect(inspectAtlas(p).ok).toBe(true);
    p.links.length=0;
    const r=inspectAtlas(p);
    expect(r.ok).toBe(false);expect(r.main).toEqual([]);
    expect(r.unreachable.length).toBeGreaterThan(100);
    expect(r.unreachable.every(a=>a[0]==='f2')).toBe(true);
    expect(()=>blockout(p)).toThrow(/孤立/);
  });
  it('checks landing clearance, one global spawn, distinct elevations, and endpoint conflicts',()=>{
    const a=sampleAtlas(),b=sampleAtlas(),c=sampleAtlas(),d=sampleAtlas();
    const [,x,z]=a.links[0].a;
    a.floors[0].rows[z]=a.floors[0].rows[z].slice(0,x)+'W'+a.floors[0].rows[z].slice(x+1);
    expect(inspectAtlas(a).errors.join()).toMatch(/落点/);
    b.floors[1].rows[5]=b.floors[1].rows[5].replace('#','S');
    expect(inspectAtlas(b).errors.join()).toMatch(/入口/);
    c.floors[1].y=1;expect(inspectAtlas(c).ok).toBe(false);
    d.links[1].a=d.links[0].a;expect(()=>parseAtlas(d)).toThrow(/重复/);
    const e=sampleAtlas();e.zones[0].rect=[31,0,2,3];expect(()=>parseAtlas(e)).toThrow(/越界/);
    const f=sampleAtlas();f.floors[1].rows.pop();expect(()=>parseAtlas(f)).toThrow(/行列/);
  });
  it('preserves absolute elevation and matches both landing entities by tag',()=>{
    const p=sampleAtlas();p.origin=[20,-8];p.floors[1].y=10;
    const [X,Y,Z]=atlasXYZ(p,p.links[0].b);
    expect(Y).toBe(10);
    const both=blockout(p).filter(op=>(op.tags as string[]).includes('levelkit-link-l1'));
    expect(both).toHaveLength(2);
    expect(both[1]).toMatchObject({components:{Transform:{pos:[X,10.06,Z]}}});
    expect(both[1].components).not.toHaveProperty('Collider');
  });
  it('upgrades classic data without mutation and preserves clearance semantics',()=>{
    const p={...samplePlan(),rows:['###.###','#S###E#','###.###'],cell:1,minWidth:1.2};
    const a=parseAtlas(p),r=inspectAtlas(a);
    expect(r.ok).toBe(false);
    expect(r.narrow.map(q=>q.slice(1))).toEqual(inspectLevel(p).narrow);
    a.floors[0].rows[0]='.......';expect(p.rows[0]).toBe('###.###');
  });
});
