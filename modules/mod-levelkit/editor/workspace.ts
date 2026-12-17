import {inspectAtlas,parseAtlas,sampleAtlas,samplePlan,atlasXYZ,type At,type Atlas,type Point,type SignKind,type ZoneKind,type LevelPlan} from '../src/index';
import {layout} from './layout';
import {drawPlan,inZone,palette,type Report,type Layers} from './map';

type Viewer={
  draw:(r:Report,id:string,v:Layers,stack:boolean)=>void;
  resize:()=>void; zoom:(by:number)=>void; destroy:()=>void;
};
interface Options {
  presets?:LevelPlan[];
  place?:(p:Atlas)=>Promise<{count:number}>;
  viewer?:(canvas:HTMLCanvasElement)=>Viewer;
}
export function mountLevelKit(host:HTMLElement,options:Options={}) {
  const root=document.createElement('div');root.className='lk';root.innerHTML=layout();host.replaceChildren(root);
  const $=<T extends HTMLElement=HTMLButtonElement>(id:string)=>root.querySelector<T>('#'+id)!;
  const input=(id:string)=>$<HTMLInputElement>(id),select=(id:string)=>$<HTMLSelectElement>(id);
  const grid=$<HTMLCanvasElement>('grid'),scene=$<HTMLCanvasElement>('scene'),area=$<HTMLTextAreaElement>('area');
  const {symbols,types,zones}=palette(), presets=[sampleAtlas(),sampleAtlas(1),parseAtlas(samplePlan()),...(options.presets??[]).map(parseAtlas)];
  const label=(id:string,value:string)=>{$(id).textContent=value;};
  const message=(text:string)=>label('note',text);
  const button=(host:HTMLElement,text:string,handler:()=>void)=>{
    const b=document.createElement('button');b.textContent=text;b.onclick=handler;host.append(b);return b;
  };
  const newId=(stem:string)=>{
    const used=new Set([...p.zones,...p.links,...p.markers,...p.floors].map(t=>t.id));
    let i=1;while(used.has(stem+i))i++;return stem+i;
  };
  const initial=options.place?2:0;
  let base=presets[initial],p=parseAtlas(base),id=p.floors[0].id,r=inspectAtlas(p);
  let brush='select', selection:At|null=null, objectId='', pending:At|null=null, rect:Point[]|null=null;
  let pan:Point=[0,0],zoom=1,view3=false,stack=false,viewer:Viewer|undefined;
  let transform={ox:0,oy:0,step:1},busy=false,dirty=false;
  type Snapshot={p:Atlas;id:string};
  const history:Snapshot[]=[],future:Snapshot[]=[];
  const floor=()=>p.floors.find(f=>f.id===id)!;
  function track(){history.push({p:parseAtlas(p),id});if(history.length>80)history.shift();future.length=0;}
  function invalid(err:unknown){message(err instanceof Error?err.message:String(err));}
  function mutate(fn:(next:Atlas)=>void,nextId=id){
    if(busy||dirty)return;
    try{
      const draft=parseAtlas(p);fn(draft);const next=parseAtlas(draft);
      track();p=next;id=nextId;sync();
    }catch(e){sync();invalid(e);}
  }
  function clear(){selection=pending=rect=null;objectId='';}
  function restore(from:Snapshot[],to:Snapshot[]){
    if(!from.length||busy||dirty)return;
    to.push({p,id});const next=from.pop()!;p=next.p;id=next.id;clear();sync();
  }
  function layers():Layers{
    return {main:input('route').checked,side:input('side').checked,ring:input('ring').checked,labels:input('labels').checked,grid:input('tiles').checked,goal:+select('goal').value};
  }
  function draw(){
    const v=layers();
    if(view3&&viewer)viewer.draw(r,id,v,stack);
    else transform=drawPlan(grid,r,floor(),v,zoom,pan,selection,rect,view3);
    label('fit',view3&&viewer?'适应':Math.round(zoom*100)+'%');
  }
  function fit(){pan=[0,0];zoom=1;if(view3)viewer?.zoom(0);draw();}
  function switchView(on:boolean){
    if(on&&options.viewer&&!viewer){
      try{viewer=options.viewer(scene);}catch{message('未启用 WebGL，已切换到轴测预览');}
    }
    view3=on;grid.hidden=!!(on&&viewer);scene.hidden=!grid.hidden;$('north').hidden=on;
    $('top').classList.toggle('active',!on);$('iso').classList.toggle('active',on);
    $('stack').hidden=!on||!viewer;
    if(on)message(viewer?'拖动旋转 · 右键平移 · 滚轮缩放':'轴测预览 · 返回 2D 编辑');else hint();
    draw();
  }
  function hint(){
    message(pending?'已定 A 点 · '+pending.join(' / ')+'，请选择 B 点':brush==='select'?'点选对象 · 中键平移 · 滚轮缩放':symbols[brush][1]+' · '+$('help').textContent);
  }
  function choose(k:string){
    brush=k;pending=null;rect=null;
    for(const b of root.querySelectorAll<HTMLButtonElement>('[data-brush]'))b.classList.toggle('active',b.dataset.brush===k);
    label('help',k==='select'?'点选地标或分区，右侧编辑。':k==='stairs'?'点选空地，切层后点另一空地。':k==='portal'?'依次点击两块空地，可跨层。':k==='zone'?'拖框定义功能区，右侧命名。':k==='room'?'拖框铺设矩形房间。':k.length>1?'点击空地放置标志。':'左键连续绘制，右键恢复地面。');
    switchView(false);
  }
  function locate(at:At,key=''){
    selection=at;id=at[0];objectId=key;
    if(!key){
      const obj=p.links.find(l=>String(l.a)===String(at)||String(l.b)===String(at))??p.markers.find(m=>String(m.at)===String(at))??p.zones.slice().reverse().find(z=>inZone(z,at));
      objectId=obj?.id??'';
    }
    if(zoom>1)pan=[(floor().rows[0].length/2-at[1]-.5)*transform.step,(floor().rows.length/2-at[2]-.5)*transform.step];
    sync();
  }
  function detail(){
    const host=$<HTMLDivElement>('detail');host.replaceChildren();
    const t=selection,link=p.links.find(l=>l.id===objectId),m=p.markers.find(m=>m.id===objectId),z=p.zones.find(z=>z.id===objectId);
    label('pointId',t? t[1]+' , '+t[2]:'—');
    if(!t){host.textContent='点选地图上的分区、标志或连接。';host.className='muted';return;}
    host.className='';
    const line=(text:string)=>{const q=document.createElement('p');q.textContent=text;host.append(q);};
    const field=(value:string,edit:(s:string)=>void)=>{
      const el=document.createElement('input');el.value=value;el.maxLength=36;el.setAttribute('aria-label','对象名称');
      el.onchange=()=>edit(el.value);host.append(el);
    };
    const menu=(k:string,types:Record<string,string>,edit:(s:string)=>void)=>{
      const el=document.createElement('select');el.setAttribute('aria-label','对象类型');
      for(const [key,value] of Object.entries(types))el.add(new Option(value,key));
      el.value=k;el.onchange=()=>edit(el.value);host.append(el);
    };
    if(link){
      const b=String(link.a)===String(t)?link.b:link.a;
      host.append('双向连接 '+(p.links.indexOf(link)+1));
      menu(link.kind,{stairs:'楼梯',portal:'传送'},s=>mutate(n=>n.links.find(l=>l.id===link.id)!.kind=s as typeof link.kind));
      line('通往 '+p.floors.find(f=>f.id===b[0])!.name+' · '+b.slice(1).join(', '));
      button(host,'查看另一端',()=>locate(b,link.id)).className='wide';
    }else if(m){
      host.append('功能标志');
      field(m.name,s=>mutate(n=>n.markers.find(a=>a.id===m.id)!.name=s));
      menu(m.kind,{key:'钥匙',power:'电源',safe:'补给',intel:'情报'},s=>mutate(n=>n.markers.find(a=>a.id===m.id)!.kind=s as SignKind));
    }else if(z){
      host.append('功能分区 · '+z.rect[2]+' × '+z.rect[3]);
      field(z.name,s=>mutate(n=>n.zones.find(a=>a.id===z.id)!.name=s));
      menu(z.kind,types,s=>mutate(n=>n.zones.find(a=>a.id===z.id)!.kind=s as ZoneKind));
      const zone=r.zones.find(a=>a.id===z.id)!;line('可达 '+zone.reachable+' / '+zone.floorCells+' 格');
    }
    if(link||m||z){
      button(host,link?'解除连接':m?'移除标志':'移除分区',()=>{
        const key=objectId;objectId='';mutate(n=>{n.links=n.links.filter(l=>l.id!==key);n.markers=n.markers.filter(m=>m.id!==key);n.zones=n.zones.filter(z=>z.id!==key);});
      }).className='wide danger';
    }
    const k=floor().rows[t[2]]?.[t[1]];
    if(k)line(symbols[k][1]+' · XYZ '+atlasXYZ(p,t).map(n=>n.toFixed(1)).join(' / '));
  }
  function showRoutes(){
    const g=r.goals[layers().goal], path=g?.path??[];
    const via=path.filter((a,i)=>!i||a[0]!==path[i-1][0]).map(at=>p.floors.find(f=>f.id===at[0])!.name);
    label('via',g?(path.length?'支线 '+(path.length-1)+' 步 · '+via.join(' → '):'此目标不可达'):'当前无支线目标');
    $('via').title='回环途经：'+r.loopZones.join(' → ');
  }
  function sync(){
    r=inspectAtlas(p);
    const f=floor(),w=f.rows[0].length,h=f.rows.length;
    $('undo').disabled=!history.length||dirty;$('redo').disabled=!future.length||dirty;
    $('plus').disabled=$('duplicate').disabled=p.floors.length===4;
    $('remove').disabled=p.floors.length===1;
    $('write').disabled=busy||dirty||!r.ok;
    $('save').disabled=dirty;
    $('floors').replaceChildren();
    p.floors.forEach((a,i)=>{
      const b=button($('floors'),(i+1)+'F  '+a.name,()=>{if(dirty||busy)return;id=a.id;selection=null;objectId='';sync();hint();});
      b.classList.toggle('active',a.id===id);b.title=a.name+' · '+a.y+' m';
    });
    for(const [key,value] of Object.entries({key:p.id,name:f.name,elevation:f.y,cell:p.cell,width:p.minWidth,cols:w,rows:h,ox:p.origin[0],oz:p.origin[1]}))input(key).value=String(value);
    if(!dirty)area.value=JSON.stringify(p,null,2);
    label('stat',(r.ok?'通路检查通过':'通路受阻')+' · '+r.reachable+' / '+r.floor+' 格');
    $('stat').classList.toggle('bad',!r.ok);$('progress').style.width=100*r.reachable/Math.max(1,r.floor)+'%';
    label('measure','主线 '+Math.max(0,r.main.length-1)+' 步 · 回环 '+Math.max(0,r.loop.length-1)+' 步 · '+r.loopZones.length+' 区');
    label('errors',[...r.errors,...(r.narrow.length?['橙框 · '+r.narrow.length+' 格净宽不足']:[])].join('；'));
    $('errors').hidden=!$('errors').textContent;
    label('title',p.id.toUpperCase()+'   /   '+w+' × '+h+'   /   Y '+f.y+' m');
    label('dimensions',(w*p.cell).toFixed(1)+' × '+(h*p.cell).toFixed(1)+' m');
    const goal=select('goal'),old=goal.selectedOptions[0]?.dataset.at;goal.replaceChildren();
    for(const [i,t] of r.goals.entries()){
      const index=p.floors.findIndex(q=>q.id===t.at[0]);
      const opt=new Option((index+1)+'F · '+t.name+' ('+t.at.slice(1).join(',')+')',String(i));
      opt.dataset.at=String(t.at);goal.add(opt);
    }
    const index=r.goals.findIndex(t=>String(t.at)===old);
    goal.selectedIndex=index>=0?index:Math.max(0,r.goals.findIndex(t=>t.kind==='C'));goal.disabled=!goal.options.length;
    const list=$('list');list.replaceChildren();
    function item(title:string,at:At,key:string,color:string,icon:string){
      const b=button(list,'',()=>{switchView(false);locate(at,key);});
      const dot=document.createElement('i'),span=document.createElement('span'),em=document.createElement('em');
      dot.className='pin';dot.style.setProperty('--icon',color);dot.textContent=icon;span.textContent=title;b.title=title;
      em.textContent=at.slice(1).join(',');b.append(dot,span,em);
    }
    p.links.forEach((l,i)=>{for(const a of [l.a,l.b])if(a[0]===id)item(symbols[l.kind][1]+' '+(i+1),a,l.id,symbols[l.kind][2],symbols[l.kind][0]);});
    p.zones.filter(z=>z.floor===id).forEach(z=>item(z.name,[id,z.rect[0]+Math.floor(z.rect[2]/2),z.rect[1]+Math.floor(z.rect[3]/2)],z.id,zones[z.kind],'▤'));
    p.markers.filter(m=>m.at[0]===id).forEach(m=>item(m.name,m.at,m.id,symbols[m.kind][2],symbols[m.kind][0]));
    label('num',list.children.length+' 项');
    detail();showRoutes();draw();
  }
  function change(next:Atlas){
    if(busy)return;
    dirty=false;base=next;p=parseAtlas(base);id=p.floors[0].id;history.length=future.length=0;clear();pan=[0,0];zoom=1;sync();choose('select');
  }
  const titles=['潮汐实验港 · 双层','云湾街区 · 双层','双庭港湾 · 经典'];
  presets.forEach((a,i)=>select('presets').add(new Option(titles[i]??'浮灯纪行 / '+a.id,String(i))));
  select('presets').value=String(initial);
  select('presets').onchange=()=>change(presets[+select('presets').value]);
  for(const [title,keys] of [['空间绘制',['select','room','#','W','.','zone']],['玩法锚点',['S','E','M','C','N']],['跨层连接',['stairs','portal']],['功能标志',['key','power','safe','intel']]] as const){
    const h=document.createElement('div'),tools=document.createElement('div');h.className='subheading';h.textContent=title;tools.className='toolgrid';
    $('brushes').append(h,tools);
    for(const k of keys){
      const [icon,name,color]=symbols[k], b=button(tools,name,()=>choose(k)),dot=document.createElement('i');
      dot.textContent=icon;dot.style.setProperty('--icon',color);b.prepend(dot);b.dataset.brush=k;b.setAttribute('aria-label',name);
    }
  }
  const cellAt=(e:PointerEvent):Point=>{
    const {ox,oy,step}=transform;
    return [Math.floor((e.offsetX-ox)/step),Math.floor((e.offsetY-oy)/step)];
  };
  let drag:Point|null=null,previous:Point|null=null;
  function put([x,z]:Point,k:string){
    const f=floor();if(!f.rows[z]?.[x]||f.rows[z][x]===k)return;
    if(k==='S')for(const q of p.floors)q.rows=q.rows.map(row=>row.replaceAll('S','#'));
    const row=f.rows[z];f.rows[z]=row.slice(0,x)+k+row.slice(x+1);
  }
  function stroke(e:PointerEvent){
    if(busy||dirty||view3)return;
    if(drag&&grid.hasPointerCapture(e.pointerId)){
      pan=[e.clientX-drag[0],e.clientY-drag[1]];draw();return;
    }
    const q=cellAt(e),[x,z]=q,at:At=[id,x,z];
    if(!floor().rows[z]?.[x])return;
    label('point',x+', '+z+'   /   '+atlasXYZ(p,at).map(n=>n.toFixed(1)).join(' · '));
    if(!grid.hasPointerCapture(e.pointerId))return;
    if(rect){rect[1]=q;draw();return;}
    if(!previous||String(previous)===String(q))return;
    const [a,b]=previous, k=e.buttons===2?'#':brush;
    if(!'.W#'.includes(k))return;
    const d=Math.max(Math.abs(x-a),Math.abs(z-b));
    for(let i=1;i<=d;i++)put([Math.round(a+(x-a)*i/d),Math.round(b+(z-b)*i/d)],k);
    previous=q;sync();
  }
  grid.onpointerdown=e=>{
    if(busy||dirty||view3)return;
    if(e.button===1||e.altKey){drag=[e.clientX-pan[0],e.clientY-pan[1]];grid.setPointerCapture(e.pointerId);return;}
    const q=cellAt(e),[x,z]=q,at:At=[id,x,z],k=e.button===2?'#':brush;
    if(!floor().rows[z]?.[x])return;
    if(k==='select'){locate(at);return;}
    if(k==='zone'||k==='room'){rect=[q,q];grid.setPointerCapture(e.pointerId);draw();return;}
    if(k.length===1){
      track();selection=at;objectId='';put(q,k);previous=q;grid.setPointerCapture(e.pointerId);sync();hint();return;
    }
    if(floor().rows[z][x]!=='#'||p.links.some(l=>[l.a,l.b].some(a=>String(at)===String(a)))||p.markers.some(m=>String(m.at)===String(at))){
      message('请点选没有其他标志的地面');return;
    }
    if(k==='stairs'||k==='portal'){
      if(!pending){pending=at;selection=at;objectId='';detail();draw();hint();return;}
      if(k==='stairs'&&pending[0]===id||String(at)===String(pending)){message('请切换楼层，选择另一个落点');return;}
      const a=pending;pending=null;objectId=newId('l');selection=at;
      mutate(n=>n.links.push({id:objectId,kind:k,a,b:at}));message('已关联 '+a.join(' / ')+' ↔ '+at.join(' / '));return;
    }
    objectId=newId('m');selection=at;
    mutate(n=>n.markers.push({id:objectId,kind:k as SignKind,at,name:symbols[k][1]}));hint();
  };
  grid.oncontextmenu=e=>e.preventDefault();grid.onpointermove=stroke;
  grid.onpointerup=()=>{
    drag=previous=null;if(!rect)return;
    const [[a,b],[c,d]]=rect;rect=null;
    const x=Math.min(a,c),z=Math.min(b,d),w=Math.abs(c-a)+1,h=Math.abs(d-b)+1;
    selection=[id,x,z];objectId='';
    if(brush==='zone'){
      objectId=newId('z');mutate(n=>n.zones.push({id:objectId,floor:id,rect:[x,z,w,h],kind:'hub',name:'新分区 '+(p.zones.length+1)}));
    }else{
      track();for(let j=z;j<z+h;j++)for(let i=x;i<x+w;i++)if('.W'.includes(floor().rows[j][i]))put([i,j],'#');
      sync();
    }
  };
  grid.onpointercancel=()=>{drag=previous=rect=null;draw();};
  function magnify(by:number){
    if(view3&&viewer){viewer.zoom(by);return;}
    const to=Math.max(.5,Math.min(6,zoom*by));pan=[pan[0]*to/zoom,pan[1]*to/zoom];zoom=to;draw();
  }
  grid.onwheel=e=>{e.preventDefault();magnify(e.deltaY>0?1/1.15:1.15);};
  $('in').onclick=()=>magnify(1.25);$('out').onclick=()=>magnify(.8);$('fit').onclick=fit;
  $('top').onclick=()=>switchView(false);$('iso').onclick=()=>switchView(true);
  $('stack').onclick=()=>{stack=!stack;$('stack').classList.toggle('active',stack);draw();};
  for(const k of ['route','side','ring','labels','tiles','goal'])$(k).onchange=()=>{showRoutes();draw();};
  function addFloor(copy:boolean){
    if(p.floors.length>=4)return;
    const src=floor(),nextId=newId('f');clear();
    mutate(n=>{
      const y=Math.max(...n.floors.map(f=>f.y))+6;
      n.floors.push({id:nextId,name:copy?src.name.slice(0,30)+' 副本':'新楼层',y,rows:src.rows.map(s=>copy?s.replaceAll('S','#'):'.'.repeat(s.length))});
    },nextId);choose(copy?'select':'room');
  }
  $('plus').onclick=()=>addFloor(false);$('duplicate').onclick=()=>addFloor(true);
  $('remove').onclick=()=>{
    if(p.floors.length===1)return;
    const nextId=p.floors.find(f=>f.id!==id)!.id;clear();
    mutate(n=>{n.floors=n.floors.filter(f=>f.id!==id);n.zones=n.zones.filter(z=>z.floor!==id);
      n.links=n.links.filter(l=>l.a[0]!==id&&l.b[0]!==id);n.markers=n.markers.filter(m=>m.at[0]!==id);
    },nextId);message('已移除该层及关联标注 · 可撤销');
  };
  for(const key of ['key','cell','width','name','elevation','ox','oz'])input(key).onchange=()=>mutate(n=>{
    n.id=input('key').value;n.cell=input('cell').valueAsNumber;n.minWidth=input('width').valueAsNumber;
    n.origin=[input('ox').valueAsNumber,input('oz').valueAsNumber];
    const f=n.floors.find(f=>f.id===id)!;f.name=input('name').value;f.y=input('elevation').valueAsNumber;
  });
  $('resize').onclick=()=>{
    clear();
    mutate(n=>{
      const w=input('cols').valueAsNumber,h=input('rows').valueAsNumber;
      if(![w,h].every(v=>Number.isInteger(v)&&v>=3&&v<=32))throw Error('行列数应为 3–32 的整数');
      for(const f of n.floors){
        if(f.rows.some((row,j)=>/[^.]/.test(j>=h?row:row.slice(w))))throw Error('将裁掉地形，请先清空边缘');
        f.rows=Array.from({length:h},(_,i)=>(f.rows[i]??'').slice(0,w).padEnd(w,'.'));
      }
    });fit();
  };
  $('undo').onclick=()=>restore(history,future);$('redo').onclick=()=>restore(future,history);
  $('reset').onclick=()=>{if(!busy){dirty=false;track();p=parseAtlas(base);id=p.floors[0].id;clear();sync();fit();hint();}};
  const keys=(e:KeyboardEvent)=>{
    if(e.target instanceof HTMLInputElement||e.target instanceof HTMLTextAreaElement)return;
    if(e.key==='Escape'){choose('select');return;}
    if(e.ctrlKey||e.metaKey){
      if(e.key.toLowerCase()==='z'){e.preventDefault();(e.shiftKey?$('redo'):$('undo')).click();}
      else if(e.key.toLowerCase()==='y'){e.preventDefault();$('redo').click();}
    }
  };
  root.tabIndex=-1;root.addEventListener('keydown',keys);
  $('load').onclick=()=>input('file').click();
  function imported(raw:unknown){
    const a=parseAtlas(raw);presets.push(a);select('presets').add(new Option('导入 / '+a.id,String(presets.length-1),true,true));change(a);
  }
  input('file').onchange=async()=>{
    try{const file=input('file').files?.[0];if(!file)return;if(file.size>256000)throw Error('布局文件超过 256 KB');imported(JSON.parse(await file.text()));}
    catch(e){invalid(e);}finally{input('file').value='';}
  };
  area.oninput=()=>{dirty=true;$('write').disabled=$('save').disabled=$('undo').disabled=$('redo').disabled=true;message('请先导入文本，或重置草稿');};
  $('read').onclick=()=>{try{imported(JSON.parse(area.value));}catch(e){invalid(e);}};
  $('save').onclick=()=>{
    const f=p.floors[0],empty=p.floors.length===1&&!f.y&&!p.zones.length&&!p.links.length&&!p.markers.length&&f.id==='f1'&&f.name==='首层';
    const data=empty?{format:'aige.level/1',id:p.id,cell:p.cell,minWidth:p.minWidth,origin:p.origin,rows:f.rows}:p;
    const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    a.download=p.id+'.level.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    message(r.ok?'已导出 · '+a.download:'已保存草稿，请修复通路后试跑');
  };
  if(options.place){
    $('write').hidden=false;label('run','写入当前场景，整批操作可撤销。');
    $('write').onclick=async()=>{
      if(!r.ok||busy||dirty)return;
      const snapshot=parseAtlas(p);busy=true;root.inert=true;
      try{const out=await options.place!(snapshot);message('已创建 '+out.count+' 个实体 · 可在场景中撤销');}
      catch(e){invalid(e);}finally{busy=false;root.inert=false;}
    };
  }
  const observer=new ResizeObserver(()=>{if(view3&&viewer)viewer.resize();else draw();});
  observer.observe(grid.parentElement!);
  change(base);
  return ()=>{observer.disconnect();viewer?.destroy();root.remove();};
}
