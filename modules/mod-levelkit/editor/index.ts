import { registerCommand, registerPanel, type EditorContext } from '@aige/editor-sdk';
import { inspectAtlas, inspectLevel, parseAtlas, samplePlan, sampleAtlas, atlasXYZ, type At, type Atlas } from '../src/index';
import {mountLevelKit} from './workspace';
import {palette,inZone} from './map';

function tag(p:Atlas){return 'levelkit-room-'+p.id;}

/** Only surfaces and walls are solid. Links expose paired tags for the host gameplay adapter. */
export function blockout(raw: unknown) {
  const r=inspectAtlas(raw);
  if(!r.ok)throw Error(r.errors.join('；'));
  const p=r.plan,u=p.cell,ops:Record<string,unknown>[]=[],{symbols,zones}=palette();
  function box(role:string,at:At,count:number,height:number,color:string,label:string,extra:string[]=[]){
    const [id,x,z]=at,[X,Y,Z]=atlasXYZ(p,[id,x+(count-1)/2,z]);
    const solid=role==='#'||role==='W';
    const size=[count*u*(solid?1:.45),height,u*(solid?1:.45)];
    ops.push({op:'create',ref:'tile'+ops.length,name:p.id+' / '+id+' / '+label+' '+x+','+z,
      tags:[tag(p),'levelkit-layer-'+id,'levelkit-'+(role==='#'?'floor':role),...extra],
      components:{
        Transform:{pos:[X,Y+(role==='#'?-1:1)*height/2,Z]},
        Primitive:{shape:'box',size,color},
        ...(solid?{Collider:{shape:'box',size}}:{})
      }});
  }
  for(const f of p.floors){
    const local=p.zones.filter(z=>z.floor===f.id).reverse();
    f.rows.forEach((row,z)=>{
      const surface=row.replace(/[SECMN]/g,'#');
      for(const match of surface.matchAll(/#+|W+/g)){
        const role=match[0][0];
        const zoneAt=(x:number)=>local.find(t=>inZone(t,[f.id,x,z]));
        const end=match.index!+match[0].length;
        for(let x=match.index!;x<end;){
          const zone=zoneAt(x);let to=x+1;
          while(to<end&&zoneAt(to)===zone)to++;
          box(role,[f.id,x,z],to-x,role==='W'?2.8:.25,role==='W'?'#9eaaa9':zone?zones[zone.kind]:'#425563',
            (zone?zone.name+' / ':'')+symbols[role][1],zone?['levelkit-zone-'+zone.id]:[]);
          x=to;
        }
      }
      for(const m of row.matchAll(/[SECMN]/g))box(m[0],[f.id,m.index!,z],1,/[SE]/.test(m[0])?.04:m[0]==='C'?.6:1.6,symbols[m[0]][2],symbols[m[0]][1]);
    });
  }
  for(const m of p.markers)box(m.kind,m.at,1,.6,symbols[m.kind][2],m.name,['levelkit-marker-'+m.id]);
  for(const l of p.links)for(const side of ['a','b'] as const){
    box(l.kind,l[side],1,.12,symbols[l.kind][2],symbols[l.kind][1]+' '+l.id+' '+side,['levelkit-link-'+l.id,'levelkit-end-'+side]);
  }
  return ops;
}

async function place(ctx: EditorContext, raw: unknown, scene: unknown) {
  const plan = parseAtlas(raw);
  const current = ctx.scene();
  if (ctx.running() || !scene || scene !== current.path) throw Error('请停止播放，并核对当前场景路径');
  if (current.entities.some(e => e.tags.includes(tag(plan)))) throw Error('同名白模已存在。请先撤销上次生成，或改 ID 和中心坐标。');
  const ops = blockout(plan);
  const applied = await ctx.edit('关卡白模 · ' + plan.id, ops);
  if (!applied) throw Error('场景未写入，请检查编辑器日志');
  const ids = Object.values(applied.refs);
  if (ids.length) { ctx.select(ids); ctx.focus(ids); }
  return { scene, tag:tag(plan), count:ops.length, txn:applied.txn };
}
registerCommand({
  id:'levelkit.inspect', label:'关卡通路检查', description:'只读，{plan} 或 {sample:0|1}；省略返回经典样例。v2 支持跨层、分区净宽和回环。',
  run(ctx,args) {
    const plan=args?.plan??(args?.sample===0||args?.sample===1?sampleAtlas(args.sample):samplePlan());
    return {scene:ctx.scene().path,...((plan as Atlas)?.format==='aige.level/2'?inspectAtlas(plan):inspectLevel(plan))};
  },
});
registerCommand({
  id:'levelkit.place', label:'生成三维白模', description:'{plan,scene}；创建地面、墙、分区与成对锚点，单次可撤销。场景路径取自 levelkit.inspect。',
  run(ctx,args) { return place(ctx,args?.plan,args?.scene); },
});
registerPanel({
  id:'levelkit.designer',title:'关卡设计器',
  render(host,ctx){
    host.style.cssText='box-sizing:border-box;overflow:auto;height:100%';
    const scene=ctx.scene().path;
    return mountLevelKit(host,{place:p=>place(ctx,p,scene)});
  }
});
