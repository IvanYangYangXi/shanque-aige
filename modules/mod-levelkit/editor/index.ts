import { registerCommand, registerPanel, type EditorContext } from '@aige/editor-sdk';
import { inspectLevel, parsePlan, samplePlan, worldXZ, type LevelPlan } from '../src/index';

const colors: Record<string,string> = { '.':'#151b24', '#':'#425563', W:'#9eaaa9', S:'#66d3bd', E:'#76b9f0', C:'#ffca76', M:'#f38575', N:'#c5a9ff' };
const roles: Record<string,string> = { '#':'地面', '.':'空洞', W:'墙体', S:'出生', E:'出口', C:'宝箱', M:'敌人', N:'居民' };
const tag = (p: LevelPlan) => 'levelkit-room-' + p.id;

/** Merge horizontal runs, keeping markers separate from the supporting surface. */
export function blockout(raw: unknown) {
  const result = inspectLevel(raw);
  if (!result.ok) throw Error(result.errors.join('；'));
  const p = result.plan, u = p.cell;
  const ops: Record<string, unknown>[] = [];
  const box = (role: string, x: number, z: number, count: number, height: number) => {
    const [X,Z] = worldXZ(p, [x + (count - 1) / 2, z]);
    const solid = role === '#' || role === 'W';
    const size = [count * u * (solid ? 1 : .45), height, u * (solid ? 1 : .45)];
    ops.push({ op:'create', ref: 'tile' + ops.length, name:p.id + ' / ' + roles[role] + ' ' + x + ',' + z,
      tags:[tag(p), 'levelkit-' + (role === '#' ? 'floor' : role)],
      components: {
        Transform:{ pos:[X, (role === '#' ? -1 : 1) * height/2, Z] },
        Primitive:{ shape:'box', size, color:colors[role] },
        ...(solid ? { Collider: { shape:'box', size } } : {}),
      },
    });
  };
  p.rows.forEach((row,z) => {
    const surface = row.replace(/[SECMN]/g, '#');
    for (const match of surface.matchAll(/#+|W+/g)) {
      const role = match[0][0];
      box(role, match.index!, z, match[0].length, role === 'W' ? 2.8 : .25);
    }
    for (const m of row.matchAll(/[SECMN]/g)) box(m[0], m.index!, z, 1, /[SE]/.test(m[0]) ? .04 : m[0] === 'C' ? .6 : 1.6);
  });
  return ops;
}

async function place(ctx: EditorContext, raw: unknown, scene: unknown) {
  const plan = parsePlan(raw);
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
  id:'levelkit.inspect', label:'关卡通路检查', description:'只读，{plan}；省略返回样例。输出净宽告警、不可达坐标与各目标路径。',
  run(ctx,args) { return { scene:ctx.scene().path, ...inspectLevel(args?.plan === undefined ? samplePlan() : args.plan) }; },
});
registerCommand({
  id:'levelkit.place', label:'生成三维白模', description:'{plan,scene}；创建地面、墙、锚点，单次可撤销。场景路径取自 levelkit.inspect。',
  run(ctx,args) { return place(ctx,args?.plan,args?.scene); },
});

