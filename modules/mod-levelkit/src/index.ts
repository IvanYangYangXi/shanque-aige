/** +X 向右，+Z 向下。地面是 y=0。纯函数，可在 MCP 预览、编辑器和游戏里复用。 */
export interface LevelPlan {
  format: 'aige.level/1';
  id: string;
  rows: string[];
  cell: number;
  minWidth: number;
  origin: [number, number];
}
export type Point = [number, number];
export type At = [floor: string, x: number, z: number];
export type ZoneKind = 'hub' | 'research' | 'store' | 'power' | 'outdoor' | 'residential';
export type SignKind = 'key' | 'power' | 'safe' | 'intel';
export interface Atlas extends Omit<LevelPlan, 'format' | 'rows'> {
  format: 'aige.level/2';
  floors: { id:string; name:string; y:number; rows:string[] }[];
  links: { id:string; kind:'stairs'|'portal'; a:At; b:At }[];
  zones: { id:string; name:string; kind:ZoneKind; floor:string; rect:[number,number,number,number] }[];
  markers: { id:string; name:string; kind:SignKind; at:At }[];
}
export function parseAtlas(raw:unknown): Atlas {
  if ((raw as LevelPlan)?.format==='aige.level/1') {
    const {rows, ...base}=parsePlan(raw);
    return {...base, format:'aige.level/2', floors:[{id:'f1',name:'首层',y:0,rows}],links:[],zones:[],markers:[]};
  }
  const data=raw as Atlas;
  if(data?.format!=='aige.level/2'||!Array.isArray(data.floors)||!data.floors.length||data.floors.length>4)
    throw Error('需要 aige.level/1 或 aige.level/2（1–4 层）');
  const ids=new Set<string>();
  const id=(s:string)=>{
    if(typeof s!=='string'||!/^[a-z][a-z0-9-]{0,39}$/.test(s)||ids.has(s))throw Error('楼层、连接与标注需使用唯一英文 ID');
    ids.add(s);return s;
  };
  const name=(s:string)=>{
    if(typeof s!=='string'||!s.trim()||s.length>36)throw Error('名称需要 1–36 字符');
    return s.trim();
  };
  const floors=data.floors.map(f=>{
    const {rows}=parsePlan({...data,format:'aige.level/1',rows:f?.rows});
    if(!Number.isFinite(f.y)||Math.abs(f.y)>1000)throw Error('楼层标高须在 ±1000 米内');
    return {id:id(f.id), name:name(f.name),y:f.y,rows};
  });
  const w=floors[0].rows[0].length,h=floors[0].rows.length;
  if(floors.some(f=>f.rows.length!==h||f.rows[0].length!==w))throw Error('各层行列数应当一致');
  function at(p:At):At {
    if(!Array.isArray(p)||p.length!==3||!floors.some(f=>f.id===p[0])||
       !Number.isInteger(p[1])||!Number.isInteger(p[2])||p[1]<0||p[1]>=w||p[2]<0||p[2]>=h)
      throw Error('楼层坐标无效或越界');
    return [...p];
  }
  for(const a of [data.links,data.zones,data.markers])if(!Array.isArray(a)||a.length>128)throw Error('links、zones、markers 须为数组，每项上限 128');
  const used=new Set<string>();
  const links=data.links.map(l=>{
    const a=at(l.a), b=at(l.b);
    if(!['stairs','portal'].includes(l.kind)||String(a)===String(b)||l.kind==='stairs'&&a[0]===b[0])throw Error('楼梯须跨层，传送点须连接不同位置');
    for(const p of [a,b]){
      if(used.has(String(p)))throw Error('不能重复使用连接端点');
      used.add(String(p));
    }
    return {id:id(l.id),kind:l.kind,a,b};
  });
  const markers=data.markers.map(m=>{
    if(!['key','power','safe','intel'].includes(m.kind))throw Error('未知地标类型');
    const p=at(m.at);
    if(used.has(String(p)))throw Error('地标不能与连接点或其他地标重叠');
    used.add(String(p));
    return {id:id(m.id),name:name(m.name),kind:m.kind,at:p};
  });
  const zones=data.zones.map(z=>{
    if(!['hub','research','store','power','outdoor','residential'].includes(z.kind)||
       !Array.isArray(z.rect)||z.rect.length!==4||!z.rect.every(Number.isInteger)||z.rect[2]<1||z.rect[3]<1)throw Error('分区类型或矩形无效');
    const [x,y,a,b]=z.rect;at([z.floor,x,y]);at([z.floor,x+a-1,y+b-1]);
    return {id:id(z.id),name:name(z.name),kind:z.kind,floor:z.floor,rect:[...z.rect] as typeof z.rect};
  });
  return {format:data.format,id:data.id,cell:data.cell,minWidth:data.minWidth,origin:[...data.origin],floors,links,zones,markers};
}
export function atlasXYZ(plan:Atlas,[id,x,z]:At):[number,number,number] {
  const f=plan.floors.find(f=>f.id===id);
  if(!f)throw Error('未知楼层：'+id);
  const [X,Z]=worldXZ({...plan,format:'aige.level/1',rows:f.rows},[x,z]);
  return [X,f.y,Z];
}
export function samplePlan(): LevelPlan {
  return { format: 'aige.level/1', id: 'harbour', cell: 2.45, minWidth: 2.2, origin: [0, 0], rows: [
    '...##E##...', '.#########.', '###WW###M##', '###WW######', '###########',
    '#C#####WW##', '####M##WW##', '.#########.', '...##S##...',
  ] };
}
/** Original layouts: a research pier with a maintenance deck, and a hill town around a ravine. */
export function sampleAtlas(index=0):Atlas {
  const town=index===1,w=32,h=town?26:24;
  const p:Atlas={format:'aige.level/2',id:town?'cloud-borough':'tide-lab',cell:2.45,minWidth:2.2,origin:[0,0],links:[],markers:[],zones:[],
    floors:(town?['环湾街巷','架空电车线']:['潮汐实验港','观测与供电层']).map((name,i)=>({id:'f'+(i+1),name,y:i*6,rows:Array(h).fill('.'.repeat(w))}))};
  let f=p.floors[0];
  function slab(x:number,z:number,a:number,b:number,k='#') {
    for(let j=z;j<z+b;j++)f.rows[j]=f.rows[j].slice(0,x)+k.repeat(a)+f.rows[j].slice(x+a);
  }
  function room(name:string,kind:ZoneKind,x:number,z:number,a:number,b:number) {
    p.zones.push({id:'z'+p.zones.length,name,kind,floor:f.id,rect:[x,z,a,b]});
    slab(x,z,a,b);
  }
  function road(...pts:Point[]){
    for(let i=1;i<pts.length;i++){
      const [x,z]=pts[i-1],[u,v]=pts[i],steps=Math.max(Math.abs(u-x),Math.abs(v-z));
      for(let j=0;j<=steps;j++)slab(Math.round(x+(u-x)*j/steps),Math.round(z+(v-z)*j/steps),2,2);
    }
  }
  function pin(k:string,x:number,z:number){slab(x,z,1,1,k);}
  function sign(kind:SignKind,name:string,x:number,z:number){
    p.markers.push({id:'m'+p.markers.length,kind,name,at:[f.id,x,z]});
  }
  function link(kind:'stairs'|'portal',x:number,z:number,u=x,v=z) {
    p.links.push({id:'l'+(p.links.length+1),kind,a:['f1',x,z],b:['f2',u,v]});
  }
  if(!town){
    room('接驳码头','hub',1,13,7,6);room('潜流仓库','store',11,19,9,4);
    room('潮位中控','power',11,11,7,6);room('水镜实验室','research',6,3,9,5);
    room('设备船坞','store',23,12,8,6);room('盐雾花园','outdoor',21,1,7,6);
    road([4,15],[4,10],[8,10],[8,5],[12,5],[12,11]);
    road([5,14],[12,14],[18,14],[20,12],[25,12],[26,15]);
    road([3,17],[3,20],[14,20],[15,14]);
    road([18,21],[25,21],[25,16]);road([13,4],[18,4],[18,2],[24,2],[25,12]);
    slab(2,13,2,1,'W');slab(6,16,1,2,'W');slab(12,12,2,1,'W');slab(16,14,1,2,'W');
    slab(8,4,1,2,'W');slab(12,6,2,1,'W');slab(15,20,2,1,'W');
    slab(23,3,2,2,'.');slab(26,13,2,1,'W');slab(28,16,2,1,'W');
    slab(1,18,1,1,'.');slab(6,3,2,1,'.');slab(30,12,1,2,'.');
    pin('S',3,16);pin('N',6,14);pin('M',14,13);pin('C',18,21);pin('M',24,15);pin('C',26,3);
    sign('power','潮泵开关',14,15);sign('key','蓝铜钥匙',7,6);sign('safe','补给长椅',12,21);sign('intel','泵房排班',29,14);
    f=p.floors[1];
    room('盐析塔','research',6,2,7,7);room('标本回廊','hub',13,10,7,6);
    room('风轮电站','power',20,2,9,5);room('值守室','residential',23,12,7,6);
    room('潮汐阳台','outdoor',6,17,7,4);
    road([10,5],[16,5],[16,11]);road([18,12],[25,12],[25,4],[21,4]);
    road([8,7],[8,18],[15,18],[15,14]);road([26,15],[26,19],[16,19],[16,14]);
    slab(8,4,1,2,'W');slab(15,12,2,2,'.');slab(23,3,1,2,'W');slab(26,14,1,2,'W');
    slab(6,2,1,2,'.');slab(28,2,1,1,'.');slab(29,17,1,1,'.');
    pin('M',18,12);pin('C',7,19);pin('E',21,4);pin('N',24,16);pin('M',26,5);
    sign('intel','实验日志',11,3);sign('power','风轮制动',27,3);sign('safe','值守补给',28,13);
    link('stairs',10,5);link('portal',27,15);
  }else{
    room('雾渡口','hub',1,11,5,5);room('灯塔坡道','outdoor',4,3,6,5);
    room('夜邮集市','residential',13,7,5,5);room('北岸机库','store',22,1,8,6);
    room('玻璃温室','research',24,9,7,5);room('风铃车站','hub',24,18,6,5);
    room('南岸排屋','residential',12,17,7,5);room('旧船场','store',4,20,6,5);
    road([2,13],[4,7],[6,5],[10,9],[14,10],[16,8],[21,8],[23,3],[27,3],[28,10]);
    road([26,11],[26,17],[28,20],[22,20],[21,18],[15,18],[9,22],[6,22],[4,17],[3,13]);
    road([5,14],[8,14],[8,7]);road([22,5],[22,11],[25,11]);
    slab(6,4,1,2,'W');slab(14,9,2,1,'W');slab(24,3,3,2,'.');slab(26,10,1,2,'W');
    slab(26,20,1,2,'W');slab(15,19,2,1,'W');slab(6,21,1,2,'W');
    slab(1,11,1,1,'.');slab(29,1,1,2,'.');slab(4,24,2,1,'.');slab(24,22,1,1,'.');
    pin('S',2,14);pin('M',7,6);pin('C',8,4);pin('N',14,8);pin('M',23,4);pin('M',28,12);
    pin('C',29,10);pin('N',13,19);pin('M',7,23);pin('E',28,21);
    sign('safe','茶摊',4,13);sign('key','车库钥匙',27,2);sign('power','温室控制',25,10);sign('intel','值班册',17,20);
    f=p.floors[1];
    room('北线站台','hub',12,6,7,5);room('悬桥茶室','residential',6,12,5,5);
    room('索道中继','power',16,12,5,5);room('南线站台','hub',22,17,7,5);
    road([8,14],[8,10],[15,8],[17,9],[18,14],[20,15],[24,19]);
    road([8,14],[12,16],[16,14]);slab(14,7,1,2,'W');slab(18,13,1,2,'W');slab(25,18,2,1,'W');
    pin('N',7,15);pin('C',9,13);pin('M',19,15);sign('intel','失物启事',13,9);sign('safe','候车亭',26,20);
    link('stairs',16,9);link('stairs',25,19);link('portal',8,22,8,15);
  }
  return parseAtlas(p);
}
export function parsePlan(raw: unknown): LevelPlan {
  const p = raw as LevelPlan;
  if (p?.format !== 'aige.level/1' || typeof p.id !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(p.id)) throw Error('需要 aige.level/1 及小写英文开头的关卡 ID');
  if (!Array.isArray(p.rows) || p.rows.length < 3 || p.rows.length > 32 ||
      p.rows.some(row => typeof row !== 'string' || row.length !== p.rows[0].length || !/^[.#WSECMN]{3,32}$/.test(row))) throw Error('地图应为 3–32 行列等宽的 . # W S E C M N');
  if (!Number.isFinite(p.cell) || p.cell < .5 || p.cell > 20 || !Number.isFinite(p.minWidth) || p.minWidth < .2 || p.minWidth > 20) throw Error('格长需在 0.5–20 米，净宽需在 0.2–20 米');
  if (!Array.isArray(p.origin) || p.origin.length !== 2 || !p.origin.every(n => Number.isFinite(n) && Math.abs(n) <= 100000)) throw Error('origin 需要两个有效的 XZ 坐标');
  return { format: p.format, id: p.id, rows: p.rows.slice(), cell: p.cell, minWidth: p.minWidth, origin: [...p.origin] };
}
export function worldXZ(p: LevelPlan, [x, z]: Point): Point {
  return [p.origin[0] + (x - (p.rows[0].length - 1) / 2) * p.cell, p.origin[1] + (z - (p.rows.length - 1) / 2) * p.cell];
}
/** Union of the per-floor clearance graphs, with explicit bidirectional transfers. */
export function inspectAtlas(raw:unknown) {
  const plan=parseAtlas(raw), errors:string[]=[], w=plan.floors[0].rows[0].length,h=plan.floors[0].rows.length;
  const pass=new Map<string,At>(), adjacent=new Map<string,string[]>(), floorCells:At[]=[], narrow:At[]=[],starts:At[]=[];
  const targets:{kind:string;name:string;at:At}[]=[];
  const atKey=(at:At)=>String(at);
  const edge=(a:At,b:At)=>{
    if(!pass.has(atKey(a))||!pass.has(atKey(b)))return;
    adjacent.get(atKey(a))!.push(atKey(b));adjacent.get(atKey(b))!.push(atKey(a));
  };
  for(const [i,f] of plan.floors.entries()){
    if(plan.floors.slice(0,i).some(other=>Math.abs(f.y-other.y)<3.1))errors.push(f.name+' 与其他楼层间距不足 3.1 m');
    const blocked:Point[]=[];
    if(plan.minWidth>plan.cell)f.rows.forEach((row,z)=>[...row].forEach((k,x)=>{if('.W'.includes(k))blocked.push([x,z]);}));
    const before=floorCells.length;
    f.rows.forEach((row,z)=>[...row].forEach((k,x)=>{
      if('.W'.includes(k))return;
      const at:At=[f.id,x,z];floorCells.push(at);
      if(k==='S')starts.push(at);
      if('ECMN'.includes(k))targets.push({kind:k,name:({E:'出口',C:'宝箱',M:'遭遇',N:'居民'} as Record<string,string>)[k],at});
      const r=plan.minWidth/(2*plan.cell)-1e-9;
      if(r>Math.min(x+.5,z+.5,w-.5-x,h-.5-z)||blocked.some(([u,v])=>Math.hypot(Math.max(0,Math.abs(x-u)-.5),Math.max(0,Math.abs(z-v)-.5))<r)){
        narrow.push(at);return;
      }
      pass.set(atKey(at),at);adjacent.set(atKey(at),[]);
      edge(at,[f.id,x-1,z]);edge(at,[f.id,x,z-1]);
    }));
    if(before===floorCells.length)errors.push(f.name+' 没有可行走地面');
  }
  const valid=(p:At)=>pass.has(atKey(p))&&plan.floors.find(f=>f.id===p[0])!.rows[p[2]][p[1]]==='#';
  for(const l of plan.links){
    if(!valid(l.a)||!valid(l.b)){errors.push('连接 '+l.id+' 需要两个净宽足够的空地落点');continue;}
    edge(l.a,l.b);
  }
  for(const m of plan.markers){
    if(!valid(m.at))errors.push(m.name+' 需放在净宽足够的空地上');
    targets.push(m);
  }
  if(starts.length!==1)errors.push('全图必须有一个入口 S');
  else if(!pass.has(atKey(starts[0])))errors.push('入口净宽不足');
  if(!targets.some(t=>t.kind==='E'))errors.push('缺少出口 E');
  function search(start:At,skip?:string){
    const queue=[atKey(start)], prev=new Map<string,string>([[queue[0],'']]);
    for(let i=0;i<queue.length;i++)for(const j of adjacent.get(queue[i])??[]){
      if(prev.has(j)||!i&&j===skip)continue;
      prev.set(j,queue[i]);queue.push(j);
    }
    return prev;
  }
  const prev=starts.length===1&&pass.has(atKey(starts[0]))?search(starts[0]):new Map<string,string>();
  const pathTo=(step:Map<string,string>,at:At)=>{
    const path:At[]=[];
    for(let k=atKey(at);step.has(k);k=step.get(k)!)path.push(pass.get(k)!);
    return path.reverse();
  };
  const unreachable=floorCells.filter(p=>!prev.has(atKey(p)));
  const islands=unreachable.filter(p=>pass.has(atKey(p)));
  if(islands.length)errors.push('孤立通行格：'+islands.length);
  const zoneAt=(zone:Atlas['zones'][number],[id,x,z]:At)=>{
    const [u,v,a,b]=zone.rect;return zone.floor===id&&x>=u&&x<u+a&&z>=v&&z<v+b;
  };
  const zones=plan.zones.map(zone=>{
    const cells=floorCells.filter(a=>zoneAt(zone,a)),count=cells.filter(a=>prev.has(atKey(a))).length;
    if(!count)errors.push(zone.name+' 无可达地面');
    return {...zone,reachable:count,floorCells:cells.length};
  });
  const goals=targets.map(t=>({...t,world:atlasXYZ(plan,t.at),path:pathTo(prev,t.at)}));
  const lost=goals.filter(g=>!g.path.length);
  if(lost.length)errors.push('无法到达：'+lost.slice(0,5).map(g=>g.name+' ('+g.at+')').join('、'));
  const main=goals.filter(g=>g.kind==='E'&&g.path.length).sort((a,b)=>a.path.length-b.path.length)[0]?.path??[];
  // A return route counts only if it survives removing the transfer itself.
  // For a surface-only ring, cut a whole corridor cross section to exclude trivial square-grid cycles.
  let loop:At[]=[];
  for(const l of plan.links){
    if(!prev.has(atKey(l.a))||!valid(l.a)||!valid(l.b))continue;
    const via=pathTo(search(l.a,atKey(l.b)),l.b);
    if(via.length>=4&&via.length+1>loop.length)loop=[...via,l.a];
  }
  if(!loop.length&&main.length>=6){
    for(let i=2;i<main.length-2;i+=Math.max(1,Math.floor(main.length/24))){
      const a=main[i-2],b=main[i+2],[f,x,z]=main[i];
      if(a[0]!==f||b[0]!==f||a[1]!==b[1]&&a[2]!==b[2])continue;
      const cut=new Set<string>();
      for(let s=-1;s<=1;s+=2)for(let j=0;j<=Math.max(w,h);j++){
        const k=atKey([f,x+(a[1]===b[1]?s*j:0),z+(a[2]===b[2]?s*j:0)]);
        if(!pass.has(k))break;cut.add(k);
      }
      if(cut.size>3)continue;
      const saved=[...cut].map(k=>[k,adjacent.get(k)!] as const);
      for(const [k] of saved)adjacent.set(k,[]);
      const via=pathTo(search(a),b);
      for(const [k,list] of saved)adjacent.set(k,list);
      if(via.length>10&&via.length+4>loop.length)loop=[...via,...main.slice(i-2,i+2).reverse()];
    }
  }
  const loopZones=plan.zones.filter(zone=>loop.some(a=>zoneAt(zone,a))).map(zone=>zone.name);
  return {plan,ok:errors.length===0, errors,narrow,unreachable,goals,zones,reachable:prev.size,floor:floorCells.length,main,loop,loopZones};
}
export function inspectLevel(raw: unknown) {
  const plan = parsePlan(raw);
  const { rows, cell, minWidth } = plan;
  const w = rows[0].length, h = rows.length;
  const open = (x: number, z: number) => /[#SECMN]/.test(rows[z]?.[x] ?? '');
  const blocked: Point[] = [], floor: Point[] = [], starts: Point[] = [], exits: Point[] = [];
  for (let z = 0; z < h; z++) for (let x = 0; x < w; x++) {
    (open(x, z) ? floor : blocked).push([x, z]);
    if (rows[z][x] === 'S') starts.push([x, z]);
    if (rows[z][x] === 'E') exits.push([x, z]);
  }
  // Axis-aligned moves between centers: minimum distance to any full-cell obstacle
  // occurs at a segment endpoint. Include map perimeter in the same test.
  const narrow: Point[] = [], pass = new Set<number>();
  for (const [x, z] of floor) {
    let r = Math.min(x + .5, z + .5, w - .5 - x, h - .5 - z);
    for (const [u, v] of blocked) r = Math.min(r, Math.hypot(Math.max(0, Math.abs(x-u)-.5), Math.max(0, Math.abs(z-v)-.5)));
    if (2 * r * cell + 1e-8 < minWidth) narrow.push([x, z]);
    else pass.add(z*w + x);
  }
  const index = ([x, z]: Point) => z*w + x;
  const point = (i: number): Point => [i % w, Math.floor(i / w)];
  const prev = new Map<number, number>(), queue: number[] = [];
  if (starts.length === 1 && pass.has(index(starts[0]))) {
    queue.push(index(starts[0]));
    prev.set(queue[0], -1);
  }
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head];
    for (const j of [i-w, i+w, i%w ? i-1 : -1, i%w < w-1 ? i+1 : -1]) {
      if (!pass.has(j) || prev.has(j)) continue;
      prev.set(j, i);
      queue.push(j);
    }
  }
  const unreachable = floor.filter(p => !prev.has(index(p)));
  const goals = floor.filter(([x,z]) => /[ECMN]/.test(rows[z][x])).map(p => {
    const path: Point[] = [];
    for (let i = index(p); prev.has(i); i = prev.get(i)!) path.push(point(i));
    return { kind: rows[p[1]][p[0]], at: p, world: worldXZ(plan, p), path: path.reverse() };
  });
  const errors: string[] = [];
  if (starts.length !== 1) errors.push('必须有一个入口 S');
  else if (!queue.length) errors.push('入口净宽不足');
  if (!exits.length) errors.push('缺少出口 E');
  const lost = goals.filter(g => !g.path.length);
  if (lost.length) errors.push('无法到达：' + lost.slice(0, 5).map(g => g.kind + '(' + g.at + ')').join('、'));
  const islands = unreachable.filter(p => pass.has(index(p)));
  if (islands.length) errors.push('孤立通行格：' + islands.length);
  return { plan, ok: !errors.length, errors, narrow, unreachable, goals, reachable: queue.length, floor: floor.length };
}
