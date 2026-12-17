import { bounds, curves, exampleStory, motions, parseStory, sampleStory, storyDuration, type Story, type StoryFrame } from '../src/index';

const motionNames=['待机','回望','点头','示意','入场'], curveNames=['匀速','缓入缓出','固定机位'];
const labels=['环绕 °','距离 m','高度 m','焦点高 m','视场 °'];
interface Options {
  story?: Story;
  render?: (frame: StoryFrame, story: Story) => void;
  actors?: string[];
  presets?: Story[];
}
/** The browser preview and the docked editor share a single transaction model. */
export function mountStudio(host: HTMLElement, options: Options = {}) {
  const panel=document.createElement('section');
  panel.className='skdesk';
  host.append(panel);
  panel.innerHTML=`<style>
  .skdesk{box-sizing:border-box;height:100%;min-height:0;overflow:auto;background:#151d24;color:#e2ebec;font:12px/1.52 "Microsoft YaHei UI",sans-serif;padding:13px;--edge:#34454f;--warm:#f8c284;--mint:#90dac8}
  .skdesk *{box-sizing:border-box}.skdesk button,.skdesk input,.skdesk select,.skdesk textarea{font:inherit;min-width:0;border:1px solid var(--edge);border-radius:4px;background:#202c36;color:#e2ebec;padding:6px 8px;outline-offset:2px}
  .skdesk button,.skdesk select{cursor:pointer}.skdesk button:hover:not(:disabled){border-color:var(--mint)}
  .skdesk button:disabled{opacity:.42;cursor:default}.skdesk .skprimary{background:var(--mint);color:#12252a;border-color:transparent;font-weight:bold}
  .skdesk .skbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.skdesk label{display:grid;gap:3px;color:#9cabb6;font-size:11px}
  .skdesk input,.skdesk textarea,.skdesk select{width:100%;font-size:12px}.skdesk input[type=color]{height:30px;padding:3px}
  .skdesk .sktrack{display:flex;gap:3px;overflow:auto;margin:10px 0 3px;padding:2px;scrollbar-width:thin}
  .skdesk .sktrack button{min-width:85px;white-space:nowrap;text-overflow:ellipsis;text-align:left;overflow:hidden;height:52px;border-left:3px solid var(--tint);background:#263846}
  .skdesk .sktrack button[aria-pressed=true]{background:#35554f;border-color:var(--mint)}.skdesk small{color:#a5b4bc;display:block}
  .skdesk .sktime{font:12px Consolas,monospace;color:var(--warm);white-space:nowrap}
  .skdesk input[type=range]{padding:0;accent-color:var(--mint);cursor:ew-resize}
  .skdesk .skgrid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:5px;margin:6px 0}
  .skdesk .skbody{display:flex;gap:12px;flex-wrap:wrap;align-items:flex-start;margin-top:8px}
  .skdesk .skform{flex:1;min-width:min(100%,305px)}.skdesk .skplan{flex:1;min-width:min(100%,250px);max-width:400px}
  .skdesk .skplan canvas{width:100%;background:#0c151e}.skdesk .skplan[hidden]{display:none}
  .skdesk .skline{display:block;overflow-wrap:anywhere;white-space:pre-wrap;padding:6px}
  .skdesk .skmsg{display:block;color:#edb97e;overflow-wrap:anywhere;margin-top:7px}
  .skdesk .skhead{display:flex;gap:6px;margin:5px 0}.skdesk .skhead label{flex:1;min-width:0}
  .skdesk .skcontrols{border-top:1px solid var(--edge);padding-top:9px;margin-top:8px}
  </style>
  <div class="skbar"><input data-id="title" aria-label="片名" maxlength="80" style="flex:1;min-width:106px"><select data-id="preset" aria-label="片库" style="width:132px" hidden></select><button data-id="import">导入</button><input data-id="file" type="file" accept=".json,application/json" hidden><button data-id="export" class="skprimary">导出 JSON</button></div>
  <div class="sktrack"></div>
  <input data-id="seek" aria-label="时间轴" type="range" min="0" step=".001">
  <div class="skbar"><button data-id="play" class="skprimary">播放</button><button data-id="start">回片头</button><span class="sktime"></span><button data-id="undo" style="margin-left:auto">撤销</button><button data-id="redo">重做</button></div>
  <div class="skbody"><div class="skplan"><canvas width="480" height="245"></canvas><div class="skline"></div><small>俯视示意 · 圆点为演员，扇形为镜头视场。</small></div>
  <div class="skform">
  <div class="skbar skcontrols"><strong data-id="index"></strong><button data-id="left">前移</button><button data-id="right">后移</button><button data-id="plus">复制镜头</button><button data-id="minus">删镜</button></div>
  <div class="skhead"><label style="flex:1.5">分镜名<input data-field="title" maxlength="60"></label><label>说话人<input data-field="speaker" maxlength="32"></label><label>时长 s<input type="number" min=".25" max="90" step=".05" data-field="duration"></label></div>
  <label>对白 / 字幕<textarea rows="2" maxlength="300" data-field="line"></textarea></label>
  <div class="skhead"><label>演员<select data-field="actor"></select></label><label>表演<select data-field="motion"></select></label><label>曲线<select data-field="curve"></select></label></div>
  <div class="skhead"><label>灯色<input type="color" data-field="light"></label><label>亮度<input type="number" min="0" max="12" step=".1" data-field="power"></label></div>
  <div class="skbar skcontrols"><strong>机位</strong><button data-id="gotoFrom">起点</button><button data-id="gotoTo">终点</button><button data-id="reverse">反向运镜</button></div>
  <div data-id="marks"></div><output class="skmsg" role="status"></output></div></div>`;
  const $=<E extends HTMLElement=HTMLButtonElement>(id:string)=>panel.querySelector<E>('[data-id="'+id+'"]')!;
  const track=panel.querySelector<HTMLElement>('.sktrack')!, msg=panel.querySelector('output')!;
  const field=(name:string)=>panel.querySelector<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('[data-field="'+name+'"]')!;
  const seek=$<HTMLInputElement>('seek'),title=$<HTMLInputElement>('title'),file=$<HTMLInputElement>('file');
  const tick=panel.querySelector<HTMLElement>('.sktime')!, canvas=panel.querySelector('canvas')!;
  const g=canvas.getContext('2d')!;
  if(options.render)panel.querySelector<HTMLElement>('.skplan')!.hidden=true;
  const choices=(el:string,list:readonly string[],names:string[])=>list.forEach((v,i)=>(field(el) as HTMLSelectElement).add(new Option(names[i],v)));
  const actors=options.actors??Array.from({length:32},(_,i)=>'演员 '+(i+1));
  choices('actor',actors.map((_,i)=>String(i)),actors);
  choices('motion',motions,motionNames);choices('curve',curves,curveNames);
  for(const [j,which] of ['from','to'].entries()){
    const row=document.createElement('div');row.className='skgrid';
    row.innerHTML=labels.map((name,i)=>'<label>'+(j?'末':'始')+' · '+name+'<input data-field="'+which+i+'" type="number" step=".05" min="'+bounds[i][0]+'" max="'+bounds[i][1]+'"></label>').join('');
    $('marks').append(row);
  }
  let story=parseStory(options.story??exampleStory()), sec=0, at=-1, playing=false, raf=0, last=0, gone=false;
  type Edit={story:Story;sec:number};
  const before:Edit[]=[],after:Edit[]=[];
  const begin=(index:number)=>story.shots.slice(0,index).reduce((t,q)=>t+q.duration,0);
  const snap=()=>({story:parseStory(story),sec});
  const stop=()=>{playing=false;cancelAnimationFrame(raf);$('play').textContent='播放';};
  function planView(f: StoryFrame){
    if(options.render){options.render(f,story);return;}
    const {shot:q,offset:[x,,z],fov}=f;
    const scale=89/Math.max(q.from[1],q.to[1]);
    g.clearRect(0,0,480,245);g.save();g.translate(240,122);
    g.strokeStyle='#243440';g.lineWidth=1;
    for(let r=30;r<=120;r+=30){g.beginPath();g.arc(0,0,r,0,Math.PI*2);g.stroke();}
    g.strokeStyle='#83c6ff';g.lineWidth=2;g.beginPath();
    for(let i=0;i<=40;i++){
      const u=i/40,r=(q.from[1]+(q.to[1]-q.from[1])*u)*scale,a=(q.from[0]+(q.to[0]-q.from[0])*u)*Math.PI/180;
      g.lineTo(Math.sin(a)*r,Math.cos(a)*r);
    }g.stroke();
    const dot=(x:number,y:number,r:number,c:string)=>{g.fillStyle=c;g.beginPath();g.arc(x,y,r,0,2*Math.PI);g.fill();};
    const dir=Math.atan2(-z,-x),half=fov*Math.PI/360;
    g.beginPath();g.moveTo(x*scale,z*scale);g.arc(x*scale,z*scale,Math.hypot(x,z)*scale*1.35,dir-half,dir+half);g.closePath();
    g.fillStyle=q.light+Math.round(16+q.power*7).toString(16).padStart(2,'0');g.fill();
    dot(0,0,10,q.light);dot(x*scale,z*scale,8,'#95e9d7');g.restore();
    panel.querySelector('.skline')!.textContent=q.speaker+(q.speaker?' · ':'')+q.line;
  }
  function draw(force=false){
    const f=sampleStory(story,sec),q=f.shot;
    sec=f.time;seek.max=String(f.duration);seek.value=String(sec);
    tick.textContent=sec.toFixed(2)+' / '+f.duration.toFixed(2)+' s';
    if(at!==f.index||force){
      at=f.index;title.value=story.title;$('index').textContent='镜头 '+String(at+1).padStart(2,'0');
      for(const name of ['title','speaker','duration','line','actor','motion','curve','light','power'] as const)field(name).value=String(q[name]);
      for(const mark of ['from','to'] as const)q[mark].forEach((v,i)=>field(mark+i).value=String(v));
      $('minus').disabled=story.shots.length===1;$('plus').disabled=story.shots.length===96;
      $('left').disabled=at===0;$('right').disabled=at===story.shots.length-1;
      $('undo').disabled=!before.length;$('redo').disabled=!after.length;
      [...track.children].forEach((b,i)=>b.setAttribute('aria-pressed',String(i===at)));
      const b=track.children[at] as HTMLElement;
      if(b && (b.offsetLeft-track.offsetLeft<track.scrollLeft||b.offsetLeft-track.offsetLeft+b.offsetWidth>track.scrollLeft+track.clientWidth))
        track.scrollLeft=b.offsetLeft-track.offsetLeft-20;
      const n=Array.from(q.line).length/5;
      msg.textContent=n>q.duration?'对白偏快 · 推荐至少 '+n.toFixed(1)+' 秒':'';
    }
    planView(f);
  }
  function refresh(){
    track.replaceChildren();
    story.shots.forEach((q,i)=>{
      const b=document.createElement('button');b.textContent=String(i+1).padStart(2,'0')+'　'+q.title;
      const small=document.createElement('small');small.textContent=q.duration.toFixed(2)+' s';b.append(small);
      b.style.setProperty('--tint',q.light);b.style.flex='1 0 '+Math.min(240,Math.max(86,q.duration*27))+'px';
      b.onclick=()=>{stop();sec=begin(i);draw(true);};track.append(b);
    });
    draw(true);
  }
  function edit(change:()=>void){
    stop();const old=snap();
    try{
      change();story=parseStory(story);
      if(story.shots.some(q=>q.actor>=actors.length))throw Error('演员编号超过当前预览阵容');
      before.push(old);if(before.length>64)before.shift();after.length=0;refresh();
    }catch(e){story=old.story;sec=old.sec;refresh();msg.textContent=String(e);}
  }
  for(const el of panel.querySelectorAll<HTMLInputElement>('input[data-field],textarea,select[data-field]')){
    el.onfocus=stop;
    el.onchange=()=>edit(()=>{
      const k=el.dataset.field!,q=story.shots[at],m=k.match(/^(from|to)(\d)$/);
      if(el.type==='number'&&el.value==='')throw Error('请输入数值');
      if(m)q[m[1] as 'from'|'to'][+m[2]]=+el.value;
      else Object.assign(q,{[k]:el.type==='number'||k==='actor'?+el.value:el.value});
      if(k==='duration')sec=begin(at);
    });
  }
  title.onchange=()=>edit(()=>{story.title=title.value;});
  function move(to:number){edit(()=>{const q=story.shots.splice(at,1)[0];story.shots.splice(to,0,q);sec=begin(to);});}
  $('left').onclick=()=>move(at-1);$('right').onclick=()=>move(at+1);
  $('plus').onclick=()=>edit(()=>{story.shots.splice(at+1,0,story.shots[at]);sec=begin(at+1);});
  $('minus').onclick=()=>edit(()=>{story.shots.splice(at,1);sec=begin(Math.min(at,story.shots.length-1));});
  $('reverse').onclick=()=>edit(()=>{const q=story.shots[at];[q.from,q.to]=[q.to,q.from];});
  function restore(source:Edit[],target:Edit[]){stop();const s=source.pop();if(!s)return;target.push(snap());story=s.story;sec=s.sec;refresh();}
  $('undo').onclick=()=>restore(before,after);$('redo').onclick=()=>restore(after,before);
  function seekTo(v:number){stop();sec=v;draw(true);}
  $('start').onclick=()=>seekTo(0);$('gotoFrom').onclick=()=>seekTo(begin(at));$('gotoTo').onclick=()=>seekTo(begin(at+1)-.00001);
  seek.oninput=()=>seekTo(+seek.value);
  const step=(ms:number)=>{
    if(!playing||gone)return;
    if(!document.hidden)sec+=Math.min(.15,(ms-last)/1000);
    last=ms;draw();if(sec>=storyDuration(story))stop();else raf=requestAnimationFrame(step);
  };
  $('play').onclick=()=>{if(playing)return stop();if(sec>=storyDuration(story))sec=0;playing=true;$('play').textContent='暂停';last=performance.now();raf=requestAnimationFrame(step);};
  const preset=$<HTMLSelectElement>('preset');
  if(options.presets?.length){
    preset.hidden=false;preset.add(new Option('打开片库…',''));
    options.presets.forEach((s,i)=>preset.add(new Option(s.title,String(i))));
    preset.onchange=()=>{if(preset.value==='')return;edit(()=>{story=options.presets![+preset.value];sec=0;});preset.value='';};
  }
  $('import').onclick=()=>{stop();file.click();};
  file.onchange=async()=>{
    try{
      const f=file.files?.[0];if(!f)return;
      if(f.size>512000)throw Error('分镜文件超过 500 KB');
      const next=parseStory(JSON.parse(await f.text()));
      if(!gone)edit(()=>{story=next;sec=0;});
    }catch(e){msg.textContent=String(e);}finally{file.value='';}
  };
  $('export').onclick=()=>{
    const a=document.createElement('a');a.download=story.title.replace(/[^\p{L}\p{N} _-]/gu,'_')+'.story.json';
    a.href=URL.createObjectURL(new Blob([JSON.stringify(story,null,2)],{type:'application/json'}));
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  };
  refresh();
  return ()=>{gone=true;stop();panel.remove();};
}