registerPanel({
  id:'levelkit.designer', title:'关卡设计器',
  render(host,ctx) {
    host.style.cssText='padding:10px;box-sizing:border-box;overflow:auto;height:100%;font-size:12px';
    host.innerHTML='<div style="display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap"><div><div style="display:flex;gap:3px;flex-wrap:wrap"></div><canvas style="display:block;margin:8px 0;touch-action:none;cursor:crosshair"></canvas><div>蓝线：出口路径　橙框：净宽不足　红框：不可达</div></div><div style="display:grid;gap:7px;flex:1;min-width:255px"><strong></strong><output></output><textarea aria-label="关卡 JSON" spellcheck="false" style="font:12px/1.4 monospace;min-height:165px;resize:vertical;white-space:pre"></textarea><div><button>导入文本</button> <button>导出 JSON</button> <button>撤销绘制</button> <button>生成三维白模</button></div><span role="status"></span></div></div>';
    const canvas = host.querySelector('canvas')!, g = canvas.getContext('2d')!;
    const area = host.querySelector('textarea')!, stats = host.querySelector('output')!;
    const status = host.querySelector('span')!, title = host.querySelector('strong')!;
    const [read, save, undo, write] = Array.from(host.querySelectorAll('button'));
    const brushes = canvas.previousElementSibling!;
    let plan = samplePlan(), brush = 'W', step = 24, busy = false;
    const history: LevelPlan[] = [];
    const remember = () => { history.push(parsePlan(plan)); if (history.length > 60) history.shift(); };
    const scene = ctx.scene().path;
    const sync = () => {
      const r = inspectLevel(plan), h = plan.rows.length, w = plan.rows[0].length;
      step = Math.min(32,Math.floor(430/w));
      canvas.width = step*w; canvas.height = step*h;
      title.textContent = scene + '　/　' + plan.id + '　' + w + ' × ' + h;
      stats.textContent = '可达 ' + r.reachable + '/' + r.floor + '　净宽 ≥ ' + plan.minWidth + ' m　窄格 ' + r.narrow.length;
      status.textContent = r.errors.join('；') || '检查通过 · 点击或拖动绘制，文本修改后请导入。';
      status.style.color = r.ok ? '#83ddc4' : '#ff9581';
      undo.disabled = !history.length; write.disabled = busy || !r.ok;
      area.value = JSON.stringify(plan,null,2);
      g.textBaseline='middle'; g.textAlign='center'; g.font='bold '+Math.max(10, step*.48)+'px monospace';
      plan.rows.forEach((row,z) => [...row].forEach((c,x) => {
        g.fillStyle=colors[c]; g.fillRect(x*step,z*step,step-1,step-1);
        if(c!=='.' && c!=='#') { g.fillStyle='#151b24'; g.fillText(c,(x+.5)*step,(z+.5)*step); }
      }));
      g.lineWidth=2;
      for (const goal of r.goals) if(goal.kind==='E') {
        g.beginPath(); g.strokeStyle='#84dcff';
        for (const [x,z] of goal.path) g.lineTo((x+.5)*step,(z+.5)*step);
        g.stroke();
      }
      for(const [x,z] of r.unreachable) { g.strokeStyle='#ff645d'; g.strokeRect(x*step+2,z*step+2,step-5,step-5); }
      for(const [x,z] of r.narrow) { g.strokeStyle='#ffbd60'; g.strokeRect(x*step+2,z*step+2,step-5,step-5); }
    };
    for(const [c,name] of Object.entries(roles)) {
      const b=document.createElement('button'); b.textContent=name; b.style.borderBottom='3px solid '+colors[c];
      b.onclick=()=>{ brush=c; for(const other of brushes.querySelectorAll('button')) other.disabled=other===b; };
      brushes.append(b); if(c===brush)b.click();
    }
    const paint=(e:PointerEvent)=>{
      if(busy || save.disabled || !canvas.hasPointerCapture(e.pointerId))return;
      const x=Math.floor(e.offsetX/step), z=Math.floor(e.offsetY/step);
      if(!plan.rows[z]?.[x] || plan.rows[z][x]===brush)return;
      if(brush==='S')plan.rows=plan.rows.map(row=>row.replaceAll('S','#'));
      const row=plan.rows[z]; plan.rows[z]=row.slice(0,x)+brush+row.slice(x+1);
      sync();
    };
    canvas.onpointerdown=e=>{if(e.button===0&&!busy&&!save.disabled){remember();canvas.setPointerCapture(e.pointerId);paint(e);}};
    canvas.onpointermove=paint;
    area.oninput=()=>{write.disabled=true;save.disabled=true;status.textContent='点击「导入文本」应用修改';};
    read.onclick=()=>{try {const next=parsePlan(JSON.parse(area.value)); remember();plan=next;sync();save.disabled=false;}catch(e){status.textContent=String(e);}};
    undo.onclick=()=>{if(history.length){plan=history.pop()!;sync();save.disabled=false;}};
    save.onclick=()=>{
      const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([JSON.stringify(plan,null,2)],{type:'application/json'}));
      a.download=plan.id+'.level.json'; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    };
    write.onclick=async()=>{
      if(busy)return;
      busy=true;write.disabled=true;area.readOnly=true;read.disabled=true;undo.disabled=true;
      try { const r=await place(ctx,plan,scene); status.textContent='已创建 '+r.count+' 个实体 · 可在场景中撤销'; }
      catch(e){status.textContent=String(e);}
      finally{busy=false;write.disabled=!inspectLevel(plan).ok;area.readOnly=false;read.disabled=false;undo.disabled=!history.length;}
    };
    sync();
    return ()=>host.replaceChildren();
  },
});
