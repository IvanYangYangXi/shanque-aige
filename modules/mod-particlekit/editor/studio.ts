import { createFX, createFXRegistry, fxModule, parseFX, presetFX, presetNames, stages,
  type FXRegistry, type FXSystem, type FXModule, type FXPreset, type Stage } from '../src/index';
import { createPreview } from './preview';
import { style } from './style';
import { replayTime, sameSimulation, timelineEnd } from './timeline';

const labels=['系统生成','系统更新','发射器生成','发射器更新','粒子生成','粒子更新','渲染器'];
const tints=['#92c3ff','#92c3ff','#ffc481','#ffc481','#70e8d8','#70e8d8','#c8aeff'];
const icons={
  brand:'M12 1v6m0 10v6M1 12h6m10 0h6M4 4l4 4m8 8 4 4M4 20l4-4m8-8 4-4M12 7l5 5-5 5-5-5z',
  undo:'M8 5 3 10l5 5M3 10h11a6 6 0 0 1 0 12',redo:'m16 5 5 5-5 5m5-5H10a6 6 0 0 0 0 12',
  up:'m6 15 6-6 6 6',down:'m6 9 6 6 6-6',right:'m9 6 6 6-6 6',remove:'m6 6 12 12M6 18 18 6',
  copy:'M8 8h12v13H8zM4 15H3V3h12v1',restart:'M3 12a9 9 0 1 0 3-6L3 9m0-6v6h6',
  play:'M6 4v16l14-8z',pause:'M8 5v14m8-14v14',step:'M5 5v14l11-7zM19 5v14',
  load:'M3 15v5h18v-5M12 3v12m-5-5 5 5 5-5',save:'M3 15v5h18v-5M12 15V3m-5 5 5-5 5 5',
  home:'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6M9 12h6m-3-3v6'
};
function icon(name:keyof typeof icons){return '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+icons[name]+'"/></svg>';}
function hex(n:number){return '#'+n.toString(16).padStart(6,'0');}
function pad(n:number){return String(n).padStart(2,'0');}
type State={fx:FXSystem;selected:number;open:number;systemOpen:number};
export function mountParticleKit(host:HTMLElement,reg:FXRegistry=createFXRegistry()){
  const shell=document.createElement('div');shell.style.height='100%';host.append(shell);
  const root=shell.attachShadow({mode:'open'});
  root.innerHTML='<style>'+style+'</style>'+ `
    <div class="desk">
      <header>
        <div class="brand">${icon('brand')} ParticleKit <small>粒子工坊</small></div>
        <select id="preset" aria-label="切换预设"><option value="">载入预设…</option></select>
        <span class="grow"></span>
        <button id="undo" title="撤销 Ctrl+Z">${icon('undo')} 撤销</button><button id="redo" title="重做 Ctrl+Y">${icon('redo')} 重做</button>
        <input id="file" type="file" hidden accept=".json,application/json">
        <button id="load">${icon('load')} 导入</button><button id="save" class="primary">${icon('save')} 导出 JSON</button>
      </header>
      <main>
        <aside>
          <div class="block"><h2>系统设置 <small>SYSTEM</small></h2>
            <input id="sysname" aria-label="系统名称" maxlength="48">
            <div class="row"><label>种子<input id="seed" type="number" min="0" max="4294967295"></label><label>粒子预算<input id="budget" type="number" min="1" max="4096"></label></div>
            <div class="row"><label>周期 / 秒<input id="duration" type="number" min=".05" max="60" step=".05"></label><label class="row"><input type="checkbox" id="loop">循环</label></div>
          </div>
          <div class="block"><h2>发射器 <small id="count"></small><button id="add">＋ 新建</button></h2>
            <div id="emitters"></div>
            <div class="row" style="margin-top:12px"><button class="grow" id="copy">${icon('copy')} 复制</button><button class="grow" id="remove">删除</button></div>
          </div>
          <div class="block"><h2>粒子池 <small>LIVE / MAX</small></h2>
            <span id="alive" class="big">0</span> <small id="cap"></small><span class="budget"><i id="bar"></i></span>
            <div class="row" style="margin-top:8px"><small id="drop" class="grow"></small><small id="fps"></small></div>
          </div>
          <div class="block"><small>同一阶段从上至下执行。点击模块展开参数，使用箭头调整顺序。</small></div>
        </aside>
        <section class="stage">
          <div class="view">
            <canvas aria-label="三维粒子预览"></canvas>
            <div class="hud"><span class="grow mono" id="mode"></span>
              <button id="solo" aria-pressed="false">独显</button>
              <button id="grid" aria-pressed="true">网格</button><button id="orbit" aria-pressed="false">环绕</button>
              <button id="home" aria-label="重置视角" title="重置视角">${icon('home')}</button>
            </div>
            <div class="legend">拖动旋转　滚轮缩放　右键拖动升降</div>
          </div>
          <div class="transport"><div class="row">
            <button id="restart" title="从起点重播" aria-label="重播">${icon('restart')}</button>
            <button class="primary" id="play"></button><button id="step" title="前进一帧" aria-label="前进一帧">${icon('step')}</button>
            <select id="speed" aria-label="预览速度"><option value=".25">0.25×</option><option value=".5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option></select>
            <span class="grow"></span><span class="mono" id="time"></span></div>
            <input type="range" id="seek" min="0" step=".016666666666666666" aria-label="预览时间轴">
            <div class="ticks" id="ticks"></div>
          </div>
        </section>
        <section class="column">
          <div class="block"><h2>模块堆栈 <small>MODULE STACK</small></h2><div id="sysstack"></div></div>
          <div class="block"><h2>发射器属性 <small id="eid"></small></h2><input id="ename" maxlength="48" aria-label="发射器名称"><div id="stack"></div></div>
        </section>
      </main>
      <footer><span class="mono">CPU　/　60 Hz</span><span class="grow"></span><output id="msg" aria-live="polite">预览草稿 · 导出 JSON 后可在其他项目中使用</output></footer>
    </div>`;
  const $=<T extends HTMLElement=HTMLButtonElement>(id:string)=>root.querySelector<T>('#'+id)!;
  const input=(id:string)=>$<HTMLInputElement>(id);
  const preview=createPreview(root.querySelector('canvas')!);
  const msg=(s:string)=>{$('msg').textContent=s;};
  const before:State[]=[],after:State[]=[];
  let fx=presetFX(),selected=0,open=2,systemOpen=-1,menu:Stage|undefined;
  let sim=createFX(fx,undefined,reg),playing=true,solo=false,disposed=false,raf=0;
  let time=performance.now(),sampleTime=time,frames=0;
  let drawn:typeof sim|undefined,drawnAt=-1,drawnLayer=-1,drawnPlaying=false;
  let previewEdit:(()=>void)|undefined,previewAt=0;
  const seek=input('seek'),speed=$<HTMLSelectElement>('speed');
  const current=()=>fx.emitters[selected];
  const counts:HTMLElement[]=[];
  function snapshot():State{return {fx:parseFX(fx,reg),selected,open,systemOpen};}
  function setPlayback(on:boolean){
    playing=on;$('play').innerHTML=on?icon('pause')+'暂停':icon('play')+'播放';
  }
  function sample(t:number){
    const ticks=Math.round(t*60);
    if(ticks<Math.round(sim.time*60))sim.reset();
    for(let n=ticks-Math.round(sim.time*60);n>0;n-=15)sim.step(Math.min(n,15)/60);
  }
  let endTime=0;
  function updateRuler(end:number){
    if(endTime===end)return;
    endTime=end;seek.max=String(end);
    $('ticks').replaceChildren();
    for(let i=0;i<=5;i++){const el=document.createElement('span');el.textContent=Number((i*end/5).toFixed(2))+'s';$('ticks').append(el);}
  }
  function refreshSimulation(t:number){
    sim=createFX(fx,undefined,reg);
    sample(replayTime(fx,t));
    updateRuler(timelineEnd(fx,sim.time));
  }
  function restore(s:State){
    previewEdit=undefined;
    const previous=fx;
    ({fx,selected,open,systemOpen}=s);menu=undefined;
    if(!sameSimulation(previous,fx))refreshSimulation(sim.time);
    refresh();
  }
  function edit(fn:()=>void,restart=false){
    previewEdit=undefined;
    const old=snapshot(),t=sim.time;
    try{
      fn();fx=parseFX(fx,reg);menu=undefined;
      if(restart||!sameSimulation(old.fx,fx))refreshSimulation(restart?0:t);
      if(restart)setPlayback(true);
      before.push(old);if(before.length>64)before.shift();after.length=0;
      refresh();msg('已修改 · 导出 JSON 保存当前系统');
    }catch(e){restore(old);msg(String(e));}
  }
  function undo(a:State[],b:State[]){const old=a.pop();if(!old)return;b.push(snapshot());restore(old);msg('已恢复 · '+fx.name);}
  $('undo').onclick=()=>undo(before,after);$('redo').onclick=()=>undo(after,before);
  shell.addEventListener('keydown',e=>{
    if(!(e.ctrlKey||e.metaKey)||e.composedPath()[0] instanceof HTMLInputElement)return;
    const k=e.key.toLowerCase();if(k!=='z'&&k!=='y')return;
    e.preventDefault();e.stopPropagation();$(k==='y'||e.shiftKey?'redo':'undo').click();
  });
  function el(tag:string,parent:HTMLElement,cls='',s=''){
    const out=document.createElement(tag);out.className=cls;out.textContent=s;parent.append(out);return out;
  }
  function button(parent:HTMLElement,name:string,action:()=>void,symbol?:keyof typeof icons,disabled=false){
    const b=document.createElement('button');b.title=name;b.setAttribute('aria-label',name);
    if(symbol)b.innerHTML=icon(symbol);else b.textContent=name;
    b.disabled=disabled;b.onclick=action;parent.append(b);return b;
  }
  function drawParams(parent:HTMLElement,m:FXModule){
    const d=reg.get(m.id)!,p=el('div',parent,'params');
    el('small',p,'',d.hint);
    for(const [k,f] of Object.entries(d.fields)){
      const row=el('div',p,'param');el('span',row,'',f.label);
      const set=(n:number)=>edit(()=>{m.params[k]=n;});
      // Preview a drag without committing an undo transaction per pointer event.
      const previewValue=(n:number)=>{
        previewEdit=()=>{
          const old=m.params[k],t=sim.time;
          if(t>10)return;
          try{m.params[k]=n;refreshSimulation(t);}finally{m.params[k]=old;}
        };
      };
      if(f.options){
        const sel=document.createElement('select');sel.setAttribute('aria-label',f.label);row.append(sel);
        f.options.forEach((s,i)=>sel.add(new Option(s,String(i))));sel.value=String(m.params[k]);sel.onchange=()=>set(+sel.value);continue;
      }
      const control=(type:string)=>{
        const a=document.createElement('input');a.type=type;a.min=String(f.min);a.max=String(f.max);a.step=String(f.step);
        a.value=String(m.params[k]);a.setAttribute('aria-label',f.label);row.append(a);return a;
      };
      if(f.kind==='color'){
        const c=control('color');c.value=hex(m.params[k]);const code=el('code',row,'',c.value);
        c.oninput=()=>{code.textContent=c.value;previewValue(parseInt(c.value.slice(1),16));};c.onchange=()=>set(parseInt(c.value.slice(1),16));
      }else{
        const range=control('range'),n=control('number');
        range.oninput=()=>{n.value=range.value;previewValue(+range.value);};range.onchange=()=>set(+range.value);
        range.onpointercancel=()=>{previewEdit=undefined;refreshSimulation(sim.time);refresh();};
        n.onchange=()=>set(n.valueAsNumber);
      }
    }
  }

  function stackUI(sys:boolean){
    const target=$(sys?'sysstack':'stack'),list=sys?fx.stack:current().stack;
    const expanded=()=>sys?systemOpen:open;
    const setOpen=(n:number)=>{if(sys)systemOpen=n;else open=n;};
    const stageOf=(m:FXModule)=>reg.get(m.id)!.stage;
    target.replaceChildren();
    stages.forEach((stage,i)=>{
      if((i<2)!==sys)return;
      const group=el('div',target);group.style.setProperty('--tint',tints[i]);
      const head=el('div',group,'stageHead');
      el('span',head,'tag',pad(i+1));el('b',head,'grow',labels[i]);
      const add=button(head,'添加'+labels[i]+'模块',()=>{menu=menu===stage?undefined:stage;stackUI(true);stackUI(false);},undefined,list.length>=32);
      add.textContent=menu===stage?'−':'＋';
      if(menu===stage){
        const picker=el('div',group,'catalog');
        for(const d of reg.values())if(d.stage===stage){
          const b=button(picker,d.label,()=>edit(()=>{
            const at=list.findIndex(q=>stages.indexOf(stageOf(q))>i);
            const pos=at<0?list.length:at;
            list.splice(pos,0,fxModule(d.id,{},reg));setOpen(pos);
          }));b.className='flat';el('small',b,'',d.hint);
        }
      }
      list.forEach((m,j)=>{
        if(stageOf(m)!==stage)return;
        const d=reg.get(m.id)!,box=el('div',group,'mod'+(m.enabled?'':' off')),row=el('div',box,'row');
        const check=document.createElement('input');check.type='checkbox';check.checked=m.enabled;check.setAttribute('aria-label','启用'+d.label);
        check.onchange=()=>edit(()=>{m.enabled=check.checked;});row.append(check);
        const title=button(row,d.label,()=>{setOpen(expanded()===j?-1:j);menu=undefined;stackUI(true);stackUI(false);},expanded()===j?'down':'right');
        title.className='name grow';title.append(d.label);title.setAttribute('aria-expanded',String(expanded()===j));
        function move(to:number){
          edit(()=>{[list[j],list[to]]=[list[to],list[j]];setOpen(to);});
        }
        button(row,'上移'+d.label,()=>move(j-1),'up',!j||stageOf(list[j-1])!==stage);
        button(row,'下移'+d.label,()=>move(j+1),'down',j===list.length-1||stageOf(list[j+1])!==stage);
        button(row,'删除'+d.label,()=>edit(()=>{list.splice(j,1);setOpen(-1); }),'remove');
        if(j===expanded())drawParams(box,m);
      });
    });
  }
  function refresh(){
    drawn=undefined;
    $('undo').disabled=!before.length;$('redo').disabled=!after.length;
    input('sysname').value=fx.name;input('ename').value=current().name;
    for(const key of ['seed','budget','duration'] as const)input(key).value=String(fx[key]);
    input('loop').checked=fx.loop;
    $('count').textContent=pad(fx.emitters.length)+' / 08';$('eid').textContent='EMITTER '+pad(selected+1);
    $('remove').disabled=fx.emitters.length<=1;$('copy').disabled=$('add').disabled=fx.emitters.length>=8;
    $('cap').textContent='/ '+fx.budget;$('emitters').replaceChildren();counts.length=0;
    fx.emitters.forEach((e,i)=>{
      const row=el('div',$('emitters'),'emit'+(i===selected?' selected':''));
      const check=document.createElement('input');check.type='checkbox';check.checked=e.enabled;check.setAttribute('aria-label','启用'+e.name);
      check.onchange=()=>edit(()=>{e.enabled=check.checked;});row.append(check);
      const dot=el('i',row),swatch=e.stack.filter(m=>m.enabled&&m.id==='sprite').at(-1);
      dot.style.setProperty('--dot',swatch?hex(swatch.params.start):'#ffffff');
      const pick=button(row,e.name,()=>{selected=i;open=-1;menu=undefined;refresh();});pick.className='grow';
      counts.push(el('small',pick));
    });
    stackUI(true);stackUI(false);
  }
  $('add').onclick=()=>edit(()=>{
    fx.emitters.push({name:'发射器 '+pad(fx.emitters.length+1),enabled:true,
      stack:['rate','initialize','velocity','solve','sprite','envelope'].map(id=>fxModule(id,{},reg))});
    selected=fx.emitters.length-1;open=0;
  });
  $('copy').onclick=()=>edit(()=>{
    const e=current();fx.emitters.splice(selected+1,0,{...e,name:e.name.slice(0,44)+' 副本'});selected++;
  });
  $('remove').onclick=()=>edit(()=>{fx.emitters.splice(selected,1);selected=Math.min(selected,fx.emitters.length-1);open=-1;});
  for(const k of ['seed','budget','duration'] as const)input(k).onchange=()=>edit(()=>{fx[k]=input(k).valueAsNumber;});
  input('loop').onchange=()=>edit(()=>{fx.loop=input('loop').checked;});
  input('sysname').onchange=()=>edit(()=>{fx.name=input('sysname').value;});
  input('ename').onchange=()=>edit(()=>{current().name=input('ename').value;});
  function load(next:FXSystem){
    edit(()=>{fx=next;selected=0;open=current().stack.findIndex(m=>m.id==='initialize');systemOpen=-1;},true);
    preview.home();solo=false;$('solo').setAttribute('aria-pressed','false');
    if(fx.loop)sample(Math.min(2.25,fx.duration*.6));
  }
  const preset=$<HTMLSelectElement>('preset');
  for(const [id,name] of Object.entries(presetNames))preset.add(new Option(name,id));
  preset.onchange=()=>{if(preset.value)load(presetFX(preset.value as FXPreset));preset.value='';};
  const file=input('file');
  $('load').onclick=()=>file.click();
  file.onchange=async()=>{
    try{
      const f=file.files?.[0];if(!f)return;
      if(f.size>512000)throw Error('粒子文件超过 500 KiB');
      const next=parseFX(JSON.parse(await f.text()),reg);
      if(!disposed){load(next);msg('已导入 · '+next.name);}
    }catch(e){msg(String(e));}finally{file.value='';}
  };
  $('save').onclick=()=>{
    const a=document.createElement('a');a.download=fx.name.replace(/[^\p{L}\p{N} _-]/gu,'_')+'.fx.json';
    a.href=URL.createObjectURL(new Blob([JSON.stringify(fx,null,2)],{type:'application/json'}));
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1500);msg('已请求导出 · '+a.download);
  };
  $('grid').onclick=()=>$('grid').setAttribute('aria-pressed',String(preview.toggleGrid()));
  $('orbit').onclick=()=>$('orbit').setAttribute('aria-pressed',String(preview.toggleOrbit()));
  $('solo').onclick=()=>$('solo').setAttribute('aria-pressed',String(solo=!solo));
  $('home').onclick=()=>preview.home();
  $('restart').onclick=()=>{sim.reset();updateRuler(timelineEnd(fx,0));setPlayback(true);};
  $('play').onclick=()=>{if(!playing&&sim.done)sim.reset();setPlayback(!playing);};
  $('step').onclick=()=>{setPlayback(false);if(sim.done)sim.reset();sim.step(1/60);};
  seek.oninput=()=>{setPlayback(false);sample(seek.valueAsNumber);};
  function frame(now:number){
    if(disposed)return;
    const delta=Math.max(0,Math.min(.1,(now-time)/1000));time=now;
    if(!document.hidden&&shell.clientWidth){
      if(previewEdit&&now-previewAt>100){previewEdit();previewAt=now;previewEdit=undefined;}
      if(playing){sim.step(delta*Number(speed.value));if(sim.done)setPlayback(false);}
      const layer=solo?selected:-1;
      const changed=drawn!==sim||drawnAt!==sim.time||drawnLayer!==layer||drawnPlaying!==playing;
      preview.draw(sim.particles,delta,layer,changed);
      if(!playing){
        if(changed)$('fps').textContent='暂停';
        frames=0;sampleTime=now;
      }else{
        frames++;
        if(now-sampleTime>=500){$('fps').textContent=Math.round(frames*1000/(now-sampleTime))+' FPS';frames=0;sampleTime=now;}
      }
      if(!changed){raf=requestAnimationFrame(frame);return;}
      drawn=sim;drawnAt=sim.time;drawnLayer=layer;drawnPlaying=playing;
        const t=sim.time;
        if(t>endTime)updateRuler(Math.max(t,timelineEnd(fx,t)));
        seek.value=String(t);$('time').textContent=t.toFixed(2)+' / '+endTime.toFixed(2)+' s';
      $('mode').textContent=playing?'●  实时预览':sim.done?'◇  播放结束':'Ⅱ  已暂停';
      const n=sim.particles.length;
      $('alive').textContent=String(n);$('bar').style.width=(n/sim.capacity*100)+'%';
      $('drop').textContent='丢弃 '+sim.dropped;$('drop').className=sim.dropped?'warn':'';
      const live=counts.map(()=>0);for(const p of sim.particles)live[p.emitter]++;
      counts.forEach((el,i)=>{el.textContent=live[i]+' · '+fx.emitters[i].stack.filter(m=>m.enabled).length+' 模块';});
    }
    raf=requestAnimationFrame(frame);
  }
  refreshSimulation(2.25);refresh();setPlayback(true);raf=requestAnimationFrame(frame);
  return ()=>{disposed=true;cancelAnimationFrame(raf);shell.remove();};
}
